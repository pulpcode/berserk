# 前端 UI 技术盘点（2026-12-13，只读调研，基于 f36d90a）

路径相对 `apps/axon/src/web`。

## A. 样式基础

- CSS：17 个手写文件共 3657 行。全局导入 `main.tsx:58-61`（`situation/situation.css` 先于 `styles.css`，另有 `work-activity.css`）；其余随组件导入（model-settings 951 行、annotations 270 行等）。
- 令牌：唯一 `:root` 在 `styles.css:1-28`（text/muted/faint/surface/line、accent 系、danger/warning、control 尺寸与交互色）。局部变量：`styles.css:975`（粗指针 44px 控件）、`styles.css:1147`（`.workbench` 状态色 `--work-actionable-*`/`--work-following-*`）。
- 未定义却被使用的变量：`--ink`（annotations.css:1,55,161,265；canvas-workspace.css:73，无回退）、`--border`、`--bg`、`--surface-hover`、`--surface-subtle`、`--font-mono`。
- 硬编码颜色：styles.css 180、annotations.css 54、model-settings 27、situation.css 19、canvas-workspace 13 等；绿色系字面量约 170 处绕过 `--accent`（styles 91、annotations 25、situation 13、model-settings 11、map-runtime.ts 7、MapCanvas.tsx 7…）。常见：`#416858`、`#2d5f4d`、`#2b4d3b`/`#e6ebe8`（会话选中 styles.css:57）、`#edf3ef`×12（map CSS 的 accent-soft 回退）、绿调阴影 `#182e24xx`、对话框阴影/遮罩 `#17231a33/80`（styles.css:227-228）、泳道状态 chip（styles.css:1330-1334，含紫色“已提交”）、泳道连线（:1319-1323）、侧栏 `#f7f8fa`（:44，index.html theme-color）。
- TSX 内联颜色：仅 `LayerTree.tsx:27`、`FeatureEditor.tsx:65,116,129`（`#416858` 为标注默认色，会被保存进数据）。
- 字体：声明 `'DM Sans'` 但无 @font-face，实际渲染系统字体。字号 12px×237、13×160、11×81、14×40、10×16 等；圆角 8×66、6×25、10×24、999×19、12×18…；42 处 box-shadow。
- 无暗色模式；减弱动效：styles.css:215 全局、:1196、loading-indicator.css:25、scenario-director.css:70、useVehicleMotion.ts:29。
- 图表：`result-ui/ResultDatasetChart.tsx:18-21`、`ResourceBar.tsx:28-31` 运行时读取 CSS 变量；系列色板 `ResultDatasetChart.tsx:32` 中 `#187875` 与青蓝主色冲突需替换。
- 品牌：`public/brand/axon-app-icon.svg`（`#1E3B31`/`#F8F9F6`）、`axon-wordmark.svg`（`#182C26`），用于 `ApplicationSidebar.tsx:5,15`、`Seats.tsx:104`、favicon。

### 通用元件现状

- 按钮：全局 `button`（styles.css:33-37）；`.icon-button` 两处定义（:151-152 与 :949-951）；`.primary-action/.send-button`（:955-957）；`.danger-action/.stop-button`（:959-960）；`.text-action`（:961-965）；annotations.css:3-6 另有覆盖。
- Tab 类 13 种变体：下划线 `.information-tabs`（:815-817）、`.director-record-tabs`；实心主色 `.capability-tabs`（capabilities.css:5-7，唯一真 tablist，`capabilities.spec.ts:178-187` 校验对比度 ≥4.5）；软胶囊 `.work-filters`（:632-635）、`.activity-filters`、`.management-tabs`、`.task-page-tabs`、`.settings-nav`；描边胶囊 `.connector-editor-tabs`；`.expert-status-filters`；分段 `.information-view-toggle`（:899-901）、`.model-segmented`、`.model-import-tabs`、`.situation-basemap-switch`。
- 状态标签：`.work-item-status-*`（:1167-1169）、`.work-state`（:645）、`.information-tag.*`（:841-844）、`.work-swimlane-status.state-*`、`.activity-status`、`.unread-badge`、`.model-picker-badge-*`、地图 `.annotation-role-badge`、`.annotation-map-status` 等。
- 表单：无全局字段样式；分散于 `.information-toolbar`（:819-827，工作台复用 :1156-1161）、`.work-form`、`.settings-field`、`.annotation-workspace :is(input,textarea,select)`、`.situation-filters select`。
- 对话框：`Panel`（`Resources.tsx:7-18`，原生 dialog，36 处调用）；`annotations/ConfirmDialog.tsx`；ModelPicker/ApprovalModePicker 弹层。
- 空态、错误：`.work-empty`/`.work-detail-placeholder`（:644,1174）、`.information-empty`；`p.resource-error[role=alert]`（:244-245）、`.notice.error-notice`（:143-148）；地图 `.source-query-error`、`.situation-map-feedback`、`.annotation-map-notice`、`.annotation-conflict`。

## B. 工作待办 / 总览

- `Workbench.tsx`：`:74` 标题 + 刷新待办/分派工作；`:75` 分桶按钮 `.work-filters`（待我处理/跟进中/已办/全部，`aria-pressed`，计数在 `<span>`）；`:76` `.information-toolbar` 三个筛选；`:77` 对话提醒 details；`:78` 部分失败横幅；`:79` 列表 `.workbench-list > ul.work-list > li > button#work-row-{key}[aria-current]` + 分页；`:80` 详情 `.workbench-detail` 承载 ContinuousNotification / WorkInbox / Inbox / DeliveryReviews。
- 行内容：交接用 `.work-item-heading` + `.work-item-status-{bucket}`；其他类型为普通 span 无 chip；之后 2–3 行 `small`。无方向键导航；关闭详情恢复滚动和焦点（:52）。
- 详情主操作：WorkInbox 开始办理（:195）、验收通过（:198）为 primary；Inbox 标记已处理等为普通按钮（:54-93）；DeliveryReviews 批准补充投递 primary（:89）。
- `WorkbenchItem`（contracts/workbench.ts:5-11）：key,id,kind,title,state,bucket(actionable|following|done|legacy),label,source,tasks,updatedAt,jobId?,analysisAt?。**无紧急度/截止时间字段**。服务端（workbench/service.ts:49-57）按 updatedAt 倒序、先按 bucket 过滤后分页（默认 25，最大 200）；legacy 仅在“全部”出现且不计入分桶计数。
- 工作总览：`WorkOverview.tsx` 位于 InformationCenter“席位工作”页签（InformationCenter.tsx:87-93），4 个筛选 + 刷新 + `.information-view-toggle`；列表为 `.information-table`；泳道 `WorkOverviewSwimlane.tsx` 已支持方向键平移、+/- 缩放、0 适应（:64-71），布局常量在 `work-overview-layout.ts`。
- CSS：工作待办 styles.css:622-660、1147-1207；`.delivery-*` 1208-1219；`.information-*` 808-938；总览/泳道 1303-1334。
- 测试依赖：`workbench.spec.ts`（`.workbench-list`、`.work-item-status` 与 `work-item-status-(actionable|following|done)` 类及精确文案、`.work-item-meta`、`.work-detail-placeholder`、`.work-overview tbody tr`、`.work-swimlane-*`；分桶按钮可访问名正则 `/^全部 \d/` 依赖计数 span 的块级化）；`information.spec.ts`、`continuous.spec.ts`、`task-information.spec.ts`、`task-overview.spec.ts`、`handoff.spec.ts` 共用 `.workbench-list` 等钩子与 aria-pressed 语义。

## C. 态势地图

- 全局 `/situation`：`SituationView.tsx:116-119` 工具条经 portal 放入 `main.tsx:677 .map-titlebar-slot`；`:122` 图层与对象面板；`:123` 场景署名；`:124` 来源错误；`:126` 详情卡 `.situation-detail`。
- 任务地图/会话分屏：`AnnotationWorkspace.tsx`（1579 行）`:955-994` 浮动 `header.annotation-heading`（左：状态胶囊；右：标绘工具、图层与对象、版本与发布、刷新、workspaceControls）；`:996` 浮动侧栏；`:1041` 版本管理；DrawingTools 底部 48px 工具坞（`DrawingTools.tsx:133`）+ HUD（:122）+ 标号库（:209-219）；`:1294` 编辑面板；`:1342` 内嵌 SituationView（taskMode，抑制自身工具条）；`:1426` OverlapPicker；`:1446` 详情卡。会话分屏 `MapContext.tsx:95-104`。
- `MapCanvas.tsx:164-170`：底图切换（右下）、署名（右下角）、反馈 `.situation-map-feedback`（含重试底图）；NavigationControl 在左下（:73）。
- 重复的框架元素：面板标题、图层按钮、详情卡、错误区、工具条底色/阴影。
- 标签：来源标签 `situation/source-labels.ts:26-37`、标注标签 `annotations/map-runtime.ts:140-180` 均为 HTML Marker，无碰撞处理；规范要求 HTML 标签保持正立、重合点每个成员可选。
- 业务颜色（JS）：`MapCanvas.tsx:42,117-129`（区域 `#62877a`、道路通行 open `#376e5d`/restricted `#a26913`/closed `#b34d48`、点 `#416858` 等）、`analysis-runtime.ts:52-56`、`basemap-style.ts`；默认标注色 `#416858` 会持久化。
- 规范约束：`backend/situation-map.md:19`（三类地图共用“图层与对象”；浮层不得拦截地图手势、不得遮挡署名和导航控件）、`:35`（单实例；保留原业务颜色及白色描边/光晕）、`:39`（署名、瓦片故障显示来源与重试底图）；`backend/map-annotations.md:121`（不得用改业务色表示草稿/发布状态）；`frontend/map-symbols.md:23`（≥762px 地图宽度时工具坞为单行 48px，HUD 悬浮其上）、`:29,51,94-96`（标号字形不重新着色）、`:104`（`.annotation-tree-row` 为直接子元素；<860px 左右面板互斥）。
- 测试依赖：`situation-map.spec.ts`（多处类钩子，以及必须为 0 个的 `.situation-map-error`、`.situation-simulation-label`、`.situation-object-list,.annotation-source-controls,.situation-layer-menu`）；`annotations.spec.ts`（`.annotation-heading`×44、`.annotation-tools-dock` 高度 ≤52px、`.annotation-layout` 宽度、详情卡位于底图切换组上方等几何断言，以及大量可访问名）；`map-symbols.spec.ts`；`basemap-fixtures.ts:8-12` 以正则修补 `MapCanvas.tsx` 中 `map.current = instance;`；单测 `map-basemaps.test.ts`、`spatial-map-ui.test.ts`、`annotation-ux-r2.test.ts`。

## D. 风险

1. 大文件高耦合：styles.css、annotations.css（大量 `!important`）、AnnotationWorkspace.tsx、main.tsx；SituationView 与 AnnotationWorkspace 间的 portal 关系。
2. CSS 类名即测试接口，含结构性与“必须不存在”的类名；优先重设主题而非重构标记，改名须同步测试。
3. 可访问名依赖布局（分桶按钮计数、aria-pressed/aria-current）；改为 role=tab 会破坏大量 `getByRole('button')`。
4. 令牌迁移陷阱：绿色字面量与回退值、绿调阴影、`.icon-button` 双定义、`.workbench .work-list .work-item-status` 特异性、situation.css 先于 styles.css 加载。
5. 地图业务颜色受规范保护且部分持久化：只改浮层框架样式，不改业务图层颜色和默认标注色。
6. 几何断言：工具坞 ≤52px、布局宽度、详情卡与底图切换相对位置；762/860px 断点为规范定义。
7. 图表色板 `#187875` 与青蓝冲突；品牌 SVG 与 theme-color 为深绿；不得新增网络字体。
