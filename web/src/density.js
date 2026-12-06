// Causal traffic density: positions from every `step`-th frame up to the current one, never later.
const point = (plane, frame) => ({ type: 'Feature', properties: { f: frame }, geometry: { type: 'Point', coordinates: [plane.longitude, plane.latitude] } });

function framePoints(frame, index) {
  return frame.aircraft.filter((plane) => !plane.position_stale && Number.isFinite(plane.longitude) && Number.isFinite(plane.latitude)).map((plane) => point(plane, index));
}

/** Points from frames 0, step, 2·step … ≤ index (non-stale positions only). */
export function densityPoints(frames, index, step = 4) {
  const features = [];
  for (let i = 0; i <= index && i < frames.length; i += step) features.push(...framePoints(frames[i], i));
  return { type: 'FeatureCollection', features };
}

/**
 * Cache per dataset: sampled frames are added as the index moves forward (live polls included);
 * moving back filters the cached points, so nothing after the current frame is ever shown.
 */
export function createDensityCache(step = 4) {
  let data = null, upTo = -1, features = [];
  return (dataset, index) => {
    if (dataset !== data) { data = dataset; upTo = -1; features = []; }
    const frames = dataset?.frames ?? [];
    for (let i = (Math.floor(upTo / step) + 1) * step; i <= index && i < frames.length; i += step) features.push(...framePoints(frames[i], i));
    upTo = Math.max(upTo, Math.min(index, frames.length - 1));
    return { type: 'FeatureCollection', features: features.filter((feature) => feature.properties.f <= index) };
  };
}
