import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const sharp = require("../zup-event-crawl/node_modules/sharp");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcPath = path.join(root, "events/assets/tonight-drink-entry.png");
const outGif = path.join(root, "events/assets/tonight-drink-entry.gif");
const tmpDir = path.join(root, "events/assets/.tonight-drink-entry-frames");

const SIZE = 360;
const FRAMES = 28;
const FPS = 16;
const MUG_BOTTOM = 162;
const MUG_LEFT = 78;
const MUG_RIGHT = 268;
const SPLIT_X = 180;

function isCyan(r, g, b, a) {
  return a > 18 && b > 90 && g > 90 && r < g * 0.62 && b > r + 20;
}

function isYellow(r, g, b, a) {
  return a > 18 && r > 150 && g > 90 && (r + g) > b * 2.6 && r > b + 30 && !isCyan(r, g, b, a);
}

function inMug(x, y) {
  return y < MUG_BOTTOM && x >= MUG_LEFT && x < MUG_RIGHT;
}

function inSpark(x, y) {
  return y < 56 && x >= 120 && x < 240;
}

function flicker(t, speed, phase) {
  const a = Math.sin((t * speed + phase) * Math.PI * 2);
  const b = Math.sin((t * speed * 3.4 + phase * 1.7) * Math.PI * 2);
  const tick = Math.sin((t * 21 + phase) * Math.PI * 2);
  const drop = tick > 0.78 ? -0.45 : tick > 0.62 ? 0.35 : 0;
  return 0.42 + 0.48 * (0.5 + 0.5 * a) + 0.16 * b + drop;
}

function mugSep(t) {
  if (t < 0.36) return (1 - t / 0.36) ** 2.1;
  if (t < 0.58) return 0;
  return ((t - 0.58) / 0.42) ** 1.55;
}

function impact(t) {
  const d = t - 0.38;
  return Math.exp(-(d * d) / (2 * 0.014 * 0.014));
}

function extract(data, w, h, keep) {
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      if (!keep(x, y, data[i], data[i + 1], data[i + 2], data[i + 3])) continue;
      out[i] = data[i];
      out[i + 1] = data[i + 1];
      out[i + 2] = data[i + 2];
      out[i + 3] = data[i + 3];
    }
  }
  return out;
}

function blit(dst, src, w, h, dx, dy, gain = 1, alpha = 1) {
  for (let y = 0; y < h; y += 1) {
    const ty = y + dy;
    if (ty < 0 || ty >= h) continue;
    for (let x = 0; x < w; x += 1) {
      const tx = x + dx;
      if (tx < 0 || tx >= w) continue;
      const si = (y * w + x) * 4;
      const sa = (src[si + 3] / 255) * alpha;
      if (sa < 0.004) continue;
      const di = (ty * w + tx) * 4;
      const da = dst[di + 3] / 255;
      const outA = sa + da * (1 - sa);
      const mix = (cs, cd) => ((cs * gain * sa) + (cd * da * (1 - sa))) / outA;
      dst[di] = Math.max(0, Math.min(255, mix(src[si], dst[di])));
      dst[di + 1] = Math.max(0, Math.min(255, mix(src[si + 1], dst[di + 1])));
      dst[di + 2] = Math.max(0, Math.min(255, mix(src[si + 2], dst[di + 2])));
      dst[di + 3] = Math.max(0, Math.min(255, outA * 255));
    }
  }
}

function chaseBoost(x, y, t, reverse) {
  const ang = Math.atan2(y - 208, x - 180);
  let u = (ang / Math.PI + 1) / 2;
  if (reverse) u = 1 - u;
  const d = Math.abs(((u - (t % 1) + 1) % 1) - 0);
  const dist = Math.min(d, 1 - d);
  return dist < 0.12 ? 1.55 - dist * 3 : 0.85;
}

function tintNeon(buf, w, h, yellowGain, cyanGain, t) {
  for (let i = 0; i < w * h; i += 1) {
    const o = i * 4;
    const a = buf[o + 3];
    if (a < 18) continue;
    const x = i % w;
    const y = Math.floor(i / w);
    const r = buf[o];
    const g = buf[o + 1];
    const b = buf[o + 2];
    let gain = 1;
    if (isCyan(r, g, b, a)) gain = cyanGain * chaseBoost(x, y, t + 0.35, true);
    else if (isYellow(r, g, b, a)) gain = yellowGain * chaseBoost(x, y, t, false);
    else continue;
    buf[o] = Math.min(255, r * gain);
    buf[o + 1] = Math.min(255, g * gain);
    buf[o + 2] = Math.min(255, b * gain);
    buf[o + 3] = Math.min(255, a * Math.min(1.2, 0.7 + 0.28 * gain));
  }
}

async function toPng(raw) {
  return sharp(raw, { raw: { width: SIZE, height: SIZE, channels: 4 } }).png().toBuffer();
}

async function main() {
  if (!fs.existsSync(srcPath)) throw new Error(`缺少原图: ${srcPath}`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  const { data, info } = await sharp(srcPath).ensureAlpha().resize(SIZE, SIZE).raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;

  const base = extract(data, w, h, (x, y) => !inMug(x, y));
  const leftMug = extract(data, w, h, (x, y) => inMug(x, y) && x < SPLIT_X && !inSpark(x, y));
  const rightMug = extract(data, w, h, (x, y) => inMug(x, y) && x >= SPLIT_X && !inSpark(x, y));
  const sparks = extract(data, w, h, (x, y, r, g, b, a) => inSpark(x, y) && (isYellow(r, g, b, a) || g > 180));

  for (let i = 0; i < FRAMES; i += 1) {
    const t = i / FRAMES;
    const sepAmt = mugSep(t);
    const sep = Math.round(26 * sepAmt);
    const hit = impact(t);
    const yellowGain = flicker(t, 3.4, 0.15) + 0.55 * hit;
    const cyanGain = flicker(t, 1.8, 1.1) + 0.28 * hit;

    const frame = Buffer.from(base);
    tintNeon(frame, w, h, yellowGain, cyanGain, t);
    blit(frame, leftMug, w, h, -sep, Math.round(hit * -3), 1 + 0.2 * hit, 1);
    blit(frame, rightMug, w, h, sep, Math.round(hit * -3), 1 + 0.2 * hit, 1);
    blit(frame, sparks, w, h, 0, Math.round(-10 * hit), 1.25 + 0.9 * hit, 0.05 + 0.95 * Math.max(hit, 1 - sepAmt * 0.8));

    await sharp(frame, { raw: { width: w, height: h, channels: 4 } })
      .png()
      .toFile(path.join(tmpDir, `frame-${String(i).padStart(2, "0")}.png`));
  }

  execFileSync("ffmpeg", [
    "-y",
    "-framerate", String(FPS),
    "-i", path.join(tmpDir, "frame-%02d.png"),
    "-filter_complex",
    "split[a][b];[a]palettegen=reserve_transparent=1:max_colors=192[p];[b][p]paletteuse=dither=sierra2_4a:alpha_threshold=40",
    "-loop", "0",
    outGif,
  ], { stdio: "inherit" });

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`wrote ${outGif} (${Math.round(fs.statSync(outGif).size / 1024)} KB)`);
  void toPng;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
