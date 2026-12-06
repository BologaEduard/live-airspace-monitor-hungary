import './styles.css';
import { icon, planeIcon } from './icons.js';
import { AirspaceMap } from './map.js';

const $ = (id) => document.getElementById(id);
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const number = (value, digits = 0) => new Intl.NumberFormat('en-GB', { maximumFractionDigits: digits }).format(value);
const utc = (value, seconds = true) => finite(value) ? new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) }).format(new Date(value * 1000)) : 'Unavailable';
const dateUtc = (value) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(value * 1000));
// The public static build has no server: it reads the bundled replays as plain files.
const STATIC_SITE = import.meta.env.MODE === 'static';
const state = { replays: [], data: null, index: 0, selected: null, selectedLabel: '', query: '', mode: 'latest', playing: false, timer: null, dataset: false };
const TRAIL_FRAMES = 40; // about ten minutes of recorded positions
const SEVERITY = { critical: 3, warning: 2, info: 1 };
const TITLES = { unusual_descent: 'Descent profile', signal_loss: 'Contact gap', holding_pattern: 'Holding-like movement', emergency_squawk: 'Emergency code', kinematic_outlier: 'Unusual kinematics (Isolation Forest)' };

document.querySelectorAll('[data-icon]').forEach((element) => { element.innerHTML = icon(element.dataset.icon); });
$('search-icon').innerHTML = icon('search');
$('selected-plane-icon').innerHTML = planeIcon;
const theme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
const map = new AirspaceMap(selectAircraft, theme());

function currentFrame() { return state.data?.frames[state.index]; }
function visibleAircraft() {
  return (currentFrame()?.aircraft ?? []).filter((plane) => `${plane.callsign ?? ''} ${plane.icao24} ${plane.registration_country ?? ''}`.toLowerCase().includes(state.query));
}
function replay(element, className) {
  // Restart a one-shot CSS animation that answers a user action.
  element.classList.remove(className); void element.offsetWidth; element.classList.add(className);
}
function selectAircraft(id) {
  if (id !== state.selected) replay(document.querySelector('.flight-heading'), 'is-changed');
  state.selected = id;
  const plane = currentFrame()?.aircraft.find((item) => item.icao24 === id);
  state.selectedLabel = plane?.callsign || id;
  render();
  $('announcer').textContent = `Selected ${state.selectedLabel}`;
}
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
  $('selected-country').textContent = plane?.registration_country || 'Unavailable';
  $('selected-geo-altitude').textContent = finite(plane?.geo_altitude) ? `${number(plane.geo_altitude)} m` : 'Unavailable';
  $('selected-squawk').textContent = plane?.squawk || 'Unavailable';
  $('selected-position-time').textContent = plane ? `${utc(plane.time_position)} UTC` : 'Unavailable';
  const missing = plane ? ['baro_altitude', 'velocity', 'true_track', 'vertical_rate'].filter((key) => plane[key] === null).length : 0;
  const quality = $('quality-note');
  quality.classList.toggle('is-stale', Boolean(plane?.position_stale));
  quality.querySelector('p').textContent = !plane ? 'Choose an available aircraft or move the recording timeline.' : plane.position_stale ? `Position is ${number(plane.position_age_seconds)} seconds older than this frame. Treat it as stale.` : missing ? `${missing} telemetry field${missing === 1 ? ' is' : 's are'} unavailable. Missing values are not treated as zero.` : 'Telemetry is present for this recorded frame. This is not a model assessment.';
}

// ---- alerts: lifecycle events become intervals; visibility never uses later frames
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
function activeAlerts(frame) {
  if (!frame || !state.data?.alerts) return [];
  return state.data.alerts.filter((entry) => visibleAt(entry.opened, frame) && !(entry.closed && entry.closed.event_time <= frame.completed_at))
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
function earlierCandidates(frame) {
  if (!frame) return [];
  if (state.dataset) {
    return state.data.alerts.filter((entry) => visibleAt(entry.opened, frame) && entry.closed && entry.closed.event_time <= frame.completed_at).map((entry) => entry.opened).reverse();
  }
  const analysis = state.data?.analysis;
  return (analysis?.events ?? []).filter((event) => event.source_api_time <= frame.time && event.event_time <= frame.completed_at && event.source_attempt_id <= frame.attempt_id).reverse();
}

function evidenceEntry(event, active) {
  const details = document.createElement('details'); details.className = `evidence-entry${active ? ' is-active' : ''}`;
  details.dataset.severity = event.severity ?? 'info';
  const summary = document.createElement('summary');
  const symbol = document.createElement('span'); symbol.className = 'candidate-symbol'; symbol.innerHTML = icon('warning');
  const heading = document.createElement('span'); heading.className = 'candidate-heading'; heading.append(document.createTextNode(`${TITLES[event.alert_type] || 'Recorded observation'} candidate`));
  const metadata = document.createElement('small'); metadata.textContent = `${event.icao24} / ${utc(event.source_api_time)} UTC${event.severity ? ` / ${event.severity}` : ''}`; heading.append(metadata);
  const chevron = document.createElement('span'); chevron.className = 'candidate-chevron'; chevron.innerHTML = icon('chevron');
  summary.append(symbol, heading, chevron);
  const body = document.createElement('div'); body.className = 'candidate-body';
  const evidence = document.createElement('p'); evidence.textContent = event.physical_evidence; body.append(evidence);
  const limitation = document.createElement('p'); limitation.textContent = event.limitations?.[0] || 'This screening candidate is not a verified incident.'; body.append(limitation);
  const show = document.createElement('button'); show.type = 'button'; show.className = 'quiet-button show-aircraft'; show.textContent = 'Select aircraft';
  show.addEventListener('click', () => { selectAircraft(event.icao24); setTab('flight'); });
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
function renderEvidence() {
  const frame = currentFrame();
  const list = $('evidence-list');
  list.replaceChildren();
  if (state.dataset) {
    const active = topActive(frame);
    const total = new Set(activeAlerts(frame).map((alert) => alert.icao24)).size;
    $('candidate-count').textContent = String(total);
    $('analysis-caption').textContent = `Rules + Isolation Forest, computed poll by poll. Alerts appear only once their evidence existed at this frame.`;
    const heading = document.createElement('h3'); heading.className = 'evidence-group'; heading.textContent = total > active.length ? `Top ${active.length} of ${total} active alerts` : 'Active alerts';
    list.append(heading);
    if (active.length) active.forEach((event) => list.append(evidenceEntry(event, true)));
    else list.append(emptyBox('No active alerts at this frame', 'No screening rule or model alert is active. This does not establish that the airspace was normal.'));
    if (state.data.kind === 'synthetic_scenario') list.append(answerKey(frame));
    const earlier = earlierCandidates(frame);
    if (earlier.length) {
      const past = document.createElement('h3'); past.className = 'evidence-group'; past.textContent = 'Earlier in this recording';
      list.append(past);
      earlier.slice(0, 6).forEach((event) => list.append(evidenceEntry(event, false)));
    }
    return;
  }
  const analysis = state.data?.analysis;
  const events = earlierCandidates(frame);
  $('candidate-count').textContent = analysis?.available ? String(events.length) : '—';
  $('analysis-caption').textContent = analysis?.available ? `Recent history from analysis through ${utc(analysis.as_of_time)} UTC.` : 'Rule analysis has not been loaded for this recording.';
  if (!events.length) {
    list.append(emptyBox(analysis?.available ? 'No earlier candidates loaded' : 'Evidence is not available yet', analysis?.available ? 'There are no candidates in the loaded history before this frame. This does not establish that the airspace was normal.' : 'Recorded candidates will appear here after rule analysis is available. Aircraft measurements can still be inspected.'));
    return;
  }
  events.slice(0, 6).forEach((event) => list.append(evidenceEntry(event, false)));
}

function render() {
  const frame = currentFrame();
  const aircraft = visibleAircraft();
  if (!state.selected && aircraft.length) { state.selected = aircraft[0].icao24; state.selectedLabel = aircraft[0].callsign || aircraft[0].icao24; }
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
    if (!last || last[0] !== plane.longitude || last[1] !== plane.latitude) positions.push([plane.longitude, plane.latitude]);
    trails.set(plane.icao24, positions);
  }));
  const active = state.dataset ? activeAlerts(frame) : [];
  const flagged = new Map();
  active.forEach((alert) => { if (!flagged.has(alert.icao24) || SEVERITY[alert.severity] > SEVERITY[flagged.get(alert.icao24)]) flagged.set(alert.icao24, alert.severity); });
  const present = new Set((frame?.aircraft ?? []).map((plane) => plane.icao24));
  const ghosts = active.filter((alert) => alert.alert_type === 'signal_loss' && !present.has(alert.icao24) && finite(alert.evidence?.last_latitude_deg))
    .map((alert) => ({ icao24: alert.icao24, latitude: alert.evidence.last_latitude_deg, longitude: alert.evidence.last_longitude_deg }));
  map.update(aircraft, trails, state.selected, state.data?.bbox ?? { lomin: 16.1, lamin: 45.7, lomax: 22.9, lamax: 48.6 }, state.data?.airports ?? [], flagged, ghosts);
  $('visible-count').textContent = frame ? `${aircraft.length} mapped aircraft` : 'Positions unavailable';
  $('map-empty').hidden = aircraft.length > 0 || !state.data;
  $('map-time').textContent = frame ? `${utc(frame.time)} UTC / recorded positions` : 'Recorded positions unavailable';
  const alertChip = $('alert-chip');
  alertChip.hidden = !state.dataset;
  if (state.dataset && flagged.size > (state.lastAlertCount ?? 0) && state.playing) replay(alertChip, 'is-bumped');
  state.lastAlertCount = flagged.size;
  alertChip.textContent = `${flagged.size} active alert${flagged.size === 1 ? '' : 's'}`;
  $('trail-caption').textContent = state.selected ? `${state.selectedLabel || state.selected} / observed trail, up to this frame` : 'Select an aircraft to inspect its recorded trail.';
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
  $('timeline-window').textContent = frames.length > 1 ? `${Math.round((frames.at(-1).time - frames[0].time) / 60)} min ${state.dataset ? 'recorded' : 'loaded'}` : 'Recent frames';
  $('follow-latest').hidden = state.dataset;
  $('follow-latest').classList.toggle('is-active', state.mode === 'latest');
  $('follow-latest').setAttribute('aria-pressed', String(state.mode === 'latest'));
  renderSource(); renderAircraft(aircraft); renderEvidence();
}

function renderSource() {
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
  state.dataset = true; state.mode = 'replay'; state.index = 0; state.selected = null;
  $('notice').hidden = true;
  render();
}
async function loadReplays() {
  try {
    const response = await fetch(STATIC_SITE ? '/replays/index.json' : '/api/replays', { cache: 'no-cache' });
    const replays = response.ok ? await response.json() : [];
    if (!Array.isArray(replays) || !replays.length) {
      if (STATIC_SITE) throw new Error('No replay bundles');
      return false;
    }
    state.replays = replays;
    const picker = $('dataset-select');
    picker.replaceChildren(...replays.map((item) => new Option(`${item.kind === 'synthetic_scenario' ? 'Synthetic scenario' : 'Recorded'} · ${dateUtc(item.first_api_time)}`, String(item.id))));
    $('dataset-picker').hidden = replays.length < 2;
    await loadBundle(replays[0].id);
    return true;
  } catch {
    $('notice').hidden = false;
    $('notice').textContent = STATIC_SITE ? 'The bundled replay could not be loaded. Reload the page to try again.' : 'The bundled replay could not be loaded. Showing the local recording preview instead.';
    return false;
  }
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
    $('notice').textContent = 'The recording could not be refreshed. Showing any previously loaded frame. Check that the local server is running, then try Latest frame.';
    $('source-badge').replaceChildren(document.createElement('span'), document.createTextNode('Refresh unavailable'));
    $('source-badge').dataset.state = 'source_interrupted';
  }
}

function pause() { state.playing = false; window.clearTimeout(state.timer); state.timer = null; }
function scheduleNext() {
  if (!state.playing) return;
  const frames = state.data?.frames ?? [];
  if (state.index >= frames.length - 1) { pause(); render(); return; }
  const delay = Math.max(50, ((frames[state.index + 1].time - frames[state.index].time) * 1000) / Number($('playback-speed').value));
  state.timer = window.setTimeout(() => { map.glideNext(Math.min(delay * .92, 1400)); state.index += 1; render(); scheduleNext(); }, delay);
}
function setTab(name, focus = false) {
  ['flight', 'evidence'].forEach((tab) => {
    const active = name === tab;
    $(`${tab}-panel`).hidden = !active;
    $(`${tab}-tab`).setAttribute('aria-selected', String(active));
    $(`${tab}-tab`).tabIndex = active ? 0 : -1;
  });
  if (focus) $(`${name}-tab`).focus();
}

$('aircraft-select').addEventListener('change', (event) => { if (event.target.value) selectAircraft(event.target.value); });
$('flight-search').addEventListener('input', (event) => {
  state.query = event.target.value.trim().toLowerCase();
  const match = visibleAircraft()[0];
  state.selected = match?.icao24 ?? null; state.selectedLabel = match?.callsign || match?.icao24 || '';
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
});
function syncThemeControl() {
  const dark = theme() === 'dark';
  $('theme-toggle').setAttribute('aria-pressed', String(dark));
  $('theme-toggle').setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  document.querySelector('meta[name="theme-color"]').setAttribute('content', dark ? '#0b1923' : '#eaf0f2');
}
$('theme-toggle').addEventListener('click', (event) => {
  const next = theme() === 'dark' ? 'light' : 'dark';
  const apply = () => {
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('airspace-theme', next); } catch { /* storage may be unavailable */ }
    syncThemeControl();
    return map.setTheme(next);
  };
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!document.startViewTransition || reduce) { apply(); return; }
  const box = event.currentTarget.getBoundingClientRect();
  document.documentElement.style.setProperty('--theme-x', `${box.left + box.width / 2}px`);
  document.documentElement.style.setProperty('--theme-y', `${box.top + box.height / 2}px`);
  document.startViewTransition(apply);
});
syncThemeControl();
$('alert-chip').addEventListener('click', () => setTab('evidence'));
$('dataset-select').addEventListener('change', (event) => { loadBundle(event.target.value).catch(() => { $('notice').hidden = false; $('notice').textContent = 'This replay could not be loaded.'; }); });
$('timeline').addEventListener('input', (event) => { pause(); state.mode = 'replay'; state.index = Number(event.target.value); render(); });
$('play-toggle').addEventListener('click', () => {
  if (state.playing) { pause(); render(); return; }
  state.mode = 'replay'; state.playing = true;
  if (state.index >= state.data.frames.length - 1) state.index = 0;
  render(); scheduleNext();
});
$('playback-speed').addEventListener('change', () => { if (state.playing) { window.clearTimeout(state.timer); scheduleNext(); } });
$('follow-latest').addEventListener('click', () => { pause(); state.mode = 'latest'; refresh(); });
$('flight-tab').addEventListener('click', () => setTab('flight'));
$('evidence-tab').addEventListener('click', () => setTab('evidence'));
document.querySelector('.primary-nav a[href="#evidence"]').addEventListener('click', () => setTab('evidence'));
document.querySelector('.primary-nav a[href="#workspace"]').addEventListener('click', () => setTab('flight'));
document.querySelector('.inspector-tabs').addEventListener('keydown', (event) => {
  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); setTab(event.key === 'Home' ? 'flight' : event.key === 'End' ? 'evidence' : $('flight-tab').getAttribute('aria-selected') === 'true' ? 'evidence' : 'flight', true); }
});
document.addEventListener('keydown', (event) => {
  if (event.key === '/' && !event.target.closest('input, select, textarea, [contenteditable]')) { event.preventDefault(); $('flight-search').focus(); }
});
function updateClock() { $('wall-clock').textContent = `${utc(Date.now() / 1000)} UTC`; }
updateClock(); window.setInterval(updateClock, 1000);
window.setInterval(() => { if (state.mode === 'latest' && !state.dataset) refresh(); }, 15000);
if (STATIC_SITE) document.querySelector('.local-tag').textContent = 'Public demo';
loadReplays().then((loaded) => { if (!loaded && !STATIC_SITE) refresh(); });
