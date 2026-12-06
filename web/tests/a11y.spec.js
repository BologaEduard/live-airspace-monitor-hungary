import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// Automated WCAG 2.1 AA checks (axe-core) for every view in both themes.
// The map canvas is excluded: its tiles are imagery, described by the readout and the table views.
for (const theme of ['light', 'dark']) {
  for (const view of ['map', 'alerts', 'method']) {
    test(`no WCAG A/AA violations: ${view} view, ${theme} theme`, async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('airspace-theme', t), theme);
      await page.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/)/, (route) => route.abort());
      await page.goto(`/#${view}`);
      await expect(page.locator('#airspace-map')).toHaveAttribute('data-ready', 'true');
      await page.waitForTimeout(2800); // arrival motion settles; contrast is measured at rest
      if (view === 'map') await page.locator('#layers-toggle').click();
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .exclude('.maplibregl-canvas')
        .analyze();
      const summary = results.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join(' | ')}`);
      expect(summary).toEqual([]);
    });
  }
}
