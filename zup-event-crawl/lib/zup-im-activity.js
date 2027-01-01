"use strict";

const { execFile } = require("node:child_process");

// Opt-in for the colocated production host. No DB URL in the server environment.
// The child accepts group IDs and a date interval only, never SQL or a target host.
function readLocalProduction(ids, range) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error("自研 IM 只读统计进程失败，请检查服务端配置"));
    const child = execFile(process.execPath, [__filename], {
      env: {}, timeout: 40000, maxBuffer: 32 * 1024 * 1024,
    }, (error, stdout) => {
      if (error) return fail();
      try {
        const result = JSON.parse(stdout);
        if (!Array.isArray(result)) return fail();
        resolve(result);
      } catch { fail(); }
    });
    child.stdin.on("error", fail);
    child.stdin.end(JSON.stringify({ ids, start_ts: range.start_ts, end_ts: range.end_ts }));
  });
}

async function runWorker() {
  const fs = require("node:fs");
  const { ids, start_ts, end_ts } = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!Array.isArray(ids) || !ids.length || ids.length > 8000 ||
      !ids.every(id => typeof id === "string" && /^g_[a-zA-Z0-9_-]{1,62}$/.test(id)) ||
      !Number.isSafeInteger(start_ts) || !Number.isSafeInteger(end_ts) || start_ts >= end_ts) {
    throw new Error("无效的统计参数");
  }
  const env = require("node:util").parseEnv(fs.readFileSync("/opt/im-system/.env.prod", "utf8"));
  const url = new URL(env.MYSQL_JDBC_URL.replace(/^jdbc:/, ""));
  if (url.protocol !== "mysql:" || !url.pathname.slice(1) || !env.MYSQL_USER || !env.MYSQL_PASSWORD) {
    throw new Error("缺少 IM 配置");
  }
  const rows = await queryActivity(ids, { start_ts, end_ts }, {
    host: url.hostname, port: Number(url.port) || 3306, database: decodeURIComponent(url.pathname.slice(1)),
    user: env.MYSQL_USER, password: env.MYSQL_PASSWORD,
  });
  process.stdout.write(JSON.stringify(rows));
}

if (require.main === module) {
  runWorker().catch(() => { process.exitCode = 1; });
}

// DATETIME(6) in IM is UTC. Keep the right boundary exclusive down to microseconds.
async function readImActivity(ids, range, env) {
  if (!ids.length) return [];
  const key = env === "prod" ? "ZUP_IM_STATS_PROD_URL" : "ZUP_IM_STATS_TEST_URL";
  const uri = process.env[key];
  if (!uri && env === "prod" && process.env.ZUP_IM_STATS_LOCAL_READONLY === "1") {
    return readLocalProduction(ids, range);
  }
  if (!uri) throw new Error(`当前环境尚未配置自研 IM 只读统计连接（${key}）`);
  return queryActivity(ids, range, { uri });
}

async function queryActivity(ids, range, connection) {
  let db;
  try {
    const mysql = require("mysql2/promise");
    db = await mysql.createConnection({ ...connection, timezone: "Z", connectTimeout: 5000, multipleStatements: false });
    const select = async (sql, params) => {
      const [rows] = await db.query({ sql, timeout: 10000 }, params);
      return rows;
    };
    await db.query("SET SESSION time_zone = '+00:00'");
    await db.query("SET SESSION TRANSACTION READ ONLY");
    await db.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const [state] = await select("SELECT @@session.transaction_read_only AS ro");
    if (Number(state.ro) !== 1) throw new Error("数据库未进入只读模式");
    const groups = await select(`
      SELECT group_id, owner_id, name, member_count FROM im_groups
      WHERE group_id IN (?) AND status = 'ACTIVE'`, [ids]);
    const byId = new Map(groups.map(g => [g.group_id, { ...g, joiners: [], speakers: [] }]));
    const params = [ids, range.start_ts, range.end_ts];
    const joins = await select(`
      SELECT g.group_id, p.user_id, FLOOR(UNIX_TIMESTAMP(p.joined_at)) AS join_time
      FROM im_groups g JOIN im_group_members p ON p.group_id = g.group_id
      WHERE g.group_id IN (?) AND g.status = 'ACTIVE'
        AND p.status = 'ACTIVE' AND p.user_id <> g.owner_id
        AND p.joined_at >= FROM_UNIXTIME(?) AND p.joined_at < FROM_UNIXTIME(?)`, params);
    for (const row of joins) {
      byId.get(row.group_id).joiners.push({ user_id: row.user_id, join_time: Number(row.join_time) });
    }
    const speaks = await select(`
      SELECT g.group_id, m.sender_id AS user_id, COUNT(*) AS message_count,
             FLOOR(UNIX_TIMESTAMP(MAX(m.server_time))) AS last_speak_time
      FROM im_groups g JOIN im_chat_messages m ON m.conversation_id = g.conversation_id
      WHERE g.group_id IN (?) AND g.status = 'ACTIVE'
        AND m.status = 'VISIBLE' AND m.sender_id <> g.owner_id
        AND m.message_type IN ('TEXT','IMAGE','AUDIO','VIDEO','FILE','LOCATION','CUSTOM')
        AND m.server_time >= FROM_UNIXTIME(?) AND m.server_time < FROM_UNIXTIME(?)
      GROUP BY g.group_id, m.sender_id`, params);
    for (const row of speaks) {
      byId.get(row.group_id).speakers.push({
        user_id: row.user_id, message_count: Number(row.message_count), last_speak_time: Number(row.last_speak_time),
      });
    }
    await db.rollback();
    return [...byId.values()];
  } catch (error) {
    // Never send connection details, SQL or account identifiers to the browser.
    const code = /^[A-Z0-9_]+$/.test(error.code) ? `（${error.code}）` : "";
    throw new Error(`自研 IM 统计查询失败${code}，请检查只读连接和表权限`);
  } finally {
    db?.destroy();
  }
}

module.exports = { readImActivity };
