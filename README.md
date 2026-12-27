# LocalDM

[![CI](https://github.com/taiwanli/LocalDM/actions/workflows/ci.yml/badge.svg)](https://github.com/taiwanli/LocalDM/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**LocalDM** 是一款面向 Windows 的开源多线程下载管理器（当前版本 1.7.0）。  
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
- **协议与镜像（v1.6.0）**：支持 FTP / FTPS / SFTP / WebDAV / WebDAVS；支持多镜像顺序回退、HTTP 内嵌凭据转 Basic 认证、按站点自定义请求头
- **下载规则（v1.5.0）**：侧栏“下载规则”可按 URL、来源与大小匹配保存目录、文件名模板、分类、优先级、限速与镜像；支持规则预览
- **Webhook 通知（v1.7.0）**：任务完成/失败/暂停/取消可投递 HMAC-SHA256 签名的 Webhook；设置页可发送测试事件
- **插件接口（v1.7.0）**：在用户数据目录放置 `manifest.json` 与 `entry.js` 可监听任务事件并执行通知、复制或移动文件
- **CLI 与 MCP（v1.7.0）**：内置 `localdm` 命令行与 `localdm-mcp` stdio JSON-RPC 服务，便于脚本和 AI 工具调用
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

- `LocalDM Setup x.y.z.exe` — NSIS 安装版
- `LocalDM-x.y.z-portable.exe` — 便携版

SmartScreen 提示时选择「更多信息 → 仍要运行」。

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

# 规则、插件与设置
npm run cli -- rules list
npm run cli -- rules preview https://example.com/video.mp4
npm run cli -- rules export rules.json
npm run cli -- plugins list
npm run cli -- plugins reload
npm run cli -- settings
npm run cli -- webhook-test

# MCP（stdio 按行分隔 JSON-RPC）
npm run mcp
```

MCP 服务提供工具：`localdm_status`、`localdm_list_tasks`、`localdm_get_task`、`localdm_add_task`、`localdm_pause_task`、`localdm_resume_task`、`localdm_retry_task`、`localdm_remove_task`、`localdm_list_rules`、`localdm_preview_rule`、`localdm_save_rule`、`localdm_remove_rule`、`localdm_get_settings`、`localdm_list_plugins`。

### 规则、Webhook 与插件

- **下载规则**：侧栏“下载规则”或 `/rules` API 管理。规则字段包括 URL 模式、来源、大小上下限、优先级、保存目录、文件名模板、分类与镜像；模板支持 `{name}`、`{ext}`、`{date}`、`{index}`、`{host}`。
- **Webhook**：在设置页填写地址与密钥，勾选事件；请求头包含 `X-LocalDM-Event`、`X-LocalDM-Timestamp` 与 `X-LocalDM-Signature`（`HMAC-SHA256(timestamp + "." + body)`）。
- **插件**：将插件目录放入 `<userData>/LocalDM/plugins/<id>/`，目录名即插件 ID。`manifest.json` 需声明 `hooks`（可选 `onTaskAdded`、`onTaskCompleted`、`onTaskFailed`）以及 `name`、`version`、`entry`（默认 `index.js`，也可以是 `entry.js`）与 `enabled`（默认 `true`）。入口脚本通过 `registerHook('onTaskCompleted', function (ctx) { return { notify: '完成', copyTo: 'D:/Archive' }; })` 注册同步处理函数，可返回 `notify`、`copyTo` 或 `moveTo`。插件在 `node:vm` 受限上下文中同步执行，不能使用 `require`、`process` 或 `fetch`；vm 仅作纵深防御，不保证隔离恶意代码，请只运行可信插件。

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
- `plugins/<id>/` — 用户插件目录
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

GitHub Actions 在 push / PR 时于 Windows 运行 `npm ci` → `typecheck` → `smoke`。状态见 README 顶部 CI badge。

推送 `v*` 标签（或手动触发 Release 工作流）会依次执行类型检查、smoke、Windows 打包，生成 `SHA256SUMS.txt` 并创建 GitHub Release；标签中包含 `-`（如 `v1.3.0-beta.1`）时自动标记为预发布版本，对应应用内「预发布」更新通道。


## 贡献

欢迎 Issue 与 Pull Request。开始前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [行为准则](CODE_OF_CONDUCT.md)。

## 许可

本项目采用 [MIT License](LICENSE)。

## 鸣谢

- [Electron](https://www.electronjs.org/) / [React](https://react.dev/) / [Vite](https://vite.dev/)
- [yt-dlp](https://github.com/yt-dlp/yt-dlp)、[ffmpeg](https://ffmpeg.org/)、[aria2](https://aria2.github.io/)（可选外部工具，各自许可见上游）
