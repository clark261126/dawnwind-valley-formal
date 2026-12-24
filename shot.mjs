// Dawnwind Valley — screenshot rig.
// Serves game/ over a throwaway localhost server (ES modules will not load
// from file://), drives headless Chromium with software GL, captures the
// three entry screenshots at 1152x648 and reports console errors + FPS.
//
//   node shot.mjs
//
// playwright-core is resolved from this repo if installed, else from the
// sibling practice repo's node_modules.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const here = fileURLToPath(new URL('.', import.meta.url));
const gameDir = join(here, 'game');
const shotDir = join(here, 'screenshots');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const rel = normalize(urlPath === '/' ? 'index.html' : urlPath.slice(1));
    if (rel.startsWith('..')) throw new Error('outside game dir');
    const body = await readFile(join(gameDir, rel));
    res.writeHead(200, { 'content-type': MIME[extname(rel)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

async function loadPlaywright() {
  try {
    return await import('playwright-core');
  } catch {
    const sibling = join(here, '..', 'open-world-3d-v5', 'node_modules', 'playwright-core', 'index.mjs');
    return import(sibling);
  }
}

function chromiumPath() {
  const cache = join(process.env.HOME, '.cache', 'ms-playwright');
  const entries = readdirSync(cache).filter((d) => d.startsWith('chromium'));
  for (const entry of entries) {
    for (const rel of [
      'chrome-headless-shell-linux64/chrome-headless-shell',
      'chrome-linux/chrome',
      'chrome-linux64/chrome',
    ]) {
      const candidate = join(cache, entry, rel);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error('no chromium build found under ~/.cache/ms-playwright');
}

const { chromium } = await loadPlaywright();
const browser = await chromium.launch({
  executablePath: chromiumPath(),
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1152, height: 648 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console: ${m.text()}`);
});

await page.goto(`http://127.0.0.1:${port}/index.html?shot=${Date.now()}`);
await page.waitForFunction(() => window.__dawnwind !== undefined, null, { timeout: 20000 });
await page.waitForTimeout(3500);

async function capture(name, setup) {
  await page.evaluate(setup);
  await page.evaluate(() => document.getElementById('toast').classList.remove('show'));
  await page.waitForTimeout(1600);
  const path = join(shotDir, name);
  await page.screenshot({ path, type: 'jpeg', quality: 84 });
  const bytes = statSync(path).size;
  const md5 = createHash('md5').update(await readFile(path)).digest('hex');
  console.log(`${name}  ${(bytes / 1024).toFixed(0)} KiB  md5 ${md5}`);
  if (bytes > 256 * 1024) throw new Error(`${name} exceeds 256 KiB`);
}

// 1 — spawn vista: village, windmill, lake and peaks in one frame.
await capture('01-spawn.jpg', () => {
  const g = window.__dawnwind;
  g.setTime(0.36);
  g.teleport(7, 66);
  g.look(0.42, -0.13);
  g.setAerial(false);
});

// 2 — aerial survey with the Grand Prix gates lit.
await capture('02-aerial.jpg', () => {
  const g = window.__dawnwind;
  g.setTime(0.5);
  g.teleport(2, 34);
  g.look(0.18, -0.3);
  g.setAerial(true);
  g.startRace();
});

// 3 — starlit village, lanterns and the lighthouse beam.
await capture('03-night.jpg', () => {
  const g = window.__dawnwind;
  g.setAerial(false);
  g.stopRace();
  g.setTime(0.96);
  g.teleport(10, 62);
  g.look(0.42, -0.16);
});

const fps = await page.evaluate(() => new Promise((resolve) => {
  let frames = 0;
  const t0 = performance.now();
  const tick = () => {
    frames++;
    if (performance.now() - t0 < 3000) requestAnimationFrame(tick);
    else resolve(frames / 3);
  };
  requestAnimationFrame(tick);
}));
console.log(`FPS (software GL): ${fps.toFixed(1)}`);
console.log(`errors: ${errors.length}`);
for (const e of errors.slice(0, 8)) console.log('  ' + e);

await browser.close();
server.close();
process.exit(errors.length ? 1 : 0);
