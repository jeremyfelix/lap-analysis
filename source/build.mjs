#!/usr/bin/env node
// Builds dist/lap-analysis.html and the macOS launcher bundle. Needs only node.
import { readFileSync, writeFileSync, mkdirSync, chmodSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = dirname(fileURLToPath(import.meta.url));
const src = (f) => readFileSync(join(root, 'src', f), 'utf8');
const inline = (s) => s.replace(/<\/(script|style)/gi, '<\\/$1').trimEnd();

const parts = {
  CSS: src('style.css'),
  D3_LICENSE: '/*! D3 v7.9.2\n' + src('vendor/d3.LICENSE').replace(/\*\//g, '* /') + '*/',
  D3: src('vendor/d3.min.js'),
  FZSTD_LICENSE: '/*! fzstd v0.1.1\n' + src('vendor/fzstd.LICENSE').replace(/\*\//g, '* /') + '*/',
  FZSTD: src('vendor/fzstd.min.js'), UNPACK: src('unpack.js'), IBT: src('ibt.js'), ANALYSIS: src('analysis.js'), SYNC: src('sync.js'), STORE: src('store.js'), VIDEO: src('video.js'), UI: src('ui.js'), TIPS: src('tips.js'), MAPVIEW: src('mapview.js')
};
const html = src('index.template.html').replace(/\/\*\{\{(\w+)\}\}\*\//g, (_, k) => {
  if (!(k in parts)) throw new Error('unknown placeholder ' + k);
  return inline(parts[k]);
});

/* ---------- icon: a lap trace on a dark tile ---------- */
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4), crc = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]);
  len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, rgba) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 6;
  const rows = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
/* closed curve through a few control points (Catmull-Rom), in 0..1 coordinates */
const CONTROL = [[.22, .70], [.22, .36], [.33, .24], [.47, .33], [.56, .47], [.66, .44], [.69, .27], [.79, .26], [.82, .45], [.76, .70], [.60, .76], [.38, .76]];
const LINE = CONTROL.flatMap((_, i) => {
  const p = [-1, 0, 1, 2].map((k) => CONTROL[(i + k + CONTROL.length) % CONTROL.length]);
  return Array.from({ length: 24 }, (_, j) => {
    const t = j / 24;
    return [0, 1].map((a) => 0.5 * (2 * p[1][a] + (p[2][a] - p[0][a]) * t + (2 * p[0][a] - 5 * p[1][a] + 4 * p[2][a] - p[3][a]) * t * t + (3 * p[1][a] - p[0][a] - 3 * p[2][a] + p[3][a]) * t * t * t));
  });
});
function segDistance(x, y, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}
function draw(size) {
  const px = Buffer.alloc(size * size * 4), aa = 1 / size, half = Math.max(0.038, 0.75 / size);
  const cover = (d) => Math.max(0, Math.min(1, 0.5 - d / aa));
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = (i + 0.5) / size, y = (j + 0.5) / size;
    const qx = Math.abs(x - 0.5) - (0.41 - 0.18), qy = Math.abs(y - 0.5) - (0.41 - 0.18);
    const tile = cover(Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 0.18);
    if (!tile) continue;
    let color = [31, 30, 29], best = 1, at = 0;
    for (let s = 0; s < LINE.length; s++) { const d = segDistance(x, y, LINE[s], LINE[(s + 1) % LINE.length]); if (d < best) { best = d; at = s; } }
    const mix = (c, a) => { color = color.map((v, k) => v + (c[k] - v) * a); };
    mix(at < LINE.length * 0.45 ? [90, 159, 240] : [240, 128, 80], cover(best - half));
    mix([255, 255, 255], cover(Math.hypot(x - LINE[0][0], y - LINE[0][1]) - half * 1.5));
    px.set([...color.map(Math.round), Math.round(tile * 255)], (j * size + i) * 4);
  }
  return png(size, px);
}
function icns() {
  const cache = new Map(), at = (n) => cache.get(n) || (cache.set(n, draw(n)), cache.get(n));
  const entries = [['icp4', 16], ['icp5', 32], ['icp6', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024], ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512]]
    .map(([type, size]) => {
      const data = at(size), head = Buffer.alloc(8);
      head.write(type); head.writeUInt32BE(data.length + 8, 4);
      return Buffer.concat([head, data]);
    });
  const head = Buffer.alloc(8);
  head.write('icns'); head.writeUInt32BE(8 + entries.reduce((a, e) => a + e.length, 0), 4);
  return Buffer.concat([head, ...entries]);
}

const dist = join(root, 'dist'), app = join(dist, 'Lap Analysis.app'), contents = join(app, 'Contents');
rmSync(app, { recursive: true, force: true });
mkdirSync(join(contents, 'MacOS'), { recursive: true });
mkdirSync(join(contents, 'Resources'), { recursive: true });
writeFileSync(join(dist, 'lap-analysis.html'), html);
writeFileSync(join(contents, 'Resources', 'lap-analysis.html'), html);
writeFileSync(join(contents, 'Resources', 'icon.icns'), icns());
writeFileSync(join(contents, 'Info.plist'), readFileSync(join(root, 'mac', 'Info.plist')));
const exe = join(contents, 'MacOS', 'lap-analysis');
writeFileSync(exe, readFileSync(join(root, 'mac', 'lap-analysis.sh')));
chmodSync(exe, 0o755);
console.log('built', join(dist, 'lap-analysis.html'), (html.length / 1024).toFixed(0) + ' KB');
