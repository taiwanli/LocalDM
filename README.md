# LocalDM

[![CI](https://github.com/taiwanli/LocalDM/actions/workflows/ci.yml/badge.svg)](https://github.com/taiwanli/LocalDM/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**LocalDM** 是一款面向 Windows 的开源多线程下载管理器（当前版本 2.0.0）。  
基于 Electron + React + TypeScript，自研 Range 分段引擎，可配合可选的 yt-dlp / ffmpeg / aria2c，覆盖直链多线程下载、视频站点下载、FTP/SFTP/WebDAV 协议下载与 BT/磁力任务，并提供下载规则、Webhook、插件、CLI 与 MCP 接口。

> 个人本机使用场景优先设计：打开 → 粘贴链接 → 开始下载。无付费墙、无账号体系。

## 功能特性

- **多线程 Range 下载**：开放 Range 探测、ETag/Length 续传校验、按服务器限制连接数、下载前磁盘空间预检
- **限流自适应**：遇到 401/403/410/429/503/567 等响应时自动降并发并冷却重试
- **队列与并发**：任务队列、暂停/继续、批量暂停/恢复、清空已完成/失败；搜索、排序、多选、高/普通/低优先级
- **完成后处理**：自动计算 SHA-256（可填期望值校验）、移动到归档目录、全部任务结束后睡眠/休眠/关机/退出
- **外部工具一键管理**：设置中检测 yt-dlp / ffmpeg / aria2c 版本，并可直接下载、更新到用户目录
- **视频与流媒体**：可选 yt-dlp 解析站点页面；HLS（m3u8）本地合并
- **BT / 磁力**：可选 aria2c 引擎（设置中开启）；支持 Tracker 订阅抓取与缓存、做种比例/时长、上传限速、文件选择与分片进度
- **协议与镜像（v1.6.0 / v2.0.0）**：支持 FTP / FTPS / SFTP / WebDAV / WebDAVS；HTTP(S) 任务的镜像改由 Range 引擎做健康探测、自动切换与跨源续传校验（校验器不一致时安全清空重下），FTP 等协议仍由 aria2c 顺序回退；支持 HTTP 内嵌凭据转 Basic 认证、按站点自定义请求头
- **下载规则（v1.5.0 / v2.0.0）**：侧栏“下载规则”支持正则条件、规则上移/下移排序、导入/导出与最近 200 条命中记录；可按 URL、来源与大小匹配保存目录、文件名模板、分类、优先级、限速与镜像
- **Webhook 通知（v1.7.0 / v2.0.0）**：任务完成/失败/暂停/取消可投递 HMAC-SHA256 签名的 Webhook；v2.0.0 增加持久化发件箱、指数退避重试（默认 5 次）、手动重放、投递记录清理与密钥轮换即时生效
- **插件接口（v1.7.0 / v2.0.0）**：v1 `registerHook` 插件保持兼容；新增 `apiVersion: 2` Worker 线程隔离、最小权限声明（`task:read` / `notify` / `copyTo` / `moveTo`）、3 秒超时与运行统计/日志；设置页可启用/停用插件
- **自动化与任务编排（v2.0.0）**：任务排队支持上移/下移与拖拽重排、批量修改优先级/分类/保存目录（保存目录仅排队任务）、过期任务自动清理；完成后可选安全解压 ZIP（防目录穿越/符号链接/加密/CRC/大小上限）与 ffmpeg 转码 mp4/mp3/m4a
- **CLI 与 MCP（v1.7.0 / v2.0.0）**：内置 `localdm` 命令行与 `localdm-mcp` stdio JSON-RPC 服务，覆盖状态、任务增删改查、排队重排、批量编辑、等待任务、规则/插件/设置/Webhook 投递管理、清理等
- **浏览器扩展（MV3）**：右键送入桌面端、资源嗅探、下载接管提示
- **本地 HTTP API**：默认 `127.0.0.1:37280`，供扩展与本机工具调用
- **批量与拖拽导入**：拖入链接或 .torrent 文件即可添加；粘贴多行/分享文本自动提取多条链接；重复链接可选询问/跳过/新建副本/覆盖
- **定时与分时段限速**：可设置任务定时开始、每日限速时间段（支持跨午夜），窗口内外自动切换更严的限速
- **可靠的失败处理**：区分可重试与不可重试错误，指数退避；支持「立即重试」；HLS 与 yt-dlp 下载前做磁盘空间预检
- **托盘与系统集成**：关闭最小化到托盘、托盘「从剪贴板添加」、任务栏进度条、完成/失败系统通知
- **配置与诊断**：代理密码与 Token 使用系统安全存储加密；配置可导入导出与恢复默认；日志自动轮转，一键导出脱敏诊断包
- **本地 API 扩展**：`/stats`、`/tools`、任务重试与更多创建参数（优先级、校验、保存目录、清晰度、暂停/定时）
- **自更新与双语**：关于页检查 GitHub Releases 并校验下载安装包；界面支持简体中文 / English
- **液态玻璃 UI（v1.4.0）**：基于 Glisse 与 Motion 重构主界面、13 个 UI 组件与 8 个弹窗；明暗主题、8 套强调色、环境光背景、弹簧动效；设置中可开启“减少透明效果”关闭背景模糊与折射，任务列表支持三栏布局、分类筛选与分页（每页 50/100/200/500）
- **更新通道与后台检查（v1.3.0 / v1.5.0）**：设置中可选稳定版 / 预发布通道，后台每 6 小时自动检查，可选自动下载安装包；关于页可下载并静默安装更新后重启；GitHub Actions 标签推送自动构建并发布 Release 与 `SHA256SUMS.txt`
- **浏览器接管 2.0（v1.5.0）**：扩展 0.4.0 提供 Chrome MV3 与 Firefox 115+ 清单，`npm run build:extension` 生成两个 zip 包
- **播放列表批量下载（v1.3.0）**：添加弹窗可解析 yt-dlp 播放列表 / 合集，勾选条目批量入队
- **媒体附加选项（v1.3.0）**：yt-dlp 下载可附带字幕（转 SRT，有 ffmpeg 时嵌入）、封面缩略图与仅音频提取（mp3 / m4a / opus / flac / wav）
- **周期性定时计划（v1.3.0）**：任务支持每天 / 工作日 / 每周定时重复，可设置错过时段是否立即补跑
- **RSS / Atom 订阅（v1.3.0）**：订阅源按间隔轮询，支持关键词或正则包含/排除过滤，新条目自动创建任务并去重
- **任务记录导入导出与目录迁移（v1.3.0）**：导出 JSON 任务记录，换机导入时自动重映射下载根目录、重命名冲突 ID，并将未完成任务置为暂停
- **内容去重清理（v1.3.0）**：按 SHA-256 哈希索引发现重复文件，建议保留最早文件，其余可移入系统回收站
- **速度曲线与流量统计（v1.3.0）**：任务详情显示速度曲线，状态栏显示今日 / 累计流量，数据持久化到 `traffic-stats.json`
- **Windows 深度集成（v1.3.0）**：任务栏缩略图按钮（暂停 / 恢复 / 打开目录）、Jump List 快捷任务、可配置全局快捷键
- **代理测试与按域名分流（v1.3.0）**：设置中可测试代理延迟与出口 IP，并配置不走代理的域名列表
- **API 安全增强（v1.3.0）**：设置中可重置 API Token、开启只读模式并查看访问审计（`apiAudit` 最多保留 50 条）
- **下载诊断中心与一键修复（v2.2.0）**：按错误特征归类 HTTP 403/404/429、代理、DNS、超时、磁盘不足、工具缺失、校验失败等原因；失败任务可一键“重新下载 / 关闭代理重试 / 切换镜像重试”，侧栏提供环境体检与脱敏诊断包
- **媒体后处理工作台（v2.2.0）**：6 个转码预设（MP4 H.264、H.265、720p、1080p、MP3、M4A），自动探测 NVENC / QSV / AMF 硬件编码并支持回退软件编码；任务详情显示真实 ffmpeg 进度，可取消与重试
- **自动化工作流 3.0（v2.2.0）**：按任务完成/失败、定时计划或监听文件夹触发；支持分类/扩展名/大小/文件名/规则条件；动作涵盖解压、转码、复制、移动、Webhook（HMAC 签名）、插件 `onWorkflow` 钩子、桌面通知与白名单命令；保存运行历史并支持导入导出与试运行
- **插件签名与审计（v2.2.0）**：校验 Ed25519 / Ed448 / RSA / ECDSA 插件签名，按受信任公钥指纹固定信任根（配置无效时默认拒绝）；插件加载、执行与拦截写入 `audit.log`
- **手机扫码配对与局域网远程访问（v2.2.0）**：可选开启局域网 HTTP 服务，一次性配对码换取 `read` / `add` / `manage` 分级令牌；令牌仅以 SHA-256 哈希持久化，默认拒绝公网来源、跨站 Origin 与非本机 Host，并带配对限流与访问审计
- **基础工程升级（v2.2.0）**：任务记录优先存入 SQLite（`node:sqlite`，旧 `tasks-state.json` 首次迁移并保留 `.bak`，损坏数据库自动隔离重建）；任务列表超过 80 条时启用虚拟滚动；CI 新增 macOS / Linux 构建验证任务
- **Electron 端到端测试（v1.3.0）**：`npm run e2e` 通过 CDP 驱动真实 Electron 窗口验证桥接、设置持久化、API 只读与 UI 弹窗

## 系统要求

| 项目 | 要求 |
|---|---|
| 操作系统 | Windows 10 / 11 x64 |
| Node.js（仅开发） | ≥ 20 |
| npm（仅开发） | ≥ 10 |
| 可选二进制 | yt-dlp、ffmpeg、aria2c（视频/HLS/BT 需要；可在 设置 → 进阶 → 外部工具 中一键下载安装） |

## 安装

### 方式一：安装包 / 便携版

从 [Releases](https://github.com/taiwanli/LocalDM/releases) 下载：

- `LocalDM-Setup-x.y.z.exe` — NSIS 安装版（统一文件名）
- `LocalDM-x.y.z-portable.exe` — 便携版

SmartScreen 提示时选择「更多信息 → 仍要运行」。仓库 Secrets 配置 `WIN_CSC_LINK`（Base64 PFX 或证书地址）与 `WIN_CSC_KEY_PASSWORD` 后，Release 工作流会通过 electron-builder 自动为安装包签名；未配置时按无签名构建。

安装包会在 `resources/bin` 附带可用的 `yt-dlp.exe` / `ffmpeg.exe` / `aria2c.exe`（若构建时源目录存在）。

### 方式二：源码运行

```powershell
git clone https://github.com/taiwanli/LocalDM.git
cd LocalDM
npm install
npm run build
npm start
```

网络受限时可为 npm / Electron 配置代理或镜像后再安装依赖。

## 快速上手

1. 启动 LocalDM，首次运行会显示简短引导。
2. 点击 **添加**，粘贴直链或视频页 URL。
3. 需要批量操作时使用工具栏：**全部暂停 / 全部恢复 / 清空失败**；也可把多条链接或 .torrent 文件直接拖进窗口。
4. 完成的任务可右键 →「在资源管理器中显示」；右键或详情页可「立即重试」失败任务。
5. 关闭窗口默认最小化到托盘，托盘右键可「从剪贴板添加」。

### 浏览器扩展（可选）

1. 桌面端 **关于** 页可查看扩展目录（安装后通常为 `resources/extension`）。
2. Chrome / Edge：打开扩展页 → 开发者模式 → **加载已解压的扩展程序** → 选择该目录。
3. 扩展弹窗确认「桌面端已连接」。
4. 视频站点建议在页面上右键「下载此视频」，将整页 URL 交给桌面端解析。

### 下载策略说明

- 下载模式：自适应（默认推荐）/ 默认 / 均衡 / 极速；自适应按设置连接数启动，遇限流自动降并发
- 设置中可调整连接数、任务并发、全局限速与分时段限速
- 默认开启「限流时自动降并发」，详情页可查看「有效连接 n」
- 应用内「检查更新」读取 GitHub Releases；发布时请附上安装包与 `SHA256SUMS.txt` 校验文件，未附校验文件时只提示下载完成

## 开发

```powershell
# 终端 1：Vite UI
npm run dev:ui

# 终端 2：Electron（需先编译主进程）
npm run watch:electron
npm run dev:electron
```

常用命令：

| 命令 | 说明 |
|---|---|
| `npm run typecheck` | TypeScript 检查 |
| `npm run smoke` | 类型检查 + 全量 smoke |
| `npm run build` | 构建 UI 与 Electron 主进程 |
| `npm start` | 构建并启动 |
| `npm run pack:win` | 打包 Windows 安装版 + 便携版 → `release/` |
| `npm run e2e` | 构建后启动真实 Electron 窗口执行端到端测试（需要本机 Electron 运行时，Linux/无显示环境不支持） |
| `npm run build:extension` | 生成 Chrome 与 Firefox 扩展 zip 包到 `release/` |
| `npm run cli -- <命令>` | 运行 LocalDM CLI（也安装为 `localdm`）；需要桌面端正在运行并配置 Token |
| `npm run mcp` | 启动 LocalDM MCP stdio 服务（也安装为 `localdm-mcp`） |

### CLI 与 MCP

LocalDM 运行时监听本地 API（默认 `127.0.0.1:37280`）。CLI 从 `--token`、环境变量 `LOCALDM_TOKEN` 或用户数据目录的 `api-token` 文件读取令牌，也支持 `LOCALDM_PORT`、`LOCALDM_HOST` 与 `LOCALDM_USER_DATA` 环境变量。

```powershell
# 状态与任务
npm run cli -- status --json
npm run cli -- list
npm run cli -- add https://example.com/file.zip --mirror https://mirror.example.com/file.zip --save-dir D:\Downloads
npm run cli -- pause <taskId>
npm run cli -- resume <taskId>
npm run cli -- retry <taskId>
npm run cli -- remove <taskId> --delete-files
npm run cli -- move <taskId> up
npm run cli -- reorder <taskId> <beforeId>
npm run cli -- batch --priority 0 --category archive <id...>
npm run cli -- wait <taskId> --timeout 600

# 规则、插件、设置、Webhook 与清理
npm run cli -- rules list
npm run cli -- rules preview https://example.com/video.mp4
npm run cli -- rules export rules.json
npm run cli -- rules reorder <id...>
npm run cli -- rules hits
npm run cli -- plugins list
npm run cli -- plugins enable <id>
npm run cli -- settings set maxConcurrentTasks=4
npm run cli -- webhooks list
npm run cli -- webhooks replay <deliveryId>
npm run cli -- webhook-test
npm run cli -- cleanup

# MCP（stdio 按行分隔 JSON-RPC）
npm run mcp
```

MCP 服务提供工具：`localdm_status`、`localdm_list_tasks`、`localdm_get_task`、`localdm_add_task`、`localdm_pause_task`、`localdm_resume_task`、`localdm_retry_task`、`localdm_remove_task`、`localdm_list_rules`、`localdm_preview_rule`、`localdm_save_rule`、`localdm_remove_rule`、`localdm_get_settings`、`localdm_list_plugins`，以及 v2.0.0 新增的 `localdm_set_plugin_enabled`、`localdm_update_settings`、`localdm_move_task`、`localdm_reorder_task`、`localdm_batch_update_tasks`、`localdm_wait_task`、`localdm_list_webhook_deliveries`、`localdm_replay_webhook_delivery`、`localdm_test_webhook`、`localdm_reorder_rules`、`localdm_list_rule_hits`、`localdm_run_cleanup`。

#### 插件 v2（Worker 隔离）

在 `manifest.json` 声明 `"apiVersion": 2` 与 `permissions`（`task:read`、`notify`、`copyTo`、`moveTo` 的子集）。入口脚本通过 `module.exports = { onTaskCompleted(ctx, host) { host.notify('完成'); return { copyTo: 'D:/Archive' }; } }` 或 `module.exports.onTaskCompleted = ...` 导出钩子；未声明 `task:read` 时 `ctx.task` 只包含 `id` / `filename` / `status`。钩子在独立 Worker 线程 + vm 上下文中运行，3 秒超时会被终止；未声明的动作会被拒绝。

#### v2.0.0 新增 API 与设置

- 任务：`POST /tasks/batch`、`POST /tasks/:id/move`、`POST /tasks/:id/reorder`
- 规则：`POST /rules/reorder`、`GET /rules/hits`
- 插件：`POST /plugins/:id/enable`
- Webhook：`GET /webhooks/deliveries`、`POST /webhooks/deliveries/:id/replay`、`DELETE /webhooks/deliveries/:id`
- 维护：`POST /maintenance/cleanup`
- 设置新增：自动解压 ZIP（`postExtractArchive` / `postExtractDir`）、ffmpeg 转码（`postTranscodeEnabled` / `postTranscodeTarget`）、过期清理（`cleanupEnabled` / `cleanupRetentionDays` / `cleanupDeleteFiles`）、BT Tracker 定时刷新（`btTrackerRefreshHours`）

### 规则、Webhook 与插件

- **下载规则**：侧栏“下载规则”或 `/rules` API 管理。规则字段包括域名、后缀、关键词、正则条件（最多 20 条，不区分大小写，对“URL + 文件名”整体匹配）、来源、大小上下限、优先级、保存目录、文件名模板、分类与镜像；模板支持 `{name}`、`{ext}`、`{date}`、`{index}`、`{host}`。规则按列表顺序匹配第一条启用的规则，可上移/下移、导入导出 JSON，并记录最近 200 条命中历史。
- **Webhook**：在设置页填写地址与密钥，勾选事件；请求头包含 `X-LocalDM-Event`、`X-LocalDM-Timestamp` 与 `X-LocalDM-Signature`（`HMAC-SHA256(timestamp + "." + body)`）。每次投递先写入 `webhook-outbox.json`，失败按指数退避重试（默认最多 5 次，2 秒起步，上限 5 分钟），重启后保留；签名密钥在每次尝试时读取，修改设置后立即用于后续重试。设置页与 CLI 可查看、重放或删除投递记录。
- **插件**：将插件目录放入 `<userData>/LocalDM/plugins/<id>/`，目录名即插件 ID。`manifest.json` 需声明 `hooks`（可选 `onTaskAdded`、`onTaskCompleted`、`onTaskFailed`）以及 `name`、`version`、`entry`（默认 `index.js`，也可以是 `entry.js`）与 `enabled`（默认 `true`）。v1 入口脚本通过 `registerHook('onTaskCompleted', function (ctx) { return { notify: '完成', copyTo: 'D:/Archive' }; })` 注册同步处理函数；v2 使用 `module.exports` 导出函数并在 Worker + vm 中执行（见上文“插件 v2”）。插件可在设置页启用/停用，状态保存在 `plugins/.state.json`。

### 目录结构

```
electron/     主进程（窗口、本地 API、下载引擎）
src/          React 渲染进程 UI
shared/       主进程 / 渲染进程共享类型
extension/    Chrome MV3 浏览器扩展
docs/         使用与架构文档
scripts/      smoke 测试与构建辅助
resources/bin 可选外部工具（不入库）
```

### 运行时数据位置

设置与任务状态保存在 Electron `userData` 下的 `LocalDM/`：

- `settings.json` — 设置
- `tasks-state.json` — 任务列表
- `tasks/*.meta.json` — 续传元数据
- `api-token` — 本地 API token（请勿提交或分享）
- `hash-index.json` — 已完成文件 SHA-256 索引（去重清理用）
- `traffic-stats.json` — 流量累计与速度采样
- `subscriptions.json` — RSS / Atom 订阅源与已见条目
- `api-audit.json` — 本地 API 最近访问审计
- `rules.json` — 下载规则
- `rule-hits.json` — 最近 200 条规则命中记录
- `webhook-outbox.json` — Webhook 投递发件箱与重试历史
- `plugins/<id>/` — 用户插件目录
- `plugins/.state.json` — 插件启用/停用状态
- `tracker-subscription.json` — BT Tracker 订阅缓存

## 架构概览

```
Browser MV3 extension
    → POST http://127.0.0.1:37280/capture
    → localdm://capture?data=...
Electron main
    → Local HTTP API (token)
    → TaskStore / RangeEngine / MediaEngine / Aria2Engine
React renderer (IPC)
```

更完整的说明见 [docs/architecture.md](docs/architecture.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [快速开始](docs/getting-started.md) | 安装、扩展、常见问题 |
| [架构说明](docs/architecture.md) | 进程模型、引擎、API |
| [浏览器扩展](docs/extension.md) | 扩展能力与调试 |
| [打包发布](docs/packaging.md) | Windows 打包步骤 |
| [贡献指南](CONTRIBUTING.md) | 开发环境与 PR 规范 |
| [更新日志](CHANGELOG.md) | 版本变更 |

## 可选外部工具

视频 / HLS / BT 能力依赖你自行放置的可执行文件（已 gitignore，避免版权与体积问题）：

- `resources/bin/yt-dlp.exe`
- `resources/bin/ffmpeg.exe`
- `resources/bin/aria2c.exe`

也可在设置中指定自定义路径。

## 安全与合规

- 本地 API 默认仅监听 `127.0.0.1`，并使用 token 校验；非 health 接口均需 Token。
- 代理密码、hf Token、hf Cookie 经 Electron safeStorage 加密后写入配置；导出的配置与诊断包不包含密钥。
- 自更新下载仅允许 GitHub Releases 域名并校验发布校验文件，不静默执行安装包。
- 请仅下载你有权获取的内容。
- 漏洞请按 [SECURITY.md](SECURITY.md) 私下报告，不要开公开 Issue。

## 持续集成

GitHub Actions 在 push / PR 时于 Windows 运行 `npm ci` → `typecheck` → `smoke`，并在 Ubuntu / macOS 上运行 `typecheck` → `build` 做跨平台构建验证。状态见 README 顶部 CI badge。

推送 `v*` 标签（或手动触发 Release 工作流）会依次执行类型检查、smoke、Windows 打包，生成 `SHA256SUMS.txt` 并创建 GitHub Release；标签中包含 `-`（如 `v1.3.0-beta.1`）时自动标记为预发布版本，对应应用内「预发布」更新通道。


## 贡献

欢迎 Issue 与 Pull Request。开始前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [行为准则](CODE_OF_CONDUCT.md)。

## 许可

本项目采用 [MIT License](LICENSE)。

## 鸣谢

- [Electron](https://www.electronjs.org/) / [React](https://react.dev/) / [Vite](https://vite.dev/)
- [yt-dlp](https://github.com/yt-dlp/yt-dlp)、[ffmpeg](https://ffmpeg.org/)、[aria2](https://aria2.github.io/)（可选外部工具，各自许可见上游）
