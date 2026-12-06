// Causal traffic density: positions from one poll per minute up to the current frame, never later.
const point = (plane, t) => ({ type: 'Feature', properties: { t }, geometry: { type: 'Point', coordinates: [plane.longitude, plane.latitude] } });

function framePoints(frame) {
  return frame.aircraft.filter((plane) => !plane.position_stale && Number.isFinite(plane.longitude) && Number.isFinite(plane.latitude)).map((plane) => point(plane, frame.time));
}

/** The first frame of each UTC minute, from frame 0 up to `index` (non-stale positions only). */
export function densityPoints(frames, index) {
  const features = [];
  let minute = null;
  for (let i = 0; i <= index && i < frames.length; i += 1) {
    const m = Math.floor(frames[i].time / 60);
    if (m !== minute) { minute = m; features.push(...framePoints(frames[i])); }
  }
  return { type: 'FeatureCollection', features };
}

/** First index in a time-ordered list whose time is greater than `t`. */
function after(items, t, timeOf) {
  let lo = 0, hi = items.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (timeOf(items[mid]) <= t) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * Cache per dataset, keyed by frame time (not index), so a live window that drops old frames
 * keeps growing. Moving back cuts the time-ordered points at the current frame time: nothing
 * later is ever shown. The same collection is returned while the visible points do not change.
 */
export function createDensityCache() {
  let data = null, lastTime = -Infinity, lastMinute = null, features = [], view = null;
  return (dataset, index) => {
    if (dataset !== data) { data = dataset; lastTime = -Infinity; lastMinute = null; features = []; view = null; }
    const frames = dataset?.frames ?? [];
    const now = frames[Math.min(index, frames.length - 1)]?.time ?? -Infinity;
    for (let i = after(frames, lastTime, (frame) => frame.time); i < frames.length && frames[i].time <= now; i += 1) {
      lastTime = frames[i].time;
      const m = Math.floor(lastTime / 60);
      if (m !== lastMinute) { lastMinute = m; features.push(...framePoints(frames[i])); }
    }
    const count = after(features, now, (feature) => feature.properties.t);
    if (!view || view.features.length !== count) view = { type: 'FeatureCollection', features: features.slice(0, count) };
    return view;
  };
}
