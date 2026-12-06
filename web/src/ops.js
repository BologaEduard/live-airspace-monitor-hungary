// Alerts view: a radar scope of the current frame, a causal timeline and flight-strip alerts.
// Everything drawn here is limited to what was known at the current frame (rows come causal).

const SVG = 'http://www.w3.org/2000/svg';
const SWEEP_MS = 6000;
const RANGE_KM = 300; // outer ring
const R = 94; // outer ring radius in scope units (viewBox -100..100)
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const hhmmss = (seconds) => new Date(seconds * 1000).toISOString().slice(11, 19);
const hhmm = (seconds) => new Date(seconds * 1000).toISOString().slice(11, 16);

export const TYPES = {
  unusual_descent: { label: 'Descent profile', lane: 'Descent', shape: 'down', tone: 'descent' },
  signal_loss: { label: 'Contact gap', lane: 'Contact gap', shape: 'ring', tone: 'gap' },
  kinematic_outlier: { label: 'Unusual kinematics', lane: 'Kinematics', shape: 'diamond', tone: 'kinematic' },
  holding_pattern: { label: 'Holding-like movement', lane: 'Other rules', shape: 'loop', tone: 'other' },
  emergency_squawk: { label: 'Emergency code', lane: 'Other rules', shape: 'square', tone: 'other' },
};
const LANES = ['Descent', 'Contact gap', 'Kinematics', 'Other rules'];
const typeOf = (type) => TYPES[type] ?? { label: type, lane: 'Other rules', shape: 'square', tone: 'other' };

const SHAPES = {
  down: '<path d="M-3.4-2.4H3.4L0 3.4Z"/>',
  ring: '<circle r="2.7" fill="none" stroke-width="1.5"/>',
  diamond: '<path d="M0-3.4 3.4 0 0 3.4-3.4 0Z"/>',
  loop: '<path d="M-3 0a1.6 1.6 0 1 1 3 0 1.6 1.6 0 1 0 3 0" fill="none" stroke-width="1.4"/>',
  square: '<rect x="-2.7" y="-2.7" width="5.4" height="5.4"/>',
};
export function shapeIcon(type) {
  const { shape, tone } = typeOf(type);
  return `<svg class="type-shape tone-${tone}" viewBox="-5 -5 10 10" aria-hidden="true">${SHAPES[shape]}</svg>`;
}

/** What the alert measured against the rule it crossed, or null when nothing comparable. */
export function gauge(event) {
  const e = event.evidence ?? {};
  if (event.alert_type === 'unusual_descent') {
    if (!finite(e.vertical_rate_mps)) return { missing: 'Sink rate not reported' };
    const value = -e.vertical_rate_mps, threshold = e.threshold_descent_rate_mps ?? 15;
    return { value, digits: 1, unit: 'm/s', label: 'sink rate', threshold, min: 0, max: Math.max(40, value * 1.15), mark: e.threshold_severe_descent_rate_mps, note: `alert from ${threshold} m/s` };
  }
  if (event.alert_type === 'signal_loss') {
    if (!finite(e.contact_gap_seconds)) return { missing: 'Gap length not reported' };
    const value = e.contact_gap_seconds, threshold = e.threshold_gap_seconds ?? 60;
    return { value, digits: 0, unit: 's', label: 'without contact', threshold, min: 0, max: Math.max(180, value * 1.15), note: `alert from ${threshold} s` };
  }
  if (event.alert_type === 'kinematic_outlier') {
    if (!finite(e.anomaly_score) || !finite(e.threshold)) return { missing: 'Score not reported' };
    return { value: e.anomaly_score, digits: 3, unit: '', label: 'anomaly score', threshold: e.threshold, min: .5, max: Math.max(.85, e.anomaly_score + .05), note: `alert above ${e.threshold.toFixed(3)}` };
  }
  return null;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

export class AlertsBoard {
  constructor({ onShowAircraft, onScrub, onJump }) {
    this.onShowAircraft = onShowAircraft;
    this.onJump = onJump;
    this.onScrub = onScrub;
    this.filter = { status: 'all', lanes: new Set(LANES) };
    this.open = new Set(); // expanded strips
    this.hot = null;
    this.counts = { active: 0, opened: 0, closed: 0 };
    this.scope = document.getElementById('scope');
    this.strips = document.getElementById('alerts-body');
    this.timeline = document.getElementById('log-timeline');
    this.tip = document.getElementById('scope-tip');
    this.center = null;
    this.buildScope();
    this.buildFilters();
    new ResizeObserver(() => { if (this.last) this.drawTimeline(this.last); }).observe(this.timeline);
  }

  // ---- scope ---------------------------------------------------------------------
  buildScope() {
    const root = svg('svg', { viewBox: '-100 -100 200 200', class: 'scope-svg', 'aria-hidden': 'true' });
    const defs = svg('defs');
    defs.innerHTML = '<clipPath id="scope-clip"><circle r="94"/></clipPath>';
    root.append(defs);
    this.geo = svg('g', { 'clip-path': 'url(#scope-clip)', class: 'scope-geo' });
    const grid = svg('g', { class: 'scope-grid' });
    for (const km of [100, 200, 300]) {
      grid.append(svg('circle', { r: (km / RANGE_KM) * R }));
      const label = svg('text', { x: 1.5, y: -(km / RANGE_KM) * R + 4.5, class: 'scope-range' }); label.textContent = `${km} km`; grid.append(label);
    }
    grid.append(svg('path', { d: `M0 ${-R}V${R}M${-R} 0H${R}`, class: 'scope-cross' }));
    for (let bearing = 0; bearing < 360; bearing += 10) {
      const long = bearing % 30 === 0, a = bearing * Math.PI / 180;
      const r1 = long ? R - 4 : R - 2;
      grid.append(svg('line', { x1: Math.sin(a) * r1, y1: -Math.cos(a) * r1, x2: Math.sin(a) * R, y2: -Math.cos(a) * R, class: 'scope-tick' }));
    }
    [['N', 0], ['E', 90], ['S', 180], ['W', 270]].forEach(([name, bearing]) => {
      const a = bearing * Math.PI / 180, label = svg('text', { x: Math.sin(a) * (R - 9), y: -Math.cos(a) * (R - 9) + 2.2, class: 'scope-cardinal' });
      label.textContent = name; grid.append(label);
    });
    this.traffic = svg('g', { class: 'scope-traffic' });
    this.blips = svg('g', { class: 'scope-blips' });
    root.append(this.geo, grid, this.traffic, this.blips);
    this.sweep = el('div', 'scope-sweep');
    this.scope.append(root, this.sweep);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Web Animations keep their start time while the view is hidden, so blips stay in step with the sweep.
    this.sweepAnimation = reduce ? null : this.sweep.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: SWEEP_MS, iterations: Infinity });
    fetch('/map/countries.geojson').then((response) => (response.ok ? response.json() : null)).then((data) => { this.countries = data; if (this.center) this.drawGeography(); }).catch(() => {});
  }

  project(lon, lat) {
    const [lon0, lat0] = this.center;
    const x = (lon - lon0) * Math.cos(lat0 * Math.PI / 180) * 111.32, y = (lat - lat0) * 110.57;
    return [(x / RANGE_KM) * R, -(y / RANGE_KM) * R];
  }

  drawGeography() {
    this.geo.replaceChildren();
    if (!this.countries) return;
    for (const feature of this.countries.features) {
      const polygons = feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates;
      const d = polygons.map((rings) => rings.map((ring) => `M${ring.map(([lon, lat]) => this.project(lon, lat).map((v) => v.toFixed(1)).join(' ')).join('L')}Z`).join('')).join('');
      this.geo.append(svg('path', { d, class: feature.properties?.code === 'HUN' ? 'scope-hungary' : 'scope-country' }));
    }
    const { lomin, lamin, lomax, lamax } = this.bbox;
    const corners = [[lomin, lamin], [lomax, lamin], [lomax, lamax], [lomin, lamax]].map(([lon, lat]) => this.project(lon, lat).map((v) => v.toFixed(1)).join(' '));
    this.geo.append(svg('path', { d: `M${corners.join('L')}Z`, class: 'scope-box' }));
  }

  drawScope({ frame, rows, selected }) {
    this.traffic.replaceChildren();
    for (const plane of frame?.aircraft ?? []) {
      if (!finite(plane.longitude) || !finite(plane.latitude)) continue;
      const [x, y] = this.project(plane.longitude, plane.latitude);
      if (Math.hypot(x, y) > R) continue;
      const dot = svg('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: plane.icao24 === selected ? 2.4 : .9, class: plane.icao24 === selected ? 'scope-selected' : '' });
      this.traffic.append(dot);
    }
    this.blips.replaceChildren();
    for (const row of rows) {
      if (!row.position) continue;
      const [x, y] = this.project(row.position.lon, row.position.lat);
      if (Math.hypot(x, y) > R) continue;
      const { shape, tone } = typeOf(row.event.alert_type);
      const g = svg('g', { transform: `translate(${x.toFixed(1)} ${y.toFixed(1)})`, class: `blip tone-${tone}${row.active ? ' is-active' : ' is-closed'}${this.hot === row.id ? ' is-hot' : ''}`, 'data-id': row.id });
      const inner = svg('g', { class: 'blip-mark' });
      inner.innerHTML = `<circle class="blip-halo" r="6"/>${SHAPES[shape]}`;
      g.append(inner);
      g.addEventListener('pointerenter', () => this.setHot(row.id, true));
      g.addEventListener('pointerleave', () => this.setHot(null));
      g.addEventListener('click', () => this.reveal(row.id));
      this.blips.append(g);
      if (this.sweepAnimation && row.active) {
        // Light up when the sweep passes the blip's bearing, then fade like phosphor.
        const bearing = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
        const flash = inner.animate([{ opacity: 1, transform: 'scale(1.5)' }, { opacity: .7, transform: 'scale(1)', offset: .18 }, { opacity: .42, transform: 'scale(1)' }], { duration: SWEEP_MS, iterations: Infinity });
        flash.startTime = this.sweepAnimation.startTime + (bearing / 360) * SWEEP_MS;
      }
    }
  }

  setHot(id, fromScope = false) {
    this.hot = id;
    this.blips.querySelectorAll('.blip').forEach((node) => node.classList.toggle('is-hot', node.dataset.id === id));
    this.strips.querySelectorAll('.strip').forEach((node) => node.classList.toggle('is-hot', node.dataset.id === id));
    const row = id && this.last?.rows.find((item) => item.id === id);
    if (fromScope && row) {
      const g = gauge(row.event);
      this.tip.textContent = `${row.event.icao24}: ${typeOf(row.event.alert_type).label}${g && !g.missing ? `, ${g.value.toFixed(g.digits)}${g.unit ? ` ${g.unit}` : ''}` : ''}${row.active ? '' : ' (closed)'}`;
      this.tip.hidden = false;
    } else this.tip.hidden = true;
  }

  reveal(id) {
    const strip = this.strips.querySelector(`.strip[data-id="${CSS.escape(id)}"]`);
    if (!strip) return;
    this.open.add(id);
    this.toggleStrip(strip, true);
    strip.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    strip.classList.remove('is-flash'); void strip.offsetWidth; strip.classList.add('is-flash');
  }

  // ---- timeline ------------------------------------------------------------------
  drawTimeline({ frames, frame, rows }) {
    const box = this.timeline;
    // Measure before emptying: a layout of the empty box would shorten the page and drop the scroll.
    const width = Math.max(280, box.clientWidth);
    box.replaceChildren();
    if (!frames?.length || !frame) return;
    const laneH = 20, top = 6, left = 92, right = 10;
    const height = top + LANES.length * laneH + 22;
    const t0 = frames[0].time, t1 = frames.at(-1).time, now = frame.time;
    const x = (t) => left + ((t - t0) / Math.max(1, t1 - t0)) * (width - left - right);
    const root = svg('svg', { width, height, class: 'timeline-svg', role: 'img', 'aria-label': `Alerts by type from ${hhmm(t0)} to ${hhmm(now)} UTC; later times are not yet known at this frame.` });
    root.innerHTML = '<defs><pattern id="future-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" class="hatch-line"/></pattern></defs>';
    LANES.forEach((lane, index) => {
      const y = top + index * laneH;
      root.append(svg('line', { x1: left, x2: width - right, y1: y + laneH / 2, y2: y + laneH / 2, class: 'lane-line' }));
      const label = svg('text', { x: left - 8, y: y + laneH / 2 + 3.5, class: 'lane-label' }); label.textContent = lane; root.append(label);
    });
    const futureX = x(now);
    root.append(svg('rect', { x: futureX, y: top - 2, width: Math.max(0, width - right - futureX), height: LANES.length * laneH + 4, fill: 'url(#future-hatch)', class: 'future' }));
    if (width - right - futureX > 120) {
      const note = svg('text', { x: (futureX + width - right) / 2, y: top + LANES.length * laneH / 2 + 3, class: 'future-label' }); note.textContent = 'Not yet known at this frame'; root.append(note);
    }
    for (const row of rows) {
      const lane = LANES.indexOf(typeOf(row.event.alert_type).lane);
      const y = top + lane * laneH + laneH / 2;
      const start = row.opened.source_api_time, end = row.closed ? Math.min(now, row.closed.event_time) : now;
      const bar = svg('line', { x1: x(start), x2: Math.max(x(start) + 3, x(end)), y1: y, y2: y, class: `lane-bar tone-${typeOf(row.event.alert_type).tone}${row.active ? ' is-active' : ''}${this.hot === row.id ? ' is-hot' : ''}`, 'data-id': row.id });
      const title = svg('title'); title.textContent = `${row.event.icao24}, ${typeOf(row.event.alert_type).label}, opened ${hhmmss(start)} UTC${row.closed ? `, closed ${hhmmss(row.closed.event_time)}` : ', active'}`; bar.append(title);
      bar.addEventListener('pointerenter', () => this.setHot(row.id));
      bar.addEventListener('pointerleave', () => this.setHot(null));
      bar.addEventListener('click', (event) => { event.stopPropagation(); this.reveal(row.id); });
      root.append(bar);
    }
    const axisY = top + LANES.length * laneH + 14;
    const firstHour = Math.ceil(t0 / 3600) * 3600;
    for (let t = firstHour; t <= t1; t += 3600) {
      root.append(svg('line', { x1: x(t), x2: x(t), y1: top - 2, y2: axisY - 9, class: 'hour-line' }));
      const label = svg('text', { x: x(t), y: axisY, class: 'axis-label' }); label.textContent = hhmm(t); root.append(label);
    }
    root.append(svg('line', { x1: futureX, x2: futureX, y1: top - 4, y2: axisY - 9, class: 'now-line' }));
    const nowLabel = svg('text', { x: Math.min(width - right - 26, Math.max(left + 26, futureX)), y: axisY, class: 'now-label' }); nowLabel.textContent = hhmmss(now); root.append(nowLabel);
    const hover = svg('line', { y1: top - 4, y2: axisY - 9, class: 'hover-line', visibility: 'hidden' });
    root.append(hover);
    // Click the track to move the replay there (later times are revealed, never shown early).
    root.addEventListener('pointermove', (event) => {
      const px = event.offsetX;
      hover.setAttribute('visibility', px >= left && px <= width - right ? 'visible' : 'hidden');
      hover.setAttribute('x1', px); hover.setAttribute('x2', px);
    });
    root.addEventListener('pointerleave', () => hover.setAttribute('visibility', 'hidden'));
    root.addEventListener('click', (event) => {
      if (event.offsetX < left) return;
      this.onScrub(t0 + ((event.offsetX - left) / (width - left - right)) * (t1 - t0));
    });
    box.append(root);
  }

  // ---- filters, counters, strips ---------------------------------------------------
  buildFilters() {
    document.querySelectorAll('[data-status-filter]').forEach((button) => button.addEventListener('click', () => {
      this.filter.status = button.dataset.statusFilter;
      document.querySelectorAll('[data-status-filter]').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
      if (this.last) this.renderStrips(this.last, true);
    }));
    const lanes = document.getElementById('lane-filters');
    for (const lane of LANES) {
      const button = el('button', 'lane-chip'); button.type = 'button'; button.dataset.lane = lane; button.setAttribute('aria-pressed', 'true');
      const type = Object.keys(TYPES).find((key) => TYPES[key].lane === lane);
      button.innerHTML = shapeIcon(type);
      button.append(el('span', '', lane), el('small', 'lane-count', '0'));
      button.addEventListener('click', () => {
        const on = !this.filter.lanes.has(lane);
        if (on) this.filter.lanes.add(lane); else this.filter.lanes.delete(lane);
        button.setAttribute('aria-pressed', String(on));
        if (this.last) this.renderStrips(this.last, true);
      });
      lanes.append(button);
    }
  }

  countTo(id, value, animate) {
    const node = document.getElementById(`count-${id}`);
    const from = this.counts[id] ?? 0;
    this.counts[id] = value;
    if (!animate || from === value) { node.textContent = String(value); return; }
    const started = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - started) / 520), eased = 1 - (1 - k) ** 3;
      node.textContent = String(Math.round(from + (value - from) * eased));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    node.parentElement.classList.remove('is-bumped'); void node.parentElement.offsetWidth; node.parentElement.classList.add('is-bumped');
  }

  toggleStrip(strip, open) {
    strip.classList.toggle('is-open', open);
    strip.querySelector('.strip-toggle').setAttribute('aria-expanded', String(open));
    strip.querySelector('.strip-detail').hidden = !open;
  }

  stripFor(row) {
    const meta = typeOf(row.event.alert_type);
    const li = el('li', `strip tone-${meta.tone}${row.active ? ' is-active' : ' is-closed'}${this.hot === row.id ? ' is-hot' : ''}`);
    li.dataset.id = row.id;
    const time = el('div', 'strip-time');
    time.append(el('time', '', hhmmss(row.opened.source_api_time)), el('span', '', 'opened, UTC'));
    const ident = el('div', 'strip-ident');
    const aircraft = el('button', 'row-aircraft', row.event.icao24); aircraft.type = 'button';
    aircraft.setAttribute('aria-label', `Show ${row.event.icao24} on the map`);
    aircraft.addEventListener('click', (event) => { event.stopPropagation(); this.onShowAircraft(row.event.icao24); });
    const type = el('span', 'strip-type'); type.innerHTML = shapeIcon(row.event.alert_type); type.append(document.createTextNode(meta.label));
    ident.append(aircraft, type);
    const measure = el('div', 'strip-measure');
    const g = gauge(row.event);
    if (g?.missing) measure.append(el('span', 'gauge-missing', g.missing));
    else if (g) {
      const value = el('span', 'gauge-value', g.value.toFixed(g.digits));
      if (g.unit) value.append(el('small', '', ` ${g.unit}`));
      value.append(el('small', 'gauge-label', ` ${g.label}`));
      const bar = el('div', 'gauge');
      const span = g.max - g.min, at = (v) => Math.max(0, Math.min(1, (v - g.min) / span));
      bar.style.setProperty('--value', at(g.value).toFixed(3));
      bar.style.setProperty('--threshold', at(g.threshold).toFixed(3));
      bar.append(el('i', 'gauge-fill'), el('b', 'gauge-threshold'));
      if (finite(g.mark) && g.mark < g.max) { const mark = el('b', 'gauge-threshold is-severe'); mark.style.setProperty('--threshold', at(g.mark).toFixed(3)); bar.append(mark); }
      measure.append(value, bar, el('span', 'gauge-note', g.note));
    } else measure.append(el('span', 'gauge-missing', 'See evidence'));
    const status = el('div', 'strip-status');
    status.append(el('span', 'status-dot'), el('span', '', row.status));
    const severity = el('span', 'severity', row.event.severity ?? 'info'); severity.dataset.severity = row.event.severity ?? 'info';
    status.append(severity);
    const toggle = el('button', 'strip-toggle'); toggle.type = 'button'; toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', `Evidence for ${row.event.icao24}`);
    toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>';
    const detail = el('div', 'strip-detail'); detail.hidden = true;
    detail.append(el('p', 'strip-evidence', row.event.physical_evidence ?? 'No evidence text recorded.'));
    const limits = [...(row.event.limitations ?? []), ...((row.event.evidence?.quality_flags ?? []).map((flag) => `Data quality: ${flag.replaceAll('_', ' ')}.`))];
    if (limits.length) { const list = el('ul', 'strip-limits'); limits.forEach((text) => list.append(el('li', '', text))); detail.append(list); }
    if (!row.position) detail.append(el('p', 'strip-limits', 'No recent position, so it is not drawn on the scope.'));
    if (this.onJump && row.opened.alert_id) {
      const jump = el('button', 'show-aircraft strip-jump', 'Show on map'); jump.type = 'button';
      jump.addEventListener('click', (event) => { event.stopPropagation(); this.onJump(row.opened.alert_id); });
      detail.append(jump);
    }
    li.append(time, ident, measure, status, toggle, detail);
    const flip = () => { const open = !li.classList.contains('is-open'); if (open) this.open.add(row.id); else this.open.delete(row.id); this.toggleStrip(li, open); };
    toggle.addEventListener('click', (event) => { event.stopPropagation(); flip(); });
    li.addEventListener('click', (event) => { if (!event.target.closest('button, .strip-detail')) flip(); });
    li.addEventListener('pointerenter', () => this.setHot(row.id));
    li.addEventListener('pointerleave', () => this.setHot(null));
    if (this.open.has(row.id)) this.toggleStrip(li, true);
    return li;
  }

  renderStrips({ rows, emptyText }, entering) {
    const visible = rows.filter((row) => (this.filter.status === 'all' || (this.filter.status === 'active') === row.active)
      && this.filter.lanes.has(typeOf(row.event.alert_type).lane));
    const known = new Set([...this.strips.querySelectorAll('.strip')].map((node) => node.dataset.id));
    this.strips.replaceChildren();
    if (!visible.length) {
      this.strips.append(el('li', 'strip-empty', rows.length ? 'No alerts match these filters.' : emptyText));
      return;
    }
    visible.forEach((row, index) => {
      const strip = this.stripFor(row);
      if (entering && index < 14) { strip.classList.add('row-in'); strip.style.setProperty('--i', index); }
      else if (!entering && known.size && !known.has(row.id)) strip.classList.add('is-new');
      this.strips.append(strip);
    });
  }

  render(model, { entering = false, animate = false } = {}) {
    this.last = model;
    const { bbox, rows } = model;
    const key = `${bbox.lomin},${bbox.lamin},${bbox.lomax},${bbox.lamax}`;
    if (key !== this.bboxKey) {
      this.bboxKey = key; this.bbox = bbox;
      this.center = [(bbox.lomin + bbox.lomax) / 2, (bbox.lamin + bbox.lamax) / 2];
      this.drawGeography();
    }
    this.drawScope(model);
    this.drawTimeline(model);
    const active = rows.filter((row) => row.active).length;
    this.countTo('active', active, animate || entering);
    document.getElementById('count-active').parentElement.classList.toggle('has-active', active > 0);
    this.countTo('opened', rows.length, animate || entering);
    this.countTo('closed', rows.length - active, animate || entering);
    document.querySelectorAll('.lane-chip').forEach((chip) => {
      chip.querySelector('.lane-count').textContent = String(rows.filter((row) => typeOf(row.event.alert_type).lane === chip.dataset.lane).length);
    });
    document.getElementById('scope-time').textContent = model.frame ? `${hhmmss(model.frame.time)} UTC` : '--:--:--';
    this.renderStrips(model, entering);
  }
}
