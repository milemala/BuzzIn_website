import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const htmlPath = path.join(root, 'events/app-welcome.html');
const framesDir = path.join(root, 'events/assets/_welcome-frames');
const outMp4 = path.join(root, 'events/assets/app-welcome-loop.mp4');

const WIDTH = 1242;
const HEIGHT = 2688;
const FPS = 60;
const DURATION_S = 10;
const FRAME_COUNT = FPS * DURATION_S;
const BASE_TIME_MS = 10000;

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: 'inherit' });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });
}

await fs.rm(framesDir, { recursive: true, force: true });
await fs.mkdir(framesDir, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  args: ['--disable-web-security', '--force-color-profile=srgb'],
});
const page = await browser.newPage({
  viewport: { width: WIDTH, height: HEIGHT },
  deviceScaleFactor: 1,
});

await page.goto(`file://${htmlPath}`, { waitUntil: 'networkidle' });
await page.waitForSelector('.logo-mark');
await page.waitForFunction(() => {
  const img = document.querySelector('.logo-mark');
  return img && img.complete && img.naturalWidth > 0;
});

await page.addStyleTag({
  content: `
    html,body{width:${WIDTH}px!important;height:${HEIGHT}px!important;margin:0!important;background:#151517!important}
    body{display:block!important}
    .phone{
      width:${WIDTH}px!important;
      height:${HEIGHT}px!important;
      max-width:none!important;
      max-height:none!important;
      aspect-ratio:auto!important;
      container-type:size!important;
    }
    .logo-stage{animation:none!important;opacity:1!important;transform:none!important}
  `,
});

await page.evaluate(() => {
  document.getAnimations({ subtree: true }).forEach((a) => {
    try {
      a.pause();
    } catch (_) {}
  });
});

const phone = page.locator('.phone');
console.log(
  `Rendering ${FRAME_COUNT} frames @ ${FPS}fps, ${WIDTH}x${HEIGHT}, loop=${DURATION_S}s from t=${BASE_TIME_MS}ms...`,
);

for (let i = 0; i < FRAME_COUNT; i++) {
  const tMs = BASE_TIME_MS + (i / FPS) * 1000;
  await page.evaluate((t) => {
    for (const a of document.getAnimations({ subtree: true })) {
      try {
        a.pause();
        a.currentTime = t;
      } catch (_) {}
    }
  }, tMs);

  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const file = path.join(framesDir, `frame_${String(i).padStart(4, '0')}.png`);
  await phone.screenshot({ path: file, type: 'png' });

  if (i % 60 === 0 || i === FRAME_COUNT - 1) {
    console.log(`  frame ${i + 1}/${FRAME_COUNT} (t=${(tMs / 1000).toFixed(3)}s)`);
  }
}

await browser.close();

// 不加码率上限（上限会饿死渐变区域，色带更重）；回到稳定的 CRF 编码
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

console.log('Cleaning frames...');
await fs.rm(framesDir, { recursive: true, force: true });

try {
  await fs.unlink(path.join(root, 'events/assets/app-welcome-loop.mov'));
} catch (_) {}

const stat = await fs.stat(outMp4);
console.log('Done:');
console.log(' ', outMp4);
console.log(`  size=${(stat.size / 1024 / 1024).toFixed(2)}MB`);
