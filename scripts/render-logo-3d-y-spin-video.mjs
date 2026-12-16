import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, statSync } from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const framesDir = path.join(root, 'events/assets/_logo-3d-frames');
const outMp4 = path.join(root, 'events/assets/logo-3d-y-spin-loop.mp4');

const SIZE = 1080;
const FPS = 60;
const DURATION_S = 6;
const FRAME_COUNT = Math.round(FPS * DURATION_S);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: 'inherit' });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });
}

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const filePath = path.join(root, urlPath.replace(/^\//, ''));
      if (!filePath.startsWith(root) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port });
    });
  });
}

await fs.rm(framesDir, { recursive: true, force: true });
await fs.mkdir(framesDir, { recursive: true });

const { server, port } = await startStaticServer();
const pageUrl = `http://127.0.0.1:${port}/events/logo-3d-y-spin.html`;
console.log('Serving', pageUrl);

const browser = await chromium.launch({
  headless: true,
  args: ['--force-color-profile=srgb'],
});
const page = await browser.newPage({
  viewport: { width: SIZE, height: SIZE },
  deviceScaleFactor: 1,
});

page.on('pageerror', (err) => console.error('pageerror:', err.message));
page.on('console', (msg) => {
  if (msg.type() === 'error') console.error('console:', msg.text());
});

await page.goto(pageUrl, { waitUntil: 'networkidle', timeout: 120000 });
await page.waitForFunction(() => window.__logo3dReady instanceof Promise, null, { timeout: 30000 });
await page.waitForFunction(async () => {
  await window.__logo3dReady;
  return typeof window.__logo3dSetTime === 'function';
}, null, { timeout: 120000 });
await page.waitForTimeout(300);

await page.addStyleTag({
  content: `
    html,body{width:${SIZE}px!important;height:${SIZE}px!important;margin:0!important;background:#000!important}
    body{display:block!important}
    #stage{
      width:${SIZE}px!important;
      height:${SIZE}px!important;
      max-width:none!important;
      max-height:none!important;
    }
  `,
});

await page.evaluate(() => {
  document.getAnimations({ subtree: true }).forEach((a) => {
    try { a.pause(); } catch (_) {}
  });
});

const stage = page.locator('#stage');
console.log(`Rendering ${FRAME_COUNT} frames @ ${FPS}fps, ${SIZE}x${SIZE}, loop=${DURATION_S}s...`);

for (let i = 0; i < FRAME_COUNT; i++) {
  const tMs = (i / FPS) * 1000;
  await page.evaluate((t) => {
    document.getAnimations({ subtree: true }).forEach((a) => {
      try { a.pause(); } catch (_) {}
    });
    window.__logo3dSetTime?.(t);
  }, tMs);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const file = path.join(framesDir, `frame_${String(i).padStart(4, '0')}.png`);
  await stage.screenshot({ path: file, type: 'png' });

  if (i % 60 === 0 || i === FRAME_COUNT - 1) {
    console.log(`  frame ${i + 1}/${FRAME_COUNT} (t=${(tMs / 1000).toFixed(3)}s)`);
  }
}

await browser.close();
server.close();

console.log('Encoding H.264 mp4...');
await run('ffmpeg', [
  '-y',
  '-framerate', String(FPS),
  '-i', path.join(framesDir, 'frame_%04d.png'),
  '-c:v', 'libx264',
  '-preset', 'slow',
  '-crf', '16',
  '-pix_fmt', 'yuv420p',
  '-movflags', '+faststart',
  '-an',
  outMp4,
]);

await fs.rm(framesDir, { recursive: true, force: true });
const stat = await fs.stat(outMp4);
console.log('Done:');
console.log(' ', outMp4);
console.log(`  ${SIZE}x${SIZE} @ ${FPS}fps, ${DURATION_S}s, size=${(stat.size / 1024 / 1024).toFixed(2)}MB`);
