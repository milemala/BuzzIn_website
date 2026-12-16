"use strict";
const assert = require("node:assert/strict");
const { ensureMerchantImGroup, uniquePendingShops } = require("./zup-merchant-im");
const { publishOptionsFromSchedule } = require("./merchant-bubble-daily");

(async () => {
  const first = { merchant_uid: "a", buzz_merchant_id: "101", buzz_group_id: "@TGS#old" };
  const alias = { ...first, merchant_uid: "b" };
  const other = { ...first, merchant_uid: "c", buzz_merchant_id: "102" };
  const rows = [first, alias, other];
  assert.deepEqual(uniquePendingShops(rows, new Set()), [first, other]);
  assert.deepEqual(uniquePendingShops(rows, new Set(["b"])), [other]);
  const keys = [];
  const group = { group_id: "g_abc", status: "ACTIVE", owner_id: "42" };
  const im = async (id, body) => {
    if (!id) {
      assert.equal(body.owner_id, "42");
      assert.equal(body.auto_dissolve_enabled, false);
      keys.push(body.request_key);
    } else assert.equal(id, group.group_id);
    return group;
  };
  for (const m of rows) assert.equal((await ensureMerchantImGroup(m, "42", "示例店", im)).id, group.group_id);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2]);
  const saved = { ...first, buzz_group_id: group.group_id };
  assert.equal((await ensureMerchantImGroup(saved, "42", "示例店", im)).created, false);
  await assert.rejects(ensureMerchantImGroup(saved, "43", "示例店", im), /群主/);
  await assert.rejects(ensureMerchantImGroup(saved, "42", "示例店", async () => ({...group,status:"DISSOLVED"})), /状态/);
  await assert.rejects(ensureMerchantImGroup(saved, "42", "示例店", async () => {throw Error("timeout");}), /timeout/);
  assert.equal(keys.length, 3);
  const mode = (buzz_env, group_mode) => publishOptionsFromSchedule({buzz_env,group_mode}, ["a"]).useZupIm;
  assert.equal(mode("prod", "use_merchant"), true);
  assert.equal(mode("prod", "create_new"), false);
  assert.equal(mode("test", "use_merchant"), false);
  console.log("Zup merchant IM checks passed");
})().catch(e => { console.error(e); process.exitCode = 1; });
