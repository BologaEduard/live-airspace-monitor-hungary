// Altitude bands shared by the coloured trails and the traffic statistics.
export const ALTITUDE_BANDS = ['<1000', '1000-3000', '3000-6000', '6000-9000', '>=9000'];
export const BAND_LABELS = {
  '<1000': 'Below 1,000 m', '1000-3000': '1,000–3,000 m', '3000-6000': '3,000–6,000 m',
  '6000-9000': '6,000–9,000 m', '>=9000': '9,000 m and above', unknown: 'Altitude missing',
};
// One blue ramp per theme, low → high, validated with the dataviz palette checks (ordinal).
export const BAND_SHORT = {
  '<1000': '< 1 km', '1000-3000': '1–3 km', '3000-6000': '3–6 km', '6000-9000': '6–9 km', '>=9000': '≥ 9 km', unknown: 'Missing',
};
export const BAND_COLOURS = {
  light: ['#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'],
  dark: ['#257de0', '#519ced', '#84b9f3', '#b6d5f8', '#eef6ff'],
};
export const UNKNOWN_COLOUR = { light: '#7d8a93', dark: '#93a1aa' };

/** Band for a barometric altitude in metres; missing stays 'unknown', never a low band. */
export function altitudeBand(alt) {
  if (!Number.isFinite(alt)) return 'unknown';
  if (alt < 1000) return '<1000';
  if (alt < 3000) return '1000-3000';
  if (alt < 6000) return '3000-6000';
  if (alt < 9000) return '6000-9000';
  return '>=9000';
}
