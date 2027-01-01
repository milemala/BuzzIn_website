"use strict";

// This policy only changes review routing, not publication or stored classifications.
// It is also consumed by source preflight, workbench exports and the reviewer.
const { pauseAutomaticHolds } = require("./event-review-policy.json");
if (typeof pauseAutomaticHolds !== "boolean") throw new Error("pauseAutomaticHolds must be boolean");
const manualKey = "event_manual_classification:";
const sources = new Set(["douban", "xiaohongshu", "motianlun"]);
function automaticHold(row) {
  if (!sources.has(row.source)) return false;
  return row.classification_source === "filtered" ||
    (row.classification_source === "agent" && (row.suggested === false || row.suggested === 0));
}

// Only for source-specific suppression AFTER scope, expiry, original-poster and dedup checks.
// Never use the pass to drop time/body/POI tasks, including for deliberately retained rejects.
function candidateRouting(row, paused = pauseAutomaticHolds) {
  const released = paused && automaticHold(row);
  return {
    skipSoftFilter: !paused && row.source === "motianlun" && row.classification_source === "filtered",
    needsPoiReview: released || row.suggested === true || row.suggested === 1,
    auto_hold_paused: released,
  };
}

// 'e' is the events alias. A manual decision (including pending), explicit manual
// classification, or import history in either environment wins over automated defaults.
const unreviewedSql = `
  e.source IN ('douban','xiaohongshu','motianlun')
  AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.event_uid=e.event_uid)
  AND NOT EXISTS (SELECT 1 FROM buzz_imports b WHERE b.entity_kind='event' AND b.entity_uid=e.event_uid)
  AND NOT EXISTS (SELECT 1 FROM app_meta m WHERE m.key='${manualKey}' || e.event_uid)
  AND coalesce(e.buzz_now_id,'')='' AND coalesce(e.buzz_group_id,'')=''
  AND coalesce(e.imported_at,'')='' AND coalesce(e.import_status,'')!='imported'
`;
function workbenchFilterSql(paused = pauseAutomaticHolds) {
  const normal = "COALESCE(e.classification_source, '') != 'filtered'";
  if (!paused) return normal;
  return `(${normal} OR (${unreviewedSql} AND COALESCE(
    julianday(CASE WHEN length(trim(coalesce(nullif(e.end_date,''),e.original_end_date))) = 10
      THEN coalesce(nullif(e.end_date,''),e.original_end_date) || ' 23:59:59.999'
      ELSE coalesce(nullif(e.end_date,''),e.original_end_date) END)
      >= julianday('now','+8 hours'), 1)))`;
}
function endTime(event) {
  let raw = String(event.endDate || event.filteredEndDate || event.original_expired_at || "").trim();
  if (!raw) return null;
  if (/^\d{4}-\d\d-\d\d$/.test(raw)) raw += "T23:59:59.999";
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) raw += "+08:00";
  const end = Date.parse(raw.replace(" ", "T"));
  return Number.isFinite(end) ? end : null;
}
function applyReviewPolicy(db, payload, paused = pauseAutomaticHolds, now = Date.now()) {
  payload.pauseAutomaticHolds = paused;
  if (!paused) return payload;
  const eligible = new Set(db.prepare(`
    SELECT e.event_uid FROM events e
    WHERE (e.classification_source='filtered' OR (e.classification_source='agent' AND e.suggested=0))
      AND ${unreviewedSql}
  `).all().map(r => r.event_uid));
  const manuallyClassified = new Set(db.prepare(
    "SELECT key FROM app_meta WHERE substr(key,1,?)=?"
  ).all(manualKey.length,manualKey).map(row => row.key.slice(manualKey.length)));
  for (const event of payload.events) {
    // Only transmit provenance, not another decision or publishing permission.
    if (automaticHold(event) && !manuallyClassified.has(event.event_uid)) event.auto_classification_hold = true;
    if (!eligible.has(event.event_uid) || !automaticHold(event) || event.review_status !== "pending") continue;
    const end = endTime(event);
    if (end !== null && end < now) continue;
    // No known end: review, but never imply a verified open session or supply a fallback date.
    event.auto_hold_paused = true;
    event.auto_hold_original = {
      classification_source: event.classification_source, suggested: event.suggested,
      score: event.score, reason: event.reviewReason,
    };
    event.classification_source = "agent";
    event.suggested = true;
    event.review_time_unconfirmed = !event.endDate || end === null || !event.startDate;
    if (event.review_time_unconfirmed) event.import_ready = false;
  }
  return payload;
}

// The edit endpoint already saves 'agent'/'filtered'. Record its provenance separately
// so the pause cannot reverse the reviewer's own new decisions on reload.
function saveManualClassification(db, uid, save) {
  db.exec("SAVEPOINT manual_event_classification");
  try {
    const updated = save();
    db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)").run(manualKey + uid, updated.updated_at);
    db.exec("RELEASE manual_event_classification");
    return { ...updated, auto_classification_hold: false, auto_hold_paused: false, auto_hold_original: null, review_time_unconfirmed: false };
  } catch (error) {
    db.exec("ROLLBACK TO manual_event_classification; RELEASE manual_event_classification");
    throw error;
  }
}
module.exports = { pauseAutomaticHolds, candidateRouting, workbenchFilterSql, applyReviewPolicy, saveManualClassification };
