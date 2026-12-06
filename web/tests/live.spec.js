import { test, expect } from '@playwright/test';

/** Opens the Layers menu if it is closed, then flips one switch in it. */
async function layerSwitch(page, id) {
  if (await page.locator('#layers-card').getAttribute('open') === null) await page.locator('#layers-toggle').click();
  await page.locator('label', { has: page.locator(`#${id}`) }).click();
}

// Live mode against a mocked /api/live; no OpenSky request and no credentials are involved.
test.skip(Boolean(process.env.STATIC_SITE), 'Live mode needs the local server.');

const start = 1796565600; // 2026-12-06 12:00 UTC
const columns = ['icao24', 'callsign', 'registration_country', 'longitude', 'latitude', 'baro_altitude', 'velocity',
  'true_track', 'vertical_rate', 'geo_altitude', 'squawk', 'time_position', 'last_contact'];
const frame = (i) => {
  const t = start + 15 * i;
  return { time: t, completed_at: t + 1, attempt_id: i + 1, raw_count: 1, ground_count: 0,
    aircraft: [['abc123', 'TEST ONE', 'Hungary', 19 + i * 0.01, 47.2, 9000, 200, 90, 0, 9050, '1000', t, t]] };
};
const status = (polls, extra = {}) => ({
  state: 'running', stop_reason: null, polls, failed_polls: 0, interval_seconds: 15,
  last_poll: { outcome: 'success', http_status: 200, completed_at: start + 15 * (polls - 1) + 1, api_time: start + 15 * (polls - 1), vector_count: 1, remaining_credits: 3900 },
  last_success_completed_at: start + 15 * (polls - 1) + 1, next_poll_at: start + 15 * polls + 1, ...extra,
});

async function open(page, feed) {
  await page.route('**/api/health', (route) => route.fulfill({ json: { status: 'ok', live: true } }));
  await page.route('**/api/replays', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/live**', (route) => {
    const after = Number(new URL(route.request().url()).searchParams.get('after'));
    const { seq, frames, status: current } = feed;
    const reset = after === 0 || after > seq;
    route.fulfill({ json: {
      schema_version: 1, kind: 'live', seq, reset, server_time: current.last_poll?.completed_at ?? start,
      status: current, source: { recording_name: 'live-test.sqlite3' },
      bbox: { lamin: 45.7, lomin: 16.1, lamax: 48.6, lomax: 22.9 }, airports: [], model: null, columns,
      frames: frames.filter((_, i) => reset || i + 1 > after), alerts: feed.alerts ?? [], source_events: [],
    } });
  });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/)/, (route) => route.abort());
  await page.clock.install({ time: (start + 15 * feed.seq) * 1000 });
  await page.goto('/');
}

test('live mode opens first, appends polls and returns to the newest frame', async ({ page }) => {
  const feed = { seq: 3, frames: [0, 1, 2].map(frame), status: status(3) };
  await open(page, feed);
  await expect(page.locator('#source-badge')).toHaveText('Live');
  await expect(page.locator('#source-badge')).toHaveAttribute('data-state', 'live');
  await expect(page.locator('#source-caption')).toContainText('3,900 credits left');
  await expect(page.locator('#timeline')).toHaveAttribute('max', '2');
  await expect(page.locator('#follow-latest')).toHaveText('Following live');

  feed.seq = 4; feed.frames.push(frame(3)); feed.status = status(4);
  await page.clock.runFor(5000);
  await expect(page.locator('#timeline')).toHaveAttribute('max', '3');
  await expect(page.locator('#timeline')).toHaveValue('3');

  await page.locator('#timeline').fill('1');
  await expect(page.locator('#follow-latest')).toHaveText('Back to live');
  feed.seq = 5; feed.frames.push(frame(4)); feed.status = status(5);
  await page.clock.runFor(5000);
  await expect(page.locator('#timeline')).toHaveAttribute('max', '4');
  await expect(page.locator('#timeline')).toHaveValue('1'); // a reader looking back is not pulled forward
  await page.locator('#follow-latest').click();
  await expect(page.locator('#timeline')).toHaveValue('4');
  await expect(page.locator('#follow-latest')).toHaveText('Following live');
});

test('a failed poll is shown as a provider problem and a stopped session says why', async ({ page }) => {
  const failed = status(2, { failed_polls: 1, last_poll: { outcome: 'http_error', http_status: 503, completed_at: start + 16, api_time: null, vector_count: null, remaining_credits: null } });
  failed.last_success_completed_at = start + 1;
  const feed = { seq: 2, frames: [frame(0)], status: failed };
  await open(page, feed);
  await expect(page.locator('#source-badge')).toHaveText('Source unavailable');
  await expect(page.locator('#notice')).toContainText('HTTP 503');
  await expect(page.locator('#notice')).toContainText('provider problem, not aircraft disappearing');

  feed.seq = 3; feed.status = { ...status(1), polls: 3, state: 'stopped', stop_reason: 'duration_reached', next_poll_at: null };
  await page.clock.runFor(5000);
  await expect(page.locator('#source-badge')).toHaveText('Live stopped');
  await expect(page.locator('#source-badge')).toHaveAttribute('data-state', 'stopped');
  await expect(page.locator('#notice')).toContainText('Live polling stopped');
});

test('a hosted demo that used its daily budget says so and when it resumes', async ({ page }) => {
  const feed = { seq: 1, frames: [frame(0)], status: status(1, { state: 'waiting', wait_reason: 'daily_limit', next_poll_at: null }) };
  await open(page, feed);
  await expect(page.locator('#source-badge')).toHaveText('Live paused');
  await expect(page.locator('#notice')).toContainText('resumes at 00:00 UTC');
});

test('traffic density grows when a new poll arrives', async ({ page }) => {
  const feed = { seq: 3, frames: [0, 1, 2].map(frame), status: status(3) };
  await open(page, feed);
  await expect(page.locator('#timeline')).toHaveAttribute('max', '2');
  await layerSwitch(page, 'layer-density');
  const map = page.locator('#airspace-map');
  await expect(map).toHaveAttribute('data-density', '1'); // every 4th poll: only the first so far
  feed.seq = 5; feed.frames.push(frame(3), frame(4)); feed.status = status(5);
  await page.clock.runFor(5000);
  await expect(page.locator('#timeline')).toHaveValue('4');
  await expect(map).toHaveAttribute('data-density', '2');
});

test('live density keeps growing after the frame window is full', async ({ page }) => {
  const feed = { seq: 482, frames: Array.from({ length: 482 }, (_, i) => frame(i)), status: status(482) };
  await open(page, feed);
  await layerSwitch(page, 'layer-density');
  const map = page.locator('#airspace-map');
  await expect.poll(async () => Number(await map.getAttribute('data-density'))).toBeGreaterThan(0);
  const before = Number(await map.getAttribute('data-density'));
  feed.seq = 490; feed.frames.push(...Array.from({ length: 8 }, (_, i) => frame(482 + i))); feed.status = status(490);
  await page.clock.runFor(5000);
  await expect.poll(async () => Number(await map.getAttribute('data-density'))).toBeGreaterThan(before);
});

test('live: statistics grow, a link time is ignored and show on map works on a live alert', async ({ page }) => {
  const alert = {
    alert_id: 'live:abc123:emergency_squawk:1', alert_type: 'emergency_squawk', severity: 'critical', icao24: 'abc123',
    source_attempt_id: 3, source_api_time: start + 30, event_time: start + 31, first_seen: start + 31, last_seen: start + 31, event: 'opened',
    evidence: { squawk: '7700' }, physical_evidence: 'Squawk 7700 reported.', limitations: ['A squawk can be set in error.'],
  };
  const feed = { seq: 3, frames: [0, 1, 2].map(frame), status: status(3) };
  await open(page, feed);
  // A time in the link is ignored in live mode: the page follows the newest poll.
  await page.goto(`/?t=${start}`);
  await expect(page.locator('#source-badge')).toHaveText('Live');
  await expect(page.locator('#timeline')).toHaveValue('2');
  await page.locator('#tab-alerts').click();
  const points = () => page.locator('#traffic .traffic-now').getAttribute('data-t');
  expect(Number(await points())).toBe(start + 30);
  feed.seq = 5; feed.frames.push(frame(3), frame(4)); feed.status = status(5);
  feed.alerts = [alert];
  await page.clock.runFor(5000);
  await expect.poll(async () => Number(await points())).toBe(start + 60);
  await page.locator('#tab-map').click();
  const entry = page.locator('#evidence-list details.evidence-entry').first();
  await entry.locator('summary').click();
  await entry.getByRole('button', { name: 'Show on map' }).click();
  await expect(page.locator('#timeline')).toHaveValue('2');
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-evidence', /^[1-9]\d*$/);
});
