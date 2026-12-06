import { test, expect } from '@playwright/test';

// Weather layers against mocked EUMETView and Open-Meteo; the real network stays blocked.
test.skip(Boolean(process.env.STATIC_SITE), 'Runs against the local server build.');

const start = 1795692000; // 2026-11-26 11:20 UTC
const offsets = [0, 600, 1200]; // frames 0 and 1 share a cloud slot, frame 2 is in the next one
const slot = (t) => Math.floor((t - 900) / 900) * 900;
const iso = (t) => new Date(t * 1000).toISOString().replace('.000Z', 'Z');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');

function fixture() {
  return {
    mode: 'recording', bbox: { lamin: 45.7, lomin: 16.1, lamax: 48.6, lomax: 22.9 }, airports: [],
    source: { status: 'saved_recording' },
    frames: offsets.map((offset, index) => ({
      time: start + offset, completed_at: start + offset + 1, attempt_id: index + 1,
      aircraft: [{
        icao24: 'abc123', callsign: 'TEST ONE', registration_country: 'Hungary', longitude: 19, latitude: 47.2,
        time_position: start + offset, position_age_seconds: 0, position_stale: false, last_contact: start + offset,
        squawk: '1000', baro_altitude: 9000, velocity: 200, true_track: 90, vertical_rate: 0, geo_altitude: 9050,
      }],
    })),
    analysis: { available: true, as_of_time: start + 1200, events: [] },
  };
}

function temperatures() {
  const point = (i) => ({ minutely_15: { temperature_2m: Array.from({ length: 96 }, () => -2 + (i % 9)) } });
  return Array.from({ length: 192 }, (_, i) => point(i));
}

async function toggle(page, id) {
  if (await page.locator('#layers-card').getAttribute('open') === null) await page.locator('#layers-toggle').click();
  await page.locator('label.weather-switch', { has: page.locator(`#${id}`) }).click();
}

async function open(page, { cloudStatus = 200, temperatureStatus = 200 } = {}) {
  const requests = { clouds: [], temperature: [] };
  await page.route('**/api/replays', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/preview', (route) => route.fulfill({ json: fixture() }));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/)/, (route) => route.abort());
  // Registered after the generic abort, so these take precedence.
  await page.route('https://view.eumetsat.int/**', (route) => {
    requests.clouds.push(new URL(route.request().url()).searchParams.get('time'));
    return cloudStatus === 200
      ? route.fulfill({ body: PNG, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' } })
      : route.fulfill({ status: cloudStatus, body: 'unavailable', headers: { 'access-control-allow-origin': '*' } });
  });
  await page.route(/open-meteo\.com/, (route) => {
    requests.temperature.push(route.request().url());
    return temperatureStatus === 200
      ? route.fulfill({ json: temperatures(), headers: { 'access-control-allow-origin': '*' } })
      : route.fulfill({ status: temperatureStatus, body: 'unavailable', headers: { 'access-control-allow-origin': '*' } });
  });
  await page.goto('/');
  await expect(page.locator('#source-badge')).not.toHaveText('Loading recording');
  await page.locator('#timeline').fill('0');
  return requests;
}

test('weather is off by default and follows the causal 15-minute slot', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const requests = await open(page);
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-ready', 'true');
  expect(requests.clouds).toEqual([]);
  expect(requests.temperature).toEqual([]);

  // The Layers menu opens from its button; switches are real switches with their state as text.
  await page.locator('#layers-toggle').click();
  await expect(page.getByRole('switch', { name: /Satellite clouds/ })).toBeVisible();
  await expect(page.locator('#weather-hint')).toBeVisible();
  await toggle(page, 'weather-clouds');
  await expect(page.locator('#clouds-detail')).toBeVisible();
  await expect(page.locator('#weather-hint')).toBeHidden();
  const first = slot(start);
  await expect(page.locator('#clouds-status')).toHaveText(`Meteosat ${iso(first).slice(11, 16)} UTC`);
  expect(requests.clouds[0]).toBe(iso(first));
  await expect(page.locator('#weather-credit')).toHaveText('Clouds: Meteosat © EUMETSAT');

  // Same slot: no new request. Next slot: exactly that slot is requested, never a later one.
  await page.locator('#timeline').fill('1');
  await page.locator('#timeline').fill('2');
  const second = slot(start + 1200);
  await expect(page.locator('#clouds-status')).toHaveText(`Meteosat ${iso(second).slice(11, 16)} UTC`);
  expect(new Set(requests.clouds)).toEqual(new Set([iso(first), iso(second)]));
  expect(requests.clouds.every((time) => Date.parse(time) / 1000 <= start + 1200 - 900)).toBe(true);
  expect(errors).toEqual([]);
});

test('temperature explains itself with a scale and point values; a failed source leaves the map working', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const requests = await open(page, { cloudStatus: 503 });
  await toggle(page, 'weather-temperature');
  await expect(page.locator('#temperature-status')).toHaveText(/^Model \d\d:\d\d UTC$/);
  await expect(page.locator('#temperature-detail')).toBeVisible();
  await expect(page.locator('#temp-span')).toHaveText('−2.0 °C to 6.0 °C');
  await expect(page.locator('#temp-range')).toBeVisible();
  // Bilinear value under the selected aircraft (19.0 E, 47.2 N) from the mocked grid.
  await expect(page.locator('#temp-aircraft-label')).toHaveText('Ground below TEST ONE');
  await expect(page.locator('#temp-aircraft')).toHaveText('3.6 °C');
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-ready', 'true');
  const box = await page.locator('#airspace-map').boundingBox();
  await page.mouse.move(box.x + box.width * .45, box.y + box.height * .6);
  await expect(page.locator('#temp-pointer')).toHaveText(/^−?\d\.\d °C$/);
  await expect(page.locator('#temp-marker')).toBeVisible();
  expect(requests.temperature).toHaveLength(1);
  expect(requests.temperature[0]).toContain('start_date=2026-11-26');

  await toggle(page, 'weather-clouds');
  await expect(page.locator('#clouds-status')).toHaveText(/^Unavailable for \d\d:\d\d UTC$/);
  await expect(page.locator('#clouds-status')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('#selected-callsign')).toHaveText('TEST ONE');
  await page.locator('#timeline').fill('1');
  await expect(page.locator('#selected-time')).toContainText(iso(start + 600).slice(11, 19));

  await toggle(page, 'weather-temperature');
  await expect(page.locator('#temperature-detail')).toBeHidden();
  await expect(page.locator('#weather-credit')).toHaveText('Clouds: Meteosat © EUMETSAT');
  expect(errors).toEqual([]);
});
