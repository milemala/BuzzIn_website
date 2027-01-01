"use strict";
const { createHash } = require("node:crypto");
const { noCreatedGroup } = require("./event-im-capacity");
const eventGroupKey = uid => createHash("sha256").update("zup:prod:event:" + uid).digest("hex");
const { requestGroup, NativeImGroupError } = require("./zup-merchant-im");
const { summarizeGroupName } = require("./tencent-im-group");
const { transaction } = require("./merchant-bubble-progress");
const { getBuzzImport, markEventImportResult } = require("./buzz-import-store");

// IM explicitly permits retrying this transient DB fault with the same actor
// and request key. An ambiguous failure must never switch the actor.
async function requestEventGroup(request, id, body) {
  for (let n = 0; ; n++) {
    try { return await request(id, body); }
    catch (error) {
      if (!(error instanceof NativeImGroupError) || error.status !== 503 ||
          error.code !== 1102007 || n >= 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 250 * 2 ** n + Math.random() * 120));
    }
  }
}

// The transport is shared, but the merchant key and permanent-group policy are not.
async function ensureEventImGroup(uid, savedGroup, record, request = requestGroup) {
  const owner = String(record.user_id || "").trim();
  if (!uid || !owner) throw new Error("缺少活动编号或发布者");
  let id = String(savedGroup || "").trim();
  if (!id || id.startsWith("@TG")) {
    const result = await requestEventGroup(request, "", {
      owner_id: owner, name: summarizeGroupName(record.now_title), member_ids: [],
      introduction: Array.from(record.now_content || "").slice(0, 2000).join(""),
      request_key: eventGroupKey(uid),
    });
    id = String(result?.group_id || "");
  }
  if (!/^g_[a-zA-Z0-9_-]+$/.test(id)) throw new Error("无效的自研 IM 活动群号");
  const group = await requestEventGroup(request, id);
  if (group?.group_id !== id || group.status !== "ACTIVE" || String(group.owner_id) !== owner) {
    throw new Error("活动群号、状态或群主不一致，已停止发布");
  }
  return id;
}

// Commit only synchronous SQLite work inside the transaction. A missing HTTP
// acknowledgement is not an invitation to replay a possibly successful post.
function definitiveMissingOwner(error) {
  const raw = error?.cause || error;
  return raw instanceof NativeImGroupError && raw.operation === "create" && raw.status === 404 && raw.code === 1101001;
}

function definitiveOwnedGroupLimit(error) {
  const raw = error?.cause || error;
  return raw instanceof NativeImGroupError && raw.operation === "create" && raw.status === 409 && raw.code === 1103004;
}
function eventDelivery(db, uid, env = "prod", attempt) {
  const key = "event_bubble_delivery_" + env + "_" + uid;
  // IM deduplication is scoped to (actor, request_key). A lost create response
  // must not retry with the next pool account, even if there is no g_ ID yet.
  const pinKey = "event_im_owner_prod_" + uid;
  const pin = () => db.prepare("SELECT value FROM app_meta WHERE key=?").get(pinKey)?.value;
  let claimed = false, sending = false, newPinnedActor = "", sessionKey = "";
  const save = patch => markEventImportResult(db, uid, patch, env);
  const remove = () => {
    db.prepare("DELETE FROM app_meta WHERE key=?").run(key);
    if (sessionKey) db.prepare("DELETE FROM app_meta WHERE key=? AND value=?").run(sessionKey,uid);
  };
  const state = phase => JSON.stringify({phase, attempt, at:new Date().toISOString()});
  const check = () => {
    const prior = getBuzzImport(db, "event", uid, env);
    if (prior?.buzz_id || prior?.import_status === "imported") throw new Error("已有推送回执，请刷新审核台");
    if (db.prepare("SELECT status FROM review_decisions WHERE event_uid=?").get(uid)?.status !== "approved") {
      throw new Error("活动审核状态已变化，已停止发布");
    }
    return prior;
  };
  return {
    async claim() {
      const prior = await transaction(db, () => {
        const previous = check();
        if (!db.prepare("INSERT OR IGNORE INTO app_meta(key,value) VALUES(?,?)").run(key,state("preparing")).changes) {
          throw new Error("此活动正在推送或上次结果未核实，已阻止重复提交");
        }
        return { ...previous, nativeIntentOwner:env === "prod" ? pin() : "" };
      });
      claimed = true;
      return prior;
    },
    async claimSession(fingerprint, onSession) {
      if (!/^[0-9a-f]{64}$/.test(fingerprint)) throw new Error("发布场次键无效");
      const requested = "event_bubble_session_" + env + "_" + fingerprint;
      await transaction(db, () => {
        check();
        onSession?.(fingerprint);
        if (!db.prepare("INSERT OR IGNORE INTO app_meta(key,value) VALUES(?,?)").run(requested,uid).changes) {
          throw new Error("同一时间和地点已有推送进行中或结果待核");
        }
      });
      sessionKey=requested;
    },
    async rotateFreshQuota(error, pool, retryOwner, verifyUnused = noCreatedGroup) {
      if (sending || !definitiveOwnedGroupLimit(error) || !pool?.rotateOnNativeOwnedLimit) throw error;
      const from = newPinnedActor || retryOwner;
      if (!from) throw error;
      if (!newPinnedActor) {
        // A saved intent survives a crash. Keep it unless IM proves absence
        // across actors and this exact running attempt uses the automatic pool.
        if (!attempt || env !== "prod" || pin() !== from) throw error;
        const auto = db.prepare(`SELECT j.created FROM event_import_items i
          JOIN event_import_jobs j ON j.id=i.job WHERE i.attempt=? AND i.uid=? AND i.publisher=''
          AND i.state='doing' AND j.env='prod' AND j.state='running'`).get(attempt,uid);
        if (!auto || !await verifyUnused(eventGroupKey(uid),from,auto.created)) throw error;
      }
      const next=await transaction(db, () => {
        const prior=check();
        if (prior?.buzz_group_id?.startsWith("g_") || pin()!==from) throw error;
        if (!newPinnedActor && (prior?.publish_user_id || prior?.buzz_group_id)) throw error;
        const candidate=pool.rotateOnNativeOwnedLimit(from);
        if (candidate===from) throw new Error("正式发布账号池返回重复账号");
        if (!db.prepare("DELETE FROM app_meta WHERE key=? AND value=?").run(pinKey,from).changes) throw error;
        return candidate;
      });
      newPinnedActor="";
      return next;
    },
    async pinOwner(owner) {
      newPinnedActor = await transaction(db, () => {
        check();
        const actor = String(owner || "").trim();
        if (!actor) throw new Error("未设置正式发布者");
        const written = db.prepare("INSERT OR IGNORE INTO app_meta(key,value) VALUES(?,?)").run(pinKey,actor);
        if (pin() !== actor) throw new Error("活动群建群请求已使用其他发布者，请先核实原群");
        return written.changes ? actor : "";
      });
    },
    async beginTestGroup() {
      await transaction(db, () => {
        check();
        db.prepare("UPDATE app_meta SET value=? WHERE key=?").run(state("creating_group"),key);
      });
    },
    async remember(groupId, owner) {
      await transaction(db, () => {
        check();
        save({ buzz_group_id:groupId, publish_user_id:owner });
        if (env === "prod") db.prepare("DELETE FROM app_meta WHERE key=?").run(pinKey);
        else db.prepare("UPDATE app_meta SET value=? WHERE key=?").run(state("preparing"),key);
      });
    },
    async beginPost() {
      await transaction(db, () => {
        check();
        if (!db.prepare("UPDATE app_meta SET value=? WHERE key=?").run(state("sending"),key).changes) {
          throw new Error("推送记录已变化，已停止发布");
        }
      });
      sending = true;
    },
    async finish(receipt) {
      await transaction(db, () => { save(receipt); remove(); });
      claimed = false;
    },
    async fail(error) {
      if (!claimed) return error.message;
      const reason = sending ? "创建气泡结果待核，禁止重复提交：" + error.message : error.message;
      await transaction(db, () => {
        const previous = getBuzzImport(db, "event", uid, env);
        if (!previous?.buzz_id) save({import_status:!sending && error.code === "EVENT_DEDUP" ? "dedup" : "failed", import_error:reason});
        if (!sending) {
          // Only a new pin and IM's authoritative pre-write rejection prove no creation
          // attempt could have succeeded. Never release a pin carried from a timeout.
          if (newPinnedActor && !previous?.buzz_group_id?.startsWith("g_") && definitiveMissingOwner(error)) {
            db.prepare("DELETE FROM app_meta WHERE key=? AND value=?").run(pinKey,newPinnedActor);
          }
          remove();
        }
      });
      return reason;
    },
  };
}
module.exports = { ensureEventImGroup, eventDelivery };
