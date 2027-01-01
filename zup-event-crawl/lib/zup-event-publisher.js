"use strict";

function productionEventPublishMode(env = process.env) {
  const raw = String(env.ZUP_EVENT_PROD_PUBLISH_MODE || "").trim().toLowerCase();
  return !raw || raw === "pool" ? "pool" : raw === "fixed" ? "fixed" : "selected";
}

function eventPublisherOverride(event, receipt) {
  const saved = String(receipt?.publish_user_id || "").trim();
  if (!saved) return "";
  const seenNative = String(receipt?.buzz_group_id || "").startsWith("g_") || Boolean(receipt?.buzz_id);
  // Legacy rows and older prep calls copied the test publisher into both columns.
  // It is not a production choice unless backed by a receipt or a distinct setting.
  return seenNative || saved !== String(event?.publish_user_id || "").trim() ? saved : "";
}

function selectProductionEventPublisher({ requested, pinned, override, pool, env = process.env }) {
  const typed = String(requested || "").trim();
  const stored = String(override || "").trim();
  const locked = String(pinned || "").trim();
  if (locked && typed && locked !== typed) {
    throw new Error("原活动群发布者与本次不一致，请先核实原群");
  }
  if (locked || typed || stored) return locked || typed || stored;
  const mode = productionEventPublishMode(env);
  if (mode === "pool") {
    const account = String((pool?.currentNativeUserId ? pool.currentNativeUserId() : pool?.currentUserId()) || "").trim();
    if (account) return account;
    throw new Error("正式发布账号池未配置，请明确选择一个正式发布账号");
  }
  if (mode === "fixed") {
    const account = String(env.ZUP_EVENT_PROD_FIXED_PUBLISHER_ID || "").trim();
    if (account) return account;
    throw new Error("固定正式发布账号未配置，请明确选择一个正式发布账号");
  }
  throw new Error("请填写正式 Zup 发布账号；不会自动沿用旧腾讯或测试账号");
}

async function verifyProductionEventPublisher(client, id) {
  // Query by canonical Zup user id. Never fall back to nickname, phone or a
  // fuzzy first result from the response.
  const res = await client.listUsers({ user_id:id, page:1, size:10 });
  if (!res?.list?.some(row => String(row.user_id || "").trim() === id)) {
    throw new Error("正式发布账号不存在。请核对正式 Zup 用户 ID，不要填旧腾讯或测试账号");
  }
}

module.exports = { eventPublisherOverride, productionEventPublishMode, selectProductionEventPublisher, verifyProductionEventPublisher };
