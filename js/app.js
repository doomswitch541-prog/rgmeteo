let baseCanvas, baseCtx, fxCanvas, fxCtx, W, H, globe;
let ft = 0, playing = false, scrubbing = false;
let overlay = 'none';
let baseDirty = true;
let zoom = 1;
let glMode = false, glGlobe = null, glCanvas = null;
let glOvFrame = -1, glOvKind = null;
let capeField = null;
let canvasOvFrame = -1;
let _ovCanvas = null;
let _ovImg = null;
let _ovRasterFrame = -1, _ovRasterKind = null;
let _ovProj = null;
const pics = {};
let flowPic = null, flowTag = '';
let moving = false, movedAt = 0;
let isobars = false;
let isoCanvas, isoCtx, isoDirty = true, isoSegs = null, isoCenters = null;
let isoSig = null, isoCfg = null;
let gpuCanvas = null, gpuParticles = null, gpuAvail = false, useGPU = false;
let gpuWindFrame = -1, gpuWasActive = false;
let lastClickLon = null, lastClickLat = null;
const ALL_LEVELS = ['surface', '850hPa', '500hPa', '250hPa'];
const profileFields = {};
let layers = [];
let compare = false;
let highlightMode = null;
let level = 'surface';
let upperLevel = '250hPa';
let cities = [];
let borders = [];
let stateBorders = [];
let rivers = [];
let showStates = true, showRivers = true;
let places = [];
let showCities = true, showLandmarks = true;
let overlaysDrawn = false;
const LANDMARKS = [
  { n: 'Mt Shasta', lat: 41.41, lon: -122.19 }, { n: 'Lake Tahoe', lat: 39.09, lon: -120.03 },
  { n: 'Yosemite', lat: 37.75, lon: -119.59 }, { n: 'Mt Whitney', lat: 36.58, lon: -118.29 },
  { n: 'Golden Gate', lat: 37.82, lon: -122.48 }, { n: 'Mt Lassen', lat: 40.49, lon: -121.51 },
  { n: 'Crater Lake', lat: 42.94, lon: -122.11 }, { n: 'Mt Rainier', lat: 46.85, lon: -121.76 },
  { n: 'Grand Canyon', lat: 36.10, lon: -112.11 }, { n: 'Yellowstone', lat: 44.60, lon: -110.50 },
  { n: 'Denali', lat: 63.07, lon: -151.01 }, { n: 'Mt Everest', lat: 27.99, lon: 86.93 },
  { n: 'Mt Fuji', lat: 35.36, lon: 138.73 }, { n: 'Kilimanjaro', lat: -3.07, lon: 37.35 },
  { n: 'Uluru', lat: -25.34, lon: 131.04 }, { n: 'Matterhorn', lat: 45.98, lon: 7.66 },
];
let rangeHours = 24;
const EXPAND = [12, 24, 48];
const LOOP_MUL = [0.25, 0.5, 1, 2], LOOP_LABELS = ['0.25×', '0.5×', '1×', '2×'];
const WIND_MUL = [0.25, 0.5, 1, 2], WIND_LABELS = ['0.25×', '0.5×', '1×', '2×'];
const BASE_FT = 0.012;
let loopIdx = 1;
let windIdx = 2;
const CORES = navigator.hardwareConcurrency || 4;
const MEM = navigator.deviceMemory || 8;
const lowPower = CORES <= 2 || MEM <= 4;
let qScale = lowPower ? 0.5 : 1;
const MAXDPR = lowPower ? 1 : 2;
window.rgMaxDpr = MAXDPR;
let frameAvg = 16, lastTs = 0, qTick = 0;
async function boot() {
  glCanvas = document.getElementById('gl');
  baseCanvas = document.getElementById('base');
  glMode = !!glCanvas;
  fxCanvas = document.getElementById('fx');
  fxCtx = fxCanvas.getContext('2d');
  if (baseCanvas) baseCtx = baseCanvas.getContext('2d');
  isoCanvas = document.getElementById('iso');
  if (isoCanvas) isoCtx = isoCanvas.getContext('2d');
  if (glMode) {
    try {
      glGlobe = new GLGlobe(glCanvas);
      loadGLMap();
    } catch (e) {
      glGlobe = null;
      const n = document.getElementById('glnote');
      if (n) { n.hidden = false; n.innerHTML =
        `<div class="ro-h">WebGL unavailable</div><div style="font-size:13px">${esc((e && e.message) || e)}</div>` +
        `<div class="ro-note">Wind still runs; the <a href="/rgmeteo/" style="color:var(--accent)">Flow</a> view is the full canvas globe.</div>`; }
      console.error('glglobe', e);
    }
    gpuCanvas = document.getElementById('gpu');
    if (gpuCanvas) {
      try { gpuParticles = new GPUParticles(gpuCanvas); gpuAvail = true; }
      catch (e) { gpuParticles = null; gpuAvail = false; console.warn('GPU particles unavailable → CPU fallback:', e && e.message || e); }
    }
  }
  sizeCanvases();
  const refit = () => { const st = document.getElementById('stage'); if (st.clientWidth === W && st.clientHeight === H) return; sizeCanvases(); clearFx(); baseDirty = true; isoDirty = true; };
  window.addEventListener('resize', refit);
  if (window.ResizeObserver) new ResizeObserver(refit).observe(document.getElementById('stage'));
  buildLevelButtons();
  buildLayersMenu();
  bind('compareBtn', 'onclick', toggleCompare); syncCompareBtn();
  bind('playBtn', 'onclick', togglePlay);
  const pb = document.getElementById('playBtn'); if (pb) pb.textContent = playing ? '❚❚' : '▶';
  bind('speedBtn', 'onclick', cycleLoop);
  const sb = document.getElementById('speedBtn'); if (sb) sb.textContent = '⏱ ' + LOOP_LABELS[loopIdx];
  bind('windBtn', 'onclick', cycleWind);
  const wb = document.getElementById('windBtn'); if (wb) wb.textContent = '💨 ' + WIND_LABELS[windIdx];
  bind('expandBtn', 'onclick', cycleExpand);
  const eb = document.getElementById('expandBtn'); if (eb) eb.textContent = rangeHours + 'h';
  document.getElementById('readout').addEventListener('click', (e) => {
    const r = e.target.closest('.ro-row.cmp'); if (r) setHighlight(r.dataset.mode);
  });
  bind('zoomIn', 'onclick', () => setZoom(zoom * 1.25));
  bind('zoomOut', 'onclick', () => setZoom(zoom / 1.25));
  wireTimeline();
  wirePointer();
  loadStation();
  RG_API.geo('cities.json', 'city names').then(c => { cities = c; }).catch(() => mapMissing('city names'));
  RG_API.geo('places.json', 'city markers').then(p => { places = p; isoDirty = true; }).catch(() => mapMissing('city markers'));
  if (!glMode) {
    const loadLines = (file, name, sink, wrap) => RG_API.geo(file, name).then(g => {
      for (const f of g.features) {
        const gm = f.geometry; if (!gm) continue;
        const segs = gm.type === 'LineString' ? [gm.coordinates] : gm.type === 'MultiLineString' ? gm.coordinates : [];
        for (const l of segs) sink.push(wrap ? wrap(l, f.properties) : l);
      }
      baseDirty = true;
    }).catch(() => mapMissing(name));
    loadLines('borders-110m.json', 'country borders', borders);
    loadLines('states-50m.json', 'state borders', stateBorders);
    loadLines('rivers.json', 'rivers', rivers, (l, p) => ({ name: p.name, kind: p.kind || 'river', pts: l }));
  }
  if (glMode) { syncGL(); if (glGlobe) glGlobe.render(); }
  else { drawBase(); baseDirty = false; setInterval(() => { baseDirty = true; }, 60000); }
  requestAnimationFrame(loop);
  if (!glMode) Earth.load().then(() => { baseDirty = true; }).catch(e => { mapMissing('land'); console.error('earth load', e); });
  rebuildLayers().then(warmup).catch(e => {
    rgNotices.set('gfs', { text: 'The wind page hit an error: ' + (e && e.message || e), retry: rebuildLayers });
    console.error('field load', e);
  });
}
const mapLost = new Set();
function mapMissing(name) {
  mapLost.add(name);
  rgNotices.set('map', { text: `Part of the map isn't loading: ${[...mapLost].join(', ')}.`, retry: () => location.reload() });
}
async function loadGLMap() {
  try { for (const name of await glGlobe.loadLand()) mapMissing(name); }
  catch (e) { mapMissing('land'); console.warn('land/borders load', e); }
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function bind(id, ev, fn) { const el = document.getElementById(id); if (el) el[ev] = fn; }
function syncGL() {
  if (!glGlobe) return;
  glGlobe.lon0 = globe.lon0 * D2R;
  glGlobe.lat0 = globe.lat0 * D2R;
  glGlobe.setZoom(zoom);
}
const SCALAR = { temp: 1, cape: 1, wind: 1 };
function updateGLOverlay() {
  glGlobe.overlayOn = false;
  if (SCALAR[overlay]) {
    const pf = primary();
    if (pf && pf.frames && pf.nFrames) {
      const f0 = Math.floor(ft) % pf.nFrames;
      if (f0 !== glOvFrame || overlay !== glOvKind) {
        if (ensureRaster(f0)) { glGlobe.setOverlayRaster(_ovCanvas); glOvFrame = f0; glOvKind = overlay; }
      }
    }
    glGlobe.overlayOn = glOvKind === overlay && glOvFrame >= 0;
  } else {
    glOvFrame = -1; glOvKind = null;
  }
}
function scalarSource(f0) {
  const pf = primary();
  if (!pf || !pf.frames || !pf.nFrames) return null;
  const fr = pf.frames[f0];
  if (overlay === 'temp') {
    if (!fr || !fr.t) { noteOverlay("Temperature isn't in this run's file, so there's no color map."); return null; }
    noteOverlay(null);
    return { arr: fr.t, ramp: window.rgRamps.temp, header: pf.header };
  }
  if (overlay === 'wind') {
    if (!fr || !fr.u || !fr.v) return null;
    noteOverlay(null);
    const n = fr.u.length, spd = new Float32Array(n);
    for (let i = 0; i < n; i++) spd[i] = Math.hypot(fr.u[i], fr.v[i]);
    return { arr: spd, ramp: window.rgRamps.wind, header: pf.header };
  }
  if (overlay === 'cape') {
    if (fr && fr.cape) { noteOverlay(null); return { arr: fr.cape, ramp: window.rgRamps.cape, header: pf.header }; }
    if (capeField && sameRun(capeField, pf)) {
      const cf = capeField.frames[f0];
      if (cf && cf.cape) { noteOverlay(null); return { arr: cf.cape, ramp: window.rgRamps.cape, header: capeField.header }; }
      noteOverlay("CAPE isn't in this run's file, so there's no color map.");
      return null;
    }
    loadCapeField();
    return null;
  }
  return null;
}
function noteOverlay(text, retry = null) {
  if (text) rgNotices.set('overlay', { text, retry }); else rgNotices.clear('overlay');
}
function sameRun(a, b) {
  return !!(a && b && a.cycleISO === b.cycleISO && a.fhours && b.fhours &&
    a.fhours.length === b.fhours.length && a.fhours.every((h, i) => h === b.fhours[i]));
}
let capeTried = null;
function loadCapeField() {
  const pf = primary(), run = pf && pf.cycleISO + ':' + pf.fhours.join(',');
  if (loadCapeField._busy || !pf || capeTried === run) return;
  capeTried = run; loadCapeField._busy = true;
  fetchField('surface').then(d => {
    const got = new ParticleField(d, 1);
    if (!sameRun(got, primary())) {
      noteOverlay(`CAPE came from a different run (${runLabel(got.cycleISO)}) than the wind (${runLabel(primary().cycleISO)}), so it isn't drawn.`, retryCape);
      return;
    }
    capeField = got; glOvFrame = -1; canvasOvFrame = -1; baseDirty = true;
  }).catch(e => noteOverlay(`CAPE isn't fetching. ${e.message}`, retryCape))
    .finally(() => { loadCapeField._busy = false; });
}
function retryCape() { capeTried = null; capeField = null; glOvFrame = -1; canvasOvFrame = -1; baseDirty = true; loadCapeField(); }
function buildOverlayRaster(src) {
  const TW = 512, TH = 256;
  if (!_ovCanvas) { _ovCanvas = document.createElement('canvas'); _ovCanvas.width = TW; _ovCanvas.height = TH; }
  const tx = _ovCanvas.getContext('2d'), img = tx.createImageData(TW, TH);
  const h = src.header, arr = src.arr, ramp = src.ramp;
  for (let py = 0; py < TH; py++) {
    const lat = 90 - (py + 0.5) / TH * 180;
    let gj = (h.la1 - lat) / h.dy; gj = Math.max(0, Math.min(h.ny - 1, gj));
    const j0 = Math.floor(gj), j1 = Math.min(h.ny - 1, j0 + 1), fj = gj - j0;
    for (let px = 0; px < TW; px++) {
      const lon = (px + 0.5) / TW * 360 - 180;
      const gl = (((lon - h.lo1) % 360) + 360) % 360 / h.dx;
      const i0 = Math.floor(gl) % h.nx, i1 = (i0 + 1) % h.nx, fi = gl - Math.floor(gl);
      const a = arr[j0 * h.nx + i0], b = arr[j0 * h.nx + i1], c = arr[j1 * h.nx + i0], d = arr[j1 * h.nx + i1];
      const top = a + (b - a) * fi, bot = c + (d - c) * fi, val = top + (bot - top) * fj;
      const col = ramp(val), o = (py * TW + px) * 4;
      img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = col[3];
    }
  }
  tx.putImageData(img, 0, 0);
  _ovImg = img;
  return _ovCanvas;
}
function ensureRaster(f0) {
  if (f0 === _ovRasterFrame && overlay === _ovRasterKind && _ovImg) return _ovImg;
  const src = scalarSource(f0);
  if (!src) return null;
  buildOverlayRaster(src);
  _ovRasterFrame = f0; _ovRasterKind = overlay;
  return _ovImg;
}
function drawOverlays() {
  if (!isoCtx) return;
  const anyOn = isobars || showCities || showLandmarks;
  if (!anyOn) { if (overlaysDrawn) { isoCtx.clearRect(0, 0, W, H); overlaysDrawn = false; isoSegs = null; } return; }
  const pf = primary();
  if (isobars && pf && pf.frames && pf.nFrames) {
    const f0 = Math.floor(ft) % pf.nFrames;
    const cfg = isobarConfig(pf, f0);
    const sig = cfg ? cfg.kind + ':' + cfg.step + ':' + f0 : 'none';
    if (sig !== isoSig) {
      isoCfg = cfg;
      if (cfg) {
        isoSegs = rgIsobarSegments(cfg.field, pf.header, { step: cfg.step, majorEvery: cfg.majorEvery });
        isoCenters = rgPressureCenters(cfg.field, pf.header, cfg.kind === 'hgt' ? { prom: 18, cap: 40 } : { prom: 4, cap: 40 });
      } else { isoSegs = []; isoCenters = []; }
      isoSig = sig; isoDirty = true;
    }
  }
  if (!isoDirty) return;
  isoDirty = false; overlaysDrawn = true;
  isoCtx.clearRect(0, 0, W, H);
  if (isobars && isoSegs) drawIsobarLines();
  const placed = [];
  if (showLandmarks) drawLandmarks(placed);
  if (showCities) drawCities(placed);
}
function isobarConfig(pf, f0) {
  const fr = pf.frames[f0]; if (!fr) return null;
  const lvl = layers[0] ? layers[0].level : level;
  if (lvl !== 'surface' && fr.hgt) {
    const step = zoom >= 2.4 ? 20 : 30;
    let s = 0, n = 0; for (const v of fr.hgt) if (isFinite(v)) { s += v; n++; }
    return { kind: 'hgt', field: fr.hgt, step, majorEvery: 120, labeledEvery: 60, unit: 'm', ref: n ? s / n : null, tintScale: 130 };
  }
  if (fr.mslp) return { kind: 'mslp', field: fr.mslp, step: 2, majorEvery: 20, labeledEvery: 4, unit: 'mb', ref: 1013, tintScale: 13 };
  return null;
}
function drawIsobarLines() {
  const cfg = isoCfg; if (!cfg) return;
  isoCtx.lineCap = 'round'; isoCtx.lineJoin = 'round';
  const NB = 7, ref = cfg.ref, scale = cfg.tintScale;
  const binOf = (lv) => ref == null ? (NB - 1) >> 1 : Math.max(0, Math.min(NB - 1, Math.round(((Math.max(-1, Math.min(1, (lv - ref) / scale))) + 1) / 2 * (NB - 1))));
  const thin = [], bold = [], halo = new Path2D(), labSegs = [];
  for (let k = 0; k < NB; k++) { thin.push(new Path2D()); bold.push(new Path2D()); }
  for (const s of isoSegs) {
    const a = globe.project(s.a[0], s.a[1]), b = globe.project(s.b[0], s.b[1]);
    if (!a.visible || !b.visible) continue;
    if (Math.hypot(b.x - a.x, b.y - a.y) > 40) continue;
    const bin = binOf(s.lv), path = (s.major ? bold : thin)[bin];
    path.moveTo(a.x, a.y); path.lineTo(b.x, b.y);
    halo.moveTo(a.x, a.y); halo.lineTo(b.x, b.y);
    labSegs.push([a.x, a.y, b.x, b.y, s.lv, s.major ? 2 : (Math.round(s.lv) % cfg.labeledEvery === 0 ? 1 : 0)]);
  }
  const tintCss = (bin, alpha) => {
    const t = (bin / (NB - 1)) * 2 - 1;
    const r = 210 + t * 44, g = 224 - Math.abs(t) * 52, bl = 240 - t * 78;
    return `rgba(${r | 0},${Math.max(120, g) | 0},${Math.max(150, bl) | 0},${alpha})`;
  };
  isoCtx.strokeStyle = 'rgba(6,12,20,0.55)'; isoCtx.lineWidth = 2.3; isoCtx.stroke(halo);
  for (let k = 0; k < NB; k++) { isoCtx.strokeStyle = tintCss(k, 0.62); isoCtx.lineWidth = 0.9; isoCtx.stroke(thin[k]); }
  for (let k = 0; k < NB; k++) { isoCtx.strokeStyle = tintCss(k, 0.95); isoCtx.lineWidth = 1.8; isoCtx.stroke(bold[k]); }
  drawIsobarLabels(labSegs);
  drawPressureCenters();
}
function drawIsobarLabels(labSegs) {
  const isHgt = isoCfg && isoCfg.kind === 'hgt';
  const CELL = Math.max(58, 96 - zoom * 10), best = new Map();
  for (const seg of labSegs) {
    const ax = seg[0], ay = seg[1], bx = seg[2], by = seg[3], lv = seg[4], rank = seg[5];
    const mx = (ax + bx) / 2, my = (ay + by) / 2;
    const cx = Math.floor(mx / CELL), cy = Math.floor(my / CELL), key = cx + ',' + cy;
    const dist = (mx - (cx + 0.5) * CELL) ** 2 + (my - (cy + 0.5) * CELL) ** 2;
    const prev = best.get(key);
    if (!prev || rank > prev.rank || (rank === prev.rank && dist < prev.dist)) {
      let ang = Math.atan2(by - ay, bx - ax); if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
      best.set(key, { mx, my, lv, rank, ang, dist });
    }
  }
  isoCtx.textAlign = 'center'; isoCtx.textBaseline = 'middle';
  for (const c of best.values()) {
    const lab = isHgt ? String(Math.round(c.lv / 10)) : String(Math.round(c.lv)), isMaj = c.rank === 2;
    isoCtx.font = (isMaj ? '700 11px' : '600 10px') + ' ui-monospace, Menlo, monospace';
    isoCtx.save(); isoCtx.translate(c.mx, c.my); isoCtx.rotate(c.ang);
    isoCtx.lineWidth = 3; isoCtx.strokeStyle = 'rgba(6,12,18,0.85)'; isoCtx.strokeText(lab, 0, 0);
    isoCtx.fillStyle = isMaj ? 'rgba(240,247,255,0.96)' : 'rgba(224,234,244,0.86)'; isoCtx.fillText(lab, 0, 0);
    isoCtx.restore();
  }
}
function mslpTendency3h(field, lon, lat) {
  if (!field || !field.fhours) return null;
  const pastH = ftToFhour(field, ft) - 3;
  if (pastH < field.fhours[0]) return null;
  const a = field.sample(lon, lat, fhourToFt(field, pastH)), b = field.sample(lon, lat, ft);
  if (a.mslp === undefined || b.mslp === undefined) return null;
  return b.mslp - a.mslp;
}
function drawPressureCenters() {
  if (!isoCenters) return;
  isoCtx.textAlign = 'center'; isoCtx.textBaseline = 'middle';
  const pf = primary(), showTend = isoCfg && isoCfg.kind === 'mslp';
  const stamp = (text, x, y, fill, font, hw) => {
    isoCtx.font = font;
    isoCtx.lineWidth = hw; isoCtx.strokeStyle = 'rgba(4,10,16,0.9)'; isoCtx.strokeText(text, x, y);
    isoCtx.fillStyle = fill; isoCtx.fillText(text, x, y);
  };
  for (const c of isoCenters) {
    const q = globe.project(c.lon, c.lat); if (!q.visible) continue;
    const isH = c.type === 'H';
    stamp(c.type, q.x, q.y - 1, isH ? 'rgba(120,180,255,0.98)' : 'rgba(255,120,120,0.98)', '700 20px Inter, system-ui, sans-serif', 3.5);
    let yy = q.y + 13;
    stamp(String(Math.round(c.val)), q.x, yy, 'rgba(226,236,246,0.9)', '600 10px ui-monospace, Menlo, monospace', 3);
    if (showTend) {
      const tend = mslpTendency3h(pf, c.lon, c.lat);
      if (tend !== null && Math.abs(tend) >= 0.3) {
        yy += 12;
        stamp((tend > 0 ? '↑' : '↓') + Math.abs(tend).toFixed(1), q.x, yy,
          tend > 0 ? 'rgba(150,200,255,0.96)' : 'rgba(255,170,120,0.98)', '700 10px ui-monospace, Menlo, monospace', 3);
      }
    }
    if (cities.length) {
      const nc = nearestCity(c.lon, c.lat);
      if (nc && nc.km < 1500) { yy += 12; stamp(nc.name, q.x, yy, 'rgba(214,226,240,0.92)', '600 9px Inter, system-ui, sans-serif', 2.6); }
    }
  }
}
function drawCities(placed) {
  if (!places.length) return;
  const minPop = zoom >= 3.2 ? 120 : zoom >= 2.2 ? 350 : zoom >= 1.35 ? 900 : 2600;
  const MIN = 46, cap = placed.length + 90;
  isoCtx.textAlign = 'left'; isoCtx.textBaseline = 'middle'; isoCtx.font = '600 11px Inter, system-ui, sans-serif';
  for (const c of places) {
    if (c.p < minPop) break;
    if (placed.length >= cap) break;
    const q = globe.project(c.lon, c.lat);
    if (!q.visible || q.x < -20 || q.x > W + 20 || q.y < -10 || q.y > H + 10) continue;
    if (placed.some(p => Math.hypot(p[0] - q.x, p[1] - q.y) < MIN)) continue;
    placed.push([q.x, q.y]);
    isoCtx.beginPath(); isoCtx.arc(q.x, q.y, 2.4, 0, 2 * Math.PI);
    isoCtx.strokeStyle = 'rgba(0,0,0,0.8)'; isoCtx.lineWidth = 1.4; isoCtx.stroke();
    isoCtx.fillStyle = 'rgba(255,238,196,0.96)'; isoCtx.fill();
    isoCtx.lineWidth = 3; isoCtx.strokeStyle = 'rgba(6,12,18,0.85)'; isoCtx.strokeText(c.n, q.x + 5, q.y);
    isoCtx.fillStyle = 'rgba(240,244,250,0.95)'; isoCtx.fillText(c.n, q.x + 5, q.y);
  }
}
function drawLandmarks(placed) {
  const MIN = 42;
  isoCtx.textAlign = 'left'; isoCtx.textBaseline = 'middle'; isoCtx.font = '600 11px Inter, system-ui, sans-serif';
  for (const m of LANDMARKS) {
    const q = globe.project(m.lon, m.lat);
    if (!q.visible) continue;
    if (placed.some(p => Math.hypot(p[0] - q.x, p[1] - q.y) < MIN)) continue;
    placed.push([q.x, q.y]);
    isoCtx.beginPath(); isoCtx.moveTo(q.x, q.y - 4.5); isoCtx.lineTo(q.x - 4, q.y + 3); isoCtx.lineTo(q.x + 4, q.y + 3); isoCtx.closePath();
    isoCtx.strokeStyle = 'rgba(0,0,0,0.8)'; isoCtx.lineWidth = 1.2; isoCtx.stroke();
    isoCtx.fillStyle = 'rgba(170,232,170,0.96)'; isoCtx.fill();
    isoCtx.lineWidth = 3; isoCtx.strokeStyle = 'rgba(6,12,18,0.85)'; isoCtx.strokeText(m.n, q.x + 6, q.y);
    isoCtx.fillStyle = 'rgba(206,238,206,0.96)'; isoCtx.fillText(m.n, q.x + 6, q.y);
  }
}
const PIC_SAY = {
  radar: { name: 'Radar', is: 'is', isnt: "isn't", what: 'scans', mode: 1 },
  vapor: { name: 'Water vapor', is: 'is', isnt: "isn't", what: 'pictures', mode: 2 },
  clouds: { name: 'Clouds', is: 'are', isnt: "aren't", what: 'pictures', mode: 3 },
};
const clock = (ms) => inCT(new Date(ms), { hour: 'numeric', minute: '2-digit' });
const playheadMs = () => { const pf = primary(); return pf && pf.cycleISO ? validDate(pf, ft).getTime() : Date.now(); };
function picSize() {
  const touch = window.matchMedia && matchMedia('(pointer: coarse)').matches;
  if ((touch && Math.min(screen.width, screen.height) < 700) || lowPower) return 'phone';
  return glGlobe && glGlobe.gl.getParameter(glGlobe.gl.MAX_TEXTURE_SIZE) < 4096 ? 'phone' : 'full';
}
function openPictures(v) {
  if (!pics[v]) pics[v] = new PictureLayer(v, picSize(), glMode ? 5 : 3);
  pics[v].refresh().then(updateLegend);
}
let picEmptyAt = 0;
function syncPictures() {
  const say = PIC_SAY[overlay];
  if (!say) {
    if (glGlobe) glGlobe.picMode = 0;
    if (flowPic) { flowPic = null; flowTag = ''; baseDirty = true; }
    return;
  }
  const p = pics[overlay], tMs = playheadMs();
  const win = p.window(), inside = win && tMs >= win.t0 - 10 * 60e3 && tMs <= win.t1 + 25 * 60e3;
  if (!document.hidden) p.tick(inside ? tMs : null);
  const at = inside ? p.at(tMs) : {};
  if (glGlobe) {
    for (const name of ['world', 'region']) {
      const f = at[name];
      if (f) glGlobe.picFrame(name, f.a, f.b, f.mix, f.box, f.marks); else glGlobe.picOff(name);
    }
    glGlobe.picMode = at.world || at.region ? say.mode : 0;
  } else if (!glMode) {
    const near = (f) => (f ? (f.mix < 0.5 ? f.a : f.b) : null);
    const w = near(at.world), r = near(at.region), tag = (w ? w.tag : '') + '|' + (r ? r.tag : '');
    if (tag !== flowTag) {
      flowTag = tag; baseDirty = true;
      flowPic = w || r ? { mode: say.mode, world: w, region: r, box: r ? at.region.box : null, marks: r ? at.region.marks : true } : null;
    }
  }
  const drawn = at.world || at.region;
  if (drawn || !inside) picEmptyAt = 0; else if (!picEmptyAt) picEmptyAt = performance.now();
  picNotice(say, p, win, inside, picEmptyAt && performance.now() - picEmptyAt > 1200, at);
}
function picNotice(say, p, win, inside, slow, at) {
  const bad = [], info = [];
  if (p.err) bad.push(`${say.name} ${say.isnt} fetching. ${p.err}`);
  else for (const m of p.notFetching) {
    const other = p.slots[m.slot === 'region' ? 'world' : 'region'];
    bad.push(`${m.source} isn't fetching${other ? `, so only ${other.source} is drawn` : ''}. ${m.reason}`);
  }
  const miss = p.missed();
  if (miss) bad.push(`${miss.n} of the ${miss.source} ${say.what} didn't load. ${miss.reason}`);
  const lost = at.world && (at.world.a.lost || at.world.b.lost);
  if (lost) bad.push(`This RainViewer scan has holes: ${lost.replace('/', ' of ')} pieces didn't load, and a hole looks like clear sky.`);
  if (win && !inside) info.push(`${say.name} ${say.is} real ${say.what}, ${clock(win.t0)} to ${clock(win.t1)}. Move the playhead in there to see ${say.is === 'are' ? 'them' : 'it'}.`);
  else if (slow && !bad.length) info.push(`Loading ${say.name.toLowerCase()}…`);
  if (bad.length) rgNotices.set('pic', { text: bad.concat(info).join(' '), retry: retryPictures });
  else if (info.length) rgNotices.set('pic', { kind: 'info', text: info.join(' ') });
  else rgNotices.clear('pic');
}
function retryPictures() { if (pics[overlay]) pics[overlay].retry(); }
let _pv = null, _pcv = null;
function drawPictures() {
  if (!flowPic) return;
  const { cx, cy, R } = globe;
  const x0 = Math.max(0, cx - R), y0 = Math.max(0, cy - R), w = Math.min(W, cx + R) - x0, h = Math.min(H, cy + R) - y0;
  if (w < 2 || h < 2) return;
  const cap = moving || playing ? 70000 : lowPower ? 260000 : 620000;
  const s = Math.min(1.5, Math.sqrt(cap / (w * h))), bw = Math.max(2, Math.round(w * s)), bh = Math.max(2, Math.round(h * s));
  const key = [globe.lon0, globe.lat0, R, cx, cy, bw, bh, W, H].join();
  if (!_pv || _pv.key !== key) {
    const n = bw * bh, lon = new Float32Array(n), lat = new Float32Array(n);
    const sp = Math.sin(globe.lat0 * D2R), cp = Math.cos(globe.lat0 * D2R);
    for (let j = 0, k = 0; j < bh; j++) {
      const y = -(y0 + (j + 0.5) / bh * h - cy) / R;
      for (let i = 0; i < bw; i++, k++) {
        const x = (x0 + (i + 0.5) / bw * w - cx) / R, r2 = x * x + y * y;
        if (r2 >= 1) { lat[k] = 999; continue; }
        const z = Math.sqrt(1 - r2);
        lat[k] = Math.asin(Math.max(-1, Math.min(1, z * sp + y * cp))) * R2D;
        let L = globe.lon0 + Math.atan2(x, z * cp - y * sp) * R2D;
        if (L >= 180) L -= 360; else if (L < -180) L += 360;
        lon[k] = L;
      }
    }
    _pv = { key, lon, lat };
  }
  if (!_pcv) _pcv = document.createElement('canvas');
  if (_pcv.width !== bw || _pcv.height !== bh) { _pcv.width = bw; _pcv.height = bh; }
  const octx = _pcv.getContext('2d'), img = octx.createImageData(bw, bh), od = img.data;
  const wp = flowPic.world && flowPic.world.pixels(), rp = flowPic.region && flowPic.region.pixels(), box = flowPic.box;
  const bx = box ? box[0] : 0, by = box ? box[1] : 0, gx = rp ? rp.width / (box[2] - box[0]) : 0, gy = rp ? rp.height / (box[1] - box[3]) : 0;
  const mode = flowPic.mode, k = mode === 3 ? 0.92 : 0.95, feather = mode === 1 ? 0.15 : 1.5;
  const c = [0, 0, 0, 0];
  const take = (p, fx, fy, wrap) => {
    const x = Math.floor(fx), y = Math.floor(fy), tx = fx - x, ty = fy - y, d = p.data, PW = p.width, PH = p.height;
    c[0] = c[1] = c[2] = c[3] = 0;
    for (let q = 0; q < 4; q++) {
      let X = x + (q & 1), Y = y + (q >> 1);
      X = wrap ? ((X % PW) + PW) % PW : X < 0 ? 0 : X >= PW ? PW - 1 : X;
      Y = Y < 0 ? 0 : Y >= PH ? PH - 1 : Y;
      const o = (Y * PW + X) * 4, g = (q & 1 ? tx : 1 - tx) * (q & 2 ? ty : 1 - ty), a = d[o + 3] * g;
      c[0] += d[o] * a; c[1] += d[o + 1] * a; c[2] += d[o + 2] * a; c[3] += a;
    }
  };
  for (let i = 0, o = 0; i < bw * bh; i++, o += 4) {
    const la = _pv.lat[i]; if (la === 999) continue;
    const lo = _pv.lon[i];
    let r = 0, g = 0, b = 0, a = 0, seen = 0, inbox = 0, any = 0;
    if (rp) {
      const ex = Math.min(lo - box[0], box[2] - lo), ey = Math.min(box[1] - la, la - box[3]);
      inbox = Math.max(0, Math.min(1, Math.min(ex, ey) / feather));
      if (inbox > 0) {
        take(rp, (lo - bx) * gx - 0.5, (by - la) * gy - 0.5, false);
        any = flowPic.marks ? Math.min(1, c[3]) : 1; seen = any * inbox;
        r = c[0] * inbox; g = c[1] * inbox; b = c[2] * inbox; a = c[3] * inbox;
      }
    }
    if (wp && seen < 1) {
      take(wp, (lo + 180) / 360 * wp.width - 0.5, (90 - la) / 180 * wp.height - 0.5, true);
      const q = 1 - seen;
      r += c[0] * q; g += c[1] * q; b += c[2] * q; a += c[3] * q;
      if (c[3] > 30) any = 1;
    }
    if (a >= 1.5) { od[o] = r / a; od[o + 1] = g / a; od[o + 2] = b / a; od[o + 3] = a * k; }
    else if (mode === 1 && inbox > 0 && any < 1) od[o + 3] = 87 * inbox * (1 - any);
  }
  octx.putImageData(img, 0, 0);
  baseCtx.save();
  baseCtx.beginPath(); baseCtx.arc(cx, cy, R, 0, 2 * Math.PI); baseCtx.clip();
  baseCtx.imageSmoothingEnabled = true;
  baseCtx.drawImage(_pcv, x0, y0, w, h);
  baseCtx.restore();
}
function viewMoved() { if (flowPic) { moving = true; movedAt = performance.now(); } }
function sizeCanvases() {
  const stage = document.getElementById('stage');
  const dpr = Math.min(window.devicePixelRatio || 1, MAXDPR);
  W = stage.clientWidth; H = stage.clientHeight;
  for (const c of [baseCanvas, isoCanvas, fxCanvas]) {
    if (!c) continue;
    c.width = W * dpr; c.height = H * dpr;
    c.style.width = W + 'px'; c.style.height = H + 'px';
    c.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  if (glCanvas) {
    glCanvas.width = W * dpr; glCanvas.height = H * dpr;
    glCanvas.style.width = W + 'px'; glCanvas.style.height = H + 'px';
  }
  if (gpuCanvas) {
    gpuCanvas.style.width = W + 'px'; gpuCanvas.style.height = H + 'px';
    if (gpuParticles) gpuParticles.resize();
  }
  const R = Math.min(W, H) * 0.46 * zoom;
  if (!globe) globe = new Globe(W / 2, H / 2, R);
  else globe.resize(W / 2, H / 2, R);
  syncGL();
}
const ZOOM_MAX = 10;
function setZoom(z) {
  zoom = Math.max(0.6, Math.min(ZOOM_MAX, z));
  const R = Math.min(W, H) * 0.46 * zoom;
  globe.resize(W / 2, H / 2, R);
  syncGL(); viewMoved();
  for (const L of layers) L.field.setCount(layerCount());
  updateWindRegion();
  baseDirty = true; isoDirty = true; clearFx();
}
function updateWindRegion() {
  const span = 360 / zoom;
  for (const L of layers) L.field.setRegion(globe.lon0, globe.lat0, span);
}
async function fetchField(lvl) {
  const d = await RG_API.wind(lvl, rangeHours);
  if (!d.frames || !d.frames.length) throw new Error('The run came back with no hours in it.');
  return d;
}
function runLabel(iso) {
  const d = new Date(iso);
  return `${String(d.getUTCHours()).padStart(2, '0')}z run (${inCT(d, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })})`;
}
const hoursOld = (iso) => { const h = Math.round((Date.now() - new Date(iso)) / 3600e3); return h === 1 ? '1 hour old' : h + ' hours old'; };
function gfsNotice(bad, old, split) {
  const names = (a) => a.map(x => lvlLabel(x.level)).join(' and ');
  const parts = [];
  if (bad.length) parts.push(`GFS ${names(bad)} isn't fetching. ${bad[0].reason} ${layers.length ? `Only ${lvlLabel(layers[0].level)} is drawn.` : bad[0].miss ? 'No saved run reaches now, so no wind is drawn.' : 'No wind is drawn.'}`);
  if (old.length) parts.push(`${bad.length ? '' : `GFS isn't fetching. ${old[0].reason} `}Showing the last run that loaded: ${runLabel(old[0].cycleISO)}, ${hoursOld(old[0].cycleISO)}.`);
  if (split) parts.push(`Compare needs both levels from one run. ${split} Only ${lvlLabel(layers[0].level)} is drawn.`);
  if (parts.length) rgNotices.set('gfs', { text: parts.join(' '), retry: retryGfs });
  else rgNotices.clear('gfs');
}
function retryGfs() {
  for (const k in profileFields) delete profileFields[k];
  capeField = null; capeTried = null;
  rebuildLayers();
}
const baseCount = () => Math.round((W * H > 900000 ? 4200 : 2800) * qScale);
function layerCount() {
  const mult = Math.min(zoom, 2.5);
  return Math.round((compare ? baseCount() * 0.62 : baseCount()) * mult);
}
function makeLayer(data, mode, lvl, count) { return { field: new ParticleField(data, count), mode, level: lvl }; }
let buildSeq = 0;
async function rebuildLayers() {
  const seq = ++buildSeq;
  clearFx();
  const asks = compare ? [['surface', 'lower'], [upperLevel, 'upper']] : [[level, 'speed']];
  const slow = setTimeout(() => {
    if (seq === buildSeq) rgNotices.set('gfs', { kind: 'info', text: `Still loading GFS ${asks.map(a => lvlLabel(a[0])).join(' and ')}…` });
  }, 4000);
  const got = await Promise.all(asks.map(([lv]) => fetchField(lv).then(d => ({ d }), e => ({ e }))));
  clearTimeout(slow);
  if (seq !== buildSeq) return;
  const bad = [], old = [];
  let next = [], split = '';
  got.forEach(({ d, e }, i) => {
    const [lv, mode] = asks[i];
    if (e) { bad.push({ level: lv, reason: e.message, miss: !!e.miss }); return; }
    if (d.notFetching) old.push({ level: lv, reason: d.notFetching.reason, cycleISO: d.cycleISO });
    next.push(makeLayer(d, mode, lv, layerCount()));
  });
  if (next.length === 2 && !sameRun(next[0].field, next[1].field)) {
    split = `${lvlLabel(next[0].level)} is the ${runLabel(next[0].field.cycleISO)} and ${lvlLabel(next[1].level)} is the ${runLabel(next[1].field.cycleISO)}.`;
    next = [next[0]];
  }
  layers = next;
  gfsNotice(bad, old.filter(o => next.some(L => L.level === o.level)), split);
  capeTried = null;
  const panel = document.getElementById('readout');
  if (!layers.length) panel.hidden = true;
  else if (!panel.hidden && lastClickLon !== null) readGeo({ lon: lastClickLon, lat: lastClickLat });
  if (!layers.length) { isoSegs = null; isoCenters = null; document.getElementById('tlTime').textContent = '—'; }
  document.getElementById('tlHead').hidden = !layers.length;
  baseDirty = true; isoDirty = true;
  if (!primary() || ft > primary().nFrames - 1) ft = 0;
  glOvFrame = -1; canvasOvFrame = -1;
  isoSig = null;
  gpuWindFrame = -1;
  highlightMode = null;
  updateWindRegion();
  markActiveLevel(); updateLegend(); renderTicks();
}
const primary = () => layers[0] && layers[0].field;
function warmup() {
  for (let k = 0; k < 40; k++) { for (const L of layers) { L.field.step(ft); } }
  rgFadeFx(fxCtx, W, H);
  for (const L of layers) L.field.drawTrails(fxCtx, globe, L.mode);
}
function loop(ts) {
  if (ts) { if (lastTs) frameAvg += ((ts - lastTs) - frameAvg) * 0.1; lastTs = ts; }
  if (++qTick >= 45) { qTick = 0; adaptQuality(); }
  glide(ts);
  const pf = primary();
  if (playing && !scrubbing && pf) { ft += BASE_FT * LOOP_MUL[loopIdx]; if (ft > pf.nFrames - 1) ft = 0; }
  if (!glMode && SCALAR[overlay] && pf && pf.nFrames) {
    const f0 = Math.floor(ft) % pf.nFrames;
    if (f0 !== canvasOvFrame) { canvasOvFrame = f0; baseDirty = true; }
  }
  syncPictures();
  if (moving && performance.now() - movedAt > 160) { moving = false; baseDirty = true; }
  if (glMode) {
    if (glGlobe) { updateGLOverlay(); glGlobe.render(); }
  } else if (baseDirty) { drawBase(); baseDirty = false; }
  drawOverlays();
  const pf2 = primary();
  const gpuActive = useGPU && gpuParticles && !compare && pf2 && pf2.frames && pf2.nFrames;
  if (gpuActive) {
    if (gpuWasActive === false) clearFx();
    const f0 = Math.floor(ft) % pf2.nFrames, f1 = Math.min(f0 + 1, pf2.nFrames - 1);
    if (f0 !== gpuWindFrame && pf2.frames[f0] && pf2.frames[f1]) {
      gpuParticles.setWind(pf2.header, pf2.frames[f0], pf2.frames[f1]); gpuWindFrame = f0;
    }
    gpuParticles.speedMul = WIND_MUL[windIdx];
    gpuParticles.update(globe, ft);
  } else {
    if (gpuWasActive && gpuParticles) gpuParticles.clear();
    if (layers.length) {
      rgFadeFx(fxCtx, W, H);
      const dimOther = compare && highlightMode, boost = overlay !== 'none';
      for (const L of layers) {
        L.field.speed = WIND_MUL[windIdx];
        L.field.step(ft);
        fxCtx.globalAlpha = (dimOther && L.mode !== highlightMode) ? 0.10 : 1;
        L.field.drawTrails(fxCtx, globe, L.mode, boost);
      }
      fxCtx.globalAlpha = 1;
    }
  }
  gpuWasActive = gpuActive;
  updateTime();
  requestAnimationFrame(loop);
}
function adaptQuality() {
  if (!layers.length) return;
  let nq = qScale;
  if (frameAvg > 30 && qScale > 0.3) nq = Math.max(0.3, qScale - 0.12);
  else if (frameAvg < 18 && qScale < 1) nq = Math.min(1, qScale + 0.08);
  if (nq === qScale) return;
  qScale = nq;
  for (const L of layers) L.field.setCount(layerCount());
}
function drawBase() {
  baseCtx.clearRect(0, 0, W, H);
  const { cx, cy, R } = globe;
  drawHalo();
  const g = baseCtx.createRadialGradient(cx - R * 0.3, cy - R * 0.3, R * 0.2, cx, cy, R);
  g.addColorStop(0, '#123243'); g.addColorStop(1, '#08131c');
  baseCtx.beginPath(); baseCtx.arc(cx, cy, R, 0, 2 * Math.PI); baseCtx.fillStyle = g; baseCtx.fill();
  Earth.draw(baseCtx, globe);
  drawGraticule();
  if (SCALAR[overlay]) drawScalarOverlay();
  if (flowPic) { drawDayNight(); drawPictures(); }
  drawBorders();
  if (showStates) drawStateBorders();
  if (showRivers) drawRivers();
  if (!flowPic) drawDayNight();
  baseCtx.beginPath(); baseCtx.arc(cx, cy, R, 0, 2 * Math.PI);
  baseCtx.strokeStyle = 'rgba(120,150,170,0.35)'; baseCtx.lineWidth = 1; baseCtx.stroke();
}
function subsolar(date = new Date()) {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const day = (date - start) / 86400000;
  const dec = -23.44 * Math.cos(2 * Math.PI / 365 * (day + 10));
  const utcH = date.getUTCHours() + date.getUTCMinutes() / 60;
  let lon = 15 * (12 - utcH); lon = ((lon + 180) % 360 + 360) % 360 - 180;
  return { lon, lat: dec };
}
function drawHalo() {
  const { cx, cy, R } = globe;
  const g = baseCtx.createRadialGradient(cx, cy, R * 0.95, cx, cy, R * 1.15);
  g.addColorStop(0, 'rgba(70,140,210,0)'); g.addColorStop(0.55, 'rgba(74,146,214,0.30)'); g.addColorStop(1, 'rgba(74,146,214,0)');
  baseCtx.fillStyle = g; baseCtx.beginPath(); baseCtx.arc(cx, cy, R * 1.15, 0, 2 * Math.PI); baseCtx.fill();
}
function drawDayNight() {
  const { cx, cy, R } = globe, ss = subsolar();
  const sp = globe.project(ss.lon, ss.lat);
  const l = (ss.lon - globe.lon0) * D2R, p = ss.lat * D2R, p0 = globe.lat0 * D2R;
  const cosc = Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(l);
  let dx = sp.x - cx, dy = sp.y - cy, dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
  const cxs = cosc >= 0 ? sp.x : cx + dx * R * 1.7, cys = cosc >= 0 ? sp.y : cy + dy * R * 1.7;
  baseCtx.save();
  baseCtx.beginPath(); baseCtx.arc(cx, cy, R, 0, 2 * Math.PI); baseCtx.clip();
  baseCtx.globalCompositeOperation = 'soft-light';
  const g = baseCtx.createRadialGradient(cxs, cys, R * 0.08, cxs, cys, R * (cosc >= 0 ? 2.2 : 2.7));
  g.addColorStop(0, 'rgba(255,248,228,0.85)');
  g.addColorStop(0.40, 'rgba(200,205,205,0.22)');
  g.addColorStop(0.60, 'rgba(14,20,36,0.48)');
  g.addColorStop(1, 'rgba(0,2,10,0.90)');
  baseCtx.fillStyle = g; baseCtx.fillRect(cx - R, cy - R, 2 * R, 2 * R);
  baseCtx.restore();
}
function drawBorders() {
  if (!borders.length) return;
  baseCtx.strokeStyle = 'rgba(155,185,205,0.42)'; baseCtx.lineWidth = 1;
  for (const line of borders) {
    baseCtx.beginPath(); let pen = false, plon = null;
    for (const [lon, lat] of line) {
      const q = globe.project(lon, lat);
      if (!q.visible || (plon !== null && Math.abs(lon - plon) > 180)) { pen = false; plon = lon; continue; }
      if (!pen) { baseCtx.moveTo(q.x, q.y); pen = true; } else baseCtx.lineTo(q.x, q.y);
      plon = lon;
    }
    baseCtx.stroke();
  }
}
function drawStateBorders() {
  if (!stateBorders.length) return;
  baseCtx.strokeStyle = 'rgba(150,175,195,0.30)'; baseCtx.lineWidth = 0.7;
  for (const line of stateBorders) {
    baseCtx.beginPath(); let pen = false, plon = null;
    for (const [lon, lat] of line) {
      const q = globe.project(lon, lat);
      if (!q.visible || (plon !== null && Math.abs(lon - plon) > 180)) { pen = false; plon = lon; continue; }
      if (!pen) { baseCtx.moveTo(q.x, q.y); pen = true; } else baseCtx.lineTo(q.x, q.y);
      plon = lon;
    }
    baseCtx.stroke();
  }
}
function drawRivers() {
  if (!rivers.length) return;
  baseCtx.lineJoin = 'round'; baseCtx.lineCap = 'round';
  for (const r of rivers) {
    if (r.kind === 'lake') {
      baseCtx.beginPath(); let started = false, ok = true;
      for (const [lon, lat] of r.pts) {
        const q = globe.project(lon, lat);
        if (!q.visible) { ok = false; break; }
        if (!started) { baseCtx.moveTo(q.x, q.y); started = true; } else baseCtx.lineTo(q.x, q.y);
      }
      if (ok && started) { baseCtx.closePath(); baseCtx.fillStyle = 'rgba(95,175,235,0.85)'; baseCtx.fill();
        baseCtx.strokeStyle = 'rgba(140,205,245,0.9)'; baseCtx.lineWidth = 0.8; baseCtx.stroke(); }
      continue;
    }
    baseCtx.strokeStyle = 'rgba(90,165,230,0.8)'; baseCtx.lineWidth = 1.2;
    baseCtx.beginPath(); let pen = false, plon = null;
    for (const [lon, lat] of r.pts) {
      const q = globe.project(lon, lat);
      if (!q.visible || (plon !== null && Math.abs(lon - plon) > 180)) { pen = false; plon = lon; continue; }
      if (!pen) { baseCtx.moveTo(q.x, q.y); pen = true; } else baseCtx.lineTo(q.x, q.y);
      plon = lon;
    }
    baseCtx.stroke();
  }
}
function drawGraticule() {
  baseCtx.strokeStyle = 'rgba(120,150,170,0.12)'; baseCtx.lineWidth = 1;
  for (let lat = -60; lat <= 60; lat += 30) polyline(latCircle(lat));
  for (let lon = -180; lon < 180; lon += 30) polyline(meridian(lon));
}
function latCircle(lat) { const pts = []; for (let lon = -180; lon <= 180; lon += 4) pts.push([lon, lat]); return pts; }
function meridian(lon) { const pts = []; for (let lat = -88; lat <= 88; lat += 4) pts.push([lon, lat]); return pts; }
function polyline(coords) {
  baseCtx.beginPath(); let pen = false;
  for (const [lon, lat] of coords) {
    const q = globe.project(lon, lat);
    if (!q.visible) { pen = false; continue; }
    if (!pen) { baseCtx.moveTo(q.x, q.y); pen = true; } else baseCtx.lineTo(q.x, q.y);
  }
  baseCtx.stroke();
}
function drawScalarOverlay() {
  const pf = primary(); if (!pf || !pf.nFrames) return;
  const img = ensureRaster(Math.floor(ft) % pf.nFrames); if (!img) return;
  const { cx, cy, R } = globe, R2 = R * 2;
  const S = Math.max(64, Math.round(Math.min(R2, 360) * (qScale >= 1 ? 1 : 0.6)));
  if (!_ovProj) _ovProj = document.createElement('canvas');
  if (_ovProj.width !== S) { _ovProj.width = S; _ovProj.height = S; }
  const octx = _ovProj.getContext('2d'), out = octx.createImageData(S, S), od = out.data;
  const rw = img.width, rh = img.height, rd = img.data;
  for (let by = 0; by < S; by++) {
    for (let bx = 0; bx < S; bx++) {
      const sx = cx - R + (bx + 0.5) / S * R2, sy = cy - R + (by + 0.5) / S * R2;
      const geo = globe.invert(sx, sy); if (!geo) continue;
      let fu = ((geo.lon + 180) / 360) * rw - 0.5, fv = ((90 - geo.lat) / 180) * rh - 0.5;
      let u0 = Math.floor(fu), v0 = Math.floor(fv); const tu = fu - u0, tv = fv - v0;
      u0 = ((u0 % rw) + rw) % rw; const u1 = (u0 + 1) % rw;
      v0 = Math.max(0, Math.min(rh - 1, v0)); const v1 = Math.min(rh - 1, v0 + 1);
      const o00 = (v0 * rw + u0) * 4, o10 = (v0 * rw + u1) * 4, o01 = (v1 * rw + u0) * 4, o11 = (v1 * rw + u1) * 4;
      const lp = (a, b, c, d) => (a * (1 - tu) + b * tu) * (1 - tv) + (c * (1 - tu) + d * tu) * tv;
      const a = lp(rd[o00 + 3], rd[o10 + 3], rd[o01 + 3], rd[o11 + 3]);
      if (a <= 2) continue;
      const o = (by * S + bx) * 4;
      od[o]     = lp(rd[o00],     rd[o10],     rd[o01],     rd[o11]);
      od[o + 1] = lp(rd[o00 + 1], rd[o10 + 1], rd[o01 + 1], rd[o11 + 1]);
      od[o + 2] = lp(rd[o00 + 2], rd[o10 + 2], rd[o01 + 2], rd[o11 + 2]);
      od[o + 3] = Math.round(0.62 * a);
    }
  }
  octx.putImageData(out, 0, 0);
  baseCtx.save();
  baseCtx.beginPath(); baseCtx.arc(cx, cy, R, 0, 2 * Math.PI); baseCtx.clip();
  baseCtx.imageSmoothingEnabled = true;
  baseCtx.drawImage(_ovProj, cx - R, cy - R, R2, R2);
  baseCtx.restore();
}
function buildLevelButtons() {
  const row = document.getElementById('levels');
  [['surface', 'Surface'], ['850hPa', '850'], ['500hPa', '500'], ['250hPa', '250']].forEach(([v, label]) => {
    const b = document.createElement('button');
    b.className = 'lvl'; b.dataset.level = v; b.textContent = label;
    b.onclick = () => onLevelClick(v);
    row.appendChild(b);
  });
}
function onLevelClick(v) {
  if (compare) {
    if (v === 'surface') { compare = false; level = 'surface'; syncCompareBtn(); }
    else upperLevel = v;
  } else {
    level = v;
  }
  rebuildLayers();
}
function markActiveLevel() {
  const active = compare ? upperLevel : level;
  document.querySelectorAll('.lvl').forEach(b => {
    b.classList.toggle('on', b.dataset.level === active);
    b.classList.toggle('lower', compare && b.dataset.level === 'surface');
  });
}
function toggleCompare() {
  compare = !compare;
  if (compare && upperLevel === 'surface') upperLevel = '250hPa';
  syncCompareBtn();
  rebuildLayers();
}
function syncCompareBtn() {
  const slim = window.matchMedia && matchMedia('(max-width: 640px), (max-height: 520px)').matches;
  document.getElementById('compareBtn').textContent = compare ? (slim ? '⇅ sfc/' + shortLvl(upperLevel) : '⇅ Compare: sfc vs ' + shortLvl(upperLevel)) : slim ? '⇅ Compare' : '⇅ Compare: off';
}
const shortLvl = (l) => l === 'surface' ? 'sfc' : l.replace('hPa', '');
const lvlLabel = (l) => l === 'surface' ? 'Surface' : l.replace('hPa', ' mb');
function buildLayersMenu() {
  const btn = document.getElementById('layersBtn'); if (!btn) return;
  const pop = document.createElement('div'); pop.className = 'panel layers-pop'; pop.id = 'layersPop'; pop.hidden = true;
  const bases = [['none', 'None'], ['temp', 'Temperature'], ['cape', 'Instability (CAPE)'], ['wind', 'Wind speed'], ['radar', 'Radar'], ['vapor', 'Water vapor'], ['clouds', 'Clouds']];
  pop.innerHTML = `<div class="lp-h">Base map</div>` +
    bases.map(([v, l]) => `<label class="lp-opt"><input type="radio" name="ovbase" value="${v}"${v === 'none' ? ' checked' : ''}><span>${l}</span></label>`).join('') +
    `<div class="lp-h">Lines</div>` +
    `<label class="lp-opt"><input type="checkbox" id="isoChk"><span>Pressure isobars</span></label>` +
    `<label class="lp-opt"><input type="checkbox" id="stateChk" checked><span>State borders</span></label>` +
    `<label class="lp-opt"><input type="checkbox" id="riverChk" checked><span>Rivers</span></label>` +
    `<div class="lp-h">Places</div>` +
    `<label class="lp-opt"><input type="checkbox" id="cityChk" checked><span>Cities</span></label>` +
    `<label class="lp-opt"><input type="checkbox" id="lmkChk" checked><span>Landmarks</span></label>` +
    (gpuAvail ? `<div class="lp-h">Wind</div>` +
      `<label class="lp-opt"><input type="checkbox" id="gpuChk"><span>GPU wind (HD)</span><span class="lp-tag">beta</span></label>` : '');
  document.getElementById('stage').appendChild(pop);
  btn.onclick = (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; };
  pop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => { pop.hidden = true; });
  pop.querySelectorAll('input[name=ovbase]').forEach(r => { r.onchange = () => setOverlay(r.value); });
  document.getElementById('isoChk').onchange = (e) => setIsobars(e.target.checked);
  document.getElementById('stateChk').onchange = (e) => { showStates = e.target.checked; if (glGlobe) glGlobe.statesOn = showStates; baseDirty = true; };
  document.getElementById('riverChk').onchange = (e) => { showRivers = e.target.checked; if (glGlobe) glGlobe.riversOn = showRivers; baseDirty = true; };
  document.getElementById('cityChk').onchange = (e) => { showCities = e.target.checked; isoDirty = true; };
  document.getElementById('lmkChk').onchange = (e) => { showLandmarks = e.target.checked; isoDirty = true; };
  const gc = document.getElementById('gpuChk'); if (gc) gc.onchange = (e) => setGPU(e.target.checked);
  updateLayersBtn();
}
function setOverlay(v) {
  overlay = v;
  rgNotices.clear('pic'); noteOverlay(null);
  if (PIC_SAY[v]) openPictures(v);
  flowTag = '';
  capeTried = null;
  glOvFrame = -1; canvasOvFrame = -1;
  updateLayersBtn(); baseDirty = true; updateLegend();
}
function setIsobars(on) {
  isobars = on; isoDirty = true; isoSig = null;
  if (!on && isoCtx) { isoCtx.clearRect(0, 0, W, H); isoSegs = null; }
  updateLayersBtn();
}
function setGPU(on) {
  useGPU = on && gpuAvail;
  gpuWindFrame = -1;
  if (gpuParticles) gpuParticles.clear();
  clearFx();
  updateLayersBtn();
}
function updateLayersBtn() {
  const btn = document.getElementById('layersBtn'); if (!btn) return;
  const parts = [];
  if (overlay !== 'none') parts.push(overlay);
  if (isobars) parts.push('isobars');
  if (useGPU) parts.push('GPU');
  btn.textContent = parts.length ? '☰ ' + parts.join(' + ') : '☰ Layers';
}
function togglePlay() {
  playing = !playing;
  document.getElementById('playBtn').textContent = playing ? '❚❚' : '▶';
}
function cycleLoop() {
  loopIdx = (loopIdx + 1) % LOOP_MUL.length;
  const b = document.getElementById('speedBtn'); if (b) b.textContent = '⏱ ' + LOOP_LABELS[loopIdx];
}
function cycleWind() {
  windIdx = (windIdx + 1) % WIND_MUL.length;
  const b = document.getElementById('windBtn'); if (b) b.textContent = '💨 ' + WIND_LABELS[windIdx];
}
function cycleExpand() {
  rangeHours = EXPAND[(EXPAND.indexOf(rangeHours) + 1) % EXPAND.length];
  document.getElementById('expandBtn').textContent = rangeHours + 'h';
  ft = 0;
  for (const k in profileFields) delete profileFields[k];
  capeField = null; capeTried = null;
  rebuildLayers();
}
const ftToFhour = (f, t) => { const fh = f.fhours, i = Math.floor(t); return i >= fh.length - 1 ? fh[fh.length - 1] : fh[i] + (t - i) * (fh[i + 1] - fh[i]); };
function fhourToFt(f, fhour) {
  const fh = f.fhours;
  if (fhour <= fh[0]) return 0;
  for (let i = 0; i < fh.length - 1; i++) if (fhour <= fh[i + 1]) return i + (fhour - fh[i]) / (fh[i + 1] - fh[i]);
  return fh.length - 1;
}
const validDate = (f, t) => new Date(new Date(f.cycleISO).getTime() + ftToFhour(f, t) * 3600e3);
const inCT = (d, o) => d.toLocaleString('en-US', Object.assign({ timeZone: 'America/Chicago' }, o));
const inPT = (d, o) => d.toLocaleString('en-US', Object.assign({ timeZone: 'America/Los_Angeles' }, o));
function renderTicks() {
  const f = primary(); const box = document.getElementById('tlTicks');
  if (!f || !f.fhours || !f.cycleISO) { box.innerHTML = ''; return; }
  const h0 = f.fhours[0], hEnd = f.fhours[f.fhours.length - 1], span = (hEnd - h0) || 1;
  const labelStep = span <= 12 ? 3 : span <= 24 ? 6 : 12;
  const base = new Date(f.cycleISO).getTime();
  let html = '<div class="tl-base"></div>';
  for (let h = h0; h <= hEnd; h++) {
    const x = ((h - h0) / span) * 100;
    const d = new Date(base + h * 3600e3);
    const localH = Number(inCT(d, { hour: '2-digit', hour12: false }).replace(/\D/g, ''));
    const isDay = localH === 0;
    const isMajor = (h - h0) % labelStep === 0 || isDay;
    html += `<div class="tl-tick ${isMajor ? 'major' : 'minor'}${isDay ? ' day' : ''}" style="left:${x}%"></div>`;
    if (isMajor) {
      const lab = isDay ? inCT(d, { weekday: 'short' }) : inCT(d, { hour: 'numeric', hour12: true }).replace(' ', '').toLowerCase();
      const edge = x < 3 ? ' first' : x > 97 ? ' last' : '';
      html += `<div class="tl-lab ${isDay ? 'day' : ''}${edge}" style="left:${x}%">${lab}</div>`;
    }
  }
  box.innerHTML = html;
}
function wireTimeline() {
  const tl = document.getElementById('timeline');
  let dragging = false;
  const setFromX = (clientX) => {
    const f = primary(); if (!f) return;
    const rect = tl.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const h0 = f.fhours[0], hEnd = f.fhours[f.fhours.length - 1];
    ft = fhourToFt(f, h0 + x * (hEnd - h0));
    clearFx();
  };
  tl.addEventListener('pointerdown', (e) => { dragging = true; scrubbing = true; setFromX(e.clientX); tl.setPointerCapture(e.pointerId); });
  tl.addEventListener('pointermove', (e) => { if (dragging) setFromX(e.clientX); });
  tl.addEventListener('pointerup', () => { dragging = false; scrubbing = false; });
}
function updateTime() {
  const f = primary(); if (!f || !f.fhours) return;
  const h0 = f.fhours[0], span = (f.fhours[f.fhours.length - 1] - h0) || 1;
  document.getElementById('tlHead').style.left = (((ftToFhour(f, ft) - h0) / span) * 100) + '%';
  const el = document.getElementById('tlTime');
  if (f.cycleISO) {
    const d = validDate(f, ft);
    const cst = inCT(d, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
    const pst = inPT(d, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
    el.innerHTML = `<b>${cst}</b> <span class="z2">· ${pst}</span>`;
  } else {
    el.textContent = 'T+' + Math.round((ft / f.nFrames) * 24) + 'h';
  }
}
function rampLegend(grad, lo, hi) {
  return `<span style="font-size:11px;opacity:.85">${lo}</span>` +
    `<span style="display:inline-block;width:118px;height:9px;border-radius:5px;margin:0 7px;vertical-align:middle;` +
    `background:linear-gradient(90deg,${grad})"></span><span style="font-size:11px;opacity:.85">${hi}</span>`;
}
const RAMP_CSS = {
  noaa: 'rgb(130,125,170),rgb(85,110,180),rgb(80,200,190),rgb(30,200,50),rgb(10,120,20),rgb(250,240,40),rgb(250,150,10),rgb(240,20,20),rgb(160,0,20),rgb(230,60,220),rgb(255,255,255)',
  radar: 'rgba(120,205,230,.6),rgb(60,170,210),rgb(10,95,150),rgb(120,190,60),rgb(255,225,40),rgb(255,170,20),rgb(235,30,25),rgb(170,0,20),rgb(235,70,220),rgb(255,255,255)',
  temp: 'rgb(28,20,70),rgb(40,60,160),rgb(40,140,210),rgb(90,200,210),rgb(90,200,120),rgb(180,220,70),rgb(245,210,60),rgb(240,130,40),rgb(210,50,40)',
  cape: 'rgba(60,120,60,0),rgb(70,150,70),rgb(150,210,70),rgb(240,220,70),rgb(240,150,45),rgb(225,60,45),rgb(220,70,190)',
  wind: 'rgba(40,90,150,0),rgb(60,140,200),rgb(70,200,190),rgb(150,220,90),rgb(245,215,70),rgb(240,130,45),rgb(225,60,55),rgb(250,245,255)',
};
function updateLegend() {
  const el = document.getElementById('legend'); if (!el) return;
  if (!compare && overlay === 'temp') { el.innerHTML = rampLegend(RAMP_CSS.temp, '−40°F', '120°F'); return; }
  if (!compare && overlay === 'cape') { el.innerHTML = rampLegend(RAMP_CSS.cape, '0', '4000 J/kg') + ' <span style="font-size:11px;opacity:.7">CAPE</span>'; return; }
  if (!compare && overlay === 'wind') { el.innerHTML = rampLegend(RAMP_CSS.wind, '0', '150 mph'); return; }
  const dim = (s) => ` <span style="font-size:11px;opacity:.7">${s}</span>`;
  if (overlay === 'radar') {
    const rg = pics.radar && pics.radar.slots.region, ready = rg && !rg.marks;
    el.innerHTML = rampLegend(ready ? RAMP_CSS.noaa : RAMP_CSS.radar, '10', '75 dBZ') + (ready ? '' : dim("shaded = US radar can't see"));
    return;
  }
  if (overlay === 'vapor') { el.innerHTML = rampLegend('rgb(10,10,10),rgb(240,240,240)', 'dry', 'moist') + dim('none past 72°'); return; }
  if (overlay === 'clouds') { el.innerHTML = rampLegend('rgba(255,255,255,0),rgb(255,255,255)', 'warm', 'cold') + dim('infrared · none past 72° · cold ground shows faintly'); return; }
  if (!layers.length) { el.innerHTML = ''; return; }
  if (compare) {
    const key = { lower: 'rgba(120,190,255,.9)', upper: 'rgba(255,200,110,.95)' };
    el.innerHTML = layers.map(L => `<span class="dot" style="background:${key[L.mode] || key.lower}"></span>${L.level === 'surface' ? 'surface' : lvlLabel(L.level)}`).join('');
  } else {
    el.innerHTML = `<span class="dot calm"></span>calm<span class="dot mid"></span><span class="dot jet"></span>jet`;
  }
}
function clearFx() { fxCtx.clearRect(0, 0, W, H); if (useGPU && gpuParticles) gpuParticles.clear(); }
let spin = null, spinAt = 0;
function turned() { syncGL(); viewMoved(); updateWindRegion(); clearFx(); baseDirty = true; isoDirty = true; }
function holdPlace(g, p) {
  for (let i = 0; i < 2; i++) {
    const c = globe.invert(p.x, p.y);
    if (!c) return false;
    let dLon = g.lon - c.lon; if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
    if (i === 0) globe.rotate(0, clamp(g.lat - c.lat, -12, 12));
    else globe.rotate(clamp(dLon, -25, 25), 0);
  }
  return true;
}
function glide(ts) {
  if (!spin || !ts) return;
  const dt = Math.min(50, ts - spinAt); spinAt = ts;
  globe.rotate(spin.x * dt, spin.y * dt);
  const k = Math.exp(-dt / 150); spin.x *= k; spin.y *= k;
  turned();
  if (Math.hypot(spin.x, spin.y) * globe.R * D2R < 0.012) spin = null;
}
function wirePointer() {
  const live = new Map(), calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let grab = null, start = null, far = false, pinch = null, lastMove = null, speed = null, tapAt = 0, tapP = null, tapTimer = 0;
  const at = (e) => { const r = fxCanvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const two = () => { const [a, b] = [...live.values()]; return { d: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), m: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }; };
  const take = (p) => { grab = globe.invert(p.x, p.y); start = p; lastMove = { p, t: performance.now(), lon: globe.lon0, lat: globe.lat0 }; speed = null; };
  fxCanvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    spin = null;
    try { fxCanvas.setPointerCapture(e.pointerId); } catch (_) {  }
    live.set(e.pointerId, at(e));
    if (live.size === 1) { far = false; take(at(e)); }
    else if (live.size === 2) { const t = two(); far = true; pinch = { d: t.d, z: zoom, g: globe.invert(t.m.x, t.m.y) }; }
  });
  fxCanvas.addEventListener('pointermove', (e) => {
    if (!live.has(e.pointerId)) return;
    const p = at(e); live.set(e.pointerId, p);
    if (live.size >= 2 && pinch) {
      const t = two();
      setZoom(pinch.z * t.d / pinch.d);
      if (pinch.g) holdPlace(pinch.g, t.m);
      turned();
      return;
    }
    if (!far && Math.hypot(p.x - start.x, p.y - start.y) < (e.pointerType === 'mouse' ? 3 : 8)) return;
    far = true;
    const prev = lastMove;
    if (!(grab && holdPlace(grab, p))) {
      globe.rotate(-(p.x - prev.p.x) / globe.R * R2D, (p.y - prev.p.y) / globe.R * R2D);
      grab = null;
    }
    const now = performance.now(), dt = Math.max(1, now - prev.t);
    let dl = globe.lon0 - prev.lon; if (dl > 180) dl -= 360; else if (dl < -180) dl += 360;
    const v = { x: dl / dt, y: (globe.lat0 - prev.lat) / dt };
    speed = speed ? { x: speed.x * 0.6 + v.x * 0.4, y: speed.y * 0.6 + v.y * 0.4 } : v;
    lastMove = { p, t: now, lon: globe.lon0, lat: globe.lat0 };
    turned();
  });
  const letGo = (e, real) => {
    if (!live.delete(e.pointerId)) return;
    pinch = null;
    if (live.size === 1) { take([...live.values()][0]); far = true; return; }
    if (live.size) return;
    const p = at(e);
    if (far) {
      if (real && speed && !calm && performance.now() - lastMove.t < 80 && Math.hypot(speed.x, speed.y) * globe.R * D2R > 0.15) {
        const px = Math.hypot(speed.x, speed.y) * globe.R * D2R, cap = Math.min(1, 0.9 / px);
        spin = { x: speed.x * cap, y: speed.y * cap }; spinAt = lastTs || performance.now();
      }
      return;
    }
    if (!real) return;
    clearTimeout(tapTimer);
    const now = performance.now();
    if (now - tapAt < 320 && tapP && Math.hypot(p.x - tapP.x, p.y - tapP.y) < 34) {
      tapAt = 0;
      const g = globe.invert(p.x, p.y);
      setZoom(zoom * 1.8); if (g) holdPlace(g, p); turned();
      return;
    }
    tapAt = now; tapP = p;
    if (e.pointerType === 'mouse') readAt(p.x, p.y);
    else tapTimer = setTimeout(() => readAt(p.x, p.y), 330);
  };
  fxCanvas.addEventListener('pointerup', (e) => letGo(e, true));
  fxCanvas.addEventListener('pointercancel', (e) => letGo(e, false));
  fxCanvas.addEventListener('wheel', (e) => {
    e.preventDefault(); spin = null;
    const p = at(e), g = globe.invert(p.x, p.y);
    setZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
    if (g) holdPlace(g, p);
    turned();
  }, { passive: false });
}
const windFrom = (u, v) => (270 - Math.atan2(v, u) * R2D + 360) % 360;
const cToF = (c) => c * 9 / 5 + 32;
const msToMph = (ms) => ms * 2.2369363;
const hpaToInHg = (h) => h * 0.02952998;
const kmToMi = (km) => km * 0.6213712;
const fmtTemp = (t) => (t === undefined ? '' : `<b>${cToF(t).toFixed(0)} °F</b>`);
function haversine(la1, lo1, la2, lo2) {
  const D = Math.PI / 180, r = 6371;
  const dLa = (la2 - la1) * D, dLo = (lo2 - lo1) * D;
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(la1 * D) * Math.cos(la2 * D) * Math.sin(dLo / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
}
function bearing(la1, lo1, la2, lo2) {
  const D = Math.PI / 180;
  const y = Math.sin((lo2 - lo1) * D) * Math.cos(la2 * D);
  const x = Math.cos(la1 * D) * Math.sin(la2 * D) - Math.sin(la1 * D) * Math.cos(la2 * D) * Math.cos((lo2 - lo1) * D);
  return (Math.atan2(y, x) * R2D + 360) % 360;
}
function nearestCity(lon, lat) {
  if (!cities.length) return null;
  let best = null, bd = Infinity;
  for (const c of cities) { const d = haversine(lat, lon, c.lat, c.lon); if (d < bd) { bd = d; best = c; } }
  return { name: best.n, cc: best.c, km: bd, dir: compass(bearing(lat, lon, best.lat, best.lon)) };
}
function cityLine(lon, lat) {
  const c = nearestCity(lon, lat);
  if (!c) return '';
  const dist = c.km < 1 ? 'here' : `${Math.round(kmToMi(c.km))} mi ${c.dir}`;
  return `<div class="ro-city">near <b>${esc(c.name)}</b>, ${esc(c.cc)} · ${dist}</div>`;
}
function readAt(px, py) {
  const geo = globe.invert(px, py);
  if (!geo || !layers.length) { document.getElementById('readout').hidden = true; return; }
  readGeo(geo);
}
function readGeo(geo) {
  const panel = document.getElementById('readout');
  const loc = `${fmtLat(geo.lat)}, ${fmtLon(geo.lon)}`;
  panel.hidden = false;
  if (layers.length === 2) {
    const lo = layers[0].field.sample(geo.lon, geo.lat, ft);
    const up = layers[1].field.sample(geo.lon, geo.lat, ft);
    const su = up.u - lo.u, sv = up.v - lo.v;
    const sh = Math.hypot(su, sv);
    panel.innerHTML =
      `<div class="ro-h">${loc} · surface vs ${lvlLabel(layers[1].level)}</div>` +
      cityLine(geo.lon, geo.lat) +
      row('surface', lo, 'rgba(120,190,255,.95)', 'lower') +
      row(lvlLabel(layers[1].level), up, 'rgba(255,200,110,.98)', 'upper') +
      `<div class="ro-row shear"><span>shear</span><b>${msToMph(sh).toFixed(0)} mph</b> <span class="dim">${compass(windFrom(su, sv))} · Δ(upper−sfc)</span></div>` +
      `<div class="ro-hint">tap a row to highlight that flow on the globe</div>` +
      `<div id="vpSlot"></div>`;
    applyHighlightClasses();
  } else {
    const w = layers[0].field.sample(geo.lon, geo.lat, ft);
    const spd = Math.hypot(w.u, w.v);
    const tend = mslpTendency3h(layers[0].field, geo.lon, geo.lat);
    const tendSpan = (tend !== null && Math.abs(tend) >= 0.3)
      ? ` <span class="dim" style="color:${tend > 0 ? 'rgba(150,200,255,.95)' : 'rgba(255,170,120,.98)'}">${tend > 0 ? '↑' : '↓'}${Math.abs(tend).toFixed(1)} mb/3h</span>` : '';
    panel.innerHTML =
      `<div class="ro-h">${loc} · ${lvlLabel(layers[0].level)}</div>` +
      cityLine(geo.lon, geo.lat) +
      (w.t !== undefined ? `<div class="ro-row"><span>temp</span>${fmtTemp(w.t)}</div>` : '') +
      (w.rh !== undefined ? `<div class="ro-row"><span>humidity</span><b>${Math.round(w.rh)} %</b></div>` : '') +
      (w.mslp !== undefined ? `<div class="ro-row"><span>pressure</span><b>${hpaToInHg(w.mslp).toFixed(2)} inHg</b>${tendSpan}</div>` : '') +
      `<div class="ro-row"><span>wind</span><b>${msToMph(spd).toFixed(0)} mph</b> <span class="dim">from ${compass(windFrom(w.u, w.v))}</span></div>` +
      `<div id="vpSlot"></div>`;
  }
  lastClickLon = geo.lon; lastClickLat = geo.lat;
  ensureProfileFields().then(() => {
    if (lastClickLon !== geo.lon || lastClickLat !== geo.lat) return;
    const slot = document.getElementById('vpSlot');
    if (slot) slot.innerHTML = profilePanel(geo.lon, geo.lat);
  });
}
const profileWhy = {};
async function ensureProfileFields() {
  await Promise.all(ALL_LEVELS.map(async (lv) => {
    const main = primary();
    if (profileFields[lv] && sameRun(profileFields[lv], main)) return;
    delete profileFields[lv]; delete profileWhy[lv];
    const onGlobe = layers.find(L => L.level === lv);
    if (onGlobe) { profileFields[lv] = onGlobe.field; return; }
    try {
      const got = new ParticleField(await fetchField(lv), 1);
      if (sameRun(got, main)) profileFields[lv] = got;
      else profileWhy[lv] = { short: 'different run', long: `${lvlLabel(lv)} is the ${runLabel(got.cycleISO)}, so it isn't lined up.` };
    } catch (e) { profileWhy[lv] = { short: 'not fetching', long: e.message }; }
  }));
}
function windArrowSVG(fromDir, mph, color) {
  const to = (fromDir + 180) % 360, len = Math.max(6, Math.min(22, 4 + mph * 0.5));
  return `<svg class="vp-arrow" width="34" height="18" viewBox="-17 -9 34 18">` +
    `<g transform="rotate(${to.toFixed(0)})" stroke="${color}" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round">` +
    `<line x1="0" y1="${(len / 2).toFixed(1)}" x2="0" y2="${(-len / 2).toFixed(1)}"/>` +
    `<path d="M -3 ${(-len / 2 + 4).toFixed(1)} L 0 ${(-len / 2).toFixed(1)} L 3 ${(-len / 2 + 4).toFixed(1)}"/>` +
    `</g></svg>`;
}
function profilePanel(lon, lat) {
  const order = [['250hPa', '250'], ['500hPa', '500'], ['850hPa', '850'], ['surface', 'sfc']];
  const colors = { '250hPa': 'rgba(255,200,110,.98)', '500hPa': 'rgba(200,230,160,.95)', '850hPa': 'rgba(160,210,255,.95)', surface: 'rgba(120,190,255,.95)' };
  let rows = '', why = '';
  for (const [lv, lab] of order) {
    const pf = profileFields[lv];
    if (!pf) { const w = profileWhy[lv] || {}; rows += `<div class="vp-row miss"><span class="vp-lv">${lab}</span><span>${w.short || 'not fetching'}</span></div>`; why = why || w.long || ''; continue; }
    const w = pf.sample(lon, lat, ft), spd = Math.hypot(w.u, w.v), mph = msToMph(spd), fromDir = windFrom(w.u, w.v);
    const temp = w.t !== undefined ? ` <span class="dim">${cToF(w.t).toFixed(0)}°F</span>` : '';
    rows += `<div class="vp-row"><span class="vp-lv">${lab}</span>${windArrowSVG(fromDir, mph, colors[lv])}` +
            `<b>${mph.toFixed(0)}</b> <span class="dim">mph ${compass(fromDir)}</span>${temp}</div>`;
  }
  return `<div class="vp"><div class="vp-h">vertical profile — wind with height</div>${rows}${why ? `<div class="ro-note">${esc(why)}</div>` : ''}</div>`;
}
function row(label, w, color, mode) {
  const spd = Math.hypot(w.u, w.v);
  const temp = w.t !== undefined ? ` <span class="dim">· ${cToF(w.t).toFixed(0)}°F</span>` : '';
  return `<div class="ro-row cmp" data-mode="${mode}" title="Highlight this flow on the globe">` +
         `<span><i class="swatch" style="background:${color}"></i>${label}</span>` +
         `<b style="color:${color}">${msToMph(spd).toFixed(0)} mph</b> <span class="dim">from ${compass(windFrom(w.u, w.v))}</span>${temp}</div>`;
}
function setHighlight(mode) {
  highlightMode = highlightMode === mode ? null : mode;
  applyHighlightClasses();
  clearFx();
}
function applyHighlightClasses() {
  document.querySelectorAll('#readout .ro-row.cmp').forEach(r =>
    r.classList.toggle('hot', highlightMode !== null && r.dataset.mode === highlightMode));
}
const fmtLat = l => Math.abs(l).toFixed(1) + '°' + (l >= 0 ? 'N' : 'S');
const fmtLon = l => Math.abs(l).toFixed(1) + '°' + (l >= 0 ? 'E' : 'W');
function compass(d) { return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(d / 45) % 8]; }
async function loadStation() {
  if (!RG_API.station) { document.getElementById('station').hidden = true; return; }
  try {
    const s = await RG_API.station();
    const el = document.getElementById('station');
    el.textContent = s.configured ? 'Station: live' : 'Station: not configured yet';
    el.title = s.note || '';
  } catch (e) { document.getElementById('station').textContent = 'Station: not answering'; }
}
window.addEventListener('error', e => { if (e.message) rgNotices.set('page', { text: 'The page hit an error: ' + e.message }); });
boot().catch(e => {
  rgNotices.set('page', { text: 'The page hit an error: ' + (e && e.message || e) });
  console.error(e);
});
