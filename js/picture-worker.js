/* The heavy part of the pictures, off the main thread, with what the browser has built in.
 * Same rule as the local one: alpha 0 = nobody can see here, 1 = looked and nothing there,
 * 2+ = something.
 *   mrms    gzipped GRIB2 (PNG-packed, 16-bit, 0.01 degree) -> radar colors at 0.02 degree
 *   clouds  infrared gray -> white by how cold the tops are, warm ground clear
 *   tiles   RainViewer web-mercator tiles -> one equirect world picture
 */
'use strict';
const lerpStops = (stops, x) => {
  if (x <= stops[0][0]) return stops[0].slice(1);
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (x <= b[0]) { const t = (x - a[0]) / (b[0] - a[0]); return [1, 2, 3, 4].map((k) => a[k] + (b[k] - a[k]) * t); }
  }
  return stops[stops.length - 1].slice(1);
};
const DBZ = [
  [8, 130, 205, 225, 0], [13, 120, 205, 230, 150], [18, 60, 170, 210, 205], [24, 20, 130, 185, 225],
  [30, 10, 95, 150, 235], [34, 120, 190, 60, 240], [38, 255, 225, 40, 245], [43, 255, 170, 20, 250],
  [48, 255, 105, 20, 255], [53, 235, 30, 25, 255], [58, 170, 0, 20, 255], [64, 235, 70, 220, 255],
  [70, 255, 160, 255, 255], [75, 255, 255, 255, 255],
];
const DMIN = 8, DMAX = 75;
const RADAR = [[0, 0, 0, 0], [0, 0, 0, 1]];
for (let i = 2; i < 256; i++) {
  const c = lerpStops(DBZ, DMIN + (i - 2) / 253 * (DMAX - DMIN)).map(Math.round);
  c[3] = Math.max(2, c[3]);
  RADAR.push(c);
}
const unzip = async (bytes, how) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream(how))).arrayBuffer());
async function toPNG(W, H, px) {
  const cv = new OffscreenCanvas(W, H);
  cv.getContext('2d').putImageData(new ImageData(px, W, H), 0, 0);
  return cv.convertToBlob({ type: 'image/png' });
}
// 16-bit gray, non-interlaced PNG -> { w, h, row(y) } read row by row, so only two rows are held
async function gray16(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint32(0) !== 0x89504e47) throw new Error('not a PNG inside');
  let o = 8, w = 0, h = 0;
  const idat = [];
  while (o + 8 <= b.length) {
    const len = v.getUint32(o), name = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]), d = o + 8;
    if (name === 'IHDR') { w = v.getUint32(d); h = v.getUint32(d + 4); if (b[d + 8] !== 16 || b[d + 9] !== 0 || b[d + 12]) throw new Error('radar packing changed'); }
    else if (name === 'IDAT') idat.push(b.subarray(d, d + len));
    else if (name === 'IEND') break;
    o = d + len + 4;
  }
  const raw = await unzip(new Uint8Array(await new Blob(idat).arrayBuffer()), 'deflate'), n = w * 2;
  if (raw.length < (n + 1) * h) throw new Error('radar file is cut short');
  let prev = new Uint8Array(n), cur = new Uint8Array(n);
  return { w, h, row(y) {
    const t = prev; prev = cur; cur = t;
    const f = raw[y * (n + 1)], s = y * (n + 1) + 1;
    for (let x = 0; x < n; x++) {
      const a = x >= 2 ? cur[x - 2] : 0, up = y ? prev[x] : 0, c = y && x >= 2 ? prev[x - 2] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = up; else if (f === 3) p = (a + up) >> 1;
      else if (f === 4) { const q = a + up - c, pa = Math.abs(q - a), pb = Math.abs(q - up), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
      cur[x] = raw[s + x] + p;
    }
    return cur;
  } };
}
async function mrms({ blob }) {
  const b = await unzip(new Uint8Array(await blob.arrayBuffer()), 'gzip'), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint32(0) !== 0x47524942) throw new Error('not GRIB');
  let o = 16, R = 0, E = 0, D = 0, img = null;
  while (v.getUint32(o) !== 0x37373737) {
    const len = v.getUint32(o), sec = b[o + 4];
    if (len <= 0) throw new Error('bad section');
    if (sec === 5) {
      if (v.getUint16(o + 9) !== 41) throw new Error('packing changed to 5.' + v.getUint16(o + 9));
      const s16 = (u) => (u & 0x8000 ? -(u & 0x7fff) : u);
      R = v.getFloat32(o + 11); E = s16(v.getUint16(o + 15)); D = s16(v.getUint16(o + 17));
    } else if (sec === 7) img = await gray16(b.slice(o + 5, o + len));
    o += len;
  }
  const sE = Math.pow(2, E), sD = Math.pow(10, D), lut = new Uint8Array(65536);
  for (let i = 0; i < 65536; i++) {
    const dbz = (R + i * sE) / sD;
    lut[i] = dbz <= -900 ? 0 : dbz < DMIN ? 1 : Math.min(255, 2 + Math.round((dbz - DMIN) / (DMAX - DMIN) * 253));
  }
  const W = img.w >> 1, H = img.h >> 1, idx = new Uint8Array(W * H);
  for (let y = 0; y < H * 2; y++) {
    const r = img.row(y), oy = (y >> 1) * W;
    for (let x = 0; x < W * 2; x++) { const i = lut[(r[x * 2] << 8) | r[x * 2 + 1]], q = oy + (x >> 1); if (i > idx[q]) idx[q] = i; }
  }
  const px = new Uint8ClampedArray(W * H * 4);
  for (let i = 0, p = 0; i < idx.length; i++, p += 4) { const c = RADAR[idx[i]]; px[p] = c[0]; px[p + 1] = c[1]; px[p + 2] = c[2]; px[p + 3] = c[3]; }
  return toPNG(W, H, px);
}
async function pixels(blob) {
  const bm = await createImageBitmap(blob), cv = new OffscreenCanvas(bm.width, bm.height), x = cv.getContext('2d');
  x.globalCompositeOperation = 'copy'; x.drawImage(bm, 0, 0);
  return x.getImageData(0, 0, bm.width, bm.height);
}
async function clouds({ blob }) {
  const im = await pixels(blob), d = im.data;
  for (let p = 0; p < d.length; p += 4) {
    if (d[p + 3] < 128) { d[p] = d[p + 1] = d[p + 2] = d[p + 3] = 0; continue; }
    const t = Math.max(0, Math.min(1, (d[p] - 92) / 100)), a = t * t * (3 - 2 * t), g = Math.round(205 + 50 * t);
    d[p] = d[p + 1] = g; d[p + 2] = Math.min(255, g + 4); d[p + 3] = Math.max(1, Math.round(a * 245));
  }
  return toPNG(im.width, im.height, d);
}
async function tiles({ list, W }) {
  const ts = 512, MW = 4 * ts, H = W / 2, merc = new Uint8ClampedArray(MW * MW * 4);
  for (const t of list) {
    const im = await pixels(t.blob);
    if (im.width !== ts || im.height !== ts) throw new Error('tile size changed');
    for (let r = 0; r < ts; r++) merc.set(im.data.subarray(r * ts * 4, (r + 1) * ts * 4), ((t.y * ts + r) * MW + t.x * ts) * 4);
  }
  const out = new Uint8ClampedArray(W * H * 4);
  for (let py = 0; py < H; py++) {
    const lat = 90 - (py + 0.5) / H * 180;
    if (Math.abs(lat) > 85.05) continue;
    const r = lat * Math.PI / 180, yn = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2;
    const myf = Math.max(0, Math.min(MW - 1.001, yn * MW - 0.5)), y0 = myf | 0, fy = myf - y0;
    for (let px = 0; px < W; px++) {
      const mxf = Math.max(0, Math.min(MW - 1.001, (px + 0.5) / W * MW - 0.5)), x0 = mxf | 0, fx = mxf - x0;
      let R = 0, G = 0, B = 0, A = 0;
      for (let k = 0; k < 4; k++) {
        const s = ((y0 + (k >> 1)) * MW + x0 + (k & 1)) * 4, a = merc[s + 3] * (k & 1 ? fx : 1 - fx) * (k & 2 ? fy : 1 - fy);
        if (merc[s + 3] > 1) { R += merc[s] * a; G += merc[s + 1] * a; B += merc[s + 2] * a; A += a; }
      }
      if (A >= 2) { const o = (py * W + px) * 4; out[o] = R / A; out[o + 1] = G / A; out[o + 2] = B / A; out[o + 3] = A; }
    }
  }
  return toPNG(W, H, out);
}
self.onmessage = async (e) => {
  const { id, job, args } = e.data;
  try {
    if (typeof DecompressionStream === 'undefined' || typeof OffscreenCanvas === 'undefined') throw new Error('this browser is too old for it');
    self.postMessage({ id, blob: await (job === 'mrms' ? mrms(args) : job === 'clouds' ? clouds(args) : tiles(args)) });
  } catch (err) { self.postMessage({ id, error: String((err && err.message) || err) }); }
};
