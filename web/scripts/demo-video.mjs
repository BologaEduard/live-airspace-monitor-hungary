// Records the 3-minute demo tour: live mode first, then the archive replay.
// Usage (from web/, with `serve --live ...` running locally):
//   node scripts/demo-video.mjs [url=http://127.0.0.1:8030/] [outDir=../demo-video]
// Writes demo-raw.webm plus demo-raw.json (content start offset), then run scripts/demo-cut.mjs.
// External requests are blocked except the two keyless weather services (only used once the
// weather layers are switched on). No credentials reach the browser.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const [,, url = 'http://127.0.0.1:8030/', outDir = '../demo-video'] = process.argv;
const out = resolve(outDir);
mkdirSync(out, { recursive: true });

const size = { width: 1920, height: 1080 };
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: false, args: ['--window-size=1920,1180'] });
const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1, recordVideo: { dir: out, size } });
const page = await context.newPage();
const videoStart = Date.now();
await page.addInitScript(() => localStorage.setItem('airspace-theme', 'light'));
const allowed = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/|^https:\/\/(view\.eumetsat\.int|api\.open-meteo\.com|historical-forecast-api\.open-meteo\.com)\//;
await page.route((u) => !allowed.test(u.href), (route) => route.abort());

// ---- overlay helpers: a visible cursor, highlight rings, one caption line, a section chip ----
await page.addInitScript(() => {
  const css = `
  #demo-cursor{position:fixed;z-index:10001;left:0;top:0;width:22px;height:22px;margin:-3px 0 0 -3px;pointer-events:none;transition:transform 60ms linear}
  #demo-cursor svg{filter:drop-shadow(0 2px 3px #0006)}
  #demo-cursor.down::after{content:'';position:absolute;left:-11px;top:-11px;width:28px;height:28px;border-radius:50%;border:2px solid #b47512;animation:demo-tap 420ms ease-out forwards}
  @keyframes demo-tap{from{transform:scale(.4);opacity:1}to{transform:scale(1.4);opacity:0}}
  .demo-ring{position:fixed;z-index:10000;pointer-events:none;border:3px solid #e0a03a;border-radius:14px;box-shadow:0 0 0 6px #e0a03a33;animation:demo-ring-in 420ms cubic-bezier(.2,.8,.2,1) both}
  .demo-ring.out{animation:demo-ring-out 300ms ease-in forwards}
  @keyframes demo-ring-in{from{opacity:0;transform:scale(1.15)}to{opacity:1;transform:scale(1)}}
  @keyframes demo-ring-out{to{opacity:0;transform:scale(1.05)}}
  #demo-caption{position:fixed;z-index:9999;left:50%;bottom:128px;transform:translateX(-50%);max-width:62%;padding:12px 20px;border-radius:12px;background:#132736eb;color:#fff;font:600 21px/1.4 'Manrope Variable',sans-serif;box-shadow:0 8px 24px -8px #0008;transition:opacity 350ms;pointer-events:none;text-align:center;opacity:0}
  #demo-chip{position:fixed;z-index:9999;left:24px;bottom:24px;padding:8px 14px;border-radius:999px;background:#132736eb;color:#fff;font:700 17px/1 'Manrope Variable',sans-serif;letter-spacing:.01em;pointer-events:none;transition:opacity 350ms;opacity:0;display:flex;gap:9px;align-items:center}
  #demo-chip i{width:10px;height:10px;border-radius:50%;background:#e0a03a}
  #demo-chip.live i{background:#e7805f;animation:demo-pulse 1.6s ease-in-out infinite}
  @keyframes demo-pulse{50%{opacity:.35}}`;
  addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style'); style.textContent = css; document.head.append(style);
    const cursor = document.createElement('div'); cursor.id = 'demo-cursor';
    cursor.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2l15 8.5-6.6 1.4L8 18z" fill="#fff" stroke="#132736" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.body.append(cursor);
    addEventListener('mousemove', (e) => { cursor.style.transform = `translate(${e.clientX}px,${e.clientY}px)`; }, true);
    addEventListener('mousedown', () => { cursor.classList.remove('down'); void cursor.offsetWidth; cursor.classList.add('down'); }, true);
  });
});

const wait = (ms) => page.waitForTimeout(ms);
let mouse = { x: 960, y: 540 };
async function moveTo(x, y, steps = 24) { await page.mouse.move(x, y, { steps }); mouse = { x, y }; }
async function clickEl(locator, { steps = 24 } = {}) {
  const el = typeof locator === 'string' ? page.locator(locator).first() : locator;
  await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  await moveTo(box.x + box.width / 2, box.y + box.height / 2, steps);
  await wait(120);
  await page.mouse.down(); await page.mouse.up();
}
async function selectIn(selector, value) { await clickEl(selector); await wait(250); await page.selectOption(selector, value); }
async function ring(selector, ms = 2600, pad = 8) {
  await page.evaluate(({ selector, ms, pad }) => {
    const el = document.querySelector(selector); if (!el) return;
    const r = el.getBoundingClientRect();
    const node = document.createElement('div'); node.className = 'demo-ring';
    Object.assign(node.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + 2 * pad}px`, height: `${r.height + 2 * pad}px` });
    document.body.append(node);
    setTimeout(() => { node.classList.add('out'); setTimeout(() => node.remove(), 320); }, ms);
  }, { selector, ms, pad });
}
async function caption(text) {
  await page.evaluate((value) => {
    let node = document.getElementById('demo-caption');
    if (!node) { node = document.createElement('div'); node.id = 'demo-caption'; document.body.append(node); }
    if (value) node.textContent = value;
    node.style.opacity = value ? '1' : '0';
  }, text);
}
async function chip(text, live = false) {
  await page.evaluate(({ text, live }) => {
    let node = document.getElementById('demo-chip');
    if (!node) { node = document.createElement('div'); node.id = 'demo-chip'; document.body.append(node); }
    node.className = live ? 'live' : '';
    node.innerHTML = '<i></i>'; node.append(text);
    node.style.opacity = text ? '1' : '0';
  }, { text, live });
}
const setFrame = (index) => page.evaluate((value) => {
  const timeline = document.getElementById('timeline');
  timeline.value = String(value); timeline.dispatchEvent(new Event('input', { bubbles: true }));
}, index);
const maxFrame = () => page.evaluate(() => Number(document.getElementById('timeline').max));
async function scrollIn(selector, dy, times, pause = 450) {
  const box = await page.locator(selector).boundingBox();
  await moveTo(box.x + box.width / 2, Math.min(box.y + box.height / 2, 900), 14);
  for (let i = 0; i < times; i += 1) { await page.mouse.wheel(0, dy); await wait(pause); }
}
/** The aircraft marker nearest to a point inside the map, so the click lands on a real one. */
async function markerNear(x, y) {
  const index = await page.evaluate(({ x, y }) => {
    const items = [...document.querySelectorAll('.aircraft-marker:not(.stale)')];
    let best = -1, d = Infinity;
    items.forEach((el, i) => { const r = el.getBoundingClientRect(); const dd = Math.hypot(r.x + r.width / 2 - x, r.y + r.height / 2 - y); if (dd < d && r.width) { d = dd; best = i; } });
    return best;
  }, { x, y });
  return page.locator('.aircraft-marker:not(.stale)').nth(index);
}

await page.goto(url);
await page.waitForSelector('#airspace-map[data-ready=true]', { state: 'attached' });
const SKIP_LIVE = Boolean(process.env.DEMO_SKIP_LIVE); // dry run of the archive part without a live server
if (!SKIP_LIVE) await page.waitForFunction(() => document.getElementById('source-badge')?.dataset.state === 'live', null, { timeout: 60000 });
await wait(2500); // arrival animation settles
const contentStart = (Date.now() - videoStart) / 1000;
const marks = [];
const mark = (name) => marks.push({ name, t: +((Date.now() - videoStart) / 1000 - contentStart).toFixed(2) });

// ============================== LIVE ==============================
mark('live');
if (!SKIP_LIVE) {
await chip('Live mode', true);
await caption('Live: the local server polls OpenSky every 15 seconds; the login stays on the server');
await moveTo(700, 120);
await ring('.source', 4200);
await wait(5200);
await caption('');

// A new poll arrives: the timeline grows and the map follows the newest frame.
const before = await maxFrame();
await ring('#follow-latest', 3000);
await page.waitForFunction((m) => Number(document.getElementById('timeline').max) > m, before, { timeout: 20000 }).catch(() => {});
await ring('.timeline-track', 2400);
await wait(3000);

// Select an aircraft near Budapest.
const marker = await markerNear(1000, 470);
await clickEl(marker, { steps: 30 });
await wait(1800);
await ring('#measurements', 3200);
await wait(3600);
await scrollIn('.sidebar', 260, 3, 500);
await wait(2600);
await scrollIn('.sidebar', -260, 3, 250);

// Look back, then return to live.
const now = await maxFrame();
await clickEl('#timeline');
await setFrame(Math.max(0, now - 6));
await wait(1200);
await ring('#follow-latest', 2400);
await caption('Looking back pauses following; new polls still arrive');
await wait(3200);
await clickEl('#follow-latest');
await caption('');
await wait(2200);

// Live statistics.
await clickEl('#tab-alerts');
await wait(1200);
await ring('#traffic', 3200);
await wait(5200);
mark('live-end');
}

// ============================== ARCHIVE ==============================
await clickEl('#tab-map');
await wait(800);
mark('archive');
await chip('Archive replay');
const archiveValue = await page.evaluate(() => [...document.getElementById('dataset-select').options].find((o) => o.value !== 'live')?.value);
if (!SKIP_LIVE) {
  await selectIn('#dataset-select', archiveValue);
  await page.waitForFunction(() => document.getElementById('source-badge')?.dataset.state !== 'live');
}
await caption('Archive: a recorded 3-hour window over Hungary, replayed poll by poll');
await ring('#dataset-picker', 2800);
await wait(3600);
await caption('');

// Playback.
await setFrame(0);
await selectIn('#playback-speed', '20');
await ring('#playback-speed', 1800);
await clickEl('#play-toggle');
await wait(10500);
await clickEl('#play-toggle');

// Alert with evidence.
await setFrame(18);
await wait(1200);
await ring('#evidence-list .evidence-entry', 2600);
await wait(1400);
await clickEl('#evidence-list .evidence-entry summary');
await caption('Each alert carries its measurement, the rule threshold and its data limitations');
await wait(3800);
await clickEl('#evidence-list .evidence-entry .show-aircraft');
await caption('Show on map draws the measured evidence at the frame it was known');
await wait(5000);
await caption('');
await scrollIn('.sidebar', 300, 3, 450);
await ring('#profile', 2600);
await wait(3000);
await scrollIn('.sidebar', -300, 4, 200);

// 3D and Follow.
await clickEl('#view-3d');
await wait(1500);
await clickEl('#follow-aircraft');
await selectIn('#playback-speed', '5');
await clickEl('#play-toggle');
await wait(8500);
await clickEl('#play-toggle');
await clickEl('#follow-aircraft');
await wait(500);

// 3D model.
await clickEl('label:has(#model3d)');
await wait(5500);
await clickEl('label:has(#model3d)');
await clickEl('#view-3d');
await wait(600);
await clickEl('#fit-region');
await wait(1400);

// Layers.
await clickEl('#layers-toggle');
await wait(900);
await clickEl('label:has(#layer-altcolour)');
await wait(2600);
await clickEl('label:has(#layer-altcolour)');
await clickEl('label:has(#layer-density)');
await wait(3000);
await clickEl('label:has(#layer-density)');
await clickEl('label:has(#weather-clouds)');
await clickEl('label:has(#weather-temperature)');
await caption('Weather layers follow the frame time: Meteosat clouds and Open-Meteo temperature');
await wait(6500);
await caption('');
await clickEl('label:has(#weather-clouds)');
await clickEl('label:has(#weather-temperature)');
await page.keyboard.press('Escape');
await wait(1000);

// Alert log, late in the recording so the log is full.
await setFrame((await maxFrame()) - 2);
await wait(800);
await clickEl('#tab-alerts');
await wait(1500);
await ring('#log-timeline', 2800);
await wait(3000);
await scrollIn('#alerts-body', 200, 5, 450);
await clickEl('.strip .strip-toggle');
await wait(3500);

// Method.
await clickEl('#tab-method');
await wait(2200);
await scrollIn('#method-view', 220, 6, 550);
await wait(1200);
await scrollIn('#method-view', 220, 5, 550);
await ring('#chart-recall', 2600);
await wait(3200);

// Dark theme, back on the map.
await clickEl('#tab-map');
await wait(1500);
await clickEl('#theme-toggle');
await wait(3500);
await chip('');
mark('end');
await wait(1500);

const video = page.video();
await context.close();
const raw = resolve(out, 'demo-raw.webm');
await video.saveAs(raw);
await video.delete();
await browser.close();
writeFileSync(resolve(out, 'demo-raw.json'), JSON.stringify({ contentStart, marks }, null, 2));
console.log(raw, JSON.stringify({ contentStart, marks }));
