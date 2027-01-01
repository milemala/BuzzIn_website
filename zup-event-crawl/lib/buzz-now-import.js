"use strict";

const path = require("path");
const {
  buildImportRecord,
  importReadyIssues,
  isImportReady,
  resolveStartAt,
} = require("./event-import-ready");
const { readImageForImport } = require("./image-fetch");
const { createGroupForNow } = require("./tencent-im-group");
const { ensureEventImGroup, eventDelivery } = require("./zup-event-im");
const { productionEventPublishMode, selectProductionEventPublisher, verifyProductionEventPublisher } = require("./zup-event-publisher");
const { createWithRecovery } = require("./event-now-recovery");
const { sessionGuardKey, sessionRelation, text:sessionText, listingKey, dedupError, time:sessionTime } = require("./zup-event-session");
const {
  applyBuzzEnvToEvent,
  markEventImportResult,
  clearEventBuzzNow,
} = require("./buzz-import-store");
const {
  createBuzzClientOptions,
  normalizeBuzzEnv,
  resolvePublishUserId,
} = require("./buzz-env");
const {
  createPublishUserPoolContext,
  isImGroupLimitError,
  poolEnabled,
  resolvePublishUserId: resolvePoolPublishUserId,
} = require("./publish-user-pool");
const {
  getEventByUid,
  syncEventMerchantByPoi,
} = require("./review-db");

const API_PREFIX = "/internal";
const HTTP_TIMEOUT_MS = 60000;
const DEFAULT_EXPIRE_DAYS = 30;
const MAX_TITLE_LEN = 128;
const MAX_CONTENT_LEN = 2000;

function truncateRunes(value, max) {
  const chars = [...String(value || "")];
  if (chars.length <= max) return chars.join("");
  return chars.slice(0, max).join("");
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatDateTime(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function defaultExpiredAt() {
  const date = new Date();
  date.setDate(date.getDate() + DEFAULT_EXPIRE_DAYS);
  return formatDateTime(date);
}

const IMAGE_CACHE_DIR = path.join(__dirname, "..", "data", "image-cache");

async function readSource(src) {
  const url = String(src || "").trim();
  if (!url) throw new Error("媒体地址为空");
  const { buffer, filename, contentType } = await readImageForImport(url, IMAGE_CACHE_DIR);
  return { buffer, filename, contentType };
}

class BuzzAdminClient {
  constructor(options = {}) {
    const envKey = normalizeBuzzEnv(options.buzz_env || options.env);
    const envOpts = createBuzzClientOptions(envKey);
    this.buzz_env = envKey;
    this.base = String(options.base || envOpts.base).trim().replace(/\/$/, "");
    this.token = String(options.token || envOpts.token || "").trim();
    this.user = String(options.user || envOpts.user || "").trim();
    this.pass = String(options.pass || envOpts.pass || "").trim();
  }

  async ensureToken() {
    if (this.token) return this.token;
    if (!this.user || !this.pass) {
      throw new Error(`未配置 ${this.buzz_env} 环境 BUZZ_TOKEN，且缺少后台账号密码`);
    }
    if (!this.loginPromise) {
      this.loginPromise = this.requestJSON("/auth/login", {
        username: this.user,
        password: this.pass,
      }, { skipAuth: true }).then((payload) => {
        if (!payload?.token) throw new Error("登录响应未返回 token");
        this.token = payload.token;
        return this.token;
      }).finally(() => { this.loginPromise = null; });
    }
    return this.loginPromise;
  }

  noteResponse(response) {
    if (response.status === 401 || response.status === 403) this.authRejected = true;
    if (response.status === 429) {
      const seconds = Number(response.headers?.get("retry-after")) || 5;
      this.pauseUntil = Math.max(this.pauseUntil || 0, Date.now() + Math.min(60, Math.max(1, seconds)) * 1000);
    }
  }

  async parseEnvelope(response) {
    this.noteResponse(response);
    const raw = await response.text();
    let envelope;
    try {
      envelope = JSON.parse(raw);
    } catch {
      const failure=new Error(`响应非 JSON (${response.status})`);
      failure.status=response.status;
      failure.requestId=response.headers?.get?.("x-request-id");
      throw failure;
    }
    if (!response.ok && envelope.code !== 0) {
      const failure=new Error(envelope.message || `HTTP ${response.status}`);
      failure.status=response.status;
      failure.requestId=response.headers?.get?.("x-request-id");
      throw failure;
    }
    if (envelope.code !== 0) {
      throw new Error(envelope.message || `业务错误 code=${envelope.code}`);
    }
    return envelope.data ?? null;
  }

  async requestJSON(pathname, body, options = {}) {
    const headers = { "Content-Type": "application/json" };
    if (!options.skipAuth) {
      await this.ensureToken();
      headers.Authorization = `Bearer ${this.token}`;
    }
    const response = await fetch(`${this.base}${API_PREFIX}${pathname}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    return this.parseEnvelope(response);
  }

  async deleteJSON(pathname) {
    await this.ensureToken();
    const response = await fetch(`${this.base}${API_PREFIX}${pathname}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    return this.parseEnvelope(response);
  }

  async putJSON(pathname, body) {
    await this.ensureToken();
    const response = await fetch(`${this.base}${API_PREFIX}${pathname}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    return this.parseEnvelope(response);
  }

  async postJSON(pathname, body) {
    return this.requestJSON(pathname, body);
  }

  async listMerchantTypes() {
    const data = await this.postJSON("/merchant-types/list", {});
    const list = data?.list || [];
    // 建商户 / 审核台 merchant_type 用接口的 type（业务类型 id），不是行 id
    return list.map((item) => ({
      id: Number(item.type ?? item.id),
      name: String(item.name || "").trim(),
    })).filter((item) => item.id && item.name);
  }

  async listUsers(query = {}) {
    const data = await this.postJSON("/users/list", {
      page: Number(query.page) || 1,
      size: Number(query.size) || 20,
      keyword: String(query.keyword || "").trim(),
      user_id: String(query.user_id || "").trim(),
    });
    return {
      list: data?.list || [],
      pagination: data?.pagination || {},
    };
  }

  async findUserByKeyword(keyword) {
    const key = String(keyword || "").trim();
    if (!key) return null;
    const { list } = await this.listUsers({ keyword: key, page: 1, size: 20 });
    return list.find((item) => (
      String(item.user_id) === key
      || String(item.phone || "") === key
      || String(item.nickname || "") === key
    )) || list[0] || null;
  }

  async createUser(payload = {}) {
    const data = await this.postJSON("/users", payload);
    return data || {};
  }

  async updateUser(userId, payload = {}) {
    const id = String(userId || "").trim();
    if (!id) throw new Error("缺少 user_id");
    return this.putJSON(`/users/${encodeURIComponent(id)}`, {
      user_id: id,
      ...payload,
    });
  }

  async listAllMerchants(options = {}) {
    const list = [];
    let page = 1;
    let total = Infinity;
    const size = Number(options.size) > 0 ? Number(options.size) : 100;
    const keyword = String(options.keyword || "").trim();
    while ((page - 1) * size < total) {
      const body = { page, size, keyword };
      if (options.status != null && options.status !== "") body.status = options.status;
      const data = await this.postJSON("/merchants/list", body);
      total = Number(data?.pagination?.total) || 0;
      const batch = data?.list || [];
      if (!batch.length) break;
      list.push(...batch);
      page += 1;
    }
    return list;
  }

  async getMerchantById(merchantId) {
    const id = String(merchantId || "").trim();
    if (!id) return null;
    const data = await this.postJSON("/merchants/list", {
      page: 1,
      size: 20,
      keyword: id,
    });
    const list = data?.list || [];
    return list.find((item) => String(item.merchant_id || "") === id) || null;
  }

  async updateMerchant(merchantId, payload = {}) {
    const id = String(merchantId || "").trim();
    if (!id) throw new Error("缺少 merchant_id");
    return this.putJSON(`/merchants/${encodeURIComponent(id)}`, payload);
  }

  async uploadMedia(src) {
    await this.ensureToken();
    const { buffer, filename, contentType } = await readSource(src);
    const form = new FormData();
    form.append("file", new Blob([buffer], { type: contentType }), filename);
    const response = await fetch(`${this.base}${API_PREFIX}/upload`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}` },
      body: form,
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    this.noteResponse(response);
    const raw = await response.text();
    let envelope;
    try {
      envelope = JSON.parse(raw);
    } catch {
      throw new Error(`上传响应非 JSON (${response.status})`);
    }
    if (envelope.code !== 0) {
      throw new Error(envelope.message || "上传媒体失败");
    }
    const out = envelope.data || {};
    return {
      media_id: out.media_id,
      media_url: out.media_url,
      media_type: out.media_type || 1,
      width: out.width || 0,
      height: out.height || 0,
    };
  }

  async findNow(userId, title) {
    const data = await this.postJSON("/nows/list", {
      page: 1,
      size: 100,
      keyword: title,
      user_identifier: userId,
    });
    const list = data?.list || [];
    for (const item of list) {
      if (item.now_title === title && item.user?.user_id === userId) {
        return item.now_id || "";
      }
    }
    return "";
  }

  async listExactTitleNows(title) {
    const matches=[];
    let previous=new Set();
    for(let page=1;page<=5;page++){
      const data=await this.postJSON("/nows/list",{keyword:title,page,size:100});
      const rows=data?.list;
      const total=Number(data?.pagination?.total);
      const size=Number(data?.pagination?.per_page);
      if(!Array.isArray(rows) || !Number.isSafeInteger(total) || total<0 || !Number.isSafeInteger(size) || size<1) {
        throw new Error("正式查重分页未确认，先不发布");
      }
      for(const row of rows){
        if(!row?.now_id||previous.has(String(row.now_id))) throw new Error("正式查重分页条目异常，先不发布");
        previous.add(String(row.now_id));
        if(sessionText(row.now_title)===sessionText(title))matches.push(row);
      }
      if(previous.size===total)return matches;
      if(rows.length===0||previous.size>total||(page*size>=total))throw new Error("正式查重未读齐，先不发布");
    }
    throw new Error("正式同名候选过多，需要人工核对");
  }

  async createNow(payload) {
    const data = await this.postJSON("/nows", payload);
    return data?.now_id || "";
  }

  async getNowById(nowId) {
    const id = String(nowId || "").trim();
    if (!id) return null;
    const data = await this.postJSON("/nows/list", { page: 1, size: 10, now_id: id });
    const list = data?.list || [];
    return list.find((item) => String(item.now_id) === id) || null;
  }

  async updateNow(nowId, payload) {
    const id = String(nowId || "").trim();
    if (!id) throw new Error("缺少 now_id");
    return this.putJSON(`/nows/${encodeURIComponent(id)}`, payload);
  }

  async deleteNow(nowId) {
    const id = String(nowId || "").trim();
    if (!id) throw new Error("缺少 now_id");
    await this.deleteJSON(`/nows/${encodeURIComponent(id)}`);
  }
}

function buildBuzzPayload(record) {
  const payload = {
    user_id: record.user_id,
    now_title: truncateRunes(record.now_title, MAX_TITLE_LEN),
    now_type: record.now_type,
  };
  const contentType = Number(record.content_type);
  if (Number.isInteger(contentType)) {
    payload.content_type = contentType;
  }
  const nowContent = truncateRunes(record.now_content, MAX_CONTENT_LEN);
  if (nowContent) payload.now_content = nowContent;
  if (record.now_merchant_id) payload.now_merchant_id = record.now_merchant_id;
  if (record.location_poi_id) payload.location_poi_id = record.location_poi_id;
  if (record.location_name) payload.location_name = record.location_name;
  if (record.location_address) payload.location_address = record.location_address;
  if (record.location_latitude != null) payload.location_latitude = record.location_latitude;
  if (record.location_longitude != null) payload.location_longitude = record.location_longitude;
  if (record.start_at) payload.start_at = record.start_at;
  if (record.expired_at) {
    payload.expired_at = record.expired_at;
  } else if (!record.now_merchant_id) {
    payload.expired_at = defaultExpiredAt();
  }
  if (record.group_id) payload.group_id = record.group_id;
  return payload;
}

function isEventApproved(db, eventUid) {
  const row = db.prepare(`
    SELECT status FROM review_decisions WHERE event_uid = ?
  `).get(eventUid);
  return row?.status === "approved";
}

async function runImportStep(label, fn) {
  try {
    return await fn();
  } catch (error) {
    const detail = error?.message || String(error);
    throw new Error(`${label}：${detail}`, { cause: error });
  }
}

function knownTransientReadError(error) {
  return [502,503,504].includes(error?.status)
    || ["AbortError","TimeoutError"].includes(error?.name)
    || ["ETIMEDOUT","ECONNRESET","ECONNREFUSED","UND_ERR_SOCKET"].includes(error?.cause?.code)
    || (error instanceof SyntaxError && /Unexpected token ['"]?<|not valid JSON/.test(error.message));
}
async function retryRead(fn) {
  try {return await fn();}
  catch(error) {
    if(!knownTransientReadError(error))throw error;
    await sleep(250);
    return fn();
  }
}

function resolveBuzzEnv(options = {}) {
  return normalizeBuzzEnv(options.buzz_env || options.env);
}

function createClientForEnv(options = {}) {
  if (options.client) return options.client;
  const buzzEnv = resolveBuzzEnv(options);
  return new BuzzAdminClient({ ...createBuzzClientOptions(buzzEnv), ...options, buzz_env: buzzEnv });
}

function eventWithBuzzEnv(db, eventUid, buzzEnv) {
  return applyBuzzEnvToEvent(db, getEventByUid(db, eventUid), buzzEnv);
}

function ensureImportPoolContext(db, buzzEnv, options = {}) {
  if (!poolEnabled(buzzEnv)) return null;
  if (options.poolContext) return options.poolContext;
  const pool = createPublishUserPoolContext(db, buzzEnv);
  options.poolContext = pool;
  return pool;
}

async function createGroupForNowWithPool(record, options = {}) {
  const pool = options.poolContext;
  if (!pool) {
    return createGroupForNow(record, options);
  }

  const maxTries = pool.userCount();
  let lastError = null;
  for (let attempt = 0; attempt < maxTries; attempt += 1) {
    const publishUserId = pool.currentUserId();
    try {
      const groupId = await createGroupForNow(record, {
        ...options,
        owner: publishUserId,
      });
      options.publish_user_id = publishUserId;
      record.user_id = publishUserId;
      return groupId;
    } catch (error) {
      lastError = error;
      if (!isImGroupLimitError(error)) throw error;
      const rotation = pool.rotateOnLimit(publishUserId);
      options.publish_user_id = rotation.to_user_id;
      record.user_id = rotation.to_user_id;
    }
  }
  throw lastError || new Error("所有马甲号群聊额度均已用尽");
}

async function checkProductionSession(db, client, record, anchored) {
  const title = record.now_title;
  const titles = new Set([title]);
  // Other ticketing sources can prepend a date or use different punctuation.
  // Confirm the matching listing live, since an old receipt may have expired.
  const aliases = db.prepare(`SELECT DISTINCT e.title FROM events e JOIN buzz_imports b
    ON b.entity_uid=e.event_uid AND b.entity_kind='event' AND b.buzz_env='prod'
    WHERE e.location_poi_id=? AND b.buzz_id<>'' AND e.title<>?`).all(record.location_poi_id,title);
  for (const row of aliases) {
    const variant = row.title.slice(0,MAX_TITLE_LEN);
    if (listingKey(variant) === listingKey(title)) titles.add(variant);
  }
  for (const variant of titles) {
    const peers = await runImportStep("查重正式活动",()=>retryRead(()=>client.listExactTitleNows(variant)));
    for (const peer of peers) {
      const relation = sessionRelation({...record, now_title:variant}, peer, {anchored});
      if (relation === "distinct") continue;
      const place = [peer.location_name,peer.start_at].filter(Boolean).join(" · ");
      throw dedupError((relation === "exact" ? "同地点同时间已有同名气泡，未重复推送"
        : "已有同名或相近标题气泡且场次无法明确区分，未推送") + (place ? " · " + place : ""));
    }
  }
}

async function importEventToBuzz(db, eventUid, options = {}) {
  const buzzEnv = resolveBuzzEnv(options);
  const client = createClientForEnv(options);
  const dedup = options.dedup !== false;
  let event = eventWithBuzzEnv(db, eventUid, buzzEnv);
  if (!event) {
    return { ok: false, event_uid: eventUid, buzz_env: buzzEnv, error: "活动不存在" };
  }
  if (!isEventApproved(db, eventUid)) {
    return { ok: false, event_uid: eventUid, buzz_env: buzzEnv, title: event.title, error: "仅已通过的活动可入库", event };
  }
  if (event.import_status === "imported" && event.buzz_now_id) {
    return {
      ok: true,
      skipped: true,
      event_uid: eventUid,
      buzz_env: buzzEnv,
      title: event.title,
      now_id: event.buzz_now_id,
      event,
    };
  }

  if (event.location_poi_id && !event.now_merchant_id) {
    try {
      await (buzzEnv==="prod" ? retryRead(() => syncEventMerchantByPoi(db,eventUid,{ buzz_env:buzzEnv }))
        : syncEventMerchantByPoi(db,eventUid,{ buzz_env:buzzEnv }));
      event = eventWithBuzzEnv(db, eventUid, buzzEnv);
    } catch (error) {
      const detail = error?.message || String(error);
      return {
        ok: false,
        event_uid: eventUid,
        buzz_env: buzzEnv,
        title: event.title,
        error: `关联商户查询：${detail}`,
        event: eventWithBuzzEnv(db, eventUid, buzzEnv),
      };
    }
  }

  const issues = importReadyIssues(event);
  if (!isImportReady(event)) {
    return {
      ok: false,
      event_uid: eventUid,
      buzz_env: buzzEnv,
      title: event.title,
      error: issues.join("；") || "入库字段未齐",
      event,
    };
  }

  const publishUserId = poolEnabled(buzzEnv)
    ? resolvePoolPublishUserId(db, buzzEnv, options.publish_user_id || event.publish_user_id)
    : resolvePublishUserId(
      buzzEnv,
      options.publish_user_id || event.publish_user_id,
      event.publish_user_id,
    );
  ensureImportPoolContext(db, buzzEnv, options);
  const record = buildImportRecord({
    ...event,
    publish_user_id: publishUserId,
    now_merchant_id: event.now_merchant_id,
  });
  if (options.queuedTitle !== undefined && options.queuedTitle !== listingKey(record.now_title)) {
    return { ok: false, event_uid: eventUid, buzz_env: buzzEnv, error: "排队期间活动标题已变更，请核实后重试", event };
  }
  if (!record.user_id) {
    return { ok: false, event_uid: eventUid, buzz_env: buzzEnv, title: event.title, error: "缺少发布者 user_id", event };
  }

  const delivery = eventDelivery(db, eventUid, buzzEnv, options.jobAttempt);
  try {
    const prior = await delivery.claim();
    let groupId;
    if (buzzEnv === "prod") {
      await delivery.claimSession(sessionGuardKey(record), options.onSession);
      const pinned = prior.nativeIntentOwner || (prior.buzz_group_id?.startsWith("g_") ? prior.publish_user_id : "");
      const requested=String(options.publish_user_id || "").trim();
      const pool=options.poolContext;
      // The cloud batch captures the visible value, including an explicit clear.
      const override = options.jobAttempt ? "" : event.publish_user_override;
      const retryOwner = options.jobAttempt && !prior.publish_user_id && !prior.buzz_group_id &&
        /建群失败 \((?:503\/1102007|409\/1103004)\)$/.test(prior.import_error || "")
        ? prior.nativeIntentOwner : "";
      const autoPool=productionEventPublishMode()==="pool" && (!pinned || retryOwner) && !requested && !override;
      await checkProductionSession(db,client,record,event.poi_match_source === "agent_anchor");
      record.user_id = selectProductionEventPublisher({requested,pinned,override,pool});
      const tried=new Set();
      while(record.user_id && !tried.has(record.user_id) && tried.size < (autoPool ? (pool?.userCount?.() || 1) : 1)) {
        tried.add(record.user_id);
        await runImportStep("校验正式发布账号",()=>retryRead(()=>verifyProductionEventPublisher(client,record.user_id)));
        if(!prior.buzz_group_id?.startsWith("g_"))await delivery.pinOwner(record.user_id);
        try {
          groupId=await runImportStep("自研 IM 活动群",()=>ensureEventImGroup(eventUid,prior.buzz_group_id,record,options.imRequest));
          break;
        } catch(error) {
          if(!autoPool)throw error;
          record.user_id=await delivery.rotateFreshQuota(error,pool,retryOwner,options.verifyUnusedImKey);
        }
      }
      if(!groupId)throw new Error("正式发布账号池的活动群额度不足，未推送");
      await delivery.remember(groupId,record.user_id);
    } else {
      if (dedup && record.now_title) {
        const existingId = await runImportStep("查重气泡", () => client.findNow(record.user_id, record.now_title));
        if (existingId) {
          await delivery.finish({
            buzz_now_id: existingId,
            import_status: "imported",
            import_error: "",
            publish_user_id: publishUserId,
          });
          return {
            ok: true,
            skipped: true,
            event_uid: eventUid,
            buzz_env: buzzEnv,
            title: event.title,
            now_id: existingId,
            event: eventWithBuzzEnv(db, eventUid, buzzEnv),
          };
        }
      }
      if (prior.buzz_group_id && prior.publish_user_id === record.user_id) {
        groupId = prior.buzz_group_id;
      } else {
        await delivery.beginTestGroup();
        groupId=await runImportStep("腾讯 IM 建群",()=>createGroupForNowWithPool(record,{
          ...options, owner:publishUserId || record.user_id,
        }));
        await delivery.remember(groupId,record.user_id);
      }
    }
    record.group_id = groupId;
    const finalPublishUserId = String(record.user_id || options.publish_user_id || publishUserId).trim();

    const medias = [];
    for (const src of record.images || []) {
      const media = await runImportStep("上传封面", () => client.uploadMedia(src));
      medias.push(media);
    }

    const payload = buildBuzzPayload(record);
    if (medias.length) payload.now_medias = medias;
    payload.enroll_hidden = 1;

    const begin = async () => {
      const current = eventWithBuzzEnv(db, eventUid, buzzEnv);
      if (!current || !isImportReady(current) || (buzzEnv === "prod" &&
          (sessionTime(record.expired_at) <= Date.now() ||
           sessionGuardKey(buildImportRecord(current)) !== sessionGuardKey(record)))) {
        throw new Error("活动已过期或场次已变化");
      }
      await delivery.beginPost();
    };
    await begin();
    const nowId = await runImportStep("创建气泡", () => buzzEnv === "prod"
      ? createWithRecovery(client,payload,begin) : client.createNow(payload));
    if (!nowId) {
      throw new Error("创建成功但未返回 now_id");
    }

    const receipt = {
      buzz_now_id: nowId,
      buzz_group_id: groupId,
      import_status: "imported",
      import_error: "",
      publish_user_id: finalPublishUserId,
      now_merchant_id: event.now_merchant_id,
      now_merchant_name: event.now_merchant_name,
      now_status: 1,
    };
    await delivery.finish(receipt);
    return {
      ok: true,
      event_uid: eventUid,
      buzz_env: buzzEnv,
      title: event.title,
      now_id: nowId,
      group_id: groupId,
      event: eventWithBuzzEnv(db, eventUid, buzzEnv),
    };
  } catch (error) {
    const reason = await delivery.fail(error);
    return {
      ok: false,
      dedup: error.code === "EVENT_DEDUP",
      event_uid: eventUid,
      buzz_env: buzzEnv,
      title: event.title,
      error: reason,
      event: eventWithBuzzEnv(db, eventUid, buzzEnv),
    };
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// All review HTTP requests share a production limit, including separate tabs.
// Serialise titles before dedup: overlapping sessions may have different session keys.
const EVENT_IMPORT_CONCURRENCY = 4;
const productionQueues = new WeakMap();

async function queuedEventImport(db, eventUid, options = {}) {
  if (resolveBuzzEnv(options) !== "prod") return importEventToBuzz(db, eventUid, options);
  const row = db.prepare("SELECT title FROM events WHERE event_uid=?").get(eventUid);
  const key = listingKey(String(row?.title || "").slice(0, MAX_TITLE_LEN));
  let queue = productionQueues.get(db);
  if (!queue) {
    queue = { active: new Set(), waiting: [] };
    productionQueues.set(db, queue);
  }
  function dispatch() {
    while (queue.active.size < EVENT_IMPORT_CONCURRENCY) {
      const index = queue.waiting.findIndex(job => !queue.active.has(job.key));
      if (index < 0) return;
      const [job] = queue.waiting.splice(index, 1);
      queue.active.add(job.key);
      job.start();
    }
  }
  await new Promise(start => {
    queue.waiting.push({ key, start });
    dispatch();
  });
  try {
    while (queue.client?.pauseUntil > Date.now()) {
      await sleep(queue.client.pauseUntil - Date.now());
    }
    if (options.shouldAbort?.()) return { aborted: true, event_uid: eventUid };
    if (!options.client && (!queue.client || queue.client.authRejected || Date.now() >= queue.renewAt)) {
      queue.client = createClientForEnv({ buzz_env: "prod" });
      queue.renewAt = Date.now() + 120000;
    }
    return await importEventToBuzz(db, eventUid, {
      ...options, client: options.client || queue.client, queuedTitle: key,
    });
  } finally {
    queue.active.delete(key);
    dispatch();
    if (!queue.active.size && !(queue.client?.pauseUntil > Date.now())) productionQueues.delete(db);
  }
}

async function batchImportApprovedEvents(db, options = {}) {
  const { listEventsEligibleForImport } = require("./review-db");
  const buzzEnv = resolveBuzzEnv(options);
  ensureImportPoolContext(db, buzzEnv, options);
  const events = listEventsEligibleForImport(db, options);
  const results = [];
  const send = options.parallel ? queuedEventImport : importEventToBuzz;
  const delay = options.delayMs ?? 1200;
  const workers = buzzEnv === "prod" && delay === 0 && options.parallel
    ? EVENT_IMPORT_CONCURRENCY : 1;
  let next = 0;
  let aborted = false;
  async function worker() {
    while (next < events.length && !aborted) {
      if (options.shouldAbort?.()) {
        aborted = true;
        break;
      }
      const index = next++;
      const uid = events[index].event_uid;
      try {
        const result = await send(db, uid, options);
        if (result.aborted) aborted = true;
        else results[index] = result;
      } catch (error) {
        results[index] = { ok: false, event_uid: uid, buzz_env: buzzEnv, error: error.message };
      }
      if (delay > 0 && next < events.length && !aborted) await sleep(delay);
    }
  }
  await Promise.all(Array.from({ length: Math.min(workers, events.length) }, worker));
  const completed = results.filter(Boolean);
  const skipped = completed.filter(r => r.skipped).length;
  const ok = completed.filter(r => r.ok && !r.skipped).length;
  return {
    total: events.length, processed: completed.length, ok, skipped,
    fail: completed.length - ok - skipped, results: completed, aborted, buzz_env: buzzEnv,
  };
}

function expiredAtDaysFromNow(days, endOfDay = true) {
  const date = new Date();
  date.setDate(date.getDate() + Number(days) || 0);
  if (endOfDay) {
    date.setHours(23, 59, 59, 0);
  }
  return formatDateTime(date);
}

async function batchUpdateEventsExpiredAt(db, eventUids, options = {}) {
  const { applyManualPushTime } = require("./review-db");
  const buzzEnv = resolveBuzzEnv(options);
  const client = createClientForEnv(options);
  const syncBuzz = options.sync_buzz !== false;
  const expiredAt = String(options.expired_at || "").trim()
    || expiredAtDaysFromNow(options.days_from_now ?? 12);

  const uids = [...new Set(
    (Array.isArray(eventUids) ? eventUids : [])
      .map((uid) => String(uid || "").trim())
      .filter(Boolean),
  )];

  const results = [];
  let updated = 0;
  let buzzUpdated = 0;
  let fail = 0;

  for (const eventUid of uids) {
    const event = eventWithBuzzEnv(db, eventUid, buzzEnv);
    if (!event) {
      fail += 1;
      results.push({ ok: false, event_uid: eventUid, error: "活动不存在" });
      continue;
    }
    const startAt = resolveStartAt(event);
    if (!startAt) {
      fail += 1;
      results.push({ ok: false, event_uid: eventUid, title: event.title, error: "缺少开始时间" });
      continue;
    }
    try {
      const applyResult = applyManualPushTime(db, eventUid, {
        start_at: startAt,
        expired_at: expiredAt,
      });
      const updatedEvent = applyResult.event;
      let buzzSync = null;
      const nowId = String(event.buzz_now_id || "").trim();
      if (syncBuzz && nowId) {
        await client.updateNow(nowId, { expired_at: expiredAt });
        buzzUpdated += 1;
        buzzSync = nowId;
      }
      updated += 1;
      results.push({
        ok: true,
        event_uid: eventUid,
        title: event.title,
        expired_at: expiredAt,
        buzz_now_id: buzzSync,
        event: applyBuzzEnvToEvent(db, updatedEvent, buzzEnv),
      });
    } catch (error) {
      fail += 1;
      results.push({
        ok: false,
        event_uid: eventUid,
        title: event.title,
        error: error.message,
      });
    }
  }

  return {
    ok: fail === 0,
    total: uids.length,
    updated,
    fail,
    buzz_updated: buzzUpdated,
    expired_at: expiredAt,
    buzz_env: buzzEnv,
    results,
  };
}

function isBuzzNowExpired(event) {
  const raw = String(event?.expired_at || "").trim();
  if (!raw) return false;
  const normalized = raw.includes("T") ? raw : raw.replace(" ", "T");
  const ts = Date.parse(normalized);
  return !Number.isNaN(ts) && ts < Date.now();
}

function normalizeNowStatus(value) {
  const status = Number(value);
  if (status !== 1 && status !== -1) {
    throw new Error("now_status 只能是 1（启用）或 -1（屏蔽）");
  }
  return status;
}

async function updateEventNowStatus(db, eventUid, nowStatus, options = {}) {
  const status = normalizeNowStatus(nowStatus);
  const buzzEnv = resolveBuzzEnv(options);
  const event = eventWithBuzzEnv(db, eventUid, buzzEnv);
  if (!event) {
    return { ok: false, event_uid: eventUid, buzz_env: buzzEnv, error: "活动不存在" };
  }
  const nowId = String(event.buzz_now_id || "").trim();
  if (event.import_status !== "imported" || !nowId) {
    return {
      ok: false,
      event_uid: eventUid,
      buzz_env: buzzEnv,
      title: event.title,
      error: "活动尚未推送到该环境",
      event,
    };
  }
  if (isBuzzNowExpired(event)) {
    return {
      ok: false,
      event_uid: eventUid,
      buzz_env: buzzEnv,
      title: event.title,
      now_id: nowId,
      error: "活动已过期，地图上本来就看不到",
      event,
    };
  }
  if (Number(event.now_status) === status) {
    return {
      ok: true,
      skipped: true,
      event_uid: eventUid,
      buzz_env: buzzEnv,
      title: event.title,
      now_id: nowId,
      now_status: status,
      event,
    };
  }

  const client = createClientForEnv(options);
  try {
    await client.updateNow(nowId, { now_status: status });
    markEventImportResult(db, eventUid, { now_status: status }, buzzEnv);
    return {
      ok: true,
      event_uid: eventUid,
      buzz_env: buzzEnv,
      title: event.title,
      now_id: nowId,
      now_status: status,
      event: eventWithBuzzEnv(db, eventUid, buzzEnv),
    };
  } catch (error) {
    return {
      ok: false,
      event_uid: eventUid,
      buzz_env: buzzEnv,
      title: event.title,
      now_id: nowId,
      error: error.message,
      event,
    };
  }
}

async function deleteEventFromBuzz(db, eventUid, options = {}) {
  const buzzEnv = resolveBuzzEnv(options);
  const event = eventWithBuzzEnv(db, eventUid, buzzEnv);
  if (!event) {
    return { ok: false, event_uid: eventUid, buzz_env: buzzEnv, error: "活动不存在" };
  }
  const nowId = String(event.buzz_now_id || "").trim();
  if (!nowId) {
    return {
      ok: false,
      event_uid: eventUid,
      buzz_env: buzzEnv,
      title: event.title,
      error: "本地未记录 now_id，无法删除后台气泡",
      event,
    };
  }

  const client = createClientForEnv(options);
  try {
    await client.deleteNow(nowId);
    clearEventBuzzNow(db, eventUid, buzzEnv);
    return {
      ok: true,
      event_uid: eventUid,
      buzz_env: buzzEnv,
      title: event.title,
      now_id: nowId,
      event: eventWithBuzzEnv(db, eventUid, buzzEnv),
    };
  } catch (error) {
    return {
      ok: false,
      event_uid: eventUid,
      buzz_env: buzzEnv,
      title: event.title,
      now_id: nowId,
      error: error.message,
      event,
    };
  }
}

module.exports = {
  checkProductionSession,
  EVENT_IMPORT_CONCURRENCY,
  queuedEventImport,
  BuzzAdminClient,
  batchImportApprovedEvents,
  batchUpdateEventsExpiredAt,
  buildBuzzPayload,
  createClientForEnv,
  defaultExpiredAt,
  deleteEventFromBuzz,
  expiredAtDaysFromNow,
  importEventToBuzz,
  resolveBuzzEnv,
  updateEventNowStatus,
};
