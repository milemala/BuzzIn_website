#!/usr/bin/env node
"use strict";

// Seed fresh handoff files only. Never copy a historic UID list, decision, image,
// DB, receipt or credential, and never open a connection from this initializer.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function initialize(lane) {
  if (!["douban", "xhs-mtl"].includes(lane)) throw new Error("lane: douban | xhs-mtl");
  const base = path.resolve(__dirname, "../data/crawl-runs/20261216-review-template", lane);
  const files = ["asset.cjs", "pipeline.cjs", "transfer.cjs", "verify.cjs"];
  if (lane === "xhs-mtl") files.push("source-policy.cjs", "batchqa.cjs");
  const contents = files.map(file => {
    const source = path.join(base, file);
    if (!fs.lstatSync(source).isFile()) throw new Error("Unsafe template file " + file);
    const code = fs.readFileSync(source, "utf8");
    if (["pipeline.cjs", "transfer.cjs", "batchqa.cjs"].includes(file)
        && (!code.includes("candidateRouting") || !code.includes("needsPoiReview"))) {
      throw new Error("Legacy handoff, missing review policy: " + file);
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
