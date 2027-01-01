#!/usr/bin/env node
"use strict";

// Seed fresh handoff files only. Never copy a historic UID list, decision, image,
// DB, receipt or credential, and never open a connection from this initializer.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { checkPoiRecheck } = require("../lib/event-poi-recheck");

// The private templates are not in git. Attach the same check to both lanes at
// initialization, including transfer.cjs which runs remotely via node -e.
const recheckHooks = {
  "pipeline.cjs": {
    after: "if(route.needsPoiReview)assert(poi?.reason?.trim()&&['match','reject'].includes(poi.action),'POI decision missing');",
    check: "if(route.needsPoiReview) checkPoiRecheck(poi.action==='match', poi.doubtful, poi.reason);",
  },
  "batchqa.cjs": {
    after: "if(!why&&route.needsPoiReview&&pois[k.uid]?.action!=='match'&&!complete)why='pending-poi';",
    check: "if(!why&&route.needsPoiReview) checkPoiRecheck(pois[k.uid].action==='match', pois[k.uid].doubtful, pois[k.uid].reason);",
  },
  "transfer.cjs": {
    after: "if(route.needsPoiReview)assert(ev.poi_agent_reason?.trim(),'POI decision missing');",
    check: "if(route.needsPoiReview) checkPoiRecheck(ev.location_poi_id, ev.poi_agent_doubtful, ev.poi_agent_reason);",
  },
};

function initialize(lane) {
  if (!["douban", "xhs-mtl"].includes(lane)) throw new Error("lane: douban | xhs-mtl");
  const base = path.resolve(__dirname, "../data/crawl-runs/20261216-review-template", lane);
  const files = ["asset.cjs", "pipeline.cjs", "transfer.cjs", "verify.cjs"];
  if (lane === "xhs-mtl") files.push("source-policy.cjs", "batchqa.cjs");
  const contents = files.map(file => {
    const source = path.join(base, file);
    if (!fs.lstatSync(source).isFile()) throw new Error("Unsafe template file " + file);
    let code = fs.readFileSync(source, "utf8");
    const hook = recheckHooks[file];
    if (hook) {
      if (!code.includes("candidateRouting") || code.split(hook.after).length !== 2) {
        throw new Error("Check POI review integration in template: " + file);
      }
      code = code.replace(hook.after, hook.after + "\n    " + hook.check)
        + "\n" + checkPoiRecheck.toString() + "\n";
    }
    return {file, code};
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zup-review-" + lane + "-"));
  fs.mkdirSync(path.join(dir, "assets"), {mode: 0o700});
  for (const {file, code} of contents) {
    fs.writeFileSync(path.join(dir, file), code, {flag: "wx", mode: 0o600});
  }
  return dir;
}
if (require.main === module) console.log(initialize(process.argv[2]));
module.exports = initialize;
