/* Opens compressed files: zip, gzip, zstd and tar, told apart by their first bytes. Runs in the page, in the
 * worker (inlined with ibt.js, after fzstd) and in node. One recording is unpacked at a time. */
(function (root) {
  'use strict';
  const MAX_BYTES = 2 * 1024 * 1024 * 1024; /* the most one recording may unpack to */
  const MAX_WINDOW = 128 * 1024 * 1024; /* zstd's own default limit, --long=27 */
  const STEP = 1 << 20;
  const fzstd = () => root.fzstd || require('./vendor/fzstd.min.js');

  class UnpackError extends Error {
    constructor(message) { super(message); this.name = 'IbtError'; this.code = 'unpack'; }
  }
  const fail = (m) => { throw new UnpackError(m); };
  const SUPPORTED = 'Use .ibt files, plain or in .zip, .gz, .zst or .tar.';
  const tooBig = (cap) => fail('This unpacks to more than ' + (cap >= 1 << 30 ? Math.round(cap / (1 << 30)) + ' GB' : cap + ' bytes') + ', too much to open.');
  const damaged = (what) => fail('The ' + what + ' file is damaged or cut short and could not be unpacked.');

  const read = async (blob, a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());
  const u16 = (u, o) => u[o] | (u[o + 1] << 8);
  const u32 = (u, o) => (u[o] | (u[o + 1] << 8) | (u[o + 2] << 16) | (u[o + 3] << 24)) >>> 0;
  const u64 = (u, o) => u32(u, o) + u32(u, o + 4) * 4294967296;
  const text = (u) => {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u); } catch (e) { return new TextDecoder('windows-1252').decode(u); }
  };
  const baseName = (s) => s.split(/[\\/]/).pop();
  const startsWith = (u, ...b) => b.every((v, i) => u[i] === v);

  /* what a file is, from its first bytes; null for anything else, which is left to the .ibt reader */
  function sniff(u) {
    if (startsWith(u, 0x50, 0x4b, 3, 4) || startsWith(u, 0x50, 0x4b, 5, 6)) return 'zip';
    if (startsWith(u, 0x1f, 0x8b)) return 'gzip';
    if (startsWith(u, 0x28, 0xb5, 0x2f, 0xfd) || (u.length >= 4 && (u32(u, 0) >>> 4) === 0x184d2a5)) return 'zstd';
    if (isTar(u)) return 'tar';
    if (startsWith(u, 0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)) return '7z';
    if (startsWith(u, 0x52, 0x61, 0x72, 0x21, 0x1a, 7)) return 'rar';
    if (startsWith(u, 0xfd, 0x37, 0x7a, 0x58, 0x5a, 0)) return 'xz';
    if (startsWith(u, 0x42, 0x5a, 0x68) && u[3] >= 0x31 && u[3] <= 0x39) return 'bz2';
    return null;
  }
  const octal = (u, o, n) => {
    if (u[o] & 0x80) { let v = u[o] & 0x7f; for (let i = 1; i < n; i++) v = v * 256 + u[o + i]; return v; }
    const s = String.fromCharCode(...u.subarray(o, o + n)).replace(/\0.*$/, '').trim();
    return /^[0-7]*$/.test(s) ? parseInt(s || '0', 8) : NaN;
  };
  function isTar(u) {
    if (u.length < 512) return false;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : u[i];
    return sum === octal(u, 148, 8);
  }

  /* ---------- checksums ---------- */
  const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  function crc32(u, crc) {
    let c = ~(crc || 0);
    for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8);
    return ~c >>> 0;
  }
  /* XXH64, of which a zstd frame stores the low 32 bits; 64-bit numbers are kept as two halves */
  const P = [[0x9e3779b1, 0x85ebca87], [0xc2b2ae3d, 0x27d4eb4f], [0x165667b1, 0x9e3779f9], [0x85ebca77, 0xc2b2ae63], [0x27d4eb2f, 0x165667c5]];
  const mul = ([ah, al], [bh, bl]) => {
    const a0 = al & 0xffff, a1 = al >>> 16, b0 = bl & 0xffff, b1 = bl >>> 16;
    const p00 = a0 * b0, p01 = a0 * b1, p10 = a1 * b0, mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
    const hi = a1 * b1 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16);
    return [(hi + Math.imul(ah, bl) + Math.imul(al, bh)) >>> 0, ((mid << 16) | (p00 & 0xffff)) >>> 0];
  };
  const add = ([ah, al], [bh, bl]) => { const lo = al + bl; return [(ah + bh + (lo > 0xffffffff ? 1 : 0)) >>> 0, lo >>> 0]; };
  const xor = ([ah, al], [bh, bl]) => [(ah ^ bh) >>> 0, (al ^ bl) >>> 0];
  const rotl = ([h, l], n) => (n < 32 ? [((h << n) | (l >>> (32 - n))) >>> 0, ((l << n) | (h >>> (32 - n))) >>> 0] : rotl([l, h], n - 32));
  const shr = ([h, l], n) => (n < 32 ? [h >>> n, ((l >>> n) | (h << (32 - n))) >>> 0] : [0, h >>> (n - 32)]);
  const round = (acc, lane) => mul(rotl(add(acc, mul(lane, P[1])), 31), P[0]);
  const lane = (u, o) => [u32(u, o + 4), u32(u, o)];
  /* the upper half of a 32 x 32 bit product */
  const mulHi = (a, b) => {
    const a0 = a & 0xffff, a1 = a >>> 16, b0 = b & 0xffff, b1 = b >>> 16;
    const p01 = a0 * b1, p10 = a1 * b0, mid = ((a0 * b0) >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
    return a1 * b1 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16);
  };
  /* round() four times over, without the little arrays: most of the time goes here */
  function stripes(acc, u, o, end) {
    const [[h1, l1], [h2, l2]] = P;
    for (let k = 0; k < 4; k++) {
      let [h, l] = acc[k];
      for (let p = o + 8 * k; p < end; p += 32) {
        const xl = u[p] | (u[p + 1] << 8) | (u[p + 2] << 16) | (u[p + 3] << 24), xh = u[p + 4] | (u[p + 5] << 8) | (u[p + 6] << 16) | (u[p + 7] << 24);
        const low = (l >>> 0) + (Math.imul(xl, l2) >>> 0);
        const hi = (h + mulHi(xl >>> 0, l2) + Math.imul(xh, l2) + Math.imul(xl, h2) + (low > 0xffffffff ? 1 : 0)) | 0;
        const bl = ((hi >>> 1) | (low << 31)) >>> 0, bh = (((low | 0) >>> 1) | (hi << 31)) >>> 0; /* turned by 31 */
        l = Math.imul(bl, l1) >>> 0;
        h = (mulHi(bl, l1) + Math.imul(bh, l1) + Math.imul(bl, h1)) | 0;
      }
      acc[k] = [h >>> 0, l >>> 0];
    }
  }
  function xxh64() {
    const acc = [add(P[0], P[1]), P[1], [0, 0], add([~P[0][0] >>> 0, ~P[0][1] >>> 0], [0, 1])];
    const held = new Uint8Array(32);
    let have = 0, total = 0;
    return {
      update(u) {
        total += u.length;
        let o = 0;
        if (have) {
          o = Math.min(32 - have, u.length);
          held.set(u.subarray(0, o), have); have += o;
          if (have < 32) return;
          stripes(acc, held, 0, 32); have = 0;
        }
        const whole = u.length - ((u.length - o) % 32);
        stripes(acc, u, o, whole);
        o = whole;
        held.set(u.subarray(o)); have = u.length - o;
      },
      digest() {
        let h = total >= 32 ? [1, 7, 12, 18].map((n, k) => rotl(acc[k], n)).reduce(add) : P[4];
        if (total >= 32) for (const a of acc) h = add(mul(xor(h, round([0, 0], a)), P[0]), P[3]);
        h = add(h, [Math.floor(total / 4294967296), total >>> 0]);
        let o = 0;
        for (; o + 8 <= have; o += 8) h = add(mul(rotl(xor(h, round([0, 0], lane(held, o))), 27), P[0]), P[3]);
        if (o + 4 <= have) { h = add(mul(rotl(xor(h, mul([0, u32(held, o)], P[0])), 23), P[1]), P[2]); o += 4; }
        for (; o < have; o++) h = mul(rotl(xor(h, mul([0, held[o]], P[4])), 11), P[0]);
        h = mul(xor(h, shr(h, 33)), P[1]);
        h = mul(xor(h, shr(h, 29)), P[2]);
        return xor(h, shr(h, 32));
      }
    };
  }

  /* ---------- streams of unpacked bytes ---------- */
  async function * slices(blob, onProgress) {
    for (let a = 0; a < blob.size; a += STEP) {
      yield await read(blob, a, a + STEP);
      if (onProgress) onProgress(Math.min(1, (a + STEP) / blob.size));
    }
  }
  /* gzip or raw deflate, by the platform's own decoder */
  async function * inflate(blob, format, what, onProgress) {
    if (typeof DecompressionStream !== 'function') fail('This browser can’t unpack ' + what + ' files. Update it, or unpack the file first and import the .ibt.');
    let done = 0;
    const counted = blob.stream().pipeThrough(new TransformStream({ transform(c, out) { done += c.byteLength; if (onProgress) onProgress(done / blob.size); out.enqueue(c); } }));
    const reader = counted.pipeThrough(new DecompressionStream(format)).getReader();
    let finished = false;
    try {
      for (;;) {
        let x;
        try { x = await reader.read(); } catch (e) {
          if (format === 'gzip' && /junk|trailing/i.test(e && e.message)) fail('This gzip file has more after its end, as when several are joined into one, and this browser can’t open that. Unpack it first and import the .ibt.');
          damaged(what);
        }
        if (x.done) break;
        yield x.value;
      }
      finished = true;
    } finally {
      if (!finished) reader.cancel().catch(() => {});
    }
  }
  /* where the zstd frame at `at` ends, and what its header asks for */
  async function zstdFrame(blob, at, cap) {
    const u = await read(blob, at, at + 18);
    if (u.length >= 8 && (u32(u, 0) >>> 4) === 0x184d2a5) {
      const end = at + 8 + u32(u, 4);
      if (end > blob.size) damaged('zstd');
      return { skip: true, end };
    }
    if (u.length < 6 || u32(u, 0) !== 0xfd2fb528) damaged('zstd');
    const d = u[4], single = (d >> 5) & 1, checksum = (d >> 2) & 1;
    let o = single ? 5 : 6;
    const idBytes = [0, 1, 2, 4][d & 3];
    for (let i = 0; i < idBytes; i++) if (u[o + i]) fail('This zstd file was made with a dictionary, which isn’t supported. Compress it again without one.');
    o += idBytes;
    const sizeBytes = d >> 6 ? 1 << (d >> 6) : single;
    const size = !sizeBytes ? null : sizeBytes === 1 ? u[o] : sizeBytes === 2 ? u16(u, o) + 256 : sizeBytes === 4 ? u32(u, o) : u64(u, o);
    if (size !== null && size > cap) tooBig(cap);
    const window = single ? size : (2 ** (10 + (u[5] >> 3))) * (1 + (u[5] & 7) / 8);
    if (window > (single ? cap : MAX_WINDOW)) fail('This zstd file needs a window over 128 MB (as made with --long), which isn’t supported. Compress it again without --long.');
    /* walk the block headers to the last one */
    let p = at + o + sizeBytes;
    for (;;) {
      const b = await read(blob, p, p + 3);
      if (b.length < 3) damaged('zstd');
      const head = b[0] | (b[1] << 8) | (b[2] << 16), type = (head >> 1) & 3;
      if (type === 3) damaged('zstd');
      p += 3 + (type === 1 ? 1 : head >>> 3);
      if (head & 1) break;
    }
    const end = p + 4 * checksum;
    if (end > blob.size) damaged('zstd');
    return { end, checksum, size, single, window };
  }
  async function * unzstd(blob, cap, onProgress) {
    let at = 0;
    while (at < blob.size) {
      const f = await zstdFrame(blob, at, cap);
      if (f.skip) { at = f.end; continue; }
      const hash = f.checksum ? xxh64() : null;
      let length = 0, out = [];
      try {
        if (f.single && f.size > 16 * STEP) {
          /* one large window: decode straight into the result, which the streaming decoder can't do cheaply */
          const whole = new Uint8Array(f.size);
          fzstd().decompress(await read(blob, at, f.end), whole);
          out = [whole];
        }
        const stream = out.length ? null : new (fzstd().Decompress)((c) => { if (c.length) out.push(c.slice()); });
        for (let a = at; ; a += STEP) {
          if (stream) stream.push(await read(blob, a, Math.min(f.end, a + STEP)), a + STEP >= f.end);
          for (const c of out) {
            length += c.length;
            if (length > cap) tooBig(cap);
            if (hash) hash.update(c);
            yield c;
          }
          out = [];
          if (onProgress) onProgress(Math.min(1, Math.min(f.end, a + STEP) / blob.size));
          if (!stream || a + STEP >= f.end) break;
        }
        if (f.size !== null && length !== f.size) damaged('zstd');
        if (hash && hash.digest()[1] !== u32(await read(blob, f.end - 4, f.end), 0)) fail('The zstd file is damaged: what came out doesn’t match its checksum.');
      } catch (e) {
        if (e instanceof UnpackError) throw e;
        damaged('zstd');
      }
      at = f.end;
    }
  }

  /* ---------- tar, or a single recording, from a stream ---------- */
  function puller(chunks) {
    let held = new Uint8Array(0), total = 0, broken = false;
    const next = async () => {
      let x;
      try { x = await chunks.next(); } catch (e) { broken = true; throw e; }
      if (x.done) return false;
      total += x.value.length;
      if (total > 4 * MAX_BYTES) tooBig(MAX_BYTES);
      held = x.value;
      return true;
    };
    return {
      /* the stream has already failed: nothing more can be read from it */
      get broken() { return broken; },
      /* up to n bytes, handed to take() in pieces; returns how many there were */
      async take(n, take) {
        let got = 0;
        while (got < n) {
          if (!held.length && !(await next())) break;
          const k = Math.min(held.length, n - got);
          if (take) take(held.subarray(0, k));
          held = held.subarray(k);
          got += k;
        }
        return got;
      },
      async bytes(n) {
        const out = new Uint8Array(n);
        let o = 0;
        await this.take(n, (c) => { out.set(c, o); o += c.length; });
        return out.subarray(0, o);
      }
    };
  }
  /* a Blob built a part at a time, so the pieces don't pile up in memory twice */
  function collector(cap) {
    const blobs = [];
    let parts = [], held = 0, size = 0;
    return {
      add(c) {
        size += c.length;
        if (size > cap) tooBig(cap);
        parts.push(c.slice()); held += c.length;
        if (held >= 32 * STEP) { blobs.push(new Blob(parts)); parts = []; held = 0; }
      },
      blob: () => new Blob(blobs.concat(parts))
    };
  }
  const nested = (u) => { const k = sniff(u); return k !== null; };
  const NESTED = 'Archives inside archives aren’t opened. Unpack it first and import what is inside.';
  const isRecording = (name) => /\.ibt$/i.test(name) && !/(^|\/)(__MACOSX\/|\._)/.test(name);
  const isArchiveName = (name) => /\.(zip|gz|zst|tgz|tar|7z|rar|xz|bz2)$/i.test(name) && !/(^|\/)(__MACOSX\/|\._)/.test(name);
  async function recordingBlob(blob) {
    if (nested(await read(blob, 0, 512))) fail(NESTED);
    return blob;
  }
  const NOTHING = 'This archive holds no .ibt file.';

  /* the .ibt entries of a tar, in order; `head` is its first 512 bytes, already read */
  async function * untar(from, head, cap) {
    let found = 0, inner = 0, long = null;
    for (let h = head; ; h = await from.bytes(512)) {
      if (h.length === 0 || (h.length === 512 && h.every((v) => v === 0))) break;
      if (h.length < 512 || !isTar(h)) damaged('tar');
      const size = octal(h, 124, 12), type = String.fromCharCode(h[156] || 48), pad = (512 - (size % 512)) % 512;
      if (!(size >= 0)) damaged('tar');
      const str = (o, n) => { const s = h.subarray(o, o + n), z = s.indexOf(0); return text(z < 0 ? s : s.subarray(0, z)); };
      let name = long !== null ? long : (str(257, 5) === 'ustar' && h[345] ? str(345, 155) + '/' : '') + str(0, 100);
      long = null;
      if ((type === 'L' || type === 'x') && size < STEP) {
        const body = await from.bytes(size);
        if (body.length < size || (await from.take(pad)) < pad) damaged('tar');
        const s = text(body);
        const path = type === 'L' ? s.replace(/\0.*$/, '') : (/(?:^|\n)\d+ path=([^\n]*)\n/.exec(s) || [])[1];
        if (path !== undefined) long = path;
        continue;
      }
      let left = size + pad;
      if (type === '0' && isRecording(name)) {
        found++;
        let opened = false, short = false;
        yield {
          name,
          open: async () => {
            if (size > cap) tooBig(cap);
            const out = collector(cap);
            opened = true;
            const got = await from.take(size, (c) => out.add(c));
            left -= got;
            if (got < size) { short = true; damaged('tar'); }
            return recordingBlob(out.blob());
          }
        };
        /* that has been said on this recording's line */
        if (short || from.broken) return;
        if (opened && left > pad) damaged('tar');
      } else if (type === '0' && isArchiveName(name)) inner++;
      if ((await from.take(left)) < left) damaged('tar');
    }
    if (!found) fail(inner ? NESTED : NOTHING);
  }

  /* gzip and zstd: a tar, or one recording */
  async function * unwrap(makeChunks, name, cap) {
    let report = null;
    const chunks = makeChunks((f) => { if (report) report(f); });
    const from = puller(chunks);
    try {
      const head = await from.bytes(512);
      if (isTar(head)) {
        for await (const it of untar(from, head, cap)) yield { name: it.name, open: (onProgress) => { report = onProgress; return it.open(); } };
        return;
      }
      yield {
        name,
        open: async (onProgress) => {
          report = onProgress;
          const out = collector(cap);
          out.add(head);
          await from.take(Infinity, (c) => out.add(c));
          return recordingBlob(out.blob());
        }
      };
    } finally {
      await chunks.return();
    }
  }

  /* ---------- zip ---------- */
  async function zipEntries(blob) {
    const tailAt = Math.max(0, blob.size - 65557 - 20), tail = await read(blob, tailAt, blob.size);
    let e = tail.length - 22;
    while (e >= 0 && u32(tail, e) !== 0x06054b50) e--;
    if (e < 0) fail('The zip file is incomplete: its index at the end is missing.');
    let count = u16(tail, e + 10), size = u32(tail, e + 12), off = u32(tail, e + 16);
    /* zip64 keeps the real figures in a second record */
    if (e >= 20 && u32(tail, e - 20) === 0x07064b50) {
      const at = u64(tail, e - 12), r = await read(blob, at, at + 56);
      if (r.length < 56 || u32(r, 0) !== 0x06064b50) damaged('zip');
      count = u64(r, 32); size = u64(r, 40); off = u64(r, 48);
    }
    if (off + size > blob.size || size > 64 * STEP) damaged('zip');
    const dir = await read(blob, off, off + size), out = [];
    for (let p = 0, n = 0; n < count; n++) {
      if (p + 46 > dir.length || u32(dir, p) !== 0x02014b50) damaged('zip');
      const flags = u16(dir, p + 8), method = u16(dir, p + 10), crc = u32(dir, p + 16);
      let packed = u32(dir, p + 20), full = u32(dir, p + 24), at = u32(dir, p + 42);
      const nameLen = u16(dir, p + 28), extraLen = u16(dir, p + 30), commentLen = u16(dir, p + 32);
      const name = text(dir.subarray(p + 46, p + 46 + nameLen));
      for (let x = p + 46 + nameLen, end = x + extraLen; x + 4 <= end; x += 4 + u16(dir, x + 2)) {
        if (u16(dir, x) !== 1) continue;
        let q = x + 4;
        if (full === 0xffffffff) { full = u64(dir, q); q += 8; }
        if (packed === 0xffffffff) { packed = u64(dir, q); q += 8; }
        if (at === 0xffffffff) at = u64(dir, q);
      }
      out.push({ name, flags, method, crc, packed, full, at });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return out;
  }
  async function zipData(blob, z, cap, onProgress) {
    if (z.flags & 1) fail('This file is encrypted in the zip. Zip it again without a password.');
    if (![0, 8, 93].includes(z.method)) fail('This file is compressed in the zip with a method that isn’t supported (number ' + z.method + '). Zip it again the ordinary way.');
    if (z.full > cap) tooBig(cap);
    const h = await read(blob, z.at, z.at + 30);
    if (h.length < 30 || u32(h, 0) !== 0x04034b50) damaged('zip');
    const from = z.at + 30 + u16(h, 26) + u16(h, 28);
    if (from + z.packed > blob.size) damaged('zip');
    const part = blob.slice(from, from + z.packed);
    if (z.method === 0 && z.packed !== z.full) damaged('zip');
    const chunks = z.method === 0 ? slices(part, onProgress) : z.method === 8 ? inflate(part, 'deflate-raw', 'zip', onProgress) : unzstd(part, cap, onProgress);
    const out = collector(Math.min(cap, z.full));
    let crc = 0, length = 0;
    for await (const c of chunks) {
      length += c.length;
      if (length > z.full) damaged('zip');
      crc = crc32(c, crc);
      out.add(c);
    }
    if (length !== z.full || crc !== z.crc) fail('The zip file is damaged: what came out doesn’t match its size and checksum.');
    return recordingBlob(out.blob());
  }

  /* ---------- every recording in a file ---------- */
  /* yields {name, open(onProgress) -> Blob}; open each before asking for the next. A file that is not an
   * archive comes back as it is. cap: the most one recording may unpack to */
  async function * recordings(blob, fileName, opts) {
    const cap = (opts && opts.cap) || MAX_BYTES;
    const kind = sniff(await read(blob, 0, 512));
    if (kind === null) { yield { name: fileName, open: async () => blob }; return; }
    if (kind === '7z' || kind === 'rar' || kind === 'xz' || kind === 'bz2') fail('This is a ' + kind + ' file, which isn’t supported. ' + SUPPORTED);
    if (kind === 'zip') {
      const entries = await zipEntries(blob), files = entries.filter((z) => isRecording(z.name));
      if (!files.length) fail(entries.some((z) => isArchiveName(z.name)) ? NESTED : NOTHING);
      for (const z of files) yield { name: z.name, open: (onProgress) => zipData(blob, z, cap, onProgress) };
      return;
    }
    if (kind === 'tar') {
      const from = puller(slices(blob)), head = await from.bytes(512);
      yield * untar(from, head, cap);
      return;
    }
    let name = fileName.replace(/\.(gz|zst|zstd)$/i, '').replace(/\.tgz$/i, '.tar');
    if (kind === 'gzip') {
      /* gzip may keep the name the file had */
      const h = await read(blob, 0, 1024);
      if (h[3] & 8) {
        const a = 10 + (h[3] & 4 ? 2 + u16(h, 10) : 0), b = h.indexOf(0, a);
        if (b > a) name = baseName(new TextDecoder('windows-1252').decode(h.subarray(a, b)));
      }
    }
    yield * unwrap((report) => (kind === 'gzip' ? inflate(blob, 'gzip', 'gzip', report) : unzstd(blob, cap, report)), name, cap);
  }

  const Unpack = { recordings, sniff, crc32, xxh64, baseName, UnpackError, MAX_BYTES };
  root.Unpack = Unpack;
  if (typeof module !== 'undefined' && module.exports) module.exports = Unpack;
})(typeof self !== 'undefined' ? self : globalThis);
