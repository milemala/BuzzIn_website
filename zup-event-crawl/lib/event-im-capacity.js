"use strict";

// Only a confirmed owner quota rejection may reach this check. Never infer
// that IM didn't create a group from an HTTP timeout or from a stale replica.
async function noCreatedGroup(key, owner, since) {
  if (process.env.ZUP_IM_STATS_LOCAL_READONLY !== "1" ||
      !/^[a-f0-9]{64}$/.test(key) || !owner || !Number.isSafeInteger(since)) return false;
  let db;
  try {
    const env = require("node:util").parseEnv(require("node:fs").readFileSync("/opt/im-system/.env.prod","utf8"));
    const url = new URL(env.MYSQL_JDBC_URL.replace(/^jdbc:/,""));
    if (url.protocol !== "mysql:" || !env.MYSQL_USER || !env.MYSQL_PASSWORD) return false;
    db = await require("mysql2/promise").createConnection({
      host:url.hostname,port:Number(url.port)||3306,database:decodeURIComponent(url.pathname.slice(1)),
      user:env.MYSQL_USER,password:env.MYSQL_PASSWORD,timezone:"Z",connectTimeout:5000,multipleStatements:false,
    });
    await db.query("SET SESSION TRANSACTION READ ONLY");
    await db.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const [[proof]] = await db.execute({timeout:5000,sql:`SELECT
      @@global.read_only AS replica, @@session.transaction_read_only AS ro,
      EXISTS(SELECT 1 FROM im_command_dedup WHERE command_type='CREATE_GROUP' AND created_at<?) AS history,
      EXISTS(SELECT 1 FROM im_command_dedup WHERE command_type='CREATE_GROUP' AND request_key=?) AS used_key,
      (SELECT COUNT(*) FROM im_groups WHERE owner_id=? AND status='ACTIVE') AS owned`},
      [new Date(since),key,owner]);
    await db.rollback();
    return Number(proof.replica)===0 && Number(proof.ro)===1 && Number(proof.history)===1 &&
      Number(proof.used_key)===0 && Number(proof.owned)>=500;
  } catch {
    return false;
  } finally {
    db?.destroy();
  }
}

module.exports = { noCreatedGroup };
