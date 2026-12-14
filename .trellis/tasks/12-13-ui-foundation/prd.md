# UI 基线：设计令牌与通用元件

父任务：[12-13-ui-ux-refresh](../12-13-ui-ux-refresh/prd.md)（决策 D1、D5）。先行子任务。

## 目标

把全站视觉切换到“浅色·青蓝”基调，并把分散的颜色、字号、圆角、阴影与通用元件收敛为一套令牌和少量一致的形态，解决“沉闷、简陋、不一致”。

## 要求

| 编号 | 要求 |
| --- | --- |
| F1 | 扩充 `styles.css` `:root` 令牌：中性色（页面底、表面、次表面、悬停、分隔线强/弱、正文/次要/弱文字）、青蓝主色族（主、悬停、按下、浅底、焦点）、语义状态族（行动/琥珀、等待/蓝、完成/中性、危险/红、成功/绿、提示/青）、字号阶、圆角阶、阴影阶、遮罩、z-index 阶、字体栈与等宽字体。补齐被引用却未定义的 `--ink`、`--border`、`--bg`、`--surface-hover`、`--surface-subtle`、`--font-mono`。 |
| F2 | 将 UI 框架中的旧绿色系字面量、绿调阴影/遮罩替换为令牌引用（全部 CSS 文件及 `LayerTree.tsx`/`FeatureEditor.tsx` 中属于 UI 框架而非业务数据的颜色）；地图业务图层颜色与默认标注色 `#416858` 不变。 |
| F3 | 按钮统一：主按钮（青蓝实底）、次按钮（白底描边）、文字按钮、危险按钮、图标按钮；合并 `.icon-button` 双定义；统一高度阶（默认 40px、紧凑 32px，遵循 `harness-lab.md:87`）、悬停/按下/禁用/焦点态。 |
| F4 | 页签统一为两种外观：页面分区下划线页签（`.information-tabs`、`.task-page-tabs`、`.management-tabs`、`.director-record-tabs`、`.capability-tabs`）与分段控件（`.work-filters`、`.activity-filters`、`.information-view-toggle`、`.model-segmented`、`.model-import-tabs`、`.expert-status-filters`、`.connector-editor-tabs`、`.situation-basemap-switch`）；`.settings-nav` 保持竖向导航列表但跟随新选中态。保留现有 aria 语义与可访问名。 |
| F5 | 状态标签统一一种形态，现有各类状态类（`.work-item-status-*`、`.work-state`、`.information-tag.*`、`.work-swimlane-status.state-*`、`.activity-status`、`.unread-badge`、`.model-picker-badge-*`、`.annotation-role-badge` 等）映射到语义色调。 |
| F6 | 表单字段：为 `input`（文本类）、`select`、`textarea` 提供低特异性（`:where()`）全局基线样式（高度、边框、圆角、悬停、焦点环、禁用、占位文字），现有局部规则仍可覆盖；统一筛选字段组（标签在左、控件在右）的尺寸。 |
| F7 | 卡片、对话框（`Panel`/`ConfirmDialog`/弹层）、空态、错误与提示（`.resource-error`、`.notice.*`、`.resource-success`、`.resource-help`）统一圆角、阴影、内边距与色调；错误/提示采用浅底 + 左侧色条，保留 `role` 与内嵌重试按钮。 |
| F8 | 应用框架：侧栏改为白底 + 右分隔线；导航选中为青蓝浅底 + 青蓝文字 + 600 字重；分组标题、会话条目、底部账户区重设层级；页头高度与标题字号统一；页面底为浅冷灰、内容卡片为白。折叠 64px 侧栏行为不变。 |
| F9 | 字体与字号：字体栈改为系统字体优先（`system-ui`、`-apple-system`、`PingFang SC`、`Microsoft YaHei` 等），不新增网络字体；界面主体文字不低于 12px（地图标签/计数徽标及规范明确规定的尺寸如文件卡片元数据除外）；计数、时间使用等宽数字。 |
| F10 | 图表色板：`ResultDatasetChart.tsx` 系列色替换与青蓝主色冲突的 `#187875`，整体调整为与新主色区分度足够的色板；`index.html` theme-color 跟随新页面色。品牌 Logo SVG 不变。 |

## 验收标准

1. 令牌：`:root` 含 F1 全部令牌族；`--ink`/`--border`/`--bg`/`--surface-hover`/`--surface-subtle`/`--font-mono` 均有定义。
2. 检索 `apps/axon/src/web` 的 CSS 与 TSX：除地图业务图层颜色、`#416858` 默认标注色及其数据回退外，不再出现旧绿色系字面量与绿调阴影（`#426354`、`#2d5f4d`、`#2e5244`、`#244032`、`#254434`、`#2b4d3b`、`#e6ebe8`、`#edf3ef`、`#eff2f0`、`#e4eeea`、`#c5d6ca`、`#bac8bf`、`#7b9384`、`#6f8d7a`、`#789785`、`#182e24xx`、`#17231a`）。
3. 1440×960 截图：侧栏白底、主色青蓝、页面浅冷灰底白卡片；页签仅两种外观；所有状态标签同一形态。
4. 主按钮文字、选中页签文字、正文对比度 ≥4.5:1（`capabilities.spec.ts` 对比度断言按新形态更新后通过）；焦点环可见。
5. 对话页、任务首页、能力中心、设置、导演页、登录页随令牌跟随且无破损（与基线截图对比）。
6. typecheck、lint、unit、build、全量 e2e 通过；断言变更仅限有意的外观/类名调整。
7. 用户审阅前后截图（门禁 G1）后再提交。

## 不在范围内

工作台与地图的布局/交互重组（分属另两个子任务）；页面结构调整；暗色模式；Logo 重绘。
