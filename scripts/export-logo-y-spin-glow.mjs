import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const html = path.join(root, 'events/logo-y-spin-glow-export.html');
const out = path.join(root, 'images/zup-logo-y-spin-glow.png');
const outEvents = path.join(root, 'events/assets/zup-logo-y-spin-glow.png');

const RENDER = 480;
const FINAL = 240;

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: 'inherit' });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });
}

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: RENDER + 40, height: RENDER + 40 },
  deviceScaleFactor: 1,
});

await page.goto(`file://${html}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(200);

const tmp = path.join(os.tmpdir(), `zup-logo-y-spin-glow-${Date.now()}.png`);
await page.locator('#capture').screenshot({ path: tmp, omitBackground: true, type: 'png' });
await browser.close();

// 高质量缩小，进一步抹平任何残余台阶
const scaleArgs = [
  '-y',
  '-i', tmp,
  '-vf', `scale=${FINAL}:${FINAL}:flags=lanczos+accurate_rnd+full_chroma_int`,
  '-frames:v', '1',
  '-update', '1',
];
await run('ffmpeg', [...scaleArgs, out]);
await run('ffmpeg', [...scaleArgs, outEvents]);
await fs.unlink(tmp).catch(() => {});

console.log('saved', out);
console.log('saved', outEvents);
