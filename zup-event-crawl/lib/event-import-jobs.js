"use strict";

const { randomUUID } = require("node:crypto");
const { hostname } = require("node:os");
const { transaction } = require("./merchant-bubble-progress");
const { queuedEventImport, EVENT_IMPORT_CONCURRENCY } = require("./buzz-now-import");
const { dedupError } = require("./zup-event-session");
const { getBuzzImport } = require("./buzz-import-store");

const LIVE = "('running','paused','stopping')";
const environments = new Set(["prod", "test"]);
const idPattern = /^[a-zA-Z0-9_-]{16,80}$/;
function validate(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

// One review service owns this database. Recovery runs only after binding its
// listening socket. A copy of review.db opened on another host must not publish.
function createEventImportJobs(db, { send = queuedEventImport, host = hostname() } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS event_import_jobs (
      id TEXT PRIMARY KEY, env TEXT NOT NULL, host TEXT NOT NULL, scope TEXT NOT NULL,
      state TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
      created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS event_import_live
      ON event_import_jobs(env) WHERE state IN ${LIVE};
    CREATE TABLE IF NOT EXISTS event_import_items (
      job TEXT NOT NULL, seq INTEGER NOT NULL, uid TEXT NOT NULL, title TEXT NOT NULL,
      publisher TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', attempt TEXT, fingerprint TEXT,
      error TEXT NOT NULL DEFAULT '', now_id TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(job,uid), UNIQUE(job,seq)
    );
    CREATE INDEX IF NOT EXISTS event_import_session ON event_import_items(fingerprint);
    CREATE INDEX IF NOT EXISTS event_import_next ON event_import_items(job,state,seq);
  `);
  const jobById = db.prepare("SELECT * FROM event_import_jobs WHERE id=?");
  const live = db.prepare(`SELECT * FROM event_import_jobs WHERE env=? AND state IN ${LIVE}`);
  const count = db.prepare("SELECT state,count(*) n FROM event_import_items WHERE job=? GROUP BY state");
  const receipt = (env, uid) => getBuzzImport(db, "event", uid, env);
  const delivered = row => row?.buzz_id || row?.import_status === "imported";
  const setItem = db.prepare("UPDATE event_import_items SET state=?,error=?,now_id=? WHERE job=? AND uid=?");
  const change = db.prepare("UPDATE event_import_jobs SET state=?,updated=?,revision=revision+1 WHERE id=?");

  function read(env, selected) {
    validate(environments.has(env), "请选择推送环境");
    const history = db.prepare(`SELECT id,scope,created,state FROM event_import_jobs
      WHERE env=? ORDER BY updated DESC,rowid DESC LIMIT 30`).all(env);
    const active = live.get(env);
    const id = selected || active?.id || history[0]?.id;
    if (!id) return { job: null, history };
    const job = jobById.get(id);
    validate(job && job.env === env, "任务不存在", 404);
    const counts = { pending:0, doing:0, success:0, skipped:0, dedup:0, failed:0, verify:0, cancelled:0 };
    for (const {state,n} of count.all(id)) counts[state] = n;
    const total = Object.values(counts).reduce((a,b) => a+b, 0);
    const issues = db.prepare(`SELECT uid,title,error,state FROM event_import_items
      WHERE job=? AND state IN ('failed','verify','dedup') ORDER BY state DESC,seq`).all(id);
    return {
      active: active?.id || "", history,
      job: { id, env, scope:job.scope, state:job.state, revision:job.revision,
        created:job.created, updated:job.updated, counts, total, issues,
        processed:total-counts.pending-counts.doing-counts.cancelled },
    };
  }

  const unfinished = db.prepare("SELECT 1 FROM event_import_items WHERE job=? AND state IN ('pending','doing') LIMIT 1");
  function settle(job) {
    if (unfinished.get(job.id)) return;
    change.run(job.state === "stopping" ? "cancelled" : "done", Date.now(), job.id);
  }

  // The receipt and the delivery guard are authoritative even if the process
  // stopped between receiving a response and updating the dashboard counters.
  function finishItem(job, item, result, recovering = false) {
    const prior = receipt(job.env, item.uid);
    const key = "event_bubble_delivery_" + job.env + "_" + item.uid;
    const lock = db.prepare("SELECT value FROM app_meta WHERE key=?").get(key);
    let error = String(result?.error || "").slice(0, 600);
    let state;
    if (delivered(prior)) {
      state = result?.skipped ? "skipped" : "success";
      error = "";
    } else if (lock) {
      let guard;
      try { guard = JSON.parse(lock.value); } catch {}
      if (recovering && guard?.phase === "preparing" && item.attempt && guard.attempt === item.attempt) {
        // Only this interrupted attempt, before beginPost. Keep native IM pins.
        db.prepare("DELETE FROM app_meta WHERE key=? AND value=?").run(key,lock.value);
        db.prepare("DELETE FROM app_meta WHERE key GLOB ? AND value=?")
          .run("event_bubble_session_" + job.env + "_*", item.uid);
        state = "pending";
      } else {
        state = "verify";
        error = error || "上次提交结果不明，需核对后台回执，已阻止重发";
      }
    } else if (recovering || result?.aborted) {
      state = "pending";
    } else if (result?.dedup) {
      state = "dedup";
    } else if (result?.ok) {
      state = "verify";
      error = "缺少本地推送回执，请核实";
    } else {
      state = "failed";
      error = error || "推送失败";
    }
    if (state === "pending" && job.state === "stopping") state = "cancelled";
    setItem.run(state,error,prior?.buzz_id || "",job.id,item.uid);
  }

  // Successful active calls are allowed to drain on pause/cancel. A task still
  // waiting in the shared title queue returns aborted before making any write.
  const running = new Set();
  async function worker(id) {
    for (;;) {
      const work = await transaction(db, () => {
        const job = jobById.get(id);
        if (job.host !== host || job.state !== "running") return;
        const item = db.prepare("SELECT * FROM event_import_items WHERE job=? AND state='pending' ORDER BY seq LIMIT 1").get(id);
        if (!item) return;
        item.attempt = randomUUID();
        db.prepare("UPDATE event_import_items SET state='doing',attempt=? WHERE job=? AND uid=?")
          .run(item.attempt,id,item.uid);
        return {job,item};
      });
      if (!work) return;
      const {job,item} = work;
      let result;
      try {
        if (delivered(receipt(job.env,item.uid))) result = { skipped:true };
        else result = await send(db,item.uid,{
          buzz_env:job.env, publish_user_id:item.publisher, jobAttempt:item.attempt,
          shouldAbort: () => jobById.get(id).state !== "running",
          // Same transaction as the production session lock. Covers a lagging
          // remote search index even when another UID describes this session.
          onSession: fingerprint => {
            const found = db.prepare(`SELECT 1 FROM event_import_items i JOIN buzz_imports b
              ON b.entity_kind='event' AND b.entity_uid=i.uid AND b.buzz_env='prod'
              WHERE i.fingerprint=? AND b.buzz_id<>'' LIMIT 1`).get(fingerprint);
            if (found) throw dedupError("同名同地点同时间已有推送回执，未重复推送");
            db.prepare("UPDATE event_import_items SET fingerprint=? WHERE job=? AND uid=?")
              .run(fingerprint,id,item.uid);
          },
        });
      } catch (error) {
        result = { error:error.message };
      }
      await transaction(db, () => {
        const latest = jobById.get(id);
        finishItem(latest,item,result);
        settle(latest);
      });
    }
  }

  function wake(id) {
    if (running.has(id)) return;
    running.add(id);
    setImmediate(async () => {
      let retry = false;
      try {
        const job = jobById.get(id);
        const width = job.env === "prod" ? EVENT_IMPORT_CONCURRENCY : 1;
        const results = await Promise.allSettled(Array.from({length:width}, () => worker(id)));
        const failed = results.find(r => r.status === "rejected");
        if (failed) throw failed.reason;
      } catch (error) {
        console.error("云端活动推送进度写入失败", error.message);
        retry = true;
      } finally {
        running.delete(id);
        // No worker is in flight now. Also covers a resume racing worker exit.
        const check = async () => {
          if (running.has(id)) return;
          try { await recover(id); }
          catch (error) {
            console.error("恢复活动进度失败",error.message);
            setTimeout(check, 5000).unref();
          }
        };
        if (retry) setTimeout(check,5000).unref();
        else await check();
      }
    });
  }

  async function recover(id) {
    const resume = await transaction(db, () => {
      const job = jobById.get(id);
      if (job.host !== host || running.has(id) || !["running","paused","stopping"].includes(job.state)) return false;
      for (const item of db.prepare("SELECT * FROM event_import_items WHERE job=? AND state='doing'").all(id)) {
        finishItem(job,item,null,true);
      }
      settle(job);
      return jobById.get(id).state === "running";
    });
    if (resume) wake(id);
  }

  async function start() {
    for (const env of environments) {
      const job = live.get(env);
      if (job) await recover(job.id);
    }
  }

  async function create({buzz_env:env, id, items, scope, confirmed}) {
    validate(environments.has(env) && typeof id === "string" && idPattern.test(id), "无效的推送任务");
    validate(env !== "prod" || confirmed === true, "请先确认正式推送");
    validate(Array.isArray(items) && items.length > 0 && items.length <= 10000, "请选择 1 到 10000 条活动");
    await transaction(db, () => {
      const existing = jobById.get(id);
      if (existing) {
        validate(existing.env === env && existing.host === host, "任务环境不一致",409);
        return;
      }
      validate(!live.get(env), "已有云端任务，请先完成或中止该任务",409);
      const now = Date.now();
      db.prepare(`INSERT INTO event_import_jobs(id,env,host,scope,state,created,updated)
        VALUES(?,?,?,?,'running',?,?)`).run(id,env,host,String(scope || "").slice(0,300),now,now);
      const lookup = db.prepare(`SELECT e.title,r.status FROM events e LEFT JOIN review_decisions r
        ON r.event_uid=e.event_uid WHERE e.event_uid=?`);
      const add = db.prepare("INSERT INTO event_import_items(job,seq,uid,title,publisher) VALUES(?,?,?,?,?)");
      const seen = new Set();
      for (const [index,entry] of items.entries()) {
        const uid = String(entry?.uid || "").trim();
        validate(typeof entry?.publisher === "string", "缺少发布账号选择");
        const publisher = entry.publisher.trim();
        validate(uid && !seen.has(uid) && publisher.length <= 128, "活动编号缺失、重复或账号无效");
        const event = lookup.get(uid);
        validate(event?.status === "approved", "活动审核状态已变化，请刷新后重新选择",409);
        seen.add(uid);
        add.run(id,index,uid,event.title,publisher);
      }
    });
    const snapshot = read(env,id);
    if (snapshot.job.state === "running") wake(id);
    return snapshot;
  }

  async function control({buzz_env:env,id,action,revision,confirmed,uids}) {
    validate(environments.has(env) && typeof id === "string" && idPattern.test(id), "无效任务");
    await transaction(db, () => {
      const job = jobById.get(id);
      validate(job && job.env === env && job.host === host, "找不到本机任务",404);
      validate(job.revision === revision, "任务状态已更新，请刷新后操作",409);
      const now = Date.now();
      if (action === "pause" && job.state === "running") change.run("paused",now,id);
      else if (action === "resume" && job.state === "paused") change.run("running",now,id);
      else if (action === "cancel" && ["running","paused"].includes(job.state)) {
        db.prepare("UPDATE event_import_items SET state='cancelled' WHERE job=? AND state='pending'").run(id);
        change.run("stopping",now,id);
        settle(jobById.get(id));
      } else if (action === "retry" && ["done","cancelled"].includes(job.state)) {
        validate(env !== "prod" || confirmed === true, "请先确认正式重试");
        validate(!live.get(env), "已有云端任务",409);
        const retry = "UPDATE event_import_items SET state='pending',error='' WHERE job=? AND state='failed'";
        if (uids === undefined) {
          validate(db.prepare(retry).run(id).changes, "没有可重试的失败活动",409);
        } else {
          validate(Array.isArray(uids) && uids.length > 0 && uids.length <= 10000, "请选择需重试的失败活动");
          const selected = db.prepare(retry + " AND uid=?");
          for (const uid of uids) {
            validate(typeof uid === "string" && selected.run(id,uid).changes === 1, "活动状态已变化，已取消本次重试",409);
          }
        }
        change.run("running",now,id);
      } else validate(false,"当前状态不支持这项操作",409);
    });
    const snapshot = read(env,id);
    if (snapshot.job.state === "running") wake(id);
    return snapshot;
  }

  return { start, read, create, control };
}

module.exports = { createEventImportJobs };
