# 设计：态势地图布局与组件

## 1. 布局区域（三类地图共用）

```
┌───────────────────────────────────────────────┐
│ [左上] 图层与对象▾  状态胶囊   │   [右上] 工具组 │ 工作区控件 │
│ ┌ 图层面板 320px ┐            │        ┌ 详情卡 340px ┐      │
│ │               │            │        └─────────────┘      │
│ └───────────────┘            │                              │
│                       [底部居中] 标绘悬浮工具条（48px）       │
│ [左下] 署名/状态提示          │   [右下] 缩放·指北 │ 底图切换 │
│                                          底图署名（角落）     │
└───────────────────────────────────────────────┘
```

- 新增共享表现组件 `situation/MapChrome.tsx`：仅负责区域定位容器（`.map-chrome-top-left/-top-right/-bottom-left/-bottom-right/-bottom-center`，`pointer-events:none`，子元素 `pointer-events:auto`，满足“不拦截未覆盖区域手势”）。SituationView 与 AnnotationWorkspace 把既有按钮/面板放入对应区域，不改变其状态与回调。
- 全局地图：`SituationView.tsx:116-119` 的“图层与对象”按钮从 portal 标题栏移到地图左上；标题栏保留标题、只读标识与“进入任务”。
- 任务/会话：`AnnotationWorkspace.tsx:955-994` 的 `header.annotation-heading` 保留（测试依赖其类名及“草稿 rN”文字），内部拆为左组（状态胶囊、隔离胶囊、图层与对象）与右组（标绘工具、版本与发布、刷新标注、workspaceControls）；`.annotation-heading` 本身改为横跨顶部、`pointer-events:none` 的容器。
- `MapCanvas.tsx:73` NavigationControl 位置由 `bottom-left` 改为 `bottom-right`，与 `.situation-basemap-switch` 组合；`.situation-attribution` 保持右下角，组合控件留出底部间距避免遮挡。`map.current = instance;` 语句保持原样。

## 2. 图层面板（M2）

- `LayerTree.tsx` / `SourceTree.tsx`：行结构不变（`.annotation-tree-row` 直接子元素、`.source-tree-objects > li > button`），仅移除卡片边框、改为单行：图标或状态点（来源可用=中性、不可用=琥珀）+ 名称 + 右侧弱化说明（截断，`title` 全文）。显隐眼睛：类别行常显，对象行悬停/聚焦显现。
- 面板 `max-height: calc(100% - 顶部区 - 底部区)`，内部滚动；“筛选来源与范围”保持 `<details>`，置于面板顶部。

## 3. 详情卡（M3）

- 统一样式类 `.map-detail-card`，同时挂在 `.situation-detail` 与 `.annotation-detail` 上（保留原类名）。结构：`header`（图标、h3 名称、状态标签、关闭“关闭对象详情”）→ `dl.map-detail-facts`（两列）→ 提示行 → `footer.map-detail-actions`（引用到对话 primary、定位对象 secondary、查看详情/来源 text）→ `<details>` 完整元数据（保留 `.situation-object-info > summary`）。
- 类型图标：来源对象沿用 `source-symbols` 的类别映射选择 lucide 图标（车辆 `Truck`、站点 `Building2`、道路 `Route`、水源 `Droplets`、区域 `Hexagon`、其他 `MapPin`）；标注对象沿用标注类型图标。

## 4. 标签避让（M4）

- 新增 `situation/label-declutter.ts`：纯函数 `declutter(labels: {key, rect, priority}[]) => Set<collapsedKey>`，贪心按优先级放置、矩形相交则收起；附单测。
- 接入：`source-labels.ts` 与 `map-runtime.ts` 在创建/更新 Marker 后，于 `move`/`zoom` 事件的 `requestAnimationFrame` 节流回调中读取各标签元素 `getBoundingClientRect()`（批量读后批量写），给收起者加 `.is-collapsed`；CSS 中 `.is-collapsed` 只显示图标/数量点，`:hover`、`:focus-within`、`.is-selected` 时展开。
- 不改变 Marker 数量与点击目标，重合点聚合与成员选择逻辑不变；`prefers-reduced-motion` 下无展开动画。

## 5. 提示（M5）

- 统一样式类 `.map-toast`（图标 + 文本 + 操作），用于 `.situation-map-feedback` 内各条、`.annotation-map-notice`、`.source-query-error`、`.situation-source-error`（保留原类名与 role）。错误色调 `--tone-danger-*`，提示 `--tone-info-*`，警告 `--tone-action-*`。堆叠于左下状态区（全局）或顶部居中（任务/会话有工具组时）。
- 不得使用类名 `situation-map-error`。

## 6. 标绘工具条（M6）

- `DrawingTools.tsx:133` `.annotation-tools-dock` 由整宽底栏改为 `bottom-center` 区域内的悬浮条：`height:48px`、`--radius-lg`、`--shadow-md`、`max-width: calc(100% - 左右控件宽度)`；≥762px 地图宽度单行；<762px 沿用现有窄宽规则。HUD `.annotation-draw-hud` 位于其上方 8px。
- 草稿横幅：区分 `.annotation-conflict` 的“仅提示草稿状态”与“需要决策”两种内容；前者改为左上状态胶囊旁的紧凑提示，后者保持横幅（实施时按现有渲染条件细分，不改判定逻辑）。
- 同步更新 `.trellis/spec/frontend/map-symbols.md` 中工具坞形态描述（仍为单行 48px，位置改为悬浮居中）。

## 7. 浮层表面与颜色（M7、M8）

- 新令牌（foundation 已提供阴影；本任务新增）：`--map-surface: rgb(255 255 255 / .97)`、`--map-surface-border: rgb(15 23 42 / .08)`。所有地图浮层使用 `--map-surface` + `--shadow-md` + `--radius-lg`。
- `MapCanvas.tsx:42` 画布背景与 `situation.css:26` 占位底色改为 `#eef1f4`；其余业务色常量不动。

## 8. 兼容性清单

- 保留类名：`.annotation-heading`、`.annotation-map-status`、`.annotation-sidebar`、`.annotation-tools-dock`、`.annotation-layout`、`.annotation-main`、`.annotation-label`、`.annotation-marker`、`.annotation-overlap`、`.situation-detail`、`.situation-object-info`、`.situation-attribution`、`.situation-scene-label`、`.situation-source-error`、`.source-query-error`、`.source-point-label`、`.situation-map-feedback`、`.map-panel-heading` 等。
- 几何：工具坞 ≤52px；`.annotation-layout` 宽度断言；详情卡在底图切换组上方；`.annotation-main` 填满地图区域。
- 窄面板：<860px 左右面板互斥逻辑不变；会话分屏窄宽提示 `.map-narrow-hint` 保持。
