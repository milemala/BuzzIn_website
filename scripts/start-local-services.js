'use strict';

/**
 * 一键启动本地常用服务：
 * - 活动审核台 zup-event-crawl → http://127.0.0.1:8790/
 * - AI 建档代理 demo/profile-proxy → http://localhost:8788/match-card.html
 *
 * 审核台不用 8787：本机 MasterGo 会长期占用该端口。
 * 用法（仓库根目录）：npm start
 */

const { spawn, execSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const REVIEW_PORT = String(process.env.REVIEW_PORT || 8790);
const PROFILE_PORT = String(process.env.PROFILE_PORT || 8788);

const SERVICES = [
  {
    name: 'review',
    label: '活动审核台',
    cwd: path.join(ROOT, 'zup-event-crawl'),
    command: 'npm',
    args: ['start'],
    env: { PORT: REVIEW_PORT },
    port: REVIEW_PORT,
    url: `http://127.0.0.1:${REVIEW_PORT}/`
  },
  {
    name: 'profile',
    label: 'AI 建档',
    cwd: path.join(ROOT, 'demo/profile-proxy'),
    command: 'npm',
    args: ['start'],
    env: { PORT: PROFILE_PORT },
    port: PROFILE_PORT,
    url: `http://localhost:${PROFILE_PORT}/match-card.html`
  }
];

const children = [];
let shuttingDown = false;
let running = 0;

function prefixLines(tag, chunk, stream) {
  const text = chunk.toString();
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    stream.write(`[${tag}] ${line}\n`);
  }
}

function pidsOnPort(port) {
  try {
    const out = execSync(`lsof -tiTCP:${port} -sTCP:LISTEN`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    return out ? out.split(/\s+/).map(Number).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function leftoverLauncherPids() {
  try {
    const out = execSync('pgrep -f scripts/start-local-services.js', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    return out
      ? out.split(/\s+/).map(Number).filter((pid) => pid && pid !== process.pid)
      : [];
  } catch {
    return [];
  }
}

function killPid(pid, reason) {
  try {
    process.kill(pid, 'SIGTERM');
    console.log(`[launcher] 已清掉旧进程 ${pid}（${reason}）`);
  } catch {
    /* already gone */
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function freeOurPorts() {
  const seen = new Set();
  for (const pid of leftoverLauncherPids()) {
    if (seen.has(pid)) continue;
    seen.add(pid);
    killPid(pid, '上一轮一键启动');
  }
  for (const service of SERVICES) {
    for (const pid of pidsOnPort(service.port)) {
      if (pid === process.pid || seen.has(pid)) continue;
      seen.add(pid);
      killPid(pid, `占用端口 ${service.port}`);
    }
  }
  sleep(400);
  for (const service of SERVICES) {
    for (const pid of pidsOnPort(service.port)) {
      if (pid === process.pid) continue;
      try {
        process.kill(pid, 'SIGKILL');
        console.log(`[launcher] 强制清掉仍占 ${service.port} 的进程 ${pid}`);
      } catch {
        /* ignore */
      }
    }
  }
  sleep(200);
}

function startService(service) {
  const child = spawn(service.command, service.args, {
    cwd: service.cwd,
    env: { ...process.env, ...service.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32'
  });

  running += 1;
  child.stdout.on('data', (chunk) => prefixLines(service.name, chunk, process.stdout));
  child.stderr.on('data', (chunk) => prefixLines(service.name, chunk, process.stderr));

  child.on('exit', (code, signal) => {
    running -= 1;
    if (shuttingDown) {
      if (running <= 0) process.exit(0);
      return;
    }
    const reason = signal ? `signal ${signal}` : `code ${code}`;
    console.error(`[launcher] ${service.label} 已退出（${reason}）。`);
    if (running <= 0) {
      console.error('[launcher] 两个服务都已退出。');
      process.exit(typeof code === 'number' ? code : 1);
    }
  });

  children.push(child);
  return child;
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
  }
  setTimeout(() => process.exit(exitCode), 400).unref();
}

process.on('SIGINT', () => {
  console.log('\n[launcher] 收到中断，正在停止…');
  shutdown(0);
});
process.on('SIGTERM', () => shutdown(0));

console.log('[launcher] 正在启动本地服务…');
console.log('[launcher] 审核台不用 8787（那是 MasterGo），改走 8790。');
freeOurPorts();

for (const service of SERVICES) {
  console.log(`[launcher] ${service.label} → ${service.url}`);
  startService(service);
}

setTimeout(() => {
  console.log('');
  console.log('========================================');
  console.log('需要时在浏览器打开：');
  console.log(`  活动审核台  ${SERVICES[0].url}`);
  console.log(`  AI 撮合     ${SERVICES[1].url}`);
  console.log('不要打开 http://127.0.0.1:8787/  （MasterGo，不是审核台）');
  console.log('Ctrl+C 可同时关掉两个服务');
  console.log('========================================');
  console.log('');
}, 1200);
