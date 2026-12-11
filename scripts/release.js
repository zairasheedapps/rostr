'use strict';
// Makes a public release in one command: builds the exe, writes latest.json (the update feed the app
// reads), checks the feed with the app's own parser, and creates the GitHub release with both files.
//
//   npm run release -- --notes "Week view for leave; Faster import"
//   npm run release -- --notes "Security fix" --minimum 0.1.0 --reason "Rostr 0.1.0 has a sign-in problem."
//   npm run release -- --dry-run      (builds and checks everything, publishes nothing)
//
// The version comes from package.json: bump it first (npm version patch --no-git-tag-version).
// The app shows the notice on its next check (at start, then once a day), so restart it to see it at once.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const EXE = path.join(ROOT, 'dist', 'Rostr.exe');
const dryRun = process.argv.includes('--dry-run');
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
};

function die(msg) { console.error(`release: ${msg}`); process.exit(1); }
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });

const { version } = require('../package.json');
if (!/^\d+\.\d+\.\d+$/.test(version)) die(`package.json version "${version}" is not x.y.z`);

// Where to publish: the GitHub repo this folder pushes to.
const remote = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: ROOT, encoding: 'utf8' }).trim();
const repo = (/github\.com[:/]([^/]+\/[^/]+?)(\.git)?$/.exec(remote) || [])[1];
if (!repo) die(`cannot read a GitHub repo from the origin remote (${remote})`);

const notes = (arg('notes') || '').split(';').map(s => s.trim()).filter(Boolean);
if (notes.length > 10 || notes.some(n => n.length > 200)) die('--notes must be up to 10 lines of at most 200 characters, separated by ";"');
const minimum = arg('minimum');
const reason = arg('reason');
if (minimum && !/^\d+\.\d+\.\d+$/.test(minimum)) die('--minimum must be x.y.z');
if (minimum && (!reason || reason.length > 300)) die('--minimum needs --reason (up to 300 characters)');
if (reason && !minimum) die('--reason only goes with --minimum');

const tag = `v${version}`;
console.log(`release: ${repo} ${tag}${dryRun ? ' (dry run)' : ''}`);

// A released version is never replaced: the app trusts the feed, and a changed exe under the same number is confusing.
function alreadyReleased() {
  try {
    execFileSync('gh', ['release', 'view', tag, '--repo', repo, '--json', 'tagName'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return true;
  } catch (e) {
    const err = String(e.stderr || '');
    if (/release not found|Could not resolve/i.test(err)) return false;
    die(`could not ask GitHub about ${tag}: ${err.trim() || e.message}`); // not signed in, no network, wrong repo
  }
}
if (alreadyReleased()) die(`${tag} is already released. Bump the version first (npm version patch --no-git-tag-version).`);

// 1. Build the exe (same build as npm run build).
run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { shell: true });
if (!fs.existsSync(EXE)) die('the build made no dist/Rostr.exe');

// 2. Name it by version, and describe it in latest.json, exactly as server/updates.js reads it.
const asset = path.join(ROOT, 'dist', `Rostr-${version}.exe`);
fs.copyFileSync(EXE, asset);
const buf = fs.readFileSync(asset);
const feed = {
  version,
  ...(minimum && { minimum_version: minimum, required_reason: reason }),
  notes,
  url: `https://github.com/${repo}/releases/download/${tag}/Rostr-${version}.exe`,
  sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  size: buf.length,
  page: `https://github.com/${repo}/releases/tag/${tag}`,
};
require('../server/updates').parseFeed(JSON.stringify(feed)); // the app's own rules: a bad feed never gets published
const feedFile = path.join(ROOT, 'dist', 'latest.json');
fs.writeFileSync(feedFile, JSON.stringify(feed, null, 2) + '\n');
console.log(`release: Rostr-${version}.exe ${(buf.length / 1048576).toFixed(1)} MB, sha256 ${feed.sha256.slice(0, 16)}...`);
console.log(fs.readFileSync(feedFile, 'utf8'));

if (dryRun) { console.log('release: dry run, nothing published. Run without --dry-run to publish.'); process.exit(0); }

// 3. Publish: one release with the exe and the feed. "latest" is what the default feed URL points at.
const body = [`Rostr ${version} for Windows.`, '', notes.length ? 'What\'s new:' : '', ...notes.map(n => `- ${n}`), '',
  minimum ? `**Required for:** anyone on a version below ${minimum}. ${reason}` : '',
  '', `Download Rostr-${version}.exe below, or update from inside the app (Settings > Updates).`].filter(l => l !== '').join('\n');
run('gh', ['release', 'create', tag, asset, feedFile, '--repo', repo, '--title', `Rostr ${version}`, '--notes', body, '--latest']);
console.log(`release: published https://github.com/${repo}/releases/tag/${tag}`);
