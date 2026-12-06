import { test, expect } from '@playwright/test';

/** Opens the Layers menu if it is closed, then flips one switch in it. */
async function layerSwitch(page, id) {
  if (await page.locator('#layers-card').getAttribute('open') === null) await page.locator('#layers-toggle').click();
  await page.locator('label', { has: page.locator(`#${id}`) }).click();
}

// Optional map extensions: profile, jump to alert, aircraft details, 3D, trails, density, links.
test.skip(Boolean(process.env.STATIC_SITE), 'Runs against the local server build.');

const start = 1795692000; // 2026-11-26 11:20 UTC
const blockExternal = (page) => page.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/)/, (route) => route.abort());

/** A small preview recording: one aircraft, five polls 15 s apart; `edit(plane, i)` may change values. */
function preview(edit = () => {}) {
  return {
    mode: 'recording', bbox: { lamin: 45.7, lomin: 16.1, lamax: 48.6, lomax: 22.9 }, airports: [],
    source: { status: 'saved_recording' },
    frames: [0, 1, 2, 3, 4].map((i) => {
      const t = start + 15 * i;
      const plane = {
        icao24: 'abc123', callsign: 'TEST ONE', registration_country: 'Hungary', longitude: 19 + 0.02 * i, latitude: 47.2,
        time_position: t, position_age_seconds: 0, position_stale: false, last_contact: t, squawk: '1000',
        baro_altitude: 9000 - 300 * i, velocity: 200, true_track: 90, vertical_rate: -20, geo_altitude: 9050,
      };
      edit(plane, i);
      return { time: t, completed_at: t + 1, attempt_id: i + 1, aircraft: [plane] };
    }),
    analysis: { available: true, as_of_time: start + 60, events: [] },
  };
}

async function openPreview(page, edit) {
  await page.route('**/api/replays', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/preview', (route) => route.fulfill({ json: preview(edit) }));
  await blockExternal(page);
  await page.goto('/');
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-ready', 'true');
}

async function openRecorded(page) {
  await blockExternal(page);
  await page.goto('/');
  await expect(page.locator('#source-badge')).toHaveText('Recorded replay');
}

test('profile shows only the past and breaks at missing altitude', async ({ page }) => {
  await openPreview(page, (plane, i) => { if (i === 2) plane.baro_altitude = null; });
  await page.locator('#timeline').fill('3');
  const profile = page.locator('#profile');
  await expect(profile).toBeVisible();
  const times = await profile.locator('[data-t]').evaluateAll((nodes) => nodes.map((node) => Number(node.dataset.t)));
  expect(times.length).toBeGreaterThan(0);
  expect(Math.max(...times)).toBeLessThanOrEqual(start + 45);
  await expect(profile.locator('path.altitude')).toHaveCount(2); // the null altitude splits the line
  await expect(profile.locator('.profile-gap')).toHaveCount(0);
});

test('descent alert shows its threshold on the vertical rate chart', async ({ page }) => {
  await openRecorded(page);
  await page.locator('#timeline').fill('8'); // the first descent alert of the recording opens here
  await page.locator('#aircraft-select').selectOption('4ca912');
  await expect(page.locator('#profile .threshold')).toContainText('−15 m/s threshold');
  await expect(page.locator('#profile .alert-tick')).toHaveCount(1);
});

test('profile can be collapsed and stays collapsed while the frame changes', async ({ page }) => {
  await openPreview(page);
  await page.locator('#profile > summary').click();
  await expect(page.locator('#profile')).not.toHaveAttribute('open', '');
  await page.locator('#timeline').fill('2');
  await expect(page.locator('#profile')).not.toHaveAttribute('open', '');
  await expect(page.locator('#profile path.altitude')).toHaveCount(0);
});

test('show on map jumps to the alert frame and draws evidence', async ({ page }) => {
  await openRecorded(page);
  const max = await page.locator('#timeline').getAttribute('max');
  await page.locator('#timeline').fill(max);
  await page.locator('#tab-alerts').click();
  const strip = page.locator('li.strip[data-id="83cf8fc520f5431db34fc1d90e04df6d:4d245b:signal_loss:1795690137"]');
  await strip.locator('.strip-toggle').click();
  await strip.getByRole('button', { name: 'Show on map' }).click();
  await expect(page).toHaveURL(/#map$/);
  await expect(page.locator('#map-time')).toHaveText('10:48:53 UTC');
  await expect(page.locator('#selected-identity')).toHaveText('4d245b');
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-evidence', /^[2-9]\d*$/);
  await expect(page.locator('.evidence-label')).toHaveText('Projection, not observed');
});

test('sidebar alert offers show on map and a manual pick clears the evidence', async ({ page }) => {
  await openRecorded(page);
  await page.locator('#timeline').fill('14');
  const entry = page.locator('#evidence-list details.evidence-entry').first();
  await entry.locator('summary').click();
  await entry.getByRole('button', { name: 'Show on map' }).click();
  await expect(page.locator('#map-time')).toHaveText('10:08:40 UTC');
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-evidence', /^[1-9]\d*$/);
  await page.locator('#aircraft-select').selectOption({ index: 1 });
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-evidence', '0');
});

test('card shows type and registration when known, Unknown otherwise', async ({ page }) => {
  await page.route('**/api/aircraft', (route) => route.fulfill({ json: { source: 'OpenSky aircraft database (test)', aircraft: {
    abc123: { registration: 'HA-ABC', manufacturer: 'Airbus', model: 'A320 214', typecode: 'A320', operator: null, category: null, aircraft_class: 'L2J' },
  } } }));
  await openPreview(page);
  await expect(page.locator('#selected-type')).toHaveText('A320 214 (A320)');
  await expect(page.locator('#selected-registration')).toHaveText('HA-ABC');
  await expect(page.locator('#selected-operator')).toHaveText('Unknown');
  await expect(page.locator('#aircraft-source')).toContainText('OpenSky aircraft database');
  await expect(page.locator('#selected-type')).toHaveAttribute('data-shape', 'narrowbody');
});

test('aircraft without database entry shows Unknown details', async ({ page }) => {
  await page.route('**/api/aircraft', (route) => route.fulfill({ json: { source: null, aircraft: {} } }));
  await openPreview(page);
  await expect(page.locator('#selected-type')).toHaveText('Unknown');
  await expect(page.locator('#selected-registration')).toHaveText('Unknown');
});

test('3D model appears for the selected aircraft and loads three.js only on demand', async ({ page }) => {
  const chunks = [];
  page.on('request', (request) => { if (/\/assets\/model3d-[^/]*\.js$/.test(request.url())) chunks.push(request.url()); });
  await openRecorded(page);
  await expect(page.locator('#model3d')).not.toBeChecked();
  expect(chunks).toHaveLength(0);
  await page.locator('label', { has: page.locator('#model3d') }).click();
  await expect(page.locator('#model-preview')).toBeVisible();
  await expect(page.locator('#model-status')).toHaveText(/narrowbody|widebody|regional|turboprop|business|helicopter|light|generic/);
  expect(chunks).toHaveLength(1);
  await page.locator('#view-3d').click();
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-model3d', 'shown');
  await page.locator('#view-3d').click();
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-model3d', 'hidden');
});

test('model switch reports when 3D cannot load and the map keeps working', async ({ page }) => {
  await page.route(/\/assets\/model3d-[^/]*\.js$/, (route) => route.fulfill({ status: 500, body: 'no' }));
  await openRecorded(page);
  await page.locator('label', { has: page.locator('#model3d') }).click();
  await expect(page.locator('#model-status')).toHaveText('3D model unavailable on this device');
  await expect(page.locator('#model-preview')).toBeHidden(); // no empty canvas left behind
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-ready', 'true');
  await page.locator('#timeline').fill('20');
  await expect(page.locator('#map-time')).not.toHaveText('');
});

test('follow keeps the camera on the aircraft and stops when it leaves', async ({ page }) => {
  const data = preview();
  data.frames[4].aircraft = []; // the aircraft leaves the recording in the last frame
  await page.route('**/api/replays', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/preview', (route) => route.fulfill({ json: data }));
  await blockExternal(page);
  await page.goto('/');
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-ready', 'true');
  await page.locator('#timeline').fill('0');
  await page.locator('#aircraft-select').selectOption('abc123');
  await page.locator('#follow-aircraft').click();
  await expect(page.locator('#follow-aircraft')).toHaveText('Stop following');
  for (const index of ['1', '2', '3']) await page.locator('#timeline').fill(index);
  await expect.poll(async () => {
    const [lon, lat] = (await page.locator('#airspace-map').getAttribute('data-center')).split(',').map(Number);
    return Math.max(Math.abs(lon - 19.06), Math.abs(lat - 47.2));
  }).toBeLessThan(0.05);
  await page.locator('#timeline').fill('4');
  await expect(page.locator('#follow-aircraft')).toHaveText('Follow');
  await expect(page.locator('#announcer')).toHaveText('Stopped following: the aircraft has no position in this frame');
});

test('follow camera moves with the playback glide from the first frame on', async ({ page }) => {
  await openPreview(page);
  await page.locator('#timeline').fill('0');
  await page.locator('#aircraft-select').selectOption('abc123');
  await page.locator('#follow-aircraft').click();
  // Record every camera duration the chase camera uses once playback starts.
  await page.evaluate(() => {
    window.followDurations = [];
    const map = document.getElementById('airspace-map');
    const timeline = document.getElementById('timeline');
    new MutationObserver(() => { if (timeline.value !== '0') window.followDurations.push(map.dataset.followDuration); }).observe(map, { attributeFilter: ['data-follow-duration'] });
  });
  await page.locator('#play-toggle').click();
  await expect.poll(() => page.evaluate(() => window.followDurations.length), { timeout: 8000 }).toBeGreaterThan(0);
  await page.locator('#play-toggle').click();
  // The first played frame: 5× turns the 15 s poll into 3 s, and the glide is capped at 1.4 s.
  expect(await page.evaluate(() => window.followDurations[0])).toBe('1400');
});

test('altitude colours band the trail and leave unknown altitude dashed', async ({ page }) => {
  const altitudes = [9500, 9400, null, 5000, 4000];
  await openPreview(page, (plane, i) => { plane.baro_altitude = altitudes[i]; });
  const map = page.locator('#airspace-map');
  await expect(map).toHaveAttribute('data-trail-bands', '');
  await layerSwitch(page, 'layer-altcolour');
  await expect(page.locator('#altcolour-detail')).toBeVisible();
  await expect(page.locator('#altcolour-detail .band-swatch')).toHaveCount(6);
  await expect.poll(async () => (await map.getAttribute('data-trail-bands')).split(',')).toEqual(expect.arrayContaining(['>=9000', '3000-6000', 'unknown']));
  await page.locator('#view-3d').click();
  await expect.poll(async () => {
    const [count, lowest] = (await map.getAttribute('data-ribbon')).split(':').map(Number);
    return count > 0 && lowest > 0;
  }).toBe(true);
  await layerSwitch(page, 'layer-altcolour');
  await expect(map).toHaveAttribute('data-trail-bands', '');
  await expect(map).toHaveAttribute('data-ribbon', '0');
});

test('density uses only frames up to now', async ({ page }) => {
  await openRecorded(page);
  const map = page.locator('#airspace-map');
  await page.locator('#timeline').fill('10');
  await layerSwitch(page, 'layer-density');
  await expect(page.locator('#density-detail')).toContainText('Traffic density up to 10:09 UTC');
  await expect.poll(async () => Number(await map.getAttribute('data-density'))).toBeGreaterThan(0);
  const early = Number(await map.getAttribute('data-density'));
  await page.locator('#timeline').fill('200');
  await expect.poll(async () => Number(await map.getAttribute('data-density'))).toBeGreaterThan(early);
  await page.locator('#timeline').fill('10');
  await expect.poll(async () => Number(await map.getAttribute('data-density'))).toBe(early);
  await layerSwitch(page, 'layer-density');
  await expect(map).toHaveAttribute('data-density', '0');
});

test('traffic statistics stop at the current frame', async ({ page }) => {
  await openRecorded(page);
  await page.locator('#timeline').fill('100');
  const mapTime = await page.locator('#map-time').textContent();
  const visible = Number((await page.locator('#visible-count').textContent()).match(/\d+/)[0]);
  await page.locator('#tab-alerts').click();
  const traffic = page.locator('#traffic');
  await expect(traffic).toBeVisible();
  const last = traffic.locator('.traffic-now[data-t]');
  await expect(last).toHaveCount(1);
  const t = Number(await last.getAttribute('data-t'));
  expect(new Date(t * 1000).toISOString().slice(11, 19) + ' UTC').toBe(mapTime);
  await expect(traffic.locator('.future')).toHaveCount(1);
  const counts = await traffic.locator('.histogram-bar').evaluateAll((bars) => bars.map((bar) => Number(bar.dataset.count)));
  expect(counts).toHaveLength(6);
  expect(counts.reduce((a, b) => a + b, 0)).toBe(visible);
  await expect(traffic.locator('details.table-view table')).toHaveCount(2);
});

test('link restores dataset, time, aircraft and switches', async ({ page }) => {
  await blockExternal(page);
  await page.goto('/');
  await expect(page.locator('#source-badge')).toHaveText('Recorded replay');
  const { time, icao } = await page.evaluate(async () => {
    const bundle = await (await fetch('/api/replay/1')).json();
    const frame = bundle.frames[50];
    return { time: frame.time, icao: frame.aircraft[0][bundle.columns.indexOf('icao24')] };
  });
  await page.goto(`/?d=1&t=${time}&a=${icao}&f=density#alerts`);
  await expect(page.locator('#dataset-select')).toHaveValue('1');
  await expect(page.locator('#tab-alerts')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#map-time')).toHaveText(`${new Date(time * 1000).toISOString().slice(11, 19)} UTC`);
  await expect(page.locator('#timeline')).toHaveValue('50');
  await expect(page.locator('#aircraft-select')).toHaveValue(icao);
  await expect(page.locator('#layer-density')).toBeChecked();
  // The address keeps following the state, so copying it later gives the same view.
  await page.locator('#tab-map').click();
  await page.locator('#timeline').fill('60');
  await expect.poll(() => new URL(page.url()).searchParams.get('t')).not.toBe(String(time));
  expect(new URL(page.url()).searchParams.get('d')).toBe('1');
});

test('bad link parts are ignored', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await blockExternal(page);
  await page.goto('/?d=99&t=abc&a=ZZZ&f=nope');
  await expect(page.locator('#source-badge')).toHaveText('Recorded replay');
  await expect(page.locator('#dataset-select')).toHaveValue('0');
  await expect(page.locator('#timeline')).toHaveValue('0');
  await expect(page.locator('#layer-density')).not.toBeChecked();
  expect(errors.filter((text) => !/ERR_FAILED|net::/.test(text))).toEqual([]);
});

test('evidence never shows before its alert and does not outlive the dataset', async ({ page }) => {
  await openRecorded(page);
  await page.locator('#timeline').fill('14');
  const entry = page.locator('#evidence-list details.evidence-entry').first();
  await entry.locator('summary').click();
  await entry.getByRole('button', { name: 'Show on map' }).click();
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-evidence', /^[1-9]\d*$/);
  const index = Number(await page.locator('#timeline').inputValue());
  await page.locator('#timeline').fill(String(index - 1)); // one frame before the alert opened
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-evidence', '0');
  await page.locator('#timeline').fill(String(index));
  await entry.locator('summary').click().catch(() => {});
  await page.locator('#evidence-list details.evidence-entry').first().getByRole('button', { name: 'Show on map' }).click();
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-evidence', /^[1-9]\d*$/);
  await page.locator('#dataset-select').selectOption('1');
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-evidence', '0');
});

test('a well-formed but unknown aircraft in a link is ignored', async ({ page }) => {
  await blockExternal(page);
  await page.goto('/?a=abcdef');
  await expect(page.locator('#source-badge')).toHaveText('Recorded replay');
  await expect(page.locator('#selected-identity')).not.toHaveText('No position in this frame');
  await expect(page.locator('#aircraft-select')).not.toHaveValue('');
});

test('alerts view keeps its scroll position while playback adds alerts', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openRecorded(page);
  await page.locator('#timeline').fill('0'); // start of the recording: no alerts yet, a short page
  await page.locator('#playback-speed').selectOption('60');
  await page.locator('#play-toggle').click();
  await page.locator('#tab-alerts').click();
  await page.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight));
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(100);
  await page.evaluate(() => { window.minScroll = window.scrollY; window.addEventListener('scroll', () => { window.minScroll = Math.min(window.minScroll, window.scrollY); }); });
  await expect.poll(() => page.locator('.strip').count(), { timeout: 10000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => window.minScroll)).toBeGreaterThanOrEqual(before - 2);
});
