# Changelog

本项目的所有重要变更都会记录在此文件。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [2.2.0] - 2026-12-27

### Added
- **下载诊断中心**：新增 `shared/diagnostics.ts` 错误分类器（磁盘不足、工具缺失、代理、404、鉴权、限流、超时、DNS、连接中断、校验失败等）与修复动作；侧栏新增“下载诊断中心”弹窗执行环境体检、导出扩展诊断包（含工作流、远程状态、插件审计与失败任务诊断）；任务详情显示失败原因与“一键修复”按钮（重新下载 / 关闭本条代理重试 / 切换镜像重试）
- **媒体后处理工作台**：新增 6 个转码预设与 ffmpeg 参数、进度解析和硬件编码探测（NVENC / QSV / AMF，支持 auto / off 回退软件编码）；`transcodeFile` 支持实时进度、AbortSignal 取消、超时与失败清理；任务详情显示后处理进度条并支持取消/重试；设置页可选择默认转码预设与硬件编码策略
- **自动化工作流 3.0**：新增工作流模型、持久化存储与调度引擎，支持 `task_completed` / `task_failed` / `schedule` / `watch_folder` 触发器、条件过滤、解压/转码/复制/移动/Webhook/插件/通知/白名单命令动作、运行历史、导入导出与试运行；侧栏新增“自动化工作流”编辑器
- **插件签名与审计**：新增 Ed25519 / Ed448 / RSA / ECDSA 插件签名校验、公钥 SHA-256 指纹信任固定（无效配置按拒绝处理）、插件 `onWorkflow` 钩子、持久化 `audit.log` 与设置页签名策略/审计查看
- **手机扫码配对与局域网远程访问**：新增独立局域网 HTTP 服务与手机网页，一次性配对码换取 `read` / `add` / `manage` 分级令牌，支持查看/添加/暂停/继续/重试/移除任务；仅持久化令牌哈希，校验 Host/Origin/私网来源并带配对限流与审计；侧栏新增“手机扫码配对”弹窗
- **基础工程升级**：任务持久化迁移到 `node:sqlite`（`tasks.sqlite`，旧 JSON 自动迁移并保留 `.bak`，损坏库隔离重建，JSON 回退保留）；任务列表超过 80 条启用虚拟滚动；统一 NSIS 产物名 `LocalDM-Setup-${version}.exe`，Release 工作流接入 `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` 签名配置；CI 增加 Ubuntu / macOS 构建验证
- **测试**：新增 `scripts/smoke-v22.ts` 覆盖诊断、虚拟列表、转码解析与模拟 ffmpeg、SQLite 迁移/损坏恢复、工作流引擎、插件签名审计、局域网配对与任务一键修复

### Fixed
- 修复工作流文件夹监听首次基线扫描未将已有文件标为已处理，导致启用监听后旧文件被再次触发的问题
- 修复插件信任指纹配置无效时被当成“未配置信任列表”而放行任意有效签名的问题，现改为失败关闭（拒绝加载）
- 修复 SQLite 连接长期持有导致 Windows 下配置目录/临时目录因 `-wal` / `-shm` 被占用而删除失败的问题，改为按操作短连接

### Limitations
- 本机无真实 ffmpeg / aria2c / yt-dlp 可执行文件，转码流程通过注入假子进程与参数/解析断言验证，未执行真实编码
- 本机无代码签名证书，签名构建仅完成工作流与打包配置，实际签名需在仓库 Secrets 中配置证书后由 CI 执行
- macOS / Linux 构建验证由 CI 执行，本机仅验证 Windows 构建与 E2E
- 远程访问服务默认仅限私网，开启“允许公网来源”会暴露局域网控制接口，请仅在可信网络使用

## [2.0.0] - 2026-12-27

### Added
- **HTTP 多源可靠性 2.0**：`buildSourceCandidates` 按“上次可用源 → 主 URL → HTTP(S) 镜像”顺序探测；失败自动切换并记录 `activeSourceUrl` / `sourceSwitchCount` / `sourceHistory`；跨源续传校验 ETag、Last-Modified 与总大小，不兼容时清空 `.part` 并改用唯一新文件名重新下载，避免旧字节污染
- **Tracker 定时刷新**：新增 `btTrackerRefreshHours`（0 关闭，默认 24 小时），独立定时器强制刷新订阅并更新缓存有效期
- **任务编排**：`DownloadTask` 新增 `queueOrder`；排队任务支持上移/下移、拖拽重排、批量修改优先级/分类/保存目录；新增 `cleanupExpiredTasks` 定期清理过期已完成/已取消任务（可选删除文件，也会删除后处理产物）
- **后处理**：完成后可选安全解压 `.zip`（手写解析，拒绝加密、ZIP64、符号链接、绝对路径与 `..` 目录穿越、重名条目，校验 CRC32 与大小，默认最多 2000 个文件 / 2 GB，解压前检查磁盘空间）与 ffmpeg 转码 mp4 / mp3 / m4a；结果记录到 `postProcessSteps` 与 `derivedFiles`
- **Webhook 发件箱**：`webhook-outbox.json` 持久化投递记录，指数退避重试（默认最多 5 次、2s 起步、上限 5 分钟），手动重放/删除，发送时读取当前密钥以支持轮换，任务快照防止后续变更影响事件负载
- **插件 API v2**：`apiVersion: 2` 在独立 Worker 线程（32 MB 老生代限制、空 env）+ vm 中运行，3 秒超时强制终止；新增 `task:read` / `notify` / `copyTo` / `moveTo` 权限与主线程二次校验；新增运行次数、失败次数、最近错误与日志；支持设置页/CLI/API 启用或停用插件并持久化到 `plugins/.state.json`
- **规则增强**：匹配条件支持 `regex`（最多 20 条、每条 ≤ 200 字符、不区分大小写）；规则支持重排、导入导出与最近 200 条命中记录（`rule-hits.json`）；规则界面加入正则、上移/下移、导入/导出、命中历史
- **UI 增强**：任务列表支持排队拖拽/右击上移下移、批量优先级/分类/保存目录；任务详情展示当前下载源、切换历史、后处理步骤与产物；设置页加入后处理、清理、Tracker 刷新、Webhook 投递历史与插件管理
- **API / CLI / MCP 扩展**：新增 `/tasks/batch`、`/tasks/:id/move`、`/tasks/:id/reorder`、`/rules/hits`、`/rules/reorder`、`/plugins/:id/enable`、`/webhooks/deliveries*`、`/maintenance/cleanup`；CLI 新增 `move`、`reorder`、`batch`、`wait`、`rules reorder|hits`、`plugins enable|disable`、`settings set`、`webhooks list|replay|remove`、`cleanup`；MCP 新增 12 个工具并升级到 2.0.0
- **设置校验与安全基线**：`siteHeaders` 保存时严格校验并返回具体错误；升级 Electron 44.9.1、Vite 6.4.6 等依赖并通过 `overrides` 修复高危及严重级 npm 漏洞

### Changed
- HTTP(S) 任务带镜像时改由 RangeEngine 处理健康探测与切换；仅 FTP/FTPS/SFTP/WebDAV 等远程协议继续使用 ProtocolEngine
- `remove(deleteFiles=true)` 同时删除 `derivedFiles` 中的后处理产物
- 版本号升至 2.0.0

### Fixed
- 修复 CLI 顶层 `--help` 被当作缺少参数的选项而报错的问题

### Limitations
- ZIP 解压仅支持标准单卷 `.zip`（不支持 ZIP64、分卷、加密包）；7z/rar 暂不支持
- ffmpeg 转码依赖用户已安装或工具管理页下载的 ffmpeg；未在自动化测试中执行真实转码
- 插件 v2 Worker 隔离降低风险，但仍不是针对恶意代码的强安全沙箱，只应运行可信插件
- npm audit 仍余 7 个 moderate，均来自 electron-builder 打包工具链的开发依赖；`macOS/Linux 构建与实机验证不在本机范围

## [1.7.0] - 2026-12-27

### Added
- **下载规则引擎（v1.5.0）**：按 URL 后缀、主机、来源、大小上下限、类型与优先级自动匹配规则；支持保存目录、文件名模板（`{name}` / `{ext}` / `{date}` / `{index}` / `{host}`）、分类、队列优先级、限速与镜像列表；规则可在侧栏“下载规则”管理，并可通过 API `/rules`、CLI 与 MCP 维护
- **协议与镜像补全（v1.6.0）**：新增 FTP / FTPS / SFTP / WebDAV / WebDAVS 下载支持（经 aria2c 协议引擎），支持多镜像顺序回退；HTTP 链接内嵌凭据自动转换为 Basic Authorization 并从 URL 移除；支持按站点自定义请求头（屏蔽 `Host`、`Content-Length` 等危险头，通配子域逐头覆盖）
- **BT 能力补全（v1.6.0）**：支持 Tracker 订阅地址抓取、解析、缓存与手动刷新（缓存 24 小时，合并手动 Tracker）；支持默认做种比例、做种时长、上传限速、BT 文件选择与分片进度指标
- **Webhook 通知（v1.7.0）**：任务完成、失败、暂停、取消事件可投递到指定 URL；使用 `X-LocalDM-Event`、`X-LocalDM-Timestamp` 与 HMAC-SHA256 签名头 `X-LocalDM-Signature`；设置页提供测试投递
- **插件接口（v1.7.0）**：从 `<userData>/LocalDM/plugins/<id>/manifest.json` + `entry.js` 加载同步 hook（`onTaskAdded` / `onTaskCompleted` / `onTaskFailed`）；插件可返回通知、复制或移动完成文件；使用 `node:vm` 受限上下文、代码生成禁用与执行超时（非强安全沙箱）
- **CLI 与 MCP（v1.7.0）**：新增零依赖 `localdm` 命令行与 stdio JSON-RPC `localdm-mcp` 服务，覆盖状态、任务增删改查、暂停/恢复/重试、规则管理、插件查看/重载、设置与 Webhook 测试
- **浏览器扩展 2.0（v1.5.0）**：扩展版本升至 0.4.0，支持 Chrome 与 Firefox 清单构建；新增 `npm run build:extension` 输出两个浏览器 zip 包
- **发布/更新闭环（v1.5.0）**：关于页支持下载并静默安装更新，安装后自动重启应用
- **站点请求头与 Tracker 设置 UI**：设置页新增 Tracker 订阅、BT 做种与上传限制、Webhook、插件开关、站点自定义请求头 JSON 配置

### Changed
- 任务创建 API `POST /tasks` 支持 `mirrors`、`btSelectFiles`、`btSeedRatio`、`btSeedTimeMin`、`btUploadLimitBps`；新增 `/rules`、`/plugins`、`/webhooks/test` 端点
- `TaskPriority` 统一为 `0=高 / 1=普通 / 2=低`
- 弹窗组件补齐显式 `role="dialog"` 与 `aria-modal`，修复端到端测试的选择器断言
- 版本号升至 1.7.0

### Fixed
- 修复 `webdav://` / `webdavs://` 转换为 HTTP 协议时直接赋值 `URL.protocol` 不生效的问题
- 修复 aria2 状态解析中重复 `uploadSpeed` 字段导致的编译错误
- 修复 BT 下载自定义保存目录被忽略的问题（保存目录优先取任务保存路径的父目录）
- 修复协议下载仅在镜像与主 URL 同主机时转发任务请求头的问题，避免 Cookie / Authorization 泄露到第三方镜像

### Limitations
- 未实现 UPnP / NAT-PMP 端口映射（aria2 本身无对应参数）
- Tracker 订阅在启动、保存设置或手动刷新时更新，并按 24 小时缓存判断新鲜度，尚无独立后台定时器
- 插件 hook 仅支持同步执行，不支持异步 Promise
- 代码签名、浏览器商店上架审核与真实公网 FTP / SFTP / WebDAV / BT 联调需外部环境，本地未自动化验证

## [1.4.0] - 2026-12-25

### Changed
- **液态玻璃 UI 重构**：界面改用 Glisse 1.0.2 提供玻璃材质、按钮、输入框、分段控件、开关与弹窗，Motion 15.0.3 编排侧栏选中胶囊、弹窗过渡、任务行布局与 Toast 动效；覆盖主界面、13 个 UI 组件与 8 个弹窗
- **视觉令牌与三套样式层**：`tokens.css` 扩充玻璃、环境光与动效令牌；新增 `glass.css`、`motion.css`、`components.css`，弹窗与设置页的内联 `<style>` 全部清除
- **新增原生玻璃组件**：`AppButton`、`DialogShell`、`Toast`、`AmbientBackground` 与统一的 SVG `Icon` 图标集

### Added
- **减少透明效果开关**：设置 → 常规 → 外观新增“减少透明效果（关闭背景模糊与玻璃折射）”，保存后立即生效，并持久化到 `app-settings.json`
- **UI 视觉验证页**：新增开发用 `ui-lab.html` 与 `src/ui-lab.tsx`，以 mock 桥接覆盖主界面、设置、8 个弹窗和明暗主题，便于 Chrome 无头截图回归

### Documentation
- 新增 `docs/UI_DESIGN_REPORT.md`、`THIRD_PARTY_NOTICES.md` 与 `LocalDM-UI重构报告.md`

## [1.3.0] - 2026-12-25

### Added
- **自动发布流水线**：新增 GitHub Actions Release 工作流，标签推送自动测试、打包 Windows 安装版 / 便携版、生成 `SHA256SUMS.txt` 并发布 GitHub Release（含预发布判断）
- **更新通道与后台更新**：设置中可选稳定版 / 预发布通道，后台每 6 小时检查更新并提示，可选自动下载安装包；便携版下载后提示手动替换
- **yt-dlp 播放列表 / 合集批量下载**：添加弹窗支持解析播放列表并按条目勾选批量创建任务
- **媒体附加选项**：yt-dlp 支持下载字幕（优先中英并转 SRT，有 ffmpeg 时嵌入）、封面缩略图（嵌入）与仅音频提取（mp3 / m4a / opus / flac / wav）
- **RSS / Atom 订阅自动下载**：支持订阅源管理、定时轮询、关键词或正则过滤、条目去重、自动创建任务（单次最多 20 条）
- **周期性定时计划**：任务支持每天 / 工作日 / 每周重复，可配置错过时段补跑策略
- **任务记录导入导出与目录迁移**：导出 JSON，导入时校验格式、ID 冲突重建、路径前缀重映射、未完成任务安全暂停
- **重复文件内容去重**：下载完成写入 SHA-256 哈希索引，扫描重复分组并建议保留最早文件，支持批量移入回收站
- **速度曲线与流量统计**：任务详情显示速度采样曲线，状态栏显示今日 / 累计流量，梯形积分统计并持久化
- **Windows 深度集成**：任务栏缩略图按钮、Jump List 快捷任务、可配置全局快捷键（显示隐藏窗口 / 暂停恢复全部）
- **代理测试与按域名分流**：测试代理连通性、延迟与出口 IP；按域名绕过代理并同步到 Chromium 与 yt-dlp / HLS
- **API 安全增强**：Token 轮换立即生效、只读模式拒绝写请求、访问审计记录（方法 / 路径 / 状态码）
- **Electron 端到端测试**：新增 `npm run e2e`（CDP 驱动真实窗口）与 `scripts/smoke-v13.ts` 单元回归
- **UI 接入**：设置页新增更新、代理分流、媒体默认值、快捷键、只读/令牌/审计面板；侧边栏新增订阅与去重入口；新增订阅管理、重复文件清理对话框

## [1.2.0] - 2026-12-25

### Added
- **拖拽与批量导入**：把链接拖进窗口打开添加弹窗并预填，多行文本 / 分享文本自动提取多条链接，`.torrent` 文件拖入或通过「批量添加」直接创建 BT 任务
- **重试分级与立即重试**：404/410/401/403/400/451、磁盘不足、工具缺失、BT 未启用等错误不再自动重试；其余错误按指数退避重试（上限 5 分钟）；任务详情和右键菜单新增「立即重试」
- **重复链接策略**：设置中可选每次询问 / 跳过 / 新建副本 / 覆盖旧任务；单条添加时弹窗可临时选择，批量添加按设置执行
- **定时下载与分时段限速**：添加弹窗可设置定时开始时间；排队任务到点自动开始；设置中可配置时间段和窗口内限速（支持跨午夜），与手动全局限速同时生效并取更严者
- **托盘与系统集成**：托盘菜单新增「从剪贴板添加」，显示活动任务数与总速度；任务栏进度条同步总进度；完成 / 失败发送系统通知
- **全引擎完成处理与磁盘预检**：目录型 BT 任务递归生成 `checksums.txt` 清单并支持目录归档；HLS 与 yt-dlp 在下载前按估算或已知总大小做磁盘空间预检
- **凭据加密**：代理密码、hf Token、hf Cookie 使用 Electron safeStorage 加密保存（`enc:v1:`），读取时自动解密；配置文件与诊断包均剔除密钥
- **配置导入导出与重置**：设置页支持导出 / 导入配置（只接受已知键、不含密钥）与恢复默认（保留下载目录）
- **日志轮转与诊断包**：应用日志 2 MB 轮转保留 3 份，任务日志 1 MB 轮转保留 1 份，删除任务时一并清理；一键导出诊断包（脱敏设置、近期日志、工具状态、运行环境）
- **批量与分页**：任务列表支持每页 50/100/200/500 分页；浏览器扩展弹窗支持类型筛选、勾选与批量送入
- **API 补齐**：`POST /tasks` 支持优先级、期望 SHA-256、保存目录、清晰度、暂停开始与定时开始；新增 `POST /tasks/:id/retry`、`GET /stats`、`GET /tools`，`/health` 返回版本号
- **应用自更新检查**：关于页可检查 GitHub Releases 最新版本、下载安装包（校验下载地址白名单与发布校验文件 SHA-256，带进度）并打开安装包
- **中英双语界面**：设置页可切换简体中文 / English，界面、菜单与托盘即时生效
- **完成动作与校验**：完成后自动计算 SHA-256、可填期望值校验、移动到归档目录、全部任务结束后睡眠 / 休眠 / 关机 / 退出
- **外部工具管理**：设置 → 进阶一键检测 yt-dlp / ffmpeg / aria2c，并下载、更新到用户目录
- **任务列表增强**：搜索、排序、多选、优先级、分页、删除确认与可选删除本地文件

## [1.0.1] - 2026-09-21



## [1.0.0] - 2026-09-20

### Added
- Windows 多线程下载管理器首个公开功能集
- Range 分段下载引擎：开放 Range 探测、ETag/Length 续传、按服务器连接限制
- 限流自适应：401/403/410/429/503/567 等状态自动降并发并重探测
- 任务队列：并发限制、暂停/继续、批量操作、分类筛选
- 视频站点下载：yt-dlp 页面解析 + 可选清晰度
- HLS（m3u8）本地下载与 ffmpeg 合并
- BT / 磁力下载（aria2c，可选开关）
- Chrome MV3 扩展：右键送入、资源嗅探、下载接管提示、桌面连通状态
- 本地 HTTP API（默认端口 37280，token 鉴权）
- 首次运行引导、简化添加 URL、友好错误提示
- 设置页（常规 / 进阶 / 系统）与关于页
- 任务列表右键：详情、资源管理器定位
- Windows NSIS 安装版与便携版打包
- typecheck + smoke 测试套件与 GitHub Actions CI

### Notes
- 默认下载策略为 Range + 自适应限速，不提供多模式 UI
- 扩展需手动「加载已解压的扩展程序」，不自动安装
- 外部工具（yt-dlp / ffmpeg / aria2c）不随源码仓库分发，请自行放置或使用 Release 包

[1.2.0]: https://github.com/taiwanli/LocalDM/compare/v1.0.1...v1.2.0
[1.0.1]: https://github.com/taiwanli/LocalDM/releases/tag/v1.0.1
[1.0.0]: https://github.com/taiwanli/LocalDM/releases/tag/v1.0.0

