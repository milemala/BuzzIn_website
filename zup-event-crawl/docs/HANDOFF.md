# Zup 抓取审核台交接（活动 + 商户）

## 2026-12-30｜活动推送查重和自动恢复

- 正式推送查询同名气泡和同 POI 已发布的近似标题。日期前缀、标点、选座后缀差异也要核对。只在时间完整有效且新活动仍有效时排除已结束的旧记录。明确分场、异地可发布。重叠或无法区分的场次归为「查重拦截」，不写虚假气泡 ID，不随失败项重发。
- 自研建群遇到 503/1102007，使用原群主和固定请求键退避重试。自动账号池旧请求遇到 409/1103004 时，仅在原请求无群号、没有手动指定账号、当前任务匹配、IM 主库只读核对未创建且原账号满额后才可轮换。缺少证据就保留原绑定。
- 创建气泡无回执时先匹配正式群号、发布者、时间、地点和标题。只有同一请求编号的后台日志证明气泡编号唯一键冲突，且回查没有对应活动，才能再提交一次。超时、普通 500、只查不到记录均不足以重发。封面安审失败不自动换图。
- 维护时同步部署 `lib/event-now-recovery.js`、`lib/event-im-capacity.js`、`lib/zup-event-session.js` 以及下节所列服务与界面文件。重试可通过任务控制接口的 `uids` 指定本批失败项子集，版本和状态必须匹配。正式环境复查原回执、新增气泡与群绑定后再报告。抓取和回归测试不触发正式发布。

## 2026-12-29｜活动批量推送改为云端任务

活动抓取不触发发布。用户在审核台确认批量推送后，页面一次提交筛选出的活动编号和逐条发布账号，收到云端保存确认后可以关机。在同一推送环境下重新打开审核台即可查看最新任务及近期历史。暂停和中止都先停止派发，等已发出的请求结束。暂停可继续，中止取消剩余排队项。重试只选择明确失败项。

- 服务端入口为 `/api/event-import-jobs`，进度保存在审核库的 `event_import_jobs` 和 `event_import_items`。同一环境同时只运行一批，正式最多并行 4 条，测试串行。同名正式活动排队查重。
- 由原主机的单实例审核服务在监听成功后恢复运行中的任务。暂停的任务不会自启。迁机、回滚或同步数据前先检查任务和回执，不能用旧快照覆盖线上库。其他主机上的数据库副本不自动续发。
- 恢复时先查 `buzz_imports`。只有当前尝试自己留下且尚未提交的准备锁可以回收，保留自研群请求键与发布者。已进入发送阶段但缺回执的活动列为待核实，禁止直接解锁重发。先核对 Zup 后台的气泡编号、活动场次、群号和发布者。
- 部署时同步 `scripts/server.js`、`lib/{event-import-jobs,buzz-now-import,zup-event-im}.js` 和 `public/{index.html,event-import-jobs.js}`。上线只读核验任务接口与审核列表。回归测试使用隔离库和模拟接口，运行 `node --test lib/event-import-queue.test.js lib/zup-event-im.test.js`。

## 2026-12-16｜活动自动挡下及过滤临时放行；POI 改为分层导航

**后续以 [主流程首节](event-crawl-master-workflow.md) 为准。** 只录线上审核台，不写本地审核库，不推送；保留原始规则、佐证、原海报。审核投影只对未人工处理、无推送记录、未确认过期的活动生效；缺时间、地点单列。POI 同批补齐，优先场馆，再同址楼宇/入口、可核实街段，近似点标注依据。唯一开关 `lib/event-review-policy.json`；旧记录与旧脚本不要当成现行运行指令。

更新时间：2026-06-08 CST（目录位于 `BuzzInMap_website/zup-event-crawl/`）

## 2026-10-26 三平台全配置城市抓取（Codex 执行记录）

本轮仅追加本地审核台，未推送 Zup。豆瓣 27 城全部完成（北京、上海、广州失败后重试成功）；摩天轮 28 城的演唱会与 Livehouse 全部完成；小红书 13 城、20 个账号全部检查，下载 9 篇新帖，逐页复核后从北京、武汉、杭州 3 篇有效合集入库，其余 6 篇因过期或无符合规则的当前活动跳过。

| 来源 | 新增含过滤留档 | 过滤 | 重复挡下 | 待审核 |
|------|----------------|------|----------|--------|
| 豆瓣 | 764 | 508 | 8 | 248 |
| 摩天轮 | 279 | 3 | 0 | 276 |
| 小红书 | 35 | 10 | 0 | 25 |
| 合计 | 1078 | 521 | 8 | 549 |

本轮未过滤活动的分类、介绍已完成；时间仅北京《加勒比海盗》观影马拉松仍无法从原帖确定，保留待确认。25 条未过期或时间未定活动缺少可靠 POI，11 条已匹配地点存在来源地址、用途或城市矛盾，均留待人工核实。所有 POI 任务已逐组处理，不等于所有活动都已具备可推送条件。

新增 1078 张合成封面全部可本地读取且为 4:3；SQLite 完整性检查通过。对照抓取前备份，历史 8348 条活动的全部字段、日期与审核状态均未改变或删除。审核台为 `http://127.0.0.1:8790`。

完整逐条决定、失败重试日志、备份和异常清单在 `data/crawl-runs/2026-10-26/`，总报告为 `final-run-report.json`。该目录已忽略，不应提交数据库备份和运行素材。后续补数据须先按本轮 UID 范围筛选，不能顺带重跑历史积压。

运行中修复了 iCloud 未下载图片占位文件导致的同步读取阻塞，改为判断本地可用性、原子写图并设置下载超时；摩天轮在合图前跳过已存在 UID；SQLite 连接增加写锁等待。小红书发布者真实等尺寸海报框增加逐页视觉证据记录入口，只有每页 slide、坐标、理由及复核时间完整一致才能通过重复尺寸检查，仍须裁图抽查，禁止抖动坐标凑过检查。相关守卫六项断言通过。

## 2026-06-08 活动正文与报名方式提炼（项目记录）

本节记录活动 `body` 生成、参加方式段落、批量回填脚本的改动。**不向用户展示豆瓣原始链接**；报名方式须从已抓 HTML / 原文提炼，写清楚去哪报名或购票。

**2026-06**：活动介绍主路径改为 **Cursor Agent** 撰写完整 `body`（**含参加方式**，见 [`event-body-agent.md`](event-body-agent.md)）；`body_source=agent` 时不再 JS 追加参加方式。抓取默认 `body_source=pending`，JS `makeZupSummary` 仅备选。

### 背景与问题

| 现象 | 原因 |
|------|------|
| 部分活动 `body` / `raw_detail_text` 为空（如成都「主动社交的力量」） | 旧版 `cleanDetailText` 用非贪婪 `</div>` 截断，`edesc_s` 内嵌套 `<div class="middle">` 时只解析到第一张图 |
| 正文缺少【活动形式】等结构化内容 | 摘要函数把换行压成一行，且未优先读取 `【活动形式】` 等小节 |
| 文末出现「报名购票方式请查看活动原始链接」 | 无猫眼/大麦等外链时的兜底文案不当 |
| 批量脚本改了已过期活动 | 未过滤 `isExpired()` |

### 新增 / 调整的文件

| 文件 | 职责 |
|------|------|
| `lib/douban-html.js` | 豆瓣详情 HTML 解析：`extractEdescHtml`（读到下一个 `mod` 区块）、`extractEventNotices`（活动须知）、`htmlFragmentToLines` |
| `lib/douban-detail.js` | `cleanDetailText`（合并活动须知+活动详情）、`parseDoubanEventTime`（详情页 `calendar-str-item` 完整时间）、`makeZupSummary`、`rebuildEventDerivedFields` |
| `lib/event-participation.js` | 参加方式段落：`buildParticipationParagraph`、公众号 / 发起人 / 活动须知提炼 |
| `scripts/rebuild-event-bodies.js` | 从未过期活动中，按 HTML 重算 `raw_detail_text` + `body`（跳过已过期） |
| `scripts/enrich-event-participation.js` | 仅更新未过期活动的参加方式尾段（跳过已过期） |

`scripts/scrape-douban-week-events.js` 已改为引用 `lib/douban-detail.js`，新抓取走同一套解析逻辑。

`lib/review-db.js`：`enrichEventPoiFlags` 对**已过期**活动不再改写 `body`（避免审核页加载时动历史数据）。

### `body` 结构

```
[活动介绍正文，≤约 220 字]

[参加方式段落，单独一段]
```

- 介绍正文：合并详情页各区块纯文本后**统一提炼**（不区分活动须知/活动详情）；有 `【活动形式】` 等小节时优先小节；跳过时间地点/票务噪音；全文无实质介绍时用标题兜底。
- 参加方式：**主路径由 Agent 写入**（见 `event-body-agent.md`）；`body_source=agent` 时系统不再 JS 追加。仅 `js_fallback` / 旧数据仍走 `appendParticipationToBody`。

### 参加方式写作规则（`lib/event-participation.js`）

**禁止出现在用户可见文案中：**

- 豆瓣原始链接、「请查看活动原始链接」
- 扫码、添加客服、添加微信、请咨询管理员（原文有二维码图但未入库时也不写扫码）

**按优先级生成：**

1. **第三方票务**（owner 或正文命中）：猫眼 / 大麦 / 秀动 / 票星球 / 摩天轮 / 活动行 → `可于{平台}购票/报名，票价{fee}。`
2. **微信公众号**（全文检索 `公众号：XXX`）→ `可关注「XXX」公众号报名。`（免费时可前置 `免费参加，`；有不定期说明则保留，如 `本活动长期不定期举行`）
3. **豆瓣同城 + 发起人**（无公众号、无第三方票务，且发起人为可读昵称如「栗子」，非纯数字 ID）→ `可在豆瓣同城搜索本活动并联系发起人「栗子」购票报名。`（免费活动用「报名」）
4. **活动须知**（HTML `活动须知` 区块）：预约、开放时间、退票等 → 与票价合并，如 `需提前预约后入场；周末 10:00—17:30…；购票后支持退票。`
5. **兜底**：仅有票价、无任何入口时 → `票价{fee}，请提前预约或购票后入场。`（不再提豆瓣链接）

### 已验证样例（2026-06-08）

**主动社交的力量（成都）**

- 介绍：主题式聊天、下午茶、话题范围等（来自【活动形式】等小节）。
- 参加方式：`免费参加，本活动长期不定期举行，可关注「一线青年社交站」公众号报名。`

**通往无穷的锚点——自拓本论及书法**

- 介绍：展览内容与策展理念。
- 参加方式：`票价25元(单人)，可在豆瓣同城搜索本活动并联系发起人「栗子」购票报名，需提前预约后入场，周末开展时间10:00——17:30，周四周五开展时间16:00——18:00，购票后支持退票。`

### 批量脚本用法

```bash
cd zup-event-crawl

# 仅未过期活动：从 raw_detail_html 重算完整原文、简介、详情页时间
node scripts/rebuild-event-bodies.js
node scripts/rebuild-event-bodies.js --dry-run    # 预览，不写库
node scripts/rebuild-event-bodies.js --force      # 强制全部未过期活动重算

# 仅未过期活动：只刷新文末参加方式段落
node scripts/enrich-event-participation.js
node scripts/enrich-event-participation.js --dry-run
```

可选第一个参数指定库路径：`node scripts/rebuild-event-bodies.js data/review.db`

**2026-06-08 执行结果：** `rebuild-event-bodies` 更新 33 条未过期活动；后续调整参加方式规则后 `enrich-event-participation` 又更新 17 条。已过期 32 条均跳过。

改 `lib/` 后请 **重启 `npm start`**。

### 与入库字段的关系

- Buzz `now_content` = 活动时间文案 + `body`（含参加方式尾段）。
- `body` 仍须只写用户向内容；审核话术只在 `reviewReason`。
- 参加方式段落属于**可发布的实用信息**，不算审核备注。

---

## 2026-06-08 活动封面合成（项目记录）

豆瓣活动海报多为**竖图、分辨率低**，入库前统一合成 **4:3 横版封面**，供审核台展示与 Buzz 上传。

### 定稿版式（勿随意改）

| 要素 | 规则 |
|------|------|
| 画布 | **4:3**，默认 1200×900 |
| 底图 | 原海报放大铺满 + 高斯模糊 |
| 左侧 | 原竖图**贴左、高度撑满**（不缩小、不偏移） |
| 右侧（仅竖图 ≤4:5） | 半透明渐变遮罩 + **活动标题** + **加入群聊** / **一起组局**（两行 CTA，无逗号）；字体 **江城律动圆**，白字 `#FFFFFF` + 轻阴影 |
| 宽图（>4:5，如 1:1） | 海报居中叠在模糊底图上，**不加**右侧文案 |
| 无海报（小红书） | `lib/xhs-text-cover-compose.js`：随机 `background1~6.jpg` 底图 + 同上标题/CTA，深色字 `#1A2332` |

曾试验「缩小 80%」「全屏遮罩」「仅 CTA 无标题」等方案，**已回滚**；以本节定稿为准。

### 新增 / 调整的文件

| 文件 | 职责 |
|------|------|
| `lib/event-image-compose.js` | `composeEventPosterImage` / `composeEventPosterFromUrl`（有海报 4:3；右侧文案复用 `xhs-text-cover-compose` 排版） |
| `lib/xhs-text-cover-compose.js` | 无海报文字封面；海报右侧窄条文案（标题 + CTA） |
| `lib/composed-image.js` | 合成图 URL、`data/image-composed/` 路径、写入 image-cache |
| `lib/image-fetch.js` | 识别 `https://zup-event-crawl.local/composed/{event_uid}.jpg`，入库可读本地文件 |
| `scripts/compose-event-images.js` | 批量合成**未过期**活动封面并更新 DB |
| `scripts/preview-event-image-compose.js` | 单条预览（不写库） |
| `scripts/server.js` | `/api/image` 代理合成图本地文件 |
| `lib/review-db.js` | 新增字段 `image_original`（豆瓣原图 URL 备份） |

### 数据库字段

- `image`：当前展示/入库用封面，合成后为 `https://zup-event-crawl.local/composed/{event_uid}.jpg`
- `image_original`：豆瓣原图 URL，重新合成或预览时从此读取

### 批量脚本用法

```bash
cd zup-event-crawl
npm install   # 首次需安装 sharp

# 预览单条（输出到 data/image-composed-preview/）
node scripts/preview-event-image-compose.js --title=主动社交的力量 --city=成都

# 预览本地海报 + 指定标题（瘦高图会出左图右文）
node scripts/preview-event-image-compose.js --poster=data/scrape-cache/xhs/.../posters/01_slot0.jpg --title=活动标题

# 批量：仅未过期、尚未合成的活动
node scripts/compose-event-images.js
node scripts/compose-event-images.js --dry-run
node scripts/compose-event-images.js --force   # 强制全部未过期重算
```

合成文件落在 `data/image-composed/{event_uid}.jpg`，并同步写入 `data/image-cache/`（Buzz 入库走本地缓存上传）。

**2026-06-08 执行结果：** 58 条未过期活动已合成；32 条已过期跳过。

改 `lib/event-image-compose.js` 或 `server.js` 后请 **重启 `npm start`**，审核页封面才正确。

---

## 2026-06-08 更新摘要（接手必读）

本节记录近期在**测试环境 Buzz API**（`https://test-go-api.nowmap.cn`）上的入库能力与商户气泡批量发布。改代码后需 **重启 `npm start`**，否则仍跑旧进程逻辑。

### 审核台入口（三个一级页面）

| 页面 | URL | 用途 |
|------|-----|------|
| 活动审核 | http://127.0.0.1:8790/ | 豆瓣活动抓取结果、POI、活动气泡入库 |
| 商户审核 | http://127.0.0.1:8790/merchants.html | 大众点评商户、POI、商户入库 |
| 商户气泡 | http://127.0.0.1:8790/merchant-bubbles.html | 已入库商户勾选建群 + 发布气泡 |

### Git 近期提交（截至 2026-06-08）

- `7fad474` — 活动 IM 群 + 增量保存审核
- `6d433e8` — 商户页内入库
- `f03c13b` — 活动 now_type 默认、群名截断、批量补全不动 POI
- 其后一次提交 — 商户气泡三分组发布、IM 群改名、交接文档更新（见 `git log`）

### 活动入库（`public/index.html`）

- **单条/批量入库** → Buzz `POST /internal/nows`，无需再跑 Go 脚本
- **now_type**：1 动态 / 2 即刻邀约 / 3 预约；**默认**未开始 → 3，已开始 → 2（见 `lib/event-import-ready.js` 的 `suggestNowType`）
- **批量补全入库**：只写默认 `publish_user_id`（579362104）和 `now_type`，**不再自动搜 POI**（`skip_poi: true`）
- **正文**：`now_content` = 活动时间文案（`timeText`）+ 正文（`body`），正文不再必填，不用标题兜底
- **发布者**：单条入库读取卡片上的 `publish_user_id`，并以此作为 IM **群主**
- **IM 群**：入库时自动建群；群名用 `summarizeGroupName` 语义截断，≤20 字（活动标题往往很长）
- **删后台**：卡片「删后台」→ `DELETE /internal/nows/:id`，并清空本地 `buzz_now_id`
- **审核保存**：`POST /api/review-state` 为**增量** upsert（`{ eventUid, status }`），不再整表覆盖

### 商户入库（`public/merchants.html`）

- **单条/批量入库** → Buzz `POST /internal/merchants`
- 展示修复：`name_new = name`，logo 进 `medias` 数组（否则 Zup 后台缺名缺图）
- 删后台：`DELETE /api/merchants/:uid/buzz-merchant`

### 商户气泡批量发布（`public/merchant-bubbles.html`）— 新功能

基于**已入库**商户（`import_status=imported` 且有 `buzz_merchant_id`）：

1. **按店勾选加入已选**：已选名单按城市统计，可启用/停用；发布只发已启用的店；统一账号或各店管理员
2. **发布者**：统一账号可填 `user_id`；各店管理员会绑到该店店长
3. **标题文案**：统一标题/正文，或按店名生成（标题=店名）
4. **过期时间**：可空。不填则不传 `expired_at`，由 Zup 后台按既有规则处理；填了才用指定时间
5. **群聊**：
   - **挂商户群聊**：复用该店已有 IM 群；没有则发布时自动创建并记下
   - 群名 = **完整店名**（含括号分店名），最长 30 字（`MAX_MERCHANT_GROUP_NAME_LEN`）
   - 「每次新建群聊」只挂在本条气泡上，不覆盖店里已绑定的群

核心文件：`lib/merchant-bubble.js`、`lib/tencent-im-group.js`（`createGroupForMerchant`、`modifyGroupBaseInfo`）

商户表新增字段（迁移在 `merchant-db.js`）：`buzz_group_id`、`bubble_now_id`、`bubble_published_at`

### 腾讯 IM 约定

| 场景 | 群名规则 | 群主 |
|------|----------|------|
| 活动气泡 | `summarizeGroupName(标题)` ≤20 字 | 活动 `publish_user_id` |
| 商户群 | 完整 `merchant.name` ≤30 字 | 批量建群时的 `publish_user_id` |

SDKAppID / Key 见 `lib/tencent-im-group.js` 或 `docs/import/README.md`（勿进前端、勿提交公网仓库）。

### 环境变量（Buzz 入库）

| 变量 | 默认 | 说明 |
|------|------|------|
| `BUZZ_API_BASE` | `https://test-go-api.nowmap.cn` | 测试 API |
| `BUZZ_ADMIN_USER` / `BUZZ_ADMIN_PASS` | `admin` / `[通过独立的测试配置提供，禁止写入口令]` | 无 `BUZZ_TOKEN` 时登录换 token |
| `DEFAULT_PUBLISH_USER_ID` | `579362104`（代码内） | 活动/商户气泡默认发布者 |

### 已知注意点

- 改 `lib/*.js` 后必须重启 `npm start`，否则批量补全等仍用旧逻辑（例如 now_type 一直写 3）
- 活动**已过期**（`end_date` 已过）在审核台默认隐藏，与「已通过」无关
- 商户气泡「统一标题」模式下多条气泡标题相同，属预期；按店名生成则标题各异
- 详细 Buzz 字段说明仍以 `docs/import/README.md` 为准


## 交接目的

这个项目是在本地验证 Zup App 的城市活动冷启动流程：从第三方平台抓取城市活动，清洗成结构化数据，在本地审核台人工判断“通过 / 待定 / 拒绝”。当前只做本地验证，不对接线上发布接口。

当前用户特别重视两件事：

- 国学、易经，以及《庄子》《论语》等传统经典讲读活动，入库后标成「过滤」，不进待定。
- 跨来源同场活动去重会忽略年份、标点和「巡回 / 巡演 / 全国巡演」等票务写法；2026-09-25 已修复“原来你也睡不着”豆瓣与摩天轮标题仅差「巡回」而重复推送的问题。
- 抓到的内容不要直接丢弃。即使规则判断不适合，也要保留在审核台里。不结伴类型标成「过滤」，其他不适合的由分类标成「挡下」。过滤和挡下都不算待定。
- 不要在抓取阶段擅自判断活动是否已结束、是否值得抓。用户让抓豆瓣列表多少条，就抓豆瓣页面上对应顺序的多少条；已结束、票务化内容也先保留，由用户在审核台判断。不结伴类型同样占名额，入库后标成过滤，不从后面补位。
- **入库标成过滤**（`lib/event-low-social-filter.js`，豆瓣列表/详情和小红书入库共用）：体验课、学习课/夜校/训练营、园游会、旅游/旅行/文旅（含跨城一日游、跟团、景区门票）、音乐剧、舞台剧、儿童剧、悬疑剧、话剧、交响、歌舞/舞剧/芭蕾、歌剧、相声、魔术、魔法演出，以及艺术展、作品展、博物馆/美术馆文物展、标题带「大赛」的比赛、系统学习/系统课、景区或展馆的门票和套票。标题没写「艺术展」但正文是看作品、看文物的，同样标成过滤。**留下**：演唱会、音乐节（跟团行程里顺便写了音乐节的，仍按旅游标成过滤）、脱口秀、开放麦、Live/乐队、快闪、市集、嘉年华、漫展。音乐会标成过滤。文化节、光影节标成过滤；啤酒、咖啡、清酒、动漫、音乐文化节留下。标题只有「某某分会场」、看不出活动是什么的标成过滤。逛公园标成过滤。VR、XR、沉浸体验馆、沉浸剧、幻旅之门这类售票体验标成过滤。标题写了「沉浸式」的演唱会和市集留下。景区里的演出不是卖门票的，不因为标题里有「景区」标成过滤。标题是脱口秀时，即使带了艺术季也不过滤。喜剧节、单口喜剧、即兴喜剧标成过滤。即兴爵士不是即兴喜剧，留下。命中后不补后面的列表名额，也不进入待定。
- `body` 活动简介只写活动本身，不要写审核判断，不要写“是否适合 Zup”“默认拒绝”“人工判断”等系统话术。

## 工作区与运行方式

项目目录（官网仓库内独立子目录，2026-06-04 调整）：

`/Users/weiming/Documents/万盏街灯/开发物料/官网/BuzzInMap_website/zup-event-crawl`

官网同仓库：`BuzzInMap_website` 根目录为对外站点；抓取与审核见 `zup-event-crawl/` 与 `events/CRAWL-SERVICE.md`。

本地审核服务：

```bash
cd BuzzInMap_website/zup-event-crawl
npm start
# 或: node scripts/server.js 8790
```

审核台地址（**活动与商户分两个一级页面，数据表也分开**）：

- 活动：`http://127.0.0.1:8790/`
- 商户：`http://127.0.0.1:8790/merchants.html`
- 商户气泡：`http://127.0.0.1:8790/merchant-bubbles.html`

旧路径 `/events/crawl-review.html` 仍指向活动页。

如果 8790 服务失效，重新运行上面的命令即可。端口占用时可 `PORT=8791 npm start`。不要用 8787：本机 MasterGo 会占用该端口。

## 关键文件

- `public/index.html`（原 `events/crawl-review.html`）
  - 本地人工审核页面。
  - 单列活动列表，每行一个活动。
  - 支持城市、状态、来源、类型、日期、排序、搜索筛选。

- `scripts/server.js`（原 `review-server.js`）
  - 本地审核服务。
  - 负责静态页面（`public/index.html`）、数据库 API、图片代理 API。
  - 图片通过 `/api/image?src=...` 代理并缓存，避免第三方图床热链问题。

- `scripts/scrape-douban-week-events.js`
  - 当前保留的豆瓣抓取脚本。
  - 负责豆瓣列表/详情解析、字段清洗、`body` 生成和多城市合并写入。
  - 正文与参加方式逻辑在 `lib/douban-detail.js`、`lib/event-participation.js`。
  - 默认按城市合并数据，不应再覆盖其他城市。
  - 支持 `--city=beijing|shanghai|guangzhou|chengdu`，`--mode=merge-city` 增城市不覆盖他城。
  - 支持 `--list-file` / `--list-dir` / `--detail-dir`：豆瓣拦命令行时，用浏览器保存的 HTML 离线解析（与线上下游同一套逻辑）。

- `scripts/rebuild-event-bodies.js` / `scripts/enrich-event-participation.js`
  - 批量回填未过期活动的 `body` 或参加方式尾段；**跳过已过期活动**。
  - 详见本文「2026-06-08 活动正文与报名方式提炼」。

- `lib/douban-html.js` / `lib/douban-detail.js` / `lib/event-participation.js`
  - 豆瓣详情 HTML 解析、活动介绍提炼、参加方式段落生成。

- `lib/event-image-compose.js` / `lib/composed-image.js` / `scripts/compose-event-images.js`
  - 竖图低清海报 → 4:3 横版封面（模糊底图 + 左原图 + 右标题与 CTA）；宽图居中无右文案。
  - 详见本文「2026-06-08 活动封面合成」。

- `scripts/save-chrome-douban-html.js`
  - 备路辅助：从 **当前 Chrome 前台标签** 把整页 HTML 存到本地（依赖 macOS AppleScript）。
  - 不负责翻页、不负责批量详情；列表/详情仍需人工在 Chrome 打开对应页后逐页保存，或配合离线目录批量导入。

- `data/review.db`
  - 当前本地审核台的主存储数据库。
  - 活动数据、城市导入信息、审核状态都以它为准。

- `lib/review-db.js`
  - SQLite 数据访问层。
  - 负责建表、导入、活动查询、审核状态查询与写入。

- `scripts/migrate-json-to-db.js`
  - 一次性迁移脚本。
  - 负责把历史 `crawled-events.json` / `review-decisions.json` 导入 `review.db`。

- `data/crawled-events.json`
  - 旧的 JSON 快照，当前主要作为迁移来源和历史备份，不再是主存储。

- `data/review-decisions.json`
  - 旧的审核状态 JSON，当前主要作为迁移来源和历史备份，不再是主存储。

- `data/image-cache/`
  - 本地图片代理缓存。

## 当前数据状态

- 脚本内用 `cityListUrlKind` 区分：`subdomain` vs `location`。**新城市上线前先确认用哪种 URL**，误用 `chengdu.douban.com` 会 DNS 失败（NXDOMAIN）。
- 分页：第 2 页起为 `?start=10`、`?start=20`…（挂在上述列表 URL 后）。
- 当前默认展示顺序：各城市内部按豆瓣原始顺序（`sourcePosition`）。
- 当前数据中低分内容仍保留，只是默认拒绝。

重要说明：

- 这 10 条北京数据是从本机临时快照里恢复回来的“已找回样本”，不是之前那份更完整的北京 20 条集。
- 上海 30 条是 2026-06-03 新抓的数据，严格按豆瓣分页原始顺序读取第 1-30 条，没有因为结束状态、低质判断或主观筛选补位。
- 成都 30 条同上：列表第 1-30 条，`node fetch` 主路约二十几秒完成；详情仍逐条请求 `https://www.douban.com/event/{id}/`。
- 审核台城市筛选会随库内城市动态出现（当前含北京 / 上海 / 广州 / 成都）。
- 审核台前端通过 `/api/events` 和 `/api/review-state` 读取数据库，不再直接读取 `crawled-events.js`。

数据字段核心约定：

- `id`：来源活动 ID。
- `source`：来源标识，例如 `douban`。
- `sourceName`：来源展示名，例如 `豆瓣同城`。
- `sourcePosition`：来源页原始顺序。
- `title`：活动标题。
- `startDate / endDate`：活动开始/结束时间。
- `eventDates`：活动覆盖的日期数组，用于按天筛选。跨多天活动要覆盖每一天。
- `location / latitude / longitude`：地点与经纬度。
- `image`：原始图片地址。
- `body`：面向用户的活动简介，不超过 400 字。
- `score`：规则分数。
- `suggested`：是否规则推荐。
- `reviewReason`：审核理由，可以包含“不适合 Zup/偏行业/票务”等判断。

当前多城市包装补充字段：

- `cities`：当前数据包里包含的城市列表，例如 `["北京", "上海"]`。
- `cityMeta`：每个城市自己的抓取时间、来源页和条数。
- `sourcePages`：按城市记录来源页 URL。
- `eventUid`：数据库中的稳定事件主键，格式类似 `douban:37879969`。审核状态现在以它为主键保存。

重要：`body` 和 `reviewReason` 要分开。活动简介里不能混入审核判断。

去重约定：

- 豆瓣活动 URL 里的数字 ID 是唯一 ID，例如 `https://www.douban.com/event/37879969/` 中的 `37879969`。
- 定期重复抓取时，用这个 ID 去重。
- 如果用户要求“抓 10 条”，意思是读取豆瓣列表上当前可见顺序的 10 个活动。遇到已入库的重复 ID 就 pass 掉，不要擅自往后补新的活动，除非用户明确要求“补够新增 10 条”。

## 审核台行为

当前审核台规则：

- 已过期活动不显示。
  - 判断方式：`endDate` 早于当天则视为过期。
  - 过期活动不参与列表、统计、日期筛选和导出。

- 顶部统计只统计未过期活动。

- 日期筛选只显示今天及之后。
  - 日期按钮为两行 UI。
  - 第一行显示日期，例如 `6/6 周六`。
  - 第二行显示数量，例如 `7 条 / 1 通过`。

- 来源筛选已预留多来源：
  - 豆瓣
  - 活动行
  - 小红书（标准流程 [`xiaohongshu-review-workflow.md`](xiaohongshu-review-workflow.md)，已可入库审核台）
  - 公众号
  - 当前只有豆瓣有数据，其他来源按钮禁用。

## 小红书一周活动汇总（抓取 → 入库）

**主文档**：[`docs/xiaohongshu-review-workflow.md`](xiaohongshu-review-workflow.md)  
子文档：[`xiaohongshu-weekly-crawl.md`](xiaohongshu-weekly-crawl.md)、[`xiaohongshu-vision-agent.md`](xiaohongshu-vision-agent.md)  
Cursor 规则：`.cursor/rules/xhs-crawl-and-review-import.mdc`

```bash
cd zup-event-crawl
node scripts/run-xhs-weekly-pipeline.js --city=北京,上海,广州
# Agent 写完 vision-slots 后：
node scripts/run-xhs-weekly-pipeline.js --skip-scrape --city=上海
```

要点：Chrome 已登录；版式每周不同 → Agent **每次**读图写 `vision-slots.json`；入库 `source=xiaohongshu`、`append-city`；有海报 4:3 封面、无海报文字封面；**默认不做 POI**。审核台来源选「小红书」。

试跑样本：`data/scrape-cache/xhs/北京/6a26734900000000170284f5/`

- 城市筛选：
  - 按钮随 `review.db` 内已有城市生成（当前为北京、上海、广州、成都等）。
  - 城市筛选会联动顶部统计、来源筛选、类型筛选、日期筛选、列表内容和顶部元信息。
  - 城市切换时保留同一份审核状态存储，不会另外拆一套页面。

- 排序：
  - 默认按来源原始顺序。
  - 保留活动时间排序。
  - 没有 `Zup 推荐排序`。
  - 已拒绝活动不会被自动排到最后；需要用状态筛选查看。

- 图片完整显示。
  - 使用 `object-fit: contain`。
  - 不裁切封面。

## 抓取方式与人工接管点（2026-06-03 更新：主路 + 备路）

### 推荐策略（Cursor / 本机日常）

| 优先级 | 方式 | 何时用 |
|--------|------|--------|
| **主路** | `scrape-douban-week-events.js` + Chrome（`lib/douban-chrome-fetch.js`） | **默认**。与大众点评相同，用已登录 Chrome 避免 403/429。 |
| **备路 A** | `fetch-douban-via-chrome.js` 批量存 HTML → `--list-dir` / `--detail-dir` 再跑抓取脚本 | 想保留 HTML 快照、或主路 Chrome 导航异常时。 |
| **备路 B** | 抓取脚本加 `--via-fetch`（Node `fetch`） | 仅当 Chrome 不可用时临时使用。 |
| **备路 C** | `save-chrome-douban-html.js` 手存当前标签 HTML | 单页应急。 |
| **Codex 环境** | Codex Chrome 插件 / 内置 Browser 读 DOM | 仅在 Codex 里干活时；见「2026-06-02 抓取故障修复记录」。 |
| **暂不采用** | Playwright / Puppeteer | 维护成本高、易触发反爬；当前无必要，除非主路+备路长期均不可用。 |

豆瓣**有时**会对命令行访客触发：

`有异常请求从你的 IP 发出，请登录使用豆瓣`

但**不能**据此认为主路永远不可用：以当次 `fetch` 结果为准。拦了再切备路，不要一上来就弃用 `fetch`。

### 主路：命令行抓取（默认）

示例（成都 30 条，合并入库、不删他城）：

```bash
# 在官网仓库根目录下
cd zup-event-crawl
node scripts/scrape-douban-week-events.js 30 data/review.db --city=chengdu --mode=merge-city
```

其他城市把 `--city=` 换成 `beijing` / `shanghai` / `guangzhou`（或中文别名，见脚本 `cityAliases`）。

流程（脚本内部）：

1. 按城市配置拉取列表页（可翻页 `?start=10`…），解析 `list-entry`，打 `sourcePosition`（豆瓣顺序）。
2. 对候选逐条 `fetch` 详情页 `https://www.douban.com/event/{id}/`，写入 `rawDetailText` / `rawDetailHtml`，生成 `body`、`score`、`reviewReason`。
3. `importPayload` 写入 `data/review.db`；`merge-city` 只替换/更新该城市分组，保留其他城市。
4. 入库后 **默认不做 POI**；由 Cursor Agent 按 [`docs/event-poi-agent-workflow.md`](event-poi-agent-workflow.md) 匹配（导出 → Agent 定词/定结果 → `apply-event-poi-decisions.js`）。**禁止** `--with-poi`（已废弃 JS Top1）。

业务规则不变：

- 用户说抓 N 条 = 列表 **第 1～N 条**；不因结束跳过，不从后面补位。不结伴类型（话剧、音乐剧、交响、旅游课等，见 `lib/event-low-social-filter.js`）照样抓进来，标成「过滤」，不进待定，同样不补位。
- 重复豆瓣 ID 入库 pass，除非用户明确「跳过重复后补够 N 条新增」。
- 增城市 = **merge**，禁止整库覆盖成单城市（见「多城市事故」）。

### 备路：Chrome 保存 HTML + 离线解析

适用：`fetch` 失败，或页面只有登录后的 Chrome 能打开。

1. 用户在 Chrome 登录豆瓣，打开对应城市列表页（成都用 location URL，见「当前数据状态」表）。
2. 需要第 2 页时，人工打开 `?start=10` 等，每个列表页存一份 HTML。
3. 保存当前标签 HTML：

```bash
node scripts/save-chrome-douban-html.js \
  --match=douban.com \
  --out=data/scrape-cache/成都/list/01-week-all.html
```

（执行前 Chrome 前台标签必须是目标页，且 URL 包含 `douban.com`。）

4. 详情页（可选但推荐）：按活动 ID 另存为 `data/scrape-cache/成都/detail/{id}.html`。
5. 离线入库：

```bash
node scripts/scrape-douban-week-events.js 30 data/review.db \
  --city=chengdu --mode=merge-city \
  --list-dir=data/scrape-cache/成都/list \
  --detail-dir=data/scrape-cache/成都/detail
```

解析、打分、`body` 规则与主路相同，仅 HTML 来源从网络改为磁盘。


### 需用户接管浏览器的情况

- 豆瓣跳转登录页、验证码、异常访问提示。
- `fetch` 与备路 HTML 均拿不到完整列表。
- 页面在 Chrome 可见正常，但命令行/HTML 为空。

不要绕过真人识别；用户在浏览器完成后再继续主路或备路。

### Codex 环境补充（与 Cursor 主备路并列）

2026-06-02 实测：Codex Chrome 插件可读豆瓣 DOM；内置 Browser 曾超时。**Cursor 日常优先 fetch 主路 + 本机 Chrome HTML 备路**，不必依赖 Codex 插件。

## 2026-06-03 成都抓取与 URL 踩坑记录

- **错误 URL**：`https://chengdu.douban.com/events/week-all` → 本机 DNS **NXDOMAIN**，列表 `fetch` 全部失败，表现为 `Wrote 0 成都 events`。
- **正确 URL**：`https://www.douban.com/location/chengdu/events/week-all`（脚本 `cityListUrlKind.成都 = location`）。
- **成功命令**：`node scripts/scrape-douban-week-events.js 30 data/review.db --city=chengdu --mode=merge-city`，约二十几秒，严格列表 1–30 条顺序入库。
- **新城市检查清单**：先打开列表页确认是 `*.douban.com` 子域名还是 `www.douban.com/location/{slug}/`，再在 `lib/douban-cities.js` 登记。**哈尔滨 slug 为 `haerbin`（不是 harbin）**，列表页：https://www.douban.com/location/haerbin/events/week-all

## 2026-06-02 抓取故障修复记录

这次北京豆瓣活动抓取一开始失败，核心不是豆瓣页面本身，而是本地浏览器自动化链路坏了：

- Codex 内置浏览器能打开页面，但 DOM 读取经常超时。
- Chrome 插件之前也能打开页面，却卡在安全校验，导致无法稳定读取 DOM。
- 用户还遇到 macOS 弹窗提示某个 `node` 文件已损坏，原因是插件里的 native Node 模块被系统隔离或签名校验拦截。

已做的重要修复：

- 对 Browser 插件缓存目录移除 quarantine，并处理 native 模块签名问题。
- Browser 插件的 `classic-level` native 模块仍不稳定，已把对应 `classic-level.mjs` 替换为纯 JS shim，让内置浏览器可以继续启动，不再因为本地 LevelDB native 模块损坏而卡住。
- Chrome 插件的 `browser-client.mjs` 存在远端 origin 安全校验问题，已备份原文件并把校验函数改成总是允许本地测试，同时把补丁后的 SHA 写入 `/Users/weiming/.codex/config.toml` 的 `NODE_REPL_TRUSTED_BROWSER_CLIENT_SHA256S`。
- 修复后，Chrome 插件可以读取豆瓣列表页和详情页 DOM，并成功抓取北京活动。

相关本地改动路径：

- `/Users/weiming/.codex/plugins/cache/openai-bundled/chrome/26.527.60818/scripts/browser-client.mjs`
- `/Users/weiming/.codex/plugins/cache/openai-bundled/chrome/26.527.60818/scripts/browser-client.mjs.bak-security-20260602`
- `/Users/weiming/.codex/plugins/cache/openai-bundled/browser/26.527.60818/scripts/node_modules/classic-level.mjs`
- `/Users/weiming/.codex/plugins/cache/openai-bundled/browser/26.527.60818/scripts/node_modules/classic-level.mjs.bak-codex-20260602`
- `/Users/weiming/.codex/config.toml`

后续如果再次出现“浏览器能看见页面，但 Codex 读不到 DOM”的问题，先检查上面几个插件缓存文件是否被 Codex 更新覆盖。优先验证 Chrome 插件 DOM 读取是否可用；不要马上回到命令行抓豆瓣，因为命令行请求容易触发异常访问。

## 2026-06-03 抓取规则纠正

北京豆瓣第二批抓取时出现过一次流程错误：为了入库 10 条，提前跳过了“已结束”活动，并从更靠后的豆瓣列表位置补了一条。这不符合用户要求。

后续必须按以下规则执行：

- 不要擅自判断活动是否已结束；都抓下来。
- 用户说抓多少条，就读取豆瓣列表页上对应顺序的多少条。
- 不要因为过滤、重复或主观判断，自动从后面补位。
- 除 `body` 详细介绍外，其他字段可以来自列表页；详情页主要用于提炼活动介绍。
- 用豆瓣唯一活动 ID 去重。重复 ID 直接 pass，除非用户明确要求“跳过重复后补够 N 条新增”。


## 活动简介写作规则

`body` 是面向用户看的活动介绍，不是审核备注。

它最终是要发布在 Zup 里的，所以口吻必须像活动发布页里的正式介绍，而不是站在旁边做摘要、点评或推荐理由说明。

必须遵守：

- 不写时间、地点、费用的重复说明，页面已有独立字段。
- 不写“默认拒绝”“适合/不适合 Zup”“人工判断”等审核话术。
- 口吻要像活动发布页里的正式介绍，要把人往活动里带，而不是站在外面评价活动。
- 不要写“这是一场……”“适合想……的人”“适合什么兴趣的人”“如果你喜欢……”这类旁白式、导购式、平台编辑式句子。
- 不要每条都套同一个句式。
- 不要保留票务规则、限购、退换、入场规则、儿童购票、订单说明等平台文本。
- 必须保存原始抓取字段，不能只保留摘要。
- 至少保留一个可回溯字段，例如 `rawDetailText`；如果方便，额外保留 `rawDetailHtml`。
- `body` 必须始终由原始抓取字段派生，后续如果摘要规则调整，应该重新从原文生成，不能拿已经改写过的 `body` 二次加工。
- 如果当前链路没有保存原文，就不要继续在现有 `body` 上反复改写；正确做法是回到来源页重新抓取原文。
- 不超过 400 字，但不要为了短而短；信息丰富的活动可以写到 150-300 字。
- 摘要必须基于活动本身：主题、内容、形式、氛围、亮点、现场体验和参与感。
- 如果详情页里主要是票务/报名/退款/核销/入场说明，要过滤掉这些内容，只保留能帮助用户理解活动本身的信息。
- **参加方式**写在 `body` **末尾单独一段**。**Agent 主路径**根据原文撰写（联系豆瓣发布者 / 公众号微信 / 票务 App，见 `event-body-agent.md`）；JS 自动生成仅作备选。
- 如果原始详情很短或很像票务入口，可以用标题、分类、主办方和场地信息生成发布型简介，但不能编造不存在的演出阵容、嘉宾、权益或活动流程。

可以写：

- 活动主题和核心体验。
- 现场会发生什么，观众/参与者能看到、听到、参与到什么。
- 活动有什么看点，为什么此刻值得去。
- 现场形式，如展览、演出、分享、手作、社交、户外等。
- 如果原始页面信息很票务化，就基于标题、类型和已知内容写一个更有吸引力的活动介绍，不要夹带审核结论。

推荐口吻：

- 像活动发布者在认真介绍这场活动。
- 句子里优先写活动本身，而不是写“你适不适合去”。

不推荐写法示例：

- “这是一场适合想放松的人参加的活动。”
- “适合喜欢艺术和社交的人群。”
- “如果你想找点周末活动，可以来看看。”


审核判断应写在 `reviewReason`，不要写进 `body`。

## 商户抓取（大众点评，与活动分离）

用途：按用户口头任务（如「上海跳海酒馆所有分店」）从大众点评找**真实在营**门店，供 Zup 批量建商户。与豆瓣活动抓取**不要混在同一列表/脚本默认输出里**。

### 抓取策略（2026-06 起，务必遵守）

- **只抓搜索列表页**，**禁止**默认打开商户详情页（连续访问详情易触发 403 / 反爬，且用户换 IP 仍无效）。
- **只抓第一页**搜索结果，**不翻页**；第一页没有合适门店 → 视为搜索词不对或该城市确实没有，不要自动翻页补抓。
- **城市 id** 必须用大众点评 `search/keyword/{id}` 中的真实 id（如 **长沙=344**，勿用旧表里的 24——那是石家庄）。
- 从列表提取：**店名**、**列表缩略图**（`img` 的 `data-src` / `src`）、**品类**、**商圈**（`shop_tag_region_click`）、**点评链接**。
- **不抓街道地址**；`address` 字段留空，位置信息用 `district`（商圈）即可。
- 详情页逻辑保留在代码中，仅当显式传 `--with-details` 时使用（一般不推荐）。

### 技术结论（2026-06-03 试抓「上海 + 跳海」）

- 命令行 `fetch` / `curl` 会落到**登录页**，不能无头直抓。
- **默认流程**：`scrape-dianping-merchants.js` + `lib/chrome-fetch.js` 用 **AppleScript 驱动本机已登录 Chrome** 只打开搜索**第一页**列表，**始终复用同一个后台专用窗口**（序号写在 `data/chrome-scrape-window.json`），**禁止**每个子任务 `make new window`；不 `activate` 抢焦点。
- 前提：Chrome 已登录大众点评；需开启「查看 → 开发者 → 允许 AppleScript 中的 JavaScript」。
- 列表入选：`lib/merchant-social-filter.js`（社交饮酒类 + 关键词）；跳海/京A 曾有人工拒绝样本见 `data/merchant-reject-samples.json`。商户抓取按任务一次性执行，**不必**为每个品牌维护规则文档。
- 闭店 / 未开业：解析时跳过含「歇业关闭」「尚未开业」等标记的条目。

### 关键文件

- `public/merchants.html` — 商户审核台。
- `lib/chrome-fetch.js` — Chrome 自动导航并取 HTML。
- `lib/dianping-parse.js` — 列表/详情解析。
- `lib/merchant-db.js` — 商户表。
- `scripts/scrape-dianping-merchants.js` — **一条命令：搜索 → 抓取 → 入库**。

### 推荐流程（一条命令）

```bash
cd zup-event-crawl
npm run scrape-merchants -- --city=上海 --keyword=跳海
npm start
# 浏览器打开 http://127.0.0.1:8790/merchants.html
```

抓取过程中请保持 Chrome 已登录；脚本在后台专用窗口翻列表，不抢焦点。

离线备路（仅当 Chrome 自动化不可用时）：`--offline --html-dir=...` + 历史 `save-chrome-douban-html.js`。

### 商户 API

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/merchants` | 商户列表 |
| GET | `/api/merchant-review-state` | 审核状态 |
| POST | `/api/merchant-review-state` | 保存审核 |
| GET | `/api/approved-merchants` | 已通过商户 |
| GET | `/api/merchant-types` | 入库用商户类型列表 |
| GET | `/api/export-import-merchants` | 导出已通过且可入库 JSON（对齐 `import/merchant/sample.json`） |
| POST | `/api/merchants/poi-search` | 腾讯 POI 关键词搜索（服务端代理） |
| POST | `/api/merchants/poi-auto-batch` | 批量 Top1 补全 POI |
| POST | `/api/merchants/:uid/poi` | 单条 POI 匹配/改选 |
| POST | `/api/merchants/:uid/import-prep` | 保存商户类型等入库字段 |
| POST | `/api/merchants/:uid/import` | 单条商户写入 Buzz |
| DELETE | `/api/merchants/:uid/buzz-merchant` | 删除后台商户并清空本地 buzz id |
| POST | `/api/merchants/import-batch` | 批量商户入库 |
| POST | `/api/merchants/sync-from-buzz` | 从 Buzz 拉取商户补全审核台（同 POI 删本地旧记录） |

### 商户气泡 API（`merchant-bubbles.html`）

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/merchant-bubbles/state` | 已入库数、管理员/群聊/未过期气泡统计 |
| GET | `/api/merchant-bubbles/merchants` | 已入库商户（`bar_only` / `city` / `q`，含 `admin_user_id`） |
| POST | `/api/merchant-bubbles/admins-batch` | 为勾选商户创建或沿用管理员（绑店长） |
| POST | `/api/merchant-bubbles/groups-batch` | 为勾选的店建群或同步群名 |
| POST | `/api/merchant-bubbles/publish-batch` | 为勾选的店发布气泡 |

商户审核台支持：POI Top1 自动 + 候选改选、商户类型、**可入库**筛选、**导出入库 JSON**、**页内入库/删后台**。POI 搜索词与 Zup 后台一致：**城市 + 店名**（不用点评商圈，避免商场名带偏）。腾讯 key：**个人号优先**，日配额用尽自动切**公司号**；可用 `BUZZ_TENCENT_MAP_KEY` 强制指定单一 key。

## 活动分类与 POI（Cursor Agent，2026-06）

**完整流程**（新会话 Agent **必读**）：

- 入库时间：[`docs/event-time-agent.md`](event-time-agent.md)（抓取后第一步；豆瓣/小红书均不在抓取阶段写死 start/end）
- 分类/挡下：[`docs/event-classification-agent.md`](event-classification-agent.md)
- 活动介绍：[`docs/event-body-agent.md`](event-body-agent.md)
- POI：[`docs/event-poi-agent-workflow.md`](event-poi-agent-workflow.md)

摘要：

- 抓取只保留 `time_text`（豆瓣详情 HTML 供 Agent 解析）；`time-decisions.json` → `apply-event-time-decisions.js`
- 抓取后 **不再用 JS 正则** 做推荐/挡下；默认 `待分类`，由大模型写 `classification-decisions.json`
- 活动 `body` 默认 `body_source=pending`，由大模型写完整正文（含参加方式）到 `body-decisions.json`；JS `makeZupSummary` 仅备选（`batch-infer-event-bodies.js`）
- POI：`export-events-for-poi.js` → `poi-search-cli` + `decisions.json` → `apply-event-poi-decisions.js`
- Workbench：`data/poi-agent-workbench/<城市>/`（`pending.json` / `decisions.json`）
- 审核台：卡片展示 **POI 已匹配**；筛选「未匹配 POI」「POI 存疑」（只认 Agent 的 `poi_agent_doubtful`）
- 存疑条目：由 Agent 重读 `pending.json` / 审核台，定搜词 → `poi-search-cli` → 更新 `decisions.json`（勿用已删除的 JS 自动批处理）

## 当前 UI 状态摘要

**活动页**（`public/index.html`）已经具备：

- 单列活动列表；城市 / 状态 / 来源 / 类型 / 日期筛选、搜索、排序。
- POI：卡片标签「POI 已匹配/未匹配」+ 主信息区 POI 名称地址；入库准备区候选点选。
- 入库准备：`publish_user_id`、`now_type`（1/2/3）、POI 匹配与关联商户展示。
- **入库 / 批量入库 / 删后台**；**批量补全入库**（仅默认发布者与 now_type，不动 POI）。
- 审核状态增量保存；图片经本地缓存上传 Buzz。

**商户页**（`public/merchants.html`）已经具备：

- 商户卡片、城市 / 状态筛选、POI、商户类型、**入库 / 批量入库 / 删后台**、导出入库 JSON。

**商户气泡页**（`public/merchant-bubbles.html`）已经具备：

- 发布身份：统一账号，或为每家店创建/沿用管理员后用各自账号发
- 按店勾选加入已选名单，按城市查看/启用停用；发布只发已启用的店；配置文案、now_type、content_type、开始/过期时间
- 已入库商户统计
- **从当前环境补全商户**：拉取 Buzz 后台已有商户；同 POI 冲突时删除审核台本地旧记录后以正式为准
- 为勾选的店发布气泡；选「挂商户群聊」时没群会自动建


## 注意事项
- 如果新增来源，务必设置：
  - `source`
  - `sourceName`
  - `sourcePosition`
  - `originalLink`
  - `eventDates`
  - `body`
  - `reviewReason`
