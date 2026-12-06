// Records a scripted tour of the app as a 1920×1080 video, with a short caption per scene.
// Usage (from web/, with the local server running):
//   node scripts/demo-video.mjs [url=http://127.0.0.1:8010/] [outDir=../demo-video]
// The tour uses the bundled recording only; external requests are blocked, nothing is sent out.
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const [,, url = 'http://127.0.0.1:8010/', outDir = '../demo-video'] = process.argv;
const out = resolve(outDir);
mkdirSync(out, { recursive: true });

const size = { width: 1920, height: 1080 };
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1, recordVideo: { dir: out, size } });
const page = await context.newPage();
await page.addInitScript(() => localStorage.setItem('airspace-theme', 'light'));
await page.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/|localhost(?::\d+)?\/)/, (route) => route.abort());

const wait = (ms) => page.waitForTimeout(ms);
async function caption(text) {
  await page.evaluate((value) => {
    let node = document.getElementById('demo-caption');
    if (!node) {
      node = document.createElement('div'); node.id = 'demo-caption';
      Object.assign(node.style, {
        position: 'fixed', zIndex: 9999, left: '50%', bottom: '128px', transform: 'translateX(-50%)', maxWidth: '70%',
        padding: '10px 18px', borderRadius: '12px', background: '#132736e6', color: '#fff', font: '600 20px/1.35 Manrope, sans-serif',
        boxShadow: '0 8px 24px -8px #0008', transition: 'opacity 300ms', pointerEvents: 'none', textAlign: 'center',
      });
      document.body.append(node);
    }
    node.style.opacity = value ? '1' : '0';
    if (value) node.textContent = value;
  }, text);
}
const setFrame = (index) => page.evaluate((value) => {
  const timeline = document.getElementById('timeline');
  timeline.value = String(value); timeline.dispatchEvent(new Event('input', { bubbles: true }));
}, index);

await page.goto(url);
await page.waitForSelector('#airspace-map[data-ready=true]', { state: 'attached' });

// 1. Arrival
await caption('Recorded Hungarian airspace, replayed poll by poll (OpenSky Network, 26 Nov 2026)');
await wait(4500);

// 2. Playback
await setFrame(0);
await page.selectOption('#playback-speed', '20');
await caption('Playback: aircraft glide between the 15-second polls; the values shown are the recorded ones');
await page.click('#play-toggle');
await wait(6000);
await page.click('#play-toggle');

// 3. Alert with evidence
await setFrame(18);
await caption('An alert appears only once its evidence existed at this frame');
await wait(2500);
await page.click('.evidence-entry summary');
await wait(2500);
await caption('Show on map: the measured descent is drawn as evidence, with the rule threshold');
await page.click('.evidence-entry .show-aircraft');
await wait(4500);

// 4. 3D view and Follow
await caption('3D view: altitude as columns; Follow keeps the camera on the selected aircraft');
await page.click('#view-3d');
await wait(1500);
await page.click('#follow-aircraft');
await page.selectOption('#playback-speed', '5');
await page.click('#play-toggle');
await wait(7000);
await page.click('#play-toggle');
await page.click('#follow-aircraft');

// 5. 3D model of the selected type
await caption('A generic 3D model of the aircraft type, drawn at its altitude');
await page.click('label:has(#model3d)');
await wait(4500);
await page.click('label:has(#model3d)');

// 6. Layers
await caption('Layers: altitude colours and a causal traffic density, both off by default');
await page.click('#view-3d');
await page.click('#layers-toggle');
await wait(800);
await page.click('label:has(#layer-altcolour)');
await wait(2200);
await page.click('label:has(#layer-density)');
await wait(3000);
await page.keyboard.press('Escape');
await wait(1500);

// 7. Alert log
await caption('Alert log: each alert with its measurement, threshold, status and limitations');
await page.click('#tab-alerts');
await wait(2500);
for (let i = 0; i < 6; i += 1) { await page.mouse.move(1200, 700); await page.mouse.wheel(0, 160); await wait(450); }
await page.click('.strip .strip-toggle');
await wait(3500);

// 8. Method
await caption('Method: from a raw poll to an explainable alert');
await page.click('#tab-method');
await wait(2500);
for (let i = 0; i < 8; i += 1) { await page.mouse.move(960, 700); await page.mouse.wheel(0, 180); await wait(500); }
await wait(1500);
await caption('');
await wait(1000);

const video = page.video();
await context.close();
const file = resolve(out, `airspace-demo-${new Date().toISOString().slice(0, 10)}.webm`);
await video.saveAs(file);
await video.delete();
await browser.close();
console.log(file);
