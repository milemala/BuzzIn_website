"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { queryBubbleGroupActivity } = require("../lib/bubble-group-activity");

function options(ids) {
  return {
    buzz_env: "prod", date_from: "2026-12-15", date_to: "2026-12-21",
    client: {
      async postJSON(path, body) {
        assert.equal(path, "/nows/list");
        assert.equal(body.expired, 0);
        return { list: ids.map((group_id, i) => ({ now_id: String(i), group_id })) };
      },
    },
  };
}

test("正式只查自研群，同群不重复计数，未知群标记为未统计", async () => {
  const result = await queryBubbleGroupActivity({
    ...options(["g_1", "g_1", "g_2", "@TG_legacy", ""]),
    async readImActivity(ids, range, env) {
      assert.deepEqual(ids, ["g_1", "g_2"]);
      assert.equal(env, "prod");
      assert.equal(range.start_ts * 1000, Date.parse("2026-12-14T16:00:00Z"));
      assert.equal(range.end_ts * 1000, Date.parse("2026-12-21T16:00:00Z"));
      return [
        { group_id: "g_1", owner_id: "o", member_count: 2,
          joiners: [{ user_id: "u", join_time: range.start_ts }],
          speakers: [{ user_id: "u", message_count: 40, last_speak_time: range.end_ts - 1 }] },
        { group_id: "g_2", owner_id: "o", member_count: 1, joiners: [], speakers: [] },
      ];
    },
  });
  assert.deepEqual(result.summary, {
    bubbles_total: 3, bubbles_scanned: 2, bubbles_skipped: 1, bubbles_with_join: 1,
    bubbles_with_speak: 1, join_user_count: 1, speak_user_count: 1, rows_returned: 1,
  });
  assert.equal(result.items[0].joiners[0].join_date, "2026-12-15");
  assert.equal(result.items[0].speakers[0].last_speak_date, "2026-12-21");
  assert.equal(result.items[0].speakers[0].message_count, 40);
});

test("无群、全部未读到、读取成功但无互动三种状态分开", async () => {
  const empty = await queryBubbleGroupActivity(options([]));
  assert.equal(empty.summary.bubbles_total, 0);
  await assert.rejects(queryBubbleGroupActivity({
    ...options(["g_missing"]), readImActivity: async () => [],
  }), /未能读取任何群聊/);
  const result = await queryBubbleGroupActivity({
    ...options(["g_empty"]), only_active: false,
    readImActivity: async () => [{ group_id: "g_empty", member_count: 1, joiners: [], speakers: [] }],
  });
  assert.equal(result.summary.bubbles_scanned, 1);
  assert.equal(result.items[0].speak_count, 0);
});

test("抓取范围只传入当前环境已入库的群", async () => {
  await queryBubbleGroupActivity({
    ...options(["g_1", "g_2"]), scope: "crawled",
    db: { prepare: () => ({ all: ({env}) => env === "prod" ? [{ buzz_id: "1" }] : [] }) },
    readImActivity: async ids => {
      assert.deepEqual(ids, ["g_2"]);
      return [{ group_id: "g_2", joiners: [], speakers: [] }];
    },
  });
});

test("同机查询仅限正式环境，非法输入在读取连接配置前就失败", async () => {
  const { readImActivity } = require("../lib/zup-im-activity");
  const keys = ["ZUP_IM_STATS_PROD_URL", "ZUP_IM_STATS_TEST_URL", "ZUP_IM_STATS_LOCAL_READONLY"];
  const saved = keys.map(k => process.env[k]);
  try {
    for (const k of keys) delete process.env[k];
    process.env.ZUP_IM_STATS_LOCAL_READONLY = "1";
    const range = { start_ts: 1, end_ts: 2 };
    await assert.rejects(readImActivity(["g_test"], range, "test"), /ZUP_IM_STATS_TEST_URL/);
    await assert.rejects(readImActivity(["invalid"], range, "prod"), /只读统计进程失败/);
  } finally {
    keys.forEach((k,i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
  }
});
