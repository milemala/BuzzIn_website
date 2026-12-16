/**
 * 烘焙偏中性的半透亚克力体积贴图（无地图纹理）。
 * 侧面明暗由运行时「前方光源」控制，贴图本身不要做成死黑阴影。
 */
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const src = path.join(root, 'events/assets/zup-logo-mark-3d.png');
const outCore = path.join(root, 'events/assets/zup-logo-acrylic-core.png');
const outCoreImg = path.join(root, 'images/zup-logo-acrylic-core.png');

const srcB64 = (await fs.readFile(src)).toString('base64');
const dataUrl = `data:image/png;base64,${srcB64}`;

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto('about:blank');

const buf = await page.evaluate(async (url) => {
  const img = new Image();
  img.src = url;
  await img.decode();
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const id = ctx.getImageData(0, 0, w, h);
  const d = id.data;

  // 中性偏暗的琥珀→青绿，给运行时光照留余地（不要烤死阴影）
  const top = [160, 145, 55];
  const bot = [35, 145, 125];

  for (let y = 0; y < h; y++) {
    const ty = y / (h - 1);
    const cr = top[0] + (bot[0] - top[0]) * ty;
    const cg = top[1] + (bot[1] - top[1]) * ty;
    const cb = top[2] + (bot[2] - top[2]) * ty;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const a = d[i + 3];
      if (a < 12) {
        d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0;
        continue;
      }
      d[i] = Math.round(cr);
      d[i + 1] = Math.round(cg);
      d[i + 2] = Math.round(cb);
      d[i + 3] = Math.min(255, Math.round(a * 0.62));
    }
  }
  ctx.putImageData(id, 0, 0);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  return Array.from(new Uint8Array(await blob.arrayBuffer()));
}, dataUrl);

const bytes = Buffer.from(buf);
await fs.writeFile(outCore, bytes);
await fs.writeFile(outCoreImg, bytes);
await browser.close();
console.log('saved', outCore);
