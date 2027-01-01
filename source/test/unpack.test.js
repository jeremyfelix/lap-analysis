'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const IBT = require('../src/ibt.js');
const Unpack = require('../src/unpack.js');
const { makeIbt, TRACKS } = require('./make-ibt.js');
const { zip, tar, zstd } = require('./archives.js');

const NAME = 'synth_2026-01-02_10-00-00.ibt';
const ibt = makeIbt(TRACKS.short, { surface: {} }).buffer;
const other = makeIbt(TRACKS.short, { startDate: 1780005000, laps: 2 }).buffer;
const blob = (b) => new Blob([b]);
const bytes = async (b) => Buffer.from(await b.arrayBuffer());
/* [name, Buffer | Error] for every recording in a file */
async function open(data, name = 'x', opts) {
  const out = [];
  try {
    for await (const it of Unpack.recordings(blob(data), name, opts)) {
      try { out.push([it.name, await bytes(await it.open(() => {}))]); } catch (e) { out.push([it.name, e]); }
    }
  } catch (e) { out.push([name, e]); }
  return out;
}
/* what the import list would be told */
async function importing(data, name) {
  const got = [];
  await IBT.importAll(blob(data), name, (m) => { if (m.type !== 'progress') got.push(m); });
  return got;
}
const same = (got, want) => { assert.ok(Buffer.isBuffer(got), String(got && got.message)); assert.ok(got.equals(want), 'bytes differ'); };
const needsZstd = { skip: !zstd && 'this node has no zlib.zstdCompressSync' };

test('a plain .ibt is handed on untouched, and anything unknown is left to the reader', async () => {
  const b = blob(ibt);
  for await (const it of Unpack.recordings(b, NAME)) assert.ok((await it.open()) === b && it.name === NAME);
  assert.match((await importing(Buffer.from('not telemetry at all'), 'a.zip'))[1].message, /not an iRacing/);
});

test('gzip: the same bytes, the name it kept or the file name less .gz, concatenated members', async () => {
  const [[name, data]] = await open(zlib.gzipSync(ibt), NAME + '.gz');
  assert.equal(name, NAME);
  same(data, ibt);
  const named = Buffer.concat([Buffer.from([31, 139, 8, 8, 0, 0, 0, 0, 0, 3]), Buffer.from('old/kept.ibt\0'), zlib.gzipSync(ibt).subarray(10)]);
  assert.equal((await open(named, 'renamed.gz'))[0][0], 'kept.ibt');
  /* node up to 24 joins members as gunzip does; later ones refuse as browsers do, and the message says what to do */
  const joined = (await open(Buffer.concat([zlib.gzipSync(ibt.subarray(0, 1000)), zlib.gzipSync(ibt.subarray(1000))]), NAME + '.gz'))[0][1];
  if (joined instanceof Error) assert.match(joined.message, /several are joined into one.*Unpack it first/); else same(joined, ibt);
});

test('zstd: with and without a checksum, several frames with a skippable one, no size in the header', needsZstd, async () => {
  for (const checksum of [true, false]) {
    const [[name, data]] = await open(zstd(ibt, checksum), NAME + '.zst');
    assert.equal(name, NAME);
    same(data, ibt);
  }
  const skip = Buffer.from([0x50, 0x2a, 0x4d, 0x18, 3, 0, 0, 0, 1, 2, 3]);
  same((await open(Buffer.concat([skip, zstd(ibt.subarray(0, 5000)), skip, zstd(ibt.subarray(5000))]), 'a.zst'))[0][1], ibt);
  const streamed = await new Promise((ok) => {
    const parts = [], z = zlib.createZstdCompress({ params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } });
    z.on('data', (c) => parts.push(c)).on('end', () => ok(Buffer.concat(parts)));
    z.write(ibt.subarray(0, 9000)); z.end(ibt.subarray(9000));
  });
  same((await open(streamed, 'a.zst'))[0][1], ibt);
});

test('zstd: damage is caught by the checksum or the decoder; dictionaries and long windows are refused', needsZstd, async () => {
  const good = zstd(ibt);
  const flipped = Buffer.from(good); flipped[flipped.length - 1] ^= 1;
  assert.match((await open(flipped, 'a.zst'))[0][1].message, /checksum/);
  for (const at of [40, good.length >> 1, good.length - 40]) {
    const bad = Buffer.from(good); bad[at] ^= 0x55;
    assert.match((await open(bad, 'a.zst'))[0][1].message, /damaged/);
  }
  for (const cut of [6, 100, good.length - 1]) assert.match((await open(good.subarray(0, cut), 'a.zst'))[0][1].message, /damaged or cut short/);
  assert.match((await open(Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x01, 0x58, 7, 1, 0, 0]), 'a.zst'))[0][1].message, /dictionary/);
  /* window descriptor for 256 MB */
  assert.match((await open(Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0, 0x90, 1, 0, 0]), 'a.zst'))[0][1].message, /--long/);
});

test('zip: every .ibt in any folder, stored, deflated or zstd; other entries ignored', async () => {
  const entries = [{ name: 'a/' }, { name: 'a/first.ibt', data: ibt, method: 0 }, { name: '__MACOSX/a/._first.ibt', data: Buffer.from('junk') },
    { name: 'a/._second.ibt', data: Buffer.from('junk') }, { name: 'notes.txt', data: Buffer.from('hi') }, { name: 'a/b/second.IBT', data: other, descriptor: true }];
  if (zstd) entries.push({ name: 'third.ibt', data: ibt, method: 93 });
  for (const zip64 of [false, true]) {
    const got = await open(zip(entries, { zip64 }), 'many.zip');
    assert.deepEqual(got.map((g) => g[0]), ['a/first.ibt', 'a/b/second.IBT', 'third.ibt'].slice(0, entries.length - 4));
    same(got[0][1], ibt); same(got[1][1], other);
    if (zstd) same(got[2][1], ibt);
  }
});

test('zip: a bad entry is reported and the next one still read', async () => {
  const got = await open(zip([{ name: 'crc.ibt', data: ibt, crc: 5 }, { name: 'locked.ibt', data: ibt, encrypted: true }, { name: 'lzma.ibt', data: ibt, method: 14 },
    { name: 'inner.ibt', data: zlib.gzipSync(ibt) }, { name: 'good.ibt', data: ibt }]), 'x.zip');
  [/checksum/, /encrypted/, /method that isn’t supported \(number 14\)/, /Archives inside archives/].forEach((re, i) => assert.match(got[i][1].message, re));
  same(got[4][1], ibt);
});

test('tar, plain, in gzip and in zstd', async () => {
  const long = 'folder/'.repeat(20) + 'deep.ibt';
  const t = tar([{ name: 'd/', type: '5' }, { name: 'one.ibt', data: ibt }, { name: '._one.ibt', data: Buffer.from('junk') }, { name: 'readme', data: Buffer.from('hi') }, { name: long, data: other }]);
  for (const data of [t, zlib.gzipSync(t), ...(zstd ? [zstd(t)] : [])]) {
    const got = await open(data, 'runs.tar.gz');
    assert.deepEqual(got.map((g) => g[0]), ['one.ibt', long]);
    same(got[0][1], ibt); same(got[1][1], other);
  }
  const names = (await importing(zlib.gzipSync(t), 'runs.tgz')).filter((m) => m.type === 'session').map((m) => m.session.fileName);
  assert.deepEqual(names, ['one.ibt', 'deep.ibt']);
});

test('a compressed recording gives the same samples and session as the plain one', async () => {
  const plain = await IBT.parse(blob(ibt), { name: NAME });
  plain.fileName = NAME;
  const made = [zlib.gzipSync(ibt), zip([{ name: NAME, data: ibt }]), tar([{ name: NAME, data: ibt }]), ...(zstd ? [zstd(ibt)] : [])];
  for (const data of made) {
    const [item, got] = await importing(data, NAME + '.gz');
    assert.equal(item.type, 'item');
    assert.deepEqual(got.session, plain);
  }
});

test('empty, nothing to read, nested and unsupported archives each say what is wrong', async () => {
  const says = async (data, re) => assert.rejects(importing(data, 'x'), re);
  await says(zip([]), /holds no \.ibt/);
  await says(zip([{ name: 'a.txt', data: Buffer.from('hi') }]), /holds no \.ibt/);
  await says(tar([{ name: 'a.txt', data: Buffer.from('hi') }]), /holds no \.ibt/);
  await says(zip([{ name: 'a.zip', data: zip([]) }]), /inside archives/);
  await says(zlib.gzipSync(tar([{ name: 'a.ibt.gz', data: Buffer.from('hi') }])), /inside archives/);
  assert.match((await importing(zlib.gzipSync(zlib.gzipSync(ibt)), 'x.gz'))[1].message, /inside archives/);
  for (const [kind, magic] of [['7z', [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]], ['rar', [0x52, 0x61, 0x72, 0x21, 0x1a, 7]], ['xz', [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0]], ['bz2', [0x42, 0x5a, 0x68, 0x39]]]) {
    await says(Buffer.from([...magic, 0, 0, 0, 0]), new RegExp('This is a ' + kind + ' file, which isn’t supported\\. Use \\.ibt files, plain or in \\.zip, \\.gz, \\.zst or \\.tar'));
  }
});

test('cut short at every part', async () => {
  const z = zip([{ name: 'a.ibt', data: ibt }]);
  await assert.rejects(importing(z.subarray(0, z.length - 30), 'a.zip'), /index at the end is missing/);
  await assert.rejects(importing(z.subarray(0, 100), 'a.zip'), /incomplete/);
  /* the index is whole but the data it points at is not */
  const holed = Buffer.concat([z.subarray(0, 100), z.subarray(z.length - 120)]);
  await assert.rejects(importing(holed, 'a.zip'), /zip file/);
  const g = zlib.gzipSync(ibt);
  for (const cut of [200, g.length - 4]) assert.match((await open(g.subarray(0, cut), 'a.gz'))[0][1].message, /gzip file is damaged/);
  const t = tar([{ name: 'a.ibt', data: ibt }]);
  const cutTar = await open(t.subarray(0, 4000), 'a.tar');
  assert.ok(cutTar.length === 1 && /tar file is damaged/.test(cutTar[0][1].message), 'said once');
  const cutTgz = await open(zlib.gzipSync(t).subarray(0, 3000), 'a.tgz');
  assert.ok(cutTgz.length === 1 && /gzip file is damaged/.test(cutTgz[0][1].message), String(cutTgz));
});

test('nothing is unpacked past the cap, whatever the headers claim', async () => {
  const cap = 10000, re = /unpacks to more than 10000 bytes/;
  const made = [zlib.gzipSync(ibt), zip([{ name: 'a.ibt', data: ibt }]), tar([{ name: 'a.ibt', data: ibt }]), ...(zstd ? [zstd(ibt)] : [])];
  for (const data of made) assert.match((await open(data, 'a', { cap }))[0][1].message, re);
  /* a zip that claims to be small and unpacks large */
  const lie = zip([{ name: 'a.ibt', data: ibt }]), at = lie.indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  lie.writeUInt32LE(100, at + 24);
  assert.match((await open(lie, 'a.zip'))[0][1].message, /damaged/);
  assert.equal(Unpack.MAX_BYTES, 2 ** 31);
});

test('XXH64 and CRC-32 give the published values however the data is split', () => {
  const hex = (s, cut) => { const h = Unpack.xxh64(); h.update(Buffer.from(s).subarray(0, cut)); h.update(Buffer.from(s).subarray(cut)); return h.digest().map((v) => v.toString(16).padStart(8, '0')).join(''); };
  assert.equal(hex('', 0), 'ef46db3751d8e999');
  assert.equal(hex('abc', 1), '44bc2cf5ad770999');
  assert.equal(hex('Nobody inspects the spammish repetition', 7), 'fbcea83c8a378bf1');
  assert.equal(Unpack.crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('XXH64 agrees with zstd’s own checksum at every length and split', needsZstd, () => {
  for (let n = 0; n < 200; n++) {
    const data = ibt.subarray(1000, 1000 + n), h = Unpack.xxh64(), a = n * 7 % (n + 1), frame = zstd(data);
    h.update(data.subarray(0, a)); h.update(data.subarray(a));
    assert.equal(h.digest()[1], frame.readUInt32LE(frame.length - 4), 'length ' + n);
  }
});
