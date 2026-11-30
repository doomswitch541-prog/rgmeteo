/* rgmeteo — contour lines via marching squares. Works on ANY scalar field on the client grid:
 * MSLP (surface isobars, hPa) OR geopotential height (upper-level height contours, m). Produces
 * line segments in lon/lat that the app projects + strokes on the shared #iso overlay canvas, so
 * they render identically on Flow (canvas) and GlobeGL. `step`/`majorEvery` are parameters now,
 * so the caller picks 2 hPa surface vs 30 m aloft. No dependencies. */
// Contour lines by marching squares, one pass over the grid: each cell draws only the levels that
// cross it. Wraps in longitude. Corner bits: TL=8, TR=4, BR=2, BL=1 (set when corner > level).
// Returns { n, v, lv }: n segments, v = 6 numbers each (the two ends as unit vectors on the
// sphere, so drawing is a few multiplies and no trig), lv = the level of each.
// opts: { step } (2 hPa at the surface, 30 or 20 m aloft).
function isobarSegments(field, header, opts) {
  const step = (opts && opts.step) || 2, { nx, ny, lo1, la1, dx, dy } = header, D = Math.PI / 180;
  let cap = 40000, n = 0, v = new Float32Array(cap * 6), lv = new Float32Array(cap);
  const put = (o, lon, lat) => {
    const c = Math.cos(lat * D);
    v[o] = c * Math.sin(lon * D); v[o + 1] = Math.sin(lat * D); v[o + 2] = c * Math.cos(lon * D);
  };
  const seg = (aLon, aLat, bLon, bLat, level) => {
    if (n === cap) {
      cap *= 2;
      const v2 = new Float32Array(cap * 6), l2 = new Float32Array(cap);
      v2.set(v); l2.set(lv); v = v2; lv = l2;
    }
    put(n * 6, aLon, aLat); put(n * 6 + 3, bLon, bLat); lv[n++] = level;
  };
  for (let j = 0; j < ny - 1; j++) {
    const latT = la1 - j * dy, latB = latT - dy, r0 = j * nx, r1 = r0 + nx;
    for (let i = 0; i < nx; i++) {
      const i1 = i + 1 === nx ? 0 : i + 1;
      const a = field[r0 + i], b = field[r0 + i1], c = field[r1 + i1], d = field[r1 + i];
      const hi = Math.max(a, b, c, d), lo = Math.min(a, b, c, d);
      if (!(hi > lo)) continue;                             // flat, or a hole in the field
      const lonL = lo1 + i * dx, lonR = lonL + dx;
      for (let level = Math.ceil(lo / step) * step; level < hi; level += step) {
        const k = (a > level ? 8 : 0) | (b > level ? 4 : 0) | (c > level ? 2 : 0) | (d > level ? 1 : 0);
        if (k === 0 || k === 15) continue;
        const tx = lonL + (level - a) / (b - a) * dx, bx = lonL + (level - d) / (c - d) * dx;   // top and bottom edges
        const ry = latT - (level - b) / (c - b) * dy, ly = latT - (level - a) / (d - a) * dy;   // right and left edges
        switch (k) {
          case 1: case 14: seg(lonL, ly, bx, latB, level); break;
          case 2: case 13: seg(bx, latB, lonR, ry, level); break;
          case 3: case 12: seg(lonL, ly, lonR, ry, level); break;
          case 4: case 11: seg(tx, latT, lonR, ry, level); break;
          case 6: case 9: seg(tx, latT, bx, latB, level); break;
          case 7: case 8: seg(lonL, ly, tx, latT, level); break;
          case 5: seg(lonL, ly, tx, latT, level); seg(bx, latB, lonR, ry, level); break;   // saddle
          case 10: seg(tx, latT, lonR, ry, level); seg(lonL, ly, bx, latB, level); break;  // saddle
        }
      }
    }
  }
  return { n, v, lv };
}
// Local maxima/minima of a scalar field over a window, with a prominence floor + non-max
// suppression → synoptic centers that move with the systems, not grid noise. For MSLP these are
// pressure H/L; for height they're ridge (H = height max) / trough (L = height min). Recomputed
// per frame by the caller. opts: { prom, cap }. Returns [{lon,lat,val,type:'H'|'L'}].
function pressureCenters(field, header, opts) {
  const promFloor = (opts && opts.prom) || 4, cap = (opts && opts.cap) || 40;
  const { nx, ny, lo1, la1, dx, dy } = header;
  const V = (i, j) => field[j * nx + (((i % nx) + nx) % nx)];
  const win = Math.max(4, Math.round(7 / Math.max(0.5, dx)));   // ~7° window regardless of grid res
  const NEXT = [-1, 0, 1, 0, 0, -1, 0, 1, -1, -1, 1, 1, -1, 1, 1, -1], cands = [];
  for (let j = win; j < ny - win; j++) {
    for (let i = 0; i < nx; i++) {
      const c = V(i, j); if (!isFinite(c)) continue;
      // Most spots have something higher and something lower right next to them, so look there first.
      let up = false, down = false;
      for (let k = 0; k < 8 && !(up && down); k++) { const n = V(i + NEXT[k * 2], j + NEXT[k * 2 + 1]); if (n >= c) up = true; if (n <= c) down = true; }
      if (up && down) continue;
      let isMax = true, isMin = true, sum = 0, cnt = 0;
      for (let dj = -win; dj <= win && (isMax || isMin); dj++)
        for (let di = -win; di <= win && (isMax || isMin); di++) {
          if (!di && !dj) continue;
          const n = V(i + di, j + dj); sum += n; cnt++;
          if (n >= c) isMax = false; if (n <= c) isMin = false;
        }
      if (!isMax && !isMin) continue;
      const prom = Math.abs(c - sum / cnt);
      if (prom < promFloor) continue;                           // synoptic centers only, not flat-field noise
      cands.push({ lon: (((lo1 + i * dx) % 360) + 540) % 360 - 180, lat: la1 - j * dy, val: c, type: isMax ? 'H' : 'L', prom });
    }
  }
  cands.sort((a, b) => b.prom - a.prom);                        // strongest first
  const kept = [];
  for (const c of cands) {
    if (kept.length >= cap) break;                              // cap clutter
    if (kept.some(k => Math.abs(k.lat - c.lat) < 11 && Math.abs(((k.lon - c.lon + 540) % 360) - 180) < 11)) continue;  // non-max suppression
    kept.push(c);
  }
  return kept;
}
window.rgIsobarSegments = isobarSegments;
window.rgPressureCenters = pressureCenters;
