'use strict';
// Minimal zip reader (with the import guard) and writer, standard library only.
const zlib = require('node:zlib');
const { httpError } = require('./validate');

const MAX_ENTRIES = 2000;
const MAX_ENTRY = 50 * 1024 * 1024;
const MAX_TOTAL = 100 * 1024 * 1024;
const bad = (m) => httpError(400, 'bad_file', m);

// Reads every entry and returns [{ name, data }]. Sizes written in the headers are never trusted:
// deflated entries are inflated here with a hard output cap, so a zip bomb throws instead of filling memory.
function read(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw bad('not a valid zip file');
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === 0x07064b50) throw bad('zip64 files are not accepted');
  const count = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdOff = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) throw bad('zip64 files are not accepted');
  if (count > MAX_ENTRIES) throw bad(`the file has more than ${MAX_ENTRIES} entries`);
  if (cdOff + cdSize > eocd) throw bad('the zip directory is damaged');

  const out = [];
  let total = 0;
  let p = cdOff;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw bad('the zip directory is damaged');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    if (p + 46 + nameLen + extraLen + commentLen > buf.length) throw bad('the zip directory is damaged');
    const name = buf.toString('latin1', p + 46, p + 46 + nameLen);
    for (let e = p + 46 + nameLen, end = e + extraLen; e + 4 <= end; e += 4 + buf.readUInt16LE(e + 2)) {
      if (buf.readUInt16LE(e) === 0x0001) throw bad('zip64 files are not accepted');
    }
    p += 46 + nameLen + extraLen + commentLen;
    if (flags & 0x2041) throw bad('encrypted zip files are not accepted');
    if (method !== 0 && method !== 8) throw bad('this zip uses a compression method that is not accepted');
    if (csize === 0xffffffff || usize === 0xffffffff || off === 0xffffffff) throw bad('zip64 files are not accepted');

    if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) throw bad('a zip entry header is damaged');
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    if (start + csize > cdOff) throw bad('a zip entry runs past its place in the file');
    const raw = buf.subarray(start, start + csize);
    const cap = Math.min(MAX_ENTRY, MAX_TOTAL - total);
    let data;
    if (method === 0) {
      if (raw.length > cap) throw bad('the file is too large when unpacked');
      data = raw;
    } else {
      try { data = zlib.inflateRawSync(raw, { maxOutputLength: cap }); } catch (e) {
        throw bad(e.code === 'ERR_BUFFER_TOO_LARGE' ? 'the file is too large when unpacked' : 'a zip entry is damaged');
      }
    }
    total += data.length;
    out.push({ name, data });
  }
  return out;
}

// entries: [{ name, data: Buffer }] with plain ASCII names. Returns the zip as a Buffer.
function write(entries) {
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const parts = [], central = [];
  let off = 0;
  for (const { name, data } of entries) {
    const nm = Buffer.from(name, 'latin1');
    const comp = zlib.deflateRawSync(data);
    const crc = zlib.crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(8, 8);
    h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); h.copy(c, 6, 4, 30); // version needed .. name length (same fields)
    c.writeUInt32LE(off, 42);
    central.push(c, nm);
    parts.push(h, nm, comp);
    off += 30 + nm.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}

module.exports = { read, write };
