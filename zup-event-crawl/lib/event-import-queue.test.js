"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { openDatabase, patchReviewDecision } = require("./review-db");
const { BuzzAdminClient, queuedEventImport, batchImportApprovedEvents } = require("./buzz-now-import");
const { lookupMerchantsByPoiIds, parseMerchantPoiResponse } = require("./buzz-merchant-poi");

const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
const {createEventImportJobs} = require("./event-import-jobs");
const {markEventImportResult} = require("./buzz-import-store");
const {randomUUID} = require("node:crypto");

test("dashboard sends just one confirmed selection, preserving off-page and edited users", async () => {
  const events = Array.from({length:2000}, (_,i) => ({
    event_uid: String(i), buzz_env:"prod", publish_user_override:"42",
  }));
  const calls = [];
  const ctx = vm.createContext({
    payload:{events}, eventUidToIndex:new Map(events.map((e,i) => [e.event_uid,i])),
    importBusy:false, reviewBusy:false, currentFilterSummary:() => "北京",
    BuzzEnvUi:{getBuzzEnv:() => "prod",confirmProdAction:() => false},
    cloudJobs:{focusLive:() => false,submit:(items,scope) => calls.push({items,scope})},
    getFilteredEvents:() => events, canBatchImportEvent:e => e.event_uid !== "3",
    listEl:{querySelector:selector => selector.includes('data-uid="1"')
      ? {querySelector:() => ({value:"43"})} : null},
  });
  for (const name of ["runBatchImport","publishUserIdFromCard","findEventByUid"]) {
    vm.runInContext(html.match(new RegExp("^    (?:async )?function " + name + "\\([^]*?^    }", "m"))[0],ctx);
  }
  await ctx.runBatchImport();
  assert.equal(calls.length,0);
  ctx.BuzzEnvUi.confirmProdAction = () => true;
  await ctx.runBatchImport();
  assert.equal(calls.length,1);
  assert.equal(calls[0].items.length,1999);
  assert.equal(calls[0].scope,"北京");
  assert.equal(calls[0].items[1].publisher,"43");
  assert.equal(calls[0].items.at(-1).publisher,"42");
});

function fixture(t, count) {
  const pass = process.env.BUZZ_ADMIN_PASS_PROD, token = process.env.BUZZ_TOKEN_PROD;
  process.env.BUZZ_ADMIN_PASS_PROD = "mock";
  delete process.env.BUZZ_TOKEN_PROD;
  t.after(() => {
    if (pass === undefined) delete process.env.BUZZ_ADMIN_PASS_PROD;
    else process.env.BUZZ_ADMIN_PASS_PROD = pass;
    if (token !== undefined) process.env.BUZZ_TOKEN_PROD = token;
  });
  t.mock.method(global, "fetch", async () => { throw Error("network disabled"); });
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const insert = db.prepare(`INSERT INTO events(event_uid,source_id,source,title,city,location,classification_source,
    suggested,category,score,review_reason,start_date,end_date,updated_at,publish_user_id,now_type,image,
    location_poi_id,poi_title,poi_address,poi_latitude,poi_longitude,poi_match_source,poi_agent_reason)
    VALUES(?,?,'douban',?,'测试城','原址三层','agent',1,'其他',98,'测试','2099-10-10 18:00:00','2099-10-10 20:00:00',
    't','42',3,'mock.jpg','sample','原址','原址三层',33,121,'agent_anchor','【近似定位】同楼')`);
  const uids = Array.from({length: count}, (_, i) => {
    const uid = "douban:" + (123450000+i);
    insert.run(uid, String(i), "活动" + i);
    patchReviewDecision(db, uid, "approved");
    return uid;
  });
  const groups = new Map(), posts = new Map();
  const imRequest = async (id, body) => {
    if (id) return groups.get(id);
    const group_id = "g_" + body.request_key;
    assert.ok(!groups.has(group_id));
    groups.set(group_id, {group_id, status: "ACTIVE", owner_id: body.owner_id});
    return groups.get(group_id);
  };
  let active = 0, peak = 0, logins = 0;
  const mock = (name, method) => t.mock.method(BuzzAdminClient.prototype, name, method);
  mock("requestJSON", async function(route) {
    assert.equal(route, "/auth/login");
    logins++;
    await wait(1);
    return {token: "mock"};
  });
  mock("listExactTitleNows", async function(title) {
    peak = Math.max(peak, ++active);
    await this.ensureToken();
    await wait(2);
    active--;
    return [...posts.values()].filter(p => p.now_title.replace(/ /g, "") === title.replace(/ /g, ""));
  });
  mock("listUsers", async ({user_id}) => ({list: [{user_id}]}));
  mock("uploadMedia", async () => ({type: 1, url: "demo"}));
  mock("createNow", async data => {
    assert.ok(!posts.has(data.now_title));
    posts.set(data.now_title, data);
    return "n_" + posts.size;
  });
  const opts = {buzz_env: "prod", publish_user_id: "42", imRequest, delayMs: 0, parallel: true};
  return {db, uids, opts, posts, groups, peak: () => peak, logins: () => logins};
}

test("production queue shares a cap across callers, serialises normalised titles and reuses login", async t => {
  const x = fixture(t, 16);
  x.db.prepare("UPDATE events SET title='活 动0' WHERE event_uid=?").run(x.uids[1]);
  const results = await Promise.all(x.uids.map(uid => queuedEventImport(x.db, uid, x.opts)));
  assert.equal(x.peak(), 4);
  assert.equal(results.filter(r => r.ok).length, 15, results.find(r => !r.ok)?.error);
  assert.match(results[1].error, /同地点同时间/);
  assert.equal(x.posts.size, 15);
  assert.equal(x.groups.size, 15);
  assert.equal(x.logins(), 1);
});

test("batch API retains result order, honors cancellation, does not replay receipts", async t => {
  const x = fixture(t, 13);
  const config = {...x.opts, event_uids: x.uids};
  const first = await batchImportApprovedEvents(x.db, {...config, shouldAbort: () => x.posts.size > 0});
  assert.equal(first.aborted, true);
  assert.equal(first.processed, 4);
  const rest = await batchImportApprovedEvents(x.db, config);
  assert.equal(rest.ok, 9);
  assert.deepEqual([...first.results,...rest.results].map(r => r.event_uid), x.uids);
  assert.equal(x.peak(), 4);
  assert.equal(x.groups.size, 13);
  assert.equal(x.posts.size, 13);
  assert.equal((await batchImportApprovedEvents(x.db, config)).processed, 0);
});

test("merchant details use one response per chunk, ignore unverified and unrelated rows", async t => {
  const payload = {code: 0, data: {list: [
    {poi_id: "p", merchant_id: "1", merchant_name: "A"},
    {poi_id: "p", merchant: {id: "2", name: "B"}},
    {poi_id: "p", merchant_id: "3", is_verified: 0},
    {poi_id: "other", merchant_id: "4"},
  ]}};
  const fetch = t.mock.method(global, "fetch", async () => Response.json(payload));
  const details = await lookupMerchantsByPoiIds(["p", "p", "empty"]);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(details.size, 1);
  assert.deepEqual(details.get("p"), {poi_id: "p", merchant_id: "2", merchant_name: "B"});
  assert.equal(parseMerchantPoiResponse(payload).get("p"), "1");
});

test("a failed shared login clears for later requests without replaying a write", async t => {
  const client = new BuzzAdminClient({buzz_env: "test", user: "test", pass: "mock"});
  client.token = "";
  let attempts = 0;
  t.mock.method(client, "requestJSON", async (path) => {
    assert.equal(path, "/auth/login");
    if (++attempts === 1) throw Error("login failed");
    return {token: "second"};
  });
  const first = await Promise.allSettled(Array.from({length: 4}, () => client.ensureToken()));
  assert.ok(first.every(r => r.status === "rejected"));
  assert.equal(attempts, 1);
  assert.equal(await client.ensureToken(), "second");
  assert.equal(attempts, 2);
});

function batch(x, env = "prod") {
  return {buzz_env:env, confirmed:true, scope:"测试批次", id:randomUUID(),
    items:x.uids.map(uid => ({uid,publisher:"42"}))};
}
function action(snapshot, operation) {
  const {id,env,revision} = snapshot.job;
  return {id,revision,buzz_env:env,action:operation,confirmed:true};
}
async function until(jobs, predicate, env = "prod") {
  for (let n=0; n<400; n++) {
    await wait(5);
    const s = jobs.read(env);
    if (predicate(s.job)) return s;
  }
  assert.fail("timeout " + JSON.stringify(jobs.read(env).job));
}

test("durable pause, cancel, revision fencing, single active job and duplicate HTTP requests", async t => {
  const x = fixture(t,14);
  const gate = Promise.withResolvers();
  let issued = 0;
  const jobs = createEventImportJobs(x.db,{send:async (db,uid,opts) => {
    issued++;
    await gate.promise;
    markEventImportResult(db,uid,{buzz_now_id:"n"+uid,import_status:"imported"},opts.buzz_env);
    return {ok:true};
  }});
  const request = batch(x);
  await assert.rejects(jobs.create({...request,confirmed:false}),/确认/);
  await assert.rejects(jobs.create({...request,items:[]}),/选择/);
  await assert.rejects(jobs.create({...request,items:[request.items[0],request.items[0]]}),/重复/);
  const created = await jobs.create(request);
  assert.equal((await jobs.create(request)).job.id,created.job.id);
  await assert.rejects(jobs.create(batch(x)),/已有/);
  await until(jobs,j => j.counts.doing === 4);
  const paused = await jobs.control(action(created,"pause"));
  await assert.rejects(jobs.control(action(created,"cancel")),/状态已更新/);
  gate.resolve();
  await until(jobs,j => j.state === "paused" && j.counts.doing === 0);
  assert.equal(issued,4);
  assert.equal(jobs.read("test").job,null);
  const stopped = await jobs.control(action(paused,"cancel"));
  assert.equal(stopped.job.counts.cancelled,10);
  assert.equal(stopped.job.state,"cancelled");
  await assert.rejects(jobs.control(action(stopped,"resume")),/不支持/);
  await assert.rejects(jobs.control(action(stopped,"retry")),/没有可重试/);
  assert.equal(issued,4);
});

test("real delivery flow: retries only safe failures, preserves owner and group, quarantines lost acknowledgements",async t => {
  const x = fixture(t,8);
  const seen = [];
  let failedOnce = false;
  const jobs = createEventImportJobs(x.db,{send:(db,uid,opts) => {
    seen.push(uid);
    const client = new BuzzAdminClient({buzz_env:"prod"});
    if (uid === x.uids[1] && !failedOnce) {
      failedOnce = true;
      client.uploadMedia = async () => { throw Error("cover"); };
    }
    if (uid === x.uids[2]) client.createNow = async () => { throw Error("lost ack"); };
    return queuedEventImport(db,uid,{...opts,imRequest:x.opts.imRequest,client});
  }});
  const req = batch(x);
  const created = await jobs.create(req);
  const paused = await jobs.control(action(created,"pause"));
  assert.equal(paused.job.state,"paused");
  await jobs.control(action(paused,"resume"));
  const done = await until(jobs,j => j.state === "done");
  assert.equal(done.job.counts.success,6,JSON.stringify(done.job.issues));
  assert.equal(done.job.counts.failed,1);
  assert.equal(done.job.counts.verify,1);
  assert.equal(x.groups.size,8);
  await jobs.control(action(done,"retry"));
  const retried = await until(jobs,j => j.state === "done");
  assert.equal(retried.job.counts.success,7);
  assert.equal(retried.job.counts.verify,1);
  assert.equal(seen.length,9);
  assert.equal(seen.at(-1),x.uids[1]);
  assert.equal(x.groups.size,8);
  await jobs.create({...req,id:randomUUID()});
  const next = await until(jobs,j => j.state === "done");
  assert.equal(next.job.counts.skipped,7);
  assert.equal(next.job.counts.verify,1);
  assert.equal(x.posts.size,7);
});

test("restart reconciles receipts, releases only matching pre-send locks and protects ambiguous sends",async t => {
  const x = fixture(t,7);
  const seen = [];
  const jobs = createEventImportJobs(x.db,{host:"local",send:(db,uid,opts) => {
    seen.push(uid);
    return queuedEventImport(db,uid,{...x.opts,...opts});
  }});
  const req = batch(x);
  x.db.prepare("INSERT INTO event_import_jobs(id,host,env,scope,state,created,updated) VALUES(?,'local','prod','x','running',1,1)").run(req.id);
  for (const [index,uid] of x.uids.entries()) {
    x.db.prepare("INSERT INTO event_import_items(job,seq,uid,title,publisher,state,attempt) VALUES(?,?,?,'a','42',?,?)")
      .run(req.id,index,uid,index === 6 ? "pending" : "doing","a"+index);
    if ([1,2,3].includes(index)) {
      const guard = {attempt:index === 3 ? "foreign" : "a"+index,phase:index === 2 ? "sending" : "preparing"};
      x.db.prepare("INSERT INTO app_meta VALUES(?,?)").run("event_bubble_delivery_prod_"+uid,JSON.stringify(guard));
      x.db.prepare("INSERT INTO app_meta VALUES(?,?)").run("event_bubble_session_prod_"+index,uid);
    }
  }
  markEventImportResult(x.db,x.uids[0],{buzz_now_id:"n0",import_status:"imported"},"prod");
  patchReviewDecision(x.db,x.uids[5],"rejected");
  await createEventImportJobs(x.db,{host:"other"}).start();
  assert.equal(jobs.read("prod").job.counts.doing,6);
  await jobs.start();
  const {job} = await until(jobs,j => j.state === "done");
  assert.deepEqual(seen.sort(),[1,4,5,6].map(i => x.uids[i]));
  assert.equal(job.counts.success,4);
  assert.equal(job.counts.failed,1);
  assert.equal(job.counts.verify,2);
  assert.equal(x.posts.size,3);
  assert.equal(x.db.prepare("select count(*) n from app_meta where key like 'event_bubble_session_prod_%'").get().n,2);
});

test("same session under two UIDs stays blocked even when remote search lags",async t => {
  const x = fixture(t,2);
  x.db.prepare("UPDATE events SET title='活 动0' WHERE event_uid=?").run(x.uids[1]);
  const client = new BuzzAdminClient({buzz_env:"prod"});
  client.listExactTitleNows = async () => [];
  const jobs = createEventImportJobs(x.db,{send:(db,uid,opts) => queuedEventImport(db,uid,{...x.opts,...opts,client})});
  await jobs.create(batch(x));
  const {job} = await until(jobs,j => j.state === "done");
  assert.equal(job.counts.success,1);
  assert.equal(job.counts.failed,0);assert.equal(job.counts.dedup,1);
  assert.equal(x.groups.size,1);
  assert.match(job.issues[0].error,/已有推送回执/);
});

test("test job stays serial and separate, persisted pause survives startup",async t => {
  const x = fixture(t,4);
  const client = new BuzzAdminClient({buzz_env:"test",pass:"mock"});
  client.findNow = async () => "";
  const deps = {send:(db,uid,opts) => queuedEventImport(db,uid,{...opts,client,createGroup:false})};
  const jobs = createEventImportJobs(x.db,deps);
  const snapshot = await jobs.create(batch(x,"test"));
  const paused = await jobs.control(action(snapshot,"pause"));
  await wait(15);
  const reopened = createEventImportJobs(x.db,deps);
  await reopened.start();
  assert.equal(reopened.read("test").job.state,"paused");
  assert.equal(reopened.read("prod").job,null);
  await reopened.control(action(paused,"resume"));
  const done = await until(reopened,j => j.state === "done","test");
  assert.equal(done.job.counts.success,4);
  assert.equal(x.groups.size,0);
});

test("cancel while publishing drains outstanding work and retries never repopulate cancelled rows",async t => {
  const x = fixture(t,12);
  const started = [];
  const gate = Promise.withResolvers();
  const jobs = createEventImportJobs(x.db,{send:async (db,uid,opts) => {
    started.push(uid);
    await gate.promise;
    if (uid === x.uids[0] && started.length === 4) throw Error("media failure");
    markEventImportResult(db,uid,{buzz_now_id:"n"+uid,import_status:"imported"},opts.buzz_env);
    return {ok:true};
  }});
  const created = await jobs.create(batch(x));
  await until(jobs,j => j.counts.doing===4);
  const stopping = await jobs.control(action(created,"cancel"));
  assert.equal(stopping.job.state,"stopping");
  gate.resolve();
  const stopped = await until(jobs,j => j.state==="cancelled");
  assert.equal(stopped.job.counts.cancelled,8);
  assert.equal(stopped.job.counts.failed,1);
  assert.equal(stopped.job.counts.success,3);
  await jobs.control(action(stopped,"retry"));
  const done = await until(jobs,j => j.state==="done");
  assert.equal(done.job.counts.success,4);
  assert.equal(done.job.counts.cancelled,8);
  assert.deepEqual(started,[...x.uids.slice(0,4),x.uids[0]]);
});

test("prior pool pin on quota: rotate only after authoritative absence, never on a partial retry selection",async t=>{
  const x = fixture(t,3);
  const {NativeImGroupError} = require("./zup-merchant-im");
  const rotations = [], proof = [];
  const req = batch(x);
  for(const [n,entry] of req.items.entries()){
    entry.publisher = n===2 ? "42" : "";
    x.db.prepare("INSERT INTO app_meta(key,value) VALUES(?,?)").run("event_im_owner_prod_"+entry.uid,"42");
    markEventImportResult(x.db,entry.uid,{import_status:"failed",import_error:"自研 IM 活动群：自研 IM 建群失败 (503/1102007)"},"prod");
  }
  const poolContext = {currentNativeUserId:()=>"43", userCount:()=>2,
    rotateOnNativeOwnedLimit:id=>{rotations.push(id);return "43"}};
  const imRequest=async(id,body)=>{
    if(body?.owner_id==="42")throw new NativeImGroupError("create",409,1103004);
    return x.opts.imRequest(id,body);
  };
  const jobs=createEventImportJobs(x.db,{send:(db,uid,opts)=>queuedEventImport(db,uid,{
    ...opts,poolContext,imRequest,verifyUnusedImKey:async(key,actor,since)=>{
      proof.push(uid);
      assert.equal(actor,"42");assert.ok(since>0);assert.match(key,/^[a-f0-9]{64}$/);
      return uid===x.uids[0];
    }})});
  await jobs.create(req);
  const done=await until(jobs,j=>j.state==="done");
  assert.deepEqual(proof.sort(),x.uids.slice(0,2));
  assert.deepEqual(rotations,["42"]);
  assert.equal(done.job.counts.success,1);
  assert.equal(done.job.counts.failed,2);
  assert.equal(x.groups.size,1);
  await assert.rejects(jobs.control({...action(done,"retry"),uids:[x.uids[1],x.uids[0]]}),/活动状态/);
  assert.equal(jobs.read("prod").job.counts.failed,2);
  const active=await jobs.control({...action(done,"retry"),uids:[x.uids[1]]});
  assert.equal(active.job.counts.pending,1);
  await until(jobs,j=>j.state==="done");
  assert.equal(x.posts.size,1);
  assert.equal(proof.length,3);
});
