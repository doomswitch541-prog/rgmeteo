function contourLevel(field, header, level, out, majorEvery) {
  const { nx, ny, lo1, la1, dx, dy } = header;
  const major = (Math.round(level) % majorEvery) === 0;
  const V = (i, j) => field[j * nx + (((i % nx) + nx) % nx)];
  for (let j = 0; j < ny - 1; j++) {
    const latT = la1 - j * dy, latB = la1 - (j + 1) * dy;
    for (let i = 0; i < nx; i++) {
      const lonL = lo1 + i * dx, lonR = lo1 + (i + 1) * dx;
      const v00 = V(i, j), v10 = V(i + 1, j), v11 = V(i + 1, j + 1), v01 = V(i, j + 1);
      let idx = 0;
      if (v00 > level) idx |= 8;
      if (v10 > level) idx |= 4;
      if (v11 > level) idx |= 2;
      if (v01 > level) idx |= 1;
      if (idx === 0 || idx === 15) continue;
      const T = () => [lonL + (level - v00) / (v10 - v00) * dx, latT];
      const R = () => [lonR, latT - (level - v10) / (v11 - v10) * dy];
      const B = () => [lonL + (level - v01) / (v11 - v01) * dx, latB];
      const L = () => [lonL, latT - (level - v00) / (v01 - v00) * dy];
      const push = (p, q) => out.push({ a: p, b: q, major, lv: level });
      switch (idx) {
        case 1: case 14: push(L(), B()); break;
        case 2: case 13: push(B(), R()); break;
        case 3: case 12: push(L(), R()); break;
        case 4: case 11: push(T(), R()); break;
        case 6: case 9: push(T(), B()); break;
        case 7: case 8: push(L(), T()); break;
        case 5: push(L(), T()); push(B(), R()); break;
        case 10: push(T(), R()); push(L(), B()); break;
      }
    }
  }
}
function isobarSegments(field, header, opts) {
  const step = (opts && opts.step) || 2, majorEvery = (opts && opts.majorEvery) || 20;
  let min = Infinity, max = -Infinity;
  for (const v of field) { if (v < min) min = v; if (v > max) max = v; }
  if (!isFinite(min) || !isFinite(max)) return [];
  const lo = Math.ceil(min / step) * step, hi = Math.floor(max / step) * step, out = [];
  for (let level = lo; level <= hi; level += step) contourLevel(field, header, level, out, majorEvery);
  return out;
}
function pressureCenters(field, header, opts) {
  const promFloor = (opts && opts.prom) || 4, cap = (opts && opts.cap) || 40;
  const { nx, ny, lo1, la1, dx, dy } = header;
  const V = (i, j) => field[j * nx + (((i % nx) + nx) % nx)];
  const win = Math.max(4, Math.round(7 / Math.max(0.5, dx)));
  const cands = [];
  for (let j = win; j < ny - win; j++) {
    for (let i = 0; i < nx; i++) {
      const c = V(i, j); if (!isFinite(c)) continue;
      let isMax = true, isMin = true, sum = 0, cnt = 0;
      for (let dj = -win; dj <= win && (isMax || isMin); dj++)
        for (let di = -win; di <= win; di++) {
          if (!di && !dj) continue;
          const n = V(i + di, j + dj); sum += n; cnt++;
          if (n >= c) isMax = false; if (n <= c) isMin = false;
        }
      if (!isMax && !isMin) continue;
      const prom = Math.abs(c - sum / cnt);
      if (prom < promFloor) continue;
      cands.push({ lon: (((lo1 + i * dx) % 360) + 540) % 360 - 180, lat: la1 - j * dy, val: c, type: isMax ? 'H' : 'L', prom });
    }
  }
  cands.sort((a, b) => b.prom - a.prom);
  const kept = [];
  for (const c of cands) {
    if (kept.length >= cap) break;
    if (kept.some(k => Math.abs(k.lat - c.lat) < 11 && Math.abs(((k.lon - c.lon + 540) % 360) - 180) < 11)) continue;
    kept.push(c);
  }
  return kept;
}
window.rgIsobarSegments = isobarSegments;
window.rgPressureCenters = pressureCenters;
