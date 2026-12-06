import { test, expect } from '@playwright/test';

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
