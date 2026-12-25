# LocalDM 液态玻璃 UI 重构调研与实施计划

- 日期：2026-12-25
- 对象：LocalDM v1.3.0（React 19.1 + Vite 6.3 + Electron 44.4.3 + TypeScript 5.8）
- 状态：调研完成，等待确认；本文件写入前未修改任何 UI 源码或依赖。

## 一、结论摘要

1. 推荐使用 **Glisse 1.0.2** 提供液态玻璃材质与按钮、开关、滑块、分段控件等基础控件。它是 MIT 许可，无运行时依赖，样式随组件提供，不要求 Tailwind。
2. 推荐使用 **Motion 15.0.3** 提供侧栏选中指示、任务行进出场、列表重排、提示条等编排动效。它同样是 MIT 许可，支持 React 19。
3. 不引入 Tailwind CSS，不整包复制 React Bits 或 Magic UI 的代码，不把 WebGL 折射引擎作为第一版基础。它们只作为视觉与交互参考。
4. 精致化的重点是四件事：**给玻璃一块可折射的环境背景、建立三级玻璃材质、统一按钮与弹窗外壳、用克制的弹簧动效表达状态变化**。
5. 改造范围覆盖 13 个 UI 组件、8 个弹窗遮罩和全局样式。界面布局、功能逻辑、数据结构和 Electron 主进程保持不变。

## 二、现状盘点（已核实）

### 2.1 代码与样式基线

| 项目 | 现状 |
| --- | --- |
| 版本与栈 | LocalDM v1.3.0；React 19.1、Vite 6.3、Electron 44.4.3、TypeScript 5.8 |
| 运行时依赖 | 只有 `react` 与 `react-dom`；无 Tailwind，无动效库 |
| UI 源文件 | 13 个组件文件，`App.tsx` 708 行；`SettingsDialog.tsx` 1591 行、`AddUrlDialog.tsx` 715 行、`TaskDetailDialog.tsx` 608 行、`TaskList.tsx` 466 行 |
| 裸 `<button>` | 13 个组件内共约 90 个，样式主要依赖 `.btn-primary`、`.btn-secondary`、`.btn-ghost` 与组件局部样式 |
| 局部 `<style>` | 13 个组件每个各 1 段内联 `<style>`，共 13 段 |
| 弹窗遮罩 | 8 个弹窗各自实现 `.overlay`，`z-index` 分别为 40、50、55、60、70，背景均为 `rgba(0,0,0,0.28)` 左右 |
| 设计令牌 | `tokens.css` 200 行；已有明暗主题、8 套强调色、`glass-thick/thin/clear`、模糊 32/24px、饱和度 180%、聚焦环与进度条变量 |
| 基础样式 | `base.css` 245 行；已有玻璃工具类、三类按钮、状态标签、进度条和全局 `prefers-reduced-motion` 降级 |
| UI 构建体积 | `dist` 中 JS 388,340 B（gzip 117,511 B），CSS 8,406 B（gzip 2,367 B），HTML 606 B（gzip 374 B） |
| 文档引用 | `tokens.css` 注释指向 `docs/UI_DESIGN_REPORT.md`，该文件目前不存在 |

### 2.2 影响“精致感”的六个具体问题

1. **背景是纯色，玻璃没有可折射的内容。** `app-shell` 使用 `background: var(--bg)`。侧栏和任务列表即使有 `backdrop-filter`，下面也只有纯色，视觉上接近普通灰白卡片。
2. **玻璃层次只有“磨砂 + 顶边高光”。** `.glass-thick::before` 只画了一条顶部内高光，没有底部暗边、边缘折射、色散或内外阴影层次；`.glass-clear` 只有半透明底色，没有模糊。
3. **按钮尺寸与反馈不统一。** 三种按钮高度分别为 36、34、32px；按压只有 `scale(0.98)`，没有弹簧回弹、持续光斑或按压形变；90 个裸按钮的局部样式各自为政。
4. **弹窗缺少统一外壳。** 8 个弹窗复制了 8 份遮罩样式，层级不一致，入场和退场没有过渡，Esc 关闭、焦点回收和 busy 状态下禁止遮罩关闭都没有统一保证。
5. **列表与进度动效偏弱。** 任务行没有进出场和重排过渡；进度条动画作用于 `width`，会触发布局计算，且缺少下载中的流动高光与完成反馈。
6. **缺失设计文档。** `tokens.css` 声明的设计来源文件不存在，后续重构没有单一说明入口。

### 2.3 可保留的基础

- 现有明暗两套令牌和 8 套强调色可以直接复用。
- `prefers-reduced-motion` 已有全局降级，可以继续扩展为动效与透明度的完整降级。
- 组件语义与 `aria-*` 基础较好，适合在原有结构上增量改造，不需要重写业务逻辑。

## 三、开源项目调研结论

星标、版本、许可证与 npm 元数据核对时间为 2026-12-25。npm registry 在本机可访问（HTTP 200）。

| 项目 | 版本与许可证 | 关键事实 | 采用结论 |
| --- | --- | --- | --- |
| `0kzh/glisse`（Glisse） | npm `glisse@1.0.2`；MIT；约 2.6k stars | React ≥18；无运行时依赖；解包约 907 KB；样式随组件注入；提供 `Glass`、`Button`、`Switch`、`Slider`、`SegmentedControl`、`Dialog`、`Modal`、`Sheet`、`Sidebar`、`Toolbar`、`Progress`、`Spinner`、`Menu`、`ContextMenu`、`Input`、`SearchField` 等；用 `--lg-*` 自定义属性换肤；支持 `data-theme`、减少透明、增强对比、减少动效；Chromium 可直接折射实时页面；可用 `data-glisse-refraction="off"` 关闭折射 | **主方案：材质与控件层** |
| `motiondivision/motion`（Motion） | npm `motion@15.0.3`；MIT；约 37.4k stars | React 18/19；从 `motion/react` 导入；提供 `layoutId`、`AnimatePresence`、弹簧、手势与布局动画；支持 `MotionConfig reducedMotion="user"` | **主方案：编排动效层** |
| `bilalgursen/liquid-glass`（Liquid Glass UI） | MIT；约 8.0k stars | React 19 + Tailwind CSS v4 + `@/` 别名；WebGL2 渲染；按动作命名的组件集；部分组件还依赖 `@ui-sdk/core` 与 `@ui-sdk/react`；源码复制模式 | 不安装。Tailwind v4 与现有原生 CSS 冲突，WebGL2 对多表面成本较高。保留为“指针下膨胀”和果冻按压的视觉参考 |
| `Glass-HQ/liquid-glass` | npm `@glass-hq/liquid-glass@0.1.2`；MIT；约 654 stars | React ≥19；WebGL2 worker；抓取页面内容为瓦片再渲染；包含 capture、render、optics、motion、controls 等模块 | 不安装。抓取与合成引擎较重，版本仍处 0.1.x。保留为光学参数与按压回弹参考 |
| `DavidHDev/react-bits`（React Bits） | MIT + Commons Clause；约 55k stars | 220+ 动画组件，提供 TS/JS × CSS/Tailwind 四种变体；源码复制模式 | 只参考，不复制代码。Commons Clause 会给 MIT 项目的再分发带来额外说明成本 |
| `magicuidesign/magicui`（Magic UI） | MIT；约 24.5k stars | 依赖 Tailwind 与 Motion 系；提供 Shimmer、Shiny、Ripple 按钮与 Border Beam 等 | 只参考。Tailwind 依赖不合适；可借鉴“下载中边框流光”的思路并用纯 CSS 实现 |

### 3.1 其他候选的处理

- `rdev/liquid-glass-react`：曾是最知名的单组件封装，但最后更新停在 2025-06，非 Chromium 浏览器只有部分效果，不作为新依赖。
- `shuding/liquid-glass`：极简 SVG 位移滤镜示例，适合查阅实现原理，不直接安装。
- `naughtyduk/liquidGL`：含透镜与色差能力，但 README 提示大尺寸透镜在 Safari 不稳定；本项目 Electron 使用 Chromium，仍不采用其整包方案。
- `AndrewPrifer/liquid-dom`：依赖 WebGPU 与实验性 HTML-in-Canvas，默认 Chrome 需开启实验开关，不适合正式桌面应用。
- `ybouane/liquidglass`：仓库没有 LICENSE 文件，禁止直接复用。
- `Meridius-Labs/electron-liquid-glass`：只支持 macOS 26，不适用于 Windows 上的 LocalDM。
- 轻量后备：`liquid-glass-component@1.1.5`（MIT、React ≥18、解包约 49.7 KB、SVG 位移 + `backdrop-filter`）。若 Glisse 的技术验证失败，可用它或手写 CSS/SVG 作为降级方案。

### 3.2 为什么选 Glisse + Motion

1. **Glisse 的技术路线适合 Electron。** Electron 44 使用 Chromium。Glisse 在 Chromium 上可以直接折射实时页面内容，不依赖截图快照，也不需要 Tailwind。
2. **Glisse 的组件覆盖本项目大部分控件。** 按钮、开关、滑块、分段控件、弹窗、提示、进度条都能直接对应现有界面。
3. **Glisse 原生处理无障碍降级。** 它会在减少透明、增强对比和减少动效偏好下自动切换为不透明或即时状态，减少自写逻辑。
4. **Motion 只负责 Glisse 没覆盖的编排。** 例如侧栏选中指示滑动、任务行进出场、列表重排、Toast 和拖放遮罩。这样不会和 Glisse 自带的弹窗弹簧重复叠加。
5. **两者都是 MIT。** 只要在发行包中保留许可证与版权声明，就能用于 LocalDM 的 MIT 项目。

## 四、设计方向：精致化液态玻璃

### 4.1 层次模型

界面从下到上分为四层，玻璃只出现在前三层：

1. **环境光背景**：低饱和的强调色光斑，给玻璃提供可折射的内容。
2. **磨砂框架**：标题条、工具栏、状态栏。只做模糊、提亮和边缘高光，不做透镜折射，避免工具栏内每个控件都在扭曲背景。
3. **玻璃面板与弹窗**：侧栏、任务列表外壳、弹窗。使用 Glisse `Glass` 或共享玻璃样式，带轻微边缘弯折与色散。
4. **扁平行**：任务行、设置项、下拉选项。只在悬停、选中、聚焦时使用底色和描边变化，不逐行开启 `backdrop-filter`。

### 4.2 环境光背景

- 在 `App.tsx` 的 `app-shell` 内新增一个 `aria-hidden` 的 `.app-ambient` 背景层，固定铺满窗口，`pointer-events: none`，位于所有内容之后。
- 用三组大面积径向渐变代替图片或 Canvas：第一组取 `var(--tint)`，第二组用冷蓝色，第三组用青色；明暗主题各自设定透明度。
- 背景只做极慢的位移动画（约 36 秒一轮，交替往返），且只用 `transform`。`prefers-reduced-motion: reduce` 时停止动画，保留静态渐变。
- 不使用 WebGL 或不透明壁纸，避免额外显存和渲染成本。

### 4.3 三级玻璃材质

| 层级 | 使用位置 | 目标参数 | 折射 |
| --- | --- | --- | --- |
| 磨砂框架 | TitleBar、Toolbar、StatusBar | 填充用 `glass-thick`；模糊 32px；饱和 180%；顶部 1px 内高光、底部 1px 内暗边、外阴影；圆角 16–20px | 关闭 |
| 玻璃面板 | Sidebar、TaskList 外壳 | 填充 `glass-thick` 或 `glass-thin`；模糊 24–32px；弯折 0.20；色散 0.12；边缘光 0.22；阴影 0 8px 32px | 开启，仅整块面板 |
| 玻璃弹窗 | 8 个对话框 | 填充提高到明色 0.78 / 暗色 0.80 以保证文字可读；模糊 32px；弯折 0.28；色散 0.20；边缘光 0.30；大阴影 | 开启，仅弹窗主体 |
| 扁平内容 | 任务行、列表头、设置条目、菜单项 | 无 `backdrop-filter`；底色、描边、阴影变化 | 关闭 |

补充规则：

- 所有玻璃表面统一使用 1px 外描边、顶部内高光和底部内暗边，形成有厚度的边缘。
- 文字直接放在玻璃上时，填充透明度不得低于上表下限；小字号次要文字必须通过 4.5:1 对比度检查。
- 在 `prefers-reduced-transparency: reduce` 下，把填充提高到约 0.94，并移除 `backdrop-filter`；在 `prefers-contrast: more` 下改为接近不透明并加深描边。
- 在应用根节点提供 `data-reduced-transparency` 或“高性能外观”开关，关闭折射时给根节点设置 `data-glisse-refraction="off"`，保留磨砂与边缘光。

### 4.4 按钮规范

| 场景 | 样式 | 说明 |
| --- | --- | --- |
| 主操作（添加、保存、确认、开始下载） | Glisse `Button`，`variant="filled"` | 强调色填充；异步操作使用 `loading`；同一区域最多 1 个 |
| 次操作（暂停、继续、全部暂停、取消） | Glisse `Button`，默认玻璃变体 | 与主按钮形成材质对比 |
| 危险操作（删除选中、清空、移除） | Glisse `Button`，`destructive` | 不手写红色覆盖 |
| 批量清理与图标操作 | 本地 `.btn-quiet` 扁平胶囊 | 工具栏不堆叠 8 个玻璃透镜；保留悬停底色与 32px 最小点击区 |
| 行内文字操作 | 扁平文字按钮 | 悬停出现淡色底，不使用玻璃 |

交互细节：

1. 普通按钮按下时沿按压方向轻微拉伸、垂直方向压扁，并跟随指针产生高光；松手后弹簧回位。这些由 Glisse 自带，不再写指针跟踪脚本。
2. 小尺寸图标按钮设置 `--lg-press-stretch: none`，避免 28px 图标在按压时抖动。
3. 圆角使用 `--lg-corner-shape: squircle`，在支持的 Chromium 版本显示连续曲率圆角；不支持的版本自动回退为普通圆角。
4. 尺寸统一为 28 / 32 / 40px 三档，分别用于紧凑控件、工具栏与弹窗按钮、主要确认按钮；移除 34px、36px 的混用。
5. 焦点环继续使用现有 `--focus-ring`；禁用态透明度保持 0.4；加载态由 Glisse 的 `loading` 负责。

### 4.5 动效规范

统一使用三档时长与两种弹簧：

- 快速：120ms，用于颜色、描边、透明度。
- 常规：200ms，用于提示条、遮罩、进度条。
- 慢速：320ms，用于弹窗和较大的位移。
- 标准缓动：`cubic-bezier(0.22, 1, 0.36, 1)`。
- 紧凑弹簧：`stiffness 520 / damping 36 / mass 0.8`，用于侧栏选中指示、小块布局变化。
- 柔和弹簧：`stiffness 360 / damping 32 / mass 0.9`，用于任务行、提示条、拖放盒。

| 对象 | 触发 | 动效 |
| --- | --- | --- |
| 侧栏选中项 | 切换分类或状态 | 一个共享玻璃指示块用 `layoutId` 在各行之间滑动，由紧凑弹簧回弹；文字与计数颜色同步淡变 |
| 任务行 | 新增、删除、排序变化 | 进入：透明度 0→1、上移 6px→0，180ms；离开：透明度与高度收起，150ms；重排：只做 `layout="position"` 的柔和弹簧，避免与进度刷新冲突 |
| 进度条 | 进度更新 | 改用 `transform: scaleX()`，220ms 线性过渡；下载中叠加一条 2.4 秒循环的柔和高光；完成时切换成功色并播放一次 420ms 光晕 |
| 状态标签 | 状态变化 | 背景、文字、描边 180ms 淡变；下载中的状态点每 1.8 秒呼吸一次 |
| 弹窗 | 打开、关闭 | 使用 Glisse `Dialog` 或 `Modal` 自带的原生 `<dialog>` 与弹簧；LocalDM 不再叠加第二套缩放动画 |
| 遮罩 | 弹窗打开、关闭 | 透明度 0→1，160ms；不做全屏缩放；背景模糊不超过 6px |
| 提示条 Toast | 出现、消失 | 自下方 8px 滑入并淡入，200ms；退场 150ms 仅淡出 |
| 拖放遮罩 | 文件拖入、拖出 | 遮罩淡入 140ms；中央玻璃盒从 0.96 弹性放大到 1 |
| 空状态 | 列表为空 | 图标与文字做一次 240ms 的轻微上浮，不循环跳动 |

降级规则：

- 根部包裹 Motion 的 `MotionConfig reducedMotion="user"`。
- `prefers-reduced-motion: reduce` 下，Glisse 自带的弹簧会即时结束；LocalDM 自写的 CSS 与 Motion 动效全部改为无位移、无循环，只保留必要的透明度切换。
- 所有动画只使用 `transform` 与 `opacity`，不动画化 `width`、`height`、`top`、`left`；列表重排的布局动画只用于低频操作。

### 4.6 图标与信息密度

- 新增一个本地内联 SVG 图标文件（16px、1.5px 描边、`currentColor`），覆盖添加、暂停、继续、设置、关于、搜索、排序、各下载分类、RSS、去重、完成、警告、失败与关闭。不新增图标库依赖。
- 速度、百分比、文件大小继续使用等宽数字与 `tabular-nums`。
- 保留现有 228px 侧栏、40px 标题条、48px 工具栏、36px 状态栏与 52px 行高；这次重构不改变窗口骨架尺寸。

## 五、组件与文件改造清单

| 文件或新增文件 | 改造内容 | 阶段 |
| --- | --- | --- |
| `src/styles/tokens.css` | 增加环境光、三级玻璃边缘、阴影、动效时长与缓动令牌；把 `--lg-*` 变量桥接到现有 `--tint`、`--label`、`--glass-*`；保留 8 套强调色与明暗主题 | 1 |
| `src/styles/base.css` | 重写玻璃工具类；新增 `.btn-quiet`、统一弹窗遮罩与滚动阴影、按钮与进度条基础规则；补全减少透明与增强对比降级；删除失效的 `.glass-clear` 空白实现 | 1 |
| `src/styles/glass.css`、`src/styles/motion.css`（新增） | 拆分玻璃材质与动效规则，避免 `base.css` 继续膨胀；由 `base.css` 统一导入 | 1 |
| `src/components/ui/AppButton.tsx`（新增） | 封装 Glisse 按钮与本地点击按钮的变体映射，统一尺寸、图标、loading 和禁用态 | 1 |
| `src/components/ui/DialogShell.tsx`（新增） | 统一 8 个弹窗的遮罩、玻璃主体、标题栏、关闭按钮、滚动区域和底部操作区；处理 Esc、焦点回收和 busy 时禁止关闭 | 1 |
| `src/components/ui/Icon.tsx`（新增） | 本地 SVG 图标集 | 1 |
| `src/App.tsx` | 增加环境光背景层；用统一 Toast 组件替换内联 Toast；重做拖放遮罩；保留全部状态逻辑与 IPC 调用 | 2 |
| `src/components/TitleBar.tsx` | 套用磨砂框架；品牌状态点改为轻呼吸；保留窗口拖动区域 | 2 |
| `src/components/Toolbar.tsx` | 添加按钮改为主填充按钮；暂停、继续、全部暂停、全部恢复改玻璃按钮；批量清理改扁平胶囊并加入图标；分组间距与分隔线统一 | 2 |
| `src/components/Sidebar.tsx` | 套用玻璃面板；每个分类与工具项增加图标；选中指示改为共享布局指示块；保留现有回调 | 2 |
| `src/components/TaskList.tsx` | 搜索框、排序与分页控件精致化；任务行改为扁平行并加入选中左侧强调条；进度条改 `scaleX` 与流动高光；加入行进出场与重排；状态标签统一；空状态增加图标与添加入口 | 2 |
| `src/components/StatusBar.tsx` | 套用磨砂框架；速度与连接状态用等宽数字；长路径截断；状态点呼吸 | 2 |
| `src/components/DeleteConfirmDialog.tsx` | 改用 `DialogShell` 与 Glisse `Dialog` 语义；确认按钮使用 `destructive`，删除进行中禁止关闭 | 3 |
| `src/components/OnboardingDialog.tsx` | 改用 `DialogShell`；三步内容改为玻璃卡片；主按钮使用 `filled` | 3 |
| `src/components/AboutDialog.tsx` | 改用 `DialogShell`；版本、运行环境、本地服务三张卡片改为玻璃面板；复制令牌与更新日志按钮统一 | 3 |
| `src/components/SubscriptionsDialog.tsx` | 改用 `DialogShell`；表单卡片、列表与操作按钮统一；移除重复遮罩样式 | 3 |
| `src/components/DuplicatesDialog.tsx` | 改用 `DialogShell`；扫描结果与清理按钮统一；危险操作使用 `destructive` | 3 |
| `src/components/TaskDetailDialog.tsx` | 改用 `DialogShell`；头部任务信息、统计卡、详情面板和底部操作区统一；按钮尺寸与图标统一 | 3 |
| `src/components/AddUrlDialog.tsx` | 改用 `DialogShell`；链接输入区、批量列表、质量与字幕选项改为玻璃输入与分段控件；提交按钮支持 loading | 4 |
| `src/components/SettingsDialog.tsx` | 先拆出通用、高级、系统三个面板文件，再接入 Glisse `Switch`、`Slider`、`SegmentedControl`、`Input`；保留 ToolsManager 逻辑与所有设置项键名 | 4 |
| `docs/UI_DESIGN_REPORT.md`（补建） | 补一份简版设计令牌说明，或把 `tokens.css` 注释改为指向本计划；推荐补建，消除失效引用 | 1 |
| `THIRD_PARTY_NOTICES.md`（新增） | 记录 Glisse 与 Motion 的 MIT 许可证、版本与来源链接 | 5 |
| `LocalDM-UI重构报告.md`（新增） | 记录版本号、修改文件 SHA-256、构建体积变化、验证结果和未实测项 | 5 |

不动的部分：`electron/`、`shared/`、`extension/`、`src/stores/`、`src/utils/theme.ts`、`src/i18n.ts` 与 IPC 协议。主题切换和强调色切换保持原有接口。

## 六、实施步骤与验收门槛

### 阶段 0：技术验证

1. 锁定版本安装 `glisse@1.0.2` 与 `motion@15.0.3`，确认锁文件更新。
2. 新建临时演示页 `ui-lab.html`（不进入正式路由），放入环境光背景、Glisse `Glass`、三种按钮、`Dialog` 与 Motion 列表动效。
3. 在 Vite 预览与 Chrome 中检查渲染、点击、键盘、明暗主题、强调色与减少动效；记录构建前后 JS/CSS 原始与 gzip 体积。
4. 同时尝试恢复 Electron 运行时。若 Electron 仍无法下载，后续用 Chrome 无头截图与 Vite 构建验证界面，并在报告中标注 Electron E2E 未实测。

门槛：Glisse 在 React 19 + Vite 6 下无报错，无 Tailwind 依赖，演示页通过；否则切换到后备方案（`liquid-glass-component` 或纯 CSS/SVG 材质 + Motion）。

### 阶段 1：基础层

完成令牌、玻璃样式、图标、`AppButton` 与 `DialogShell` 骨架，补建设计文档。

门槛：`npx tsc --noEmit` 与 `npm run build:ui` 通过；明暗主题、蓝绿强调色、减少动效、减少透明四组截图无文字不可读。

### 阶段 2：主界面

依次改造 App 外壳、标题条、工具栏、侧栏、任务列表与状态栏。

门槛：1280×800 与 1440×900 下布局不溢出；50 行任务列表滚动流畅；工具栏窄宽度换行正常；空状态、选中态、下载中、暂停、完成、失败状态都能截图核对。

### 阶段 3：弹窗层

把 6 个常规弹窗迁到 `DialogShell`，`DeleteConfirmDialog` 改用 Glisse `Dialog`。逐项核对遮罩点击、Esc、焦点、滚动、层级和 busy 状态。

门槛：8 个弹窗都能打开、关闭、键盘操作；右键菜单不被弹窗遮挡；删除进行中、提交进行中不能误关弹窗。

### 阶段 4：表单与设置

拆分 `SettingsDialog`，接入 Glisse 表单控件，再迁移 `AddUrlDialog`、`TaskDetailDialog` 的输入与操作区。

门槛：设置保存、重置、导入、导出、代理测试、API 令牌重置、任务导入导出全部回归；链接批量添加、质量选择、字幕选项、重复链接处理行为不变。

### 阶段 5：清理、回归与交付

1. 删除 13 个组件里已迁移的重复 `<style>`、8 份 `.overlay` 旧样式与多余 `z-index`。
2. 添加第三方许可证声明，更新 README 的界面说明，版本号建议升为 **v1.4.0**（待确认）。
3. 运行完整验证：
   - `npx tsc --noEmit`
   - `npx tsc --noEmit -p tsconfig.electron.json`
   - `npm run build:ui`
   - `npm run build`
   - `npm run smoke`
   - `npm run e2e`（仅在 Electron 运行时可用时）
4. 用 Chrome 无头模式截取 1280×800、1440×900 的明暗主题与多强调色截图，包括主界面、设置、添加链接、任务详情、订阅、去重、关于、引导、删除确认。
5. 输出修改报告，包含版本号、每个改动文件的 SHA-256、构建体积前后对比、已验证项与未实测项。

## 七、风险与应对

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| Glisse 仍处 1.x，接口可能变化 | 升级时改动扩散 | 锁定 `1.0.2`；所有 Glisse 组件只通过 `ui/` 包装层使用，业务组件不直接散落导入 |
| 折射在低端显卡上开销偏高 | 滚动卡顿、CPU 占用升高 | 仅面板和弹窗开启折射；任务行不用玻璃；提供关闭折射开关；隐藏窗口时暂停背景动画；阶段 2 做 50 行列表压力检查 |
| Glisse 弹窗使用原生 `<dialog>` 顶层 | 与现有 `z-index` 菜单、拖放层冲突 | 弹窗逐项迁移；Glisse 弹窗不写 `z-index`；右键菜单与 Toast 的层级单独回归 |
| 文字在玻璃上对比度不足 | 可读性下降 | 设置填充透明度下限；明暗两套都检查 4.5:1；保留减少透明降级 |
| 新增两个运行时依赖 | 包体增大、离线构建风险 | 阶段 0 记录实际 gzip 增量；锁版本与锁文件；若安装或兼容失败则启用后备方案 |
| Electron 运行时缺失 | 无法执行 Electron E2E | 阶段 0 尝试恢复；失败时以 Chrome 无头截图、Vite 构建与 smoke 回归为准，并在报告中标明未实测 |
| 大规模组件改造引入行为回归 | 设置、添加任务等流程受影响 | 不改业务逻辑与 IPC；每阶段跑类型检查与构建；阶段 4 专项回归所有表单动作 |
| 许可证合规 | 发行包缺少声明 | 只选用 MIT 项目；新增 `THIRD_PARTY_NOTICES.md`；不复制 React Bits 代码 |
| 样式优先级冲突 | 旧样式覆盖新控件 | Glisse 样式先注入，项目样式后加载；包装层统一尺寸；每阶段截图对比 |

## 八、待确认的决策

1. **是否接受新增 `glisse@1.0.2` 与 `motion@15.0.3` 两个运行时依赖？** 推荐接受。若希望零新增依赖，可改为“Motion + 手写 CSS/SVG 玻璃”，但按钮按压形变与折射的完成度会降低。
2. **玻璃强度选哪一种？** 推荐“克制精致”：环境光背景、框架磨砂、面板与弹窗轻微折射、按钮透镜、任务行扁平。备选是“强液态”：侧栏、工具栏、列表行都使用更明显的透镜折射，但性能和可读性风险更高。
3. **改造范围是否一次覆盖全部 13 个组件与 8 个弹窗？** 推荐一次完成。若希望降低风险，可先在阶段 2 主界面验收后再继续弹窗与设置。
4. **是否在设置中增加“减少透明 / 关闭折射”开关？** 推荐增加，默认跟随系统，允许手动强制开启。这样低端显卡用户和不喜欢强玻璃效果的用户都有退路。

以上四项若都按推荐执行，可以直接进入阶段 0 技术验证。版本号建议从 v1.3.0 升到 v1.4.0；如需升为 v2.0.0，可在实施前确认。

## 九、参考资料（MLA 格式）

“Glisse.” *GitHub*, 0kzh, https://github.com/0kzh/glisse. Accessed 25 Dec. 2026.

“Liquid Glass.” *GitHub*, Glass-HQ, https://github.com/Glass-HQ/liquid-glass. Accessed 25 Dec. 2026.

“Magic UI.” *GitHub*, magicuidesign, https://github.com/magicuidesign/magicui. Accessed 25 Dec. 2026.

“Motion.” *GitHub*, motiondivision, https://github.com/motiondivision/motion. Accessed 25 Dec. 2026.

“React Bits.” *GitHub*, DavidHDev, https://github.com/DavidHDev/react-bits. Accessed 25 Dec. 2026.

Gürsen, Bilal. “Liquid Glass UI.” *GitHub*, https://github.com/bilalgursen/liquid-glass. Accessed 25 Dec. 2026.

“glisse.” *npm*, https://www.npmjs.com/package/glisse. Accessed 25 Dec. 2026.

“motion.” *npm*, https://www.npmjs.com/package/motion. Accessed 25 Dec. 2026.

“@glass-hq/liquid-glass.” *npm*, https://www.npmjs.com/package/@glass-hq/liquid-glass. Accessed 25 Dec. 2026.

“liquid-glass-component.” *npm*, https://www.npmjs.com/package/liquid-glass-component. Accessed 25 Dec. 2026.