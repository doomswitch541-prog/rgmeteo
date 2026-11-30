/* rgmeteo — one forecast hour of one level as a small file. Each value is rounded to its step
 * (0.9 mph, 0.7 degrees F, 0.1 mb), stored as the change from its neighbor to the west with the sign
 * folded in, low bytes and high bytes apart, and gzipped. public/js/windpack.js reads it back.
 *   [uint32 header length][header JSON][low bytes][high bytes]   all of it gzipped */
const zlib = require('zlib');
const STEP = { u: 0.4, v: 0.4, t: 0.4, rh: 2, mslp: 0.1, cape: 20, hgt: 2, elev: 4, h: 4, e: 4, r: 3, p: 0.5, d: 0.4 };   // m/s, m/s, °C, %, hPa, J/kg, m, m
function pack(frame, header) {
  const n = header.nx * header.ny, keys = Object.keys(frame).filter((k) => STEP[k.split(':')[0]]);
  const low = Buffer.alloc(n * keys.length), high = Buffer.alloc(n * keys.length);
  keys.forEach((k, f) => {
    const a = frame[k], step = STEP[k.split(':')[0]];
    if (a.length !== n) throw new Error(`${k} has ${a.length} values, wanted ${n}`);
    for (let y = 0; y < header.ny; y++) {
      let prev = y ? Math.round(a[(y - 1) * header.nx] / step) : 0;   // a row starts from the row above it
      for (let x = 0; x < header.nx; x++) {
        const i = y * header.nx + x, q = Math.round(a[i] / step), c = q - prev, d = ((c << 1) ^ (c >> 31)) & 0xffff;
        low[f * n + i] = d & 255; high[f * n + i] = d >> 8; prev = q;
      }
    }
  });
  const head = Buffer.from(JSON.stringify({ nx: header.nx, ny: header.ny, fields: keys.map((k) => [k, STEP[k.split(':')[0]]]) }));
  const len = Buffer.alloc(4); len.writeUInt32LE(head.length);
  return zlib.gzipSync(Buffer.concat([len, head, low, high]), { level: 9 });
}
module.exports = { pack };
