# LocalDM UI 设计说明

本文件说明 LocalDM v1.4.0 的液态玻璃界面规范，是 `src/styles/tokens.css` 注释指向的设计基准。实现以「克制精致」为原则：玻璃材质集中在框架、面板与弹窗，任务列表保持可读优先的扁平层级。

## 一、设计原则

1. **信息先于材质**。任务名、进度、状态和按钮文字必须清晰。背景模糊和折射只用于区分层，不遮盖内容。
2. **一台设备，三层面板**。框架（工具栏、状态栏、侧栏）使用重磨砂，列表和内容卡使用轻玻璃，弹窗使用高浓度玻璃与独立阴影。
3. **光只做背景**。`AmbientBackground` 在应用最底层绘制随强调色变化的柔和光斑；前景玻璃通过 `backdrop-filter` 采样它，不额外增加 DOM 装饰。
4. **动效解释变化**。选中切换、弹窗进出、列表重排与 Toast 使用 Motion 弹簧或短缓动；进度更新只用 `transform`，不触发排版抖动。
5. **默认可退让**。系统减少动效、减少透明与设置里的“减少透明效果”都能关闭模糊、折射和位移动画。

## 二、设计令牌（`src/styles/tokens.css`）

| 类别 | 令牌 | 说明 |
| --- | --- | --- |
| 背景 | `--bg` `--bg-elevated` `--ambient-base` `--ambient-a/b/c` | 明暗底色与环境光三色；`--ambient-a` 由 `--tint` 混合得到 |
| 文字 | `--label` `--label-secondary` `--label-tertiary` | 主、次、弱三级文字；浅色与深色分别定义 |
| 强调色 | `--tint` `--tint-strong` `--tint-soft` `--tint-on` | 8 套强调色由 `theme.ts` 写入根节点，组件只引用变量 |
| 玻璃材质 | `--glass-chrome` `--glass-panel` `--glass-modal` `--glass-opaque` | 框架、面板、弹窗与不透底场景四档 |
| 玻璃边缘 | `--glass-stroke` `--glass-stroke-soft` `--glass-inner-highlight` `--glass-rim-bottom` `--glass-sheen` | 顶部高光、底部内阴影与描边 |
| 阴影 | `--glass-shadow` `--glass-modal-shadow` | 面板轻阴影与弹窗大投影 |
| 表面 | `--surface-soft` `--surface-input` `--surface-input-focus` `--row-hover` `--row-selected` `--scrim` | 内嵌卡片、输入框、行悬停/选中与遮罩 |
| 动效 | `--motion-fast` `--motion-base` `--motion-slow` `--ease-out` | 120 / 200 / 320 ms 与标准缓出曲线 |
| 圆角 | `--radius-xs` 至 `--radius-2xl` `--radius-full` | 8 / 10 / 12 / 16 / 20 / 28 / 999 px |
| 间距 | `--space-1` 至 `--space-8` | 4 / 8 / 12 / 16 / 20 / 24 / 32 px |
| 字体 | `--font-ui` `--font-mono` | 系统 UI 字体栈与等宽字体栈；数字用等宽数字 |
| 字号 | `--text-11` 至 `--text-28` | 11 / 12 / 13 / 15 / 17 / 20 / 22 / 28 px |
| 模糊 | `--glass-blur-thick` `--glass-blur-thin` `--glass-saturate` | 32 px / 24 px / 180% |
| 骨架 | `--sidebar-width` `--row-height` `--titlebar-height` `--toolbar-height` `--statusbar-height` | 228 / 52 / 40 / 48 / 36 px，保持原骨架尺寸 |
| 其他 | `--focus-ring` `--progress-height` `--thread-bar-height` | 焦点环与 6 px 进度条 |

### Glisse 变量桥接

`tokens.css` 末尾把 Glisse 的 `--lg-*` 变量映射到 LocalDM 令牌，使 Glisse 控件自动跟随主题与强调色：

- `--lg-foreground`、`--lg-muted` 对应 `--label`、`--label-secondary`。
- `--lg-fill`、`--lg-on`、`--lg-destructive` 对应 `--tint`、`--success`、`--error`。
- `--lg-glass`、`--lg-surface`、`--lg-field-glass` 对应三级玻璃与输入表面。
- `--lg-ring` 对应强调色焦点环；`--lg-rim` 等折射参数由 `glass.css` 与减少透明逻辑控制。

## 三、样式分层

| 文件 | 职责 |
| --- | --- |
| `tokens.css` | 颜色、玻璃、环境光、动效、圆角、间距、字体与骨架令牌；Glisse 桥接 |
| `base.css` | 重置、排版、滚动条、焦点可见性、按钮基础类与通用降级规则；末尾 `@import` 其余三层 |
| `glass.css` | 框架/面板玻璃工具类、Glisse 弹窗与菜单的材质覆写、`data-reduce-transparency` 降级 |
| `motion.css` | 进度条高光、状态点呼吸、Toast 与拖放遮罩过渡、空状态上浮与 `prefers-reduced-motion` 降级 |
| `components.css` | 主界面骨架与 8 个弹窗/设置页的组件样式（按组件名分段）；末尾含 720 px 响应式规则 |

## 四、基础组件

| 组件 | 位置 | 用法 |
| --- | --- | --- |
| `Icon` | `src/components/ui/Icon.tsx` | 本地内联 SVG，16 px 网格、1.5 px 描边、`currentColor`；覆盖添加、播放/暂停、删除、设置、分类、工具、状态与导航共 34 个图标 |
| `AppButton` | `src/components/ui/AppButton.tsx` | `variant`: `primary`（Glisse filled）/ `glass`（Glisse 玻璃按钮）/ `quiet`（扁平文本按钮）/ `danger`（destructive）；`size`: `sm` / `md` / `lg`；支持 `icon`、`loading`、`tone` 与 `type` |
| `DialogShell` | `src/components/ui/DialogShell.tsx` | 基于 Glisse `Modal`；统一头部（图标、标题、副标题、右侧操作）、可滚动正文与底部操作区；关闭延迟 240 ms；`busy` 时禁用关闭与 Esc；支持 `width`、`maxHeight`、`size` |
| `Toast` | `src/components/ui/Toast.tsx` | 底部居中玻璃提示条；进入上移 10 px 并从 0.98 放大到 1（弹簧 420/32/0.8），退出上移 6 px 并淡出 |
| `AmbientBackground` | `src/components/ui/AmbientBackground.tsx` | 固定底层环境光，包含 `blob-a`、`blob-b`、`blob-c` 三团径向渐变光斑 |
| `AnimatePresence` / `motion` | `src/utils/motion.ts`、各组件 | 共享弹簧参数：`SPRING_SNAPPY`（520/36/0.8）、`SPRING_SOFT`（360/32/0.9）与 `EASE_OUT [0.22, 1, 0.36, 1]` |

## 五、组件与交互清单

### 主界面

- **工具栏**：添加下载使用 Glisse 主填充按钮；暂停、继续、全部暂停、全部恢复使用玻璃按钮；删除选中、清空已完成/失败使用 `.btn-quiet` 文本按钮。保留原 48 px 高度与分组顺序。
- **侧栏**：228 px 玻璃面板；分类与工具项各有图标与计数；选中指示使用 Motion `layoutId="sidebar-active-pill"` 的共享玻璃胶囊，弹簧切换。
- **任务列表**：搜索框为 Glisse `SearchField`；排序为 Glisse `Select`；任务行为扁平玻璃卡，选中时左侧显示强调条；进度条用 `--progress` + `transform: scaleX()`，下载中叠加流动高光；新增/删除与排序使用 `AnimatePresence` 与 `layout="position"`。
- **状态栏**：36 px 磨砂条；速度与流量数字等宽；连接状态点呼吸；长路径截断显示。
- **拖放遮罩**：文件拖入显示环境光玻璃卡片，中央图标从 0.96 弹性放大到 1。

### 弹窗（8 个）

| 弹窗 | 承载方式 | 说明 |
| --- | --- | --- |
| `AddUrlDialog` | `DialogShell` + `AppButton` + 玻璃样式原生表单控件 | 保留链接校验、批量、播放列表、媒体附加选项、定时、重复链接策略与高级选项；输入框、下拉框与复选框统一套用 `.add-url` 作用域样式 |
| `SettingsDialog` | `DialogShell`（宽 880）+ Glisse `SegmentedControl` + `AppButton` + 玻璃样式原生表单控件 | 三面板（常规、进阶、系统）保留全部设置键；左侧导航用 Motion 胶囊；新增“减少透明效果”复选框 |
| `TaskDetailDialog` | `DialogShell` + Glisse `SegmentedControl` + `AppButton` | 三个标签页（下载状态、速度限制、下载完成选项）保留速度曲线、哈希、线程条形与全部操作 |
| `DeleteConfirmDialog` | Glisse `Dialog` | 语义化标题与描述；危险操作使用 destructive 按钮；忙碌时禁止关闭 |
| `OnboardingDialog` | `DialogShell` | 三步引导卡片与主按钮 |
| `AboutDialog` | `DialogShell` | 版本、运行环境、本地服务、更新状态与日志操作 |
| `SubscriptionsDialog` | `DialogShell` + Glisse `Switch` + `AppButton` | 订阅源新增、启停、立即检查与删除 |
| `DuplicatesDialog` | `DialogShell` | 重复文件扫描、勾选与移入回收站确认 |

`TaskDetailDialog` 与 `SettingsDialog` 的 CSS 位于 `components.css` 末尾的 `.task-detail`、`.settings-dialog` 作用域内。其他弹窗复用 `glass.css` 的 `.ldm-modal` 与 `components.css` 的通用表单规则。

## 六、无障碍与降级

1. **减少动效**：根节点使用 `MotionConfig reducedMotion="user"`；`prefers-reduced-motion: reduce` 下 `motion.css` 关闭循环高光、呼吸与位移动画，仅保留透明度切换。
2. **减少透明**：`prefers-reduced-transparency: reduce` 与根节点 `data-reduce-transparency="true"` 都会把玻璃表面改为不透明底色并移除 `backdrop-filter`；Glisse 光学折射层在 `dataset.glisseRefraction = 'off'` 时停用。
3. **手动开关**：设置 → 常规 → 外观 → “减少透明效果（关闭背景模糊与玻璃折射）”，保存后 `applyReduceTransparency()` 立即生效，并写入 `AppSettings.reduceTransparency`。
4. **键盘与焦点**：原生 `<dialog>` 管理焦点回收；按钮、输入框、复选框与分段控件均有 `:focus-visible` 强调色焦点环；关闭按钮与导航按钮保留 `aria-label`。
5. **对比度**：深色主题提高文字与描边不透明度；玻璃面板使用 `--glass-stroke` 保证边界可见；`.btn-quiet` 在悬停与聚焦时显示底色。

## 七、文件与维护约定

- 新增界面优先使用 `AppButton`、`DialogShell`、`Icon` 与令牌变量，不写内联 `<style>`，不新增硬编码颜色与圆角。
- 玻璃材质只在 `glass.css` 与 `tokens.css` 修改；动效参数只在 `motion.ts` 与 `motion.css` 修改。
- 修改 Glisse 相关样式时使用 `.ldm-*` 或组件作用域前缀，避免覆盖库内其他控件的默认行为。
- 主题与强调色仍由 `src/utils/theme.ts` 写入 `data-theme`、`data-accent` 与 CSS 变量，不新增第二套主题机制。
- 开发期视觉回归页位于 `ui-lab.html` 与 `src/ui-lab.tsx`，仅用于 Vite 开发服务器，不随 `index.html` 进入生产构建。