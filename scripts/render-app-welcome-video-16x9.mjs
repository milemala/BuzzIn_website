import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const htmlPath = path.join(root, 'events/app-welcome.html');
const framesDir = path.join(root, 'events/assets/_welcome-frames-16x9');
const outMp4 = path.join(root, 'events/assets/app-welcome-loop-16x9.mp4');

// 竖版画布按宽度拉到 1920，再截取品牌区 16:9 → 原生 1080p，无需放大
const PHONE_W = 1920;
const PHONE_H = Math.round((PHONE_W * 2688) / 1242); // ≈4155
const OUT_W = 1920;
const OUT_H = 1080;
const BRAND_CENTER_Y = 0.42; // 与 .brand { top:42% } 对齐
const CROP_Y = Math.max(
  0,
  Math.min(PHONE_H - OUT_H, Math.round(PHONE_H * BRAND_CENTER_Y - OUT_H / 2)),
);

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
  viewport: { width: PHONE_W, height: PHONE_H },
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
    html,body{width:${PHONE_W}px!important;height:${PHONE_H}px!important;margin:0!important;background:#151517!important}
    body{display:block!important}
    .phone{
      width:${PHONE_W}px!important;
      height:${PHONE_H}px!important;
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

console.log(
  `Rendering ${FRAME_COUNT} frames @ ${FPS}fps, crop ${OUT_W}x${OUT_H} from phone ${PHONE_W}x${PHONE_H} (y=${CROP_Y}), loop=${DURATION_S}s...`,
);

const clip = { x: 0, y: CROP_Y, width: OUT_W, height: OUT_H };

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
  await page.screenshot({ path: file, type: 'png', clip });

  if (i % 60 === 0 || i === FRAME_COUNT - 1) {
    console.log(`  frame ${i + 1}/${FRAME_COUNT} (t=${(tMs / 1000).toFixed(3)}s)`);
  }
}

await browser.close();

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

const stat = await fs.stat(outMp4);
console.log('Done:');
console.log(' ', outMp4);
console.log(`  ${OUT_W}x${OUT_H} @ ${FPS}fps, ${DURATION_S}s, size=${(stat.size / 1024 / 1024).toFixed(2)}MB`);
