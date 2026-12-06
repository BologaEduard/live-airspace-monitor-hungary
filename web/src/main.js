import './styles.css';
import { icon, planeIcon } from './icons.js';
import { AirspaceMap, ALTITUDE_EXAGGERATION } from './map.js';
import { WeatherLayers, RAMP, BAND, rampColor } from './weather.js';
import { AlertsBoard } from './ops.js';
import { MethodView } from './method.js';
import { features } from './features.js';
import { ALTITUDE_BANDS, BAND_LABELS, BAND_SHORT } from './bands.js';
import { createDensityCache } from './density.js';
import { altitudeHistogram, renderTraffic, trafficSeries } from './traffic.js';
import { readLink, writeLink, frameIndexForTime } from './link.js';
import { profileSeries, renderProfile } from './profile.js';
import { typeShape } from './aircraft-types.js';

const $ = (id) => document.getElementById(id);
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const number = (value, digits = 0) => new Intl.NumberFormat('en-GB', { maximumFractionDigits: digits }).format(value);
const utc = (value, seconds = true) => finite(value) ? new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) }).format(new Date(value * 1000)) : 'Unavailable';
const dateUtc = (value) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(value * 1000));
// The public static build has no server: it reads the bundled replays as plain files.
const STATIC_SITE = import.meta.env.MODE === 'static';
// Public live mode: the static site reads a hosted server's API (set at build time; empty = replay only).
const LIVE_API = /^https:\/\/[^/]+$/.test(import.meta.env.VITE_LIVE_API ?? '') ? import.meta.env.VITE_LIVE_API : '';
const state = { live: { available: false, seq: 0, status: null, offset: 0, failed: false }, replays: [], data: null, index: 0, selected: null, selectedLabel: '', query: '', following: false, mode: 'latest', playing: false, timer: null, dataset: false, view: 'map' };
const density = createDensityCache(); // causal heatmap points, cached per dataset
const TRAIL_FRAMES = 40; // about ten minutes of recorded positions
const SEVERITY = { critical: 3, warning: 2, info: 1 };
const TITLES = { unusual_descent: 'Descent profile', signal_loss: 'Contact gap', holding_pattern: 'Holding-like movement', emergency_squawk: 'Emergency code', kinematic_outlier: 'Unusual kinematics (Isolation Forest)' };
const VIEWS = ['map', 'alerts', 'method'];

document.querySelectorAll('[data-icon]').forEach((element) => { element.innerHTML = icon(element.dataset.icon); });
$('search-icon').innerHTML = icon('search');
$('selected-plane-icon').innerHTML = planeIcon;
const theme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
const map = new AirspaceMap(selectAircraft, theme());
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const weather = new WeatherLayers({ showClouds: (canvas, box) => map.showClouds(canvas, box), showTemperature: (canvas, box) => map.showTemperature(canvas, box) }, (layer, status, text) => {
  const label = $(`${layer}-status`);
  label.textContent = text; label.dataset.state = status;
  if (layer === 'temperature') renderTemperature();
}, theme());
const board = new AlertsBoard({
  onShowAircraft: (icao) => { setView('map'); selectAircraft(icao); },
  onJump: (alertId) => jumpToAlert(alertId),
  onScrub: (time) => {
    const frames = state.data?.frames ?? [];
    if (!frames.length) return;
    pause(); state.mode = 'replay';
    let index = frames.findIndex((frame) => frame.time > time);
    index = index === -1 ? frames.length - 1 : Math.max(0, index - 1);
    state.index = index; render();
  },
});
const method = new MethodView();
function replay(element, className) {
  // Restart a one-shot animation that answers a user action or a data event.
  if (!element) return;
  element.classList.remove(className); void element.offsetWidth; element.classList.add(className);
}

function currentFrame() { return state.data?.frames[state.index]; }
function visibleAircraft() {
  return (currentFrame()?.aircraft ?? []).filter((plane) => `${plane.callsign ?? ''} ${plane.icao24} ${plane.registration_country ?? ''}`.toLowerCase().includes(state.query));
}
// ---- shareable link ---------------------------------------------------------------------
// Applied once after the first dataset loads; from then on the address follows the state.
function applyLink(link) {
  if (link.features) features.restore(link.features);
  const frames = state.data?.frames ?? [];
  const linked = Number.isFinite(link.time) && state.data?.kind !== 'live' ? frameIndexForTime(frames, link.time) : null;
  if (linked !== null) state.index = linked;
  // An aircraft is restored only if it occurs in the loaded data; otherwise the default pick stays.
  if (link.aircraft && frames.some((frame) => frame.aircraft.some((plane) => plane.icao24 === link.aircraft))) { state.selected = link.aircraft; state.selectedLabel = link.aircraft; state.userSelected = true; }
  state.linkReady = true;
  render();
}
function currentLink() {
  return location.pathname + writeLink({
    dataset: state.dataset ? state.datasetId : null, time: currentFrame()?.time, live: state.data?.kind === 'live' && state.mode === 'live',
    aircraft: state.userSelected ? state.selected : null, features: features.serialize(),
  }) + location.hash;
}
function scheduleLinkWrite() {
  if (!state.linkReady || state.linkTimer) return;
  // At most one address update per 500 ms; replaceState keeps the history clean.
  state.linkTimer = window.setTimeout(() => { state.linkTimer = null; history.replaceState(null, '', currentLink()); }, 500);
}
features.onChange(() => scheduleLinkWrite());
$('copy-link').addEventListener('click', async () => {
  history.replaceState(null, '', currentLink());
  const url = location.href;
  try {
    await navigator.clipboard.writeText(url);
    $('copy-link-label').textContent = 'Link copied';
    $('announcer').textContent = 'Link to this view copied';
    window.setTimeout(() => { $('copy-link-label').textContent = 'Copy link'; }, 2000);
  } catch {
    // No clipboard access: show the address selected so it can be copied by hand.
    const field = $('link-field');
    field.value = url; field.hidden = false; field.focus(); field.select();
    field.addEventListener('blur', () => { field.hidden = true; }, { once: true });
  }
});

// ---- chase camera ----------------------------------------------------------------------
function selectedPlane() { return currentFrame()?.aircraft.find((item) => item.icao24 === state.selected); }
function setFollowing(on, message) {
  state.following = on;
  $('follow-aircraft').textContent = on ? 'Stop following' : 'Follow';
  $('follow-aircraft').setAttribute('aria-pressed', String(on));
  if (!on) map.follow(null);
  if (message) $('announcer').textContent = message;
}
map.onFollowEnd = () => setFollowing(false, 'Stopped following: the map was moved');
function followFrame() {
  // Runs before automatic selection: a followed aircraft that is gone ends following.
  if (!state.following) return;
  const plane = selectedPlane();
  if (!plane || !Number.isFinite(plane.longitude) || !Number.isFinite(plane.latitude)) {
    setFollowing(false, 'Stopped following: the aircraft has no position in this frame');
    return;
  }
  map.follow(plane);
}

function clearEvidenceState() { state.evidence = null; map.clearEvidence(); }
function selectAircraft(id, { keepEvidence = false } = {}) {
  if (!keepEvidence && state.evidence) clearEvidenceState();
  if (id !== state.selected) replay(document.querySelector('.flight-heading'), 'is-changed');
  state.selected = id; state.userSelected = true;
  const plane = currentFrame()?.aircraft.find((item) => item.icao24 === id);
  state.selectedLabel = plane?.callsign || id;
  render();
  $('announcer').textContent = `Selected ${state.selectedLabel}`;
}

// ---- views: Map, Alerts, Method ------------------------------------------------------
function placeIndicator() {
  const tab = $(`tab-${state.view}`);
  const bar = document.querySelector('.views-indicator');
  bar.style.setProperty('--x', `${tab.offsetLeft}px`);
  bar.style.setProperty('--w', `${tab.offsetWidth}px`);
}
function setView(name, focus = false) {
  if (!VIEWS.includes(name)) name = 'map';
  const from = VIEWS.indexOf(state.view), to = VIEWS.indexOf(name);
  const changed = name !== state.view;
  state.view = name;
  for (const view of VIEWS) {
    const active = view === name;
    const panel = $(`${view}-view`);
    panel.hidden = !active;
    panel.classList.remove('view-enter-right', 'view-enter-left', 'view-enter-fade');
    // The new view arrives from the side it sits on in the tab order.
    if (active && changed) replay(panel, name === 'map' ? 'view-enter-fade' : to > from ? 'view-enter-right' : 'view-enter-left');
    $(`tab-${view}`).setAttribute('aria-selected', String(active));
    $(`tab-${view}`).tabIndex = active ? 0 : -1;
  }
  if (focus) $(`tab-${name}`).focus();
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  placeIndicator();
  if (name === 'map') map.resize();
  if (name === 'alerts') renderAlertLog(changed);
  if (name === 'method') method.enter(changed);
}

// ---- aircraft details ------------------------------------------------------------------
function renderMeasurement(id, value, unit, digits = 0) {
  const element = $(id);
  element.replaceChildren();
  element.classList.toggle('unavailable', !finite(value));
  element.append(document.createTextNode(finite(value) ? number(value, digits) : 'Unavailable'));
  if (finite(value)) { const label = document.createElement('small'); label.textContent = unit; element.append(label); }
}
function renderAircraft(aircraft) {
  const frame = currentFrame();
  const plane = frame?.aircraft.find((item) => item.icao24 === state.selected);
  const picker = $('aircraft-select');
  picker.replaceChildren();
  if (!plane) picker.add(new Option(state.selected ? 'Aircraft not in this frame' : 'Choose an aircraft', ''));
  [...aircraft].sort((a, b) => (a.callsign || a.icao24).localeCompare(b.callsign || b.icao24)).forEach((item) => picker.add(new Option(`${item.callsign || item.icao24} / ${item.icao24}`, item.icao24)));
  picker.value = plane ? plane.icao24 : '';
  $('selected-plane-icon').style.setProperty('--heading', `${finite(plane?.true_track) ? plane.true_track : 0}deg`);
  $('selected-callsign').textContent = plane?.callsign || (plane ? plane.icao24 : state.selectedLabel || 'Select an aircraft');
  $('selected-identity').textContent = plane ? plane.icao24 : state.selected ? 'No position in this frame' : 'Choose a marker on the map.';
  renderMeasurement('selected-altitude', plane?.baro_altitude, 'm');
  renderMeasurement('selected-speed', finite(plane?.velocity) ? plane.velocity * 3.6 : null, 'km/h');
  renderMeasurement('selected-vertical', plane?.vertical_rate, 'm/s', 1);
  renderMeasurement('selected-track', plane?.true_track, 'deg');
  const info = aircraftDetails(state.selected);
  $('selected-type').textContent = info?.model || info?.typecode ? [info.model, info.typecode && `(${info.typecode})`].filter(Boolean).join(' ') : 'Unknown';
  $('selected-type').dataset.shape = selectedShape();
  $('selected-registration').textContent = info?.registration || 'Unknown';
  $('selected-operator').textContent = info?.operator || 'Unknown';
  $('selected-country').textContent = plane?.registration_country || 'Unavailable';
  $('selected-geo-altitude').textContent = finite(plane?.geo_altitude) ? `${number(plane.geo_altitude)} m` : 'Unavailable';
  $('selected-squawk').textContent = plane?.squawk || 'Unavailable';
  $('selected-position-time').textContent = plane ? `${utc(plane.time_position)} UTC` : 'Unavailable';
  const missing = plane ? ['baro_altitude', 'velocity', 'true_track', 'vertical_rate'].filter((key) => plane[key] === null).length : 0;
  const quality = $('quality-note');
  quality.classList.toggle('is-stale', Boolean(plane?.position_stale));
  quality.lastElementChild.textContent = !plane ? 'Choose an available aircraft or move the recording timeline.' : plane.position_stale ? `Position is ${number(plane.position_age_seconds)} seconds older than this frame. Treat it as stale.` : missing ? `${missing} telemetry field${missing === 1 ? ' is' : 's are'} unavailable. Missing values are not treated as zero.` : 'Telemetry is present for this recorded frame. This is not a model assessment.';
  renderAircraftProfile(plane);
  renderModel(plane);
  $('trail-caption').textContent = plane ? `The amber trail shows where ${plane.callsign || plane.icao24} was observed up to this frame. It is not a predicted route.` : 'A trail shows observed positions, not a predicted route.';
}

// Type and registration (OpenSky aircraft database subset for the bundled aircraft).
const aircraftInfo = { source: null, aircraft: {} };
function aircraftDetails(icao) { return icao ? aircraftInfo.aircraft[icao] ?? null : null; }
function selectedShape() { const info = aircraftDetails(state.selected); return typeShape(info?.typecode, info?.aircraft_class); }
fetch(STATIC_SITE ? '/aircraft.json' : '/api/aircraft', { cache: 'no-cache' })
  .then((response) => (response.ok ? response.json() : null))
  .then((body) => {
    if (!body || typeof body.aircraft !== 'object') return;
    Object.assign(aircraftInfo, body);
    if (body.source) $('aircraft-source').textContent = `Aircraft details: ${body.source}, crowdsourced, may be incomplete.`;
    if (state.data) render();
  })
  .catch(() => { /* details stay Unknown */ });

// ---- 3D model: three.js loads only when the switch is turned on ---------------------------
const model3d = { preview: null, failed: false, loading: null };
const SHAPE_NAMES = { narrowbody: 'narrowbody jet', widebody: 'widebody jet', regional: 'regional jet', business: 'business jet', turboprop: 'turboprop', light: 'light aircraft', helicopter: 'helicopter', generic: 'generic airliner' };
function loadModel3d() {
  model3d.loading ??= import('./model3d.js').then((module) => {
    model3d.preview = module.createPreview($('model-preview'), reduceMotion);
    map.setModelLayer(module.createAircraftLayer(ALTITUDE_EXAGGERATION));
  }).catch(() => { model3d.failed = true; });
  return model3d.loading;
}
function renderModel(plane) {
  const on = features.get('model3d');
  $('model-panel').hidden = !on;
  $('model-status-short').textContent = on ? 'On' : 'Off';
  $('model-preview').hidden = !model3d.preview;
  if (!on) { model3d.preview?.stop(); map.setModel(null); return; }
  if (model3d.failed) { $('model-status').textContent = '3D model unavailable on this device'; return; }
  if (!model3d.preview) { $('model-status').textContent = 'Loading 3D model'; return; }
  const shape = selectedShape();
  if (!plane) { model3d.preview.show(shape, null); map.setModel(null); $('model-status').textContent = `Generic ${SHAPE_NAMES[shape]} shape. Aircraft not in this frame.`; return; }
  model3d.preview.show(shape, plane.true_track);
  map.setModel({ lon: plane.longitude, lat: plane.latitude, altitude: plane.baro_altitude, track: plane.true_track, shape });
  const altitude = finite(plane.baro_altitude) ? 'Shown in 3D view at altitude ×8.' : 'Altitude unavailable: drawn at ground level in 3D view.';
  $('model-status').textContent = `Generic ${SHAPE_NAMES[shape]} shape, not the exact airframe. ${altitude}`;
}
$('model3d').addEventListener('change', (event) => features.set('model3d', event.target.checked));
features.onChange((name, on) => {
  if (name !== 'model3d') return;
  $('model3d').checked = on;
  if (on) loadModel3d().then(() => render());
  render();
});

function renderAircraftProfile(plane) {
  const figure = $('profile');
  figure.hidden = !state.selected || !state.data;
  if (figure.hidden || !figure.open) { $('profile-chart').replaceChildren(); return; }
  const series = profileSeries(state.data.frames, state.index, state.selected, TRAIL_FRAMES);
  const frame = currentFrame();
  // Only alerts already visible at this frame; their own rule threshold is drawn.
  const alerts = frame && state.dataset ? state.data.alerts.filter((entry) => entry.opened.icao24 === state.selected && visibleAt(entry.opened, frame)).map((entry) => entry.opened) : [];
  const descent = alerts.filter((alert) => alert.alert_type === 'unusual_descent').at(-1);
  renderProfile($('profile-chart'), series, { alerts, threshold: descent?.evidence?.threshold_descent_rate_mps ?? null });
  figure.querySelector('.table-view').hidden = series.length < 2;
  const cell = (value, scale = 1, digits = 0) => (finite(value) ? number(value * scale, digits) : '—');
  $('profile-table').replaceChildren(...series.slice(-12).reverse().map((point) => {
    const row = document.createElement('tr');
    [utc(point.t), cell(point.alt), cell(point.speed, 3.6), cell(point.vr, 1, 1)].forEach((text) => { const td = document.createElement('td'); td.textContent = text; row.append(td); });
    return row;
  }));
  if (!plane) figure.querySelector('summary small').textContent = 'aircraft not in this frame; earlier observations shown';
  else figure.querySelector('summary small').textContent = 'observed up to this frame, gaps are missing values';
}
features.onChange((name, on) => { if (name === 'profile') { $('profile').open = on; render(); } });
$('profile').addEventListener('toggle', () => features.set('profile', $('profile').open));

// ---- alerts: lifecycle events become intervals; visibility never uses later frames ------
function buildAlerts(events) {
  const alerts = new Map();
  for (const event of events ?? []) {
    if (!event.alert_id) continue;
    const entry = alerts.get(event.alert_id) ?? { id: event.alert_id, opened: null, updates: [], closed: null };
    if (event.event === 'opened') entry.opened = event;
    else if (event.event === 'updated') entry.updates.push(event);
    else if (event.event === 'closed') entry.closed = event;
    alerts.set(event.alert_id, entry);
  }
  return [...alerts.values()].filter((entry) => entry.opened);
}
function visibleAt(event, frame) { return event.source_api_time <= frame.time && event.event_time <= frame.completed_at; }
function closedAt(entry, frame) { return Boolean(entry.closed && entry.closed.event_time <= frame.completed_at); }
function activeAlerts(frame) {
  if (!frame || !state.data?.alerts) return [];
  return state.data.alerts.filter((entry) => visibleAt(entry.opened, frame) && !closedAt(entry, frame))
    .map((entry) => entry.updates.filter((update) => visibleAt(update, frame)).at(-1) ?? entry.opened);
}
function topActive(frame) {
  // One entry per aircraft (highest severity, newest), capped to a working-memory budget.
  const best = new Map();
  for (const alert of activeAlerts(frame)) {
    const current = best.get(alert.icao24);
    if (!current || SEVERITY[alert.severity] > SEVERITY[current.severity] || (alert.severity === current.severity && alert.source_api_time > current.source_api_time)) best.set(alert.icao24, alert);
  }
  return [...best.values()].sort((a, b) => SEVERITY[b.severity] - SEVERITY[a.severity] || b.source_api_time - a.source_api_time).slice(0, 5);
}
function previewCandidates(frame) {
  if (!frame) return [];
  const analysis = state.data?.analysis;
  return (analysis?.events ?? []).filter((event) => event.source_api_time <= frame.time && event.event_time <= frame.completed_at && event.source_attempt_id <= frame.attempt_id).reverse();
}

function evidenceEntry(event, active) {
  const details = document.createElement('details'); details.className = `evidence-entry${active ? ' is-active' : ''}`;
  details.dataset.severity = event.severity ?? 'info';
  const summary = document.createElement('summary');
  const symbol = document.createElement('span'); symbol.className = 'candidate-symbol'; symbol.innerHTML = icon('warning');
  const heading = document.createElement('span'); heading.className = 'candidate-heading'; heading.append(document.createTextNode(TITLES[event.alert_type] || 'Recorded observation'));
  const metadata = document.createElement('small'); metadata.textContent = `${event.icao24} / ${utc(event.source_api_time)} UTC${event.severity ? ` / ${event.severity}` : ''}`; heading.append(metadata);
  const chevron = document.createElement('span'); chevron.className = 'candidate-chevron'; chevron.innerHTML = icon('chevron');
  summary.append(symbol, heading, chevron);
  const body = document.createElement('div'); body.className = 'candidate-body';
  const evidence = document.createElement('p'); evidence.textContent = event.physical_evidence; body.append(evidence);
  const limitation = document.createElement('p'); limitation.textContent = event.limitations?.[0] || 'This screening candidate is not a verified incident.'; body.append(limitation);
  const jumpable = state.dataset && event.alert_id;
  const show = document.createElement('button'); show.type = 'button'; show.className = 'show-aircraft'; show.textContent = jumpable ? 'Show on map' : 'Select aircraft';
  show.addEventListener('click', () => (jumpable ? jumpToAlert(event.alert_id) : selectAircraft(event.icao24)));
  body.append(show);
  details.append(summary, body);
  return details;
}
function emptyBox(title, text) {
  const box = document.createElement('div'); box.className = 'empty-evidence';
  const strong = document.createElement('strong'); strong.textContent = title;
  const description = document.createElement('p'); description.textContent = text;
  box.append(strong, description); return box;
}
function answerKey(frame) {
  const details = document.createElement('details'); details.className = 'answer-key';
  const summary = document.createElement('summary'); summary.textContent = 'Injected anomalies (answer key)';
  const list = document.createElement('ul');
  const names = { holding_pattern: 'Holding orbit', unusual_descent: 'Rapid descent', signal_loss: 'Contact loss' };
  for (const item of state.data.injected ?? []) {
    const entry = document.createElement('li');
    const started = frame && item.start_api_time <= frame.time;
    entry.textContent = `${names[item.label] ?? item.label} on ${item.icao24} from ${utc(item.start_api_time)} UTC${started ? '' : ' (not yet started)'}`;
    list.append(entry);
  }
  const note = document.createElement('p'); note.textContent = 'Synthetic anomalies injected into the real recording for demonstration; all other traffic is recorded.';
  details.append(summary, note, list);
  return details;
}

/** Sidebar: alerts active at this frame (bundles) or recent rule candidates (local preview). */
function renderEvidence() {
  const frame = currentFrame();
  const list = $('evidence-list');
  const open = new Set([...list.querySelectorAll('details[open]')].map((item) => item.dataset.key));
  const previous = new Set([...list.querySelectorAll('details[data-key]')].map((item) => item.dataset.key));
  const firstPaint = !state.evidencePainted; state.evidencePainted = true;
  const keyOpen = list.querySelector('.answer-key')?.open;
  list.replaceChildren();
  if (state.dataset) {
    const active = topActive(frame);
    const total = new Set(activeAlerts(frame).map((alert) => alert.icao24)).size;
    $('active-title').textContent = 'Active alerts';
    $('candidate-count').textContent = String(total);
    if (state.playing && total > (state.lastAlertCount ?? 0)) replay($('alerts-count'), 'is-bumped');
    state.lastAlertCount = total;
    $('alerts-count').textContent = String(total);
    $('analysis-caption').textContent = total > active.length ? `Showing the ${active.length} most severe of ${total} aircraft with alerts. Rules and Isolation Forest, computed poll by poll.` : 'Rules and Isolation Forest, computed poll by poll. An alert appears once its evidence existed at this frame.';
    if (active.length) {
      active.forEach((event) => {
        const entry = evidenceEntry(event, true);
        entry.dataset.key = event.alert_id;
        entry.open = open.has(event.alert_id);
        if (!firstPaint && !previous.has(event.alert_id)) entry.classList.add('is-new');
        list.append(entry);
      });
    } else list.append(emptyBox('No active alerts at this frame', 'No rule or model alert is active. This does not establish that the airspace was normal.'));
    if (state.data.kind === 'synthetic_scenario') { const key = answerKey(frame); key.open = Boolean(keyOpen); list.append(key); }
    return;
  }
  const analysis = state.data?.analysis;
  const events = previewCandidates(frame);
  $('active-title').textContent = 'Recorded candidates';
  $('candidate-count').textContent = analysis?.available ? String(events.length) : '—';
  $('alerts-count').textContent = '';
  $('analysis-caption').textContent = analysis?.available ? `Recent history from analysis through ${utc(analysis.as_of_time)} UTC.` : 'Rule analysis has not been loaded for this recording.';
  if (!events.length) {
    list.append(emptyBox(analysis?.available ? 'No earlier candidates loaded' : 'Evidence is not available yet', analysis?.available ? 'There are no candidates in the loaded history before this frame. This does not establish that the airspace was normal.' : 'Recorded candidates will appear here after rule analysis is available. Aircraft measurements can still be inspected.'));
    return;
  }
  events.slice(0, 6).forEach((event) => list.append(evidenceEntry(event, false)));
}

/** Alerts view: every alert opened up to this frame, newest first, with its status now. */
function alertPosition(icao, event, frame) {
  // Where to draw the alert on the scope: now if visible, else the last known position up to now.
  const at = (plane) => plane && finite(plane.longitude) && finite(plane.latitude) ? { lon: plane.longitude, lat: plane.latitude } : null;
  const live = at(frame.aircraft.find((plane) => plane.icao24 === icao));
  if (live) return { ...live, live: true };
  const e = event.evidence ?? {};
  if (finite(e.last_longitude_deg) && finite(e.last_latitude_deg)) return { lon: e.last_longitude_deg, lat: e.last_latitude_deg, live: false };
  const frames = state.data?.frames ?? [];
  for (let i = state.index - 1; i >= Math.max(0, state.index - 40); i -= 1) {
    const past = at(frames[i].aircraft.find((plane) => plane.icao24 === icao));
    if (past) return { ...past, live: false };
  }
  return null;
}
function renderAlertLog(entering = false) {
  if (state.view !== 'alerts') return;
  const frame = currentFrame();
  let rows = [];
  if (frame && state.dataset) {
    rows = state.data.alerts.filter((entry) => visibleAt(entry.opened, frame)).map((entry) => {
      const latest = entry.updates.filter((update) => visibleAt(update, frame)).at(-1) ?? entry.opened;
      const closed = closedAt(entry, frame);
      return { id: entry.id, event: latest, opened: entry.opened, closed: closed ? entry.closed : null, status: closed ? `Closed ${utc(entry.closed.event_time)}` : 'Active', active: !closed };
    });
  } else if (frame) {
    rows = previewCandidates(frame).map((event) => ({ id: `${event.icao24}-${event.source_api_time}-${event.alert_type}`, event, opened: event, closed: null, status: 'Recorded', active: false }));
  }
  rows.sort((a, b) => b.opened.source_api_time - a.opened.source_api_time);
  if (frame) rows.forEach((row) => { row.position = alertPosition(row.event.icao24, row.event, frame); });
  const activeCount = rows.filter((row) => row.active).length;
  $('alerts-summary').textContent = !frame ? 'No recording loaded.' : `${rows.length} alert${rows.length === 1 ? '' : 's'} opened up to ${utc(frame.time)} UTC${state.dataset ? `, ${activeCount} still active` : ''}. Later alerts appear as the timeline moves.`;
  const allFrames = state.data?.frames ?? [];
  renderTraffic($('traffic-body'), { series: frame ? trafficSeries(allFrames, state.index) : [], histogram: altitudeHistogram(frame), start: allFrames[0]?.time, end: allFrames.at(-1)?.time });
  board.render({
    frame, frames: state.data?.frames ?? [], rows, selected: state.selected,
    bbox: state.data?.bbox ?? { lomin: 16.1, lamin: 45.7, lomax: 22.9, lamax: 48.6 },
    emptyText: 'No alerts up to this frame. This does not establish that the airspace was normal.',
  }, { entering: entering && !reduceMotion(), animate: state.playing && !reduceMotion() });
}

// ---- jump to an alert: its opening frame, the aircraft and the evidence -------------------
const EARTH_M_PER_DEG = 111320;
function overlayFor(event, frames, index) {
  const features = [];
  const point = (coordinates, properties) => features.push({ type: 'Feature', properties, geometry: { type: 'Point', coordinates } });
  const e = event.evidence ?? {};
  const plane = frames[index]?.aircraft.find((item) => item.icao24 === event.icao24);
  if (event.alert_type === 'signal_loss' && finite(e.last_longitude_deg) && finite(e.last_latitude_deg)) {
    const last = [e.last_longitude_deg, e.last_latitude_deg];
    point(last, { kind: 'last' });
    if (finite(e.last_velocity_mps) && finite(e.last_track_deg) && finite(e.contact_gap_seconds)) {
      // Display-only constant-track projection over the silent interval, as the rule assumes.
      const distance = e.last_velocity_mps * e.contact_gap_seconds, bearing = e.last_track_deg * Math.PI / 180;
      const projected = [last[0] + (distance * Math.sin(bearing)) / (EARTH_M_PER_DEG * Math.cos(last[1] * Math.PI / 180)), last[1] + (distance * Math.cos(bearing)) / EARTH_M_PER_DEG];
      features.push({ type: 'Feature', properties: { kind: 'projection' }, geometry: { type: 'LineString', coordinates: [last, projected] } });
      point(projected, { kind: 'projected', label: 'Projection, not observed' });
    }
  } else if (event.alert_type === 'unusual_descent') {
    const from = event.source_api_time - (finite(e.confirmed_duration_seconds) ? e.confirmed_duration_seconds : 0) - 15;
    const path = frames.slice(Math.max(0, index - 40), index + 1).filter((frame) => frame.time >= from)
      .map((frame) => frame.aircraft.find((item) => item.icao24 === event.icao24)).filter((item) => item && finite(item.longitude)).map((item) => [item.longitude, item.latitude]);
    if (path.length > 1) features.push({ type: 'Feature', properties: { kind: 'segment' }, geometry: { type: 'LineString', coordinates: path } });
    if (plane) point([plane.longitude, plane.latitude], { kind: 'focus' });
  } else if (plane) point([plane.longitude, plane.latitude], { kind: 'focus' });
  return { type: 'FeatureCollection', features };
}
function jumpToAlert(alertId) {
  const entry = state.data?.alerts?.find((alert) => alert.id === alertId);
  if (!entry) return;
  const opened = entry.opened, frames = state.data.frames;
  // The first frame at which the alert was already known: never earlier than its evidence.
  const index = frames.findIndex((frame) => frame.time >= opened.source_api_time && frame.completed_at >= opened.event_time);
  if (index === -1) { $('announcer').textContent = 'This alert opened outside the loaded frames.'; return; }
  pause(); state.mode = state.data.kind === 'live' && index === frames.length - 1 ? 'live' : 'replay'; state.index = index;
  setView('map');
  selectAircraft(opened.icao24, { keepEvidence: true });
  const collection = overlayFor(opened, frames, index);
  state.evidence = { id: alertId, index };
  map.showEvidence(collection);
  const focus = collection.features.find((feature) => feature.geometry.type === 'Point');
  if (focus) map.flyToAircraft(...focus.geometry.coordinates);
  $('announcer').textContent = `Showing ${TITLES[opened.alert_type] ?? 'alert'} for ${opened.icao24} at ${utc(frames[index].time)} UTC`;
}

// ---- frame rendering -------------------------------------------------------------------
function render() {
  const frame = currentFrame();
  // Evidence exists only from the alert's frame on (never earlier) and fades after the trail window.
  if (state.evidence && (state.index < state.evidence.index || state.index - state.evidence.index > TRAIL_FRAMES)) clearEvidenceState();
  followFrame();
  const aircraft = visibleAircraft();
  // An automatic pick follows the frame; a pick made by the user is kept even when it leaves.
  const autoStale = !state.userSelected && state.selected && !aircraft.some((plane) => plane.icao24 === state.selected);
  if ((!state.selected || autoStale) && aircraft.length) { state.selected = aircraft[0].icao24; state.selectedLabel = aircraft[0].callsign || aircraft[0].icao24; state.userSelected = false; }
  const trails = new Map();
  const first = state.dataset ? Math.max(0, state.index - TRAIL_FRAMES) : 0;
  const seen = new Map();
  (state.data?.frames ?? []).slice(first, state.index + 1).forEach((past) => past.aircraft.forEach((plane) => {
    if (plane.position_stale) return;
    // A gap of more than two minutes starts a new trail instead of joining distant points.
    let positions = trails.get(plane.icao24) ?? [];
    if (seen.has(plane.icao24) && plane.time_position - seen.get(plane.icao24) > 120) positions = [];
    seen.set(plane.icao24, plane.time_position);
    const last = positions.at(-1);
    if (!last || last[0] !== plane.longitude || last[1] !== plane.latitude) positions.push([plane.longitude, plane.latitude, finite(plane.baro_altitude) ? plane.baro_altitude : null]);
    trails.set(plane.icao24, positions);
  }));
  const active = state.dataset ? activeAlerts(frame) : [];
  const flagged = new Map();
  active.forEach((alert) => { if (!flagged.has(alert.icao24) || SEVERITY[alert.severity] > SEVERITY[flagged.get(alert.icao24)]) flagged.set(alert.icao24, alert.severity); });
  const present = new Set((frame?.aircraft ?? []).map((plane) => plane.icao24));
  const ghosts = active.filter((alert) => alert.alert_type === 'signal_loss' && !present.has(alert.icao24) && finite(alert.evidence?.last_latitude_deg))
    .map((alert) => ({ icao24: alert.icao24, latitude: alert.evidence.last_latitude_deg, longitude: alert.evidence.last_longitude_deg }));
  renderDensity();
  scheduleLinkWrite();
  map.update(aircraft, trails, state.selected, state.data?.bbox ?? { lomin: 16.1, lamin: 45.7, lomax: 22.9, lamax: 48.6 }, state.data?.airports ?? [], flagged, ghosts);
  $('visible-count').textContent = frame ? `${aircraft.length} aircraft` : 'Positions unavailable';
  $('map-empty').hidden = aircraft.length > 0 || !state.data;
  $('map-time').textContent = frame ? `${utc(frame.time)} UTC` : 'Recorded positions unavailable';
  const frames = state.data?.frames ?? [];
  $('timeline').max = String(Math.max(0, frames.length - 1));
  $('timeline').value = String(state.index);
  $('timeline').style.setProperty('--progress', `${frames.length > 1 ? (state.index / (frames.length - 1)) * 100 : 0}%`);
  $('timeline').disabled = frames.length < 2;
  $('timeline').setAttribute('aria-valuetext', frame ? `${utc(frame.time)} UTC` : 'No frames');
  $('play-toggle').disabled = frames.length < 2;
  $('play-toggle').setAttribute('aria-label', state.playing ? 'Pause recording' : 'Play recording');
  $('play-toggle').innerHTML = `<span class="icon">${icon(state.playing ? 'pause' : 'play')}</span>`;
  $('selected-time').replaceChildren(document.createTextNode(frame ? utc(frame.time) : '--:--:--'));
  const utcLabel = document.createElement('small'); utcLabel.textContent = 'UTC'; $('selected-time').append(utcLabel);
  $('selected-time').title = frame ? new Date(frame.time * 1000).toISOString() : '';
  $('timeline-start').textContent = frames.length ? utc(frames[0].time, false) : '--:--';
  $('timeline-end').textContent = frames.length ? utc(frames.at(-1).time, false) : '--:--';
  const isLive = state.data?.kind === 'live';
  $('timeline-window').textContent = frames.length > 1 ? `${Math.round((frames.at(-1).time - frames[0].time) / 60)} min ${isLive ? 'live' : state.dataset ? 'recorded' : 'loaded'}` : isLive ? 'Waiting for polls' : 'Recent frames';
  // In live mode the button returns to the newest frame; for a plain recording it reloads it.
  const following = isLive ? state.mode === 'live' : state.mode === 'latest';
  $('follow-latest').hidden = state.dataset && !isLive;
  $('follow-latest').textContent = isLive ? (following ? 'Following live' : 'Back to live') : 'Latest frame';
  $('follow-latest').classList.toggle('is-active', following);
  $('follow-latest').setAttribute('aria-pressed', String(following));
  renderSource(); renderAircraft(aircraft); renderEvidence(); renderAlertLog();
  if (frame) {
    weather.sync(frame.time);
    $('weather-time').textContent = `at ${utc(frame.time, false)} UTC`;
    if ($('weather-temperature').checked) renderTemperature();
  }
}

const STOP_REASONS = {
  credits_exhausted: 'API credits are used up', duration_reached: 'the session time limit was reached',
  next_poll_after_deadline: 'the session time limit was reached', failure_limit: 'too many polls failed in a row',
  non_retryable_error: 'OpenSky rejected the request (check the credentials)', max_polls_reached: 'the poll limit was reached',
  stopped: 'the server stopped', collector_error: 'the collector failed',
};
function liveHealth() {
  const status = state.live.status;
  if (!status) return { state: 'loading', label: 'Connecting to live feed' };
  if (state.live.failed) return { state: 'source_interrupted', label: 'Local server unreachable', notice: 'The local server does not answer. The last received frames stay on screen; live updates resume when it is back.' };
  const now = Date.now() / 1000 + state.live.offset;
  const last = status.last_poll;
  if (status.state === 'waiting' && status.wait_reason === 'daily_limit') return { state: 'stopped', label: 'Live paused', notice: "Today's OpenSky budget for this public demo is used. Live polling resumes at 00:00 UTC; the recorded replays stay available." };
  if (status.state === 'waiting' || status.state === 'starting') return { state: 'loading', label: 'Starting live feed', notice: status.polls ? 'Live polling was paused while nobody watched. The gap is shown as a source interval, not as aircraft disappearing.' : undefined };
  if (status.state === 'stopped') return { state: 'stopped', label: 'Live stopped', notice: `Live polling stopped because ${STOP_REASONS[status.stop_reason] ?? 'of an unknown reason'}. The frames received so far can still be replayed.` };
  if (last && last.outcome !== 'success') return { state: 'source_interrupted', label: 'Source unavailable', notice: `The last OpenSky poll failed (${last.http_status ? `HTTP ${last.http_status}` : last.outcome.replaceAll('_', ' ')}). This is a provider problem, not aircraft disappearing: contact-loss alerts are paused until polls succeed.` };
  if (status.last_success_completed_at && now - status.last_success_completed_at > 3 * status.interval_seconds) return { state: 'source_interrupted', label: 'Live feed delayed', notice: `No successful poll since ${utc(status.last_success_completed_at)} UTC. Positions on screen are stale.` };
  return { state: 'live', label: 'Live' };
}
function liveCaption() {
  const status = state.live.status;
  if (!status?.last_poll) return 'Waiting for the first OpenSky poll';
  const now = Date.now() / 1000 + state.live.offset;
  const next = status.next_poll_at ? Math.max(0, Math.round(status.next_poll_at - now)) : null;
  const parts = [`OpenSky, last poll ${utc(status.last_poll.completed_at)} UTC`];
  if (status.state !== 'stopped' && next !== null) parts.push(`next in ${next} s`);
  if (finite(status.last_poll.remaining_credits)) parts.push(`${number(status.last_poll.remaining_credits)} credits left`);
  return parts.join(', ');
}
function renderSource() {
  if (state.data?.kind === 'live') {
    const health = liveHealth();
    $('source-badge').replaceChildren(document.createElement('span'), document.createTextNode(health.label));
    $('source-badge').dataset.state = health.state;
    $('source-caption').textContent = liveCaption();
    $('notice').hidden = !health.notice;
    if (health.notice) $('notice').textContent = health.notice;
    return;
  }
  const source = state.data?.source;
  const badge = $('source-badge');
  const labels = { fresh_recording: 'Recording updates', saved_recording: 'Saved recording', source_interrupted: 'Source interrupted', source_clock_unknown: 'Source time uncertain', no_recording: 'No recording loaded', no_usable_frames: 'No usable frames' };
  const label = state.dataset ? (state.data.kind === 'synthetic_scenario' ? 'Synthetic scenario' : 'Recorded replay') : state.mode === 'replay' ? 'Recording replay' : labels[source?.status] || 'Loading recording';
  badge.replaceChildren(document.createElement('span'), document.createTextNode(label));
  badge.dataset.state = state.data?.kind === 'synthetic_scenario' ? 'synthetic' : state.mode === 'replay' ? 'replay' : source?.status ?? 'loading';
  const frames = state.data?.frames ?? [];
  $('source-caption').textContent = state.dataset && frames.length
    ? `${state.data.kind === 'synthetic_scenario' ? 'Recording with injected anomalies' : 'Bundled recording'}, ${dateUtc(frames[0].time)}–${utc(frames.at(-1).time, false)} UTC`
    : currentFrame() ? `Captured ${dateUtc(currentFrame().time)} UTC` : 'The preview needs a local recording.';
}

// ---- data loading ------------------------------------------------------------------------
function expandBundle(bundle) {
  const columns = bundle.columns;
  const frames = bundle.frames.map((frame) => ({
    ...frame,
    aircraft: frame.aircraft.map((values) => {
      const plane = Object.fromEntries(columns.map((name, index) => [name, values[index]]));
      plane.position_age_seconds = frame.time - plane.time_position;
      plane.position_stale = plane.position_age_seconds > 30;
      return plane;
    }),
  }));
  return { ...bundle, frames, source: { ...bundle.source, status: 'bundled_replay' }, alerts: buildAlerts(bundle.alerts) };
}
async function readBundle(response) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  // The local server sends Content-Encoding: gzip; a static host serves the raw .gz file.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return JSON.parse(new TextDecoder().decode(bytes));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}
async function loadBundle(id) {
  pause();
  const item = state.replays.find((replay) => String(replay.id) === String(id));
  const response = await fetch(item?.url ?? `/api/replay/${id}`, { cache: 'no-cache' });
  if (!response.ok) throw new Error('Replay bundle unavailable');
  state.data = expandBundle(await readBundle(response));
  state.datasetId = String(id);
  if (state.evidence) clearEvidenceState();
  state.dataset = true; state.mode = 'replay'; state.index = 0; state.selected = null; state.userSelected = false;
  if (state.following) setFollowing(false);
  $('notice').hidden = true;
  render();
}
// ---- live mode (local server started with --live) --------------------------------------------
const LIVE_POLL_MS = 5000;
const LIVE_MAX_FRAMES = 480;
function expandFrames(frames, columns) { return expandBundle({ columns, frames, alerts: [], source: {} }).frames; }
function applyLive(body) {
  state.live.status = body.status; state.live.failed = false;
  state.live.offset = body.server_time - Date.now() / 1000;
  state.live.seq = body.seq;
  const frames = expandFrames(body.frames, body.columns);
  if (body.reset || state.data?.kind !== 'live') {
    state.data = { ...body, kind: 'live', frames, rawAlerts: body.alerts, alerts: buildAlerts(body.alerts), source: { ...body.source, status: 'live' } };
    state.index = Math.max(0, frames.length - 1);
    render();
    return;
  }
  state.data.status = body.status;
  if (!frames.length && !body.alerts.length) { renderSource(); return; } // nothing new: only the clock moved
  const atEnd = state.index >= state.data.frames.length - 1;
  state.data.frames.push(...frames);
  const extra = state.data.frames.length - LIVE_MAX_FRAMES;
  if (extra > 0) {
    state.data.frames.splice(0, extra); state.index = Math.max(0, state.index - extra);
    if (state.evidence) { state.evidence.index -= extra; if (state.evidence.index < 0) clearEvidenceState(); }
  }
  state.data.rawAlerts.push(...body.alerts);
  state.data.alerts = buildAlerts(state.data.rawAlerts);
  state.data.status = body.status;
  if (frames.length && state.mode === 'live' && !state.playing && atEnd) {
    // Glide to the new poll like playback does; the values shown are the polled ones.
    if (!reduceMotion()) map.glideNext(1400);
    state.index = state.data.frames.length - 1;
  }
  render();
}
async function pollLive(initial = false) {
  if (!initial && state.data?.kind !== 'live') return;
  try {
    const response = await fetch(`${LIVE_API}/api/live?after=${initial ? 0 : state.live.seq}`, { cache: 'no-store' });
    if (!response.ok) throw new Error('Live feed unavailable');
    const body = await response.json();
    if (!initial && state.data?.kind !== 'live') return; // switched to a replay meanwhile
    applyLive(body);
  } catch {
    state.live.failed = true;
    if (state.data?.kind === 'live') renderSource();
    else throw new Error('Live feed unavailable');
  }
}
async function loadLive() {
  pause();
  state.dataset = true; state.mode = 'live'; state.selected = null; state.userSelected = false;
  state.datasetId = 'live';
  if (state.evidence) clearEvidenceState();
  if (state.following) setFollowing(false);
  state.data = null;
  await pollLive(true);
}
window.setInterval(() => pollLive(), LIVE_POLL_MS);
window.setInterval(() => { if (state.data?.kind === 'live') renderSource(); }, 1000);
async function liveAvailable() {
  if (STATIC_SITE && !LIVE_API) return false;
  try {
    // A sleeping hosted server can take long to wake; the replays must not wait for it.
    const response = await fetch(`${LIVE_API}/api/health`, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    return response.ok && (await response.json()).live === true;
  } catch { return false; }
}

async function loadReplays() {
  state.live.available = await liveAvailable();
  try {
    const response = await fetch(STATIC_SITE ? '/replays/index.json' : '/api/replays', { cache: 'no-cache' });
    const replays = response.ok ? await response.json() : [];
    const list = Array.isArray(replays) ? replays : [];
    if (!list.length && !state.live.available) {
      if (STATIC_SITE) throw new Error('No replay bundles');
      return false;
    }
    state.replays = list;
    const picker = $('dataset-select');
    const options = list.map((item) => new Option(`${item.kind === 'synthetic_scenario' ? 'Synthetic scenario' : 'Recorded'}, ${dateUtc(item.first_api_time)}`, String(item.id)));
    if (state.live.available) options.unshift(new Option('Live, OpenSky', 'live'));
    picker.replaceChildren(...options);
    $('dataset-picker').hidden = options.length < 2;
    const link = readLink(location.search, [...list.map((item) => item.id), ...(state.live.available ? ['live'] : [])]);
    if (link.dataset && link.dataset !== 'live') {
      picker.value = link.dataset; await loadBundle(link.dataset);
    } else if (state.live.available) {
      try { await loadLive(); } catch {
        if (!list.length) throw new Error('No data');
        picker.value = String(list[0].id); await loadBundle(list[0].id);
      }
    } else await loadBundle(list[0].id);
    applyLink(link);
    return true;
  } catch {
    $('notice').hidden = false;
    $('notice').textContent = STATIC_SITE ? 'The bundled replay could not be loaded. Reload the page to try again.' : 'The bundled replay could not be loaded. Showing the local recording preview instead.';
    return false;
  }
}
async function refresh() {
  try {
    const response = await fetch('/api/preview', { cache: 'no-store' });
    if (!response.ok) throw new Error('Preview request failed');
    const data = await response.json();
    if (state.mode !== 'latest') return;
    state.data = data;
    state.index = Math.max(0, data.frames.length - 1);
    $('notice').hidden = true;
    render();
  } catch {
    $('notice').hidden = false;
    $('notice').textContent = 'The recording could not be refreshed. Showing any previously loaded frame. Check that the local server is running, then choose Latest frame.';
    $('source-badge').replaceChildren(document.createElement('span'), document.createTextNode('Refresh unavailable'));
    $('source-badge').dataset.state = 'source_interrupted';
  }
}

// ---- playback ----------------------------------------------------------------------------
function pause() { state.playing = false; window.clearTimeout(state.timer); state.timer = null; }
function scheduleNext() {
  if (!state.playing) return;
  const frames = state.data?.frames ?? [];
  if (state.index >= frames.length - 1) { pause(); if (state.data?.kind === 'live') state.mode = 'live'; render(); return; }
  const delay = Math.max(50, ((frames[state.index + 1].time - frames[state.index].time) * 1000) / Number($('playback-speed').value));
  // Aircraft move between recorded positions instead of jumping; values shown stay recorded.
  state.timer = window.setTimeout(() => { map.glideNext(Math.min(delay * .92, 1400)); state.index += 1; render(); scheduleNext(); }, delay);
  weather.prefetch(frames[state.index].time + 900); // the next weather slot, before playback reaches it
}

// ---- theme -------------------------------------------------------------------------------
function syncTheme() {
  const dark = theme() === 'dark';
  $('theme-toggle').setAttribute('aria-pressed', String(dark));
  $('theme-toggle').setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  document.querySelector('meta[name="theme-color"]').setAttribute('content', dark ? '#10212d' : '#ffffff');
}
function applyTheme(next) {
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('airspace-theme', next); } catch { /* storage may be unavailable */ }
  syncTheme();
  weather.setTheme(next);
  return map.setTheme(next);
}

// ---- events ------------------------------------------------------------------------------
$('aircraft-select').addEventListener('change', (event) => { if (event.target.value) selectAircraft(event.target.value); });
$('flight-search').addEventListener('input', (event) => {
  state.query = event.target.value.trim().toLowerCase();
  const match = visibleAircraft()[0];
  state.selected = match?.icao24 ?? null; state.selectedLabel = match?.callsign || match?.icao24 || ''; state.userSelected = Boolean(match);
  render();
});
$('fit-region').addEventListener('click', () => map.fitRegion());
$('view-3d').addEventListener('click', () => {
  const on = $('view-3d').getAttribute('aria-pressed') !== 'true';
  $('view-3d').setAttribute('aria-pressed', String(on));
  $('view-3d').setAttribute('aria-label', on ? 'Show flat map' : 'Show altitude in 3D');
  $('legend-columns').hidden = !on;
  map.set3D(on);
  $('announcer').textContent = on ? 'Altitude columns shown in a tilted view' : 'Flat map view';
  followFrame();
});
$('follow-aircraft').addEventListener('click', () => {
  if (state.following) { setFollowing(false, 'Stopped following'); return; }
  const plane = selectedPlane();
  if (!plane) { $('announcer').textContent = 'The selected aircraft has no position in this frame'; return; }
  setFollowing(true, `Following ${plane.callsign || plane.icao24}`);
  followFrame();
});
$('theme-toggle').addEventListener('click', (event) => {
  const next = theme() === 'dark' ? 'light' : 'dark';
  if (!document.startViewTransition || reduceMotion()) { applyTheme(next); return; }
  // The new chart opens as a circle from the toggle.
  const box = event.currentTarget.getBoundingClientRect();
  document.documentElement.style.setProperty('--theme-x', `${box.left + box.width / 2}px`);
  document.documentElement.style.setProperty('--theme-y', `${box.top + box.height / 2}px`);
  document.startViewTransition(() => applyTheme(next));
});
// ---- weather card ------------------------------------------------------------------
const SCALE = [RAMP[0][0] - 1, RAMP.at(-1)[0] + 1]; // -16 ... 26 °C, whole 2 °C bands
const scalePosition = (value) => `${(Math.max(SCALE[0], Math.min(SCALE[1], value)) - SCALE[0]) / (SCALE[1] - SCALE[0]) * 100}%`;
const celsius = (value) => `${value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)} °C`;
function buildScale() {
  for (let value = SCALE[0]; value < SCALE[1]; value += BAND) {
    const band = document.createElement('i');
    band.style.background = `rgb(${rampColor(value + BAND / 2).join(',')})`;
    $('temp-bands').append(band);
  }
  for (const value of [-10, 0, 10, 20]) {
    const tick = document.createElement('span');
    tick.style.left = scalePosition(value); tick.textContent = value < 0 ? `−${-value}` : String(value);
    $('temp-ticks').append(tick);
  }
  const unit = document.createElement('span'); unit.className = 'temp-unit'; unit.textContent = '°C'; $('temp-ticks').append(unit);
}
buildScale();
let pointer = null;
function renderTemperature() {
  const range = weather.range;
  $('temp-range').hidden = !range;
  if (range) { $('temp-range').style.left = scalePosition(range[0]); $('temp-range').style.right = `calc(100% - ${scalePosition(range[1])})`; }
  $('temp-span').textContent = range ? `${celsius(range[0])} to ${celsius(range[1])}` : $('temperature-status').dataset.state === 'error' ? 'Unavailable' : 'Loading';
  const atPointer = pointer ? weather.temperatureAt(pointer.lng, pointer.lat) : null;
  $('temp-pointer').textContent = atPointer === null ? (pointer && range ? 'No model value here' : 'Point at the map') : celsius(atPointer);
  $('temp-marker').hidden = atPointer === null;
  if (atPointer !== null) $('temp-marker').style.left = scalePosition(atPointer);
  const plane = currentFrame()?.aircraft.find((item) => item.icao24 === state.selected);
  const below = plane && finite(plane.longitude) && finite(plane.latitude) ? weather.temperatureAt(plane.longitude, plane.latitude) : null;
  $('temp-aircraft-label').textContent = plane ? `Ground below ${plane.callsign || plane.icao24}` : 'Ground below the selected aircraft';
  $('temp-aircraft').textContent = !plane ? 'No aircraft selected' : below === null ? 'No model value' : celsius(below);
}
map.onPointer = (lngLat) => { pointer = lngLat; if ($('weather-temperature').checked) renderTemperature(); };
function syncWeatherCard() {
  const clouds = $('weather-clouds').checked; const temperature = $('weather-temperature').checked;
  $('clouds-detail').hidden = !clouds; $('temperature-detail').hidden = !temperature;
  $('weather-hint').hidden = clouds || temperature;
  $('layers-card').classList.toggle('is-active', clouds || temperature || document.querySelector('#layers-card [data-feature]:checked') !== null);
  const credit = [clouds && 'Clouds: Meteosat © EUMETSAT', temperature && 'Temperature: Open-Meteo (CC BY 4.0)'].filter(Boolean).join('; ');
  $('weather-credit').textContent = credit; $('weather-credit').hidden = !credit;
  if (temperature) renderTemperature();
}
$('weather-clouds').addEventListener('change', (event) => { weather.setEnabled('clouds', event.target.checked); syncWeatherCard(); });
$('weather-temperature').addEventListener('change', (event) => { weather.setEnabled('temperature', event.target.checked); syncWeatherCard(); });
// Traffic switches only record the choice; each layer listens to the registry.
document.querySelectorAll('#layers-card [data-feature]').forEach((input) => {
  input.addEventListener('change', () => features.set(input.dataset.feature, input.checked));
});
// Layers menu: closed by default; the button counts the layers that are on.
const layersCard = $('layers-card');
function syncLayersCount() {
  const on = layersCard.querySelectorAll('input[type="checkbox"]:checked').length;
  $('layers-on').textContent = on ? `${on} on` : '';
}
layersCard.addEventListener('change', syncLayersCount);
features.onChange(() => syncLayersCount());
layersCard.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !layersCard.open) return;
  layersCard.open = false; $('layers-toggle').focus();
});
function renderDensity() {
  const frame = currentFrame();
  if (!features.get('density') || !frame) { map.showDensity(null); return; }
  const collection = density(state.data, state.index);
  map.showDensity(collection);
  $('density-detail').replaceChildren(Object.assign(document.createElement('p'), {
    textContent: `Traffic density up to ${utc(frame.time, false)} UTC: ${collection.features.length.toLocaleString('en-GB')} positions, one poll per minute from the start of the recording.`,
  }));
}
features.onChange((name, on) => {
  if (name !== 'density') return;
  $('density-detail').hidden = !on;
  renderDensity();
});

function renderBandLegend() {
  const detail = $('altcolour-detail');
  detail.replaceChildren(...[...ALTITUDE_BANDS, 'unknown'].map((band) => {
    const item = document.createElement('span'); item.className = 'band-item';
    const swatch = document.createElement('span'); swatch.className = 'band-swatch'; swatch.dataset.band = band;
    item.title = BAND_LABELS[band];
    item.append(swatch, document.createTextNode(BAND_SHORT[band]));
    return item;
  }));
  const note = document.createElement('p'); note.textContent = 'Barometric altitude, mean of each trail segment; missing altitude is dashed. In 3D view the selected trail is raised at altitude ×8.';
  detail.append(note);
}
features.onChange((name, on) => {
  if (name !== 'altcolour') return;
  if (on && !$('altcolour-detail').childElementCount) renderBandLegend();
  $('altcolour-detail').hidden = !on;
  map.setAltitudeColours(on);
});
features.onChange((name, on) => {
  const input = document.querySelector(`#layers-card [data-feature="${name}"]`);
  if (input) { input.checked = on; $(`${input.id}-status`).textContent = on ? 'On' : 'Off'; }
  syncWeatherCard();
});
$('dataset-select').addEventListener('change', (event) => {
  const load = event.target.value === 'live' ? loadLive() : loadBundle(event.target.value);
  load.catch(() => { $('notice').hidden = false; $('notice').textContent = event.target.value === 'live' ? 'The live feed could not be reached.' : 'This replay could not be loaded.'; });
});
$('timeline').addEventListener('input', (event) => {
  pause(); state.index = Number(event.target.value);
  // Moving back in a live session pauses following; reaching the newest frame resumes it.
  state.mode = state.data?.kind === 'live' && state.index >= state.data.frames.length - 1 ? 'live' : 'replay';
  render();
});
$('play-toggle').addEventListener('click', () => {
  if (state.playing) { pause(); render(); return; }
  state.mode = 'replay'; state.playing = true;
  if (state.index >= state.data.frames.length - 1) state.index = 0;
  render(); scheduleNext();
});
$('playback-speed').addEventListener('change', () => { if (state.playing) { window.clearTimeout(state.timer); scheduleNext(); } });
$('follow-latest').addEventListener('click', () => {
  pause();
  if (state.data?.kind === 'live') { state.mode = 'live'; state.index = Math.max(0, state.data.frames.length - 1); render(); return; }
  state.mode = 'latest'; refresh();
});
VIEWS.forEach((view) => $(`tab-${view}`).addEventListener('click', () => setView(view)));
document.querySelector('.views').addEventListener('keydown', (event) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const index = VIEWS.indexOf(state.view);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? VIEWS.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + VIEWS.length) % VIEWS.length;
  setView(VIEWS[next], true);
});
window.addEventListener('hashchange', () => setView(location.hash.slice(1)));
window.addEventListener('resize', placeIndicator);
document.addEventListener('keydown', (event) => {
  if (event.key === '/' && !event.target.closest('input, select, textarea, [contenteditable]')) {
    event.preventDefault();
    if (state.view !== 'map') setView('map');
    $('flight-search').focus();
  }
});

if (STATIC_SITE) document.querySelector('.local-tag').textContent = 'Public demo';
syncTheme();
setView(location.hash.slice(1) || 'map');
document.fonts?.ready.then(placeIndicator);
window.setInterval(() => { if (state.mode === 'latest' && !state.dataset) refresh(); }, 15000);
loadReplays().then((loaded) => { if (!loaded && !STATIC_SITE) refresh(); });
