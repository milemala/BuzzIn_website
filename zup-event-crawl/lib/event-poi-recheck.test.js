"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {execFileSync} = require("node:child_process");
const initialize = require("../scripts/init-online-review-batch");
const {checkPoiRecheck} = require("./event-poi-recheck");

const evidence = "【复核】原帖和票页仅写校名，地图有两个校区【待确认】本场在哪个校区";
test("近似定位不额外标黄，未匹配和存疑都要说明复查结果与未解问题", () => {
  checkPoiRecheck(true, false, "【近似定位·同楼】原帖坐标和门牌相符");
  for (const [matched, doubtful] of [[false, false], [true, true], ["id", 1]]) {
    for (const reason of ["未搜到", "【复核】原帖无门牌", "【复核】 【待确认】门牌", "【复核】查了两个校区【待确认】 "]) {
      assert.throws(() => checkPoiRecheck(matched, doubtful, reason), /二次复核/);
    }
    checkPoiRecheck(matched, doubtful, evidence);
  }
});

const sources = {
  douban: ["12345678", "https://www.douban.com/event/12345678/", "https://img3.doubanio.com/pview/event_poster/raw/public/test.jpg"],
  motianlun: ["a".repeat(24), "https://www.motianlun.cn/show-detail/show-detail/"+"a".repeat(24), "https://img0.tking.cn/test.jpg"],
  xiaohongshu: ["b".repeat(24)+":1", "https://www.xiaohongshu.com/explore/"+"b".repeat(24), "https://sns-img.xhscdn.com/test.jpg"],
};
for (const [source,[id,link,image]] of Object.entries(sources)) {
  const douban = source === "douban";
  const lane = douban ? "douban" : "xhs-mtl";
  const root = path.resolve(__dirname, "..");
  const available = fs.existsSync(path.join(root,"data/crawl-runs/20261216-review-template",lane));
  test(source+" 新批次预检保留可定位条目，未复核的例外退回本批", {skip: !available && "需要本机私有交接模板"}, t => {
    const dir = initialize(lane);
    t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
    const file = name => path.join(dir,name);
    const write = (name,value) => fs.writeFileSync(file(name),JSON.stringify(value));
    write("baseline.json",{schemas:{}});
    write(douban ? "known.json" : "existing-ids.json",[]);
    const uid = source+":"+id;
    const row = {source,id,original_link:link,image,title:"本地预检样例",city:"广州",location:"太古汇",
      time_text:"时间待确认",time_source:"pending",classification_source:"agent",category:"其他",
      suggested:false,review_reason:"测试待补时间"};
    write("row.json",[row]);
    const previous = process.cwd(), mask = process.umask(), tz = process.env.TZ;
    try {
      process.chdir(root);
      const img = require(file("asset.cjs")).source(row);
      fs.writeFileSync(img.meta,JSON.stringify({...img,sourceLink:link,stored:image}));
      const {prepare} = require(file("pipeline.cjs"));
      const decide = poi => prepare(row,{[uid]:poi}).row.event;
      const match = {action:"match",title:"太古汇",poi_id:"123",latitude:23,longitude:113,
        poi_match_source:"agent_anchor",reason:"【近似定位·商场】原帖坐标和商场一致，餐厅另行通知"};
      const result = decide(match);
      assert.equal(result.poi_agent_doubtful,0);
      assert.equal(result.poi_match_source,"agent_anchor");
      assert.equal(result.location,row.location);
      assert.throws(()=>decide({...match,doubtful:true}),/二次复核/);
      const reject = {action:"reject",reason:"店铺待定"};
      assert.throws(()=>decide(reject),/二次复核/);
      assert.ok(!decide({...reject,reason:evidence}).location_poi_id);
      const transfer = fs.readFileSync(file("transfer.cjs"),"utf8");
      new vm.Script(transfer);
      assert.match(transfer,/checkPoiRecheck\(ev\.location_poi_id, ev\.poi_agent_doubtful, ev\.poi_agent_reason\)/);
      if (!douban) {
        const qa = poi => {
          write("poi-decisions.json",{[uid]:poi});
          return JSON.parse(execFileSync(process.execPath,[file("batchqa.cjs"),file("row.json"),"--all-poi"],{cwd:root,encoding:"utf8"}));
        };
        assert.match(qa(reject).examples[0].why,/二次复核/);
        assert.equal(qa({...reject,reason:evidence}).totals.ready,1);
        assert.equal(qa(match).totals.ready,1);
      }
    } finally {
      process.chdir(previous);
      process.umask(mask);
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });
}
