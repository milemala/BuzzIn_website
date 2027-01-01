# 活动抓取主流程（豆瓣、小红书、摩天轮）

## 2026-12-16 起的执行口径（豆瓣 / 小红书 / 摩天轮，优先于下方旧流程）

1. **默认只增量录入线上审核台**。不写 Mac 本地审核库，不自动通过、不推送 Zup；在独立临时目录取得原帖和原海报，先核对时间、地点、同一场次、正文及参加方式。原帖无对应海报时不要换素材；原图和 4:3 成图均须回读。下文旧版直接写本地库、整库同步、会覆盖旧项的 append-city 等命令不得直接用于线上批次。
2. **暂停的是自动“挡下待处理”和“过滤”，不是规则本身。** 唯一开关 [lib/event-review-policy.json](../lib/event-review-policy.json) 的 `pauseAutomaticHolds: true`。原分类、得分和理由照常存档，不据此在抓取、交接、预检、时间、正文或 POI 步骤删行/跳过。未人工处理、未推送、未确认过期的活动进人工审核：齐全进“待定”，缺地点、时间等进相应待补项。缺结束时间不冒充仍开放，不能推算开闭时间。已明确过期、重复、来源不符、非独立原海报、已拒绝/已通过/手动分类和既有发布记录仍受原约束。摩天轮按原范围查演唱会和 Livehouse 未来 30 天；不能因软分类跳过范围内活动。
3. **POI 同批完成，2026-12-29 起执行[两轮定位](event-poi-agent-workflow.md)**。所有来源和分类均须核对。首轮找场馆、别名和集合点。交接前逐条重搜未匹配及存疑项，回看海报、正文、原始坐标、门牌和同场票页。确认同一地点即可沿用候选或改绑，区名、楼层和入口小差异无需单独留人工。找不到店级点时依次用同门牌、楼宇、园区、入口、可核实路口、原帖明确的商圈或地标，标近似并解除存疑。报名后才通知房间也可定位到楼。说明仅供导航的范围，避免把参考点说成集合点。只将真实冲突、缺乏可靠位置及重复风险留给人工，不用邻店、区中心或任意分店凑数。
4. **单写入与复核**：取当前线上 UID、场次及表结构基线；仅新增未入库候选，按批备份、先 dry-run 再短事务，读回线上审核台、原图、封面、POI 和状态。重跑预检新增应为 0；确认无发布回执、旧审核决定未改；报告精确 / 近似 / 待核、待定与字段待补，避免将重叠标签相加。没有可用线上写入通路则只暂存、报告，不退回本地审核库。
5. **恢复**：仅在用户要求时，把同一配置的布尔值改为 `false`，同步项目与线上审核服务，重启审核服务并刷新页面。仍未人工处理的条目按原判重新进入原队列；不回滚活动库、人工决定、POI、时间或历史记录。

豆瓣多城抓取参考 [12 月 27 日复盘与提速建议](douban-crawl-retrospective-2026-12-27.md)。每城默认最多抓 10 页，提前到末页就停止。按城区分已达页数上限、提前到末页和中断待续，另报详情进度和线上新增数。验证页或无效页不能记为末页。

### 专用增量通路接线检查

- 从项目根目录运行。每次开始前核对项目配置和线上 `GET /api/events` 的 `pauseAutomaticHolds` 一致。**不能复用旧临时目录的 UID、快照和无开关旧脚本直接跑**。交接先调用 `require("./lib/event-review-policy").candidateRouting(row)`；仅 `skipSoftFilter` 为真才能按旧摩天轮软规则跳过。保留原 `classification_source`、`suggested`、理由、分数，不将“放行”写成通过。交接与写入双重验证 `needsPoiReview` 时必须有 Agent 逐条 POI 决定或明确未匹配依据；先核实真实原帖、原海报和有效范围，去重、时间、提交保护仍须单独执行。
- **新建干净交接目录**：项目根运行 `node scripts/init-online-review-batch.js douban` 或 `node scripts/init-online-review-batch.js xhs-mtl`，用输出的独立临时目录作为本批工作区。初始化器把共用的 [POI 复核校验](../lib/event-poi-recheck.js) 加入项目私有 `data/crawl-runs/20261216-review-template/` 下的脚本副本，不联网、不复制上批数据、不写审核库；缺模板应停止并核实，不能改用旧批脚本。用**本次线上只读**结果新建 `baseline.json`（含 schemas 各表 PRAGMA table_info）、豆瓣 `known.json`（纯数字 ID 的字符串数组）或小红书/摩天轮 `existing-ids.json`（完整 UID 字符串数组）。所有命令保持项目根目录为 cwd。
- 原帖海报核验、去重及来源范围检查后，豆瓣 `poi.json`、小红书/摩天轮 `poi-decisions.json` 以活动 UID 为键，写 `action: match` + 真实点位、`reason`、`keyword`；确无可靠地址用 `action: reject` + `reason` **仅表示拒配 POI，不能拒绝活动**。小红书/摩天轮 `batchqa.cjs` 的 `--all-poi` 只用于已查完、含明确拒配的交接。用本批 `pipeline.cjs prepare` 及 `preflight` 分别检查本地准备和远端预检，按授权再由唯一写入方使用 `commit`；写入方须复核已备份、无过期/重复、无历史改写、可回读、无活动推送。两端会比较开关，未逐条处理 POI 的放行项不能跳过 POI 工序。共享园区、商场等近似锚点不等于同一场，遇同名冲突停在预检、核对门牌和场次，不自动拒绝、也不绕过去重。
- 近似点 `poi_match_source=agent_anchor`，原场馆名与详细地址不改，`poi_agent_reason` 写明依据、层级和来源。真实 POI ID 和坐标必需；不学习为精确地址，不自动关联商户。审核台原判仅在 API 视图以 `auto_hold_paused` 和 `auto_hold_original` 标明，不对数据库批量改状态。网页手动分类另存来源，重载不绕过人工决定。
- `reject` 或 `doubtful: true` 在 `reason` 中写 `【复核】具体查证结果【待确认】仍缺的证据或未解冲突`。复核后可导航则写 `match` 和 `doubtful: false`。核对 prepare 的 pending、批次 held 和线上两个 POI 筛选项，退回的条目在本批继续处理。
- 验收：`node --test lib/event-review-policy.test.js lib/event-poi-recheck.test.js`。旧软规则的测试必须继续通过，开关不影响资格、鉴权、商户或发布调度。

> **新开会话必读本文**。流程以仓库内文档与 Cursor 规则为准，**不依赖聊天上下文**。  
> **用户**只对 Agent 用自然语言提需；**Agent** 读本文并执行。提需示例见 [`AGENTS.md`](../AGENTS.md)。

## 术语（勿混淆）

| 说法 | 含义 | 典型位置 |
|------|------|----------|
| **入库** | 抓取结果写入本地 **`review.db`**，在**审核台**里可见、可审 | `importPayload`、`append-city`、Agent 汇报「入库 N 条」 |
| **推送 Zup** | 审核台里**已通过且字段齐全**的活动/商户，写入 **Buzz 线上后台** | 审核页顶部「批量推送 Zup」、单条「推送 Zup」按钮、`buzz-now-import.js` |

审核台筛选项「已推送 / 待推送」指 **Zup 后台**状态，不是「有没有进审核台」。代码里 `import_status` / `import_ready` 等字段名历史沿用，**对用户一律说「推送 Zup」**。

---

## 权威来源（按来源分）

| 来源 | 主文档 | Cursor 规则（Agent 在用户提需后触发） |
|------|--------|-----------------------------------|
| **豆瓣** | 本文 §豆瓣 + 子文档 | [`.cursor/rules/douban-crawl-and-agent-poi.mdc`](../.cursor/rules/douban-crawl-and-agent-poi.mdc) |
| **小红书** | 本文 §小红书 + [`xiaohongshu-review-workflow.md`](xiaohongshu-review-workflow.md) | [`.cursor/rules/xhs-crawl-and-review-import.mdc`](../.cursor/rules/xhs-crawl-and-review-import.mdc) |

子文档（判定细则）：

| 步骤 | 文档 |
|------|------|
| 入库时间 | [`event-time-agent.md`](event-time-agent.md) |
| 分类/挡下 | [`event-classification-agent.md`](event-classification-agent.md) |
| 活动介绍 body | [`event-body-agent.md`](event-body-agent.md)（豆瓣主路径；小红书用 highlights） |
| POI 匹配 | [`event-poi-agent-workflow.md`](event-poi-agent-workflow.md) |

Workbench 目录：

| 来源 | 路径 |
|------|------|
| 豆瓣 | `data/poi-agent-workbench/<城市>/` |
| 小红书 | `data/poi-agent-workbench/<城市>-xhs/` |
| 摩天轮 | `data/poi-agent-workbench/<城市>-mtl/` |

---

## JS 做什么 vs Agent 做什么（总表）

| 步骤 | JS 脚本 | Agent（大模型） |
|------|---------|----------------|
| 抓取/解析 HTML | ✅ | ❌ |
| 入库 SQLite | ✅ | ❌ |
| 导出 pending JSON | ✅ | ❌ |
| 映射库查询（仅活动 POI） | ✅ 精确匹配 | ❌ |
| 调腾讯 POI API | ✅ `poi-search-cli.js` 只执行搜词 | ❌ 不定搜词、不选点 |
| **定搜词、读候选、match/reject/doubtful** | ❌ **禁止** | ✅ **必须** |
| **写 `*-decisions.json`** | ❌ | ✅ **唯一依据** |
| apply decisions 落库 | ✅ | ❌ |
| 小红书读图写 `posterBox` | ❌ | ✅ Agent 读图 |

**铁律**：`pickBestPoiForEvent`、`batch-resolve-*`、JS 自动生成 `decisions.json` 均已禁止。

---

## 无新内容 · 不碰历史（批量抓取）

| 来源 | 本轮无新内容时 | Agent |
|------|----------------|--------|
| 小红书 | `scrape_failed` / 无新汇总帖 / `already_imported` | 汇报「本周无新帖，已跳过」；**禁止**对历史笔记重跑 apply |
| 豆瓣 | `Wrote 0 new` / 全列表已抓跳过 | 汇报「本周无新活动，已跳过」；**禁止** `--skip-scrape` 补流程 |

时间 / 分类 / body / POI **只处理本轮新入库**（POI 默认 `--new-import-only`）。补历史须用户**另行**提「补 POI」「重跑分类」等。

---

## 抓取去重规则（豆瓣 + 小红书共用）

| 规则 | 说明 |
|------|------|
| **豆瓣列表** | 默认 `--max-pages=10`（每城约 100 条列表项） |
| **豆瓣跳过已抓** | 按 `source_id` 或详情页 URL 中的 `event/<id>` 判断；**全库**去重，不限城市 |
| **小红书跳过已抓帖** | 本地 `weekly-summary.json` + 库内 `xiaohongshu:<noteId>:*` 反查；选帖时自动跳过，优先选**未抓过**的本周/节日/整月汇总 |
| **节日专题帖** | 如「北京端午活动汇总6.19～6.21」会作为「未来约 3 周内」的候选（支持全角 `～` 日期） |
| **内容去重** | 同城 **名称 + 地址 + 时间** 完全相同 → 丢弃；同城 **名称 + 地址** 相同 → **只保留 `end_date` 最晚** 的一条（抓取 + 入库 `append-city` 双保险，新条更晚会替换旧条） |
| **跨来源同场活动** | 豆瓣、摩天轮等来源最终匹配到同一 POI 时，会忽略年份、标点和「巡回 / 巡演 / 全国巡演」等票务写法比较标题；标题实质相同则只保留一条 |

实现：`lib/event-content-dedup.js`、`lib/xhs-scraped-notes.js`。

---

## 豆瓣：一条龙顺序

用户说「抓取【城市】豆瓣活动」→ 读 [douban-crawl-and-agent-poi.mdc](../.cursor/rules/douban-crawl-and-agent-poi.mdc)。

| # | 步骤 | 执行者 | 命令 / 产物 |
|---|------|--------|-------------|
| 1 | 抓取入库 | JS | `scrape-douban-week-events.js` 或 `prepare-city-poi-for-agent.js --city=`。话剧、音乐剧、交响、旅游课等不结伴类型由 `lib/event-low-social-filter.js` 入库并标成「过滤」，不进待定，不补位 |
| 2 | 校正时间 | Agent + JS | `export-events-for-time.js` → Agent 写 `time-decisions.json` → `apply-event-time-decisions.js` |
| 3 | 分类挡下 | Agent + JS | `export-events-for-classification.js --city=` → `classification-decisions.json` → apply |
| 4 | 写介绍 | Agent + JS | `export-events-for-body.js` → `body-decisions.json` → apply |
| 5 | 导出 POI 任务 | JS | `export-events-for-poi.js --city= --refresh --pending-only --new-import-only` → `pending.json`（仅本轮新入库；含 `cached_poi`） |
| 6 | 配 POI | Agent + JS | 每组：定搜词 → `poi-search-cli.js` → Agent 读候选 → `decisions.json` → `apply-event-poi-decisions.js` |
| 7 | 汇报 | Agent | 各步条数；POI：几组、匹配/reject/存疑 |

一键仅抓取+导出（不含 Agent 判定）：`node scripts/prepare-city-poi-for-agent.js --city=<城市> --max-pages=10`

---

## 小红书：一条龙顺序

用户说「抓取【城市】小红书活动」→ 读 [xhs-crawl-and-review-import.mdc](../.cursor/rules/xhs-crawl-and-review-import.mdc) + [xiaohongshu-review-workflow.md](xiaohongshu-review-workflow.md)。

| # | 步骤 | 执行者 | 命令 / 产物 |
|---|------|--------|-------------|
| 1 | 抓个人页/下图 | JS | `run-xhs-weekly-pipeline.js --city=` |
| 2 | 读 slide 写 `vision-slots.json` | **Agent** | 见 [xiaohongshu-vision-agent.md](xiaohongshu-vision-agent.md) |
| 3 | extract | JS | `extract-xhs-weekly-events.js`（产出 `posters/`） |
| 4 | 入库 + 分类 + POI | Agent + JS | `import-xhs-events-to-review.js` 等 |
| 4 | 入库 | JS | `run-xhs-weekly-pipeline.js --skip-scrape --city=` → **自动导出** `classification-pending.json` + `pending.json` |
| 5 | 校正时间 | Agent + JS | 见 [event-time-agent.md](event-time-agent.md)（`--source=xiaohongshu`） |
| 6 | 分类 | Agent + JS | `classification-decisions.json` → `apply-event-classification-decisions.js --source=xiaohongshu` |
| 7 | 配 POI | Agent + JS | 读 `pending.json` 每组 → `poi-search-cli.js` → `decisions.json` → `apply-event-poi-decisions.js --source=xiaohongshu` |
| 8 | 汇报 | Agent | 入库数、分类推荐/挡下、POI 组数 |

**跳过**：body Agent（入库已写 `highlights`，`body_source=xhs_source`）。

**不做**：入库阶段 JS 自动 POI；商户不走地址映射库。

---

## 豆瓣 vs 小红书（差异）

| | 豆瓣 | 小红书 |
|---|------|--------|
| workbench | `<城市>/` | `<城市>-xhs/` |
| 分类 export | `--city=` 默认 douban | `--source=xiaohongshu`；**入库后自动导出** |
| body | Agent 写 `body-decisions.json` | 抓取时已写 highlights，通常跳过 |
| POI export | 手动 `--pending-only` | **入库后自动导出** `pending.json` |
| POI apply | `--city=` | `--city=` + `--source=xiaohongshu` |
| 映射库 | 活动地址 → POI，导出时附 `cached_poi` | 同左（共用 `poi_address_cache`，仅活动） |
| 前置独有 | — | vision-slots、海报裁切验收 |

---

## 摩天轮

用户说「抓取摩天轮」且没点名只要某一类 → **演唱会和 Livehouse 都抓**。读 README「抓取摩天轮」。用户明确只要其中一类时，只抓那一类。

| # | 步骤 | 执行者 |
|---|------|--------|
| 1 | 按城市抓演唱会和 Livehouse 列表 + 详情，只留演出日期落在未来 30 天内的场次 | JS `scrape-motianlun-concerts.js`（默认两类；`--category=concert` 或 `livehouse` 只抓一类） |
| 2 | 入库 `source=motianlun`、`append-city` | JS |
| 3 | 校正时间 / 分类 / POI | 与豆瓣相同，但 workbench 用 `<城市>-mtl/`，命令加 `--source=motianlun` |

介绍在抓取时已写成「时间 + 场馆 + 可于摩天轮购票」，`body_source=motianlun_source`，不走 body Agent。音乐会等会被现有丢弃规则拦住。与豆瓣/小红书标题和地点完全相同的未过期活动跳过，不覆盖。

---

## 新会话检查清单（Agent 自检）

### 豆瓣全套

- [ ] 已读本文 + `douban-crawl-and-agent-poi.mdc`
- [ ] 时间 → 分类 → body → POI 顺序未跳步
- [ ] POI 每组亲自读 `poi-search-cli` 输出后才写 decisions
- [ ] 未对 `review_decisions.status=rejected` 的活动做 POI

### 小红书全套

- [ ] 已读本文 + `xhs-crawl-and-review-import.mdc` + `xiaohongshu-review-workflow.md`
- [ ] `vision-slots.json` 已填且已 `extract` 再入库
- [ ] 入库后**同会话**完成分类 + POI（非「以后再说」）
- [ ] apply 分类/POI 均带 `--source=xiaohongshu`

---

## 仅补某一环（常见）

| 需求 | 文档场景 | 导出命令 |
|------|----------|----------|
| 只补未匹配 POI | event-poi §场景 B | `export-events-for-poi.js --pending-only`（小红书加 `--source=xiaohongshu`） |
| 只复核 POI 存疑 | event-poi §场景 C | `export-events-for-poi.js --doubtful-only` |
| 只重写 body | event-body-agent.md | `export-events-for-body.js --refresh` |
| 只补分类 | event-classification-agent.md | `export-events-for-classification.js`（小红书加 `--source=xiaohongshu`） |

用户提需口语示例见 [`AGENTS.md`](../AGENTS.md)「用户怎么说」。
