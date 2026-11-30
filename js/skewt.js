/* rgmeteo — the Skew-T: temperature and dew point against height at one point, with the path a
 * lump of ground air would take if it were lifted. The math first, then the drawing.
 * Temperatures are °C inside and °F on screen; pressure is mb; heights are feet above sea level. */
(function () {
  const RD = 287.05, G = 9.80665, CP = 1005.7, LV = 2.501e6, EPS = 0.622, K = 273.15;
  const es = (t) => 6.112 * Math.exp(17.67 * t / (t + 243.5));            // saturation vapor pressure, mb
  const ratio = (e, p) => EPS * e / Math.max(0.1, p - e);                 // mixing ratio, kg/kg
  const virt = (t, r) => (t + K) * (1 + r / EPS) / (1 + r) - K;           // virtual temperature
  const dewFrom = (t, rh) => { const x = Math.log(Math.max(0.5, Math.min(100, rh)) / 100 * es(t) / 6.112); return 243.5 * x / (17.67 - x); };
  const dry = (t, p0, p) => (t + K) * Math.pow(p / p0, RD / CP) - K;
  // one step up a saturated path, dT/dp
  const moist = (t, p) => {
    const T = t + K, r = ratio(es(t), p);
    return (RD * T + LV * r) / (p * (CP + LV * LV * r * EPS / (RD * T * T)));
  };
  // air = [{ p, t, td }] from the ground up. Lifts the bottom 25 mb of it, mixed together (checked on
  // 2,592 GFS soundings: closest to GFS's own surface CAPE, 0.989 correlation, about 100 J/kg off on
  // average where it's over 500). Returns the air on an even 5 mb grid with the lifted air beside it,
  // and where its landmarks are (pressures, or null when there isn't one).
  function lift(air) {
    const at = (p) => {
      let i = 1;
      while (i < air.length - 1 && air[i].p > p) i++;
      const a = air[i - 1], b = air[i], f = Math.max(0, Math.min(1, Math.log(a.p / p) / Math.log(a.p / b.p)));
      return { t: a.t + (b.t - a.t) * f, td: a.td + (b.td - a.td) * f };
    };
    let th = 0, mix = 0, n = 0;
    for (let d = 0; d <= 25; d += 5) { const q = at(air[0].p - d); th += (q.t + K) * Math.pow(air[0].p / (air[0].p - d), RD / CP); mix += ratio(es(Math.min(q.t, q.td)), air[0].p - d); n++; }
    const e0 = Math.log(mix / n * air[0].p / (EPS + mix / n) / 6.112), g = { p: air[0].p, t: th / n - K, td: 243.5 * e0 / (17.67 - e0) };
    const T0 = g.t + K, Td0 = Math.min(g.t, g.td) + K, r0 = ratio(es(Td0 - K), g.p);
    const TL = 1 / (1 / (Td0 - 56) + Math.log(T0 / Td0) / 800) + 56;      // Bolton: temperature where it first makes cloud
    const lcl = g.p * Math.pow(TL / T0, CP / RD);
    const rows = [];
    let tp = g.t, sat = false;
    const top = air[air.length - 1].p, DP = 5;
    for (let p = g.p; ; ) {
      const e = at(p), rp = sat ? ratio(es(tp), p) : r0;
      rows.push({ p, t: e.t, td: e.td, tp, dif: virt(tp, rp) - virt(e.t, ratio(es(e.td), p)) });
      if (p <= top) break;
      const q = Math.max(top, rows.length === 1 ? Math.floor((p - 0.01) / DP) * DP : p - DP);
      if (!sat && q < lcl) { sat = true; tp = TL - K; let x = lcl; while (x > q) { const d = Math.min(1, x - q); tp -= moist(tp, x) * d; x -= d; } }
      else if (!sat) tp = dry(g.t, g.p, q);
      else { let x = p; while (x > q) { const d = Math.min(1.25, x - q), k1 = moist(tp, x), k2 = moist(tp - k1 * d / 2, x - d / 2); tp -= k2 * d; x -= d; } }
      p = q;
    }
    // every layer where the parcel is lighter than the air around it; the deepest one is the storm's
    let best = null, cur = null;
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1], b = rows[i], e = RD * (a.dif + b.dif) / 2 * Math.log(a.p / b.p), above = b.p < lcl + 0.01;
      if (above && e > 0) { if (!cur) cur = { from: a.p, to: b.p, e: 0, i }; cur.e += e; cur.to = b.p; if (!best || cur.e > best.e) best = cur; }
      else cur = null;
    }
    let cape = 0, cin = 0;
    if (best && best.e > 1) {
      // everything lighter above the first crossing counts, the way it's usually added up
      for (let i = 1; i < rows.length; i++) {
        const a = rows[i - 1], b = rows[i], e = RD * (a.dif + b.dif) / 2 * Math.log(a.p / b.p);
        if (b.p < lcl && b.p >= best.to && e > 0) cape += e;
        if (b.p >= best.from && e < 0) cin += e;
      }
    }
    const some = cape >= 1;
    return { rows, lcl: Math.min(g.p, lcl), lfc: some ? best.from : null, el: some ? best.to : null, cape: Math.round(cape), cin: Math.round(cin) };
  }
  /* ---------------- drawing ---------------- */
  const W = 322, H = 330, L = 34, R = 52, TOP = 8, BOT = 22, P0 = 1050, P1 = 150;
  const y = (p) => TOP + (H - TOP - BOT) * Math.log(p / P1) / Math.log(P0 / P1);
  const T0 = -32, T1 = 42;                                  // °C along the bottom
  const PW = W - L - R;
  const x = (t, p) => L + (t - T0) / (T1 - T0) * PW + (y(P0) - y(p)) * 0.82;   // 0.82 = the skew
  const unY = (yy) => P1 * Math.exp((yy - TOP) / (H - TOP - BOT) * Math.log(P0 / P1));
  const f = (c) => c * 9 / 5 + 32;
  const path = (pts) => pts.map((q, i) => (i ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join('');
  // s = lift(), marks = [{ p, ft, u, v, color }] for the arrows and feet on the right, touch = pressure under the finger
  function draw(s, marks, touch, esc) {
    let g = `<defs><clipPath id="skClip"><rect x="${L}" y="${TOP}" width="${PW}" height="${H - TOP - BOT}"/></clipPath></defs><g clip-path="url(#skClip)">`;
    for (let tf = -140; tf <= 140; tf += 20) {              // lines of equal temperature, every 20 °F
      const t = (tf - 32) * 5 / 9;
      g += `<path d="${path([[x(t, P0), y(P0)], [x(t, P1), y(P1)]])}" class="sk-iso"/>`;
    }
    g += `<path d="${path([[x(0, P0), y(P0)], [x(0, P1), y(P1)]])}" class="sk-ice"/>`;
    for (let t = -20; t <= 120; t += 20) { const a = []; for (let p = 1000; p >= P1; p -= 25) a.push([x(dry(t, 1000, p), p), y(p)]); g += `<path d="${path(a)}" class="sk-dry"/>`; }
    for (const t of [-8, 0, 8, 16, 24, 32]) { const a = []; let q = t; for (let p = 1000; p >= 200; p -= 5) { if ((1000 - p) % 25 === 0) a.push([x(q, p), y(p)]); q -= moist(q, p) * 5; } g += `<path d="${path(a)}" class="sk-moist"/>`; }
    const live = s.rows.filter((r) => r.p <= P0 && r.p >= P1);
    if (s.lfc) {                                            // where the lifted air is lighter (warm) and, under that, heavier (cool)
      const seg = (want) => {
        let d = '', run = [];
        const flush = () => { if (run.length > 1) d += path(run.map((r) => [x(r.tp, r.p), y(r.p)]).concat(run.slice().reverse().map((r) => [x(r.t, r.p), y(r.p)]))) + 'Z'; run = []; };
        for (const r of live) { if (want(r)) run.push(r); else flush(); }
        flush();
        return d;
      };
      g += `<path d="${seg((r) => r.p <= s.lfc + 2.6 && r.p >= s.el - 2.6 && r.dif > 0)}" class="sk-cape"/><path d="${seg((r) => r.p >= s.lfc - 2.6 && r.dif < 0)}" class="sk-cin"/>`;
    }
    g += `<path d="${path(live.map((r) => [x(r.tp, r.p), y(r.p)]))}" class="sk-parcel"/>`;
    g += `<path d="${path(live.map((r) => [x(r.td, r.p), y(r.p)]))}" class="sk-dew"/><path d="${path(live.map((r) => [x(r.t, r.p), y(r.p)]))}" class="sk-temp"/>`;
    g += '</g>';
    for (const p of [1000, 850, 700, 500, 300, 200]) g += `<line x1="${L}" x2="${W - R}" y1="${y(p).toFixed(1)}" y2="${y(p).toFixed(1)}" class="vp-grid"/><text x="${L - 4}" y="${(y(p) + 3).toFixed(1)}" class="vp-ax" text-anchor="end">${p}</text>`;
    for (let tf = -20; tf <= 100; tf += 20) { const xx = x((tf - 32) * 5 / 9, P0); if (xx > L + 4 && xx < W - R - 4) g += `<text x="${xx.toFixed(1)}" y="${H - BOT + 11}" class="vp-ax" text-anchor="middle">${tf}°</text>`; }
    g += `<text x="${L}" y="${H - 1}" class="vp-ax">°F</text><text x="${W - 2}" y="${H - 1}" class="vp-ax" text-anchor="end">feet</text>`;
    const ground = s.rows[0].p;
    if (ground < P0) g += `<rect x="${L}" y="${y(ground).toFixed(1)}" width="${PW}" height="${(y(P0) - y(ground)).toFixed(1)}" class="vp-dirt"/>`;
    for (const [name, p] of [['cloud base', s.lcl], ['free rise', s.lfc], ['top', s.el]]) {
      if (p === null || p < P1) continue;
      g += `<line x1="${W - R - 10}" x2="${W - R}" y1="${y(p).toFixed(1)}" y2="${y(p).toFixed(1)}" class="sk-mark"/><text x="${W - R - 12}" y="${(y(p) - 2).toFixed(1)}" class="sk-word" text-anchor="end">${name}</text>`;
    }
    let last = 999;
    for (const m of marks) {
      if (m.p < P1 || m.p > P0) continue;
      const yy = y(m.p), from = (270 - Math.atan2(m.v, m.u) * 180 / Math.PI + 360) % 360, len = Math.max(6, Math.min(17, 5 + Math.hypot(m.u, m.v) * 0.24));
      g += `<g transform="translate(${W - R + 9} ${yy.toFixed(1)}) rotate(${((from + 180) % 360).toFixed(0)})" stroke="${m.color}" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M0 ${len / 2} V${-len / 2} M-3 ${-len / 2 + 4} L0 ${-len / 2} L3 ${-len / 2 + 4}"/></g>`;
      if (last - yy > 11) { g += `<text x="${W - 2}" y="${(yy + 3).toFixed(1)}" class="vp-ax" text-anchor="end">${(Math.round(m.ft / 100) * 100).toLocaleString('en-US')}</text>`; last = yy; }
    }
    if (touch && touch <= ground && touch >= P1) {
      const r = live.reduce((a, b) => (Math.abs(b.p - touch) < Math.abs(a.p - touch) ? b : a));
      g += `<line x1="${L}" x2="${W - R}" y1="${y(r.p).toFixed(1)}" y2="${y(r.p).toFixed(1)}" class="sk-hair"/><circle cx="${x(r.t, r.p).toFixed(1)}" cy="${y(r.p).toFixed(1)}" r="4" class="sk-dt"/><circle cx="${x(r.td, r.p).toFixed(1)}" cy="${y(r.p).toFixed(1)}" r="4" class="sk-dd"/>`;
    }
    return `<svg class="vp-svg skew" viewBox="0 0 ${W} ${H}" role="img" aria-label="Skew-T: temperature and dew point by height">${g}</svg>`;
  }
  window.rgSkew = { lift, draw, dewFrom, f, pressureAt: (frac) => unY(frac * H) };
})();
