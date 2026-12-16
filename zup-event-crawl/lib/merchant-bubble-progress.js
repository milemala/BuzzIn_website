"use strict";

const { setTimeout: sleep } = require("node:timers/promises");

function locked(error) {
  return [5, 6].includes(error?.errcode & 255) || /database (?:table )?is locked/i.test(error?.message);
}

// Only wrap local, synchronous work. Never replay an IM or Zup request on SQLITE_BUSY.
async function retryLocal(work) {
  for (let attempt = 0; ; attempt++) {
    try {
      return work();
    } catch (error) {
      if (!locked(error) || attempt >= 2) throw error;
      await sleep(150 * (attempt + 1));
    }
  }
}

function transaction(db, work) {
  return retryLocal(() => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  });
}

// One record per formal merchant, overwritten on the next day. If the remote
// result is unknown, require reconciliation instead of blindly posting twice.
function delivery(db, day, shop) {
  const key = "merchant_bubble_delivery_prod_" + shop;
  const get = () => JSON.parse(db.prepare("SELECT value FROM app_meta WHERE key=?").get(key)?.value || "{}");
  const set = data => db.prepare("INSERT INTO app_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(key, JSON.stringify({ day, ...data }));
  return {
    claim() {
      return transaction(db, () => {
        const prior = get();
        if (prior.day === day) {
          if (!prior.now_id) throw new Error("本日发布结果尚未核实，已阻止重复提交");
          return prior.now_id;
        }
        set({ sending: true });
        return "";
      });
    },
    commit(nowId, write) {
      return transaction(db, () => {
        const updated = write();
        set({ now_id: String(nowId) });
        return updated;
      });
    },
  };
}
module.exports = { retryLocal, transaction, delivery, locked };
