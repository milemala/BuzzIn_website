# 活动专题页目录

该目录用于统一存放 Zup 活动专题 H5 页面。

### 图片与占位说明

- **本目录 HTML 不引用仓库内 `../images/` 等本地图片文件**：Logo、装饰花、分享图标、钱包卡背景等改为 **页面内 SVG / CSS 渐变** 占位。
- **原型页**（如 `publish-now.html`、`now-list.html`、`user-profile.html`）封面与头像等使用 **渐变块、首字头像、内联 SVG**，不依赖本地图与外链图床。**`publish-now.html`** 封面仅为 **内联 SVG**，无任何 `<img>` / `images/` 引用；**`user-profile.html` 底部 Feed 与 `now-list.html` 同款双列瀑布流与卡片样式**。
- **春醒 / 商户页** 中商户封面、图集等仍为 **可配置的远程 URL**（`https://cdn...`），上线前替换为正式素材即可。
- **`booze-map.html`** 线路酒馆缩略图为 **首字色块占位**；`booze-map-config.js` 已去掉 `image` 字段，若产品需要真实图可在配置中恢复并由列表渲染改为 `<img>`。

活动抓取与本地审核台见仓库内 [`../zup-event-crawl`](../zup-event-crawl)（[`CRAWL-SERVICE.md`](CRAWL-SERVICE.md)）。

当前页面：
- `bubble-light-up.html`（邀约气泡点亮测试：五个版本可切换。另有「首次说明」弹窗，用真实青绿、明黄气泡说明：刚发布是青绿，有人参与就变成明黄）
- `zup-intro.html`（App 使用小提示：先看气泡颜色，再引导自己发邀约，最后用一句短说明和两张并排界面介绍 AI 组局）
- `logo-map-preview.html`（Logo 动效叠地图首页截图预览；与「伙伴在附近」头像行对齐，可切换 70/75/80）
- `logo-y-spin.html`（App 登录页背景 · 1242×2688：Logo 绕 Y 轴惯性旋转 + 精简文案；无按钮，供 App 叠层使用）
- `logo-3d-y-spin.html`（Three.js 亚克力叠层预览：Y 轴整圈惯性旋转，6s 无缝）
- `assets/logo-3d-y-spin-loop.mp4`（1080² · 60fps · 6s 本地渲染成片；`node scripts/render-logo-3d-y-spin-video.mjs`）
- `assets/zup-logo-y-spin-glow.png` / `../images/zup-logo-y-spin-glow.png`（`logo-y-spin` 光效透明底 PNG · 240×240；`node scripts/export-logo-y-spin-glow.mjs` 重导）
- `app-welcome.html`（App 欢迎页背景 · 1242×2688：`guide.html` 同款 Logo 动效 + 极光/网格/光斑；网格间距 `11%×5.2%`，线宽随画布缩放；无按钮）
- `assets/app-welcome-loop.mp4`（欢迎页竖版 10s / 60fps / 1242×2688 无缝循环；`node scripts/render-app-welcome-video.mjs` 重渲）
- `assets/app-welcome-loop-16x9.mp4`（欢迎页核心区 16:9 · 1920×1080 · 10s / 60fps 无缝循环；`node scripts/render-app-welcome-video-16x9.mjs` 重渲）
- `invite-detail.html`（图片邀约详情 **v3 Editorial Noir**：香槟金/奶油色编辑风、衬线正文、环形报名进度、上浮面板；**Cursor 维护**，备份 `invite-detail-v2.html`）
- `invite-detail-v2.html`（与 `invite-detail.html` 同内容；被 Xcode 覆盖时 `cp invite-detail-v2.html invite-detail.html` 恢复）
- `invite-detail-video.html`（**视频**邀约详情 v2：全屏沉浸 + 右侧互动轨 + 左下信息叠层；报名改为 **底部 Sheet**，非居中挡屏弹窗；备份见 `invite-detail-video-v2.html`）
- `invite-detail-video-v2.html`（视频详情 v2 备份，与上同内容）
- `now-list.html`（NOW/邀约列表原型：双列瀑布流；封面左上 NOW 角标，**左下**纵向为 **费用**（上：收费显示 `¥金额`，**免费邀约显示「免费」**）+ **已报 x/y**（下），右下为距离）
- `nearby-friends.html`（附近好友列表原型：紧凑用户卡片，包含头像、昵称、简介、动态数量、在线状态与距离）
- `publish-quick.html`（快捷发布原型：单页先选“我组局/我有空”，再动态展示对应字段；我组局需地点+时间，我有空仅需地点）
- `chat-list-recommend.html`（聊天列表推荐位原型：在聊天 Tab 下方、会话列表上方放置“当前城市大群”推荐卡，支持一键加入并置顶）
- `tonight-drink.html`（约酒专题 · App 内嵌：**约个小酒**；用筛选截图教用户勾选「小酌」看酒局；无下载按钮）
- `city-landmarks.html`（热门地标专题 · App 内嵌：各城市地标每天一条新邀约；想来的人结伴同行，已经在现场的人发实时情况；无下载按钮）
- `assets/tonight-drink-filter.png`（约个小酒页：地图漏斗 → 勾选「小酌」指引图）
- `assets/tonight-drink-entry.png` / `tonight-drink-entry-2469.gif` / `tonight-drink-entry-6862.gif` / `tonight-drink-entry-4360.gif` / `tonight-drink-entry-4078.gif`（约个小酒入口：透明底静图 + 即梦循环抠图 GIF，480² / 25fps；按视频编号分开存方便对比。重导：`python3.11 scripts/export-tonight-drink-video-gif.py <视频>`，默认按编号另存，不覆盖旧文件）
- `assets/tonight-drink-entry-4360-320.gif` / `tonight-drink-entry-4078-320.gif` / `tonight-drink-entry-4078-240.gif`（压缩稿：4360 为 320² / 25fps；4078-240 为 240² / 20fps，去掉片头 10 帧）
- `beijing-spring-awakening.html`（北京春醒交友季 - 外部 H5 分享页，含下载/打开 App 引导）
- `beijing-spring-awakening-inapp.html`（北京春醒交友季 - App 内嵌专题页，无下载/打开入口）
- `beijing-spring-awakening-venue.html`（商户专属据点页 - 模板，供商户转发朋友圈，只展示单个商户）

### 商户据点页使用说明

`beijing-spring-awakening-venue.html` 是单商户专属页面模板。为每个商户生成页面时，需替换文件中标有 `★ 商户定制` 注释的内容：

1. **页面标题 & SEO meta**：商户名称、描述、分享图片
2. **Hero 封面**：商户门店/环境封面图
3. **商户名 & tagline**：一句话描述商户特色
4. **地址、时间、标签**：据点实际信息
5. **关于我们**：商户自我介绍文案
6. **图集**：3 张店内环境照
7. **活动内容**：该商户春醒期间具体活动
8. **福利**：该商户提供的签到福利
9. **微信分享**：标题/描述/图片
10. **结尾商户名**

后续新活动页面请继续放在此目录下。
