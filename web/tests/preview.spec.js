import { test, expect } from '@playwright/test';

// These tests drive the local server build; the public static build has its own spec.
test.skip(Boolean(process.env.STATIC_SITE), 'Runs against the local server build.');

const start = 1795692000;
const plane = (id, at, extra = {}) => ({
  icao24: id, callsign: id === 'abc123' ? 'TEST ONE' : 'TEST TWO',
  registration_country: 'Hungary', longitude: 19 + (at - start) / 500,
  latitude: 47.2, time_position: at, position_age_seconds: 0, position_stale: false,
  last_contact: at, squawk: '1000', baro_altitude: 9000, velocity: 0,
  true_track: null, vertical_rate: null, geo_altitude: 9050, ...extra,
});
function fixture() {
  return {
    mode: 'recording', bbox: { lamin: 45.7, lomin: 16.1, lamax: 48.6, lomax: 22.9 }, airports: [],
    source: { status: 'saved_recording' },
    frames: [0, 15, 30].map((offset, index) => ({
      time: start + offset, completed_at: start + offset + 1, attempt_id: index + 1,
      aircraft: [plane('abc123', start + offset), plane('def456', start + offset, { latitude: 47.7 })],
    })),
    analysis: { available: true, as_of_time: start + 30, events: [{
      source_api_time: start + 30, event_time: start + 31, source_attempt_id: 3,
      alert_type: 'unusual_descent', icao24: 'abc123',
      physical_evidence: 'Synthetic evidence: descent rate -25 m/s.',
      limitations: ['Synthetic test candidate, not a verified incident.'],
    }] },
  };
}
async function open(page, data = fixture()) {
  await page.route('**/api/replays', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/preview', (route) => route.fulfill({ json: data }));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/)/, (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('#source-badge')).not.toHaveText('Loading recording');
}

test('map worker loads, selection preserves zero and unavailable telemetry', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await open(page);
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.aircraft-marker')).toHaveCount(2);
  await page.getByRole('button', { name: 'Select TEST TWO', exact: true }).click();
  await expect(page.locator('#selected-callsign')).toHaveText('TEST TWO');
  await expect(page.locator('#selected-speed')).toHaveText('0km/h');
  await expect(page.locator('#selected-vertical')).toHaveText('Unavailable');
  await expect(page.locator('#selected-track')).toHaveText('Unavailable');
  // A failed map worker previously left the canvas blank despite DOM markers.
  await page.waitForTimeout(1200);
  expect(errors).toEqual([]);
});

test('scrubbing hides future candidate evidence and supports playback controls', async ({ page }) => {
  await open(page);
  await expect(page.locator('#candidate-count')).toHaveText('1');
  await page.locator('#timeline').fill('0');
  await expect(page.locator('#source-badge')).toHaveText('Recording replay');
  await expect(page.locator('#candidate-count')).toHaveText('0');
  await expect(page.locator('#evidence-list')).toContainText('No earlier candidates loaded');
  await page.locator('#playback-speed').selectOption('20');
  await page.getByRole('button', { name: 'Play recording', exact: true }).click();
  await expect(page.locator('#timeline')).toHaveValue('2');
  await expect(page.locator('#candidate-count')).toHaveText('1');
  await page.locator('.evidence-entry summary').click();
  await expect(page.locator('.candidate-body')).toContainText('Synthetic evidence');
  await page.getByRole('button', { name: 'Latest frame' }).click();
  await expect(page.locator('#source-badge')).toHaveText('Saved recording');
});

test('search, keyboard tabs and no-results recovery work', async ({ page }) => {
  await open(page);
  await page.keyboard.press('/');
  await expect(page.locator('#flight-search')).toBeFocused();
  await page.locator('#flight-search').fill('NO MATCH');
  await expect(page.locator('#map-empty')).toBeVisible();
  await expect(page.locator('#selected-altitude')).toHaveText('Unavailable');
  await page.locator('#flight-search').fill('');
  await expect(page.locator('#map-empty')).toBeHidden();
  await page.getByRole('tab', { name: 'Map' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: /Alerts/ })).toBeFocused();
  await expect(page.locator('#alerts-view')).toBeVisible();
  await expect(page.locator('#map-view')).toBeHidden();
  await page.keyboard.press('End');
  await expect(page.locator('#method-view')).toContainText('Evaluation on held-out aircraft');
  await expect(page).toHaveURL(/#method$/);
  await page.keyboard.press('/');
  await expect(page.locator('#flight-search')).toBeFocused();
  await expect(page.locator('#map-view')).toBeVisible();
});

test('an empty recording never asserts normal traffic', async ({ page }) => {
  const data = fixture(); data.frames = []; data.source.status = 'no_recording';
  data.analysis = { available: false, events: [] };
  await open(page, data);
  await expect(page.locator('#source-badge')).toHaveText('No recording loaded');
  await expect(page.getByRole('button', { name: 'Play recording', exact: true })).toBeDisabled();
  await expect(page.locator('#selected-speed')).toHaveText('Unavailable');
});

test('a source failure has a visible recovery action', async ({ page }) => {
  await page.route('**/api/replays', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/preview', (route) => route.fulfill({ status: 503 }));
  await page.goto('/');
  await expect(page.locator('#notice')).toContainText('Latest frame');
  await expect(page.locator('#source-badge')).toHaveText('Refresh unavailable');
});

for (const width of [320, 390, 768, 1440]) {
  test(`workspace has no horizontal overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.locator('#play-toggle')).toBeInViewport();
    await page.getByRole('button', { name: 'Fit Hungary', exact: true }).click();
  });
}

// ---- bundled replay: full timeline, lifecycle alerts, synthetic labelling
const columns = ['icao24', 'callsign', 'registration_country', 'longitude', 'latitude', 'baro_altitude', 'velocity', 'true_track', 'vertical_rate', 'geo_altitude', 'squawk', 'time_position', 'last_contact'];
const row = (id, at, lat) => [id, id === 'abc123' ? 'TEST ONE' : 'TEST TWO', 'Hungary', 19 + (at - start) / 500, lat, 9000, 230, 90, null, 9050, '1000', at, at];
function bundle(kind = 'recorded_replay') {
  const times = [0, 15, 30, 45].map((offset) => start + offset);
  const descent = { alert_id: 'run:abc123:unusual_descent:1', alert_type: 'unusual_descent', severity: 'warning', icao24: 'abc123', physical_evidence: 'Synthetic evidence: descent rate -25 m/s.', limitations: ['Synthetic test candidate.'], evidence: {} };
  const loss = { alert_id: 'run:def456:signal_loss:1', alert_type: 'signal_loss', severity: 'warning', icao24: 'def456', physical_evidence: 'No fresh contact for 60 s.', limitations: ['A contact gap does not establish transponder failure.'], evidence: { last_latitude_deg: 47.7, last_longitude_deg: 19.1 } };
  return {
    schema_version: 1, kind, bbox: { lamin: 45.7, lomin: 16.1, lamax: 48.6, lomax: 22.9 }, airports: [],
    source: { first_api_time: times[0], last_api_time: times[3] }, columns,
    frames: times.map((time, index) => ({ time, completed_at: time + 1, attempt_id: index + 1, aircraft: index < 2 ? [row('abc123', time, 47.2), row('def456', time, 47.7)] : [row('abc123', time, 47.2)] })),
    alerts: [
      { ...descent, event: 'opened', source_api_time: times[1], event_time: times[1] + 1 },
      { ...descent, event: 'closed', source_api_time: times[1], event_time: times[3] + 1, close_reason: 'condition_no_longer_observed' },
      { ...loss, event: 'opened', source_api_time: times[3], event_time: times[3] + 1 },
    ],
    injected: kind === 'synthetic_scenario' ? [{ label: 'holding_pattern', icao24: 'abc123', start_api_time: times[1], params: {} }] : undefined,
  };
}
async function openReplay(page, replays = [{ id: 0, kind: 'recorded_replay', first_api_time: start }]) {
  await page.route('**/api/replays', (route) => route.fulfill({ json: replays }));
  await page.route('**/api/replay/0', (route) => route.fulfill({ json: bundle() }));
  await page.route('**/api/replay/1', (route) => route.fulfill({ json: bundle('synthetic_scenario') }));
  await page.route('**/api/preview', (route) => route.abort());
  await page.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/)/, (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('#source-badge')).toHaveText('Recorded replay');
}

test('bundled replay shows only alerts active at the current frame', async ({ page }) => {
  await openReplay(page);
  await expect(page.locator('#follow-latest')).toBeHidden();
  await expect(page.locator('#candidate-count')).toHaveText('0');
  await page.locator('#timeline').fill('1');
  await expect(page.locator('#candidate-count')).toHaveText('1');
  await expect(page.locator('#alerts-count')).toHaveText('1');
  await expect(page.locator('.aircraft-marker.has-alert')).toHaveCount(1);
  await expect(page.locator('.evidence-entry.is-active')).toHaveCount(1);
  await page.locator('.evidence-entry.is-active summary').click();
  await expect(page.locator('.evidence-entry.is-active .candidate-body')).toContainText('descent rate -25 m/s');
  await page.locator('#timeline').fill('3');
  // The descent closed and the contact loss is drawn at its last known position.
  await expect(page.locator('.signal-ghost')).toHaveCount(1);
  await expect(page.locator('.evidence-entry.is-active')).toContainText('Contact gap');
  // The alert log lists what was opened up to this frame, with its status now.
  await page.getByRole('tab', { name: /Alerts/ }).click();
  await expect(page.locator('#alerts-body .strip')).toHaveCount(2);
  await expect(page.locator('#alerts-body .strip').first()).toContainText('Active');
  await expect(page.locator('#alerts-body .strip').nth(1)).toContainText('Closed');
  // Strips open to their evidence; filters narrow the list; counters follow the frame.
  await expect(page.locator('#count-active')).toHaveText('1');
  await page.locator('#alerts-body .strip').first().getByRole('button', { name: /Evidence for/ }).click();
  await expect(page.locator('#alerts-body .strip').first().locator('.strip-detail')).toBeVisible();
  await page.getByRole('button', { name: 'Active', exact: true }).click();
  await expect(page.locator('#alerts-body .strip')).toHaveCount(1);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page.locator('#alerts-body .strip')).toHaveCount(2);
  await expect(page.locator('#scope .blip')).toHaveCount(2);
  await page.getByRole('button', { name: 'Show abc123 on the map' }).click();
  await expect(page.locator('#map-view')).toBeVisible();
  await expect(page.locator('#selected-identity')).toHaveText('abc123');
  await page.locator('#timeline').fill('0');
  await expect(page.locator('.signal-ghost')).toHaveCount(0);
  await expect(page.locator('#evidence-list')).toContainText('No active alerts at this frame');
  await page.getByRole('tab', { name: /Alerts/ }).click();
  await expect(page.locator('#alerts-body')).toContainText('No alerts up to this frame');
});

test('synthetic scenario is labelled and exposes its answer key', async ({ page }) => {
  await openReplay(page, [{ id: 0, kind: 'recorded_replay', first_api_time: start }, { id: 1, kind: 'synthetic_scenario', first_api_time: start }]);
  await expect(page.locator('#dataset-picker')).toBeVisible();
  await page.locator('#dataset-select').selectOption('1');
  await expect(page.locator('#source-badge')).toHaveText('Synthetic scenario');
  await expect(page.locator('#source-caption')).toContainText('injected anomalies');
  await page.locator('.answer-key summary').click();
  await expect(page.locator('.answer-key')).toContainText('not yet started');
  await page.locator('#timeline').fill('2');
  await expect(page.locator('.answer-key')).not.toContainText('not yet started');
});

test('theme switch persists and the 3D altitude view is reversible', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.emulateMedia({ colorScheme: 'light' });
  await open(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('#theme-toggle')).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('#theme-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#theme-toggle')).toHaveAttribute('aria-label', 'Switch to light theme');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-ready', 'true');
  await page.getByRole('button', { name: 'Show altitude in 3D' }).click();
  await expect(page.locator('#map-viewport')).toHaveClass(/is-3d/);
  await expect(page.locator('#legend-columns')).toBeVisible();
  await page.getByRole('button', { name: 'Show flat map' }).click();
  await expect(page.locator('#map-viewport')).not.toHaveClass(/is-3d/);
  await expect(page.locator('#legend-columns')).toBeHidden();
  expect(errors).toEqual([]);
});

test('method route and charts respond to the reader', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await open(page);
  await page.getByRole('tab', { name: 'Method', exact: true }).click();
  await expect(page.locator('#stop-panel')).toContainText('Poll the source');
  await page.getByRole('tab', { name: /Detect/ }).click();
  await expect(page.locator('#stop-panel')).toContainText('Isolation Forest');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: /Replay/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#stop-panel')).toContainText('never uses a later observation');
  await expect(page.locator('#chart-accuracy .chart-row')).toHaveCount(3);
  await page.locator('#chart-accuracy .chart-row').nth(2).hover();
  await expect(page.locator('#chart-tip')).toHaveText('Hybrid (deployed): accuracy 0.967, 95% interval 0.958 to 0.974');
  await expect(page.locator('#chart-mcnemar .discord-dots i')).toHaveCount(20);
  expect(errors).toEqual([]);
});
