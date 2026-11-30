/* rgmeteo — CCSDS 121.0-B adaptive entropy decoding, the packing ECMWF uses inside GRIB2 (data
 * template 5.42). Pure JS, no dependencies.
 *   aecDecode(buf, start, len, n, bits, flags, blockSize, rsi) -> Uint32Array(n) */
const SE = [];                                              // second-extension codes: m -> [pair sum, first m with that sum]
for (let i = 0, k = 0; i <= 12; i++) { const first = k; for (let j = 0; j <= i; j++, k++) SE[k] = [i, first]; }
function aecDecode(buf, start, len, n, bits, flags, blockSize, rsi) {
  const PRE = !!(flags & 8), PAD = !!(flags & 32), RESTRICTED = !!(flags & 16);
  if (flags & 1) throw new Error('signed packing');
  const idLen = bits > 16 ? 5 : bits > 8 ? 4 : (RESTRICTED && bits <= 4) ? (bits <= 2 ? 1 : 2) : 3;
  const RAW = Math.pow(2, idLen) - 1, out = new Uint32Array(n), rsiN = rsi * blockSize;
  const xmax = Math.pow(2, bits) - 1, med = (xmax + 1) / 2, end = (start + len) * 8, r = new Float64Array(rsiN);
  let bit = start * 8;
  const get = (c) => {
    let v = 0;
    while (c > 0) {
      const o = bit & 7, t = Math.min(8 - o, c);
      v = v * (1 << t) + ((buf[bit >> 3] >> (8 - o - t)) & ((1 << t) - 1));
      bit += t; c -= t;
    }
    if (bit > end) throw new Error('it came through short');
    return v;
  };
  const zeros = () => {                                     // how many 0 bits before the next 1
    let z = 0;
    for (;;) {
      if (bit >= end) throw new Error('it came through short');
      const o = bit & 7, left = buf[bit >> 3] & (0xff >> o);
      if (!left) { z += 8 - o; bit += 8 - o; continue; }
      const k = Math.clz32(left) - 24 - o;
      bit += k + 1;
      return z + k;
    }
  };
  let p = 0;
  while (p < n) {
    r.fill(0);
    let q = 0;
    while (q < rsiN && p + q < n) {
      const ref = PRE && q === 0 ? 1 : 0, id = get(idLen);
      if (id === 0) {
        const second = get(1);
        if (ref) r[q++] = get(bits);
        if (second) {                                       // pairs of small values
          let i = ref;
          while (i < blockSize) {
            const m = zeros(), e = SE[m];
            if (!e) throw new Error('a code that doesn\'t exist');
            const d1 = m - e[1];
            if ((i & 1) === 0) { r[q++] = e[0] - d1; i++; }
            r[q++] = d1; i++;
          }
        } else {                                            // whole blocks of zero
          let blocks = zeros() + 1;
          if (blocks === 5) { const b = Math.floor(q / blockSize); blocks = Math.min(rsi - b, 64 - (b % 64)); }
          else if (blocks > 5) blocks--;
          q += blocks * blockSize - ref;
        }
      } else if (id === RAW) {
        for (let i = 0; i < blockSize; i++) r[q++] = get(bits);
      } else {                                              // high part counted in zeros, low part as plain bits
        const k = id - 1, c = blockSize - ref;
        if (ref) r[q++] = get(bits);
        const mul = Math.pow(2, k), q0 = q;
        for (let i = 0; i < c; i++) r[q0 + i] = zeros() * mul;
        if (k) for (let i = 0; i < c; i++) r[q0 + i] += get(k);
        q += c;
      }
    }
    const c = Math.min(q, n - p);
    if (PRE) {                                              // each value is stored as its change from the one before
      let x = r[0];
      out[p] = x;
      for (let i = 1; i < c; i++) {
        const d = r[i], odd = d % 2, half = Math.floor(d / 2) + odd, hi = x >= med, m = hi ? xmax - x : x;
        if (half <= m) x += odd ? -Math.floor(d / 2) - 1 : d / 2;
        else x = hi ? xmax - d : d;
        out[p + i] = x;
      }
    } else for (let i = 0; i < c; i++) out[p + i] = r[i];
    p += c;
    if (PAD) bit = (bit + 7) & ~7;
  }
  if (end - bit >= 64) throw new Error('bytes left over');
  return out;
}
module.exports = { aecDecode };
