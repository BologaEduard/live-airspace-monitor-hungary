import { test, expect } from '@playwright/test';

// Final polish checks: readable map labels.
const blockExternal = (page) => page.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/)/, (route) => route.abort());

for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) {
  test(`map labels do not overlap each other at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await blockExternal(page);
    await page.goto('/');
    await expect(page.locator('#airspace-map')).toHaveAttribute('data-ready', 'true');
    await page.waitForTimeout(2800); // the arrival camera move ends
    const overlaps = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('.country-label, .city-label, .airport-label')]
        .filter((node) => node.offsetParent && getComputedStyle(node).display !== 'none')
        .map((node) => ({ name: node.textContent, r: node.getBoundingClientRect() }));
      const hits = [];
      for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i].r, b = boxes[j].r;
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) hits.push(`${boxes[i].name} / ${boxes[j].name}`);
      }
      return hits;
    });
    expect(overlaps).toEqual([]);
  });
}

test('profile without enough observations is one short line, with no empty table', async ({ page }) => {
  await blockExternal(page);
  await page.goto('/');
  await expect(page.locator('#source-badge')).toHaveText('Recorded replay');
  await page.locator('#timeline').fill('0');
  await expect(page.locator('#profile-chart')).toContainText('after two observations');
  expect((await page.locator('#profile-chart').boundingBox()).height).toBeLessThan(40);
  await expect(page.locator('#profile .table-view')).toBeHidden();
  await page.locator('#timeline').fill('20');
  await expect(page.locator('#profile .table-view')).toBeVisible();
});

test('accent colour is spent only on what needs attention', async ({ page }) => {
  await blockExternal(page);
  await page.goto('/');
  await expect(page.locator('#source-badge')).toHaveText('Recorded replay');
  await page.locator('#timeline').fill('600'); // end of the recording: every alert is closed
  await page.locator('#tab-alerts').click();
  await expect(page.locator('.strip.is-closed').first()).toBeVisible();
  const colours = await page.evaluate(() => {
    const css = (node, pseudo, prop) => getComputedStyle(node, pseudo)[prop];
    const probe = document.createElement('span'); document.body.append(probe);
    const resolve = (value) => { probe.style.color = value; return getComputedStyle(probe).color; };
    const strip = document.querySelector('.strip.is-closed');
    return {
      coral: resolve('var(--coral)'), lineStrong: resolve('var(--line-strong)'),
      activeZero: css(document.getElementById('count-active'), null, 'color'),
      closedEdge: css(strip, '::before', 'backgroundColor'),
      closedSeverity: css(strip.querySelector('.severity'), '::before', 'backgroundColor'),
    };
  });
  expect(colours.activeZero).not.toBe(colours.coral); // a zero is not an alarm
  expect(colours.closedEdge).toBe(colours.lineStrong); // closed rows step back
  expect(colours.closedSeverity).not.toBe(colours.coral);
  await page.locator('#tab-method').click();
  expect(await page.locator('.rule-card').first().evaluate((node) => getComputedStyle(node, '::after').content)).toBe('none');
});

for (const [width, height] of [[1440, 900], [1280, 720], [1200, 800], [1024, 768]]) {
  test(`dock fits the map and leaves the zoom buttons free at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await blockExternal(page);
    await page.goto('/');
    await expect(page.locator('#airspace-map')).toHaveAttribute('data-ready', 'true');
    const problems = await page.evaluate(() => {
      const dock = document.querySelector('.dock').getBoundingClientRect();
      const out = [...document.querySelectorAll('.dock > *')].filter((n) => n.offsetParent && n.getBoundingClientRect().right > dock.right + 1).map((n) => n.id || n.className);
      const zoom = document.querySelector('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-group');
      const z = zoom && zoom.offsetParent ? zoom.getBoundingClientRect() : null;
      if (z && dock.left < z.right && z.left < dock.right && dock.top < z.bottom && z.top < dock.bottom) out.push('covers zoom buttons');
      return out;
    });
    expect(problems).toEqual([]);
  });
}

test('a shared link shows a title, description and preview image', async ({ page, request }) => {
  await blockExternal(page);
  await page.goto('/');
  const meta = (property) => page.locator(`meta[property="${property}"]`).getAttribute('content');
  expect(await meta('og:title')).toBe('Hungarian airspace monitor');
  expect(await meta('og:description')).toMatch(/explainable anomaly alerts/);
  expect(await meta('og:image')).toBe('https://airspace.bologaeduard.app/og.png');
  expect(await page.locator('meta[name="twitter:card"]').getAttribute('content')).toBe('summary_large_image');
  const image = await request.get('/og.png');
  expect(image.status()).toBe(200);
  expect(image.headers()['content-type']).toBe('image/png');
});
