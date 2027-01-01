"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  openDatabase, getEventsPayload, applyEventClassification, patchReviewDecision,
  listEventsEligibleForImport, applyEventPoiSelection, syncEventMerchantByPoi,
} = require("./review-db");
const { buildImportRecord } = require("./event-import-ready");
const { backfillPoiAddressCacheFromApproved } = require("./poi-address-cache");
const { applyReviewPolicy, saveManualClassification, candidateRouting, workbenchFilterSql } = require("./event-review-policy");
function fixture(t) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const insert = db.prepare(`INSERT INTO events(event_uid,source_id,source,title,city,location,classification_source,
    suggested,category,score,review_reason,start_date,end_date,updated_at)
    VALUES(?,?,?,?,'北京','朝阳区酒仙桥路2号A楼',?,?, '其他',28,'旧理由','2099-10-10 18:00:00',?,'t')`);
  for(const [uid,src,cls,end] of [
    ["hold","motion","agent"],["filter","douban","filtered"],["blocked","xiaohongshu","agent"],
    ["old","douban","filtered","2020-01-01"],["open","motianlun","filtered",null],
    ["yes","douban","filtered"],["no","douban","filtered"],["manual","douban","filtered"],
    ["receipt","douban","filtered"],["good","motianlun","agent"],
  ]) insert.run(uid,uid,src,uid,cls,uid === "good" ? 1 : 0,end === undefined ? "2099-10-10 20:00:00" : end);
  for (const [uid,status] of [["yes","approved"],["no","rejected"],["manual","pending"]]) patchReviewDecision(db,uid,status);
  db.prepare("INSERT INTO buzz_imports(entity_kind,entity_uid,buzz_env,buzz_id) VALUES ('event','receipt','prod','abc')").run();
  return db;
}
test("保持原判和人工状态；仅未处理活动切换到人工审核，不增加可推送记录", t => {
  const db=fixture(t);
  const before = db.prepare("SELECT * FROM events ORDER BY event_uid").all();
  const payload=applyReviewPolicy(db,getEventsPayload(db),true);
  const opened=payload.events.filter(ev => ev.auto_hold_paused);
  assert.deepEqual(opened.map(ev=>ev.event_uid).sort(),["blocked","filter","open"]);
  assert.ok(opened.every(ev=>ev.review_status==="pending" && ev.suggested && ev.auto_hold_original.reason==="旧理由"));
  assert.equal(opened.find(ev=>ev.event_uid==="open").review_time_unconfirmed,true);
  assert.equal(listEventsEligibleForImport(db).length,0);
  assert.equal(applyReviewPolicy(db,getEventsPayload(db),false).events.filter(ev=>ev.auto_hold_paused).length,0);
  assert.deepEqual(db.prepare("SELECT * FROM events ORDER BY event_uid").all(),before);
});
test("临时放行检查结束时刻：上海日期保留到午夜，过期不恢复", t => {
  const db=fixture(t);
  const ev=getEventsPayload(db).events.find(e=>e.event_uid==="filter");
  for (const [end,expect] of [["2030-01-01",true],["2030-01-01 09:20:00",false],["2030-01-01T01:20:00Z",false],["2030-01-01 11:00:00",true]]) {
    const p=applyReviewPolicy(db,{events:[{...ev,endDate:end}]},true,Date.parse("2030-01-01T10:00:00+08:00"));
    assert.equal(Boolean(p.events[0].auto_hold_paused),expect);
  }
});
test("保留审核页手动挡下和过滤，失败回滚", t => {
  const db=fixture(t);
  const edit=()=>applyEventClassification(db,"blocked",{category:"其他",suggested:false,filtered:true,reason:"手动核实"});
  assert.throws(()=>saveManualClassification(db,"blocked",()=>{ edit(); throw Error("failure"); }));
  assert.equal(db.prepare("SELECT classification_source FROM events WHERE event_uid='blocked'").get().classification_source,"agent");
  saveManualClassification(db,"blocked",edit);
  const row=applyReviewPolicy(db,getEventsPayload(db),true).events.find(ev=>ev.event_uid==="blocked");
  assert.ok(!row.auto_hold_paused);
  assert.equal(row.classification_source,"filtered");
  assert.equal(row.reviewReason,"手动核实");
});
test("原过滤项同样需补时间、介绍和 POI，未解除硬性门槛", t => {
  const db=fixture(t);
  const list=paused=>db.prepare(`SELECT e.event_uid FROM events e WHERE ${workbenchFilterSql(paused)} ORDER BY e.event_uid`).all().map(r=>r.event_uid);
  assert.deepEqual(list(true).filter(uid=>!list(false).includes(uid)),["filter","open"]);
  const m={source:"motianlun",classification_source:"filtered",suggested:0};
  assert.equal(candidateRouting(m,true).skipSoftFilter,false);
  assert.equal(candidateRouting(m,true).needsPoiReview,true);
  assert.equal(candidateRouting(m,false).skipSoftFilter,true);
});
test("近似 POI 显示依据，不自动挂商户，不学入精确映射，手选可覆盖", async t => {
  const db=fixture(t);
  const poi={poi_id:"a1",title:"街区入口",address:"酒仙桥路2号",latitude:39.9,longitude:116.4};
  assert.throws(()=>applyEventPoiSelection(db,"filter",poi,{matchSource:"agent_anchor"}));
  const ev=applyEventPoiSelection(db,"filter",poi,{matchSource:"agent_anchor",agentReason:"【近似定位·楼宇】同楼入口"});
  assert.equal(ev.poi_match_source,"agent_anchor");
  assert.ok(ev.poi_agent_reason.includes("同楼入口"));
  assert.ok(!ev.poi_doubtful);
  assert.equal(ev.location,"朝阳区酒仙桥路2号A楼");
  assert.equal((await syncEventMerchantByPoi(db,"filter")).now_merchant_id,"");
  assert.ok(!buildImportRecord(ev,{findMerchantIdByPoi:()=>"fake"}).now_merchant_id);
  patchReviewDecision(db,"filter","approved");
  assert.equal(backfillPoiAddressCacheFromApproved(db).total,0);
  const exact=applyEventPoiSelection(db,"filter",{...poi,poi_id:"b2"},{matchSource:"manual"});
  assert.equal(exact.poi_agent_reason,"");
  assert.equal(backfillPoiAddressCacheFromApproved(db).total,1);
});
test("共享近似锚点遇到同名活动只留待核，不写拒绝决定", t => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const {execFileSync} = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zup-cli-anchor-test-"));
  const file = path.join(dir,"isolated.db");
  const input = path.join(dir,"synthetic.json");
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const db = openDatabase(file);
  try {
    const insert = db.prepare(`INSERT INTO events(event_uid,source_id,source,title,city,location,classification_source,
      suggested,category,score,review_reason,start_date,end_date,updated_at)
      VALUES(?,?,'douban','本地样例音乐会','测试城',?,'agent',0,'其他',28,'自动原判','2099-10-10 18:00:00','2099-10-10 20:00:00','t')`);
    for(const id of ["1","2","3"]) insert.run("douban:"+id,id,"同一商场"+id+"层");
  } finally {db.close();}
  const anchor = {action:"match",poi_id:"01",poi_match_source:"agent_anchor",poi_title:"测试园区",
    poi_address:"同一栋A楼",latitude:28,longitude:111,reason:"【近似定位·同楼】原地址同楼"};
  fs.writeFileSync(input,JSON.stringify({decisions:[
    {...anchor,event_uids:["douban:1","douban:2"]},
    {...anchor,poi_match_source:"agent",event_uids:["douban:3"]},
  ]}));
  const output = execFileSync(process.execPath,[
    path.resolve(__dirname,"../scripts/apply-event-poi-decisions.js"),"--file="+input,"--db="+file,
  ],{encoding:"utf8",cwd:dir});
  assert.match(output,/跳过 2/);
  const result = openDatabase(file);
  try {
    assert.equal(result.prepare("SELECT count(*) n FROM events WHERE location_poi_id='01'").get().n,1);
    assert.equal(result.prepare("SELECT count(*) n FROM review_decisions").get().n,0);
  } finally {result.close();}
});
test("approved auto hold exposes provenance only; pause off, manual classification and stored decisions survive", t => {
  const db = fixture(t);
  const rawBefore = db.prepare("SELECT classification_source,suggested,score,review_reason FROM events WHERE event_uid='yes'").get();
  const beforeDecisions = db.prepare("SELECT * FROM review_decisions ORDER BY event_uid").all();
  const normal = (paused) => applyReviewPolicy(db,getEventsPayload(db),paused).events.find(row=>row.event_uid==="yes");
  const off=normal(false), on=normal(true);
  assert.equal(off.classification_source,"filtered");
  assert.equal(off.auto_classification_hold,undefined);
  assert.equal(on.classification_source,"filtered");
  assert.equal(on.suggested,false);
  assert.equal(on.auto_classification_hold,true);
  assert.equal(on.auto_hold_paused,undefined);
  assert.deepEqual(db.prepare("SELECT * FROM review_decisions ORDER BY event_uid").all(),beforeDecisions);
  assert.deepEqual(db.prepare("SELECT classification_source,suggested,score,review_reason FROM events WHERE event_uid='yes'").get(),rawBefore);
  const updated=saveManualClassification(db,"yes",()=>applyEventClassification(db,"yes",{category:"其他",suggested:false,filtered:true,reason:"明确人工分类"}));
  assert.equal(updated.auto_classification_hold,false);
  assert.equal(normal(true).auto_classification_hold,undefined);
  assert.equal(normal(true).review_status,"approved");
});
