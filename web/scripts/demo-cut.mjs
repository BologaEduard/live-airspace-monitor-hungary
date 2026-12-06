// Cuts the recorded tour into the final 3:00 video: 3 s opening card, 174 s tour, 3 s closing card,
// background music with fades. Needs ffmpeg on PATH and the local server for the card fonts.
// Usage (from web/): node scripts/demo-cut.mjs <music file> [url=http://127.0.0.1:8030/] [dir=../demo-video]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const [,, music, url = 'http://127.0.0.1:8030/', dirArg = '../demo-video'] = process.argv;
if (!music) throw new Error('Usage: node scripts/demo-cut.mjs <music file> [url] [dir]');
const dir = resolve(dirArg);
const { contentStart, marks } = JSON.parse(readFileSync(resolve(dir, 'demo-raw.json'), 'utf8'));
const recorded = marks.find((m) => m.name === 'end').t;
const TOUR = 174, CARD = 3, TOTAL = TOUR + 2 * CARD;
const speed = TOUR / recorded;
if (speed < 0.9 || speed > 1.1) throw new Error(`Tour is ${recorded}s; adjust the waits in demo-video.mjs (needs about ${TOUR}s).`);

// Cards rendered with the app's own font and colours.
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/|localhost(?::\d+)?\/)/, (route) => route.abort());
await page.goto(url);
await page.evaluate(() => document.fonts.ready);
async function card(file, html) {
  await page.evaluate((markup) => {
    document.body.innerHTML = markup;
    document.body.style.cssText = 'margin:0;background:#0c1a24';
  }, html);
  await page.waitForTimeout(300);
  await page.screenshot({ path: resolve(dir, file) });
}
const frame = (inner) => `<div style="position:fixed;inset:0;display:grid;place-items:center;background:radial-gradient(1200px 700px at 30% 20%,#173b50 0%,#0c1a24 70%);font-family:'Manrope Variable',sans-serif;color:#e3edf2">
  <svg style="position:absolute;inset:0;opacity:.18" width="1920" height="1080"><g fill="none" stroke="#84c5db" stroke-width="1.5">
  <path d="M-40 820 C 420 640, 860 700, 1960 260"/><path d="M-40 300 C 520 420, 1160 360, 1960 720" stroke-dasharray="6 10"/><path d="M300 1120 C 520 760, 980 520, 1500 -40"/></g></svg>
  <div style="position:relative;text-align:left;width:1180px">${inner}</div></div>`;
await card('card-open.png', frame(`
  <div style="display:flex;align-items:center;gap:14px;color:#84c5db;font-weight:700;font-size:26px"><span style="width:12px;height:12px;border-radius:50%;background:#e7805f"></span>BME MSc, AI in Practice 2026</div>
  <h1 style="margin:26px 0 22px;font-size:96px;line-height:1.02;font-weight:800;letter-spacing:-.02em">Live Airspace Monitor<br>for Hungary</h1>
  <p style="margin:0;font-size:32px;line-height:1.4;color:#c2d3dc">Live OpenSky tracking, archive replay and explainable anomaly alerts</p>`));
await card('card-close.png', frame(`
  <h1 style="margin:0 0 34px;font-size:80px;line-height:1.05;font-weight:800;letter-spacing:-.02em">Try it yourself</h1>
  <p style="margin:0 0 14px;font-size:40px;font-weight:700;color:#84c5db">airspace.bologaeduard.app</p>
  <p style="margin:0 0 48px;font-size:28px;color:#c2d3dc">github.com/BologaEduard/live-airspace-monitor-hungary</p>
  <p style="margin:0;font-size:22px;color:#93a9b8">Data: The OpenSky Network. Weather: EUMETSAT Meteosat, Open-Meteo. Map: Natural Earth.</p>`));
await browser.close();

const out = resolve(dir, `airspace-demo-${new Date().toISOString().slice(0, 10)}.mp4`);
const filter = [
  `[0:v]loop=loop=-1:size=1:start=0,trim=duration=${CARD},fps=30,format=yuv420p,fade=t=in:st=0:d=0.6,fade=t=out:st=${CARD - 0.5}:d=0.5,setsar=1[a]`,
  `[1:v]trim=start=${contentStart.toFixed(2)}:duration=${recorded.toFixed(2)},setpts=(PTS-STARTPTS)*${speed.toFixed(5)},fps=30,scale=1920:1080,format=yuv420p,trim=duration=${TOUR},fade=t=in:st=0:d=0.5,fade=t=out:st=${TOUR - 0.5}:d=0.5,setsar=1[b]`,
  `[2:v]loop=loop=-1:size=1:start=0,trim=duration=${CARD},fps=30,format=yuv420p,fade=t=in:st=0:d=0.5,fade=t=out:st=${CARD - 0.8}:d=0.8,setsar=1[c]`,
  '[a][b][c]concat=n=3:v=1:a=0[v]',
  `[3:a]atrim=duration=${TOTAL},asetpts=PTS-STARTPTS,volume=0.7,afade=t=in:st=0:d=2,afade=t=out:st=${TOTAL - 3.5}:d=3.5[m]`,
].join(';');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error',
  '-i', resolve(dir, 'card-open.png'), '-i', resolve(dir, 'demo-raw.webm'), '-i', resolve(dir, 'card-close.png'), '-stream_loop', '-1', '-i', resolve(music),
  '-filter_complex', filter, '-map', '[v]', '-map', '[m]', '-t', String(TOTAL),
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out], { stdio: 'inherit' });
console.log(out);
