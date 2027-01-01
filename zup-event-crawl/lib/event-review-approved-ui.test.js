"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const html=fs.readFileSync(path.join(__dirname,"../public/index.html"),"utf8");
const ns=[
 "getStatus","isSuggested","isAgentClassified","isAgentBlocked","isFiltered","isClassificationPending","isRuleBlockedUnprocessed","defaultPublishUserId","publishUserIdFromEvent","effectivePublishUserId","parseStoredDateTime","getEventStartAt","getEventPushExpiredAt","startsAfterDays","startsBetweenWeeks","startsAtOrAfterWeeks","matchesStartWeekFilter","hasEventStarted","suggestNowType","effectiveNowType","resolvePoiCoordinates","isImportReady","isReviewPendingReady","isReviewPendingIncomplete","isImportedEvent","isPendingImportEvent","hasNoPoi","isApprovedReadyUnimported","todayDateValue","getStartDateValue","getEndDateValue","isExpired","isBuzzExpired","isImportedNotExpired","filteredEventEnded","matchesStatusFilter","expiresAfterDaysFromNow","matchesExpireOverFilter","honorsApprovalOverAutoFilter","initReviewCounts","bumpReviewCounts","computeFilterMetrics","rebuildEventIndex","collectFilterDates","eventOccursOnDate","getSourceKey","getCityKey","getFilteredEvents","getTimeValue","matchesVisibleFields","renderClassificationChip","canBatchImportEvent","canImportEvent"
];
const snippet = ns.map(n=>{
  const part=html.match(new RegExp("^    function "+n+"\\([^]*?^    }","m"));assert.ok(part,"missing "+n);return part[0];
}).join("\n");
const msDay=86_400_000;
const at=Date.parse('2030-11-24T12:00:00+08:00');
class FixedDate extends Date {
  constructor(...args){super(...(args.length ? args : [at]));}
  static now(){return at;}
}
process.env.TZ="Asia/Shanghai";
const base={
  source:"douban", title:"测试原地址", city:"北京", location:"测试街1号", category:"其他",
  classification_source:"filtered", auto_classification_hold:true, suggested:false,
  startDate:"2030-11-25 18:00:00",start_at:"2030-11-25 18:00:00",endDate:"2030-11-25 20:00:00",expired_at:"2030-11-25 20:00:00",
  location_poi_id:"real",poi_latitude:39,poi_longitude:116, publish_user_id:"42",now_type:3,
};
const make=(id,over={})=>({...base,review_status:"approved",event_uid:id,...over});
function view(events,{pause=true,city="all",source="all",category="all",day="all",search="",status="import_ready"}={}){
 const payload={events,pauseAutomaticHolds:pause};
 const sandbox=vm.createContext({payload,
   MS_DAY:msDay,Date:FixedDate,reviewState:{},eventIndex:[],eventUidToIndex:new Map(),
   BuzzEnvUi:{defaultPublishUserId:()=>null},filterMetrics:null,cityFilter:city,sourceFilter:source,
   categoryFilter:category,dateFilter:day,searchTerm:search,statusFilter:status,sortMode:"source",
   STATUS_FILTER_KEYS:["all","approved","rejected","import_ready","pending","filtered","expired","start_over_1w"],
   START_DISTANCE_FILTERS:new Set(["start_over_1w","start_over_2w","start_over_3w","start_over_4w"])});
 return vm.runInContext(snippet+"\nrebuildEventIndex();filterMetrics=computeFilterMetrics();({events:getFilteredEvents().map(e=>e.event_uid).join(','), importCount:filterMetrics.statusCounts.import_ready, weekCount:filterMetrics.startWeekPendingImport.start_over_1w, chips:payload.events.map(renderClassificationChip).join(' '),buttons:payload.events.map(canImportEvent).join(','), b:payload.events.map(canBatchImportEvent).join(',')})",sandbox);
}
test("pause-on presents originally filtered approved rows and rollback pause-off removes only those",()=>{
 const events=[make("auto"),make("recommended",{classification_source:"agent",auto_classification_hold:false,suggested:true})];
 const on=view(events),off=view(events,{pause:false});
 assert.equal(on.events,"auto,recommended");assert.equal(on.importCount,2);assert.equal(on.buttons,"true,true");assert.match(on.chips,/原自动过滤 · 已人工通过/);
 assert.equal(off.events,"recommended");assert.equal(off.importCount,1);assert.equal(off.buttons,"false,true");assert.doesNotMatch(off.chips,/原自动过滤 · 已人工通过/);
});
test("eligibility preserves manual filter/rejection, pending review, expiry, selected-env receipt and address/time requirements",()=>{
 const events=[make("manual",{auto_classification_hold:false}),make("rejected",{review_status:"rejected"}),make("pending",{review_status:"pending"}),
  make("old",{startDate:"2030-11-22",endDate:"2030-11-22",expired_at:"2030-11-22"}),
  make("ended-today",{startDate:"2030-11-24 10:00:00",endDate:"2030-11-24 11:00:00"}),
  make("date-only-today",{startDate:"2030-11-24",start_at:"2030-11-24",endDate:"2030-11-24"}),
  make("no-poi",{location_poi_id:""}),make("no-time",{expired_at:""}),make("coord",{poi_latitude:null}),
  make("sent",{import_status:"imported",buzz_now_id:"existing"}),make("failed",{import_status:"failed"})];
 assert.equal(view(events).events,"date-only-today,failed");
 assert.equal(view(events).importCount,2);
 assert.equal(view(events.map(e=>e.event_uid==="sent"?{...e,import_status:"",buzz_now_id:""}:e)).events,"date-only-today,sent,failed");
 assert.equal(view(events,{status:"approved"}).buttons,"false,false,false,false,false,true,false,false,false,false,true");
});
test("week cutoff preserved and pending badge equals row count under category, date, search, city and source",()=>{
 const events=[make("near"),make("far",{start_at:"2030-12-04 18:00:00",startDate:"2030-12-04 18:00:00",endDate:"2030-12-04 20:00:00",expired_at:"2030-12-04 20:00:00"}),
  make("no-category",{category:"市集"}),make("no-keyword",{title:"其他文章",location:"另一地点"}),
  make("no-day",{startDate:"2030-11-26",start_at:"2030-11-26",endDate:"2030-11-26",expired_at:"2030-11-26"}),
  make("no-city",{city:"天津"}),make("no-source",{source:"motianlun"})];
 assert.equal(view(events).events,"near,no-category,no-keyword,no-day,no-city,no-source");
 const visible=view(events,{city:"北京",source:"douban",category:"其他",day:"2030-11-25",search:"测试"});
 assert.equal(visible.events,"near");assert.equal(visible.importCount,1);
 const far=view(events,{status:"start_over_1w"});
 assert.equal(far.events,"far");assert.equal(far.weekCount,1);assert.equal(far.b.split(",")[1],"true");
 assert.equal(view(events,{status:"start_over_1w",pause:false}).events,"");
});
