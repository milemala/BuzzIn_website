import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const html = path.join(root, 'events/logo-effect-export.html');
const out = path.join(root, 'images/zup-logo-effect.png');
const outEvents = path.join(root, 'events/assets/zup-logo-effect.png');

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1400, height: 1400 },
  deviceScaleFactor: 2,
});

await page.goto(`file://${html}`, { waitUntil: 'networkidle' });
await page.waitForSelector('.logo-mark');
await page.waitForFunction(() => {
  const img = document.querySelector('.logo-mark');
  return img && img.complete && img.naturalWidth > 0;
});
// 等 mask / 模糊绘制稳定
await page.waitForTimeout(500);

const el = page.locator('#capture');
// 烘焙 #151517 背景：光晕边缘与启动页无缝衔接，不再像透明贴图
await el.screenshot({
  path: out,
  omitBackground: false,
  type: 'png',
});
await el.screenshot({
  path: outEvents,
  omitBackground: false,
  type: 'png',
});

await browser.close();
console.log('saved', out);
console.log('saved', outEvents);
