function decodeAll(buf) {
  const out = [];
  let off = 0;
  while (off + 4 <= buf.length) {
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
  let off = start + 16;
  const g = { discipline };
  let drt = null, R = 0, E = 0, D = 0, nbits = 0, dataOff = null, dataLen = 0, gridPts = 0;
  while (off < end) {
    if (buf.toString('latin1', off, off + 4) === '7777') { off += 4; break; }
    const secLen = buf.readUInt32BE(off);
    const secNum = buf[off + 4];
    if (secNum === 3) {
      const gdt = buf.readUInt16BE(off + 12);
      if (gdt !== 0) throw new Error('grid template ' + gdt + ' unsupported (need 0, lat/lon)');
      g.nx = buf.readUInt32BE(off + 30);
      g.ny = buf.readUInt32BE(off + 34);
      g.la1 = signMag32(buf.readUInt32BE(off + 46)) / 1e6;
      g.lo1 = signMag32(buf.readUInt32BE(off + 50)) / 1e6;
      g.la2 = signMag32(buf.readUInt32BE(off + 55)) / 1e6;
      g.lo2 = signMag32(buf.readUInt32BE(off + 59)) / 1e6;
      g.dx = buf.readUInt32BE(off + 63) / 1e6;
      g.dy = buf.readUInt32BE(off + 67) / 1e6;
      g.scanMode = buf[off + 71];
      gridPts = g.nx * g.ny;
    } else if (secNum === 4) {
      g.paramCategory = buf[off + 9];
      g.paramNumber = buf[off + 10];
      g.surfType1 = buf[off + 22];
      g.surfVal1 = buf.readUInt32BE(off + 24);
    } else if (secNum === 5) {
      drt = buf.readUInt16BE(off + 9);
      if (drt !== 0) throw new Error('data template 5.' + drt + ' unsupported (filter should return 5.0 simple packing)');
      R = buf.readFloatBE(off + 11);
      E = signed16(buf.readUInt16BE(off + 15));
      D = signed16(buf.readUInt16BE(off + 17));
      nbits = buf[off + 19];
    } else if (secNum === 7) {
      dataOff = off + 5; dataLen = secLen - 5;
    }
    if (secLen <= 0) throw new Error('bad section length at ' + off);
    off += secLen;
  }
  const scaleE = Math.pow(2, E), scaleD = Math.pow(10, D);
  const n = gridPts;
  const values = new Float32Array(n);
  if (nbits === 0) {
    values.fill(R / scaleD);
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
