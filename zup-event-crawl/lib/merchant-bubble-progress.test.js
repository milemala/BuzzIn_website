"use strict";
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { delivery, transaction, retryLocal } = require("./merchant-bubble-progress");

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zup-bubble-test-"));
  const file = path.join(dir, "test.db");
  const db = new DatabaseSync(file);
  const other = new DatabaseSync(file);
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=10; CREATE TABLE app_meta(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE receipt(id TEXT PRIMARY KEY)");
    const item = delivery(db, "2026-12-16", "shop");
    other.exec("BEGIN IMMEDIATE");
    setTimeout(() => other.exec("ROLLBACK"), 65);
    assert.equal(await item.claim(), "");
    await assert.rejects(item.claim(), /尚未核实/);
    let attempts = 0;
    const write = () => { attempts++; db.exec("INSERT INTO receipt VALUES ('now')"); };
    await assert.rejects(transaction(db, () => {write();throw Error("fail");}), /fail/);
    assert.equal(db.prepare("SELECT count(*) n FROM receipt").get().n, 0);
    other.exec("BEGIN IMMEDIATE");
    setTimeout(() => other.exec("ROLLBACK"), 60);
    await item.commit("now",write);
    assert.equal(attempts,2);
    assert.equal(await item.claim(),"now");
    assert.equal(await delivery(db, "2026-12-17", "shop").claim(),"");
    let calls = 0;
    await assert.rejects(retryLocal(() => {calls++;throw Error("offline");}), /offline/);
    assert.equal(calls,1);
    console.log("SQLite lock, receipt, duplicate and rollback checks passed");
  } finally {
    other.close();db.close();fs.rmSync(dir,{recursive:true});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
