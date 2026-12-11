// Builds dist/Rostr.exe: one Windows exe with Node inside (Node SEA + esbuild + postject + rcedit),
// icon from assets/icon.ico, GUI subsystem so no console window opens. Run: npm run build
// Run from the app folder, on the same Windows version as the target, since it copies this node.exe.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const NAME = 'Rostr';
const B = path.join(__dirname, 'build');
const OUT = path.join(__dirname, 'dist', `${NAME}.exe`);
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', shell: true, cwd: __dirname });
fs.rmSync(B, { recursive: true, force: true });
fs.mkdirSync(B, { recursive: true });
fs.mkdirSync(path.dirname(OUT), { recursive: true });

// 1. One JS file. node:sqlite is a builtin: keep it external so Node loads it at run time.
run('npx', ['--yes', 'esbuild', 'server/main.js', '--bundle', '--platform=node', '--external:node:sqlite', '--outfile=build/app.js', '--log-level=warning']);

// 2. The SEA blob. Every file in web/ is an asset, so the page ships inside the exe and
//    server/api.js reads it the same way it reads web/ when not packaged.
const web = path.join(__dirname, 'web');
const assets = {};
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else assets[path.relative(__dirname, full).split(path.sep).join('/')] = full.split(path.sep).join('/');
  }
})(web);
fs.writeFileSync(path.join(B, 'sea-config.json'), JSON.stringify({
  main: 'build/app.js', output: 'build/sea-prep.blob',
  disableExperimentalSEAWarning: true, useCodeCache: false, assets,
}));
run('node', ['--experimental-sea-config', 'build/sea-config.json']);

// 3. Copy node.exe, set icon and name, then inject the blob.
const exe = path.join(B, 'app.exe');
fs.copyFileSync(process.execPath, exe);
(async () => {
  const icon = path.join(__dirname, 'assets', 'icon.ico');
  const version = require('./package.json').version;
  await require('rcedit').rcedit(exe, {
    ...(fs.existsSync(icon) && { icon }),
    'version-string': { ProductName: NAME, FileDescription: 'Rostr: manpower management', OriginalFilename: `${NAME}.exe`, InternalName: NAME },
    'product-version': version,
    'file-version': version,
  });
  run('npx', ['--yes', 'postject', `"${exe}"`, 'NODE_SEA_BLOB', 'build/sea-prep.blob',
    '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2']);

  // 4. GUI subsystem (no black console window), and drop the stale signature data rcedit/postject leave behind.
  const buf = fs.readFileSync(exe);
  const pe = buf.readUInt32LE(0x3c);
  if (buf.readUInt32LE(pe) !== 0x4550) throw new Error('not a PE file');
  buf.writeUInt16LE(2, pe + 4 + 20 + 68);           // 2 = Windows GUI, 3 = console
  const dd = pe + 24 + 112 + 4 * 8;                 // data directory #4 = certificate table
  buf.writeUInt32LE(0, dd); buf.writeUInt32LE(0, dd + 4);
  buf.writeUInt32LE(0, pe + 24 + 64);               // checksum (optional for exes)
  fs.writeFileSync(OUT, buf);
  fs.rmSync(B, { recursive: true, force: true });
  console.log(`Built ${OUT} (${(buf.length / 1048576).toFixed(0)} MB)`);
})().catch((e) => { console.error(e); process.exit(1); });
