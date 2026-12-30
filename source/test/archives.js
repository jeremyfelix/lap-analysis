'use strict';
/* Builds small zip and tar files for the tests. */
const zlib = require('node:zlib');
const { crc32 } = require('../src/unpack.js');
const zstd = zlib.zstdCompressSync && ((b, checksum = true) => zlib.zstdCompressSync(b, { params: { [zlib.constants.ZSTD_c_checksumFlag]: checksum ? 1 : 0 } }));

/* entries: [{name, data, method 0|8|93, descriptor, encrypted, crc}]; opts.zip64 puts sizes and offsets in zip64 records */
function zip(entries, opts = {}) {
  const out = [], dir = [];
  let at = 0;
  const le = (...fields) => Buffer.concat(fields.map(([v, n]) => { const b = Buffer.alloc(n); if (n === 8) b.writeBigUInt64LE(BigInt(v)); else b.writeUIntLE(v >>> 0, 0, n); return b; }));
  for (const e of entries) {
    const name = Buffer.from(e.name), data = e.data || Buffer.alloc(0), method = e.method === undefined ? 8 : e.method;
    const packed = method === 8 ? zlib.deflateRawSync(data) : method === 93 ? zstd(data) : data;
    const crc = e.crc === undefined ? crc32(data) : e.crc, flags = (e.descriptor ? 8 : 0) | (e.encrypted ? 1 : 0);
    const known = e.descriptor ? [0, 0, 0] : [crc, packed.length, data.length];
    const local = Buffer.concat([le([0x04034b50, 4], [45, 2], [flags, 2], [method, 2], [0, 4], [known[0], 4], [known[1], 4], [known[2], 4], [name.length, 2], [0, 2]), name, packed,
      e.descriptor ? le([0x08074b50, 4], [crc, 4], [packed.length, 4], [data.length, 4]) : Buffer.alloc(0)]);
    const extra = opts.zip64 ? le([1, 2], [24, 2], [data.length, 8], [packed.length, 8], [at, 8]) : Buffer.alloc(0);
    const max = 0xffffffff;
    dir.push(Buffer.concat([le([0x02014b50, 4], [45, 2], [45, 2], [flags, 2], [method, 2], [0, 4], [crc, 4], [opts.zip64 ? max : packed.length, 4], [opts.zip64 ? max : data.length, 4],
      [name.length, 2], [extra.length, 2], [0, 2], [0, 2], [0, 2], [0, 4], [opts.zip64 ? max : at, 4]), name, extra]));
    out.push(local);
    at += local.length;
  }
  const central = Buffer.concat(dir), n = entries.length;
  const end = opts.zip64
    ? [le([0x06064b50, 4], [44, 8], [45, 2], [45, 2], [0, 4], [0, 4], [n, 8], [n, 8], [central.length, 8], [at, 8]), le([0x07064b50, 4], [0, 4], [at + central.length, 8], [1, 4]),
      le([0x06054b50, 4], [0, 4], [0xffff, 2], [0xffff, 2], [0xffffffff, 4], [0xffffffff, 4], [0, 2])]
    : [le([0x06054b50, 4], [0, 4], [n, 2], [n, 2], [central.length, 4], [at, 4], [0, 2])];
  return Buffer.concat([...out, central, ...end]);
}

/* entries: [{name, data, type}] */
function tar(entries) {
  const out = [];
  const header = (name, size, type) => {
    const h = Buffer.alloc(512);
    h.write(name.slice(0, 100), 0);
    h.write('0000644\0', 100); h.write(size.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136);
    h.write(' '.repeat(8), 148); h.write(type, 156); h.write('ustar\x0000', 257);
    h.write(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    return h;
  };
  const add = (name, data, type) => out.push(header(name, data.length, type), data, Buffer.alloc((512 - data.length % 512) % 512));
  for (const e of entries) {
    /* GNU long name */
    if (e.name.length > 100) add('././@LongLink', Buffer.from(e.name + '\0'), 'L');
    add(e.name, e.data || Buffer.alloc(0), e.type || '0');
  }
  return Buffer.concat([...out, Buffer.alloc(1024)]);
}
module.exports = { zip, tar, zstd };
