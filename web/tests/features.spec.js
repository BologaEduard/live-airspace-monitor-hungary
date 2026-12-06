import { test, expect } from '@playwright/test';

// Optional map features share one Layers card; every traffic switch starts off.
test.skip(Boolean(process.env.STATIC_SITE), 'Runs against the local server build.');

test('layers card lists traffic switches, all off by default', async ({ page }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/)/, (route) => route.abort());
  await page.goto('/');
  const card = page.locator('#layers-card');
  await expect(card.locator('h2')).toHaveText('Layers');
  // Airspace outlines were planned but not built: no openAIP export could be obtained without an account.
  await expect(page.locator('#layer-airspace')).toHaveCount(0);
  for (const id of ['layer-altcolour', 'layer-density']) {
    await expect(page.locator(`#${id}`)).toHaveAttribute('role', 'switch');
    await expect(page.locator(`#${id}`)).not.toBeChecked();
    await expect(page.locator(`#${id}-status`)).toHaveText('Off');
  }
  await expect(page.locator('#weather-clouds')).not.toBeChecked();
  await expect(page.locator('#weather-temperature')).not.toBeChecked();
  await card.locator('label', { has: page.locator('#layer-density') }).click();
  await expect(page.locator('#layer-density')).toBeChecked();
  await expect(page.locator('#layer-density-status')).toHaveText('On');
});
