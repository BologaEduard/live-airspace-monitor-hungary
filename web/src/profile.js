// Flight profile of the selected aircraft: altitude, ground speed and vertical rate over the
// recent trail window, drawn only from frames up to the current one. Missing values are gaps.
const NS = 'http://www.w3.org/2000/svg';
const W = 320, ROW = 52, GAP = 14, LEFT = 4, RIGHT = 4, TOP = 16;
const ROWS = [
  { key: 'alt', label: 'Altitude', unit: 'm', scale: 1, digits: 0, minSpan: 600 },
  { key: 'speed', label: 'Ground speed', unit: 'km/h', scale: 3.6, digits: 0, minSpan: 60 },
  { key: 'vr', label: 'Vertical rate', unit: 'm/s', scale: 1, digits: 1, symmetric: true },
];
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const fmt = (value, digits) => new Intl.NumberFormat('en-GB', { maximumFractionDigits: digits }).format(value);
const clock = (t) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(t * 1000));

/** One entry per frame in the window; an absent aircraft or value stays null. */
export function profileSeries(frames, index, icao24, windowFrames = 40) {
  const series = [];
  for (let i = Math.max(0, index - windowFrames); i <= Math.min(index, frames.length - 1); i += 1) {
    const plane = frames[i].aircraft.find((item) => item.icao24 === icao24);
    const usable = plane && !plane.position_stale;
    series.push({ t: frames[i].time, alt: usable ? plane.baro_altitude ?? null : null, speed: usable ? plane.velocity ?? null : null, vr: usable ? plane.vertical_rate ?? null : null });
  }
  return series;
}

function el(name, attrs = {}, text) {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function segments(points) {
  // Consecutive non-null points form one path; a null value breaks the line.
  const runs = []; let run = [];
  for (const point of points) {
    if (point) run.push(point); else if (run.length) { runs.push(run); run = []; }
  }
  if (run.length) runs.push(run);
  return runs;
}

let tip;
function tooltip() {
  if (!tip) { tip = document.createElement('p'); tip.className = 'chart-tip profile-tip'; tip.setAttribute('role', 'status'); tip.hidden = true; document.body.append(tip); }
  return tip;
}

/**
 * Draws three stacked mini charts sharing one time axis.
 * `alerts`: opened events for this aircraft visible now; `threshold`: descent rate (m/s) or null.
 */
export function renderProfile(svg, series, { alerts = [], threshold = null } = {}) {
  svg.replaceChildren();
  if (series.length < 2) {
    // One short line instead of three empty charts.
    svg.setAttribute('viewBox', `0 0 ${W} 22`);
    svg.append(el('text', { x: 0, y: 15, class: 'profile-empty' }, 'The profile starts after two observations.'));
    return;
  }
  const height = TOP + ROWS.length * (ROW + GAP);
  svg.setAttribute('viewBox', `0 0 ${W} ${height}`);
  const t0 = series[0].t, t1 = series.at(-1).t;
  const x = (t) => LEFT + ((t - t0) / Math.max(1, t1 - t0)) * (W - LEFT - RIGHT);
  ROWS.forEach((row, r) => {
    const top = TOP + r * (ROW + GAP);
    const values = series.map((point) => (finite(point[row.key]) ? point[row.key] * row.scale : null));
    const known = values.filter(finite);
    let lo, hi;
    if (row.symmetric) {
      const span = Math.max(5, ...known.map(Math.abs), threshold ? threshold + 3 : 0);
      lo = -span; hi = span;
    } else {
      // Fitted to the observed range (a line chart needs no zero baseline), padded to a minimum span.
      const min = known.length ? Math.min(...known) : 0, max = known.length ? Math.max(...known) : 1;
      const pad = Math.max(row.minSpan - (max - min), 0) / 2 + (max - min) * 0.1;
      lo = Math.max(0, min - pad); hi = max + pad;
    }
    const y = (value) => top + ROW - ((value - lo) / Math.max(1e-9, hi - lo)) * ROW;
    const group = el('g', { class: `profile-row row-${row.key}` });
    const last = [...values].reverse().find(finite);
    group.append(el('text', { x: LEFT, y: top - 4, class: 'profile-label' }, row.label));
    group.append(el('text', { x: W - RIGHT, y: top - 4, class: 'profile-value', 'text-anchor': 'end' }, finite(last) ? `${fmt(last, row.digits)} ${row.unit}` : 'Unavailable'));
    group.append(el('line', { x1: LEFT, x2: W - RIGHT, y1: top + ROW, y2: top + ROW, class: 'profile-axis' }));
    if (row.symmetric) group.append(el('line', { x1: LEFT, x2: W - RIGHT, y1: y(0), y2: y(0), class: 'profile-axis' }));
    if (row.key === 'vr' && finite(threshold)) {
      group.append(el('line', { x1: LEFT, x2: W - RIGHT, y1: y(-threshold), y2: y(-threshold), class: 'threshold-line' }));
      group.append(el('text', { x: W - RIGHT, y: y(-threshold) + 11, class: 'threshold', 'text-anchor': 'end' }, `−${fmt(threshold, 1)} m/s threshold`));
    }
    const points = values.map((value, i) => (finite(value) ? [x(series[i].t), y(value), series[i].t] : null));
    for (const run of segments(points)) {
      group.append(el('path', { class: row.key === 'alt' ? 'altitude' : row.key, d: run.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('') }));
    }
    if (row.key === 'alt') points.filter(Boolean).forEach(([px, py, t]) => group.append(el('circle', { cx: px.toFixed(1), cy: py.toFixed(1), r: 1.2, class: 'profile-point', 'data-t': t })));
    svg.append(group);
  });
  for (const alert of alerts) {
    if (alert.source_api_time < t0 || alert.source_api_time > t1) continue;
    svg.append(el('line', { x1: x(alert.source_api_time), x2: x(alert.source_api_time), y1: TOP - 2, y2: height - GAP, class: 'alert-tick' }));
  }
  const cross = el('line', { y1: TOP - 2, y2: height - GAP, class: 'profile-cross', visibility: 'hidden' });
  const hit = el('rect', { x: 0, y: 0, width: W, height, class: 'profile-hit' });
  svg.append(cross, hit);
  const show = (event) => {
    const box = svg.getBoundingClientRect();
    const t = t0 + ((event.clientX - box.left) / box.width * W - LEFT) / (W - LEFT - RIGHT) * (t1 - t0);
    const point = series.reduce((best, item) => (Math.abs(item.t - t) < Math.abs(best.t - t) ? item : best));
    cross.setAttribute('x1', x(point.t)); cross.setAttribute('x2', x(point.t)); cross.setAttribute('visibility', 'visible');
    const parts = ROWS.map((row) => `${row.label} ${finite(point[row.key]) ? `${fmt(point[row.key] * row.scale, row.digits)} ${row.unit}` : 'unavailable'}`);
    const box2 = tooltip(); box2.hidden = false; box2.textContent = `${clock(point.t)} UTC: ${parts.join(', ')}`;
    box2.style.left = `${Math.min(window.innerWidth - 260, event.clientX + 12)}px`; box2.style.top = `${event.clientY + 14}px`;
  };
  hit.addEventListener('pointermove', show);
  hit.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); tooltip().hidden = true; });
}
