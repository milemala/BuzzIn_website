"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs");

// Only the cloud review desk and IM core share this host. No credentials in the review DB.
const groupsUrl = "http://127.0.0.1:21081/internal/service/groups";
function serviceToken() {
  const env = fs.readFileSync("/opt/im-system/.env.prod", "utf8");
  const line = env.match(/^IM_SERVICE_TOKEN=(.*)$/m);
  const token = line?.[1].trim().replace(/^(['"])(.*)\1$/, "$2");
  if (!token) throw new Error("自研 IM 服务凭据未配置");
  return token;
}

class NativeImGroupError extends Error {
  constructor(operation, status, code) {
    super(`自研 IM ${operation === "get" ? "查询" : "建群"}失败 (${status}/${code})`);
    this.operation = operation;
    this.status = status;
    this.code = Number(code);
  }
}

async function requestGroup(id, body) {
  const response = await fetch(groupsUrl + (id ? "/" + encodeURIComponent(id) : ""), {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-IM-Service-Token": serviceToken() },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  if (!response.ok || result.code !== 0 || !result.data) {
    throw new NativeImGroupError(id ? "get" : "create", response.status, result.code);
  }
  return result.data;
}

async function ensureMerchantImGroup(merchant, owner, name, request = requestGroup) {
  const shop = String(merchant.buzz_merchant_id || "").trim();
  if (!shop || !owner || !name) throw new Error("自研 IM 建群缺少商户、群主或群名");
  let id = String(merchant.buzz_group_id || "").trim();
  const create = !id || id.startsWith("@TG");
  if (create) {
    // The same merchant may have several local rows. Replays must resolve to one group.
    const key = createHash("sha256").update("zup:prod:merchant:" + shop).digest("hex");
    const result = await request("", {
      owner_id: owner, name, member_ids: [], request_key: key,
      introduction: String(merchant.description || merchant.category || name).slice(0, 2000),
      auto_dissolve_enabled: false,
    });
    id = String(result.group_id || "");
  }
  if (!/^g_[a-zA-Z0-9_-]+$/.test(id)) throw new Error("无效的自研 IM 商户群号");
  const group = await request(id);
  if (group.group_id !== id || group.status !== "ACTIVE" || String(group.owner_id) !== owner) {
    throw new Error("商户群状态或群主不一致，已停止该店发布");
  }
  return { id, created: create };
}

function uniquePendingShops(merchants, activeUids) {
  const seen = new Set(merchants.filter(m => activeUids.has(m.merchant_uid)).map(m => m.buzz_merchant_id));
  return merchants.filter(m => {
    if (seen.has(m.buzz_merchant_id)) return false;
    seen.add(m.buzz_merchant_id);
    return true;
  });
}

module.exports = { ensureMerchantImGroup, uniquePendingShops, requestGroup, NativeImGroupError };
