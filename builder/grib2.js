/* rgmeteo — minimal GRIB2 decoder: just enough to read NOMADS GFS wind subsets and ECMWF's open data.
 *
 * Scope on purpose: grid definition template 3.0 (regular lat/lon) + data representation
 * template 5.0 (simple packing, what the NOMADS grib-filter service re-encodes to) or 5.42
 * (CCSDS packing, what ECMWF sends, lib/aec.js). Never JPEG2000/complex packing, so it stays
 * pure-JS, zero-dependency (no Java grib2json, no wgrib2). If a message ever comes back with
 * another template we throw a clear error rather than guess.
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
  let drt = null, R = 0, E = 0, D = 0, nbits = 0, dataOff = null, dataLen = 0, gridPts = 0, ccsds = null;
  while (off < end) {
    if (buf.toString('latin1', off, off + 4) === '7777') { off += 4; break; }
    const secLen = buf.readUInt32BE(off);
    const secNum = buf[off + 4];
    if (secNum === 3) {                 // grid definition
      const gdt = buf.readUInt16BE(off + 12);
      if (gdt !== 0) throw new Error('grid template ' + gdt + ' unsupported (need 0, lat/lon)');
      g.nx = buf.readUInt32BE(off + 30);
      g.ny = buf.readUInt32BE(off + 34);
      g.la1 = signMag32(buf.readUInt32BE(off + 46)) / 1e6;   // GRIB2 lat/lon are sign-and-magnitude,
      g.lo1 = signMag32(buf.readUInt32BE(off + 50)) / 1e6;   // NOT two's complement (high bit = sign)
      g.la2 = signMag32(buf.readUInt32BE(off + 55)) / 1e6;
      g.lo2 = signMag32(buf.readUInt32BE(off + 59)) / 1e6;
      g.dx = buf.readUInt32BE(off + 63) / 1e6;
      g.dy = buf.readUInt32BE(off + 67) / 1e6;
      g.scanMode = buf[off + 71];
      gridPts = g.nx * g.ny;
    } else if (secNum === 4) {          // product definition — grab level for identification
      g.paramCategory = buf[off + 9];
      g.paramNumber = buf[off + 10];
      g.surfType1 = buf[off + 22];
      g.surfVal1 = buf.readUInt32BE(off + 24);
    } else if (secNum === 5) {          // data representation
      drt = buf.readUInt16BE(off + 9);
      if (drt !== 0 && drt !== 42) throw new Error('data template 5.' + drt + ' unsupported (only 5.0 and 5.42)');
      if (drt === 42) ccsds = { flags: buf[off + 21], block: buf[off + 22], rsi: buf.readUInt16BE(off + 23) };
      R = buf.readFloatBE(off + 11);
      E = signed16(buf.readUInt16BE(off + 15));
      D = signed16(buf.readUInt16BE(off + 17));
      nbits = buf[off + 19];
    } else if (secNum === 6 && drt === 42) {   // bitmap: ECMWF's fields cover the whole world, so there isn't one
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
  if (nbits === 0) {                    // constant field — every point equals R/10^D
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
