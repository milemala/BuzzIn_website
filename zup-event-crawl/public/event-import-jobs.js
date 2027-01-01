"use strict";

// Only the server dispatches events. This page submits one immutable selection
// and can be closed as soon as the server acknowledges it.
function createEventJobPanel({ onSettled }) {
  const panel = document.getElementById("cloudJob");
  const el = name => panel.querySelector("[data-job=" + name + "]");
  const labels = { running:"推送中", paused:"已暂停", stopping:"正在中止", cancelled:"已中止", done:"已完成" };
  let job = null, active = "", selected = "", timer, version = 0, busy = false;
  let historyKey = "", issuesKey = "";
  const env = () => BuzzEnvUi.getBuzzEnv();
  const time = ms => new Date(ms).toLocaleString("zh-CN", {
    month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hour12:false,
  });
  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => refresh(), ms);
  }
  function show() {
    panel.hidden = false;
    panel.scrollIntoView({block:"nearest"});
  }
  function render(snapshot) {
    const previous = active;
    job = snapshot.job;
    active = snapshot.active || "";
    document.getElementById("batchImportBtn").textContent = (active ? "查看云端推送" : "批量推送 Zup") + "（" + BuzzEnvUi.envLabel() + "）";
    el("warning").textContent = "";
    panel.hidden = !job;
    el("info").hidden = !job;
    if (!job) return;
    const c = job.counts;
    const activeJob = active === job.id;
    const state = job.state === "paused" && c.doing ? "暂停中"
      : job.state === "done" && (c.verify || c.failed) ? "已结束，含异常" : labels[job.state];
    el("heading").textContent = (job.env === "prod" ? "正式" : "测试") + " · 云端批量推送";
    el("state").textContent = state;
    el("state").className = job.state === "done" && (c.verify || c.failed) ? "issues" : job.state;
    el("scope").textContent = time(job.created) + " 开始 · " + job.scope;
    el("number").textContent = job.processed + " / " + job.total;
    el("bar").max = job.total;
    el("bar").value = job.processed;
    el("stats").textContent = [
      "成功 " + c.success, "跳过 " + c.skipped, "查重拦截 " + (c.dedup || 0), "失败 " + c.failed, "待核实 " + c.verify,
      "处理中 " + c.doing, "排队 " + c.pending, c.cancelled ? "已取消 " + c.cancelled : "",
    ].filter(Boolean).join("　");
    el("note").textContent = ({
      running:"任务已保存到云端，可以关闭页面或电脑。重新打开审核台即可查看进度。",
      paused:c.doing ? "不再派发新活动，正在等待已发出的请求结束。" : "剩余活动已保留。点击继续后恢复推送。",
      stopping:"已取消排队活动，正在等待已发出的请求结束。",
      cancelled:"已中止。重试只处理失败项，已取消的活动不会重发。",
      done:c.failed || c.verify ? "请查看下方明细。重试只处理明确失败的活动。" : "本批活动已处理完毕。",
    })[job.state];
    const visibility = {
      pause:job.state === "running", resume:job.state === "paused" && !c.doing,
      cancel:["running","paused"].includes(job.state),
      retry:!active && c.failed > 0, current:active && !activeJob,
    };
    for (const [key, visible] of Object.entries(visibility)) el(key).hidden = !visible;
    const key = JSON.stringify(snapshot.history);
    if (key !== historyKey) {
      historyKey = key;
      el("history").replaceChildren(...snapshot.history.map(row =>
        new Option(time(row.created) + " · " + labels[row.state] + " · " + row.scope, row.id)));
    }
    el("history").value = job.id;
    el("history").hidden = snapshot.history.length < 2;
    const issueKey = job.id + ":" + job.revision + ":" + c.failed + ":" + c.verify + ":" + c.dedup;
    if (issuesKey !== issueKey) {
      issuesKey = issueKey;
      el("details").hidden = !job.issues.length;
      el("summary").textContent = "查重、失败及待核实明细（" + job.issues.length + "）";
      el("list").replaceChildren(...job.issues.map(row => {
        const li = document.createElement("li");
        li.textContent = (row.state === "verify" ? "待核实，禁止重发" : row.state === "dedup" ? "查重拦截" : "失败") +
          " · " + row.title + "（" + row.uid + "） · " + row.error;
        return li;
      }));
    }
    if (previous && !active) onSettled();
  }

  async function request(body) {
    if (busy) return;
    const current = env();
    const ticket = ++version;
    clearTimeout(timer);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    if (body) {
      busy = true;
      panel.querySelectorAll("button,select").forEach(btn => { btn.disabled = true; });
      el("warning").textContent = body.action === "create"
        ? "正在保存任务，收到云端确认前请勿关闭页面。" : "正在提交操作…";
      show();
    }
    try {
      const query = new URLSearchParams({buzz_env:current});
      if (selected && !body) query.set("id", selected);
      const response = await fetch("/api/event-import-jobs?" + query, {
        cache:"no-store", signal:controller.signal,
        ...(body ? {method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({...body,buzz_env:current})} : {}),
      });
      const data = await response.json();
      if (ticket !== version || env() !== current) return;
      if (!response.ok || !data.ok) throw Error(data.error || "未收到任务确认");
      if (body) selected = "";
      render(data);
      if (body) show();
      schedule(active ? 2000 : 15000);
    } catch (error) {
      if (ticket !== version || env() !== current) return;
      panel.hidden = false;
      el("warning").textContent = (body ? "操作未确认，请核对云端进度，勿重复提交。" : "进度暂时无法更新，正在重连。") +
        (error.name === "AbortError" ? "请求超时" : error.message);
      if (body) selected = "";
      schedule(body ? 6000 : 3000);
    } finally {
      clearTimeout(timeout);
      if (body) {
        busy = false;
        panel.querySelectorAll("button,select").forEach(btn => { btn.disabled = false; });
        if (ticket !== version || env() !== current) schedule(0);
      }
    }
  }
  function refresh(reset = false) {
    if (reset) {
      version++;
      job = null;
      selected = active = "";
      panel.hidden = true;
      el("info").hidden = true;
    }
    return request();
  }
  function focusLive() {
    if (!active && !busy) return false;
    selected = "";
    refresh();
    show();
    return true;
  }
  el("history").onchange = event => {
    selected = event.target.value;
    refresh();
  };
  el("current").onclick = focusLive;
  for (const action of ["pause","resume","cancel","retry"]) {
    el(action).onclick = async () => {
      if (!job || busy || job.env !== env()) return;
      const {id,revision,counts,env:target} = job;
      if (action === "cancel" && !window.confirm("中止这批推送？尚未开始的活动将取消，已发出的请求会等到结果返回。")) return;
      if (action === "retry" && !window.confirm("仅重试" + BuzzEnvUi.envLabel() + "环境的 " + counts.failed + " 条失败活动？成功、查重拦截、待核实及已取消的活动不会重发。")) return;
      if (target === env()) await request({action,id,revision,confirmed:action === "retry"});
    };
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh();
  });
  window.addEventListener("pageshow", event => { if (event.persisted) refresh(); });
  return {
    refresh, focusLive,
    submit(items,scope) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,"0")).join("");
      return request({action:"create",id,items,scope,confirmed:true});
    },
  };
}
