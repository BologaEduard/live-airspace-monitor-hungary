// Traffic statistics for the Alerts view: aircraft count over time (up to the current frame)
// and the altitude distribution of the current frame.
import { ALTITUDE_BANDS, BAND_LABELS, altitudeBand } from './bands.js';

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
};
const hhmm = (t) => new Date(t * 1000).toISOString().slice(11, 16);
const hhmmss = (t) => new Date(t * 1000).toISOString().slice(11, 19);
const unknownAlt = (plane) => !Number.isFinite(plane.baro_altitude);

/** One point per frame 0…index: aircraft in the frame and how many have no altitude. */
export function trafficSeries(frames, index) {
  return frames.slice(0, index + 1).map((frame) => ({
    t: frame.time, airborne: frame.aircraft.length, unknownAltitude: frame.aircraft.filter(unknownAlt).length,
  }));
}

/** Aircraft of one frame per altitude band; missing altitude is its own band, never a low one. */
export function altitudeHistogram(frame) {
  const counts = new Map([...ALTITUDE_BANDS, 'unknown'].map((band) => [band, 0]));
  for (const plane of frame?.aircraft ?? []) counts.set(altitudeBand(plane.baro_altitude), counts.get(altitudeBand(plane.baro_altitude)) + 1);
  return [...counts].map(([band, count]) => ({ band, count }));
}

/** The first point of each `step`-second UTC slot, plus the newest point. */
export function sampleSeries(series, step) {
  return series.filter((point, i) => i === series.length - 1 || i === 0 || Math.floor(point.t / step) !== Math.floor(series[i - 1].t / step));
}

function table(caption, head, rows) {
  const element = document.createElement('table');
  element.createCaption().textContent = caption;
  const header = element.createTHead().insertRow();
  head.forEach((text) => { const th = document.createElement('th'); th.textContent = text; header.append(th); });
  const body = element.createTBody();
  rows.forEach((cells) => { const row = body.insertRow(); cells.forEach((text) => { row.insertCell().textContent = text; }); });
  return element;
}

function countChart(series, start, end, width) {
  const height = 132, top = 10, bottom = 20, left = 30, right = 8;
  const max = Math.max(10, ...series.map((point) => point.airborne));
  const ceiling = Math.ceil(max / 20) * 20;
  const x = (t) => left + ((t - start) / Math.max(1, end - start)) * (width - left - right);
  const y = (v) => top + (1 - v / ceiling) * (height - top - bottom);
  const now = series.at(-1);
  const root = svg('svg', { width, height, class: 'traffic-svg', role: 'img', 'aria-label': `Aircraft in the observation box from ${hhmm(start)} to ${hhmm(now.t)} UTC, ${now.airborne} now; later times are not yet known at this frame.` });
  root.innerHTML = '<defs><pattern id="traffic-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" class="hatch-line"/></pattern></defs>';
  for (const value of [0, ceiling / 2, ceiling]) {
    root.append(svg('line', { x1: left, x2: width - right, y1: y(value), y2: y(value), class: 'grid-line' }));
    const label = svg('text', { x: left - 6, y: y(value) + 3.5, class: 'axis-label is-y' }); label.textContent = String(value); root.append(label);
  }
  const futureX = x(now.t);
  root.append(svg('rect', { x: futureX, y: top, width: Math.max(0, width - right - futureX), height: height - top - bottom, fill: 'url(#traffic-hatch)', class: 'future' }));
  if (width - right - futureX > 110) {
    const note = svg('text', { x: (futureX + width - right) / 2, y: top + (height - top - bottom) / 2, class: 'future-label' }); note.textContent = 'Not yet known'; root.append(note);
  }
  const path = (key) => series.map((point, i) => `${i ? 'L' : 'M'}${x(point.t).toFixed(1)},${y(point[key]).toFixed(1)}`).join('');
  root.append(svg('path', { d: path('unknownAltitude'), class: 'traffic-line is-unknown' }));
  root.append(svg('path', { d: path('airborne'), class: 'traffic-line' }));
  root.append(svg('circle', { cx: x(now.t), cy: y(now.airborne), r: 4, class: 'traffic-now', 'data-t': now.t }));
  for (const t of [start, end]) {
    const label = svg('text', { x: x(t), y: height - 5, class: `axis-label${t === start ? ' is-start' : ' is-end'}` }); label.textContent = hhmm(t); root.append(label);
  }
  // Crosshair with values (past only).
  const hover = svg('line', { y1: top, y2: height - bottom, class: 'hover-line', visibility: 'hidden' });
  root.append(hover);
  const tip = document.createElement('div'); tip.className = 'chart-tip'; tip.hidden = true;
  root.addEventListener('pointermove', (event) => {
    const t = start + ((event.offsetX - left) / (width - left - right)) * (end - start);
    const point = t <= now.t && t >= start ? series.reduce((best, p) => (Math.abs(p.t - t) < Math.abs(best.t - t) ? p : best)) : null;
    if (!point) { hover.setAttribute('visibility', 'hidden'); tip.hidden = true; return; }
    hover.setAttribute('x1', x(point.t)); hover.setAttribute('x2', x(point.t)); hover.setAttribute('visibility', 'visible');
    tip.hidden = false; tip.textContent = `${hhmmss(point.t)} UTC: ${point.airborne} aircraft, ${point.unknownAltitude} without altitude`;
    tip.style.left = `${Math.min(width - 150, Math.max(0, x(point.t) - 75))}px`;
  });
  root.addEventListener('pointerleave', () => { hover.setAttribute('visibility', 'hidden'); tip.hidden = true; });
  return [root, tip];
}

function histogramChart(histogram, width) {
  const rowH = 20, left = 112, right = 34;
  const max = Math.max(1, ...histogram.map((item) => item.count));
  const root = svg('svg', { width, height: histogram.length * rowH, class: 'histogram-svg', role: 'img', 'aria-label': `Aircraft by altitude band at this frame: ${histogram.map((item) => `${BAND_LABELS[item.band]} ${item.count}`).join(', ')}.` });
  histogram.forEach((item, i) => {
    const y = i * rowH;
    const label = svg('text', { x: left - 8, y: y + 14, class: 'band-label' }); label.textContent = BAND_LABELS[item.band]; root.append(label);
    const length = (item.count / max) * (width - left - right);
    const bar = svg('rect', { x: left, y: y + 5, width: Math.max(item.count ? 2 : 0, length), height: 11, rx: 2, class: 'histogram-bar', 'data-band': item.band, 'data-count': item.count });
    const title = svg('title'); title.textContent = `${BAND_LABELS[item.band]}: ${item.count} aircraft`; bar.append(title);
    root.append(bar);
    const value = svg('text', { x: left + length + 6, y: y + 14, class: 'bar-value' }); value.textContent = String(item.count); root.append(value);
  });
  return root;
}

/** Count over time with the future hatched, altitude histogram, and a table view of both. */
export function renderTraffic(container, { series, histogram, start, end }) {
  // Measure before emptying: a layout of the empty box would shorten the page and drop the scroll.
  const width = Math.max(260, container.clientWidth || 320);
  container.replaceChildren();
  if (!series.length) { container.textContent = 'No recorded positions yet.'; return; }
  const now = series.at(-1);
  const heading = document.createElement('p'); heading.className = 'traffic-caption';
  heading.textContent = `${now.airborne} aircraft in the observation box at ${hhmmss(now.t)} UTC, ${now.unknownAltitude} without altitude (dashed line).`;
  const chart = document.createElement('div'); chart.className = 'traffic-chart';
  chart.append(...countChart(series, start, end, width));
  const bandsTitle = document.createElement('h3'); bandsTitle.textContent = 'Altitude at this frame';
  const details = document.createElement('details'); details.className = 'table-view';
  const summary = document.createElement('summary'); summary.textContent = 'Show as table';
  const sampled = sampleSeries(series, 300);
  details.append(summary,
    table('Aircraft by altitude band at this frame', ['Band', 'Aircraft'], histogram.map((item) => [BAND_LABELS[item.band], item.count])),
    table('Aircraft over time (every 5 minutes)', ['UTC', 'Aircraft', 'Without altitude'], sampled.map((point) => [hhmmss(point.t), point.airborne, point.unknownAltitude])));
  container.append(heading, chart, bandsTitle, histogramChart(histogram, width), details);
}
