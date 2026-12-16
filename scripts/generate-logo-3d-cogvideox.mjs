/**
 * 可靠旋转方案：
 * 1) 首帧 = 参考图，尾帧 = 水平镜像（约半圈）
 * 2) Vidu 首尾帧生成半圈
 * 3) ffmpeg：正放 + 倒放 = 完整 360°，且首尾相同可无缝循环
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const refPath = path.join(root, 'events/assets/zup-logo-acrylic-ref.png');
const envPath = path.join(root, 'demo/profile-proxy/.env');
const outMp4 = path.join(root, 'events/assets/logo-3d-y-spin-loop.mp4');
const outCover = path.join(root, 'events/assets/logo-3d-y-spin-cogvideox-cover.jpg');
const frameA = path.join(root, 'events/assets/_logo-3d-frame-a.png');
const frameB = path.join(root, 'events/assets/_logo-3d-frame-b.png');
const rawPath = path.join(root, 'events/assets/_logo-3d-cogvideox-raw.mp4');
const halfPath = path.join(root, 'events/assets/_logo-3d-half.mp4');
const revPath = path.join(root, 'events/assets/_logo-3d-half-rev.mp4');
const listPath = path.join(root, 'events/assets/_logo-3d-concat.txt');

async function loadApiKey() {
  const text = await fs.readFile(envPath, 'utf8');
  const m = text.match(/^\s*ZHIPU_API_KEY\s*=\s*(.+)\s*$/m);
  if (!m) throw new Error('未在 demo/profile-proxy/.env 找到 ZHIPU_API_KEY');
  return m[1].trim().replace(/^['"]|['"]$/g, '');
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: 'inherit' });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${code}`))));
  });
}

async function makeFrames() {
  const buf = await fs.readFile(refPath);
  const b64 = buf.toString('base64');
  const mime = buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg' : 'image/png';
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });

  const shot = async (mirror, out) => {
    await page.setContent(`<!doctype html>
<html><body style="margin:0;background:#000;width:1920px;height:1080px;display:grid;place-items:center;overflow:hidden">
<img src="data:${mime};base64,${b64}" alt="" style="max-width:70%;max-height:88%;object-fit:contain;transform:${mirror ? 'scaleX(-1)' : 'none'}" />
</body></html>`);
    await page.waitForTimeout(200);
    await page.screenshot({ path: out, type: 'png' });
  };

  await shot(false, frameA);
  await shot(true, frameB);
  await browser.close();
}

const PROMPT = [
  'Animate a turntable: the acrylic 3D Z logo with map-pin rotates around the vertical Y axis from the first frame pose to the last frame pose.',
  'Large continuous spinning motion. Camera locked. Pure black background. Soft front studio light.',
  'Keep exact logo identity, translucent acrylic bevels, refraction, gloss. No morphing, no particles, no text.',
].join(' ');

const apiKey = await loadApiKey();
console.log('Preparing start/end frames (end = mirrored)...');
await makeFrames();
const urlA = `data:image/png;base64,${(await fs.readFile(frameA)).toString('base64')}`;
const urlB = `data:image/png;base64,${(await fs.readFile(frameB)).toString('base64')}`;

console.log('Submitting Vidu start-end (half turn)...');
const createRes = await fetch('https://open.bigmodel.cn/api/paas/v4/videos/generations', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    model: 'viduq1-start-end',
    image_url: [urlA, urlB],
    prompt: PROMPT,
    duration: 5,
    size: '1920x1080',
    movement_amplitude: 'large',
    with_audio: false,
  }),
});

const createJson = await createRes.json();
if (!createRes.ok) {
  console.error(JSON.stringify(createJson, null, 2));
  throw new Error(`创建任务失败：${createJson?.error?.message || createRes.status}`);
}

const taskId = createJson.id || createJson.request_id;
if (!taskId) {
  console.error(createJson);
  throw new Error('响应里没有任务 id');
}
console.log('task id:', taskId);

let result;
for (let i = 0; i < 120; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  const r = await fetch(`https://open.bigmodel.cn/api/paas/v4/async-result/${taskId}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  result = await r.json();
  const status = result.task_status || result.status;
  console.log(`  poll ${i + 1}: ${status || 'unknown'}`);
  if (status === 'SUCCESS') break;
  if (status === 'FAIL' || status === 'FAILED') {
    console.error(result);
    throw new Error('视频生成失败');
  }
}

if ((result.task_status || result.status) !== 'SUCCESS') {
  console.error(result);
  throw new Error('等待超时');
}

const videoUrl = result.video_result?.[0]?.url;
const coverUrl = result.video_result?.[0]?.cover_image_url;
if (!videoUrl) throw new Error('没有视频 URL');

console.log('Downloading half-turn...');
await fs.writeFile(rawPath, Buffer.from(await (await fetch(videoUrl)).arrayBuffer()));
if (coverUrl) {
  await fs.writeFile(outCover, Buffer.from(await (await fetch(coverUrl)).arrayBuffer()));
}

// 裁方 + 规范帧率
await run('ffmpeg', [
  '-y', '-i', rawPath,
  '-vf', 'crop=1080:1080:420:0,fps=60',
  '-c:v', 'libx264', '-preset', 'fast', '-crf', '16', '-pix_fmt', 'yuv420p', '-an',
  halfPath,
]);

// 倒放
await run('ffmpeg', [
  '-y', '-i', halfPath,
  '-vf', 'reverse,fps=60',
  '-c:v', 'libx264', '-preset', 'fast', '-crf', '16', '-pix_fmt', 'yuv420p', '-an',
  revPath,
]);

await fs.writeFile(
  listPath,
  `file '${halfPath}'\nfile '${revPath}'\n`,
);

// 正放+倒放 ≈ 整圈，再压到 6 秒
const concatTmp = path.join(root, 'events/assets/_logo-3d-full.mp4');
await run('ffmpeg', [
  '-y', '-f', 'concat', '-safe', '0', '-i', listPath,
  '-c', 'copy',
  concatTmp,
]);

await run('ffmpeg', [
  '-y', '-i', concatTmp,
  '-vf', 'setpts=6/(2*5)*PTS,fps=60', // 两段各约5s → 合计10s 压到6s
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p',
  '-an', '-movflags', '+faststart',
  outMp4,
]);

for (const p of [rawPath, halfPath, revPath, concatTmp, listPath, frameA, frameB]) {
  await fs.unlink(p).catch(() => {});
}

const stat = await fs.stat(outMp4);
console.log('Done:');
console.log(' ', outMp4);
console.log('  size=', (stat.size / 1024 / 1024).toFixed(2) + 'MB');
console.log('  method= half-turn AI + reverse concat → seamless 360 loop');
console.log('  source=', videoUrl);
