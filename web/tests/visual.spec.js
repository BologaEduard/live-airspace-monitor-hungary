import { test, expect } from '@playwright/test';

// Reference screenshots of the final look, so a late change cannot alter it unnoticed.
// Local only (baselines are per platform; CI does not run Playwright). Update on purpose with
// `npx playwright test tests/visual.spec.js --update-snapshots` and review the new images.
test.skip(Boolean(process.env.STATIC_SITE), 'Baselines are taken from the local server build.');

const shots = [
  { name: 'map-light', theme: 'light', view: 'map', size: [1440, 900], frame: '18' },
  { name: 'alerts-light', theme: 'light', view: 'alerts', size: [1440, 900], frame: '18' },
  { name: 'method-dark', theme: 'dark', view: 'method', size: [1440, 900] },
  { name: 'map-mobile', theme: 'light', view: 'map', size: [390, 844], frame: '18' },
];

for (const shot of shots) {
  test(`looks as approved: ${shot.name}`, async ({ page }) => {
    await page.setViewportSize({ width: shot.size[0], height: shot.size[1] });
    await page.addInitScript((t) => localStorage.setItem('airspace-theme', t), shot.theme);
    await page.emulateMedia({ reducedMotion: 'reduce' }); // no arrival flight, glides or sweeps
    await page.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/)/, (route) => route.abort());
    await page.goto('/');
    await expect(page.locator('#source-badge')).toHaveText('Recorded replay');
    if (shot.frame) await page.locator('#timeline').fill(shot.frame);
    if (shot.view !== 'map') await page.locator(`#tab-${shot.view}`).click();
    await page.waitForTimeout(1500); // map tiles and charts settle
    await expect(page).toHaveScreenshot(`${shot.name}.png`, { animations: 'disabled', maxDiffPixelRatio: 0.01 });
  });
}
