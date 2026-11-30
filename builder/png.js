/* rgmeteo — a small PNG reader + writer on Node's own zlib. No packages.
 * Reads: non-interlaced, 8-bit gray / palette / gray+alpha / RGB / RGBA, and 16-bit gray
 * (what MRMS packs its radar in). Anything else throws instead of guessing.
 * Writes: 8-bit palette (with per-color alpha) and 8-bit RGBA. */
const zlib = require('zlib');
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
// -> { w, h, bits, type, channels, px (Buffer, rows back to back), plte, trns }
function read(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let o = 8, w, h, bits, type, plte = null, trns = null;
  const idat = [];
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o), name = buf.toString('latin1', o + 4, o + 8), d = o + 8;
    if (name === 'IHDR') {
      w = buf.readUInt32BE(d); h = buf.readUInt32BE(d + 4); bits = buf[d + 8]; type = buf[d + 9];
      if (buf[d + 12]) throw new Error('interlaced PNG unsupported');
    } else if (name === 'PLTE') plte = buf.subarray(d, d + len);
    else if (name === 'tRNS') trns = buf.subarray(d, d + len);
    else if (name === 'IDAT') idat.push(buf.subarray(d, d + len));
    else if (name === 'IEND') break;
    o = d + len + 4;
  }
  const channels = CHANNELS[type];
  if (!channels || !(bits === 8 || (bits === 16 && type === 0))) throw new Error(`PNG type ${type} at ${bits} bits unsupported`);
  const bpp = channels * bits / 8, row = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < (row + 1) * h) throw new Error('PNG is cut short');
  const px = Buffer.allocUnsafe(row * h);
  for (let y = 0, s = 0; y < h; y++) {
    const f = raw[s++], p = y * row, up = p - row;
    if (f === 0) raw.copy(px, p, s, s + row);
    else if (f === 1) {
      for (let x = 0; x < bpp; x++) px[p + x] = raw[s + x];
      for (let x = bpp; x < row; x++) px[p + x] = raw[s + x] + px[p + x - bpp];
    } else if (f === 2) {
      for (let x = 0; x < row; x++) px[p + x] = raw[s + x] + (y ? px[up + x] : 0);
    } else if (f === 3) {
      for (let x = 0; x < row; x++) px[p + x] = raw[s + x] + (((x >= bpp ? px[p + x - bpp] : 0) + (y ? px[up + x] : 0)) >> 1);
    } else if (f === 4) {
      for (let x = 0; x < row; x++) {
        const a = x >= bpp ? px[p + x - bpp] : 0, b = y ? px[up + x] : 0, c = y && x >= bpp ? px[up + x - bpp] : 0;
        const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c);
        px[p + x] = raw[s + x] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
    } else throw new Error('bad PNG row filter ' + f);
    s += row;
  }
  return { w, h, bits, type, channels, px, plte, trns };
}
// Any readable 8-bit picture as RGBA.
function rgba(img) {
  const { w, h, type, px, plte, trns } = img, n = w * h;
  if (img.bits !== 8) throw new Error('rgba() wants 8 bits');
  if (type === 6) return px;
  const out = Buffer.allocUnsafe(n * 4);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    if (type === 3) { const k = px[i] * 3; out[o] = plte[k]; out[o + 1] = plte[k + 1]; out[o + 2] = plte[k + 2]; out[o + 3] = trns && px[i] < trns.length ? trns[px[i]] : 255; }
    else if (type === 0) { out[o] = out[o + 1] = out[o + 2] = px[i]; out[o + 3] = 255; }
    else if (type === 4) { out[o] = out[o + 1] = out[o + 2] = px[i * 2]; out[o + 3] = px[i * 2 + 1]; }
    else { out[o] = px[i * 3]; out[o + 1] = px[i * 3 + 1]; out[o + 2] = px[i * 3 + 2]; out[o + 3] = 255; }
  }
  return out;
}
const CRC = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; }
function crc(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(name, data) {
  const out = Buffer.allocUnsafe(data.length + 12);
  out.writeUInt32BE(data.length, 0); out.write(name, 4, 'latin1'); data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
}
function write(w, h, type, bpp, px, extra = []) {
  const row = w * bpp, raw = Buffer.allocUnsafe((row + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (row + 1)] = 0; px.copy(raw, y * (row + 1) + 1, y * row, (y + 1) * row); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = type;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', ihdr), ...extra,
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}
// palette = [[r,g,b,a], ...] up to 256 colors, px = one index per pixel
function writeIndexed(w, h, px, palette) {
  const plte = Buffer.alloc(palette.length * 3), trns = Buffer.alloc(palette.length);
  palette.forEach((c, i) => { plte[i * 3] = c[0]; plte[i * 3 + 1] = c[1]; plte[i * 3 + 2] = c[2]; trns[i] = c[3]; });
  return write(w, h, 3, 1, px, [chunk('PLTE', plte), chunk('tRNS', trns)]);
}
const writeRGBA = (w, h, px) => write(w, h, 6, 4, px);
module.exports = { read, rgba, writeIndexed, writeRGBA };
