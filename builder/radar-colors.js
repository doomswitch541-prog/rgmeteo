/* rgmeteo — radar colors, one set for scans and forecasts alike, so a storm looks the same on both sides
 * of now.
 *   index 0 = nobody can see here, 1 = looked and there's nothing, 2..255 = DMIN..DMAX dBZ */
const lerpStops = (stops, x) => {
  if (x <= stops[0][0]) return stops[0].slice(1);
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (x <= b[0]) { const t = (x - a[0]) / (b[0] - a[0]); return [1, 2, 3, 4].map((k) => a[k] + (b[k] - a[k]) * t); }
  }
  return stops[stops.length - 1].slice(1);
};
// dBZ -> color. Light rain starts faint at 8 dBZ; same family as RainViewer's "universal
// blue" so the two radars match where they meet, and it stands off the green land.
const DBZ = [
  [8, 130, 205, 225, 0], [13, 120, 205, 230, 150], [18, 60, 170, 210, 205], [24, 20, 130, 185, 225],
  [30, 10, 95, 150, 235], [34, 120, 190, 60, 240], [38, 255, 225, 40, 245], [43, 255, 170, 20, 250],
  [48, 255, 105, 20, 255], [53, 235, 30, 25, 255], [58, 170, 0, 20, 255], [64, 235, 70, 220, 255],
  [70, 255, 160, 255, 255], [75, 255, 255, 255, 255],
];
// The colors in NOAA's ready-made radar picture (what a phone gets on GitHub), read off it against the same
// scan's own numbers, up to 53 dBZ. Past that there was nothing to read, so the top follows the page's own legend.
const NOAA = [
  [8, 80, 104, 163, 255], [10, 67, 94, 159, 255], [12.5, 80, 132, 182, 255], [15, 94, 174, 206, 255], [17, 88, 192, 186, 255], [20, 79, 213, 155, 255],
  [22, 55, 214, 105, 255], [23.5, 17, 214, 25, 255], [25, 13, 196, 19, 255], [28, 12, 160, 17, 255], [30, 11, 128, 14, 255], [33, 9, 94, 9, 255],
  [35, 58, 120, 7, 255], [37, 157, 173, 4, 255], [39, 255, 226, 0, 255], [41, 255, 190, 0, 255], [43, 255, 140, 0, 255], [45, 255, 85, 0, 255],
  [48, 255, 6, 0, 255], [53, 216, 0, 0, 255], [58, 160, 0, 20, 255], [64, 230, 60, 220, 255], [75, 255, 255, 255, 255],
];
const DMIN = 8, DMAX = 75;                                  // index 2..255 spans this
const palette = (stops) => {
  const p = [[0, 0, 0, 0], [0, 0, 0, 1]];                   // 0 = can't see, 1 = looked, nothing
  for (let i = 2; i < 256; i++) {
    const c = lerpStops(stops, DMIN + (i - 2) / 253 * (DMAX - DMIN)).map(Math.round);
    c[3] = Math.max(2, c[3]);
    p.push(c);
  }
  return p;
};
const PALETTE = palette(DBZ), NOAA_PALETTE = palette(NOAA);
const indexOf = (dbz) => (dbz < DMIN ? 1 : Math.min(255, 2 + Math.round((dbz - DMIN) / (DMAX - DMIN) * 253)));
module.exports = { DMIN, DMAX, PALETTE, NOAA_PALETTE, indexOf };
