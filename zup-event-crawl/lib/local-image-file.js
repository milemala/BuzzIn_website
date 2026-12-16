"use strict";

const fs = require("fs");
const crypto = require("crypto");

// iCloud can leave non-empty files with no locally allocated blocks. Opening
// these synchronously may wait indefinitely for hydration and stop the crawler.
function isImageLocallyAvailable(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 0 && stat.blocks !== 0;
  } catch {
    return false;
  }
}

function writeImageAtomically(filePath, buffer) {
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(temporary, buffer);
    fs.renameSync(temporary, filePath);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

module.exports = { isImageLocallyAvailable, writeImageAtomically };
