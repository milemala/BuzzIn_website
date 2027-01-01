"use strict";
const {createHash}=require("node:crypto");

function text(value) {
  return String(value || "").normalize("NFKC").trim().toLocaleLowerCase("zh-CN").replace(/\s+/gu,"");
}
// Only expand a search to known alternate listings at the same venue.
// Preserve ticket types, show names, city names and version numbers.
function listingKey(title) {
  const raw = text(title);
  const key = raw.replace(/^\d{1,2}月\d{1,2}日/u,"").replace(/\(不选座\)/gu,"")
    .replace(/[\p{P}丨|]/gu,"");
  return key.length >= 8 ? key : raw;
}
function dedupError(message) {
  return Object.assign(new Error(message), { code:"EVENT_DEDUP" });
}
function time(value) {
  const s=String(value||"").trim().replace(" ","T");
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?$/i.test(s)) return null;
  const ts=Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(s)?s:s+"+08:00");
  return Number.isFinite(ts)?ts:null;
}
function coordinate(p, key) {
  const v=p[key];return v===null||v===undefined||v===""?null:(Number.isFinite(Number(v))?Number(v):null);
}
function clearlyFar(a,b) {
  const va=coordinate(a,"location_latitude"), vb=coordinate(b,"location_latitude");
  const xa=coordinate(a,"location_longitude"), xb=coordinate(b,"location_longitude");
  if ([va,vb,xa,xb].includes(null)||[va,vb].some(v=>Math.abs(v)>90)||[xa,xb].some(v=>Math.abs(v)>180)) return false;
  const dy=(va-vb)*111;const dx=(xa-xb)*111*Math.cos((va+vb)*Math.PI/360);
  return Math.hypot(dx,dy)>0.5; // km; do not classify different subplaces of one complex as distinct.
}
function sessionRelation(record, existing, { anchored=false, now=Date.now() }={}) {
  if (!text(existing.now_title)||text(record.now_title)!==text(existing.now_title)) return "distinct";
  const begin=time(record.start_at), end=time(record.expired_at), priorBegin=time(existing.start_at), priorEnd=time(existing.expired_at);
  const dated=[begin,end,priorBegin,priorEnd].every(x=>x!==null) && begin<end && priorBegin<priorEnd;
  // A recurring series may keep its original start when the old run has ended.
  // Hidden status alone and missing or malformed dates never prove expiration.
  if (dated && priorEnd <= now && end > now) return "distinct";
  if (dated && (end<=priorBegin || priorEnd<=begin)) return "distinct";
  const a=text(record.location_poi_id),b=text(existing.location_poi_id);
  const address=text(record.location_address),priorAddress=text(existing.location_address);
  const sameName=text(record.location_name)&&text(record.location_name)===text(existing.location_name);
  const sameAddress=address&&priorAddress&&address===priorAddress;
  const addressConflict=address&&priorAddress&&!sameAddress;
  if (dated && begin===priorBegin && end===priorEnd && a && a===b && !addressConflict &&
      (anchored ? sameAddress && sameName : sameAddress || sameName)) return "exact";
  if (a && b && a!==b && address && priorAddress && address!==priorAddress && clearlyFar(record,existing)) return "distinct";
  return "ambiguous";
}
function sessionGuardKey(record) {
  const parts=[text(record.now_title),text(record.location_poi_id),time(record.start_at),time(record.expired_at)];
  if (parts.some(x=>x===null||x==="") || parts[2]>=parts[3]) throw new Error("活动场次时间或地点需要核实");
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
module.exports={sessionGuardKey,sessionRelation,text,listingKey,dedupError,time};
