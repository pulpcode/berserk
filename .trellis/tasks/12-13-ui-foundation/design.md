# 设计：设计令牌与通用元件

跨任务原则见父任务 [design.md](../12-13-ui-ux-refresh/design.md)；现状锚点见 [inventory.md](../12-13-ui-ux-refresh/research/inventory.md)。

## 1. 令牌表（初值，实施中可微调对比度，不改语义）

| 族 | 令牌 | 值 |
| --- | --- | --- |
| 中性 | `--bg`（页面底） | `#f5f7fa` |
|  | `--surface` / `--surface-subtle` / `--surface-hover` | `#ffffff` / `#f8fafc` / `#f1f5f9` |
|  | `--line` / `--line-strong` / `--faint` | `#e5e9ef` / `#d5dbe3` / `#eef1f5` |
|  | `--text`（= `--ink`） / `--muted` / `--subtle` | `#111827` / `#5f6b7a` / `#8a94a3` |
|  | `--border` | `var(--line)` |
| 主色 | `--accent` / `--accent-hover` / `--accent-pressed` | `#0e7490` / `#0c6580` / `#0a5568` |
|  | `--accent-soft` / `--accent-soft-strong` / `--accent-text` | `#e6f4f7` / `#cce8ef` / `#0b5f75` |
|  | `--control-focus` | `#0891b2`（3px 焦点环保持） |
|  | `--control-hover` / `--control-pressed` / `--control-border-hover` | `#f1f5f9` / `#e8edf3` / `#b8c3cf` |
| 状态 | `--tone-action-bg/-text`（琥珀，本席位需行动） | `#fef3c7` / `#92400e` |
|  | `--tone-wait-bg/-text`（蓝，等待对方/办理中） | `#dbeafe` / `#1e40af` |
|  | `--tone-review-bg/-text`（紫，待验收/已提交） | `#ede9fe` / `#5b21b6` |
|  | `--tone-done-bg/-text`（中性，已完成） | `#eef1f5` / `#475467` |
|  | `--tone-danger-bg/-text`（红，退回/失败/重要） | `#fee4e2` / `#b42318` |
|  | `--tone-success-bg/-text`（绿，成功执行） | `#dcfae6` / `#067647` |
|  | `--tone-info-bg/-text`（青，提示） | `var(--accent-soft)` / `var(--accent-text)` |
|  | `--danger` / `--danger-soft` / `--danger-border`；`--warning` / `--warning-soft` | `#b42318` / `#fef3f2` / `#fecdca`；`#93370d` / `#fffaeb` |
| 字号 | `--font-xs/sm/md/lg/xl/2xl` | 12 / 13 / 14 / 16 / 20 / 24px |
| 圆角 | `--radius-sm/md/lg/xl/pill` | 6 / 8 / 10 / 14 / 999px |
| 阴影 | `--shadow-xs` | `0 1px 2px rgb(16 24 40 / .05)` |
|  | `--shadow-sm`（卡片） | `0 1px 2px rgb(16 24 40 / .05), 0 2px 8px rgb(16 24 40 / .04)` |
|  | `--shadow-md`（弹层、地图浮层） | `0 4px 16px rgb(16 24 40 / .10), 0 1px 3px rgb(16 24 40 / .06)` |
|  | `--shadow-lg`（对话框） | `0 20px 48px rgb(16 24 40 / .18)` |
|  | `--backdrop` | `rgb(15 23 42 / .36)` |
| 层级 | `--z-dropdown/sticky/overlay/dialog/toast` | 20 / 30 / 40 / 50 / 60 |
| 控件 | `--control-height` / `--control-height-compact` / `--control-radius` | 40px / 32px / `var(--radius-md)`（按 `harness-lab.md:87` 契约保持桌面 40px、粗指针 44px） |
| 字体 | `--font-sans` / `--font-mono` | `system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', sans-serif` / `ui-monospace, SFMono-Regular, Menlo, monospace` |

说明：

- 琥珀/蓝/中性沿用 10-09 已定的状态语义；工作台原局部变量 `--work-actionable-*`/`--work-following-*` 改为引用 `--tone-action-*`/`--tone-wait-*`。
- 青蓝主色 `#0e7490` 与白色对比度约 5.4:1，满足主按钮与选中页签。
- 粗指针下 `--control-height:44px` 的既有规则保留（不清理既有兼容代码）。

## 2. 元件形态

- **按钮**：基础 `button`（白底、`--line` 边框、`--radius-md`、高 `--control-height`、13px/500）；`.primary-action` 青蓝实底白字；`.danger-action` 红字描边、危险确认时红底；`.text-action` 无边框；`.icon-button` 合并为一处定义（32px 方形、透明底、悬停 `--surface-hover`）。annotations.css:3-6 的局部覆盖改为引用令牌。
- **下划线页签**：13–14px，未选中 `--muted`，选中 `--text` + 600 + 2px `--accent` 底线；悬停 `--text`。`.capability-tabs` 改为此形态（保持 tablist 语义），对应对比度断言改为校验选中文字与背景对比度。
- **分段控件**：外框 `--surface-subtle` + 1px `--line` + `--radius-md`，项 28–32px 高；选中为白底 + `--shadow-xs` + `--text` 600（筛选计数等宽数字）。保持 `aria-pressed`/`aria-current`，计数 span 保持可与标签分隔（满足 `/^全部 \d/`）。
- **状态标签**：`inline-flex`、高 20–22px、`0 8px`、`--radius-sm`、12px/500、色调取自 `--tone-*`。用分组选择器把现有状态类映射到色调，不改类名。
- **字段**：`:where(input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=file]), select, textarea)` 基线：白底、1px `--line`、`--radius-md`、高 `--control-height`、悬停 `--line-strong`、焦点 `--accent` 边框 + 3px 浅色环、禁用 `--surface-subtle`。`select` 使用统一的 chevron 背景（内联 SVG data URI，颜色取 `--muted` 对应值）。
- **卡片**：白底、1px `--line`、`--radius-lg`、`--shadow-xs` 或 `--shadow-sm`；不再使用无边框大面积浅色块。
- **对话框**：`--radius-xl`、`--shadow-lg`、`::backdrop` `--backdrop`；面板头 16/600，分隔线 `--line`。
- **提示/错误**：浅底（`--tone-*-bg`）+ 3px 左色条 + 13px 正文 + 右侧内联按钮；`.resource-help` 为 `--muted` 12–13px。
- **空态**：居中图标（`--subtle`）+ 14px 标题 + 12–13px 说明，可选一个次按钮。

## 3. 应用框架

- 侧栏：`--surface` 白底 + 右侧 1px `--line`；导航项 `--radius-md`，悬停 `--surface-hover`，选中 `--accent-soft` + `--accent-text` + 600；按 `harness-lab.md:368` 契约，分组标题、空间名与会话标题同为 14px/20px 常规字重，分组标题仅以弱化颜色与间距区分，行高 34/32px 不变；底部设置/账户区上分隔线。
- 页头：工作台与总览页面主标题 `--font-xl`/600；对话页标题栏保持 `harness-lab.md:401` 契约（最小 52px、40/44px 图标目标），标题 14px/600。
- 字号下限例外：规范明确规定的尺寸（如 `harness-lab.md:138` 文件卡片 11px/17px 元数据）保持不变。
- 页面：`.workspace` 底色 `--bg`，主要内容容器为白卡片；对话页保持白底阅读区（避免大面积灰底影响长文阅读）。
- 欢迎页大标题与建议卡跟随令牌（不改结构）。

## 4. 兼容性

- 仅改值与新增令牌，不删除既有令牌名；局部 `var(--x, #绿色回退)` 的回退值改为中性或新令牌值。
- 不改任何类名（`.situation-object-list` 死样式除外可删），不改可访问名。
- `situation.css` 先于 `styles.css` 加载导致的覆盖顺序保持；如需调整，仅在同一选择器上处理。
