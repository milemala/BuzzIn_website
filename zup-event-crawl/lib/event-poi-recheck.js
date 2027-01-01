"use strict";

// Embedded in the local preparation and remote transfer scripts. Keep self-contained.
// The agent chooses the POI. This only checks the explanation for unresolved rows.
function checkPoiRecheck(matched, doubtful, reason) {
  if (matched && !doubtful) return;
  const evidence = String(reason || "").match(/【复核】([^【]+)【待确认】([^【]+)/u);
  if (!evidence?.[1].trim() || !evidence[2].trim()) {
    throw new Error("POI 需二次复核。核对原帖、坐标和同址候选，能导航则匹配；仍无法判断时写【复核】查过的依据【待确认】具体冲突或缺失信息");
  }
}

module.exports = { checkPoiRecheck };
