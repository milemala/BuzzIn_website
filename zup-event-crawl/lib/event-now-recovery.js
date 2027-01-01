"use strict";
const fs = require("node:fs/promises");
const { sessionRelation } = require("./zup-event-session");

// The public 500 is ambiguous. Require the backend's own unique-key rejection
// for this exact POST, never just a similar error close in time.
function collisionInLog(line, requestId, sentAt, now = Date.now()) {
  if (!/^[a-f0-9-]{36}$/i.test(requestId || "") || !Number.isFinite(sentAt)) return false;
  let row;
  try { row = JSON.parse(line); } catch { return false; }
  const stamp = Date.parse(row?.timestamp);
  return stamp >= sentAt && stamp <= now && row.level === "ERROR" &&
    row.span?.request_id === requestId && row.span.method === "POST" && row.span.path === "/internal/nows" &&
    row.fields?.status === 500 &&
    /1062 \(23000\): Duplicate entry '[0-9]+' for key 'bi_user_now\.uqi_now_id'$/.test(row.fields.message);
}

async function confirmedCollision(error, sentAt) {
  if (error?.status !== 500 || !error.requestId) return false;
  // The Rust log rolls at UTC midnight. Keep log contents on this host.
  for (const day of new Set([Date.now(),sentAt].map(t=>new Date(t).toISOString().slice(0,10)))) {
    let file;
    try {
      file = await fs.open("/data/www/api-zup-rs/logs/app.log." + day, "r");
      const {size} = await file.stat();
      const tail = Buffer.alloc(Math.min(size, 1024 * 1024));
      await file.read(tail,0,tail.length,size-tail.length);
      if (tail.toString().split("\n").some(line => line.includes(error.requestId) &&
          collisionInLog(line,error.requestId,sentAt))) return true;
    } catch { /* Missing evidence leaves the original lock in place. */ }
    finally { await file?.close(); }
  }
  return false;
}

// Read back an unacknowledged creation by its dedicated group, owner and
// session. Lack of a search result is never by itself permission to retry.
async function createWithRecovery(client, payload, recheck, collision = confirmedCollision) {
  for (let attempt=0; ; attempt++) {
    const sentAt = Date.now();
    try {
      const id = await client.createNow(payload);
      if (!id) throw new Error("创建成功但未返回 now_id");
      return id;
    } catch (error) {
      let rows;
      try { rows = await client.listExactTitleNows(payload.now_title); }
      catch { throw error; }
      const group = rows.filter(row => row.group_id === payload.group_id);
      const match = group[0];
      if (group.length === 1 && match.now_id && payload.group_id?.startsWith("g_") &&
          String(match.user?.user_id || "") === String(payload.user_id) &&
          sessionRelation(payload,match) === "exact") return match.now_id;
      if (attempt || group.length || rows.some(row => sessionRelation(payload,row) !== "distinct") ||
          !await collision(error,sentAt)) throw error;
      await recheck();
    }
  }
}
module.exports = { collisionInLog, createWithRecovery };
