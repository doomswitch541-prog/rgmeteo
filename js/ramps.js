function rampLookup(stops, x) {
  if (x <= stops[0][0]) return stops[0].slice(1);
  const last = stops[stops.length - 1];
  if (x >= last[0]) return last.slice(1);
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (x <= b[0]) {
      const t = (x - a[0]) / (b[0] - a[0]);
      return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t, a[4] + (b[4] - a[4]) * t];
    }
  }
  return last.slice(1);
}
const TEMP_STOPS = [
  [-40, 28, 20, 70, 255], [-25, 40, 60, 160, 255], [-10, 40, 140, 210, 255], [0, 90, 200, 210, 255],
  [8, 90, 200, 120, 255], [16, 180, 220, 70, 255], [24, 245, 210, 60, 255], [32, 240, 130, 40, 255],
  [40, 210, 50, 40, 255], [50, 150, 20, 30, 255],
];
const CAPE_STOPS = [
  [0, 60, 120, 60, 0], [250, 70, 150, 70, 90], [750, 150, 210, 70, 150], [1500, 240, 220, 70, 195],
  [2500, 240, 150, 45, 220], [3500, 225, 60, 45, 235], [4500, 220, 70, 190, 245],
];
const WIND_STOPS = [
  [0, 40, 90, 150, 0], [5, 60, 140, 200, 70], [12, 70, 200, 190, 130], [20, 150, 220, 90, 170],
  [30, 245, 215, 70, 200], [42, 240, 130, 45, 225], [55, 225, 60, 55, 240], [70, 250, 245, 255, 255],
];
window.rgRamps = {
  temp: (c) => rampLookup(TEMP_STOPS, c),
  cape: (j) => rampLookup(CAPE_STOPS, j),
  wind: (ms) => rampLookup(WIND_STOPS, ms),
};
