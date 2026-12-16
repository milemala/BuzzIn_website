"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { getComposedImagePath, parseComposedEventUid } = require("./composed-image");
const { getScrapeLocalImagePath } = require("./scrape-local-image");
const { normalizeMerchantImageUrl } = require("./merchant-image-url");
const { isImageLocallyAvailable, writeImageAtomically } = require("./local-image-file");

function resolveRemoteImageUrl(src) {
  return normalizeMerchantImageUrl(String(src || "").trim());
}

function defaultReferer(src) {
  if (/meituan\.net|dianping\.com/i.test(src)) return "https://www.dianping.com/";
  if (/douban/i.test(src)) return "https://www.douban.com/";
  return "";
}

function contentTypeFor(filename) {
  const ext = String(filename || "").toLowerCase().split(".").pop();
  switch (ext) {
    case "png": return "image/png";
    case "gif": return "image/gif";
    case "webp": return "image/webp";
    default: return "image/jpeg";
  }
}

function getCachedImagePath(cacheDir, src, contentType) {
  const extFromUrl = path.extname(new URL(src).pathname).split("?")[0];
  const extFromType = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
  }[String(contentType || "").split(";")[0].toLowerCase()];
  const ext = extFromType || extFromUrl || ".img";
  const name = crypto.createHash("sha1").update(src).digest("hex");
  return path.join(cacheDir, `${name}${ext}`);
}

function findCachedImage(cacheDir, src) {
  if (!cacheDir || !fs.existsSync(cacheDir)) return null;
  const hashPrefix = crypto.createHash("sha1").update(src).digest("hex");
  const match = fs.readdirSync(cacheDir).find((name) => (
    name.startsWith(hashPrefix) && isImageLocallyAvailable(path.join(cacheDir, name))
  ));
  return match ? path.join(cacheDir, match) : null;
}

function readComposedImage(src, options = {}) {
  const eventUid = parseComposedEventUid(src);
  if (!eventUid) return null;
  const filePath = getComposedImagePath(eventUid, options.rootDir);
  if (!fs.existsSync(filePath)) {
    throw new Error(`合成封面不存在: ${eventUid}`);
  }
  return readImageFile(filePath);
}

async function fetchRemoteImage(src, options = {}) {
  const timeoutMs = options.timeoutMs || 30000;
  let timer;
  try {
    return await Promise.race([
      fetchRemoteImageContent(src, options, timeoutMs),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`下载媒体超时（${timeoutMs}ms）`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRemoteImageContent(src, options, timeoutMs) {
  const referer = options.referer || defaultReferer(src) || undefined;
  const response = await fetch(src, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      ...(referer ? { Referer: referer } : {}),
    },
    signal: options.signal || AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`下载媒体失败 HTTP ${response.status}`);
  }
  const contentType = response.headers.get("content-type") || "application/octet-stream";
  const buffer = Buffer.from(await response.arrayBuffer());
  let filename = path.basename(new URL(src).pathname.split("?")[0] || "");
  if (!filename || filename === "." || filename === "/") filename = "image.jpg";
  if (!filename.includes(".")) filename = `${filename}.jpg`;
  return { buffer, filename, contentType };
}

async function readImageSource(src, options = {}) {
  const url = resolveRemoteImageUrl(src);
  const composed = readComposedImage(url, options);
  if (composed) return composed;

  const scrapeLocalPath = getScrapeLocalImagePath(url, options.rootDir);
  if (scrapeLocalPath) {
    if (!fs.existsSync(scrapeLocalPath)) {
      throw new Error(`本地抓取图不存在: ${scrapeLocalPath}`);
    }
    return readImageFile(scrapeLocalPath);
  }

  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    throw new Error(`不支持的媒体路径: ${url}`);
  }

  const cachedPath = findCachedImage(options.cacheDir, url);
  if (cachedPath) {
    return readImageFile(cachedPath);
  }

  if (options.localOnly) {
    throw new Error("本地无封面缓存。请先在审核页打开该活动，等封面加载出来后再入库。");
  }

  const result = await fetchRemoteImage(url, options);
  if (options.cacheDir) {
    fs.mkdirSync(options.cacheDir, { recursive: true });
    const savePath = getCachedImagePath(options.cacheDir, url, result.contentType);
    writeImageAtomically(savePath, result.buffer);
    result.filename = path.basename(savePath);
  }
  return result;
}

function readImageFile(filePath) {
  if (!isImageLocallyAvailable(filePath)) {
    throw new Error(`图片未在本地下载或不可用: ${filePath}`);
  }
  const filename = path.basename(filePath);
  return {
    buffer: fs.readFileSync(filePath),
    filename,
    contentType: contentTypeFor(filename),
  };
}

/** 抓取/入库前：本地无缓存则从图床拉一次并写入 image-cache */
async function ensureImageCached(originalUrl, cacheDir, options = {}) {
  const url = resolveRemoteImageUrl(originalUrl);
  const composed = readComposedImage(url, options);
  if (composed) {
    const existing = findCachedImage(cacheDir, url);
    if (existing) return existing;
    if (!cacheDir) return getComposedImagePath(parseComposedEventUid(url), options.rootDir);
    fs.mkdirSync(cacheDir, { recursive: true });
    const savePath = getCachedImagePath(cacheDir, url, composed.contentType);
    writeImageAtomically(savePath, composed.buffer);
    return savePath;
  }

  const scrapeLocalPath = getScrapeLocalImagePath(url, options.rootDir);
  if (scrapeLocalPath) {
    if (!fs.existsSync(scrapeLocalPath)) {
      throw new Error(`本地抓取图不存在: ${scrapeLocalPath}`);
    }
    return scrapeLocalPath;
  }

  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    throw new Error(`无效图片地址: ${url}`);
  }
  const existing = findCachedImage(cacheDir, url);
  if (existing) return existing;

  const result = await fetchRemoteImage(url, options);
  if (!cacheDir) return null;
  fs.mkdirSync(cacheDir, { recursive: true });
  const savePath = getCachedImagePath(cacheDir, url, result.contentType);
  writeImageAtomically(savePath, result.buffer);
  return savePath;
}

/** 入库：优先读 image-cache；无缓存时自动补拉一次（不再依赖审核页先打开） */
async function readImageForImport(originalUrl, cacheDir, options = {}) {
  const url = resolveRemoteImageUrl(originalUrl);
  if (!url) throw new Error("媒体地址为空");
  const composed = readComposedImage(url, options);
  if (composed) return composed;
  const cachedPath = await ensureImageCached(url, cacheDir, options);
  if (!cachedPath) {
    throw new Error("封面缓存失败");
  }
  return readImageFile(cachedPath);
}

module.exports = {
  defaultReferer,
  ensureImageCached,
  fetchRemoteImage,
  findCachedImage,
  readComposedImage,
  readImageFile,
  readImageForImport,
  readImageSource,
};
