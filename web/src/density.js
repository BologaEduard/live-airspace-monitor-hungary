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

/**
 * Cache per dataset, keyed by frame time (not index), so a live window that drops old frames
 * keeps growing. Moving back filters by the current frame time: nothing later is ever shown.
 */
export function createDensityCache() {
  let data = null, lastTime = -Infinity, lastMinute = null, features = [], key = null, view = null;
  return (dataset, index) => {
    if (dataset !== data) { data = dataset; lastTime = -Infinity; lastMinute = null; features = []; key = null; }
    const frames = dataset?.frames ?? [];
    const now = frames[Math.min(index, frames.length - 1)]?.time ?? -Infinity;
    let added = false;
    for (const frame of frames) {
      if (frame.time > now) break;
      if (frame.time <= lastTime) continue;
      lastTime = frame.time;
      const m = Math.floor(frame.time / 60);
      if (m !== lastMinute) { lastMinute = m; features.push(...framePoints(frame)); added = true; }
    }
    if (added || key !== now) { key = now; view = { type: 'FeatureCollection', features: features.filter((feature) => feature.properties.t <= now) }; }
    return view;
  };
}
