/* rgmeteo — minimal GRIB2 decoder: just enough to read NOMADS GFS wind subsets and ECMWF's open data.
 *
 * Scope on purpose: grid definition template 3.0 (regular lat/lon) or 3.30 (HRRR's Lambert grid) +
 * data representation template 5.0 (simple packing, what the NOMADS grib-filter service re-encodes
 * to), 5.42 (CCSDS packing, what ECMWF sends, lib/aec.js) or 5.2/5.3 (complex packing, with or without
 * spatial differences, what HRRR sends). Never JPEG2000, so it stays pure-JS, zero-dependency (no
 * Java grib2json, no wgrib2). If a message ever comes back with another template we throw a clear
 * error rather than guess.
 *
 * decodeMessage(buf, offset) -> { next, header, values } for one GRIB2 message.
 * decodeAll(buf) -> [ message, ... ].  values[j*nx+i], row j from la1 stepping by ±dy.
 */
const { aecDecode } = require('./aec');
function decodeAll(buf) {
  const out = [];
  let off = 0;
  while (off + 4 <= buf.length) {
    // find next "GRIB"
    if (buf.toString('latin1', off, off + 4) !== 'GRIB') { off++; continue; }
    const msg = decodeMessage(buf, off);
    out.push(msg);
    off = msg.next;
  }
  return out;
}
function decodeMessage(buf, start) {
  if (buf.toString('latin1', start, start + 4) !== 'GRIB') throw new Error('not a GRIB message at ' + start);
  const discipline = buf[start + 6];
  const edition = buf[start + 7];
  if (edition !== 2) throw new Error('GRIB edition ' + edition + ' unsupported (need 2)');
  const totalLen = Number(buf.readBigUInt64BE(start + 8));
  const end = start + totalLen;
  let off = start + 16;                 // after section 0 (16 octets)
  const g = { discipline };
  let drt = null, R = 0, E = 0, D = 0, nbits = 0, dataOff = null, dataLen = 0, gridPts = 0, ccsds = null, groups = null;
  while (off < end) {
    if (buf.toString('latin1', off, off + 4) === '7777') { off += 4; break; }
    const secLen = buf.readUInt32BE(off);
    const secNum = buf[off + 4];
    if (secNum === 3) {                 // grid definition
      const gdt = buf.readUInt16BE(off + 12);
      if (gdt !== 0 && gdt !== 30) throw new Error('grid template ' + gdt + ' unsupported (need 0, lat/lon, or 30, Lambert)');
      g.grid = gdt;
      g.nx = buf.readUInt32BE(off + 30);
      g.ny = buf.readUInt32BE(off + 34);
      gridPts = g.nx * g.ny;
      if (gdt === 30) {                 // Lambert conformal: the two standard latitudes, the upright longitude, meters apart
        g.la1 = signMag32(buf.readUInt32BE(off + 38)) / 1e6; g.lo1 = signMag32(buf.readUInt32BE(off + 42)) / 1e6;
        g.lov = signMag32(buf.readUInt32BE(off + 51)) / 1e6;
        g.dx = buf.readUInt32BE(off + 55) / 1e3; g.dy = buf.readUInt32BE(off + 59) / 1e3;
        g.scanMode = buf[off + 64];
        g.latin1 = signMag32(buf.readUInt32BE(off + 65)) / 1e6; g.latin2 = signMag32(buf.readUInt32BE(off + 69)) / 1e6;
        off += secLen; continue;
      }
      g.la1 = signMag32(buf.readUInt32BE(off + 46)) / 1e6;   // GRIB2 lat/lon are sign-and-magnitude,
      g.lo1 = signMag32(buf.readUInt32BE(off + 50)) / 1e6;   // NOT two's complement (high bit = sign)
      g.la2 = signMag32(buf.readUInt32BE(off + 55)) / 1e6;
      g.lo2 = signMag32(buf.readUInt32BE(off + 59)) / 1e6;
      g.dx = buf.readUInt32BE(off + 63) / 1e6;
      g.dy = buf.readUInt32BE(off + 67) / 1e6;
      g.scanMode = buf[off + 71];
    } else if (secNum === 4) {          // product definition — grab level for identification
      g.paramCategory = buf[off + 9];
      g.paramNumber = buf[off + 10];
      g.surfType1 = buf[off + 22];
      g.surfVal1 = buf.readUInt32BE(off + 24);
    } else if (secNum === 5) {          // data representation
      drt = buf.readUInt16BE(off + 9);
      if (![0, 2, 3, 42].includes(drt)) throw new Error('data template 5.' + drt + ' unsupported (only 5.0, 5.2, 5.3 and 5.42)');
      if (drt === 2 || drt === 3) groups = { missing: buf[off + 22], n: buf.readUInt32BE(off + 31), width0: buf[off + 35], widthBits: buf[off + 36], len0: buf.readUInt32BE(off + 37), lenStep: buf[off + 41], lastLen: buf.readUInt32BE(off + 42), lenBits: buf[off + 46], order: drt === 3 ? buf[off + 47] : 0, extra: drt === 3 ? buf[off + 48] : 0 };
      if (drt === 42) ccsds = { flags: buf[off + 21], block: buf[off + 22], rsi: buf.readUInt16BE(off + 23) };
      R = buf.readFloatBE(off + 11);
      E = signed16(buf.readUInt16BE(off + 15));
      D = signed16(buf.readUInt16BE(off + 17));
      nbits = buf[off + 19];
    } else if (secNum === 6 && drt !== 0) {    // bitmap: ECMWF's and HRRR's fields are full, so there isn't one
      if (buf[off + 5] !== 255) throw new Error('a field with holes in it');
    } else if (secNum === 7) {          // data
      dataOff = off + 5; dataLen = secLen - 5;
    }
    if (secLen <= 0) throw new Error('bad section length at ' + off);
    off += secLen;
  }
  // unpack simple-packed values: value = (R + X * 2^E) / 10^D
  const scaleE = Math.pow(2, E), scaleD = Math.pow(10, D);
  const n = gridPts;
  const values = new Float32Array(n);
  if (groups) {
    const X = unpackGroups(buf, dataOff, dataLen, n, nbits, groups);
    for (let k = 0; k < n; k++) values[k] = (R + X[k] * scaleE) / scaleD;
  } else if (nbits === 0) {             // constant field — every point equals R/10^D
    values.fill(R / scaleD);
  } else if (ccsds) {
    const X = aecDecode(buf, dataOff, dataLen, n, nbits, ccsds.flags, ccsds.block, ccsds.rsi);
    for (let k = 0; k < n; k++) values[k] = (R + X[k] * scaleE) / scaleD;
  } else {
    let bitPos = 0;
    const mask = nbits;
    for (let k = 0; k < n; k++) {
      const X = readBits(buf, dataOff, bitPos, mask);
      values[k] = (R + X * scaleE) / scaleD;
      bitPos += mask;
    }
  }
  return { next: end, header: g, values };
}
// Complex packing: the values come in groups, each with its own lowest value and its own number of bits, and
// (5.3) what's stored is how the change changes from one point to the next.
function unpackGroups(buf, start, len, n, refBits, g) {
  if (g.missing) throw new Error('a field with holes in it');
  let bit = start * 8;
  const end = (start + len) * 8;
  const get = (c) => {
    let v = 0;
    while (c > 0) {
      const o = bit & 7, t = Math.min(8 - o, c);
      v = v * (1 << t) + ((buf[bit >> 3] >> (8 - o - t)) & ((1 << t) - 1));
      bit += t; c -= t;
    }
    return v;
  };
  const even = () => { bit = (bit + 7) & ~7; };
  const signed = (octets) => { const neg = get(1), v = get(octets * 8 - 1); return neg ? -v : v; };
  const first = [];
  for (let i = 0; i < g.order; i++) first.push(signed(g.extra));
  const least = g.order ? signed(g.extra) : 0;
  const ref = new Float64Array(g.n), width = new Uint8Array(g.n), size = new Uint32Array(g.n);
  for (let i = 0; i < g.n; i++) ref[i] = refBits ? get(refBits) : 0;
  even();
  for (let i = 0; i < g.n; i++) width[i] = g.width0 + (g.widthBits ? get(g.widthBits) : 0);
  even();
  for (let i = 0; i < g.n; i++) size[i] = g.len0 + (g.lenBits ? get(g.lenBits) : 0) * g.lenStep;
  even();
  size[g.n - 1] = g.lastLen;
  const X = new Float64Array(n);
  let k = 0;
  for (let i = 0; i < g.n; i++) {
    const w = width[i], r = ref[i], to = k + size[i];
    if (to > n) throw new Error('more points than the grid has');
    if (w) for (; k < to; k++) X[k] = r + get(w); else for (; k < to; k++) X[k] = r;
  }
  if (k !== n || bit > end || end - bit >= 64) throw new Error(k !== n || bit > end ? 'it came through short' : 'bytes left over');
  if (g.order === 1) { X[0] = first[0]; for (let i = 1; i < n; i++) X[i] += least + X[i - 1]; }
  else if (g.order === 2) { X[0] = first[0]; X[1] = first[1]; for (let i = 2; i < n; i++) X[i] += least + 2 * X[i - 1] - X[i - 2]; }
  else if (g.order) throw new Error('order ' + g.order + ' differences');
  return X;
}
function signed16(u) { return (u & 0x8000) ? -(u & 0x7fff) : u; }
function signMag32(u) { return (u & 0x80000000) ? -(u & 0x7fffffff) : u; }
// Read `len` bits (len <= 32) as an unsigned int, big-endian bit order, from base+bit.
function readBits(buf, base, bit, len) {
  let v = 0;
  for (let i = 0; i < len; i++) {
    const b = bit + i;
    const byte = buf[base + (b >> 3)];
    const bitVal = (byte >> (7 - (b & 7))) & 1;
    v = (v << 1) | bitVal;
  }
  return v >>> 0;
}
module.exports = { decodeAll, decodeMessage };
