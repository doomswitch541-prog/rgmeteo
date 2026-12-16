// NOTE: R2D (radians→degrees) comes from globe.js — classic scripts share one global
// scope, so re-declaring `const R2D` here is a redeclaration SyntaxError that silently
// kills this whole file in the browser. Reuse the global; don't redeclare it.
let baseCanvas, baseCtx, fxCanvas, fxCtx, W, H, globe;
let ft = 0, playing = false, scrubbing = false;
let followNow = false;                               // the playhead rides the clock (opened on now, or the Now button) until somebody moves it
let overlay = 'none';
let baseDirty = true;
let zoom = 1;                 // globe zoom (scales the orthographic radius)
// Pluggable base renderer. The two pages are ONE app; the ONLY difference is how the
// globe sphere is drawn: canvas graticule sphere (#base) or the raw-WebGL lit sphere
// (#gl). Everything else — particles, timeline, compare, overlay, readout, zoom, speed —
// is shared. `globe` (the orthographic Globe) is the single source of truth for rotation
// + zoom; in GL mode we mirror it onto glGlobe each frame so the two stay locked.
let glMode = false, glGlobe = null, glCanvas = null;
let capeField = null;         // lazily-loaded SURFACE field — CAPE is a surface quantity, so the CAPE overlay pulls it from here when the primary level isn't surface
let canvasOvFrame = -1;       // canvas page: which scalar-overlay frame is currently painted (drives baseDirty so the fill tracks the clock)
let _ovCanvas = null;         // reused 512×256 scratch canvas for baking the scalar-overlay raster (temp/cape/wind share it)
let _ovImg = null;            // the raster's ImageData, kept so the canvas page can bilinear-sample it without a getImageData readback
let _ovRasterFrame = -1, _ovRasterKind = null;   // which (frame,kind) the baked raster currently holds — shared by GL upload + canvas reproject
let _ovProj = null;           // canvas page: offscreen buffer the equirect raster is reprojected onto (then drawn up smoothed)
const pics = {};              // radar / vapor / clouds: PictureLayer, made the first time each is picked
let flowPic = null, flowTag = '';        // Flow: the pictures to draw at the playhead, and which ones are on the canvas now
let moving = false, movedAt = 0;         // Flow: drawn rough while the globe is being moved, sharp once it rests
let isobars = false;          // pressure-isobar line layer (independent of the base overlay)
let isoCanvas, isoCtx, isoDirty = true, isoSegs = null, isoCenters = null;   // isobar overlay canvas + cache (+ H/L centers)
let isoSets = [];             // what's contoured: one model's lines, or GFS's and the euro's in their own colors
let isoSig = null, isoCfg = null;   // cache key (field-kind:step:frame) + the active contour config (kind/step/ref/unit), so contours recompute only when they truly change
// GPU wind advection (the nullschool technique): tens of thousands of particles advected in a
// fragment shader, on their own #gpu canvas. Device-safe (WebGL1, RGBA8) with a hard CPU
// fallback if the box can't do it. Offered only on the GL page, single-layer (compare → CPU).
let gpuCanvas = null, gpuParticles = null, gpuAvail = false, useGPU = false;
let gpuWindFrame = -1, gpuWasActive = false;
let lastClickLon = null, lastClickLat = null;    // last read point, for the vertical profile
const STACK = ['surface', '925hPa', '850hPa', '700hPa', '500hPa', '300hPa', '250hPa'];   // every level there's a map of, bottom to top
// Render model: `layers` = one field normally, two in compare (lower + upper), all read
// at the SAME instant `ft` (SPEC §3: one evolving state, every view agrees).
let layers = [];              // [{ field, mode:'speed'|'lower'|'upper', level, model:'gfs'|'euro' }]
let compare = false, cmpKind = 'levels';   // what Compare compares: 'levels' (two levels of GFS) or 'models' (GFS and the euro at one level)
let highlightMode = null;     // in compare: 'lower'|'upper' to isolate that flow on the globe, or null
let level = 'surface';        // single-mode level
let lowerLevel = 'surface', upperLevel = '250hPa';   // compare: the two levels, the lower one drawn cool and the upper one warm
let cities = [];              // [{n,c,lat,lon}] for nearest-city read-out
let borders = [];             // [[ [lon,lat], ... ]] country boundary lines (canvas globe)
let stateBorders = [];        // state/province boundary lines (canvas globe; GL bakes them in the shader)
let rivers = [];              // [{ name, curated, pts:[[lon,lat],...] }] river landmarks (canvas globe)
let showStates = true, showRivers = true;   // line-layer toggles (both pages)
let places = [];              // ranked city markers (Natural Earth populated places, pop desc)
let showCities = true, showLandmarks = true;
let overlaysDrawn = false;    // whether the #iso overlay canvas currently holds anything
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
let rangeHours = 24;          // forecast window; the Expand button cycles EXPAND
const EXPAND = [12, 24, 48, 120];
const rangeName = () => (rangeHours > 48 ? rangeHours / 24 + ' days' : rangeHours + 'h');
const LOOP_MUL = [0.25, 0.5, 1, 2], LOOP_LABELS = ['0.25×', '0.5×', '1×', '2×'];
const WIND_MUL = [0.25, 0.5, 1, 2], WIND_LABELS = ['0.25×', '0.5×', '1×', '2×'];
const BASE_FT = 0.003;
let loopIdx = 2;   // forecast-clock speed (the timeline/radar loop), default 1×
let windIdx = 2;   // wind-animation speed (particle streaming), default 1×
const CORES = navigator.hardwareConcurrency || 4;
const MEM = navigator.deviceMemory || 8;                 // Chromium-only; undefined→8 on Firefox
const lowPower = CORES <= 2 || MEM <= 4;
let qScale = lowPower ? 0.5 : 1;
let MAXDPR = lowPower ? 1 : 2;                           // drops to 1 by itself on a machine that's really struggling
window.rgGlDpr = window.rgMaxDpr = Math.min(1.5, MAXDPR); // the WebGL canvases never go past 1.5, so phones stay cool
let frameAvg = 16, lastTs = 0, qTick = 0;                // rolling frame time (ms) for the governor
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
      loadGLMap();                        // fire, don't block the chrome
    } catch (e) {                       // no WebGL on this box: note it, still run particles over black
      glGlobe = null;
      const n = document.getElementById('glnote');
      if (n) { n.hidden = false; n.innerHTML =
        `<div class="ro-h">WebGL unavailable</div><div style="font-size:13px">${esc((e && e.message) || e)}</div>` +
        `<div class="ro-note">Wind still runs; the <a href="/rgmeteo/" style="color:var(--accent)">Flow</a> view is the full canvas globe.</div>`; }
      console.error('glglobe', e);
    }
    // GPU particle engine — try it, fall back to the CPU ParticleField if anything's missing.
    gpuCanvas = document.getElementById('gpu');
    if (gpuCanvas) {
      try { gpuParticles = new GPUParticles(gpuCanvas); gpuAvail = true; }
      catch (e) { gpuParticles = null; gpuAvail = false; console.warn('GPU particles unavailable → CPU fallback:', e && e.message || e); }
    }
  }
  sizeCanvases();
  // The globe re-fits whenever its room changes: the window, the notice strip, or a button row wrapping.
  const refit = () => { const st = document.getElementById('stage'); if (st.clientWidth === W && st.clientHeight === H) return; sizeCanvases(); clearFx(); baseDirty = true; isoDirty = true; };
  window.addEventListener('resize', refit);
  if (window.ResizeObserver) new ResizeObserver(refit).observe(document.getElementById('stage'));
  const badge = document.getElementById('copyBadge');
  if (badge) badge.hidden = RG_API.door !== 'local';        // the main copy wears no badge
  buildLevelButtons();
  buildLayersMenu();
  buildCompareMenu(); syncCompareBtn();
  bind('playBtn', 'onclick', togglePlay);
  bind('nowBtn', 'onclick', jumpNow);
  document.addEventListener('touchstart', () => {}, { passive: true });   // an iPhone only shows a button's pressed look when the page listens for touches
  const pb = document.getElementById('playBtn'); if (pb) pb.textContent = playing ? '❚❚' : '▶';
  bind('speedBtn', 'onclick', cycleLoop);
  const sb = document.getElementById('speedBtn'); if (sb) sb.textContent = '⏱ ' + LOOP_LABELS[loopIdx];
  bind('windBtn', 'onclick', cycleWind);
  const wb = document.getElementById('windBtn'); if (wb) wb.textContent = '💨 ' + WIND_LABELS[windIdx];
  bind('expandBtn', 'onclick', cycleExpand);
  const eb = document.getElementById('expandBtn'); if (eb) eb.textContent = rangeName();
  const ro = document.getElementById('readout');           // a finger on the Skew-T reads that height
  let reading = false;
  const skewRead = (e) => {
    const svg = ro.querySelector('.skew'); if (!svg) return;
    const b = svg.getBoundingClientRect();
    skewTouch = rgSkew.pressureAt(clamp((e.clientY - b.top) / b.height, 0, 1));
    if (performance.now() - roAt > 30) readGeo({ lon: lastClickLon, lat: lastClickLat });
  };
  ro.addEventListener('pointerdown', (e) => { if (e.target.closest('.skew')) { reading = true; try { ro.setPointerCapture(e.pointerId); } catch (_) { /* a made-up pointer, in tests */ } skewRead(e); } });
  ro.addEventListener('pointermove', (e) => { if (reading) skewRead(e); });
  for (const t of ['pointerup', 'pointercancel']) ro.addEventListener(t, () => { reading = false; });
  ro.addEventListener('click', (e) => {
    if (e.target.closest('.ro-x')) return closeRead();
    const tab = e.target.closest('[data-col]'), dot = e.target.closest('.hodo-dot');
    const again = () => { if (lastClickLon !== null) readGeo({ lon: lastClickLon, lat: lastClickLat }); };
    if (tab) {
      if (tab.dataset.col === 'again') for (const [k, c] of columns) if (c.why) columns.delete(k);
      skewTouch = null;
      if (tab.dataset.col !== 'again') { colView = tab.dataset.col; try { localStorage.setItem('rgmeteo-column', colView); } catch (_) { /* private window */ } }
      return again();
    }
    if (dot) { const key = dot.dataset.key; if (!pair.includes(key)) pair = [pair[1], key]; return again(); }
    if (e.target.closest('.ro-sum')) return shrinkRead(!roSmall);
    const r = e.target.closest('.ro-row.cmp'); if (r) setHighlight(r.dataset.mode);   // tap a Compare row to light up that flow
  });
  bind('zoomIn', 'onclick', () => setZoom(zoom * 1.25));
  bind('zoomOut', 'onclick', () => setZoom(zoom / 1.25));
  wireTimeline();
  wireTouches();
  wirePointer();
  loadStation();
  RG_API.geo('cities.json', 'city names').then(c => { cities = c; }).catch(() => mapMissing('city names'));
  RG_API.geo('places.json', 'city markers').then(p => { places = p; isoDirty = true; }).catch(() => mapMissing('city markers'));   // both pages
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
  // Paint the globe IMMEDIATELY — don't wait on the network. In canvas mode the loop
  // renders the sphere + graticule at once (land pops in when Earth.load resolves); in GL
  // mode the shader sphere is already up. Particles arrive when the field loads.
  // (Regression fix: we used to await the ~5s GFS fetch before first paint → blank screen.)
  if (glMode) { syncGL(); if (glGlobe) glGlobe.render(); }
  else { drawBase(); baseDirty = false; setInterval(() => { baseDirty = true; }, 60000); }  // advance the canvas terminator each minute
  requestAnimationFrame(loop);
  wantGround();
  if (!glMode) rgFine.loadLakes().then(() => { baseDirty = true; }).catch(e => { mapMissing('lakes'); console.error('lakes load', e); });
  if (!glMode) Earth.load().then(() => { baseDirty = true; }).catch(e => { mapMissing('land'); console.error('earth load', e); });
  rebuildLayers().then(warmup).catch(e => {
    rgNotices.set('gfs', { text: 'The wind page hit an error: ' + (e && e.message || e), retry: rebuildLayers });
    console.error('field load', e);
  });
}
// Map files live on this server. Any that don't load get named in one notice.
const mapLost = new Set();
function mapMissing(name) {
  mapLost.add(name);
  rgNotices.set('map', { text: `Part of the map isn't loading: ${[...mapLost].join(', ')}.`, retry: () => location.reload() });
}
// The finer map: asked for when the view starts coming in, used from 2.2× on.
const fineOn = () => rgFine.ready && zoom >= 2.2;
let fineAsked = false;
function wantFine() {
  if (fineAsked) return;
  fineAsked = true;
  rgFine.load().then(() => { if (glGlobe) glGlobe.fineLand(rgFine.rings, rgFine.lakeRings); baseDirty = true; isoDirty = true; })
    .catch((e) => { mapMissing('close-up coasts'); console.error('fine map', e); });
}
// Land color and city lights, once the weather is up.
let showLand = true, showLights = true;
function wantGround() {
  rgGround.load(picSize()).then(() => { if (glGlobe) { glGlobe.setGround(rgGround.data, rgGround.w, rgGround.h); rgGround.data = null; } baseDirty = true; })
    .catch((e) => { mapMissing('land color'); console.error('ground', e); });
}
const landOn = () => showLand && rgGround.ready && overlay !== 'temp' && overlay !== 'vapor';      // those cover everything
const lightsOn = () => showLights && rgGround.ready && !SCALAR[overlay] && overlay !== 'vapor';
async function loadGLMap() {
  try { for (const name of await glGlobe.loadLand()) mapMissing(name); isoDirty = true; }
  catch (e) { mapMissing('land'); console.warn('land/borders load', e); }
}
// Anything that came from outside gets escaped before it goes into markup.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Optional-element bind: the two pages share this app but may differ slightly in chrome.
function bind(id, ev, fn) { const el = document.getElementById(id); if (el) el[ev] = fn; }
// Mirror the source-of-truth Globe orientation + zoom onto the WebGL sphere.
function syncGL() {
  if (!glGlobe) return;
  glGlobe.lon0 = globe.lon0 * D2R;
  glGlobe.lat0 = globe.lat0 * D2R;
  glGlobe.setZoom(zoom);
}
// Drive the GL data overlays (temperature / CAPE / wind color) from the SAME playhead the wind uses,
// so every layer agrees on one instant (MeteoEarth-style). Textures rebuild only when the
// relevant frame changes, not every animation frame — cheap on the iGPU.
// The scalar base maps — temperature, CAPE (instability), wind speed — all flow through ONE
// path: bake an equirect RGBA raster from the shared ramp (rgRamps) and upload it to the
// overlay texture slot. The shader honors the raster's alpha (0.62 × a), so temp reads as a
// solid map while CAPE/wind fade in only where the air is unstable / the jet is fast.
const SCALAR = { temp: 1, cape: 1, wind: 1 };
function updateGLOverlay() {
  glGlobe.overlayOn = false;
  const pf = primary();
  if (!SCALAR[overlay] || !pf || !pf.nFrames) return;
  const { f0, f1, t } = hoursAround(pf), tag = (k) => `${overlay}:${fieldNo}:${k}`;
  glGlobe.overlayOn = glGlobe.scalar({ tag: tag(f0), f: f0 }, { tag: tag(f1), f: f1 }, t, (k) => { const src = scalarSource(k); return src ? buildOverlayRaster(src) : null; });
}
// The two real hours around the playhead, and how far it is between them.
let fieldNo = 0;                                       // goes up with every new field, so nothing old is reused
function hoursAround(pf, at = ft) {
  const f0 = Math.min(Math.floor(at), pf.nFrames - 1), f1 = Math.min(f0 + 1, pf.nFrames - 1);
  return { f0, f1, t: f1 === f0 ? 0 : at - Math.floor(at) };
}
// Where the playhead is inside one layer's own hours. The euro starts at its own hour and comes every
// 3, so it goes by the real time on the clock. null = its hours don't reach this time, so it isn't drawn.
function ftOf(L) {
  if (L === layers[0]) return ft;
  const fh = L.field.fhours, h = (playheadMs() - Date.parse(L.field.cycleISO)) / 3600e3;
  return h < fh[0] - 1e-4 || h > fh[fh.length - 1] + 1e-4 ? null : fhourToFt(L.field, h);
}
const models = () => compare && cmpKind === 'models';
const QUARTERS = 4;                                    // canvas color maps and contours move in quarters of the way between hours
const quarter = (t) => Math.min(QUARTERS - 1, Math.floor(t * QUARTERS + 1e-6)) / QUARTERS;
function between(a, b, q) {
  if (!q || a === b) return a;
  const o = new Float32Array(a.length);
  for (let i = 0; i < o.length; i++) o[i] = a[i] + (b[i] - a[i]) * q;
  return o;
}
// Resolve the current overlay kind to a scalar grid for frame `f0`: the raw array + its ramp +
// the field header that indexes it. temp/cape come straight off the decoded frame; wind speed
// is derived (|u,v|). CAPE lives on the SURFACE frame — if the primary level isn't surface we
// pull it from a lazily-loaded surface field (kicked off here, painted once it arrives).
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
    loadCapeField();                                   // not surface + not loaded yet (or from another run) → fetch it once
    return null;
  }
  return null;
}
function noteOverlay(text, retry = null) {
  if (text) rgNotices.set('overlay', { text, retry }); else rgNotices.clear('overlay');
}
// Two fields can share the playhead only when they're the same run and the same hours.
function sameRun(a, b) {
  return !!(a && b && a.cycleISO === b.cycleISO && a.fhours && b.fhours &&
    a.fhours.length === b.fhours.length && a.fhours.every((h, i) => h === b.fhours[i]));
}
// Fetch the surface field once for the CAPE overlay (when the primary level isn't surface).
// Cached; cleared on Expand (fhours change) alongside the profile fields. Repaints when ready.
// A fetch that didn't work stays that way until Try again or a new level, because this gets
// asked for on every drawn frame and NOAA shouldn't hear from us sixty times a second.
let capeTried = null;                                  // the run (cycle + range) CAPE was last asked for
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
    capeField = got; fieldNo++; canvasOvFrame = -1; baseDirty = true;
  }).catch(e => noteOverlay(`CAPE isn't fetching. ${e.message}`, retryCape))
    .finally(() => { loadCapeField._busy = false; });
}
function retryCape() { capeTried = null; capeField = null; fieldNo++; canvasOvFrame = -1; baseDirty = true; loadCapeField(); }
// Bake an equirect (512×256) RGBA raster from a scalar grid + ramp. Bilinear in the grid,
// ramp maps value→[r,g,b,a] with alpha carrying the fade. Same math as GLGlobe.setTempField,
// but ramp-driven and reused on BOTH pages (GL uploads it; the canvas fill uses sampleGrid).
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
  _ovImg = img;                 // keep for the canvas reproject (bilinear-sampled directly)
  return _ovCanvas;
}
// Bake the scalar raster for frame `f0` only when the (frame,kind) actually changes — the bake
// is shared by the GL upload and the canvas reproject, so the day's field is rasterized once no
// matter which page is up. Returns the ImageData (or null if the source isn't loaded yet).
function ensureRaster(pf) {
  const { f0, f1, t } = hoursAround(pf), q = quarter(t), key = `${fieldNo}:${f0}:${q}`;
  if (key === _ovRasterFrame && overlay === _ovRasterKind && _ovImg) return _ovImg;
  const a = scalarSource(f0), b = q ? scalarSource(f1) : a;
  if (!a || !b) return null;
  buildOverlayRaster({ arr: between(a.arr, b.arr, q), ramp: a.ramp, header: a.header });
  _ovRasterFrame = key; _ovRasterKind = overlay;
  return _ovImg;
}
// The 2D overlay canvas (#iso, both pages) hosts the vector overlays that need reprojecting on
// view/frame change: pressure isobars + H/L, city markers, and landmark markers. All redraw
// together, gated by isoDirty, so they stay cheap (no per-animation-frame reprojection).
function drawOverlays() {
  if (!isoCtx) return;
  const close = sharpness(), anyOn = isobars || showCities || showLandmarks || lastClickLon !== null || close > 0;
  if (glGlobe) glGlobe.soft = 1 - close;
  if (!anyOn) { if (overlaysDrawn) { isoCtx.clearRect(0, 0, W, H); overlaysDrawn = false; isoSegs = null; } return; }
  const pf = primary();
  if (isobars && pf && pf.frames && pf.nFrames) {
    // Each model's own lines from its own hours, never an average of the two.
    const two = models() && layers.length === 2, sets = [];
    for (const L of two ? layers : [layers[0]]) {
      const at = ftOf(L); if (at === null) continue;
      const { f0, f1, t } = hoursAround(L.field, at), q = quarter(t), cfg = isobarConfig(L.field, f0, two);
      sets.push({ L, f0, f1, q, cfg, sig: cfg ? `${cfg.kind}:${cfg.step}:${fieldNo}:${f0}:${q}` : 'none' });
    }
    const sig = sets.map((s) => s.sig).join('|') + (two ? ':two' : '');
    if (sig !== isoSig) {                                   // recompute contours + centers only when field/step/frame changes
      isoSets = [];
      for (const { L, f1, q, cfg } of sets) {
        if (!cfg) continue;
        if (q) { const n = isobarConfig(L.field, f1, two); if (n && n.kind === cfg.kind) cfg.field = between(cfg.field, n.field, q); }
        isoSets.push({
          cfg, field: L.field, color: two ? MODEL_RGB[L.mode] : null, under: two && L.mode === 'lower',
          segs: rgIsobarSegments(cfg.field, L.field.header, { step: cfg.step }),
          centers: rgPressureCenters(cfg.field, L.field.header, cfg.kind === 'hgt' ? { prom: 18, cap: 40 } : { prom: 4, cap: 40 }),
        });
      }
      const s = isoSets[0]; isoCfg = s ? s.cfg : null; isoSegs = s ? s.segs : null; isoCenters = s ? s.centers : [];
      isoSig = sig; isoDirty = true;
    }
  }
  if (!isoDirty) return;                                    // otherwise reuse what's on the canvas
  isoDirty = false; overlaysDrawn = true;
  isoCtx.clearRect(0, 0, W, H);
  if (close > 0) drawSharpLines(close);
  if (isobars && isoSegs) { const taken = []; for (const s of isoSets) drawIsobarLines(s); if (!moving) for (const s of isoSets) drawIsobarLabels(s.best, s.cfg, s.color, taken); for (const s of isoSets) drawPressureCenters(s); }
  // Cities + landmarks share ONE declutter set so their labels never pile up. Landmarks are
  // placed first (curated → priority), then cities fill the gaps around them.
  const placed = [];
  if (showLandmarks) drawLandmarks(placed);
  if (showCities) drawCities(placed);
  if (lastClickLon !== null) drawPin();
}
// Globe GL close up: coasts, borders and rivers get drawn as real lines. The globe's own copy of them is
// a picture, which goes soft past 3× or so, and this one fades in as that one fades out.
const sharpness = () => (glMode && glGlobe && glGlobe.map ? clamp((zoom - 2.4) / 1.2, 0, 1) : 0);
let sharpMap = null;
function drawSharpLines(k) {
  const vec = (lon, lat) => { const a = lon * D2R, b = lat * D2R, c = Math.cos(b); return [c * Math.sin(a), Math.sin(b), c * Math.cos(a)]; };
  if (!sharpMap) {                                          // each line with the middle of it and how far it reaches, so the ones nowhere near the screen are skipped
    const sized = (pts, extra) => {
      const v = pts.map((q) => vec(q[0], q[1])), m = [0, 1, 2].map((i) => v.reduce((s, q) => s + q[i], 0)), n = Math.hypot(...m) || 1, c = m.map((x) => x / n);
      return { pts, c, far: Math.acos(clamp(Math.min(...v.map((q) => q[0] * c[0] + q[1] * c[1] + q[2] * c[2])), -1, 1)), ...extra };
    };
    const cut = (pts) => { const out = []; for (let i = 0; i < pts.length - 1; i += 60) out.push(sized(pts.slice(i, i + 61))); return out; };
    const g = glGlobe.map;
    sharpMap = { coast: g.coast.flatMap(cut), borders: g.borders.flatMap(cut), states: g.states.flatMap(cut), rivers: g.rivers.map((r) => sized(r.pts, { lake: r.kind === 'lake' })) };
  }
  const eye = vec(globe.lon0, globe.lat0), reachOut = Math.asin(Math.min(1, Math.hypot(W, H) / 2 / globe.R));
  const near = (l) => Math.acos(clamp(l.c[0] * eye[0] + l.c[1] * eye[1] + l.c[2] * eye[2], -1, 1)) < reachOut + l.far + 0.01;
  const trace = (p, l) => {
    let pen = false, was = null;
    for (const [lon, lat] of l.pts) {
      const q = globe.project(lon, lat);
      if (!q.visible || (was !== null && Math.abs(lon - was) > 180)) { pen = false; was = lon; continue; }
      if (pen) p.lineTo(q.x, q.y); else p.moveTo(q.x, q.y);
      pen = true; was = lon;
    }
  };
  const path = (list) => { const p = new Path2D(); for (const l of list) if (near(l)) trace(p, l); return p; };
  const f = rgFine.ready ? rgFine.paths(globe, W, H) : null;   // the fine shapes, once they're here
  const line = (p, w, color) => { isoCtx.lineWidth = w; isoCtx.strokeStyle = color; isoCtx.stroke(p); };
  const light = overlay === 'vapor';                        // dark lines vanish in its dry air
  isoCtx.save();
  isoCtx.globalAlpha = k; isoCtx.lineJoin = isoCtx.lineCap = 'round';
  if (showRivers) {
    const p = path(sharpMap.rivers.filter((r) => !r.lake));
    line(p, 1.3, 'rgba(95,165,228,.85)');
    for (const r of sharpMap.rivers) if (r.lake && near(r)) { const b = new Path2D(); trace(b, r); b.closePath(); isoCtx.fillStyle = 'rgba(95,165,228,.85)'; isoCtx.fill(b); }
  }
  if (showStates) { const p = f ? f.states : path(sharpMap.states); line(p, 2, light ? 'rgba(6,14,20,.3)' : 'rgba(6,14,20,.55)'); line(p, 0.8, 'rgba(140,165,182,.6)'); }
  const b = f ? f.borders : path(sharpMap.borders), c = f ? f.coast : path(sharpMap.coast);
  if (f) { line(f.lakes, 2, 'rgba(4,10,15,.55)'); line(f.lakes, 0.8, light ? 'rgba(125,205,228,.7)' : 'rgba(150,190,210,.6)'); }
  line(b, 2.6, 'rgba(4,10,15,.7)'); line(c, 2.4, 'rgba(4,10,15,.7)');
  line(b, 1.1, light ? 'rgba(125,205,228,.85)' : 'rgba(165,195,212,.75)'); line(c, 1, light ? 'rgba(125,205,228,.85)' : 'rgba(150,190,210,.7)');
  isoCtx.restore();
}
// Pick what to contour and how, from the current level + frame. SURFACE → MSLP isobars (2 hPa,
// bold every 20, ref 1013 for the tint). An UPPER level with a height field → geopotential-height
// contours (30 m, or 20 m zoomed; bold every 120; ref = field mean). Returns null if no field.
const MODEL_RGB = { lower: '120,190,255', upper: '255,200,110' };   // GFS cool, the euro warm
function isobarConfig(pf, f0, two = false) {
  const fr = pf.frames[f0]; if (!fr) return null;
  const lvl = layers[0] ? layers[0].level : level;          // the level that's really drawn, not the button last pressed
  if (lvl !== 'surface' && fr.hgt) {
    const step = two ? 60 : zoom >= 2.4 ? 20 : 30;           // two models: half as many lines each, so both can be read
    let s = 0, n = 0; for (const v of fr.hgt) if (isFinite(v)) { s += v; n++; }
    return { kind: 'hgt', field: fr.hgt, step, majorEvery: 120, labeledEvery: 60, unit: 'm', ref: n ? s / n : null, tintScale: 130 };
  }
  if (fr.mslp) return { kind: 'mslp', field: fr.mslp, step: two ? 4 : 2, majorEvery: 20, labeledEvery: 4, unit: 'mb', ref: 1013, tintScale: 13 };
  return null;
}
function drawIsobarLines(set) {
  const { cfg, segs, color, under } = set;
  isoCtx.lineCap = 'round'; isoCtx.lineJoin = 'round';
  const NB = 7, ref = cfg.ref, scale = cfg.tintScale;       // tint bins low→high
  const binOf = (lv) => ref == null ? (NB - 1) >> 1 : Math.max(0, Math.min(NB - 1, Math.round(((Math.max(-1, Math.min(1, (lv - ref) / scale))) + 1) / 2 * (NB - 1))));
  const thin = [], bold = [], halo = new Path2D();
  for (let k = 0; k < NB; k++) { thin.push(new Path2D()); bold.push(new Path2D()); }
  // Every line can carry a label (ranked bold=2 > labeled step=1 > fine=0); the screen is divided into
  // cells and each cell keeps its best one, so long sweeping lines get numbers too.
  const CELL = Math.max(58, 96 - zoom * 10), best = new Map();
  const { cx, cy, R } = globe, sl = Math.sin(globe.lon0 * D2R), cl = Math.cos(globe.lon0 * D2R), sp = Math.sin(globe.lat0 * D2R), cp = Math.cos(globe.lat0 * D2R);
  const { n, v, lv } = segs;
  for (let k = 0, o = 0; k < n; k++, o += 6) {
    const z1 = cp * (v[o] * sl + v[o + 2] * cl) + sp * v[o + 1], z2 = cp * (v[o + 3] * sl + v[o + 5] * cl) + sp * v[o + 4];
    if (z1 < 0 || z2 < 0) continue;                         // around the back
    const ax = cx + R * (v[o] * cl - v[o + 2] * sl), bx = cx + R * (v[o + 3] * cl - v[o + 5] * sl);
    if ((ax < -30 && bx < -30) || (ax > W + 30 && bx > W + 30)) continue;
    const ay = cy - R * (cp * v[o + 1] - sp * (v[o] * sl + v[o + 2] * cl)), by = cy - R * (cp * v[o + 4] - sp * (v[o + 3] * sl + v[o + 5] * cl));
    if ((ay < -30 && by < -30) || (ay > H + 30 && by > H + 30)) continue;
    const level = lv[k], isBold = Math.round(level) % cfg.majorEvery === 0;
    if (moving && !isBold && Math.round(level) % cfg.labeledEvery) continue;   // while it's being dragged: the main lines only
    const path = (isBold ? bold : thin)[binOf(level)];
    path.moveTo(ax, ay); path.lineTo(bx, by);
    if (moving) continue;
    halo.moveTo(ax, ay); halo.lineTo(bx, by);
    const mx = (ax + bx) / 2, my = (ay + by) / 2, gx = Math.floor(mx / CELL), gy = Math.floor(my / CELL), key = gx * 4096 + gy;
    const rank = isBold ? 2 : Math.round(level) % cfg.labeledEvery === 0 ? 1 : 0;
    const dist = (mx - (gx + 0.5) * CELL) ** 2 + (my - (gy + 0.5) * CELL) ** 2, was = best.get(key);
    if (!was || rank > was.rank || (rank === was.rank && dist < was.dist)) best.set(key, { mx, my, lv: level, rank, dist, dx: bx - ax, dy: by - ay });
  }
  const tintCss = (bin, alpha) => {
    if (color) return `rgba(${color},${alpha})`;
    const t = (bin / (NB - 1)) * 2 - 1;                     // -1 low .. +1 high
    const r = 210 + t * 44, g = 224 - Math.abs(t) * 52, bl = 240 - t * 78;
    return `rgba(${r | 0},${Math.max(120, g) | 0},${Math.max(150, bl) | 0},${alpha})`;
  };
  // Two models: GFS is the wider line underneath, so where they agree the euro runs down the middle of it.
  const wide = under ? 1.1 : 0;
  isoCtx.strokeStyle = 'rgba(6,12,20,0.55)'; isoCtx.lineWidth = 2.3 + wide; if (!moving && (!color || under)) isoCtx.stroke(halo);      // contrast under-layer
  for (let k = 0; k < NB; k++) { isoCtx.strokeStyle = tintCss(k, color ? 0.85 : 0.62); isoCtx.lineWidth = 0.9 + wide; isoCtx.stroke(thin[k]); }
  for (let k = 0; k < NB; k++) { isoCtx.strokeStyle = tintCss(k, 0.95); isoCtx.lineWidth = (color ? 1.5 : 1.8) + wide * 1.3; isoCtx.stroke(bold[k]); }
  set.best = best;
}
// hPa labels on the 4-hPa isobars (major ones bolder) — placed with a minimum screen spacing
// so contours stay readable, oriented along the line, dark halo for legibility over any base.
// Spacing tightens and the cap rises as you zoom in, so a busy low shows plenty of readings
// up close but doesn't clutter the whole-globe view.
// Even label coverage: divide the screen into cells and place at most ONE label per cell, so
// every region that has a contour gets a number instead of the labels clustering near the H/L.
// Within a cell prefer the higher-rank line (major > 4-mb > fine) nearest the cell centre. Heights
// labeled in decameters (chart convention). Cell size shrinks with zoom → denser labels up close.
function drawIsobarLabels(best, cfg, color, taken) {
  const isHgt = cfg.kind === 'hgt';
  isoCtx.textAlign = 'center'; isoCtx.textBaseline = 'middle';
  for (const c of best.values()) {
    if (color) {                                            // two models: their numbers don't land on each other
      if (taken.some((q) => Math.abs(q.x - c.mx) < 34 && Math.abs(q.y - c.my) < 20)) continue;
      taken.push({ x: c.mx, y: c.my });
    }
    const lab = isHgt ? String(Math.round(c.lv / 10)) : String(Math.round(c.lv)), isMaj = c.rank === 2;
    isoCtx.font = (isMaj ? '700 11px' : '600 10px') + ' ui-monospace, Menlo, monospace';
    let ang = Math.atan2(c.dy, c.dx); if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
    isoCtx.save(); isoCtx.translate(c.mx, c.my); isoCtx.rotate(ang);
    isoCtx.lineWidth = 3; isoCtx.strokeStyle = 'rgba(6,12,18,0.85)'; isoCtx.strokeText(lab, 0, 0);
    isoCtx.fillStyle = color ? `rgba(${color},.98)` : isMaj ? 'rgba(240,247,255,0.96)' : 'rgba(224,234,244,0.86)'; isoCtx.fillText(lab, 0, 0);
    isoCtx.restore();
  }
}
// 3-hour mean-sea-level pressure change (mb) at a point: now − 3 h ago, read off the same field.
// Null if the loaded window can't look back 3 h. Negative = FALLING (deepening / stormy), positive
// = RISING (building / clearing) — the classic barometric-tendency read a forecaster watches.
function mslpTendency3h(field, lon, lat) {
  if (!field || !field.fhours) return null;
  const pastH = ftToFhour(field, ft) - 3;
  if (pastH < field.fhours[0]) return null;                 // no 3-h-ago frame in the window yet
  const a = field.sample(lon, lat, fhourToFt(field, pastH)), b = field.sample(lon, lat, ft);
  if (a.mslp === undefined || b.mslp === undefined) return null;
  return b.mslp - a.mslp;
}
function drawPressureCenters({ cfg, field, centers, color, under }) {
  isoCtx.textAlign = 'center'; isoCtx.textBaseline = 'middle';
  const showTend = !color && cfg.kind === 'mslp';           // two models: just the letter and the number, each in its own color
  const stamp = (text, x, y, fill, font, hw) => {
    isoCtx.font = font;
    isoCtx.lineWidth = hw; isoCtx.strokeStyle = 'rgba(4,10,16,0.9)'; isoCtx.strokeText(text, x, y);
    isoCtx.fillStyle = fill; isoCtx.fillText(text, x, y);
  };
  const room = [];                                          // strongest first; one that would land on another sits out until there's room
  for (const c of centers) {
    const q = globe.project(c.lon, c.lat); if (!q.visible) continue;
    if (q.x < -40 || q.x > W + 40 || q.y < -40 || q.y > H + 40 || room.some((p) => Math.abs(p[0] - q.x) < 34 && Math.abs(p[1] - q.y) < 46)) continue;
    room.push([q.x, q.y]);
    const isH = c.type === 'H';
    if (color) {
      const sx = q.x + (under ? -17 : 17);                  // GFS on the left of its dot, the euro on the right
      isoCtx.beginPath(); isoCtx.arc(q.x, q.y, 3.2, 0, 2 * Math.PI);
      isoCtx.fillStyle = `rgba(${color},1)`; isoCtx.fill(); isoCtx.lineWidth = 1.4; isoCtx.strokeStyle = 'rgba(4,10,16,.9)'; isoCtx.stroke();
      stamp(c.type, sx, q.y - 5, `rgba(${color},.98)`, '700 16px Inter, system-ui, sans-serif', 3.5);
      stamp(String(Math.round(c.val)), sx, q.y + 8, `rgba(${color},.95)`, '600 10px ui-monospace, Menlo, monospace', 3);
      continue;
    }
    stamp(c.type, q.x, q.y - 1, isH ? 'rgba(120,180,255,0.98)' : 'rgba(255,120,120,0.98)', '700 20px Inter, system-ui, sans-serif', 3.5);
    let yy = q.y + 13;
    stamp(String(Math.round(c.val)), q.x, yy, 'rgba(226,236,246,0.9)', '600 10px ui-monospace, Menlo, monospace', 3);
    if (showTend) {
      const tend = mslpTendency3h(field, c.lon, c.lat);
      if (tend !== null && Math.abs(tend) >= 0.3) {          // falling = warm (stormy), rising = cool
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
// City markers — dot + label. Population-tiered: only the biggest show when zoomed out, more
// appear as you zoom in (MeteoEarth-style), plus a screen-spacing declutter so labels never
// pile up. `places` is pop-descending, so we can stop as soon as we drop below the tier.
function drawCities(placed) {
  if (!places.length) return;
  const minPop = zoom >= 3.2 ? 120 : zoom >= 2.2 ? 350 : zoom >= 1.35 ? 900 : 2600;   // thousands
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
// Landmark markers — a small green triangle + label for each curated landmark in view.
// Shares the declutter set with cities (passed in) so labels don't overlap; when two
// landmarks crowd at low zoom one waits until you zoom in.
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
// Radar, water vapor and clouds ride the master clock on both pages. They're real scans, so
// outside their window nothing is drawn and the strip says which hours there are.
const PIC_SAY = {
  radar: { name: 'Radar', is: 'is', isnt: "isn't", what: 'scans', mode: 1 },
  vapor: { name: 'Water vapor', is: 'is', isnt: "isn't", what: 'pictures', mode: 2 },
  clouds: { name: 'Clouds', is: 'are', isnt: "aren't", what: 'pictures', mode: 3 },
};
const clock = (ms) => inCT(new Date(ms), { hour: 'numeric', minute: '2-digit' });
const playheadMs = () => { const pf = primary(); return pf && pf.cycleISO ? validDate(pf, ft).getTime() : Date.now(); };
// Phones get the half-size pictures; so does anything that can't hold the big texture.
function picSize() {
  const touch = window.matchMedia && matchMedia('(pointer: coarse)').matches;
  if ((touch && Math.min(screen.width, screen.height) < 700) || lowPower) return 'phone';
  return glGlobe && glGlobe.gl.getParameter(glGlobe.gl.MAX_TEXTURE_SIZE) < 4096 ? 'phone' : 'full';
}
function openPictures(v) {
  if (!pics[v]) pics[v] = new PictureLayer(v, picSize(), glMode ? 5 : 3);
  pics[v].refresh().then(updateLegend);
}
let picEmptyAt = 0, picAhead = false;                  // picAhead = the radar on screen is the forecast
function syncPictures() {
  const say = PIC_SAY[overlay];
  if (!say) {
    if (glGlobe) glGlobe.picMode = 0;
    if (flowPic) { flowPic = null; flowTag = ''; baseDirty = true; }
    return;
  }
  const p = pics[overlay], tMs = playheadMs();
  const win = p.window(), inside = win && tMs >= win.t0 - 10 * 60e3 && tMs <= win.t1 + 25 * 60e3, ahead = !!inside && p.isAhead(tMs);
  if (ahead !== picAhead) { picAhead = ahead; updateLegend(); }
  if (!document.hidden) p.tick(inside ? tMs : null);
  const at = inside ? p.at(tMs) : {};
  if (glGlobe) {
    for (const name of ['world', 'region']) {
      const f = at[name];
      if (f) glGlobe.picFrame(name, f.a, f.b, f.mix, f.box, f.marks); else glGlobe.picOff(name);
    }
    if (say.mode === 2 && at.world) glGlobe.picMatch = [p.match(at.world.a, at.region && at.region.a), p.match(at.world.b, at.region && at.region.b)];
    glGlobe.picMode = at.world || at.region ? say.mode : 0;
  } else if (!glMode) {
    const near = (f) => (f ? (f.mix < 0.5 ? f.a : f.b) : null);        // Flow draws the nearer one; it doesn't crossfade
    const w = near(at.world), r = near(at.region), tag = (w ? w.tag : '') + '|' + (r ? r.tag : '');
    if (tag !== flowTag) {
      flowTag = tag; baseDirty = true;
      flowPic = w || r ? { mode: say.mode, world: w, region: r, box: r ? at.region.box : null, marks: r ? at.region.marks : true, match: p.match(w, r) } : null;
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
    if (m.slot === 'ahead') { bad.push(`${m.source} isn't fetching, so radar stops at the newest scan. ${m.reason}`); continue; }
    const other = p.slots[m.slot === 'region' ? 'world' : 'region'];
    bad.push(`${m.source} isn't fetching${other ? `, so only ${other.source} is drawn` : ''}. ${m.reason}`);
  }
  const miss = p.missed();
  if (miss) bad.push(`${miss.n} of the ${miss.source} ${say.what} didn't load. ${miss.reason}`);
  const lost = at.world && (at.world.a.lost || at.world.b.lost);
  if (lost) bad.push(`This RainViewer scan has holes: ${lost.replace('/', ' of ')} pieces didn't load, and a hole looks like clear sky.`);
  if (win && !inside && win.t1 > win.scan) info.push(`Radar has scans from ${clock(win.t0)} and HRRR's forecast out to ${clock(win.t1)}. Move the playhead in there to see it.`);
  else if (win && !inside) info.push(`${say.name} ${say.is} real ${say.what}, ${clock(win.t0)} to ${clock(win.t1)}. Move the playhead in there to see ${say.is === 'are' ? 'them' : 'it'}.`);
  else if (slow && !bad.length) info.push(picAhead ? 'Loading the forecast radar…' : `Loading ${say.name.toLowerCase()}…`);
  if (bad.length) rgNotices.set('pic', { text: bad.concat(info).join(' '), retry: retryPictures });
  else if (info.length) rgNotices.set('pic', { kind: 'info', text: info.join(' ') });
  else rgNotices.clear('pic');
}
function retryPictures() { if (pics[overlay]) pics[overlay].retry(); }
// Flow: lay the finished pictures on the canvas sphere. Only the part of the globe that's on
// screen, at a size the machine can afford, rough while it's being dragged.
let _pv = null, _pcv = null;
function drawPictures() {
  if (!flowPic) return;
  const { cx, cy, R } = globe;
  const x0 = Math.max(0, cx - R), y0 = Math.max(0, cy - R), w = Math.min(W, cx + R) - x0, h = Math.min(H, cy + R) - y0;
  if (w < 2 || h < 2) return;
  const cap = moving ? 70000 : playing ? (lowPower ? 80000 : 200000) : lowPower ? 260000 : 620000;
  const s = Math.min(1.5, Math.sqrt(cap / (w * h))), bw = Math.max(2, Math.round(w * s)), bh = Math.max(2, Math.round(h * s));
  const key = [globe.lon0, globe.lat0, R, cx, cy, bw, bh, W, H].join();
  if (!_pv || _pv.key !== key) {                          // where every pixel is on the earth; kept until the view moves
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
  const take = (p, fx, fy, wrap) => {                     // bilinear, weighted by alpha -> premultiplied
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
      if (mode === 2) for (let z = 0; z < 3; z++) c[z] = Math.max(0, Math.min(255 * c[3], c[z] * flowPic.match.k + flowPic.match.c * c[3]));   // grays matched to the regional picture
      const q = 1 - seen;
      r += c[0] * q; g += c[1] * q; b += c[2] * q; a += c[3] * q;
      if (c[3] > 30) any = 1;
    }
    if (a >= 1.5) { od[o] = r / a; od[o + 1] = g / a; od[o + 2] = b / a; od[o + 3] = a * k; }
    else if (mode === 1 && inbox > 0 && any < 1) od[o + 3] = 87 * inbox * (1 - any);    // no radar reaches here
  }
  octx.putImageData(img, 0, 0);
  baseCtx.save();
  baseCtx.beginPath(); baseCtx.arc(cx, cy, R, 0, 2 * Math.PI); baseCtx.clip();
  baseCtx.imageSmoothingEnabled = true;
  baseCtx.drawImage(_pcv, x0, y0, w, h);
  baseCtx.restore();
}
function viewMoved() { moving = true; movedAt = performance.now(); }
function sizeCanvases() {
  const stage = document.getElementById('stage');
  const dpr = Math.min(window.devicePixelRatio || 1, MAXDPR);
  W = stage.clientWidth; H = stage.clientHeight;
  // 2D canvases (base if present, always fx) get a dpr transform; the GL canvas just
  // gets a backing-store size (its shader reads .width/.height directly).
  for (const c of [baseCanvas, isoCanvas, fxCanvas]) {
    if (!c) continue;
    c.width = W * dpr; c.height = H * dpr;
    c.style.width = W + 'px'; c.style.height = H + 'px';
    c.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  if (glCanvas) {
    const gd = Math.min(dpr, 1.5);
    glCanvas.width = Math.round(W * gd); glCanvas.height = Math.round(H * gd);
    glCanvas.style.width = W + 'px'; glCanvas.style.height = H + 'px';
  }
  if (gpuCanvas) {                                    // GPUParticles.resize() owns its backing store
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
  if (zoom >= 1.6) wantFine();
  const R = Math.min(W, H) * 0.46 * zoom;
  globe.resize(W / 2, H / 2, R);
  syncGL(); viewMoved();
  for (const L of layers) L.field.setCount(layerCount());   // keep arrow density as we zoom in
  updateWindRegion();                                        // and concentrate them where we're looking
  baseDirty = true; isoDirty = true; clearFx();
}
// As zoom rises, shrink the particle spawn area to the viewed region so the wind reads more
// granular/local; at low zoom it spans the whole globe. Center follows the globe rotation.
function updateWindRegion() {
  const box = viewBox(), r = reach();
  for (const L of layers) { L.field.setRegion(box); L.field.reach = r; }
}
/* ---- field loading ---- */
async function fetchField(lvl) {
  const d = await RG_API.wind(lvl, rangeHours);
  if (!d.frames || !d.frames.length) throw new Error('The run came back with no hours in it.');
  return d;
}
// The euro for the same stretch of real time GFS covers: every 3 hours, or every 6 on the 5-day range.
async function fetchEuro(lvl, gfs) {
  const hold = Math.floor(Date.now() / 216e5) * 216e5;      // GFS not there: from the last 6-hour mark on
  const [t0, t1] = await gfs.then((d) => { const c = Date.parse(d.cycleISO); return [c + d.fhours[0] * 3600e3, c + d.fhours[d.fhours.length - 1] * 3600e3]; }, () => [hold, hold + rangeHours * 3600e3]);
  return RG_API.euro(lvl, t0, t1, rangeHours > 48 ? 6 : 3);
}
// "12z run (Sun 6:00 AM CST)"
function runLabel(iso) {
  const d = new Date(iso);
  return `${String(d.getUTCHours()).padStart(2, '0')}z run (${inCT(d, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })})`;
}
const hoursOld = (iso) => { const h = Math.round((Date.now() - new Date(iso)) / 3600e3); return h === 1 ? '1 hour old' : h + ' hours old'; };
// One line for whatever didn't come in. `bad` = levels with nothing to draw, `old` = levels
// drawn from a saved run because NOAA isn't answering, `split` = Compare's two runs differ.
function gfsNotice(bad, old, split) {
  const names = (a) => a.map(x => lvlLabel(x.level)).join(' and ');
  const parts = [];
  if (bad.length) parts.push(`GFS ${names(bad)} isn't fetching. ${bad[0].reason} ${layers.length ? `Only ${layers[0].model === 'euro' ? 'the euro' : lvlLabel(layers[0].level)} is drawn.` : bad[0].miss ? 'No saved run reaches now, so no wind is drawn.' : 'No wind is drawn.'}`);
  if (old.length) parts.push(`${bad.length ? '' : `GFS isn't fetching. ${old[0].reason} `}Showing the last run that loaded: ${runLabel(old[0].cycleISO)}, ${hoursOld(old[0].cycleISO)}.`);
  if (split) parts.push(`Compare needs both levels from one run. ${split} Only ${lvlLabel(layers[0].level)} is drawn.`);
  if (parts.length) rgNotices.set('gfs', { text: parts.join(' '), retry: retryGfs });
  else rgNotices.clear('gfs');
}
// Past the end (or before the start) of the euro's hours: GFS goes on alone and the strip says so.
let euroOut = false;
function watchEuro() {
  const out = models() && layers.length === 2 && ftOf(layers[1]) === null;
  if (out === euroOut) return;
  euroOut = out;
  if (out) { const f = layers[1].field; rgNotices.set('euroout', { kind: 'info', text: `The euro's ${f.cycleISO.slice(11, 13)}z run doesn't reach this hour, so only GFS is drawn here.` }); clearFx(); }
  else rgNotices.clear('euroout');
}
function euroNotice(why) {
  if (why) rgNotices.set('euro', { text: `The euro isn't fetching. ${why}${layers.length ? ' Only GFS is drawn.' : ''}`, retry: retryGfs });
  else rgNotices.clear('euro');
}
// Back on screen after half an hour or more (an app on the home screen never reloads by itself): the
// newest run, and the clock on right now.
let leftAt = 0;
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) { leftAt = Date.now(); return; }
  if (!leftAt || Date.now() - leftAt < 30 * 60e3) { leftAt = 0; windAgain(); return; }
  leftAt = 0; columns.clear(); capeField = null; capeTried = null;
  await rebuildLayers();
  wantMs = null; setClock(); clearFx();
});
// Wind that died loading tries again by itself when the page is back on screen or the network comes
// back, so a phone that dozed off mid-load or a VPN reconnect doesn't leave "No wind is drawn" up
// until somebody presses Try again.
function windAgain() { if (rgNotices.failing('gfs') || rgNotices.failing('euro')) retryGfs(); }
window.addEventListener('online', windAgain);
function retryGfs() {
  columns.clear(); capeField = null; capeTried = null;
  rebuildLayers();
}
// How many arrows: by how much globe is really on screen, so a phone isn't buried in dots and a
// close view gets all of them. Half of a whole globe is around the back, hence the 2.
function layerCount() {
  const seen = Math.min(Math.PI * globe.R * globe.R, W * H), whole = !viewBox();
  const n = Math.max(650, Math.min(4200, seen * 0.0095)) * (whole ? 2 : 1.45);
  return Math.round((compare ? n * 0.62 : n) * qScale);
}
// The part of the world the screen is looking at, in degrees; null when the whole disc shows.
function viewBox() {
  const hx = W / 2 / globe.R, hy = H / 2 / globe.R;
  if (hx >= 0.97 || hy >= 1.25) { if (hx >= 0.97 && hy >= 0.97) return null; }
  const h = Math.min(180, 2 * Math.asin(Math.min(1, hx > 0.6 ? Math.hypot(hx, hy) : hy)) * R2D * 1.2);   // a wide view: the corners reach further than the middle of the edge
  const far = Math.min(80, Math.abs(globe.lat0) + h / 2);
  const w = Math.min(360, 2 * Math.asin(Math.min(1, hx)) * R2D * 1.2 / Math.max(0.2, Math.cos(far * D2R)));
  return { lon: globe.lon0, lat: globe.lat0, w, h };
}
// Arrows move at the same speed on the screen no matter how close the view is: about 9 pixels a
// second for a 22 mph wind on a phone and 11 on a big screen, and twice the wind is twice the speed.
// (It used to be tied to the globe's size, so zooming in made the same wind look over 4 times faster.)
const pxPerMs = () => 0.9 * Math.pow(clamp(Math.min(W, H) / 400, 0.8, 3), 0.35);
const reach = () => pxPerMs() / 60 / (globe.R * D2R) / (0.10 / 30);
// How much of a trail is left after a sixtieth of a second. Slow levels hold theirs longer, so the
// surface draws streaks on a whole globe and not dots; the jet stays as it was.
const TYPICAL = { surface: 12, '925hPa': 18, '850hPa': 20, '700hPa': 22 };   // mph
const trailKeep = () => {
  let secs = 0;
  for (const L of layers) secs += clamp(12 / ((TYPICAL[L.level] || 60) / 22 * 10 * pxPerMs()), 1.16, 2.6);   // seconds it stays visible
  return Math.pow(0.05, 1 / (60 * (secs / layers.length || 1.16)));
};
function makeLayer(data, mode, lvl, count) {
  const field = new ParticleField(data, count), model = data.source === 'euro' ? 'euro' : 'gfs';
  field.reach = reach();
  if (models()) field.top = lvl === 'surface' ? 25 : 60;    // both models on one brightness scale
  else if (mode === 'lower' && lvl !== 'surface') field.top = 60;
  return { field, mode, level: lvl, model };
}
let buildSeq = 0, wantMs = null;                       // the time on the clock, kept through level, range and run changes
function setClock() {
  const pf = primary();
  if (!pf || !pf.cycleISO) { ft = 0; return; }
  const c = Date.parse(pf.cycleISO), t0 = c + pf.fhours[0] * 3600e3, t1 = c + pf.fhours[pf.fhours.length - 1] * 3600e3;
  const now = Date.now(), t = [wantMs, now].find((x) => x !== null && x >= t0 && x <= t1);   // where it was, else right now, else the first hour
  ft = t === undefined ? 0 : fhourToFt(pf, (t - c) / 3600e3);
  if (wantMs === null) followNow = t === now;
}
async function rebuildLayers() {
  if (primary()) wantMs = playheadMs();
  const seq = ++buildSeq;                             // a newer tap wins; an older answer arriving late is dropped
  clearFx();
  const two = models(), asks = two ? [[level, 'lower'], [level, 'upper', 'euro']] : compare ? [[lowerLevel, 'lower'], [upperLevel, 'upper']] : [[level, 'speed']];
  const slow = setTimeout(() => {
    if (seq === buildSeq) rgNotices.set('gfs', { kind: 'info', text: two ? `Still loading ${lvlLabel(level)} from GFS and the euro…` : `Still loading GFS ${asks.map(a => lvlLabel(a[0])).join(' and ')}…` });
  }, 4000);
  const first = fetchField(asks[0][0]);
  const got = await Promise.all(asks.map(([lv, , who], i) => (i === 0 ? first : who === 'euro' ? fetchEuro(lv, first) : fetchField(lv)).then(d => ({ d }), e => ({ e }))));
  clearTimeout(slow);
  if (seq !== buildSeq) return;
  const bad = [], old = [];
  let next = [], split = '', euroWhy = '';
  got.forEach(({ d, e }, i) => {
    const [lv, mode, who] = asks[i];
    if (e && who === 'euro') { euroWhy = e.message; return; }
    if (e) { bad.push({ level: lv, reason: e.message, miss: !!e.miss }); return; }   // miss = the server answered and has nothing saved
    if (d.notFetching) old.push({ level: lv, reason: d.notFetching.reason, cycleISO: d.cycleISO });
    next.push(makeLayer(d, mode, lv, layerCount()));
  });
  if (!two && next.length === 2 && !sameRun(next[0].field, next[1].field)) {
    split = `${lvlLabel(next[0].level)} is the ${runLabel(next[0].field.cycleISO)} and ${lvlLabel(next[1].level)} is the ${runLabel(next[1].field.cycleISO)}.`;
    next = [next[0]];
  }
  layers = next;
  setClock();
  gfsNotice(bad, old.filter(o => next.some(L => L.level === o.level)), split);
  euroNotice(euroWhy);
  capeTried = null;
  const panel = document.getElementById('readout');   // an open read-out re-reads its point from the new field
  if (!layers.length) closeRead();
  else if (!panel.hidden && lastClickLon !== null) readGeo({ lon: lastClickLon, lat: lastClickLat });
  if (!layers.length) { isoSegs = null; isoCenters = null; document.getElementById('tlTime').textContent = '—'; }
  document.getElementById('tlHead').hidden = !layers.length;
  baseDirty = true; isoDirty = true;
  fieldNo++; canvasOvFrame = -1;                      // new field → rebuild the scalar-overlay raster (GL + canvas)
  isoSig = null;                                      // new field (maybe a new level) → recompute contours against it
  gpuWindFrame = -1;                                  // and re-upload the GPU wind textures
  highlightMode = null;                               // a fresh field clears any isolated flow
  updateWindRegion();                                 // apply the current zoom's spawn region to new layers
  markActiveLevel(); updateLegend(); renderTicks();
}
const primary = () => layers[0] && layers[0].field;
function warmup() {
  for (let k = 0; k < 40; k++) { for (const L of layers) { L.field.step(ftOf(L) || 0); } }
  rgFadeFx(fxCtx, W, H);
  for (const L of layers) L.field.drawTrails(fxCtx, globe, L.mode);
}
/* ---- what play runs through, in real time ---- */
// Vapor and clouds: the last 3 hours, ending on the newest picture. Radar: the same, and on into HRRR's
// forecast as far as the timeline goes. Without them: from the first hour of the run, which is hours ago, out to the end of the range.
const PIC_BACK = 3 * 3600e3, PIC_PACE = 12 * 60e3 / 60, AHEAD_PACE = 20 * 60e3 / 60;   // scans go by at 12 minutes a second at 1×, the forecast at 20
let holdTill = 0;
function loopSpan() {
  const pf = primary(); if (!pf || !pf.cycleISO) return null;
  const c = Date.parse(pf.cycleISO), a = c + pf.fhours[0] * 3600e3, b = c + pf.fhours[pf.fhours.length - 1] * 3600e3;
  const w = PIC_SAY[overlay] && pics[overlay] && pics[overlay].window();
  if (w) { const from = Math.max(a, w.t0, w.scan - PIC_BACK), to = Math.min(b, w.t1); if (to - from > 20 * 60e3) return { a: from, b: to, pics: true, scan: w.t1 > w.scan ? w.scan : null }; }
  return { a, b, pics: false };
}
function setPlayhead(ms) { const pf = primary(); ft = fhourToFt(pf, (ms - Date.parse(pf.cycleISO)) / 3600e3); }
// The Now button: the playhead on this minute, the loop held, and it rides the clock from there.
function jumpNow() {
  const pf = primary(); if (!pf || !pf.cycleISO || nowAt(pf) === null) return;
  if (playing) togglePlay();
  holdTill = 0; setPlayhead(Date.now()); followNow = true; clearFx();
}
// Where right now sits on the timeline, 0 to 1, or null when the run doesn't cover it.
function nowAt(f) {
  if (!f || !f.cycleISO) return null;
  const c = Date.parse(f.cycleISO), a = c + f.fhours[0] * 3600e3, b = c + f.fhours[f.fhours.length - 1] * 3600e3, n = (Date.now() - a) / (b - a);
  return n >= 0 && n <= 1 ? n : null;
}
// How far the playhead is from right now, in words: "now", "in 5 h", "3 h ago", "in 2 d 4 h".
function fromNow(ms) {
  const m = Math.round(ms / 60e3), a = Math.abs(m);
  if (a < 5) return { k: 'now', s: 'now' };
  const h = Math.round(a / 60), span = a < 60 ? `${a} min` : h < 48 ? `${h} h` : `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ''}`;
  return m > 0 ? { k: 'ahead', s: `in ${span}` } : { k: 'past', s: `${span} ago` };
}
function stepClock(beat) {
  const s = loopSpan(); if (!s) return;
  if (holdTill) { if (performance.now() < holdTill) return; holdTill = 0; setPlayhead(s.a); return; }   // a breath on the last one, then back to the start
  const t = playheadMs();
  if (t < s.a - 90e3 || t > s.b + 90e3) { setPlayhead(s.a); return; }
  if (s.pics) setPlayhead(t + (picAhead ? AHEAD_PACE : PIC_PACE) * LOOP_MUL[loopIdx] * beat); else ft += BASE_FT * LOOP_MUL[loopIdx] * beat;
  if (playheadMs() >= s.b || ft >= primary().nFrames - 1) { setPlayhead(s.b); holdTill = performance.now() + 1500; }
}
// Pressing play starts in the past, unless the playhead was put somewhere on purpose: then it goes on from there.
function startLoop() {
  holdTill = 0;
  const s = loopSpan(), t = playheadMs();
  if (s && (t < s.a || t >= s.b - 60e3 || Math.abs(t - Date.now()) < 20 * 60e3)) { setPlayhead(s.a); clearFx(); }
}
/* ---- animation loop ---- */
let baseAt = 0;
function loop(ts) {
  const dt = ts && lastTs ? Math.min(100, Math.max(1, ts - lastTs)) : 16.7;   // real milliseconds since the last draw
  const beat = dt / 16.667;                                // in sixtieths of a second: everything below moves by this much
  if (ts) { if (lastTs) frameAvg += ((ts - lastTs) - frameAvg) * 0.1; lastTs = ts; }
  if (++qTick >= 45) { qTick = 0; adaptQuality(); deviceLine(); }   // re-tune particle budget a couple times a second
  glide(ts);
  const pf = primary();
  if (playing && !scrubbing && pf) stepClock(beat);
  if (!glMode && pf && pf.nFrames) {                        // Flow: repaint the globe when the color map or the sun has moved enough to see
    const { f0, t } = hoursAround(pf), k = (SCALAR[overlay] ? f0 + quarter(t) : 0) + ':' + Math.floor(playheadMs() / 600e3);
    if (k !== canvasOvFrame && performance.now() - baseAt > 120) { canvasOvFrame = k; baseDirty = true; }
  }
  syncPictures();                                          // radar / vapor / clouds at the playhead, both pages
  if (moving && performance.now() - movedAt > 160) { moving = false; isoDirty = true; if (flowPic || rgGround.ready) baseDirty = true; }   // at rest: redraw sharp
  if (glMode) {                                            // WebGL sphere: redraw every frame (day/night live)
    if (glGlobe) { glGlobe.time = playheadMs(); updateGLOverlay(); glGlobe.render(); }
  } else if (baseDirty) { drawBase(); baseDirty = false; baseAt = performance.now(); }   // canvas sphere: redraw on change
  drawOverlays();                                           // isobars + H/L + city/landmark markers (both pages), redraw only on change
  // GPU wind takes over the particle draw when it's on and we're single-layer; the shader
  // engine advects on its own #gpu canvas. Otherwise the CPU ParticleField path runs.
  const pf2 = primary();
  const gpuActive = useGPU && gpuParticles && !compare && pf2 && pf2.frames && pf2.nFrames;
  if (gpuActive) {
    if (gpuWasActive === false) clearFx();                  // wipe any leftover CPU trails on the handoff
    const f0 = Math.floor(ft) % pf2.nFrames, f1 = Math.min(f0 + 1, pf2.nFrames - 1);
    if (f0 !== gpuWindFrame && pf2.frames[f0] && pf2.frames[f1]) {
      gpuParticles.setWind(pf2.header, pf2.frames[f0], pf2.frames[f1]); gpuWindFrame = f0;
    }
    gpuParticles.speedMul = WIND_MUL[windIdx] * reach();
    gpuParticles.update(globe, ft, beat);
  } else {
    if (gpuWasActive && gpuParticles) gpuParticles.clear();  // leaving GPU mode → blank its canvas
    if (layers.length) {
      rgFadeFx(fxCtx, W, H, beat, trailKeep());             // one fade, then all layers
      const dimOther = compare && highlightMode, boost = overlay !== 'none';
      for (const L of layers) {
        const at = ftOf(L); if (at === null) continue;      // outside its hours
        L.field.speed = WIND_MUL[windIdx];                  // particle motion tracks the WIND control (not the loop)
        L.field.step(at, beat);
        fxCtx.globalAlpha = (dimOther && L.mode !== highlightMode) ? 0.10 : 1;  // isolate the clicked flow
        L.field.drawTrails(fxCtx, globe, L.mode, boost);    // pop the arrows when an overlay is on
      }
      fxCtx.globalAlpha = 1;
    }
  }
  gpuWasActive = gpuActive;
  updateTime();
  watchEuro();
  freshenRead();
  requestAnimationFrame(loop);
}
// Adaptive quality: if the rolling frame time says we're below ~33 fps, shed particles (down
// to a floor); if we're comfortably above ~55 fps and not already full, add some back. Only
// touches the CPU particle path (the GPU engine advects its own fixed set). Cheap: setCount
// grows/shrinks the array in place. The static low-power floor sets where we START.
let slowFor = 0;
function adaptQuality() {
  if (!layers.length) return;
  let nq = qScale;
  slowFor = frameAvg > 40 && qScale <= 0.3 ? slowFor + 1 : 0;
  if (slowFor >= 5 && MAXDPR > 1) {                          // fewest arrows and still slow: draw fewer pixels
    MAXDPR = 1; window.rgGlDpr = window.rgMaxDpr = 1; slowFor = 0;
    sizeCanvases(); clearFx(); baseDirty = true; isoDirty = true;
    return;
  }
  if (frameAvg > 30 && qScale > 0.3) nq = Math.max(0.3, qScale - 0.12);
  else if (frameAvg < 18 && qScale < 1) nq = Math.min(1, qScale + 0.08);
  if (nq === qScale) return;
  qScale = nq;
  for (const L of layers) L.field.setCount(layerCount());
}
/* ---- base globe: lit sphere (day/night + halo, GL-parity), graticule, land, lines ---- */
function drawBase() {
  baseCtx.clearRect(0, 0, W, H);
  const { cx, cy, R } = globe;
  drawHalo();                                   // blue atmosphere ring behind the disc
  const g = baseCtx.createRadialGradient(cx - R * 0.3, cy - R * 0.3, R * 0.2, cx, cy, R);
  g.addColorStop(0, '#123243'); g.addColorStop(1, '#08131c');   // lit ocean (brighter, GL-parity)
  baseCtx.beginPath(); baseCtx.arc(cx, cy, R, 0, 2 * Math.PI); baseCtx.fillStyle = g; baseCtx.fill();
  const fine = fineOn(), land = landOn(), lights = lightsOn(), ss = subsolar(new Date(playheadMs())), cs = Math.cos(ss.lat * D2R);
  const gr = land || lights ? rgGround.paint(globe, W, H, moving ? (lowPower ? 36000 : 60000) : playing ? (lowPower ? 80000 : 180000) : lowPower ? 220000 : 520000,
    [cs * Math.sin(ss.lon * D2R), Math.sin(ss.lat * D2R), cs * Math.cos(ss.lon * D2R)], moving) : null;
  const lay = (cv, how) => {
    baseCtx.save();
    baseCtx.beginPath(); baseCtx.arc(cx, cy, R, 0, 2 * Math.PI); baseCtx.clip();
    baseCtx.globalCompositeOperation = how; baseCtx.imageSmoothingEnabled = true;
    baseCtx.drawImage(cv, gr.x, gr.y, gr.w, gr.h);
    baseCtx.restore();
  };
  if (land && gr) lay(gr.land, 'source-over');
  if (!fine) Earth.draw(baseCtx, globe, !land); else if (!land) rgFine.fill(baseCtx, globe, W, H, '#16242e');
  const shores = rgFine.lakes(baseCtx, globe, W, H, land ? null : g, fine);
  drawGraticule();
  if (SCALAR[overlay]) drawScalarOverlay();     // real temp/CAPE/wind color over land+ocean (borders draw on top)
  if (flowPic) { drawDayNight(); if (lights && gr) lay(gr.lights, 'lighter'); drawPictures(); }   // shading goes under pictures, so night doesn't change what they show
  drawCoast(fine, shores);
  drawBorders(fine);
  if (showStates) drawStateBorders(fine);
  if (showRivers) drawRivers();
  if (!flowPic) { drawDayNight(); if (lights && gr) lay(gr.lights, 'lighter'); }   // real terminator shading over land+ocean, then the lights
  baseCtx.beginPath(); baseCtx.arc(cx, cy, R, 0, 2 * Math.PI);
  baseCtx.strokeStyle = 'rgba(120,150,170,0.35)'; baseCtx.lineWidth = 1; baseCtx.stroke();
}
// Subsolar point (where the sun is overhead) — declination from day-of-year, longitude from
// UTC. Same model as GLGlobe.sunDir, expressed as lon/lat so the canvas can project it.
function subsolar(date = new Date()) {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const day = (date - start) / 86400000;
  const dec = -23.44 * Math.cos(2 * Math.PI / 365 * (day + 10));
  const utcH = date.getUTCHours() + date.getUTCMinutes() / 60;
  let lon = 15 * (12 - utcH); lon = ((lon + 180) % 360 + 360) % 360 - 180;
  return { lon, lat: dec };
}
// Blue atmosphere halo just outside the globe disc (GL has this in-shader).
function drawHalo() {
  const { cx, cy, R } = globe;
  const g = baseCtx.createRadialGradient(cx, cy, R * 0.95, cx, cy, R * 1.15);
  g.addColorStop(0, 'rgba(70,140,210,0)'); g.addColorStop(0.55, 'rgba(74,146,214,0.30)'); g.addColorStop(1, 'rgba(74,146,214,0)');
  baseCtx.fillStyle = g; baseCtx.beginPath(); baseCtx.arc(cx, cy, R * 1.15, 0, 2 * Math.PI); baseCtx.fill();
}
// Day/night lighting via a soft-light radial gradient centered on the sun's screen position:
// white lightens the daylit hemisphere, navy darkens the night side — a smooth terminator
// without a per-pixel pass. Handles the sun being behind the globe (mostly-night disc).
function drawDayNight() {
  const { cx, cy, R } = globe, ss = subsolar(new Date(playheadMs()));
  const sp = globe.project(ss.lon, ss.lat);
  const l = (ss.lon - globe.lon0) * D2R, p = ss.lat * D2R, p0 = globe.lat0 * D2R;
  const cosc = Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(l);   // sun on front if >=0
  let dx = sp.x - cx, dy = sp.y - cy, dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
  const cxs = cosc >= 0 ? sp.x : cx + dx * R * 1.7, cys = cosc >= 0 ? sp.y : cy + dy * R * 1.7;  // push center past limb when sun is behind
  baseCtx.save();
  baseCtx.beginPath(); baseCtx.arc(cx, cy, R, 0, 2 * Math.PI); baseCtx.clip();
  baseCtx.globalCompositeOperation = 'soft-light';
  const g = baseCtx.createRadialGradient(cxs, cys, R * 0.08, cxs, cys, R * (cosc >= 0 ? 2.2 : 2.7));
  g.addColorStop(0, 'rgba(255,248,228,0.85)');    // day: warm lighten
  g.addColorStop(0.40, 'rgba(200,205,205,0.22)');
  g.addColorStop(0.60, 'rgba(14,20,36,0.48)');    // terminator → night: darken
  g.addColorStop(1, 'rgba(0,2,10,0.90)');
  baseCtx.fillStyle = g; baseCtx.fillRect(cx - R, cy - R, 2 * R, 2 * R);
  baseCtx.restore();
}
// Coasts and lake shores, over the color maps and pictures (they used to be under them), with a dark edge there so they show.
function drawCoast(fine, shores) {
  const coast = fine ? rgFine.paths(globe, W, H).coast : Earth.coast(globe);
  baseCtx.lineJoin = 'round';
  if (SCALAR[overlay] || flowPic) { baseCtx.strokeStyle = 'rgba(4,10,15,0.55)'; baseCtx.lineWidth = 2.2; baseCtx.stroke(coast); baseCtx.stroke(shores); }
  baseCtx.strokeStyle = fine ? 'rgba(150,182,202,0.62)' : 'rgba(140,170,190,0.5)'; baseCtx.lineWidth = fine ? 1 : 0.8; baseCtx.stroke(coast);
  baseCtx.strokeStyle = 'rgba(140,170,190,0.42)'; baseCtx.lineWidth = 0.7; baseCtx.stroke(shores);
}
// Country borders on the canvas globe (parity with the GL page). Breaks the path at the
// horizon (back-of-globe points) and at the dateline so no lines streak across.
function drawBorders(fine) {
  baseCtx.strokeStyle = 'rgba(155,185,205,0.42)'; baseCtx.lineWidth = 1;
  if (fine) { baseCtx.lineJoin = 'round'; baseCtx.stroke(rgFine.paths(globe, W, H).borders); return; }
  if (!borders.length) return;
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
// State/province borders — fainter than country lines so the hierarchy reads (country >
// state). Same horizon/dateline breaking as drawBorders.
function drawStateBorders(fine) {
  baseCtx.strokeStyle = 'rgba(150,175,195,0.30)'; baseCtx.lineWidth = 0.7;
  if (fine) { baseCtx.lineJoin = 'round'; baseCtx.stroke(rgFine.paths(globe, W, H).states); return; }
  if (!stateBorders.length) return;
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
// Real scalar overlay on the CANVAS globe (Flow) — the parity match for the GL sphere. Rather
// than fill faceted grid cells (which read blocky), it reprojects the SMOOTH baked equirect
// raster onto the sphere per-pixel (inverse-project each buffer pixel → bilinear-sample the
// raster), into a capped offscreen buffer, then draws it up with image smoothing — so temp/CAPE
// look continuous like GlobeGL. Master opacity 0.62 mirrors the GL mix; the ramp's own alpha
// (baked into the raster) modulates on top so CAPE/wind fade while temp stays a full map. Only
// runs on baseDirty (frame/rotate/zoom); the buffer resolution relaxes on low-power boxes.
function drawScalarOverlay() {
  const pf = primary(); if (!pf || !pf.nFrames) return;
  const img = ensureRaster(pf); if (!img) return;
  const { cx, cy, R } = globe, R2 = R * 2;
  const S = Math.max(64, Math.round(Math.min(R2, 360) * (qScale >= 1 ? 1 : 0.6)));
  if (!_ovProj) _ovProj = document.createElement('canvas');
  if (_ovProj.width !== S) { _ovProj.width = S; _ovProj.height = S; }
  const octx = _ovProj.getContext('2d'), out = octx.createImageData(S, S), od = out.data;
  const rw = img.width, rh = img.height, rd = img.data;
  for (let by = 0; by < S; by++) {
    for (let bx = 0; bx < S; bx++) {
      const sx = cx - R + (bx + 0.5) / S * R2, sy = cy - R + (by + 0.5) / S * R2;
      const geo = globe.invert(sx, sy); if (!geo) continue;        // off the disc → transparent
      let fu = ((geo.lon + 180) / 360) * rw - 0.5, fv = ((90 - geo.lat) / 180) * rh - 0.5;
      let u0 = Math.floor(fu), v0 = Math.floor(fv); const tu = fu - u0, tv = fv - v0;
      u0 = ((u0 % rw) + rw) % rw; const u1 = (u0 + 1) % rw;
      v0 = Math.max(0, Math.min(rh - 1, v0)); const v1 = Math.min(rh - 1, v0 + 1);
      const o00 = (v0 * rw + u0) * 4, o10 = (v0 * rw + u1) * 4, o01 = (v1 * rw + u0) * 4, o11 = (v1 * rw + u1) * 4;
      const lp = (a, b, c, d) => (a * (1 - tu) + b * tu) * (1 - tv) + (c * (1 - tu) + d * tu) * tv;
      const a = lp(rd[o00 + 3], rd[o10 + 3], rd[o01 + 3], rd[o11 + 3]);
      if (a <= 2) continue;                                        // transparent (calm/stable) → earth shows
      const o = (by * S + bx) * 4;
      od[o]     = lp(rd[o00],     rd[o10],     rd[o01],     rd[o11]);
      od[o + 1] = lp(rd[o00 + 1], rd[o10 + 1], rd[o01 + 1], rd[o11 + 1]);
      od[o + 2] = lp(rd[o00 + 2], rd[o10 + 2], rd[o01 + 2], rd[o11 + 2]);
      od[o + 3] = Math.round(0.62 * a);                            // master overlay opacity × ramp alpha
    }
  }
  octx.putImageData(out, 0, 0);
  baseCtx.save();
  baseCtx.beginPath(); baseCtx.arc(cx, cy, R, 0, 2 * Math.PI); baseCtx.clip();
  baseCtx.imageSmoothingEnabled = true;
  baseCtx.drawImage(_ovProj, cx - R, cy - R, R2, R2);
  baseCtx.restore();
}
/* ---- controls ---- */
function buildLevelButtons() {
  const row = document.getElementById('levels');
  [['surface', 'Surface', 'ground'], ['850hPa', '850', '5,000 ft'], ['500hPa', '500', '18,000 ft'], ['250hPa', '250', '34,000 ft']].forEach(([v, label, ft]) => {
    const b = document.createElement('button');
    b.className = 'lvl'; b.dataset.level = v;
    b.innerHTML = `<span class="lvl-n">${label}</span><span class="lvl-ft">${ft}</span>`;
    b.title = v === 'surface' ? 'Wind at 33 feet above the ground' : `${label} millibars, usually around ${ft} above sea level`;
    b.onclick = () => onLevelClick(v);
    row.appendChild(b);
  });
}
function onLevelClick(v) {
  if (!compare || models()) level = v;
  else if (v === lowerLevel) { compare = false; level = v; }                       // tapping the cool one goes back to just that level
  else setPair(lowerLevel, v);
  syncCompareBtn();
  rebuildLayers();
}
// Whatever two are picked, the lower one in the sky is the lower one here.
function setPair(a, b) {
  const [lo, up] = STACK.indexOf(a) <= STACK.indexOf(b) ? [a, b] : [b, a];
  lowerLevel = lo; upperLevel = up;
}
function markActiveLevel() {
  const active = compare && !models() ? upperLevel : level;
  document.querySelectorAll('.lvl').forEach(b => {
    b.classList.toggle('on', b.dataset.level === active);
    b.classList.toggle('lower', compare && !models() && b.dataset.level === lowerLevel);
  });
}
// The Compare menu: off, any two levels of GFS, or GFS and the euro at one level.
function buildCompareMenu() {
  const pop = document.createElement('div');
  pop.className = 'panel layers-pop compare-pop'; pop.id = 'comparePop'; pop.hidden = true;
  const list = (name) => STACK.map((l) => `<label class="lp-opt"><input type="radio" name="${name}" value="${l}"><span>${l === 'surface' ? 'Surface' : l.replace('hPa', ' mb')}</span><span class="lp-ft">${USUAL_FT[l]}</span></label>`).join('');
  pop.innerHTML = `<label class="lp-opt"><input type="checkbox" id="cmpOn"><span>Compare</span></label>` +
    `<div class="vp-tabs cmp-tabs"><button class="vp-tab" data-cmp="levels">Two levels</button><button class="vp-tab" data-cmp="models">GFS and euro</button></div>` +
    `<div class="cmp-cols" data-for="levels"><div><div class="lp-h cool">Under</div>${list('cmpLo')}</div><div><div class="lp-h warm">Over</div>${list('cmpUp')}</div></div>` +
    `<div data-for="models"><div class="lp-h"><span class="cool">GFS</span> and <span class="warm">euro</span>, same level, same time</div>${list('cmpModel')}` +
    `<div class="cmp-credit">Euro: © ${new Date().getUTCFullYear()} European Centre for Medium-Range Weather Forecasts (ECMWF), <a href="https://www.ecmwf.int" target="_blank" rel="noopener noreferrer">www.ecmwf.int</a>, under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>. Changed: thinned from 0.25° to 1° and rounded. ECMWF does not accept any liability whatsoever for any error or omission in the data, their availability, or for any loss or damage arising from their use.</div></div>`;
  document.getElementById('stage').appendChild(pop);
  pop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => { pop.hidden = true; });
  document.getElementById('cmpOn').onchange = (e) => { compare = e.target.checked; syncCompareBtn(); rebuildLayers(); };
  pop.querySelectorAll('[data-cmp]').forEach((b) => { b.onclick = () => { cmpKind = b.dataset.cmp; compare = true; syncCompareBtn(); rebuildLayers(); }; });
  pop.querySelectorAll('input[name=cmpModel]').forEach((r) => { r.onchange = () => { level = r.value; compare = true; syncCompareBtn(); rebuildLayers(); }; });
  pop.querySelectorAll('input[name=cmpLo], input[name=cmpUp]').forEach((r) => {
    r.onchange = () => {
      const lo = r.name === 'cmpLo' ? r.value : lowerLevel, up = r.name === 'cmpUp' ? r.value : upperLevel;
      if (lo === up) { const i = STACK.indexOf(lo), o = r.name === 'cmpLo' ? Math.min(STACK.length - 1, i + 1) : Math.max(0, i - 1); setPair(lo, STACK[o === i ? (i ? i - 1 : 1) : o]); }
      else setPair(lo, up);
      compare = true;
      syncCompareBtn(); rebuildLayers();
    };
  });
  document.getElementById('compareBtn').onclick = (e) => { e.stopPropagation(); document.getElementById('layersPop').hidden = true; pop.hidden = !pop.hidden; syncCompareBtn(); };
}
const USUAL_FT = { surface: 'ground', '925hPa': '2,500 ft', '850hPa': '5,000 ft', '700hPa': '10,000 ft', '500hPa': '18,000 ft', '300hPa': '30,000 ft', '250hPa': '34,000 ft' };
function syncCompareBtn() {
  const slim = window.matchMedia && matchMedia('(max-width: 640px), (max-height: 520px)').matches, pair = `${shortLvl(lowerLevel)}/${shortLvl(upperLevel)}`;
  document.getElementById('compareBtn').textContent = models() ? (slim ? '⇅ GFS/euro' : `⇅ GFS and euro: ${shortLvl(level)}`) : compare ? (slim ? '⇅ ' + pair : `⇅ Compare: ${shortLvl(lowerLevel)} and ${shortLvl(upperLevel)}`) : slim ? '⇅ Compare' : '⇅ Compare: off';
  const on = document.getElementById('cmpOn'); if (!on) return;
  on.checked = compare;
  document.querySelectorAll('[data-cmp]').forEach((b) => b.classList.toggle('on', b.dataset.cmp === cmpKind));
  document.querySelectorAll('#comparePop [data-for]').forEach((d) => { d.hidden = d.dataset.for !== cmpKind; });
  document.querySelectorAll('input[name=cmpModel]').forEach((r) => { r.checked = r.value === level; });
  document.querySelectorAll('input[name=cmpLo]').forEach((r) => { r.checked = r.value === lowerLevel; });
  document.querySelectorAll('input[name=cmpUp]').forEach((r) => { r.checked = r.value === upperLevel; });
}
const shortLvl = (l) => l === 'surface' ? 'sfc' : l.replace('hPa', '');
// UI shows pressure levels in MB (millibars — what US weather charts use); the level KEYS stay
// 'hPa' because they're API params (mb ≡ hPa numerically). Surface station pressure in the
// click-readout stays inHg (the US "what's it at my house" number).
const lvlLabel = (l) => l === 'surface' ? 'Surface' : l.replace('hPa', ' mb');
// One cohesive Layers popout instead of a cluttered cycle button: a mutually-exclusive base
// map + line and place toggles. Everything in it works on both pages.
function buildLayersMenu() {
  const btn = document.getElementById('layersBtn'); if (!btn) return;
  const pop = document.createElement('div'); pop.className = 'panel layers-pop'; pop.id = 'layersPop'; pop.hidden = true;
  const bases = [['none', 'None'], ['temp', 'Temperature'], ['cape', 'Instability (CAPE)'], ['wind', 'Wind speed'], ['radar', 'Radar'], ['vapor', 'Water vapor'], ['clouds', 'Clouds']];
  // Three groups, so a phone can stand them in two columns (base map and this copy on the left, lines and places on
  // the right) and the whole menu shows at once. On a wide screen they stack in this same order.
  pop.innerHTML = `<div class="lp-col a"><div class="lp-h">Base map</div>` +
    bases.map(([v, l]) => `<label class="lp-opt"><input type="radio" name="ovbase" value="${v}"${v === 'none' ? ' checked' : ''}><span>${l}</span></label>`).join('') +
    `</div><div class="lp-col b"><div class="lp-h">Lines</div>` +
    `<label class="lp-opt"><input type="checkbox" id="isoChk"><span>Pressure isobars</span></label>` +
    `<label class="lp-opt"><input type="checkbox" id="landChk" checked><span>Land color</span></label>` +
    `<label class="lp-opt"><input type="checkbox" id="lightChk" checked><span>City lights</span></label>` +
    `<label class="lp-opt"><input type="checkbox" id="stateChk" checked><span>State borders</span></label>` +
    `<label class="lp-opt"><input type="checkbox" id="riverChk" checked><span>Rivers</span></label>` +
    `<div class="lp-h">Places</div>` +
    `<label class="lp-opt"><input type="checkbox" id="cityChk" checked><span>Cities</span></label>` +
    `<label class="lp-opt"><input type="checkbox" id="lmkChk" checked><span>Landmarks</span></label>` +
    (gpuAvail ? `<div class="lp-h">Wind</div>` +
      `<label class="lp-opt"><input type="checkbox" id="gpuChk"><span>GPU wind (HD)</span><span class="lp-tag">beta</span></label>` : '') + `</div>`;
  pop.insertAdjacentHTML('beforeend', '<div class="lp-col c"><div class="lp-h">This copy</div><label class="lp-opt"><input type="checkbox" id="touchChk"><span>Show touches</span></label><div class="lp-dev" id="devLine"></div></div>');
  document.getElementById('stage').appendChild(pop);
  btn.onclick = (e) => { e.stopPropagation(); document.getElementById('comparePop').hidden = true; pop.hidden = !pop.hidden; };
  pop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => { pop.hidden = true; });
  pop.querySelectorAll('input[name=ovbase]').forEach(r => { r.onchange = () => setOverlay(r.value); });
  document.getElementById('isoChk').onchange = (e) => setIsobars(e.target.checked);
  document.getElementById('landChk').onchange = (e) => { showLand = e.target.checked; if (glGlobe) glGlobe.showGround = showLand; baseDirty = true; };
  document.getElementById('lightChk').onchange = (e) => { showLights = e.target.checked; if (glGlobe) glGlobe.showLights = showLights; baseDirty = true; };
  document.getElementById('stateChk').onchange = (e) => { showStates = e.target.checked; if (glGlobe) glGlobe.statesOn = showStates; baseDirty = true; };
  document.getElementById('riverChk').onchange = (e) => { showRivers = e.target.checked; if (glGlobe) glGlobe.riversOn = showRivers; baseDirty = true; };
  document.getElementById('cityChk').onchange = (e) => { showCities = e.target.checked; isoDirty = true; };
  document.getElementById('lmkChk').onchange = (e) => { showLandmarks = e.target.checked; isoDirty = true; };
  document.getElementById('touchChk').onchange = (e) => { showTouches = e.target.checked; };
  const gc = document.getElementById('gpuChk'); if (gc) gc.onchange = (e) => setGPU(e.target.checked);
  updateLayersBtn();
}
function deviceLine() {
  const el = document.getElementById('devLine'), pop = document.getElementById('layersPop');
  if (!el || pop.hidden) return;
  const arrows = layers.reduce((n, L) => n + L.field.count, 0), dpr = Math.min(window.devicePixelRatio || 1, MAXDPR);
  el.textContent = `${RG_API.copy} · ${glMode ? 'GL' : 'Flow'} · ${Math.round(1000 / frameAvg)} a second · ${W}×${H} at ${dpr.toFixed(1)} · ${useGPU ? 'GPU' : arrows + ' arrows'}`;
}
function setOverlay(v) {
  overlay = v;
  rgNotices.clear('pic'); noteOverlay(null);
  if (PIC_SAY[v]) openPictures(v);
  flowTag = '';
  capeTried = null;
  canvasOvFrame = -1;                              // force a scalar-raster rebuild for the new base map (or clear it)
  updateLayersBtn(); baseDirty = true; updateLegend();
}
function setIsobars(on) {
  isobars = on; isoDirty = true; isoSig = null;
  if (!on && isoCtx) { isoCtx.clearRect(0, 0, W, H); isoSegs = null; }
  updateLegend();
  updateLayersBtn();
}
// GPU wind: hand the particle draw to the shader engine (single-layer only). Clear both the
// CPU fx trails and the GPU trail so the switch is clean either way.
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
  if (overlay !== 'none') parts.push(overlay === 'cape' ? 'CAPE' : overlay[0].toUpperCase() + overlay.slice(1));
  if (isobars) parts.push('Isobars');
  if (useGPU) parts.push('GPU');
  btn.textContent = parts.length > 1 ? `☰ ${parts[0]} +${parts.length - 1}` : parts.length ? '☰ ' + parts[0] : '☰ Layers';
  btn.title = parts.length ? parts.join(', ') : 'Choose map layers';
}
function togglePlay() {
  playing = !playing;
  if (playing) followNow = false;
  if (playing && primary()) startLoop();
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
  document.getElementById('expandBtn').textContent = rangeName();
  capeField = null; capeTried = null;                       // and the lazy CAPE surface field
  rebuildLayers();
}
/* ---- forecast timeline: hourly ticks, draggable playhead, CST/PST valid time ---- */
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
  const days = span > 48, labelStep = span <= 12 ? 3 : span <= 24 ? 6 : 12;   // 5 days: a tick each 6 hours, and the day's name at midnight
  const base = new Date(f.cycleISO).getTime();
  let html = '<div class="tl-base"></div>';
  for (let h = h0; h <= hEnd; h++) {
    const x = ((h - h0) / span) * 100;
    const d = new Date(base + h * 3600e3);
    const localH = Number(inCT(d, { hour: '2-digit', hourCycle: 'h23' }).replace(/\D/g, ''));
    const isDay = localH === 0;                                  // local (CST) midnight
    const isMajor = isDay || (!days && (h - h0) % labelStep === 0);
    if (!isMajor && days && (h - h0) % 6) continue;
    html += `<div class="tl-tick ${isMajor ? 'major' : 'minor'}${isDay ? ' day' : ''}" style="left:${x}%"></div>`;
    if (isMajor) {
      const lab = isDay ? inCT(d, { weekday: 'short' }) : inCT(d, { hour: 'numeric', hour12: true }).replace(' ', '').toLowerCase();
      const edge = x < 3 ? ' first' : x > 97 ? ' last' : '';
      html += `<div class="tl-lab ${isDay ? 'day' : ''}${edge}" style="left:${x}%">${lab}</div>`;
    }
  }
  box.innerHTML = html;
  markKey = ''; markTimeline();
}
// The past is tinted, now has a mark, and when radar or pictures are on the stretch that loops is underlined.
let markKey = '';
function markTimeline() {
  const s = loopSpan(), f = primary(); if (!s) return;
  const c = Date.parse(f.cycleISO), a = c + f.fhours[0] * 3600e3, b = c + f.fhours[f.fhours.length - 1] * 3600e3, key = [Math.floor(Date.now() / 60e3), a, b, s.pics ? s.a + '-' + s.b + '-' + s.scan : ''].join();
  if (key === markKey) return;
  markKey = key;
  const box = document.getElementById('tlTicks'), at = (t) => clamp((t - a) / (b - a), 0, 1) * 100, now = at(Date.now());
  for (const e of box.querySelectorAll('.tl-past, .tl-now, .tl-nowlab, .tl-loop')) e.remove();
  const wide = box.clientWidth || 1, flip = now / 100 * wide > wide - 34;   // near the right end the word sits on the line's left
  box.insertAdjacentHTML('afterbegin', `<div class="tl-past" style="width:${now}%"></div>` + (now > 0 && now < 100 ? `<div class="tl-now" style="left:${now}%"></div><div class="tl-nowlab${flip ? ' flip' : ''}" style="left:${now}%">NOW</div>` : '') +
    (s.pics ? `<div class="tl-loop" style="left:${at(s.a)}%;width:${at(s.scan || s.b) - at(s.a)}%"></div>` : '') +
    (s.pics && s.scan && s.b > s.scan ? `<div class="tl-loop ahead" style="left:${at(s.scan)}%;width:${at(s.b) - at(s.scan)}%"></div>` : ''));
  const word = box.querySelector('.tl-nowlab'), r = word && word.getBoundingClientRect();   // an hour label under the word NOW steps aside
  for (const e of box.querySelectorAll('.tl-lab')) { const q = e.getBoundingClientRect(); e.classList.toggle('hush', !!r && q.right > r.left - 8 && q.left < r.right + 8); }
}
function wireTimeline() {
  const tl = document.getElementById('timeline');
  let dragging = false;
  const setFromX = (clientX) => {
    const f = primary(); if (!f) return;
    const rect = tl.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const h0 = f.fhours[0], hEnd = f.fhours[f.fhours.length - 1], n = nowAt(f);
    followNow = n !== null && Math.abs(x - n) * rect.width < 14;   // a finger's width from the NOW line lands on this minute
    if (followNow) setPlayhead(Date.now()); else ft = fhourToFt(f, h0 + x * (hEnd - h0));
    clearFx();
  };
  tl.addEventListener('pointerdown', (e) => { dragging = true; scrubbing = true; holdTill = 0; setFromX(e.clientX); tl.setPointerCapture(e.pointerId); });
  tl.addEventListener('pointermove', (e) => { if (dragging) setFromX(e.clientX); });
  tl.addEventListener('pointerup', () => { dragging = false; scrubbing = false; });
}
function updateTime() {
  const f = primary(); if (!f || !f.fhours) return;
  if (followNow && !playing && !scrubbing && f.cycleISO && nowAt(f) !== null && Math.abs(playheadMs() - Date.now()) > 30e3) setPlayhead(Date.now());
  markTimeline();
  const h0 = f.fhours[0], span = (f.fhours[f.fhours.length - 1] - h0) || 1;
  document.getElementById('tlHead').style.left = (((ftToFhour(f, ft) - h0) / span) * 100) + '%';
  const el = document.getElementById('tlTime'), nb = document.getElementById('nowBtn');
  if (f.cycleISO) {
    const d = validDate(f, ft), rel = fromNow(d.getTime() - Date.now());
    const cst = inCT(d, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
    const pst = inPT(d, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
    const html = `<b>${cst}</b> <span class="z2"><i class="sep">· </i>${pst}</span> <span class="rel ${rel.k}">${rel.s}</span>`;
    if (el.innerHTML !== html) el.innerHTML = html;
    if (nb) { nb.classList.toggle('away', rel.k !== 'now' && nowAt(f) !== null); nb.disabled = nowAt(f) === null; }
  } else {
    el.textContent = 'T+' + Math.round((ft / f.nFrames) * 24) + 'h';
  }
}
// A gradient bar + end labels for a scalar overlay (mirrors the ramp in ramps.js). Inline
// styles only, so no CSS dependency — the legend box is shared with the calm/jet + compare keys.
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
    const rg = pics.radar && pics.radar.slots.region, ready = rg && !rg.marks;      // NOAA's ready-made picture: its own colors, no shading
    const run = picAhead && pics.radar.slots.ahead && pics.radar.slots.ahead.run;
    el.innerHTML = run ? rampLegend(ready ? RAMP_CSS.noaa : RAMP_CSS.radar, '10', '75 dBZ') + ` <span class="fcst">forecast</span>` + dim(`HRRR ${run.slice(11, 13)}z · shaded = it doesn't reach`)
      : rampLegend(ready ? RAMP_CSS.noaa : RAMP_CSS.radar, '10', '75 dBZ') + (ready ? '' : dim("shaded = US radar can't see"));
    return;
  }
  if (overlay === 'vapor') { el.innerHTML = rampLegend('rgb(10,10,10),rgb(240,240,240)', 'dry', 'moist') + dim('none past 72°'); return; }
  if (overlay === 'clouds') { el.innerHTML = rampLegend('rgba(255,255,255,0),rgb(255,255,255)', 'warm', 'cold') + dim('infrared · none past 72° · cold ground shows faintly'); return; }
  if (!layers.length) { el.innerHTML = ''; return; }
  if (compare) {
    const key = { lower: 'rgba(120,190,255,.9)', upper: 'rgba(255,200,110,.95)' };
    if (models()) el.innerHTML = layers.map(L => `<span class="dot" style="background:${key[L.mode]}"></span>${L.model === 'euro' ? 'euro' : 'GFS'}`).join('') + dim(`${level === 'surface' ? 'surface' : lvlLabel(level)}${isobars ? ' · pale lines = both agree' : ''} · euro © ECMWF`);
    else el.innerHTML = layers.map(L => `<span class="dot" style="background:${key[L.mode] || key.lower}"></span>${L.level === 'surface' ? 'surface' : lvlLabel(L.level)}`).join('');
  } else {
    el.innerHTML = `<span class="dot calm"></span>calm<span class="dot mid"></span><span class="dot jet"></span>jet`;
  }
}
// Clears the CPU trail canvas AND, when the GPU engine is live, its trail texture — so a
// rotate/zoom/scrub doesn't smear old particle positions across the new projection.
function clearFx() { fxCtx.clearRect(0, 0, W, H); if (useGPU && gpuParticles) gpuParticles.clear(); }
/* ---- drag-to-rotate + click-to-read ---- */
// One finger (or the mouse) holds the place it grabbed: that spot stays under it. Two fingers
// zoom around the spot between them. A flick keeps going a moment. A tap reads, a double tap
// zooms in there, and the wheel zooms around the cursor.
let spin = null, spinAt = 0;                              // a flick, in degrees per millisecond
function turned() { syncGL(); viewMoved(); updateWindRegion(); clearFx(); baseDirty = true; isoDirty = true; }
// Turn the globe so the place g is under the screen point p (as near as the globe allows).
function holdPlace(g, p) {
  for (let i = 0; i < 2; i++) {
    const c = globe.invert(p.x, p.y);
    if (!c) return false;
    let dLon = g.lon - c.lon; if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
    if (i === 0) globe.rotate(0, clamp(g.lat - c.lat, -12, 12));      // latitude first; longitude is exact after it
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
  if (Math.hypot(spin.x, spin.y) * globe.R * D2R < 0.012) spin = null;   // under about a pixel every 80 ms: done
}
// Every touch belongs to what it landed on, for as long as it lasts: the map, or a menu. A touch that
// starts on a menu never moves the map, and Safari doesn't get to drag the whole page with it either.
const owners = new Map();                                 // finger -> 'map' | 'menu'
let showTouches = false;
const MENUS = '.layers-pop, .readout, .zoomctl, .topbar, .timebar, .controls, #notices', SCROLLS = '.layers-pop, .readout, .controls, #notices';
function wireTouches() {
  const dots = new Map();
  const dot = (e, gone) => {
    let d = dots.get(e.pointerId);
    if (gone || !showTouches) { if (d) { d.remove(); dots.delete(e.pointerId); } return; }
    if (!d) { d = document.createElement('div'); document.body.appendChild(d); dots.set(e.pointerId, d); }
    const who = owners.get(e.pointerId) || 'map';
    d.className = 'touch-dot ' + who; d.textContent = who;
    d.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
  };
  document.addEventListener('pointerdown', (e) => { owners.set(e.pointerId, e.target.closest && e.target.closest(MENUS) ? 'menu' : 'map'); dot(e); }, true);
  document.addEventListener('pointermove', (e) => { if (owners.has(e.pointerId)) dot(e); }, true);
  for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, (e) => { dot(e, true); setTimeout(() => owners.delete(e.pointerId), 0); }, true);
  // Only a menu that really has more to scroll may scroll, and only itself.
  document.addEventListener('touchmove', (e) => {
    const s = e.target.closest && e.target.closest(SCROLLS);
    if (!s || (s.scrollHeight <= s.clientHeight + 1 && s.scrollWidth <= s.clientWidth + 1)) { if (e.cancelable) e.preventDefault(); }
  }, { passive: false });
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
    const open = [...document.querySelectorAll('.layers-pop')].filter((m) => !m.hidden);
    if (open.length) { for (const m of open) m.hidden = true; owners.set(e.pointerId, 'menu'); return; }   // a touch that closes a menu does only that
    if (owners.get(e.pointerId) === 'menu') return;
    try { fxCanvas.setPointerCapture(e.pointerId); } catch (_) { /* a made-up pointer, in tests */ }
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
    if (!(grab && holdPlace(grab, p))) {                  // off the edge of the globe: just roll it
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
    if (live.size === 1) { take([...live.values()][0]); far = true; return; }       // one finger left: it carries on dragging
    if (live.size) return;
    const p = at(e);
    if (far) {
      if (real && speed && !calm && performance.now() - lastMove.t < 80 && Math.hypot(speed.x, speed.y) * globe.R * D2R > 0.15) {
        const px = Math.hypot(speed.x, speed.y) * globe.R * D2R, cap = Math.min(1, 0.9 / px);   // at most 0.9 px a millisecond, so it never runs away
        spin = { x: speed.x * cap, y: speed.y * cap }; spinAt = lastTs || performance.now();
      }
      return;
    }
    if (!real) return;
    clearTimeout(tapTimer);
    const now = performance.now();
    if (now - tapAt < 320 && tapP && Math.hypot(p.x - tapP.x, p.y - tapP.y) < 34) {  // double tap
      tapAt = 0;
      const g = globe.invert(p.x, p.y);
      setZoom(zoom * 1.8); if (g) holdPlace(g, p); turned();
      return;
    }
    tapAt = now; tapP = p;
    if (e.pointerType === 'mouse') readAt(p.x, p.y);
    else tapTimer = setTimeout(() => readAt(p.x, p.y), 330);                          // wait out a second tap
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
const windFrom = (u, v) => (270 - Math.atan2(v, u) * R2D + 360) % 360;   // meteorological "from" dir
const cToF = (c) => c * 9 / 5 + 32;
const msToMph = (ms) => ms * 2.2369363;
const hpaToInHg = (h) => h * 0.02952998;
const kmToMi = (km) => km * 0.6213712;
const fmtTemp = (t) => (t === undefined ? '' : `<b>${cToF(t).toFixed(0)} °F</b>`);
// Great-circle distance (km) + 8-point bearing from a point to a city.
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
  return { name: best.n, cc: best.c, km: bd };
}
// What a dot answers with: the closest of the read-out's own cities, every city name written on the globe,
// and a landmark when the dot is within 25 miles of it.
let named = [], namedKey = '';
function nearestPlace(lon, lat) {
  const key = cities.length + '/' + places.length;
  if (key !== namedKey) {
    const at = new Map(cities.map((c) => [c.n.toLowerCase(), c]));
    named = cities.concat(places.filter((p) => { const c = at.get(p.n.toLowerCase()); return !c || haversine(c.lat, c.lon, p.lat, p.lon) > 150; }));
    namedKey = key;
  }
  let best = null, bd = Infinity;
  for (const c of named) { const d = haversine(lat, lon, c.lat, c.lon); if (d < bd) { bd = d; best = c; } }
  for (const m of LANDMARKS) { const d = haversine(lat, lon, m.lat, m.lon); if (d < bd && d < 40) { bd = d; best = m; } }
  return best && { name: best.n, cc: best.c || '', km: bd, dir: compass(bearing(best.lat, best.lon, lat, lon)) };   // which way the dot is from the place
}
const whereFrom = (c) => { const mi = Math.round(kmToMi(c.km)); return mi < 3 ? 'at' : `${mi} mi ${c.dir} of`; };
function cityLine(lon, lat) {
  const c = nearestPlace(lon, lat);
  if (!c) return '';
  return `<div class="ro-city">${whereFrom(c)} <b>${esc(c.name)}</b>${c.cc ? ', ' + esc(c.cc) : ''}</div>`;
}
function readAt(px, py) {
  const geo = globe.invert(px, py);
  if (!geo || !layers.length) return closeRead();
  readGeo(geo);
}
// The read-out: a thin bar with the numbers that matter (tap it for the rest, tap again to shrink),
// and an X. A phone starts with the bar so the globe stays in view; whatever was picked last is kept.
let roSmall = window.matchMedia && matchMedia('(max-width: 640px), (max-height: 520px)').matches, roFt = -1, roAt = 0;
try { const k = localStorage.getItem('rgmeteo-read'); if (k) roSmall = k === 'small'; } catch (_) { /* private window: just forgets */ }
function shrinkRead(small) {
  roSmall = small;
  try { localStorage.setItem('rgmeteo-read', small ? 'small' : 'full'); } catch (_) { /* same */ }
  if (lastClickLon !== null) readGeo({ lon: lastClickLon, lat: lastClickLat });
}
function closeRead() {
  document.getElementById('readout').hidden = true;
  document.getElementById('stage').classList.remove('reading', 'full');
  lastClickLon = lastClickLat = skewTouch = null; isoDirty = true;
}
// While the clock moves, the numbers move with it.
function freshenRead() {
  if (lastClickLon === null || !layers.length || Math.abs(ft - roFt) < 0.04 || performance.now() - roAt < 350) return;
  readGeo({ lon: lastClickLon, lat: lastClickLat });
}
const mphFrom = (w) => `${msToMph(Math.hypot(w.u, w.v)).toFixed(0)} mph ${compass(windFrom(w.u, w.v))}`;
function readGeo(geo) {
  const panel = document.getElementById('readout'), was = panel.scrollTop;
  const loc = `${fmtLat(geo.lat)}, ${fmtLon(geo.lon)}`, near = nearestPlace(geo.lon, geo.lat);
  let sum, body;
  if (layers.length === 2 && models()) ({ sum, body } = modelsRead(geo, loc));
  else if (layers.length === 2) {
    const lo = layers[0].field.sample(geo.lon, geo.lat, ft);
    const up = layers[1].field.sample(geo.lon, geo.lat, ft);
    const su = up.u - lo.u, sv = up.v - lo.v;               // shear vector = upper − surface
    const sh = Math.hypot(su, sv);
    sum = `<b>${mphFrom(lo)}</b> under <b>${mphFrom(up)}</b> <span class="dim">shear ${msToMph(sh).toFixed(0)}</span>`;
    body =
      `<div class="ro-h">${loc} · ${lvlLabel(layers[0].level)} and ${lvlLabel(layers[1].level)}</div>` +
      cityLine(geo.lon, geo.lat) +
      row(lvlLabel(layers[0].level), lo, 'rgba(120,190,255,.95)', 'lower') +
      row(lvlLabel(layers[1].level), up, 'rgba(255,200,110,.98)', 'upper') +
      `<div class="ro-row shear"><span>shear</span><b>${msToMph(sh).toFixed(0)} mph</b> <span class="dim">${compass(windFrom(su, sv))} · Δ(upper−lower)</span></div>` +
      `<div class="ro-hint">tap a row to highlight that flow on the globe</div>`;
  } else {
    const w = layers[0].field.sample(geo.lon, geo.lat, ft);
    const spd = Math.hypot(w.u, w.v);
    const tend = mslpTendency3h(layers[0].field, geo.lon, geo.lat);
    const tendSpan = (tend !== null && Math.abs(tend) >= 0.3)
      ? ` <span class="dim" style="color:${tend > 0 ? 'rgba(150,200,255,.95)' : 'rgba(255,170,120,.98)'}">${tend > 0 ? '↑' : '↓'}${Math.abs(tend).toFixed(1)} mb/3h</span>` : '';
    sum = `<b>${msToMph(spd) < 0.5 ? 'calm' : `${compass(windFrom(w.u, w.v))} wind ${msToMph(spd).toFixed(0)} mph`}</b>${w.t !== undefined ? ` <b>${cToF(w.t).toFixed(0)}°F</b>` : ''} <span class="dim">${near ? `${whereFrom(near)} ${esc(near.name)}` : loc}</span>`;
    body =
      `<div class="ro-h">${loc} · ${lvlLabel(layers[0].level)}${layers[0].model === 'euro' ? ', euro' : ''}</div>` +
      cityLine(geo.lon, geo.lat) +
      (w.t !== undefined ? `<div class="ro-row"><span>temp</span>${fmtTemp(w.t)}</div>` : '') +
      (w.rh !== undefined ? `<div class="ro-row"><span>humidity</span><b>${Math.round(w.rh)} %</b></div>` : '') +
      (w.mslp !== undefined ? `<div class="ro-row"><span>pressure</span><b>${hpaToInHg(w.mslp).toFixed(2)} inHg</b>${tendSpan}</div>` : '') +
      `<div class="ro-row"><span>wind</span><b>${msToMph(spd).toFixed(0)} mph</b> <span class="dim"><span class="fr">from </span>${compass(windFrom(w.u, w.v))}</span></div>`;
  }
  panel.classList.toggle('small', roSmall); panel.classList.toggle('hodo-on', !roSmall && colView !== 'height');
  panel.innerHTML =
    `<div class="ro-bar"><button class="ro-sum" aria-expanded="${!roSmall}" aria-label="${roSmall ? 'Show everything' : 'Shrink'}"><span class="ro-line">${sum}</span><span class="ro-chev">${roSmall ? '▴' : '▾'}</span></button>` +
    `<button class="ro-x" aria-label="Close">✕</button></div>` +
    (roSmall ? '' : `<div class="ro-body">${body}<div id="vpSlot"></div></div>`);
  panel.hidden = false;
  document.getElementById('stage').classList.add('reading'); document.getElementById('stage').classList.toggle('full', !roSmall);
  applyHighlightClasses();
  if (lastClickLon !== geo.lon || lastClickLat !== geo.lat) { isoDirty = true; skewTouch = null; }          // the ring moves to the new spot
  lastClickLon = geo.lon; lastClickLat = geo.lat; roFt = ft; roAt = performance.now();
  if (roSmall) return;                                    // the bar doesn't need the rest of the column, so it doesn't load it
  const fill = () => { const slot = document.getElementById('vpSlot'); if (slot) slot.innerHTML = columnPanel(geo.lon, geo.lat); };
  const need = columnNeeds();
  if (need.every((k) => columns.get(k) && columns.get(k).frame)) { fill(); panel.scrollTop = was; return; }
  fill();
  loadColumns(need).then(() => { if (lastClickLon === geo.lon && lastClickLat === geo.lat && !roSmall) fill(); });
}
// GFS and the euro at one point, one level, one time: each one's own numbers, and how far apart they are.
function modelsRead(geo, loc) {
  const [A, B] = layers, a = A.field.sample(geo.lon, geo.lat, ft), at = ftOf(B), hz = (L) => `${L.field.cycleISO.slice(11, 13)}z`;
  const head = `<div class="ro-h">${loc} · ${lvlLabel(A.level)}</div>` + cityLine(geo.lon, geo.lat) + row(`GFS <span class="dim">${hz(A)}</span>`, a, `rgba(${MODEL_RGB.lower},.95)`, 'lower');
  if (at === null) return { sum: `<b>${mphFrom(a)}</b> <span class="dim">GFS</span>`, body: head + `<div class="ro-note">The euro's ${hz(B)} run doesn't reach this hour.</div>` };
  const b = B.field.sample(geo.lon, geo.lat, at), off = msToMph(Math.hypot(b.u - a.u, b.v - a.v));
  const cell = (x, m) => `<b style="color:rgba(${MODEL_RGB[m]},.98)">${x}</b>`, line = (name, p, q, d) => `<div class="ro-row mdl"><span>${name}</span>${cell(p, 'lower')} ${cell(q, 'upper')} <span class="dim">${d}</span></div>`;
  const sign = (x, n, unit) => (Math.abs(x) < 0.5 * Math.pow(10, -n) ? 'same' : `euro ${x > 0 ? '+' : '−'}${Math.abs(x).toFixed(n)}${unit}`);
  let more = '';
  if (a.t !== undefined && b.t !== undefined) more += line('temp', cToF(a.t).toFixed(0) + '°F', cToF(b.t).toFixed(0) + '°F', sign(Math.round(cToF(b.t)) - Math.round(cToF(a.t)), 0, '°'));
  if (A.level === 'surface' && a.mslp !== undefined && b.mslp !== undefined) more += line('pressure', hpaToInHg(a.mslp).toFixed(2), hpaToInHg(b.mslp).toFixed(2), sign(hpaToInHg(b.mslp) - hpaToInHg(a.mslp), 2, ' inHg'));
  if (A.level !== 'surface' && a.hgt !== undefined && b.hgt !== undefined) more += line('height', feet(mToFt(a.hgt)).replace(' ft', ''), feet(mToFt(b.hgt)), sign(Math.round(mToFt(b.hgt) / 10) * 10 - Math.round(mToFt(a.hgt) / 10) * 10, 0, ' ft'));
  return {
    sum: `<span class="dim">GFS</span> <b>${mphFrom(a)}</b> <span class="dim">euro</span> <b>${mphFrom(b)}</b>`,
    body: head + row(`euro <span class="dim">${hz(B)}</span>`, b, `rgba(${MODEL_RGB.upper},.98)`, 'upper') +
      `<div class="ro-row shear"><span>apart</span><b>${off.toFixed(0)} mph</b> <span class="dim">between the two winds</span></div>` + more +
      `<div class="ro-hint">tap a row to highlight that flow on the globe</div>`,
  };
}
// A ring where the point is.
function drawPin() {
  const q = globe.project(lastClickLon, lastClickLat);
  if (!q.visible) return;
  for (const [w, c] of [[4.5, 'rgba(4,10,16,.85)'], [2, 'rgba(255,255,255,.96)']]) {
    isoCtx.beginPath(); isoCtx.arc(q.x, q.y, 8, 0, 2 * Math.PI);
    isoCtx.lineWidth = w; isoCtx.strokeStyle = c; isoCtx.stroke();
  }
  isoCtx.beginPath(); isoCtx.arc(q.x, q.y, 2, 0, 2 * Math.PI); isoCtx.fillStyle = 'rgba(255,255,255,.96)'; isoCtx.fill();
}
// The column of air at a point: every level's wind, temperature and real height, from one small file
// per 3 forecast hours (6 past hour 48). Only the two around the playhead are loaded.
const colSpan = (h) => { const step = h < 48 - 1e-6 ? 3 : 6, a = Math.min(120, Math.floor(h / step + 1e-6) * step); return { a, b: Math.min(120, a + step), step }; };
const columns = new Map();                                // 'kind:run:hour' -> { frame } | { why } | { busy }
const runOf = () => { const pf = primary(); return pf && layers[0].model !== 'euro' && pf.cycleISO ? pf.cycleISO.replace(/\D/g, '').slice(0, 10) : ''; };
function columnNeeds() {
  const pf = primary(); if (!pf || !runOf()) return [];
  const h = ftToFhour(pf, ft), { a, b } = colSpan(h), run = runOf();
  const hrs = h - a < 1e-3 || a === b ? [a] : [a, b], of = (kind, l) => l.filter((x, i) => l.indexOf(x) === i).map((x) => `${kind}:${run}:${x}`);
  return of('column', hrs.concat(0)).concat(colView === 'skew' ? of('sounding', hrs) : []);   // hour 0 carries the ground's height
}
async function loadColumns(need) {
  await Promise.all(need.map(async (k) => {
    const have = columns.get(k);
    if (have && (have.frame || have.busy)) return have.busy;
    const [kind, run, h] = k.split(':');
    const e = {}; columns.set(k, e);
    e.busy = RG_API.column(run, Number(h), kind).then((frame) => { e.frame = frame; }, (x) => { e.why = x.message; }).finally(() => { e.busy = null; });
    await e.busy;
    for (const old of columns.keys()) { if (columns.size <= 10) break; if (!need.includes(old) && !old.endsWith(':0')) columns.delete(old); }
  }));
}
const mToFt = (m) => m * 3.28084;
const feet = (x) => (Math.round(x / 10) * 10).toLocaleString('en-US') + ' ft';
const COL = [['200', 'rgba(255,150,120,.98)'], ['250', 'rgba(255,200,110,.98)'], ['300', 'rgba(245,215,130,.98)'], ['400', 'rgba(225,225,150,.98)'], ['500', 'rgba(200,230,160,.98)'], ['700', 'rgba(165,225,195,.98)'], ['850', 'rgba(160,210,255,.98)'], ['925', 'rgba(135,190,250,.98)'], ['sfc', 'rgba(110,170,245,.98)']];
// Rows top to bottom: { key, lab, color, at (feet), u, v, mph, from, t, under }. null while it's loading; a string when it can't.
function columnAt(lon, lat) {
  const pf = primary(); if (!pf) return null;
  const need = columnNeeds(), run = runOf(), got = need.map((k) => columns.get(k));
  const why = got.find((g) => g && g.why); if (why) return why.why;
  if (got.some((g) => !g || !g.frame)) return null;
  const h = ftToFhour(pf, ft), { a, b, step } = colSpan(h), A = columns.get(`column:${run}:${a}`).frame, e = columns.get(`column:${run}:${b}`);
  const B = h - a < 1e-3 || !e || !e.frame ? A : e.frame, t = B === A ? 0 : (h - a) / step, G = columns.get(`column:${run}:0`).frame;
  const L = ((lon % 360) + 360) % 360, x0 = Math.floor(L), x1 = (x0 + 1) % 360, fx = L - x0, yy = 90 - lat, y0 = Math.min(179, Math.floor(yy)), fy = yy - y0;
  const one = (p) => { const r0 = y0 * 360, r1 = r0 + 360; return (p[r0 + x0] * (1 - fx) + p[r0 + x1] * fx) * (1 - fy) + (p[r1 + x0] * (1 - fx) + p[r1 + x1] * fx) * fy; };
  const val = (k) => one(A[k]) * (1 - t) + one(B[k]) * t;
  if (colView === 'skew') skewAir = soundingAt(run, a, b, t, one);
  const ground = G['e:sfc'] ? Math.max(0, mToFt(one(G['e:sfc']))) : 0;
  return COL.map(([key, color]) => {
    let u = val('u:' + key), v = val('v:' + key), tc = val('t:' + key);
    const shown = layers.find((x) => x.model !== 'euro' && x.level === (key === 'sfc' ? 'surface' : key + 'hPa'));
    if (shown) { const w = shown.field.sample(lon, lat, ft); u = w.u; v = w.v; if (w.t !== undefined) tc = w.t; }      // what's on the globe and what's in the chart are one number
    const at = key === 'sfc' ? ground : mToFt(val('h:' + key));
    return { key, color, lab: key === 'sfc' ? 'ground' : key + ' mb', at, u, v, t: tc, mph: msToMph(Math.hypot(u, v)), from: windFrom(u, v), under: key !== 'sfc' && at < ground - 30, ground };
  });
}
let colView = 'height', pair = ['sfc', '500'], skewAir = null, skewTouch = null;
try { const k = localStorage.getItem('rgmeteo-column'); if (k === 'hodo' || k === 'skew') colView = k; } catch (_) { /* private window */ }
function columnPanel(lon, lat) {
  if (primary() && !runOf()) return "<div class=\"vp\"><div class=\"ro-note\">The charts here are GFS's, and GFS isn't fetching right now.</div></div>";
  const rows = columnAt(lon, lat);
  const tabs = `${models() ? '<div class="vp-h">these charts are GFS</div>' : ''}<div class="vp-tabs"><button class="vp-tab${colView === 'height' ? ' on' : ''}" data-col="height">Wind by height</button><button class="vp-tab${colView === 'hodo' ? ' on' : ''}" data-col="hodo">Hodograph</button><button class="vp-tab${colView === 'skew' ? ' on' : ''}" data-col="skew">Skew-T</button></div>`;
  if (rows === null) return `<div class="vp">${tabs}<div class="ro-note">Loading the column…</div></div>`;
  if (typeof rows === 'string') return `<div class="vp">${tabs}<div class="vp-miss">The column isn't fetching. ${esc(rows)} <button class="ctl" data-col="again">Try again</button></div></div>`;
  return `<div class="vp">${tabs}${colView === 'hodo' ? hodograph(rows) : colView === 'skew' ? skewPanel(rows) : heightChart(rows)}</div>`;
}
// The air at a point for the Skew-T, ground up: { p, t, td }.
function soundingAt(run, a, b, t, one) {
  const A = columns.get(`sounding:${run}:${a}`).frame, e = columns.get(`sounding:${run}:${b}`), B = t && e && e.frame ? e.frame : A, q = B === A ? 0 : t;
  const val = (k) => one(A[k]) * (1 - q) + one(B[k]) * q, ps = val('p:sfc'), air = [{ p: ps, t: val('t:sfc'), td: Math.min(val('t:sfc'), val('d:sfc')) }];
  for (const p of [1000, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 150]) {
    if (p > ps - 3) continue;                               // under the ground here
    const tc = val('t:' + p);
    air.push({ p, t: tc, td: Math.min(tc, rgSkew.dewFrom(tc, val('r:' + p))) });
  }
  return air;
}
// Feet for any pressure, from the real heights of the levels on both sides of it.
function feetAt(rows, p) {
  const l = rows.filter((r) => r.key !== 'sfc' && !r.under).map((r) => [Number(r.key), r.at]).concat([[skewAir[0].p, rows[rows.length - 1].at]]).sort((x, z) => z[0] - x[0]);
  let i = 1; while (i < l.length - 1 && l[i][0] > p) i++;
  const [p0, h0] = l[i - 1], [p1, h1] = l[i];
  return h0 + (h1 - h0) * Math.log(p0 / p) / Math.log(p0 / p1);
}
function skewPanel(rows) {
  if (!skewAir || skewAir.length < 4) return '<div class="ro-note">Loading the column…</div>';
  const s = rgSkew.lift(skewAir), marks = rows.filter((r) => !r.under).reverse().map((r) => ({ p: r.key === 'sfc' ? skewAir[0].p : Number(r.key), ft: r.at, u: r.u, v: r.v, color: r.color }));
  const ft2 = (p) => feet(Math.max(0, feetAt(rows, p))), F2 = (c) => rgSkew.f(c).toFixed(0) + '°F';
  let say;
  if (skewTouch && skewTouch <= skewAir[0].p) {
    const r = s.rows.reduce((x, z) => (Math.abs(z.p - skewTouch) < Math.abs(x.p - skewTouch) ? z : x));
    say = `<div><b>${r.p.toFixed(0)} mb</b> <span class="dim">${ft2(r.p)}</span></div><div><b class="sk-ct">${F2(r.t)}</b> <span class="dim">dew point</span> <b class="sk-cd">${F2(r.td)}</b> <span class="dim">lifted air</span> <b>${F2(r.tp)}</b></div>`;
  } else {
    say = `<div><span class="dim">ground</span> <b class="sk-ct">${F2(skewAir[0].t)}</b> <span class="dim">dew point</span> <b class="sk-cd">${F2(skewAir[0].td)}</b></div>` +
      `<div><span class="dim">cloud base</span> <b>${ft2(s.lcl)}</b>${s.lfc ? ` <span class="dim">free rise</span> <b>${ft2(s.lfc)}</b> <span class="dim">top</span> <b>${ft2(s.el)}</b>` : ''}</div>` +
      `<div><span class="dim">CAPE</span> <b class="sk-ce">${s.cape.toLocaleString('en-US')}</b> <span class="dim">CIN</span> <b class="sk-ci">${s.cin}</b> <span class="dim">J/kg, bottom 25 mb lifted</span></div>`;
  }
  return `<div class="hodo-say">${say}</div>${rgSkew.draw(s, marks, skewTouch)}<div class="ro-hint">drag on the chart to read any height · red is temperature, green is dew point, dashed is the air if it's lifted</div>`;
}
// Drawn to scale: up the side is feet above sea level, and each level sits where it really is here,
// right now. A level that's under the ground here isn't real air, so it's marked and gets no wind.
function heightChart(rows) {
  const TOP = 42000, H = 206, y = (x) => 198 - x / TOP * 186, ground = rows[0].ground;
  let g = '', bands = '', words = '';                     // the lines and dots, then a band behind each row of words, then the words and arrows
  for (let k = 0; k <= 40; k += 10) g += `<line x1="34" x2="318" y1="${y(k * 1000)}" y2="${y(k * 1000)}" class="vp-grid"/><text x="30" y="${y(k * 1000) + 3}" class="vp-ax" text-anchor="end">${k ? k + 'k' : '0'}</text>`;
  if (ground > 250) g += `<rect x="34" width="284" y="${y(ground).toFixed(1)}" height="${(y(0) - y(ground)).toFixed(1)}" class="vp-dirt"/>`;
  let floor = H;                                            // keep the words from landing on each other; the dot stays at its true height
  for (const r of rows.slice().reverse()) { r.ty = Math.min(y(r.at) - 3, floor - 1); floor = r.ty - 12.5; }
  for (const r of rows) {
    const yy = y(r.at).toFixed(1), ty = r.ty.toFixed(1);
    g += `<line x1="38" x2="318" y1="${yy}" y2="${yy}" stroke="${r.color}" stroke-width="1" opacity=".4"/><circle cx="42" cy="${yy}" r="3.2" fill="${r.color}"/>`;
    bands += `<rect x="48" y="${(r.ty - 9.2).toFixed(1)}" width="272" height="10.8" class="vp-band"/>`;
    words += `<text x="52" y="${ty}" class="vp-t"><tspan class="vp-b">${r.lab}</tspan><tspan class="vp-d" dx="5">${r.under ? '' : feet(r.at)}</tspan></text>`;
    if (r.under) { words += `<text x="318" y="${ty}" class="vp-t vp-off" text-anchor="end">below the ground here</text>`; continue; }
    const len = Math.max(6, Math.min(18, 5 + r.mph * 0.12));
    words += `<g transform="translate(180 ${(r.ty - 4).toFixed(1)}) rotate(${((r.from + 180) % 360).toFixed(0)})" stroke="${r.color}" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M0 ${len / 2} V${-len / 2} M-3 ${-len / 2 + 4} L0 ${-len / 2} L3 ${-len / 2 + 4}"/></g>`;
    words += `<text x="198" y="${ty}" class="vp-t"><tspan class="vp-b">${r.mph.toFixed(0)}</tspan><tspan class="vp-d" dx="4">mph ${compass(r.from)}</tspan></text><text x="318" y="${ty}" class="vp-t vp-d" text-anchor="end">${cToF(r.t).toFixed(0)}°F</text>`;
  }
  return `<div class="vp-h">feet above sea level</div><svg class="vp-svg" viewBox="0 0 322 ${H}" role="img" aria-label="Wind at each pressure level, drawn at its real height">${g}${bands}${words}</svg>`;   // a band is the panel's own color: where levels crowd, a neighbor's line stops at the words and shows again past them
}
// The hodograph: every level's wind from the middle of one circle, pointing the way the air is going,
// joined bottom to top. The line between two dots is the shear between those two levels.
function hodograph(rows) {
  const live = rows.filter((r) => !r.under).reverse();      // bottom to top
  if (!live.some((r) => r.key === pair[0])) pair[0] = live[0].key;
  if (!live.some((r) => r.key === pair[1]) || pair[0] === pair[1]) pair[1] = live.find((r) => r.key !== pair[0] && r.key === '500') ? '500' : live[live.length - 1].key;
  // Sized to the wind that's there: the middle of the circles and every dot, with a little room.
  const px = live.map((r) => msToMph(r.u)), py = live.map((r) => msToMph(r.v)), lo = (l) => Math.min(0, ...l), hi = (l) => Math.max(0, ...l);
  const span = Math.max(24, hi(px) - lo(px), hi(py) - lo(py)) * 1.3, S = 300, k = S / span, mx = (hi(px) + lo(px)) / 2, my = (hi(py) + lo(py)) / 2;
  const X0 = S / 2 - mx * k, Y0 = S / 2 + my * k, X = (r) => X0 + msToMph(r.u) * k, Y = (r) => Y0 - msToMph(r.v) * k;
  const step = [5, 10, 20, 25, 50].find((x) => span / x <= 7) || 100;
  let g = `<line x1="${X0.toFixed(1)}" x2="${X0.toFixed(1)}" y1="0" y2="${S}" class="vp-grid"/><line x1="0" x2="${S}" y1="${Y0.toFixed(1)}" y2="${Y0.toFixed(1)}" class="vp-grid"/>`;
  const room = [['E', S - X0, 1, 0], ['W', X0, -1, 0], ['N', Y0, 0, -1], ['S', S - Y0, 0, 1]].sort((p, q) => q[1] - p[1])[0];   // ring numbers go along the longest arm
  for (let i = 1; i * step * k < S * 1.2; i++) {
    const r = i * step * k;
    g += `<circle cx="${X0.toFixed(1)}" cy="${Y0.toFixed(1)}" r="${r.toFixed(1)}" fill="none" class="vp-grid"/>`;
    if (r < room[1] - 14) g += `<text x="${(X0 + room[2] * r + (room[2] ? -2 : 4)).toFixed(1)}" y="${(Y0 + room[3] * r + (room[2] ? 11 : 4)).toFixed(1)}" class="vp-ax" text-anchor="${room[2] ? 'end' : 'start'}">${i * step}</text>`;
  }
  if (Y0 > 20) g += `<text x="${X0.toFixed(1)}" y="10" class="vp-ax" text-anchor="middle">N</text>`;
  if (S - Y0 > 20) g += `<text x="${X0.toFixed(1)}" y="${S - 3}" class="vp-ax" text-anchor="middle">S</text>`;
  if (S - X0 > 20) g += `<text x="${S - 3}" y="${(Y0 - 4).toFixed(1)}" class="vp-ax" text-anchor="end">E</text>`;
  if (X0 > 20) g += `<text x="3" y="${(Y0 - 4).toFixed(1)}" class="vp-ax">W</text>`;
  g += `<polyline points="${live.map((r) => X(r).toFixed(1) + ',' + Y(r).toFixed(1)).join(' ')}" fill="none" stroke="rgba(160,190,210,.55)" stroke-width="1.5"/>`;
  const a = live.find((r) => r.key === pair[0]), b = live.find((r) => r.key === pair[1]);
  g += `<line x1="${X(a).toFixed(1)}" y1="${Y(a).toFixed(1)}" x2="${X(b).toFixed(1)}" y2="${Y(b).toFixed(1)}" stroke="var(--jet)" stroke-width="2.4" stroke-dasharray="5 4"/>`;
  // Labels: the first free spot around each dot, with a thin line back to it when it had to move out.
  const put = live.map((r) => [X(r) - 7, Y(r) - 7, X(r) + 7, Y(r) + 7]), hits = (q) => put.some((p) => q[0] < p[2] && q[2] > p[0] && q[1] < p[3] && q[3] > p[1]);
  for (const r of live) {
    const x = X(r), y = Y(r), on = r === a || r === b, word = r.key === 'sfc' ? 'ground' : r.key, w = word.length * 6.4 + 2;
    let best = null;
    for (const d of [13, 22, 32, 44, 58]) {
      for (let n = 0; n < 12 && !best; n++) {
        const t = (n % 2 ? -1 : 1) * Math.ceil(n / 2) * Math.PI / 6, lx = x + Math.cos(t) * d + (Math.cos(t) < -0.3 ? -w : Math.cos(t) > 0.3 ? 0 : -w / 2), ly = y + Math.sin(t) * d + 4, q = [lx - 1, ly - 10, lx + w, ly + 3];
        if (q[0] > 1 && q[2] < S - 1 && q[1] > 1 && q[3] < S - 1 && !hits(q)) best = { lx, ly, d, q };
      }
      if (best) break;
    }
    if (!best) best = { lx: x + 9, ly: y + 4, d: 0, q: [x + 8, y - 6, x + 9 + w, y + 7] };
    put.push(best.q);
    if (best.d > 20) g += `<line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${(best.lx + w / 2).toFixed(1)}" y2="${(best.ly - 4).toFixed(1)}" stroke="${r.color}" stroke-width=".7" opacity=".5"/>`;
    g += `<g class="hodo-dot" data-key="${r.key}" role="button" tabindex="0" aria-label="${r.lab}, ${r.mph.toFixed(0)} miles an hour"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="15" fill="transparent"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${on ? 6 : 4}" fill="${r.color}" stroke="${on ? '#fff' : 'rgba(4,10,16,.8)'}" stroke-width="${on ? 2 : 1}"/><text x="${best.lx.toFixed(1)}" y="${best.ly.toFixed(1)}" class="vp-t${on ? ' vp-b' : ''}">${word}</text></g>`;
  }
  const su = b.u - a.u, sv = b.v - a.v, sh = msToMph(Math.hypot(su, sv)), deep = Math.abs(b.at - a.at);
  const name = (r) => `<b style="color:${r.color}">${r.lab}</b> <span class="dim">${feet(r.at)}, ${r.mph.toFixed(0)} mph ${compass(r.from)}</span>`;
  return `<div class="hodo-say"><div>${name(a)}</div><div>${name(b)}</div><div class="hodo-sh">shear <b>${sh.toFixed(0)} mph</b> <span class="dim">from ${compass(windFrom(su, sv))}, across ${feet(deep)}</span></div></div>` +
    `<svg class="vp-svg hodo" viewBox="0 0 ${S} ${S}" role="img" aria-label="Hodograph: the wind at every level from one point">${g}</svg><div class="ro-hint">rings are mph, toward where the air is going · tap any dot to change the two levels</div>`;
}
function row(label, w, color, mode) {
  const spd = Math.hypot(w.u, w.v);
  const temp = w.t !== undefined ? ` <span class="dim">· ${cToF(w.t).toFixed(0)}°F</span>` : '';
  return `<div class="ro-row cmp" data-mode="${mode}" title="Highlight this flow on the globe">` +
         `<span><i class="swatch" style="background:${color}"></i>${label}</span>` +
         `<b style="color:${color}">${msToMph(spd).toFixed(0)} mph</b> <span class="dim">from ${compass(windFrom(w.u, w.v))}</span>${temp}</div>`;
}
function setHighlight(mode) {
  highlightMode = highlightMode === mode ? null : mode;   // tapping the active row clears it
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
  if (!RG_API.station) { document.getElementById('station').hidden = true; return; }   // a copy with no station says nothing about one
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
