const zlib = require('zlib');
const STEP = { u: 0.4, v: 0.4, t: 0.4, rh: 2, mslp: 0.1, cape: 20, hgt: 2 };
function pack(frame, header) {
  const n = header.nx * header.ny, keys = Object.keys(STEP).filter((k) => frame[k]);
  const low = Buffer.alloc(n * keys.length), high = Buffer.alloc(n * keys.length);
  keys.forEach((k, f) => {
    const a = frame[k], step = STEP[k];
    if (a.length !== n) throw new Error(`${k} has ${a.length} values, wanted ${n}`);
    for (let y = 0; y < header.ny; y++) {
      let prev = y ? Math.round(a[(y - 1) * header.nx] / step) : 0;
      for (let x = 0; x < header.nx; x++) {
        const i = y * header.nx + x, q = Math.round(a[i] / step), c = q - prev, d = ((c << 1) ^ (c >> 31)) & 0xffff;
        low[f * n + i] = d & 255; high[f * n + i] = d >> 8; prev = q;
      }
    }
  });
  const head = Buffer.from(JSON.stringify({ nx: header.nx, ny: header.ny, fields: keys.map((k) => [k, STEP[k]]) }));
  const len = Buffer.alloc(4); len.writeUInt32LE(head.length);
  return zlib.gzipSync(Buffer.concat([len, head, low, high]), { level: 9 });
}
module.exports = { pack };
