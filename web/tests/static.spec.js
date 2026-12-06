import { test, expect } from '@playwright/test';

// Runs against the public static build (npm run build:static + build-site, served as files).
test.skip(!process.env.STATIC_SITE, 'Set STATIC_SITE=1 and PREVIEW_URL to a static build.');

// Only the site's own origin may be contacted (local copy or the deployed site).
const origin = new URL(process.env.PREVIEW_URL || 'http://127.0.0.1:8000').origin;

test('static build replays the committed bundles without any API or external request', async ({ page }) => {
  const errors = [];
  const requests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('request', (request) => requests.push(new URL(request.url())));
  await page.route((url) => url.origin !== origin, (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('.local-tag')).toHaveText('Public demo');
  await expect(page.locator('#source-badge')).toHaveText('Recorded replay');
  await expect(page.locator('#airspace-map')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('#dataset-select option')).toHaveCount(2);
  await page.locator('#timeline').fill('400');
  await expect(page.locator('.aircraft-marker').first()).toBeVisible();
  await page.locator('#dataset-select').selectOption('1');
  await expect(page.locator('#source-badge')).toHaveText('Synthetic scenario');
  await expect(page.locator('.answer-key')).toBeVisible();
  expect(requests.filter((url) => url.pathname.startsWith('/api/'))).toEqual([]);
  expect(requests.every((url) => url.origin === origin)).toBe(true);
  expect(errors).toEqual([]);
});
