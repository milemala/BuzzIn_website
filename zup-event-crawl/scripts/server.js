#!/usr/bin/env node

const fs = require("fs");
const http = require("http");
const crypto = require("crypto");
const path = require("path");
const url = require("url");
const zlib = require("zlib");
const { applyReviewPolicy, saveManualClassification } = require("../lib/event-review-policy");
const { parseDoubanEventTime } = require("../lib/douban-detail");
const {
  applyDefaultImportPrepToActiveEvents,
  applyEventClassification,
  applyEventPoiSelection,
  countApprovedActiveEvents,
  getApprovedEvents,
  getEventByUid,
  getEventDetail,
  getEventsPayload,
  getExportImportNows,
  getReviewState,
  importPayload,
  importReviewState,
  openDatabase,
  clearReviewDecisions,
  patchReviewDecision,
  patchReviewDecisions,
  replaceReviewState,
  syncEventMerchantByPoi,
  syncMerchantsForPoiEvents,
  updateEventImportPrep,
  updateEventPoiCandidatesOnly,
} = require("../lib/review-db");
const {
  batchImportApprovedEvents,
  batchUpdateEventsExpiredAt,
  deleteEventFromBuzz,
  queuedEventImport,
  updateEventNowStatus,
} = require("../lib/buzz-now-import");
const {
  batchImportApprovedMerchants,
  deleteMerchantFromBuzz,
  importMerchantToBuzz,
} = require("../lib/buzz-merchant-import");
const {
  applyPoiSelection,
  deleteLocalMerchant,
  getApprovedMerchants,
  getExportImportMerchants,
  getMerchantByUid,
  getMerchantForEnv,
  getMerchantImportProgress,
  getMerchantPoiCandidatesBatch,
  getMerchantPoiMatchMode,
  getMerchantReviewState,
  getMerchantsPayload,
  listImportedMerchants,
  setMerchantPoiMatchMode,
  replaceMerchantReviewState,
  updateMerchantImportPrep,
  updatePoiCandidatesOnly,
} = require("../lib/merchant-db");
const { MERCHANT_TYPES } = require("../lib/merchant-import-ready");
const { listBuzzEnvsPublic, normalizeBuzzEnv } = require("../lib/buzz-env");
const { getPublishUserPoolStatus, addVestUser, updateVestUser, removeVestUser, findVestUser, suggestNextVestPhone, DEFAULT_VEST_AVATAR } = require("../lib/publish-user-pool");
const { BuzzAdminClient } = require("../lib/buzz-now-import");
const { verifyProductionEventPublisher } = require("../lib/zup-event-publisher");
const {
  batchDissolveMerchantGroups,
  getMerchantBubbleState,
  listMerchantBubbleCandidates,
  listMerchantsToPublish,
  mutateMerchantActiveBubble,
  saveMerchantBubbleRoster,
  saveTitlePools,
} = require("../lib/merchant-bubble");
const { listMerchantsNeedingAdmin } = require("../lib/merchant-admin-user");
const {
  getJob,
  publicJobView,
  startEnsureMerchantAdminsJob,
  startGroupsBatchJob,
  startPublishBatchJob,
  startPublishTestJob,
  countGroupTargets,
  countPublishTargets,
  requestCancelJob,
} = require("../lib/merchant-bubble-jobs");
const { batchAutoPoi } = require("../lib/merchant-poi-batch");
const { replaceMerchantCoverFromUrl } = require("../lib/compose-merchant-images-batch");
const { replaceMerchantCoverWithMap } = require("../lib/merchant-map-cover");
const { syncMerchantsFromBuzz } = require("../lib/buzz-merchant-sync");
const { queryBubbleGroupActivity } = require("../lib/bubble-group-activity");
const {
  getDailySchedule,
  saveDailySchedule,
  startDailyScheduleLoop,
} = require("../lib/merchant-bubble-daily");
const {
  assertReviewBindAllowed,
  clearLoginFailures,
  clearSession,
  clearSessionCookie,
  clientNeedsPassword,
  createSession,
  loadReviewPassword,
  loginLocked,
  loginPageHtml,
  passwordsMatch,
  readSessionToken,
  recordLoginFailure,
  safeNextPath,
  sessionCookie,
  sessionIsValid,
} = require("../lib/review-auth");
const {
  buildPoiKeyword,
  pickBestPoiForMerchant,
  reorderPoiByBestMatch,
  searchPoi,
  searchPoiForMerchant,
} = require("../lib/tencent-poi");

const root = path.join(__dirname, "..");
const publicDir = path.join(root, "public");
const port = Number(process.env.PORT || process.argv[2] || 8790);
const host = String(process.env.HOST || "127.0.0.1").trim() || "127.0.0.1";
const dbPath = path.join(root, "data", "review.db");
const decisionsPath = path.join(root, "data", "review-decisions.json");
const eventsPath = path.join(root, "data", "crawled-events.json");
const imageCacheDir = path.join(root, "data", "image-cache");
const db = openDatabase(dbPath);
const { createEventImportJobs } = require("../lib/event-import-jobs");
const eventJobs = createEventImportJobs(db);

function parseBuzzEnvFromRequest(req, body = {}) {
  const parsed = url.parse(req.url, true);
  return normalizeBuzzEnv(body.buzz_env || parsed.query.buzz_env);
}

function parseMerchantUids(body) {
  if (!Array.isArray(body?.merchant_uids)) return undefined;
  const uids = body.merchant_uids.map((id) => String(id || "").trim()).filter(Boolean);
  return uids.length ? uids : undefined;
}

function merchantBubblePublishOptions(req, body, extra = {}) {
  return {
    buzz_env: parseBuzzEnvFromRequest(req, body),
    city: body.city || "",
    publish_user_id: body.publish_user_id,
    title_mode: body.title_mode || "unified",
    unified_title: body.unified_title || "",
    unified_content: body.unified_content || "",
    title_pool: Array.isArray(body.title_pool) ? body.title_pool : undefined,
    title_pools: body.title_pools && typeof body.title_pools === "object" && !Array.isArray(body.title_pools)
      ? body.title_pools
      : undefined,
    group_mode: body.group_mode || "use_merchant",
    now_type: body.now_type,
    content_type: body.content_type == null || body.content_type === "" ? "auto" : body.content_type,
    start_at: body.start_at || "",
    expired_at: body.expired_at || "",
    expire_preset: body.expire_preset || "",
    merchant_uids: parseMerchantUids(body),
    publisher_mode: body.publisher_mode === "per_merchant" ? "per_merchant" : "unified",
    admin_nick_mode: body.admin_nick_mode === "unified" ? "unified" : "shop_name",
    admin_nickname: body.admin_nickname || "",
    admin_avatar: body.admin_avatar || "",
    admin_gender: body.admin_gender,
    admin_age: body.admin_age,
    admin_description: body.admin_description || body.admin_signature || "",
    delayMs: body.delay_ms ?? 200,
    ...extra,
  };
}

function vestUserFromBuzz(item = {}) {
  return {
    user_id: String(item.user_id || item.id || "").trim(),
    nick_name: String(item.nickname || item.nick_name || "").trim(),
    phone: String(item.phone || "").trim(),
    avatar: String(item.avatar || "").trim(),
    gender: Number.isFinite(Number(item.gender)) ? Number(item.gender) : 0,
  };
}

function merchantForClient(db, merchantUid, req, body = {}) {
  return getMerchantForEnv(db, merchantUid, parseBuzzEnvFromRequest(req, body));
}

const merchantTypesCache = new Map();
const MERCHANT_TYPES_CACHE_MS = 5 * 60 * 1000;
const MERCHANT_TYPES_TIMEOUT_MS = 5000;

async function fetchMerchantTypesForEnv(buzzEnv, options = {}) {
  const env = normalizeBuzzEnv(buzzEnv);
  if (options.refresh) merchantTypesCache.delete(env);
  const cached = merchantTypesCache.get(env);
  if (cached && Date.now() - cached.at < MERCHANT_TYPES_CACHE_MS) {
    return cached.types;
  }
  const client = new BuzzAdminClient({ buzz_env: env });
  try {
    const types = await Promise.race([
      client.listMerchantTypes(),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error("merchant-types timeout")), MERCHANT_TYPES_TIMEOUT_MS);
      }),
    ]);
    if (types.length) {
      merchantTypesCache.set(env, { types, at: Date.now() });
      return types;
    }
  } catch {
    // 拉取失败时回退本地常用列表
  }
  return MERCHANT_TYPES;
}

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

const legacyReviewPaths = new Set([
  "/",
  "/index.html",
  "/review.html",
  "/events/crawl-review.html",
]);

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    return fallback;
  }
}

function sendJson(res, statusCode, payload, req) {
  const body = `${JSON.stringify(payload)}\n`;
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  };
  const accept = String(req?.headers?.["accept-encoding"] || "");
  if (req && accept.includes("gzip") && body.length > 2048) {
    zlib.gzip(body, (error, compressed) => {
      if (error) {
        res.writeHead(statusCode, headers);
        res.end(body);
        return;
      }
      res.writeHead(statusCode, {
        ...headers,
        "Content-Encoding": "gzip",
        "Vary": "Accept-Encoding",
      });
      res.end(compressed);
    });
    return;
  }
  res.writeHead(statusCode, headers);
  res.end(body);
}

function sendFile(res, filePath, contentType, cacheControl = "no-store") {
  fs.readFile(filePath, (error, data) => {
    if (error) {
      sendJson(res, 404, { ok: false, error: "File not found" });
      return;
    }
    res.writeHead(200, {
      "Content-Type": contentType || mimeTypes[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": cacheControl,
    });
    res.end(data);
  });
}

function getCachedImagePath(src, contentType) {
  const extFromUrl = path.extname(new URL(src).pathname).split("?")[0];
  const extFromType = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
  }[String(contentType || "").split(";")[0].toLowerCase()];
  const ext = extFromType || extFromUrl || ".img";
  const name = crypto.createHash("sha1").update(src).digest("hex");
  return path.join(imageCacheDir, `${name}${ext}`);
}

async function handleImageProxy(req, res, parsed) {
  const rawSrc = parsed.query && parsed.query.src;
  const refererParam = parsed.query && parsed.query.referer;
  if (!rawSrc) {
    sendJson(res, 400, { ok: false, error: "Missing image src" });
    return;
  }

  const { normalizeMerchantImageUrl } = require("../lib/merchant-image-url");
  const src = normalizeMerchantImageUrl(rawSrc) || rawSrc;

  const { getComposedImagePath, parseComposedEventUid } = require("../lib/composed-image");
  const composedUid = parseComposedEventUid(src);
  if (composedUid) {
    const composedPath = getComposedImagePath(composedUid, root);
    if (!fs.existsSync(composedPath)) {
      sendJson(res, 404, { ok: false, error: "Composed image not found" });
      return;
    }
    sendFile(res, composedPath, null, "no-store");
    return;
  }

  const { getScrapeLocalImagePath } = require("../lib/scrape-local-image");
  const scrapeLocalPath = getScrapeLocalImagePath(src, root);
  if (scrapeLocalPath) {
    if (!fs.existsSync(scrapeLocalPath)) {
      sendJson(res, 404, { ok: false, error: "Scrape local image not found" });
      return;
    }
    sendFile(res, scrapeLocalPath, null, "public, max-age=86400");
    return;
  }

  let imageUrl;
  try {
    imageUrl = new URL(src);
  } catch (error) {
    sendJson(res, 400, { ok: false, error: "Invalid image src" });
    return;
  }

  const defaultReferer = /meituan\.net|dianping\.com/i.test(src)
    ? "https://www.dianping.com/"
    : "https://www.douban.com/";
  const referer = refererParam || defaultReferer;

  if (!["https:", "http:"].includes(imageUrl.protocol)) {
    sendJson(res, 400, { ok: false, error: "Unsupported image protocol" });
    return;
  }

  fs.mkdirSync(imageCacheDir, { recursive: true });
  const hashPrefix = crypto.createHash("sha1").update(src).digest("hex");
  const existingCandidates = fs.existsSync(imageCacheDir)
    ? fs.readdirSync(imageCacheDir).filter((name) => name.startsWith(hashPrefix))
    : [];
  if (existingCandidates.length) {
    sendFile(res, path.join(imageCacheDir, existingCandidates[0]), null, "public, max-age=86400");
    return;
  }

  try {
    const response = await fetch(src, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        Referer: referer,
      },
    });
    if (!response.ok) {
      sendJson(res, response.status, { ok: false, error: `Image fetch failed: ${response.status}` });
      return;
    }
    const contentType = response.headers.get("content-type") || "application/octet-stream";
    const buffer = Buffer.from(await response.arrayBuffer());
    const cachedPath = getCachedImagePath(src, contentType);
    fs.writeFileSync(cachedPath, buffer);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=86400",
    });
    res.end(buffer);
  } catch (error) {
    sendJson(res, 502, { ok: false, error: error.message });
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 2 * 1024 * 1024) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

let databaseSeededChecked = false;

function ensureDatabaseSeeded() {
  if (databaseSeededChecked) return;

  const row = db.prepare("SELECT COUNT(*) AS count FROM events").get();
  if (Number(row?.count) > 0) {
    databaseSeededChecked = true;
    return;
  }

  if (fs.existsSync(eventsPath)) {
    importPayload(db, readJson(eventsPath, { events: [] }), { mode: "replace-all" });
  }
  if (fs.existsSync(decisionsPath)) {
    importReviewState(db, readJson(decisionsPath, { decisions: {} }));
  }
  databaseSeededChecked = true;
}

// 过滤留档常未做时间校正；列表时间可能只显示首场及“…”。
// 只给审核台提供末场提示，不改活动时间、审核状态或推送字段。
let filteredEndCache = new Map();
function attachFilteredEndDates(events) {
  const next = new Map();
  for (const event of events) {
    if (event.classification_source !== "filtered" || event.source !== "douban" || event.endDate) continue;
    const uid = event.eventUid;
    let cached = filteredEndCache.get(uid);
    if (!cached || !event.updated_at || cached.updated !== event.updated_at) {
      const html = getEventDetail(db, uid)?.rawDetailHtml || "";
      // 解析器在没有结束时间时会回退到开始时间，不能据此判过期。
      const end = /itemprop="endDate"\s+datetime="[^"]+"/.test(html)
        ? parseDoubanEventTime(html)?.endDate : "";
      cached = { updated: event.updated_at, end };
    }
    next.set(uid, cached);
    if (cached.end) event.filteredEndDate = cached.end;
  }
  filteredEndCache = next;
}

async function handleApi(req, res, pathname) {
  ensureDatabaseSeeded();

  if (req.method === "GET" && pathname === "/api/image") {
    handleImageProxy(req, res, url.parse(req.url, true));
    return;
  }

  if (req.method === "GET" && pathname === "/api/buzz-envs") {
    const buzzEnv = parseBuzzEnvFromRequest(req);
    const envs = listBuzzEnvsPublic().map((item) => {
      const pool = getPublishUserPoolStatus(db, item.key);
      if (!pool.enabled) return item;
      return {
        ...item,
        default_publish_user_id: pool.default_publish_user_id || item.default_publish_user_id,
        publish_user_pool: pool,
      };
    });
    sendJson(res, 200, { envs, publish_user_pool: getPublishUserPoolStatus(db, buzzEnv) });
    return;
  }

  if (req.method === "GET" && pathname === "/api/publish-user-pool/status") {
    const buzzEnv = parseBuzzEnvFromRequest(req);
    sendJson(res, 200, getPublishUserPoolStatus(db, buzzEnv));
    return;
  }

  if (pathname === "/api/event-import-jobs" && ["GET","POST"].includes(req.method)) {
    try {
      const query = url.parse(req.url, true).query;
      let snapshot;
      if (req.method === "GET") {
        snapshot = eventJobs.read(query.buzz_env, query.id);
      } else {
        const body = JSON.parse(await readBody(req));
        snapshot = body.action === "create" ? await eventJobs.create(body) : await eventJobs.control(body);
      }
      sendJson(res, req.method === "POST" ? 202 : 200, { ok:true, ...snapshot }, req);
    } catch (error) {
      sendJson(res, error.status || 400, { ok:false, error:error.message });
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/events") {
    const buzzEnv = parseBuzzEnvFromRequest(req);
    const payload = getEventsPayload(db, { buzz_env: buzzEnv });
    attachFilteredEndDates(payload.events);
    applyReviewPolicy(db, payload);
    sendJson(res, 200, payload);
    return;
  }

  const eventDetailMatch = pathname.match(/^\/api\/events\/([^/]+)\/detail$/);
  if (req.method === "GET" && eventDetailMatch) {
    const eventUid = decodeURIComponent(eventDetailMatch[1]);
    const detail = getEventDetail(db, eventUid);
    if (!detail) {
      sendJson(res, 404, { ok: false, error: "活动不存在" });
      return;
    }
    sendJson(res, 200, detail);
    return;
  }

  if (req.method === "GET" && pathname === "/api/review-state") {
    sendJson(res, 200, getReviewState(db));
    return;
  }

  if (req.method === "GET" && pathname === "/api/approved-events") {
    const events = await getApprovedEvents(db);
    sendJson(res, 200, { updatedAt: getReviewState(db).updatedAt, events });
    return;
  }

  if (req.method === "GET" && pathname === "/api/export-import-nows") {
    const parsed = url.parse(req.url, true);
    const approvedOnly = parsed.query.approved_only !== "0";
    const readyOnly = parsed.query.ready_only !== "0";
    const records = await getExportImportNows(db, { approvedOnly, readyOnly });
    sendJson(res, 200, {
      count: records.length,
      nows: records,
    });
    return;
  }

  if (req.method === "POST" && pathname === "/api/events/import-prep-batch") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const defaults = applyDefaultImportPrepToActiveEvents(db);
      sendJson(res, 200, {
        ok: true,
        defaults,
        poi: { total: 0, ok: 0, fail: 0, results: [], skipped: true, reason: "活动 POI 由 Cursor Agent 匹配，不再批量 JS 自动 POI" },
      });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/events/poi-auto-batch") {
    sendJson(res, 410, {
      ok: false,
      error: "活动批量 JS 自动 POI 已停用。请用 Cursor Agent 匹配 POI，见 docs/event-poi-agent-workflow.md",
    });
    return;
  }

  const eventPoiMatch = pathname.match(/^\/api\/events\/([^/]+)\/poi$/);
  if (req.method === "POST" && eventPoiMatch) {
    try {
      const eventUid = decodeURIComponent(eventPoiMatch[1]);
      const body = JSON.parse((await readBody(req)) || "{}");
      const event = getEventByUid(db, eventUid);
      if (!event) {
        sendJson(res, 404, { ok: false, error: "活动不存在" });
        return;
      }

      let poi = null;
      let candidates = event.poi_candidates || [];

      if (body.poi_id) {
        poi = {
          poi_id: body.poi_id,
          title: body.title || "",
          address: body.address || "",
          latitude: body.latitude ?? null,
          longitude: body.longitude ?? null,
        };
        if (Array.isArray(body.candidates)) {
          candidates = body.candidates;
        }
      } else if (Number.isInteger(body.candidate_index) || Number.isFinite(body.candidate_index)) {
        const idx = Number(body.candidate_index);
        if (!candidates.length) {
          const keyword = String(body.keyword || event.poi_agent_search_keyword || "").trim();
          if (!keyword) {
            sendJson(res, 400, {
              ok: false,
              error: "无候选列表，请先填写关键词并刷新候选",
            });
            return;
          }
          const search = await searchPoi({ keyword, city: event.city || "全国" });
          candidates = search.items;
        }
        poi = candidates[idx];
        if (!poi) {
          sendJson(res, 400, { ok: false, error: "候选 POI 不存在" });
          return;
        }
      } else {
        const keyword = String(
          body.keyword || event.poi_agent_search_keyword || "",
        ).trim();
        if (!keyword) {
          sendJson(res, 400, {
            ok: false,
            error: "请填写搜索关键词，或等待 Cursor Agent 完成 POI 匹配后再在审核页修正",
          });
          return;
        }
        const search = await searchPoi({
          keyword,
          city: body.city || event.city || "全国",
        });
        candidates = reorderPoiByBestMatch(keyword, search.items, [
          event.location,
          event.title,
        ].filter(Boolean));
        if (!candidates.length) {
          sendJson(res, 200, {
            ok: true,
            event: getEventByUid(db, eventUid),
            candidates: [],
            keyword: search.keyword || keyword,
          });
          return;
        }
        if (body.candidates_only || body.refresh) {
          const updated = updateEventPoiCandidatesOnly(db, eventUid, candidates);
          sendJson(res, 200, {
            ok: true,
            event: updated,
            candidates,
            keyword: search.keyword || keyword,
          });
          return;
        }
        sendJson(res, 400, {
          ok: false,
          error: "请从候选列表中点选 POI，或使用「刷新候选」",
          candidates,
          keyword: search.keyword || keyword,
        });
        return;
      }

      const applyResult = applyEventPoiSelection(db, eventUid, poi, {
        candidates,
        matchSource: body.match_source || "manual",
      });
      if (applyResult?.skipped) {
        sendJson(res, 409, {
          ok: false,
          error: applyResult.event?.review_reason || "同名同POI已有未过期活动",
          incumbent_uid: applyResult.incumbent_uid,
          event: applyResult.event,
        });
        return;
      }
      const updated = await syncEventMerchantByPoi(db, eventUid);
      sendJson(res, 200, { ok: true, event: updated, candidates });
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  const eventImportMatch = pathname.match(/^\/api\/events\/([^/]+)\/import$/);
  if (req.method === "POST" && eventImportMatch) {
    try {
      const eventUid = decodeURIComponent(eventImportMatch[1]);
      const body = JSON.parse((await readBody(req)) || "{}");
      const buzzEnv = parseBuzzEnvFromRequest(req, body);
      const result = await queuedEventImport(db, eventUid, {
        shouldAbort: () => req.aborted || res.destroyed,
        buzz_env: buzzEnv,
        publish_user_id: body.publish_user_id,
      });
      sendJson(res, result.ok ? 200 : 400, result);
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  const eventNowStatusMatch = pathname.match(/^\/api\/events\/([^/]+)\/now-status$/);
  if (req.method === "POST" && eventNowStatusMatch) {
    try {
      const eventUid = decodeURIComponent(eventNowStatusMatch[1]);
      const body = JSON.parse((await readBody(req)) || "{}");
      const buzzEnv = parseBuzzEnvFromRequest(req, body);
      const result = await updateEventNowStatus(db, eventUid, body.now_status, { buzz_env: buzzEnv });
      sendJson(res, result.ok ? 200 : 400, result);
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  const eventBuzzDeleteMatch = pathname.match(/^\/api\/events\/([^/]+)\/buzz-now$/);
  if (req.method === "DELETE" && eventBuzzDeleteMatch) {
    try {
      const eventUid = decodeURIComponent(eventBuzzDeleteMatch[1]);
      const parsed = url.parse(req.url, true);
      const buzzEnv = normalizeBuzzEnv(parsed.query.buzz_env);
      const result = await deleteEventFromBuzz(db, eventUid, { buzz_env: buzzEnv });
      sendJson(res, result.ok ? 200 : 400, result);
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/events/import-batch") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const buzzEnv = parseBuzzEnvFromRequest(req, body);
      const report = await batchImportApprovedEvents(db, {
        buzz_env: buzzEnv,
        event_uids: Array.isArray(body.event_uids) ? body.event_uids : undefined,
        limit: body.limit || 200,
        delayMs: body.delay_ms ?? (buzzEnv === "prod" ? 0 : 1200),
        parallel: buzzEnv === "prod",
        dedup: body.dedup !== false,
        shouldAbort: () => req.aborted || res.destroyed,
      });
      sendJson(res, 200, { ok: true, ...report });
    } catch (error) {
      if (req.aborted) {
        sendJson(res, 499, { ok: false, aborted: true, error: "客户端已中止入库" });
        return;
      }
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/events/batch-expired-at") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const buzzEnv = parseBuzzEnvFromRequest(req, body);
      const eventUids = Array.isArray(body.event_uids) ? body.event_uids : [];
      if (!eventUids.length) {
        throw new Error("缺少 event_uids");
      }
      const report = await batchUpdateEventsExpiredAt(db, eventUids, {
        buzz_env: buzzEnv,
        expired_at: body.expired_at,
        days_from_now: body.days_from_now,
        sync_buzz: body.sync_buzz !== false,
      });
      sendJson(res, 200, { ok: true, ...report });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/events/sync-merchants") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const buzzEnv = parseBuzzEnvFromRequest(req, body);
      const report = await syncMerchantsForPoiEvents(db, {
        buzz_env: buzzEnv,
        only_missing: body.only_missing !== false,
      });
      sendJson(res, 200, { ok: true, ...report });
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  const eventClassificationMatch = pathname.match(/^\/api\/events\/([^/]+)\/classification$/);
  if (req.method === "POST" && eventClassificationMatch) {
    try {
      const eventUid = decodeURIComponent(eventClassificationMatch[1]);
      const body = JSON.parse((await readBody(req)) || "{}");
      const suggestedRaw = body.suggested;
      const filtered = body.filtered === true || body.filtered === 1 || body.filtered === "true" || body.label === "filtered";
      const decision = {
        category: body.category,
        suggested: filtered ? false : (suggestedRaw === true || suggestedRaw === 1 || suggestedRaw === "true"),
        filtered,
        reason: String(body.reason || "").trim() || "审核台手动分类",
      };
      const updated = saveManualClassification(db, eventUid, () => applyEventClassification(db, eventUid, decision));
      sendJson(res, 200, { ok: true, event: updated });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  const eventPrepMatch = pathname.match(/^\/api\/events\/([^/]+)\/import-prep$/);
  if (req.method === "POST" && eventPrepMatch) {
    try {
      const eventUid = decodeURIComponent(eventPrepMatch[1]);
      const body = JSON.parse((await readBody(req)) || "{}");
      const buzzEnv = parseBuzzEnvFromRequest(req, body);
      const enteredPublisher = String(body.publish_user_id || "").trim();
      if (buzzEnv === "prod" && enteredPublisher) {
        await verifyProductionEventPublisher(new BuzzAdminClient({ buzz_env: buzzEnv }), enteredPublisher);
      }
      const updated = updateEventImportPrep(db, eventUid, body, { buzz_env: buzzEnv });
      sendJson(res, 200, { ok: true, event: updated });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/review-state") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (body.clear === true) {
        clearReviewDecisions(db);
      } else if (body.replace === true) {
        const decisions = body.decisions && typeof body.decisions === "object" ? body.decisions : {};
        replaceReviewState(db, decisions);
      } else if (body.eventUid || body.event_uid || body.key) {
        const key = body.eventUid || body.event_uid || body.key;
        patchReviewDecision(db, key, body.status);
      } else if (body.decisions && typeof body.decisions === "object") {
        patchReviewDecisions(db, body.decisions);
      } else {
        throw new Error("缺少审核参数：需要 eventUid+status、decisions 或 clear/replace");
      }
      const state = getReviewState(db);
      sendJson(res, 200, {
        ok: true,
        updatedAt: state.updatedAt,
        approvedCount: countApprovedActiveEvents(db),
      });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/merchants") {
    const parsed = url.parse(req.url, true);
    const buzzEnv = parseBuzzEnvFromRequest(req);
    const includePoiCandidates = parsed.query.include_poi_candidates === "1";
    sendJson(res, 200, getMerchantsPayload(db, {
      buzz_env: buzzEnv,
      include_poi_candidates: includePoiCandidates,
    }), req);
    return;
  }

  if (req.method === "GET" && pathname === "/api/merchant-review-state") {
    sendJson(res, 200, getMerchantReviewState(db));
    return;
  }

  if (req.method === "GET" && pathname === "/api/approved-merchants") {
    sendJson(res, 200, {
      updatedAt: getMerchantReviewState(db).updatedAt,
      merchants: getApprovedMerchants(db),
    });
    return;
  }

  if (req.method === "GET" && pathname === "/api/merchant-types") {
    try {
      const parsed = url.parse(req.url, true);
      const buzzEnv = parseBuzzEnvFromRequest(req);
      const types = await fetchMerchantTypesForEnv(buzzEnv, {
        refresh: parsed.query.refresh === "1",
      });
      sendJson(res, 200, { buzz_env: buzzEnv, types });
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/export-import-merchants") {
    const parsed = url.parse(req.url, true);
    const approvedOnly = parsed.query.approved_only !== "0";
    const readyOnly = parsed.query.ready_only !== "0";
    const records = getExportImportMerchants(db, { approvedOnly, readyOnly });
    sendJson(res, 200, {
      count: records.length,
      merchants: records,
    });
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchants/poi-candidates-batch") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const merchantUids = Array.isArray(body.merchant_uids) ? body.merchant_uids : [];
      sendJson(res, 200, {
        ok: true,
        candidates: getMerchantPoiCandidatesBatch(db, merchantUids),
      }, req);
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchants/poi-search") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const keyword = String(body.keyword || "").trim();
      const city = String(body.city || "全国").trim() || "全国";
      if (!keyword) {
        sendJson(res, 400, { ok: false, error: "缺少 keyword" });
        return;
      }
      const result = await searchPoi({ keyword, city, pageSize: body.page_size || 10 });
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchants/poi-auto-batch") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const onlyApproved = body.only_approved === true;
      const poiMatchMode = body.poi_match_mode || getMerchantPoiMatchMode(db);
      const report = await batchAutoPoi(db, {
        city: body.city || "",
        only_pending: !onlyApproved && body.only_pending !== false,
        only_approved: onlyApproved,
        refresh: body.refresh === true,
        refresh_all_pending: body.refresh_all_pending === true,
        poi_match_mode: poiMatchMode,
        limit: body.limit || 80,
      });
      sendJson(res, 200, { ...report, poi_match_mode: poiMatchMode });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchants/poi-match-mode") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const mode = setMerchantPoiMatchMode(db, body.mode);
      sendJson(res, 200, {
        ok: true,
        poi_match_mode: mode,
      });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  const merchantPoiMatch = pathname.match(/^\/api\/merchants\/([^/]+)\/poi$/);
  if (req.method === "POST" && merchantPoiMatch) {
    try {
      const merchantUid = decodeURIComponent(merchantPoiMatch[1]);
      const body = JSON.parse((await readBody(req)) || "{}");
      const merchant = getMerchantByUid(db, merchantUid);
      if (!merchant) {
        sendJson(res, 404, { ok: false, error: "商户不存在" });
        return;
      }

      let poi = null;
      let candidates = merchant.poi_candidates || [];
      const poiMatchMode = getMerchantPoiMatchMode(db);

      if (body.poi_id) {
        poi = {
          poi_id: body.poi_id,
          title: body.title || "",
          address: body.address || "",
          latitude: body.latitude ?? null,
          longitude: body.longitude ?? null,
        };
        if (Array.isArray(body.candidates)) {
          candidates = body.candidates;
        }
      } else if (Number.isInteger(body.candidate_index) || Number.isFinite(body.candidate_index)) {
        const idx = Number(body.candidate_index);
        if (!candidates.length) {
          const search = await searchPoiForMerchant(merchant.name, merchant.city || "全国", { poiMatchMode });
          candidates = search.items;
        }
        poi = candidates[idx];
        if (!poi) {
          sendJson(res, 400, { ok: false, error: "候选 POI 不存在" });
          return;
        }
      } else {
        const search = body.keyword
          ? await searchPoi({
            keyword: String(body.keyword).trim(),
            city: body.city || merchant.city || "全国",
          })
          : await searchPoiForMerchant(merchant.name, body.city || merchant.city || "全国", { poiMatchMode });
        candidates = body.keyword
          ? reorderPoiByBestMatch(String(body.keyword).trim(), search.items, [merchant.name])
          : search.items;
        if (body.candidates_only || body.refresh) {
          updatePoiCandidatesOnly(db, merchantUid, candidates, {
            merchant_type: body.merchant_type,
          });
          sendJson(res, 200, {
            ok: true,
            merchant: merchantForClient(db, merchantUid, req, body),
            candidates,
            keyword: search.keyword || body.keyword || "",
          });
          return;
        }
        poi = pickBestPoiForMerchant(merchant.name, candidates, { poiMatchMode }).poi;
        if (!poi) {
          sendJson(res, 404, { ok: false, error: "无 POI 结果", candidates: [] });
          return;
        }
      }

      applyPoiSelection(db, merchantUid, poi, {
        candidates,
        merchant_type: body.merchant_type,
      });
      sendJson(res, 200, {
        ok: true,
        merchant: merchantForClient(db, merchantUid, req, body),
        candidates,
      });
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  const merchantImageMatch = pathname.match(/^\/api\/merchants\/([^/]+)\/image$/);
  if (req.method === "POST" && merchantImageMatch) {
    try {
      const merchantUid = decodeURIComponent(merchantImageMatch[1]);
      const body = JSON.parse((await readBody(req)) || "{}");
      await replaceMerchantCoverFromUrl(db, merchantUid, body.image_url, {
        rootDir: root,
        cacheDir: imageCacheDir,
      });
      sendJson(res, 200, {
        ok: true,
        merchant: merchantForClient(db, merchantUid, req, body),
      });
    } catch (error) {
      const status = /商户不存在/.test(error.message) ? 404 : 400;
      sendJson(res, status, { ok: false, error: error.message });
    }
    return;
  }

  const merchantMapImageMatch = pathname.match(/^\/api\/merchants\/([^/]+)\/map-image$/);
  if (req.method === "POST" && merchantMapImageMatch) {
    try {
      const merchantUid = decodeURIComponent(merchantMapImageMatch[1]);
      const body = JSON.parse((await readBody(req)) || "{}");
      await replaceMerchantCoverWithMap(db, merchantUid, {
        rootDir: root,
      });
      sendJson(res, 200, {
        ok: true,
        merchant: merchantForClient(db, merchantUid, req, body),
      });
    } catch (error) {
      const status = /商户不存在/.test(error.message) ? 404 : 400;
      sendJson(res, status, { ok: false, error: error.message });
    }
    return;
  }

  const merchantImportMatch = pathname.match(/^\/api\/merchants\/([^/]+)\/import$/);
  if (req.method === "POST" && merchantImportMatch) {
    try {
      const merchantUid = decodeURIComponent(merchantImportMatch[1]);
      const body = JSON.parse((await readBody(req)) || "{}");
      const buzzEnv = parseBuzzEnvFromRequest(req, body);
      const result = await importMerchantToBuzz(db, merchantUid, { buzz_env: buzzEnv });
      sendJson(res, result.ok ? 200 : 400, result);
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  const merchantDeleteMatch = pathname.match(/^\/api\/merchants\/([^/]+)$/);
  if (req.method === "DELETE" && merchantDeleteMatch) {
    try {
      const merchantUid = decodeURIComponent(merchantDeleteMatch[1]);
      const merchant = getMerchantByUid(db, merchantUid);
      if (!merchant) {
        sendJson(res, 404, { ok: false, error: "商户不存在" });
        return;
      }
      const removed = deleteLocalMerchant(db, merchantUid);
      if (!removed) {
        sendJson(res, 404, { ok: false, error: "商户不存在" });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        merchant_uid: merchantUid,
        name: merchant.name,
      });
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  const merchantBuzzDeleteMatch = pathname.match(/^\/api\/merchants\/([^/]+)\/buzz-merchant$/);
  if (req.method === "DELETE" && merchantBuzzDeleteMatch) {
    try {
      const merchantUid = decodeURIComponent(merchantBuzzDeleteMatch[1]);
      const parsed = url.parse(req.url, true);
      const buzzEnv = normalizeBuzzEnv(parsed.query.buzz_env);
      const result = await deleteMerchantFromBuzz(db, merchantUid, { buzz_env: buzzEnv });
      sendJson(res, result.ok ? 200 : 400, result);
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/merchants/import-progress") {
    try {
      const query = url.parse(req.url, true).query || {};
      const progress = getMerchantImportProgress(db, {
        city: query.city || "",
        buzz_env: query.buzz_env,
      });
      sendJson(res, 200, { ok: true, ...progress });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchants/import-batch") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const buzzEnv = parseBuzzEnvFromRequest(req, body);
      const report = await batchImportApprovedMerchants(db, {
        buzz_env: buzzEnv,
        city: body.city || "",
        merchant_uids: Array.isArray(body.merchant_uids) ? body.merchant_uids : undefined,
        limit: body.limit || 200,
        delayMs: body.delay_ms ?? 1200,
        dedup: body.dedup !== false,
        shouldAbort: () => req.aborted,
      });
      sendJson(res, 200, { ok: true, ...report });
    } catch (error) {
      if (req.aborted) {
        sendJson(res, 499, { ok: false, aborted: true, error: "客户端已中止入库" });
        return;
      }
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchants/sync-from-buzz") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const buzzEnv = parseBuzzEnvFromRequest(req, body);
      const report = await syncMerchantsFromBuzz(db, {
        buzz_env: buzzEnv,
        dry_run: body.dry_run === true,
        status: body.status != null ? body.status : 1,
      });
      sendJson(res, 200, { ok: true, ...report });
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  const merchantPrepMatch = pathname.match(/^\/api\/merchants\/([^/]+)\/import-prep$/);
  if (req.method === "POST" && merchantPrepMatch) {
    try {
      const merchantUid = decodeURIComponent(merchantPrepMatch[1]);
      const body = JSON.parse((await readBody(req)) || "{}");
      updateMerchantImportPrep(db, merchantUid, {
        merchant_type: body.merchant_type,
        name: body.name,
      });
      sendJson(res, 200, {
        ok: true,
        merchant: merchantForClient(db, merchantUid, req, body),
      });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/merchant-bubbles/users") {
    try {
      const query = url.parse(req.url, true).query || {};
      const pool = getPublishUserPoolStatus(db, query.buzz_env);
      sendJson(res, 200, { ok: true, ...pool });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchant-bubbles/users/lookup") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const keyword = String(body.keyword || body.user_id || body.phone || "").trim();
      if (!keyword) throw new Error("请填写 user_id 或手机号");
      const buzzEnv = parseBuzzEnvFromRequest(req, body);
      const client = new BuzzAdminClient({ buzz_env: buzzEnv });
      const found = await client.findUserByKeyword(keyword);
      if (!found) {
        sendJson(res, 404, { ok: false, error: "当前环境找不到这个用户" });
        return;
      }
      sendJson(res, 200, { ok: true, user: vestUserFromBuzz(found), buzz_env: buzzEnv });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchant-bubbles/users") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const mode = String(body.mode || "register").trim();
      const buzzEnv = parseBuzzEnvFromRequest(req, body);
      let record;

      if (mode === "create") {
        const nickName = String(body.nick_name || body.nickname || "").trim();
        if (!nickName) throw new Error("请填写昵称");
        const phone = String(body.phone || "").trim() || suggestNextVestPhone();
        const gender = Number.isFinite(Number(body.gender)) ? Number(body.gender) : 2;
        const avatar = String(body.avatar || "").trim() || DEFAULT_VEST_AVATAR;
        const client = new BuzzAdminClient({ buzz_env: buzzEnv });
        const existing = await client.findUserByKeyword(phone);
        if (existing?.user_id) {
          record = addVestUser({
            ...vestUserFromBuzz(existing),
            nick_name: nickName || vestUserFromBuzz(existing).nick_name,
            created_env: buzzEnv,
            note: "后台已有，已登记到名单",
          });
          sendJson(res, 200, {
            ok: true,
            reused: true,
            user: record,
            message: `当前环境已有该手机号，已登记为 ${record.user_id}`,
          });
          return;
        }
        const created = await client.createUser({
          phone,
          nickname: nickName,
          avatar,
          gender,
          status: 0,
        });
        const userId = String(created.user_id || created.id || "").trim();
        if (!userId) throw new Error("后台创建成功但未返回 user_id");
        record = addVestUser({
          user_id: userId,
          nick_name: nickName,
          phone,
          avatar,
          gender,
          created_env: buzzEnv,
        });
        sendJson(res, 200, { ok: true, created: true, user: record });
        return;
      }

      const userId = String(body.user_id || "").trim();
      if (!userId) throw new Error("请填写 user_id");
      let payload = {
        user_id: userId,
        nick_name: String(body.nick_name || body.nickname || "").trim(),
        phone: String(body.phone || "").trim(),
        avatar: String(body.avatar || "").trim(),
        gender: Number(body.gender) || 0,
        created_env: buzzEnv,
      };
      if (!payload.nick_name || !payload.phone) {
        try {
          const client = new BuzzAdminClient({ buzz_env: buzzEnv });
          const found = await client.findUserByKeyword(userId);
          if (found) {
            const fromBuzz = vestUserFromBuzz(found);
            payload = {
              ...fromBuzz,
              nick_name: payload.nick_name || fromBuzz.nick_name,
              phone: payload.phone || fromBuzz.phone,
              avatar: payload.avatar || fromBuzz.avatar,
              created_env: buzzEnv,
            };
          }
        } catch {
          // 后台查不到时仍允许只登记本地名单
        }
      }
      record = addVestUser(payload);
      sendJson(res, 200, { ok: true, user: record });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "PUT" && pathname.startsWith("/api/merchant-bubbles/users/")) {
    try {
      const userId = decodeURIComponent(pathname.slice("/api/merchant-bubbles/users/".length));
      const body = JSON.parse((await readBody(req)) || "{}");
      const user = updateVestUser(userId, {
        nick_name: body.nick_name,
        phone: body.phone,
        avatar: body.avatar,
        gender: body.gender,
        enabled: body.enabled,
        note: body.note,
      });
      sendJson(res, 200, { ok: true, user });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "DELETE" && pathname.startsWith("/api/merchant-bubbles/users/")) {
    try {
      const userId = decodeURIComponent(pathname.slice("/api/merchant-bubbles/users/".length));
      const user = removeVestUser(userId);
      sendJson(res, 200, { ok: true, user });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchant-bubbles/admins-batch") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const options = merchantBubblePublishOptions(req, body, {
        delayMs: body.delay_ms ?? 400,
      });
      const total = listMerchantsNeedingAdmin(db, options).length;
      const jobId = startEnsureMerchantAdminsJob(db, options);
      sendJson(res, 200, { ok: true, job_id: jobId, total, kind: "admins" });
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchant-bubbles/active-bubble") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const merchantUid = String(body.merchant_uid || "").trim();
      if (!merchantUid) throw new Error("缺少商户");
      const result = await mutateMerchantActiveBubble(db, merchantUid, body.action, {
        buzz_env: parseBuzzEnvFromRequest(req, body),
      });
      if (!result.ok) {
        sendJson(res, 400, { ok: false, ...result });
        return;
      }
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/merchant-bubbles/merchants") {
    try {
      const query = url.parse(req.url, true).query || {};
      const result = await listMerchantBubbleCandidates(db, {
        buzz_env: query.buzz_env,
        city: query.city || "",
        q: query.q || query.keyword || "",
        bar_only: query.bar_only,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/merchant-bubbles/state") {
    try {
      const query = url.parse(req.url, true).query || {};
      const state = await getMerchantBubbleState(db, {
        buzz_env: query.buzz_env,
      });
      sendJson(res, 200, { ok: true, ...state });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchant-bubbles/roster") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const roster = saveMerchantBubbleRoster(db, body.items || [], {
        buzz_env: parseBuzzEnvFromRequest(req, body),
      });
      sendJson(res, 200, { ok: true, ...roster });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchant-bubbles/title-pool") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const title_pools = body.title_pools && typeof body.title_pools === "object" && !Array.isArray(body.title_pools)
        ? saveTitlePools(db, body.title_pools)
        : saveTitlePools(db, { 酒馆: body.title_pool || body.titles || [] });
      sendJson(res, 200, { ok: true, title_pools, title_pool: title_pools["酒馆"] || [] });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && /\/api\/merchant-bubbles\/jobs\/[^/]+\/cancel$/.test(pathname)) {
    try {
      const jobId = decodeURIComponent(pathname.replace(/^\/api\/merchant-bubbles\/jobs\//, "").replace(/\/cancel$/, ""));
      const job = publicJobView(requestCancelJob(jobId));
      if (!job) {
        sendJson(res, 404, { ok: false, error: "任务不存在或已过期" });
        return;
      }
      sendJson(res, 200, job);
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/api/merchant-bubbles/jobs/")) {
    try {
      const jobId = decodeURIComponent(pathname.slice("/api/merchant-bubbles/jobs/".length));
      const job = publicJobView(getJob(jobId));
      if (!job) {
        sendJson(res, 404, { ok: false, error: "任务不存在或已过期" });
        return;
      }
      sendJson(res, 200, job);
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchant-bubbles/groups-batch") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const options = {
        ...merchantBubblePublishOptions(req, body, {
          only_missing: body.only_missing === true,
          limit: body.limit || 0,
          delayMs: body.delay_ms ?? 400,
        }),
      };
      if (!options.merchant_uids?.length) {
        sendJson(res, 400, { ok: false, error: "请先勾选要建群的店" });
        return;
      }
      const total = countGroupTargets(db, options);
      const jobId = startGroupsBatchJob(db, options);
      sendJson(res, 200, { ok: true, job_id: jobId, total, kind: "groups" });
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchant-bubbles/groups-dissolve-batch") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (body.confirm !== true) {
        sendJson(res, 400, {
          ok: false,
          error: "危险操作：请在请求体中传 confirm: true 以确认解散全部商户群聊",
        });
        return;
      }
      const options = {
        buzz_env: parseBuzzEnvFromRequest(req, body),
        city: body.city || "",
        limit: body.limit || 0,
        delayMs: body.delay_ms ?? 300,
        destroy_remote: body.destroy_remote !== false,
        ignore_missing: body.ignore_missing !== false,
      };
      const report = await batchDissolveMerchantGroups(db, options);
      sendJson(res, 200, { ok: true, ...report });
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/merchant-bubbles/daily-schedule") {
    try {
      const schedule = getDailySchedule(db, parseBuzzEnvFromRequest(req));
      sendJson(res, 200, { ok: true, schedule });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchant-bubbles/daily-schedule") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const schedule = saveDailySchedule(db, parseBuzzEnvFromRequest(req, body), body);
      sendJson(res, 200, { ok: true, schedule });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchant-bubbles/publish-batch") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const options = merchantBubblePublishOptions(req, body);
      if (!options.merchant_uids?.length) {
        sendJson(res, 400, { ok: false, error: "请先勾选要发布的店" });
        return;
      }
      const targets = await listMerchantsToPublish(db, options);
      if (!targets.length) {
        sendJson(res, 400, { ok: false, error: "这些店都有未过期气泡，不用重复发。要重发请先删除或设为过期。" });
        return;
      }
      options.merchant_uids = targets.map((item) => item.merchant_uid);
      const total = options.merchant_uids.length;
      const jobId = startPublishBatchJob(db, options);
      sendJson(res, 200, { ok: true, job_id: jobId, total, kind: "publish" });
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchant-bubbles/publish-test") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const options = merchantBubblePublishOptions(req, body, {
        city: body.city || "北京",
        group_mode: body.group_mode || "create_new",
        now_type: body.now_type || 1,
      });
      const jobId = startPublishTestJob(db, options);
      sendJson(res, 200, { ok: true, job_id: jobId, total: 1, kind: "publish_test" });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/merchant-review-state") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const decisions = body.decisions && typeof body.decisions === "object" ? body.decisions : {};
      replaceMerchantReviewState(db, decisions);
      const state = getMerchantReviewState(db);
      const approved = getApprovedMerchants(db);
      sendJson(res, 200, { ok: true, updatedAt: state.updatedAt, approvedCount: approved.length });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  if ((req.method === "GET" || req.method === "POST") && pathname === "/api/bubble-group-activity") {
    try {
      const parsed = url.parse(req.url, true);
      const body = req.method === "POST"
        ? JSON.parse((await readBody(req)) || "{}")
        : {};
      const query = parsed.query || {};
      const buzzEnv = parseBuzzEnvFromRequest(req, { ...query, ...body });
      const dateFrom = String(body.date_from || query.date_from || "").trim();
      const dateTo = String(body.date_to || query.date_to || "").trim();
      const scope = String(body.scope || query.scope || "all").trim().toLowerCase();
      const onlyActive = String(body.only_active ?? query.only_active ?? "true").trim().toLowerCase() !== "false";
      const result = await queryBubbleGroupActivity({
        buzz_env: buzzEnv,
        date_from: dateFrom,
        date_to: dateTo || dateFrom,
        scope,
        only_active: onlyActive,
        db,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: "Not found" });
}

function resolvePublicFile(pathname) {
  if (legacyReviewPaths.has(pathname)) {
    return path.join(publicDir, "index.html");
  }
  const relative = pathname.replace(/^\/+/, "");
  return path.normalize(path.join(publicDir, relative));
}

function serveStatic(req, res, pathname) {
  const filePath = resolvePublicFile(pathname);
  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  sendFile(res, filePath);
}

ensureDatabaseSeeded();

const reviewPassword = loadReviewPassword(root);
const reviewHttpsOrigin = String(process.env.REVIEW_HTTPS_ORIGIN || "").trim();
const hostedAuth = reviewHttpsOrigin && require("../lib/review-auth-hosted").createHostedReviewAuth({
  origin: reviewHttpsOrigin,
  password: reviewPassword,
  directory: path.join(root, "data", ".review-auth"),
});
assertReviewBindAllowed(host, reviewPassword);

function redirectToLogin(res, nextPath) {
  const next = encodeURIComponent(safeNextPath(nextPath));
  res.writeHead(302, {
    Location: `/login.html?next=${next}`,
    "Cache-Control": "no-store",
  });
  res.end();
}

async function handleReviewLogin(req, res, requestMode) {
  if (hostedAuth && (!requestMode.https || !hostedAuth.acceptsLogin(req))) {
    sendJson(res, 403, { ok: false, error: "请从审核台 HTTPS 页面登录" });
    return;
  }
  const remoteAddress = requestMode?.ip || req.socket.remoteAddress || "";
  const locked = loginLocked(remoteAddress);
  if (locked.locked) {
    sendJson(res, 429, { ok: false, error: "密码试错次数太多，请稍后再试" });
    return;
  }
  let body = {};
  try {
    body = JSON.parse((await readBody(req)) || "{}");
  } catch (error) {
    sendJson(res, 400, { ok: false, error: "请填写密码" });
    return;
  }
  if (!reviewPassword || !passwordsMatch(reviewPassword, body.password)) {
    const after = recordLoginFailure(remoteAddress);
    sendJson(res, 401, {
      ok: false,
      error: after.locked ? "密码试错次数太多，请稍后再试" : "密码不对",
    });
    return;
  }
  clearLoginFailures(remoteAddress);
  const loginCookie = hostedAuth ? hostedAuth.create() : sessionCookie(createSession());
  const next = safeNextPath(body.next);
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Set-Cookie": loginCookie,
  });
  res.end(`${JSON.stringify({ ok: true, next })}\n`);
}

const server = http.createServer((req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname || "/";
  const remoteAddress = req.socket.remoteAddress || "";
  const requestMode = hostedAuth ? hostedAuth.mode(req) : null;
  if (hostedAuth && !requestMode.https && !requestMode.internal) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      // No cleartext login, API action, request body read or credential redirect.
      sendJson(res, 426, { ok: false, error: "请从 HTTPS 入口打开审核台", url: hostedAuth.origin });
      return;
    }
    res.writeHead(308, { Location: hostedAuth.upgradePath(pathname), "Cache-Control": "no-store" });
    res.end();
    return;
  }

  if (requestMode?.https && !["GET", "HEAD"].includes(req.method) && !hostedAuth.acceptsLogin(req)) {
    sendJson(res, 403, { ok: false, error: "请从审核台 HTTPS 页面操作" });
    return;
  }

  if (req.method === "GET" && pathname === "/login.html") {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(loginPageHtml({
      next: parsed.query.next,
      error: String(parsed.query.error || ""),
    }));
    return;
  }

  if (req.method === "POST" && pathname === "/api/review-login") {
    handleReviewLogin(req, res, requestMode).catch(() => {
      if (!res.headersSent) sendJson(res, 503, { ok: false, error: "登录服务暂不可用，请稍后再试" });
      else res.end();
    });
    return;
  }

  if (pathname === "/logout") {
    if (hostedAuth && (!requestMode.https || req.headers["sec-fetch-site"] === "cross-site")) {
      sendJson(res, 403, { ok: false, error: "请在审核台完成退出" });
      return;
    }
    if (!hostedAuth) clearSession(readSessionToken(req.headers.cookie));
    let clearCookie;
    try {
      clearCookie = hostedAuth ? hostedAuth.clear(req.headers.cookie) : clearSessionCookie();
    } catch {
      sendJson(res, 503, { ok: false, error: "暂时无法退出，请稍后再试" });
      return;
    }
    res.writeHead(302, {
      Location: "/login.html",
      "Cache-Control": "no-store",
      "Set-Cookie": clearCookie,
    });
    res.end();
    return;
  }

  let authed;
  try {
    authed = hostedAuth
      ? requestMode.https && hostedAuth.valid(req.headers.cookie)
      : sessionIsValid(readSessionToken(req.headers.cookie));
  } catch {
    sendJson(res, 503, { ok: false, error: "会话服务暂不可用" });
    return;
  }
  const needsPassword = hostedAuth ? !requestMode.internal : clientNeedsPassword(remoteAddress, reviewPassword);
  if (needsPassword && !authed) {
    if (pathname.startsWith("/api/")) {
      sendJson(res, 401, { ok: false, error: "请先登录" });
      return;
    }
    const nextPath = `${pathname}${parsed.search || ""}`;
    redirectToLogin(res, nextPath);
    return;
  }

  if (pathname.startsWith("/api/")) {
    handleApi(req, res, pathname);
    return;
  }
  serveStatic(req, res, pathname);
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`\n端口 ${port} 已被占用（EADDRINUSE）。`);
    console.error("常见原因：已有一个审核服务在跑；8787 也可能被 MasterGo 占用。");
    console.error("\n处理方式任选其一：");
    console.error(`  1) 关掉旧进程：lsof -ti :${port} | xargs kill`);
    console.error(`  2) 换端口启动：PORT=8791 npm start`);
    console.error(`  3) 指定端口：node scripts/server.js 8791\n`);
    process.exit(1);
  }
  throw error;
});

startDailyScheduleLoop(db, { startPublishBatchJob });

server.listen(port, host, () => {
  eventJobs.start().catch(error => {
    console.error("恢复云端活动任务失败", error.message);
    process.exit(1);
  });
  const shownHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  console.log(`Zup crawl review service: http://${shownHost}:${port}/`);
  console.log(`  活动审核: http://${shownHost}:${port}/`);
  console.log(`  商户审核: http://${shownHost}:${port}/merchants.html`);
  console.log(`  商户气泡: http://${shownHost}:${port}/merchant-bubbles.html`);
  if (hostedAuth) {
    console.log(`  审核台 HTTPS 入口：${hostedAuth.origin}/`);
  } else if (reviewPassword && host === "0.0.0.0") {
    console.log(`  公网打开 http://服务器公网IP:${port}/ 时需要登录密码`);
  }
  console.log(`Database: ${dbPath}`);
});
