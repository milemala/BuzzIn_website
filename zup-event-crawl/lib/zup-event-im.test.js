"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const {createHash} = require("node:crypto");
const {openDatabase, patchReviewDecision} = require("./review-db");
const {getBuzzImport, markEventImportResult} = require("./buzz-import-store");
const {ensureEventImGroup} = require("./zup-event-im");
const {importEventToBuzz, batchImportApprovedEvents} = require("./buzz-now-import");
const oldFetch=global.fetch;
let network=0;
global.fetch=async()=>{network++; throw Error("test forbids network")};
test.after(()=>{global.fetch=oldFetch;assert.equal(network,0);});
function fixture(t) {
  const db=openDatabase(":memory:");t.after(()=>db.close());
  const uid="douban:123456789";
  const insert = db.prepare(`INSERT INTO events(event_uid,source_id,source,title,city,location,classification_source,
    suggested,category,score,review_reason,start_date,end_date,updated_at,publish_user_id,now_type,image,
    location_poi_id,poi_title,poi_address,poi_latitude,poi_longitude,poi_match_source,poi_agent_reason)
    VALUES(?,?,?,'示例活动','测试城','原址三层','agent',1,'其他',98,'测试','2099-10-10 18:00:00','2099-10-10 20:00:00',
      't','42',3,'mock.jpg','sample','原址','原址三层',33,121,'agent_anchor','【近似定位】同楼')`);
  insert.run(uid,'123456789','douban');
  patchReviewDecision(db,uid,'approved');
  const groups=[],posts=[],uploads=[],lookups=[];
  const imRequest=async(id,body)=>{
    groups.push([id,body]);
    return {group_id:'g_demo',status:'ACTIVE',owner_id:'42'};
  };
  const client={async listExactTitleNows(title){lookups.push([title]);return [];},async listUsers({user_id}){return {list:[{user_id}]};},async findNow(...args){lookups.push(args);return "";},async uploadMedia(f){uploads.push(f);return {type:1,url:'demo'};},async createNow(v){posts.push(v);return "n_demo";}};
  const opts={buzz_env:"prod", publish_user_id:"42", client, imRequest};
  return {db,uid,groups,posts,uploads,lookups,client,opts,imRequest,run:(patch={})=>importEventToBuzz(db,uid,{...opts,...patch}),receipt:()=>getBuzzImport(db,"event",uid,"prod")};
}
test("prod: old Tencent ID never reused; event key and owner verified; pass through cover and enrollment, no merchant association",async t=>{
  const x=fixture(t);
  markEventImportResult(x.db,x.uid,{buzz_group_id:"@TGS#old",publish_user_id:"999",import_status:"failed"},"prod");
  const a=await x.run();
  assert.equal(a.ok,true,a.error);
  assert.equal(x.groups[0][0],"");
  assert.equal(x.groups[0][1].request_key,createHash("sha256").update("zup:prod:event:"+x.uid).digest("hex"));
  assert.equal(x.groups[0][1].owner_id,"42");assert.equal(x.groups[1][0],"g_demo");
  assert.equal(x.posts.length,1);assert.equal(x.posts[0].group_id,"g_demo");assert.equal(x.posts[0].user_id,"42");
  assert.equal(x.posts[0].enroll_hidden,1);assert.equal(x.posts[0].now_merchant_id,undefined);
  assert.equal(x.posts[0].now_medias.length,1);
  assert.equal(x.receipt().buzz_group_id,"g_demo");assert.equal(x.receipt().buzz_id,"n_demo");
  assert.equal((await x.run()).skipped,true);assert.equal(x.posts.length,1);assert.equal(x.groups.length,2);
});
test("prod: if owner, group ID, or ACTIVE status disagree fail closed before cover upload",async t=>{
  const x=fixture(t);
  for(const bad of [{owner_id:"99"},{status:"DISSOLVED"},{group_id:'g_bad'}]) {
    const a=await x.run({imRequest:async(id,b)=>id?{...(await x.imRequest(id,b)), ...bad}:x.imRequest(id,b)});
    assert.equal(a.ok,false);assert.match(a.error,/活动群号、状态或群主/);
  }
  const legacy=await x.run({imRequest:async()=>({group_id:"@TGS#wrong"})});
  assert.match(legacy.error,/无效的自研/);assert.equal(x.uploads.length,0);assert.equal(x.posts.length,0);
});
test("prod: IM timeout safely retries same key, failed media upload reuses verified group",async t=>{
  const x=fixture(t);let sent;
  let r=await x.run({imRequest:async(id,body)=>{sent=body;throw Error("timeout");}});
  assert.equal(r.ok,false);assert.match(r.error,/timeout/);
  r=await x.run({client:{...x.client, async uploadMedia(){throw Error("upload failed");}}});
  assert.match(r.error,/upload failed/);assert.equal(x.receipt().buzz_group_id,"g_demo");
  assert.equal(x.groups[0][1].request_key,sent.request_key);
  const a=await x.run();assert.equal(a.ok,true,a.error);
  assert.deepEqual(x.groups.map(([id])=>id),["","g_demo","g_demo"]);assert.equal(x.posts.length,1);
});
test("prod: concurrent request and lost acknowledgement never blindly re-post",async t=>{
  const x=fixture(t);
  const pair=await Promise.all([x.run(),x.run()]);assert.equal(pair.filter(r=>r.ok).length,1);
  assert.equal(x.posts.length,1);assert.equal(x.receipt().import_status,"imported");
  const y=fixture(t);
  const result=await y.run({client:{...y.client,async createNow(p){y.posts.push(p);throw Error("timeout");}}});
  assert.match(result.error,/结果待核/);assert.equal(y.posts.length,1);
  assert.match((await y.run({dedup:false})).error,/阻止重复提交/);assert.equal(y.posts.length,1);
});
test("prod: unapproved, expired, duplicate and manual rejection during upload are blocked",async t=>{
  const x=fixture(t);patchReviewDecision(x.db,x.uid,"pending");
  assert.equal((await x.run()).ok,false);assert.equal(x.groups.length,0);patchReviewDecision(x.db,x.uid,"approved");
  const dup=await x.run({client:{...x.client,async listExactTitleNows(){return [{now_id:"n_other",now_title:"示例活动",
   start_at:"2099-10-10 18:00:00",expired_at:"2099-10-10 20:00:00",location_poi_id:"sample",
   location_name:"原址",location_address:"原址三层"}];}},dedup:false});
  assert.match(dup.error,/同名气泡/);assert.equal(x.groups.length,0);assert.equal(x.receipt().buzz_id,"");
  const rejected=await x.run({client:{...x.client,async uploadMedia(){patchReviewDecision(x.db,x.uid,"rejected");return {};}}});
  assert.equal(rejected.ok,false);assert.match(rejected.error,/审核状态/);assert.equal(x.posts.length,0);
  const y=fixture(t);y.db.prepare("UPDATE events SET end_date='2000-01-01 22:00:00'").run();
  assert.equal((await y.run()).ok,false);assert.equal(y.groups.length,0);
});
test("test environment never calls prod IM and never inherits prod group; batch uses same native route",async t=>{
  const x=fixture(t);
  const a=await x.run({buzz_env:"test",createGroup:false});assert.equal(a.ok,true,a.error);
  assert.equal(x.groups.length,0);assert.equal(x.posts[0].group_id,undefined);assert.equal(x.receipt(),null);
  const b=await batchImportApprovedEvents(x.db,{...x.opts,event_uids:[x.uid],delayMs:0});
  assert.equal(b.ok,1,JSON.stringify(b));assert.equal(x.posts[1].group_id,"g_demo");
  assert.equal(getBuzzImport(x.db,"event",x.uid,"test").buzz_group_id,"");
  assert.equal(x.receipt().buzz_group_id,"g_demo");
});
test("prod: lost create response pins native actor, blocks explicit changes and ignores rotated pool",async t=>{
  const x=fixture(t);
  const first=await x.run({imRequest:async(id,body)=>{x.groups.push([id,body]);throw Error("timeout");}});
  assert.match(first.error,/timeout/);
  assert.equal(x.groups[0][1].owner_id,"42");
  const changed=await x.run({publish_user_id:"43"});
  assert.match(changed.error,/发布者与本次不一致/);
  assert.equal(x.groups.length,1);
  const again=await x.run({publish_user_id:"",poolContext:{currentUserId:()=>"44"}});
  assert.equal(again.ok,true,again.error);
  assert.equal(x.groups[1][1].owner_id,"42");
  assert.equal(x.groups[1][1].request_key,x.groups[0][1].request_key);
  assert.equal(x.posts.length,1);assert.equal(x.posts[0].user_id,"42");
  assert.equal(x.db.prepare("SELECT count(*) n FROM app_meta WHERE key LIKE 'event_im_owner_prod_%'").get().n,0);
});
test("prod: no default from test; configured native pool and fixed mode explicit rules",async t=>{
  const {selectProductionEventPublisher,eventPublisherOverride}=require("./zup-event-publisher");
  assert.equal(eventPublisherOverride({publish_user_id:"legacy"}, {publish_user_id:"legacy"}), "");
  assert.equal(eventPublisherOverride({publish_user_id:"legacy"}, {publish_user_id:"canonical"}), "canonical");
  assert.throws(()=>selectProductionEventPublisher({env:{ZUP_EVENT_PROD_PUBLISH_MODE:"selected"}, pool:{currentUserId:()=>"42"}}),/不会自动沿用/);
  assert.equal(selectProductionEventPublisher({env:{}, pool:{currentUserId:()=>"42"}}),"42");
  assert.equal(selectProductionEventPublisher({env:{ZUP_EVENT_PROD_PUBLISH_MODE:"pool"},pool:{currentUserId:()=>"42"}}),"42");
  assert.equal(selectProductionEventPublisher({env:{ZUP_EVENT_PROD_PUBLISH_MODE:"fixed",ZUP_EVENT_PROD_FIXED_PUBLISHER_ID:"43"}}),"43");
  assert.equal(selectProductionEventPublisher({env:{ZUP_EVENT_PROD_PUBLISH_MODE:"pool"},requested:"typed",pool:{currentUserId:()=>"42"}}),"typed");
  const x=fixture(t);
  x.db.prepare("UPDATE events SET publish_user_id='legacy' WHERE event_uid=?").run(x.uid);
  markEventImportResult(x.db,x.uid,{publish_user_id:"legacy"},"prod");
  const {applyBuzzEnvToEvent}=require("./buzz-import-store"),{getEventByUid}=require("./review-db");
  assert.equal(applyBuzzEnvToEvent(x.db,getEventByUid(x.db,x.uid),"prod").publish_user_override,"");
  assert.equal(applyBuzzEnvToEvent(x.db,getEventByUid(x.db,x.uid),"test").publish_user_id,"legacy");
  const fail=await x.run({publish_user_id:"",poolContext:{currentUserId:()=>""}});
  assert.match(fail.error,/正式发布账号池未配置/);assert.equal(x.groups.length,0);assert.equal(x.posts.length,0);
  const ok=await x.run();assert.equal(ok.ok,true,ok.error);assert.equal(x.posts[0].user_id,"42");
});
test("prod: an unavailable typed identity never falls back to a fuzzy match or auto pool",async t=>{
  const x=fixture(t);
  const request=await x.run({publish_user_id:"legacy",client:{...x.client,async listUsers(args){
    assert.equal(args.user_id,"legacy");
    return {list:[{user_id:"42",phone:"legacy",nickname:"legacy"}]};
  }}});
  assert.match(request.error,/正式发布账号不存在/);assert.equal(x.groups.length,0);assert.equal(x.posts.length,0);
  assert.equal(x.db.prepare("SELECT count(*) n FROM app_meta WHERE key LIKE 'event_im_owner_prod_%'").get().n,0);
});
test("prod: definite first-request missing actor can be selected again, but prior ambiguous attempts still pinned",async t=>{
  const {NativeImGroupError}=require("./zup-merchant-im");
  const missing=()=>{throw new NativeImGroupError("create",404,1101001)};
  const x=fixture(t);
  const attempted=await x.run({imRequest:missing});
  assert.match(attempted.error,/404\/1101001/);
  assert.equal(x.db.prepare("SELECT count(*) n FROM app_meta WHERE key LIKE 'event_im_owner_prod_%'").get().n,0);
  const choice=await x.run({publish_user_id:"43",imRequest:async(id,body)=>{
    if(!id)assert.equal(body.owner_id,"43");
    return {group_id:"g_demo_next",owner_id:"43",status:"ACTIVE"};
  }});
  assert.equal(choice.ok,true,choice.error);assert.equal(x.posts.length,1);
  const y=fixture(t);
  await y.run({imRequest:async()=>{throw Error("network timeout");}});
  const ambiguous=await y.run({imRequest:missing});
  assert.match(ambiguous.error,/404\/1101001/);
  assert.equal(y.db.prepare("SELECT count(*) n FROM app_meta WHERE key LIKE 'event_im_owner_prod_%'").get().n,1);
  assert.match((await y.run({publish_user_id:"43"})).error,/与本次不一致/);
  assert.equal(y.posts.length,0);
});
test("session comparison respects exact dates, China wall time, venue, and ambiguous shared anchors",()=>{
 const {sessionRelation}=require("./zup-event-session");
 const a={now_title:"演出",start_at:"2030-10-10 18:00:00",expired_at:"2030-10-10 20:00:00",location_poi_id:"place",location_latitude:31,location_longitude:121,location_name:"剧场",location_address:"同路7号"};
 assert.equal(sessionRelation(a,{...a,user_id:"differentAccount",start_at:"2030-10-10T10:00:00Z",expired_at:"2030-10-10T12:00:00Z"}),"exact");
 assert.equal(sessionRelation(a,{...a,start_at:"2030-10-11 18:00:00",expired_at:"2030-10-11 20:00:00"}),"distinct");
 assert.equal(sessionRelation(a,{...a,location_poi_id:"different",location_latitude:33,location_address:"异地"}),"distinct");
 for(const override of [{location_poi_id:""},{expired_at:""},{expired_at:"2030-10-10 21:00:00"},{location_poi_id:"adjacent",location_address:"隔壁房间"}]){
   assert.equal(sessionRelation(a,{...a,...override}),"ambiguous");
 }
 assert.equal(sessionRelation(a,{...a,location_address:"同楼另门"},{anchored:true}),"ambiguous");
});
test("ambiguity stops before group; a different session of the same title publishes normally",async t=>{
 const a=fixture(t);
 const sample={now_id:"not_ours",now_title:"示例活动",start_at:"2099-10-11 18:00:00",expired_at:"2099-10-11 20:00:00",location_poi_id:"sample"};
 const ambiguous=await a.run({client:{...a.client,async listExactTitleNows(){return [{...sample,start_at:"",expired_at:""}]}}});
 assert.match(ambiguous.error,/无法明确区分/);assert.equal(a.groups.length,0);assert.equal(a.posts.length,0);
 const distinct=await a.run({client:{...a.client,async listExactTitleNows(){return [sample]}}});
 assert.equal(distinct.ok,true,distinct.error);assert.equal(a.posts.length,1);
});
test("typed or prior pinned actor never rotates on quota; true 503 read retries once only",async t=>{
 const {NativeImGroupError}=require("./zup-merchant-im");
 const x=fixture(t);let rotate=0,reads=0;
 const pool={userCount:()=>2,currentNativeUserId:()=>"42",rotateOnNativeOwnedLimit:()=>{rotate++;return "43"}};
 const q=async()=>{throw new NativeImGroupError("create",409,1103004)};
 const opt={poolContext:pool,imRequest:q,client:{...x.client,async listExactTitleNows(){if(++reads===1)throw Object.assign(new Error("read issue"),{status:503});return [];}}};
 const manual=await x.run(opt);
 assert.match(manual.error,/1103004/);assert.equal(rotate,0);assert.equal(reads,2);
 assert.equal(x.db.prepare("select count(*) n from app_meta where key like 'event_im_owner_prod_%'").get().n,1);
 const pinned=await x.run({...opt,publish_user_id:""});assert.match(pinned.error,/1103004/);assert.equal(rotate,0);
 const z=fixture(t);let badRead=0;
 const error=await z.run({client:{...z.client,async listExactTitleNows(){badRead++;throw Object.assign(new Error("read failure"),{status:502});}}});
 assert.match(error.error,/read failure/);assert.equal(badRead,2);assert.equal(z.groups.length,0);
});
test("501+ consecutive production events rotate one exact quota and never duplicate a group or post",async t=>{
 const {NativeImGroupError}=require("./zup-merchant-im"),x=fixture(t);
 const uids=[x.uid];
 for(let n=1;n<=502;n++){
  const id="douban:"+String(123460000+n);
  const wrote=x.db.prepare(`INSERT INTO events(event_uid,source_id,source,title,city,location,classification_source,suggested,category,
    score,review_reason,start_date,end_date,updated_at,publish_user_id,now_type,image,location_poi_id,poi_title,poi_address,poi_latitude,
    poi_longitude,poi_match_source,poi_agent_reason)
    SELECT ?,?,source,?,city,location,classification_source,suggested,category,score,review_reason,start_date,end_date,updated_at,
    publish_user_id,now_type,image,location_poi_id,poi_title,poi_address,poi_latitude,poi_longitude,poi_match_source,poi_agent_reason
     FROM events WHERE event_uid=?`).run(id,String(n),"场次示例"+n,x.uid);
  assert.equal(wrote.changes,1);
  patchReviewDecision(x.db,id,"approved");uids.push(id);
 }
 const groups=new Map(),owned={"42":0,"43":0},createdNow=new Map(),actorSwitch=[];
 let owner="42", quota=0;
 const pool={userCount:()=>2,currentNativeUserId:()=>owner,rotateOnNativeOwnedLimit:actor=>{actorSwitch.push(actor);owner="43";return owner;}};
 const im=async (id,data)=>{
  if(id)return groups.get(id);
  if(owned[data.owner_id]===500){quota++;throw new NativeImGroupError("create",409,1103004);}
  owned[data.owner_id]++;
  const group_id="g_"+data.request_key;
  assert(!groups.has(group_id));
  const value={group_id,owner_id:data.owner_id,status:"ACTIVE"};
  groups.set(group_id,value);return value;
 };
 const client={...x.client,async listExactTitleNows(title){return createdNow.has(title)?[createdNow.get(title)]:[]},async createNow(data){
   assert(!createdNow.has(data.now_title));
   const now_id="n_"+createdNow.size;
   createdNow.set(data.now_title,{...data,now_id});
   return now_id;
 }};
 const v=await batchImportApprovedEvents(x.db,{...x.opts,publish_user_id:"",poolContext:pool,imRequest:im,client,event_uids:uids,delayMs:0});
 assert.equal(v.ok,503,JSON.stringify(v.results.filter(x=>!x.ok).slice(0,3)));
 assert.deepEqual(owned,{"42":500,"43":3});assert.deepEqual(actorSwitch,["42"]);assert.equal(quota,1);
 assert.equal(groups.size,503);assert.equal(createdNow.size,503);
 assert.equal(x.db.prepare("select count(*) n from app_meta where key like 'event_bubble_%' or key like 'event_im_owner_prod_%'").get().n,0);
});
test("same title, POI and time under two distinct activities can't create a second native group across actors",async t=>{
 const x=fixture(t);
 const other="douban:543216789";
 const cols=x.db.prepare("PRAGMA table_info(events)").all().map(row=>row.name);
 const source=cols.map(k=>({event_uid:"?",source_id:"?"}[k]||'"'+k+'"'));
 x.db.prepare("INSERT INTO events ("+cols.map(k=>'"'+k+'"').join(",")+") SELECT "+source.join(",")+" FROM events WHERE event_uid=?").run(other,"543216789",x.uid);
 patchReviewDecision(x.db,other,"approved");
 const results=await Promise.all([x.run(),importEventToBuzz(x.db,other,{...x.opts,publish_user_id:"43"})]);
 assert.equal(results.filter(r=>r.ok).length,1);assert.equal(x.posts.length,1);
 assert.equal(x.groups.filter(([id])=>!id).length,1);
 assert.match(results.find(r=>!r.ok).error,/同一时间和地点/);
});

test("expired series no longer blocks an extension, but a live sibling still blocks",async t=>{
  const x=fixture(t);
  x.db.prepare("UPDATE events SET start_date='2020-10-10 18:00:00'").run();
  const old={now_title:"示例活动",start_at:"2020-10-10 18:00:00",expired_at:"2020-12-01 23:59:59",location_poi_id:"sample"};
  const live={...old,expired_at:"2099-10-10 23:59:00",now_status:-2};
  const peers=[old,live];
  const client={...x.client,async listExactTitleNows(){return peers;}};
  const res=await x.run({client});
  assert.equal(res.dedup,true);
  assert.equal(x.receipt().import_status,"dedup");
  assert.equal(x.posts.length,0);
  peers.pop();
  assert.equal((await x.run({client})).ok,true);
  assert.equal(x.posts.length,1);
});

test("transient IM database fault uses the same owner and key, verifies group and posts once",async t=>{
  const x=fixture(t);
  const {NativeImGroupError}=require("./zup-merchant-im");
  const bodies=[];
  const result=await x.run({imRequest:async(id,body)=>{
    if(!id){
      bodies.push({...body});
      if(bodies.length===1)throw new NativeImGroupError("create",503,1102007);
    }
    return x.imRequest(id,body);
  }});
  assert.equal(result.ok,true);
  assert.equal(bodies.length,2);
  assert.deepEqual(bodies[0],bodies[1]);
  assert.equal(x.posts.length,1);
});

test("same venue with a ticketing prefix, punctuation or non-seat label is checked against the live listing",async t=>{
  const x=fixture(t);
  const alias="《跨年演唱会》我们的「歌」（不选座）";
  x.db.prepare("UPDATE events SET title='12月31日《跨年演唱会》我们的『歌』'").run();
  x.db.prepare("INSERT INTO events(event_uid,source_id,source,title,location_poi_id,updated_at) SELECT 'other','other',source,?,location_poi_id,updated_at FROM events WHERE event_uid=?").run(alias,x.uid);
  markEventImportResult(x.db,"other",{buzz_now_id:"old",import_status:"imported"},"prod");
  const client={...x.client,async listExactTitleNows(title){
    return title===alias?[{now_title:alias,now_id:"old",location_poi_id:"sample",start_at:"2099-10-10 18:00:00",expired_at:"2099-10-10 23:59:59"}]:[];
  }};
  const res=await x.run({client});
  assert.equal(res.dedup,true);
  assert.equal(x.groups.length,0);
});

test("recover a lost response only for the same native group, owner, place and session",async t=>{
  const x=fixture(t);let saved;
  const client={...x.client,async listExactTitleNows(){return saved?[saved]:[];},
    async createNow(data){x.posts.push(data);saved={...data,user:{user_id:data.user_id},now_id:"recovered"};throw Error("timeout");}};
  assert.equal((await x.run({client})).ok,true);
  assert.equal(x.receipt().buzz_id,"recovered");
  assert.equal((await x.run({client})).skipped,true);
  assert.equal(x.posts.length,1);
});

test("an internal error must match the exact request and now ID unique key, with one bounded retry",async()=>{
  const {collisionInLog,createWithRecovery}=require("./event-now-recovery");
  const id=require("node:crypto").randomUUID();
  const sent=Date.now()-500;
  const line=JSON.stringify({timestamp:new Date().toISOString(),level:"ERROR",span:{request_id:id,path:"/internal/nows",method:"POST"},
    fields:{status:500,message:"Execution Error: error returned from database: 1062 (23000): Duplicate entry '123456789' for key 'bi_user_now.uqi_now_id'"}});
  assert.equal(collisionInLog(line,id,sent),true);
  assert.equal(collisionInLog(line,require("node:crypto").randomUUID(),sent),false);
  assert.equal(collisionInLog(line.replace("uqi_now_id","other"),id,sent),false);
  assert.equal(collisionInLog(line,id,Date.now()+10000),false);
  for(const proven of [false,true]) {
    let calls=0,checks=0;
    const client={async createNow(){calls++;throw Error("500");},async listExactTitleNows(){return [];}};
    await assert.rejects(createWithRecovery(client,{now_title:"活动",group_id:"g_x"},async()=>{checks++},()=>proven),/500/);
    assert.equal(calls,proven?2:1);assert.equal(checks,proven?1:0);
  }
});
