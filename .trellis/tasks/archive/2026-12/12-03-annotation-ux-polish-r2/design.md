# 技术设计：态势标绘框架与组件二轮 UI 与交互优化

> **关联需求**：[PRD](prd.md) · [实施计划](implement.md)

## 1. 架构边界与模块划分

本次改造严格收敛在 `experiments/harness-lab/src/web/annotations/` 与 `experiments/harness-lab/src/web/situation/` 前端视图及交互运行时层，**零后端 API 变更、零持久化 Schema 变更、零 Pi 工具契约变更**。

为控制单文件复杂度（当前 `AnnotationWorkspace.tsx` 虽然行数紧凑但单行密度极高，达 54KB），按职责拆分为清晰的子组件与纯函数模块：

| 模块 / 文件 | 职责与边界 |
| --- | --- |
| `annotations/ConfirmDialog.tsx`（新增） | 轻量受控 `<dialog>` 页内确认弹层，承载工作区内非阻塞确认（标题、说明、确认动词、危险态样式、取消按钮与焦点归还）。 |
| `annotations/StructuredInputs.tsx`（新增） | 点经纬度双框 ↔ GeoJSON 坐标文本双向转换、业务属性键值行 ↔ JSON 文本双向同步、ISO-8601 本地时区日期时间选择辅助控件。 |
| `annotations/VersionDiffList.tsx`（新增） | 将 `AnnotationComparison` 的 `changes` 结合左右 `AnnotationVersion` 快照解析为可读图层名/对象名、中文动作与字段标签，暴露对象级定位回调。 |
| `annotations/DrawingTools.tsx` | 恒定单行底部基础栏（图层目标、点线面文字、独立图标标号库及当前挂载标号回显、更多/坐标新增）；向画布区投射浮动绘制 HUD 胶囊。 |
| `annotations/SymbolPicker.tsx` | 专业标号检索（自定义清除按钮）、分类筛选 Chip + 会话内最近使用记录、`onPointerEnter` + `onFocus` 即时说明预览、窄屏紧凑头部。 |
| `annotations/FeatureEditor.tsx` | 整合结构化经纬度/键值输入与折叠高级 JSON，提供「在图上调整位置 / 调整顶点」回调，右上角折叠图标语义修正。 |
| `annotations/EditComparison.tsx` | 结构化字段可读摘要格式化 + 分段单选按钮组（Segmented Radio）+ 批量采用快捷操作。 |
| `annotations/LayerTree.tsx` | 对象行标号/几何图标与中文角色类型展示、内联 `当前绘制` 标签、浮动 Popover 更多菜单、行内图层重命名表单、面板对象搜索框与独显恢复条。 |
| `annotations/OverlapPicker.tsx` | 支持同时接收 `AnnotationMapPick[]` 与命中的 `SituationObject[]`（分区渲染「地图标注」与「来源态势 · 只读」）。 |
| `annotations/map-runtime.ts` | 区分新建几何 `finish` 与已有几何 `select` 持续编辑：在 `select` 模式下监听 `change` 实时回传草稿几何，仅在用户显式点击「完成几何调整」或按 `Enter` 时收束回表单；同坐标聚合点补充简短代表标签；暴露读取当前地图中心点能力。 |
| `annotations/AnnotationWorkspace.tsx` | 协调面板窄屏互斥、独显快照恢复、参考版本卸载、版本面板顶部流水线概览、4 秒自动消退回执、就近引用受阻提示与工作区内 `ConfirmDialog` 调度。 |
| `situation/MapCanvas.tsx` & `SituationView.tsx` | 底图署名按 `text + url` 去重；非绘制态点击同时收集标绘命中与来源命中以支持跨层重叠选择；暴露手动刷新来源态势句柄供右上角统一刷新调用。 |

---

## 2. 核心交互与数据流设计

### 2.1 多顶点几何连续修形与属性表单联动（R1.1）

- **现状根因**：`map-runtime.ts` 对 `TerraDraw` 绑定了 `draw.on('finish', id => read()?.finish(...))`。在 `TerraDrawSelectMode` 下，每次拖动单个顶点或整体平移释放指针（`pointerup`）都会触发 `finish` 事件，`AnnotationWorkspace.finish()` 随即执行 `setEdit(undefined)` 并打开 `FeatureEditor`，导致多边形/折线修形被单次松手强制打断。
- **改进流转**：
  1. 扩展 `AnnotationMapState`：增加 `changeGeometry?: (geometry: SituationGeometry, objectId?: string) => void` 与 `getCenter?: () => [number, number]`（或通过 runtime 回调同步视口中心）。
  2. 当 `state.edit.mode === 'select'` 时：
     - **点对象（`kind === 'point'`）**：若从 `FeatureEditor` 点击「在图上调整位置」进入，或从详情卡进入，单次拖动 `finish` 更新表单坐标即可（点仅有一个坐标，拖完即落位直观自然；也支持继续再拖）。
     - **线/面对象（`kind === 'line' | 'polygon'`）**：`draw.on('change')` / `draw.on('finish')` 仅将最新合法快照几何写入 `AnnotationWorkspace` 的 `pendingSelectGeometry` 并更新预览标脏，**不清空 `edit`**，使 TerraDraw 保持 `select` 选中态，用户可连续拖拽多个顶点、拖拽中点新增顶点或删除顶点。
     - 画布底部 HUD 胶囊展示：`拖动顶点或中点调整形状 · [完成几何调整] [取消调整]`（同时支持键盘 `Enter` 完成）。点击「完成几何调整」时将最新几何注入已挂载或新建的 `FeatureEditor`（保留用户此前在 `FeatureEditor` 中已修改的名称、备注、样式等未保存字段！）。
  3. 从 `FeatureEditor` 点击「在图上调整位置 / 顶点」时：
     - 不销毁 `form` 实例，而是将当前 `previewValue ?? feature` 传入 `setEdit({ mode: 'select', feature: currentPreview, ... })` 并临时隐藏浮动编辑卡（`editorOpen = false`），调整完毕点击「完成几何调整」（或点对象单次拖放完成）即把新 `coordinates` 写回同一个 `FeatureEditor` 实例并恢复 `editorOpen = true`。

### 2.2 结构化输入与高级 JSON 双向无损同步（R1.2）

- **点/文字坐标**：
  - 当 `kind === 'point' || kind === 'text'` 时，尝试解析 `coordinates` 字符串：若为合法 `[lng, lat]` 数组，渲染并排的「经度（°）」「纬度（°）」数字输入框；修改任一数字框立即格式化回 `JSON.stringify([lng, lat])` 更新底层 `coordinates` 状态。
  - 若用户在折叠的「高级：坐标 JSON」中输入了暂不合法的文本（如 `{`），数字框显示只读占位提示「请在下方坐标 JSON 中修正格式」，底层非法文本原样保留，确保 `isDirty` 检测与离开保护与现有逻辑 100% 兼容。
- **业务属性键值列表**：
  - 当 `attributes` 可解析为纯键值对象（值类型为 `string | number | boolean | null`）时，渲染结构化行列表：`[属性名] [类型下拉: 文字/数字/布尔/空] [属性值输入] [删除行]` + `[+ 添加属性]`。
  - 每次增删改行同步序列化为 `attributes` JSON 字符串；折叠区保留「高级：业务属性 JSON」文本框（若含非法 JSON 或特殊结构如 `{"__proto__": null}` 测试输入，原样保留并交由提交/服务端校验）。
- **资源依据时间（`ResourceFields`）**：
  - 为 `reportedAt / effectiveAt / validUntil` 提供组合输入：主控件为 `<input type="datetime-local">`（将本地日期时间自动转换/回显为带当前时区偏移如 `+08:00` 的 ISO-8601 字符串），旁附「填入当前时间」与清空按钮；若原值含特殊时区偏移且用户未改动，原样保留不触发误标脏。

### 2.3 画布网格、窄屏面板互斥与 HUD 胶囊（R1.4, R4.1, R4.3）

- **宽屏右侧标号库布局修正**：
  - 将 `.annotation-heading`（左上状态胶囊 + 右上工具岛）放入地图画布所在的网格区域（`grid-column: 1; grid-row: 1`），使右侧 `annotation-tool-catalog`（`grid-column: 2; grid-row: 1`）从 `top: 0` 自然排布，移除原有的 `padding-top: var(--annotation-panel-top)`，彻底消除右上角 `66px` 空白与跨栏悬浮割裂。
- **底部 HUD 绘制胶囊**：
  - 将绘制/放置/顶点修形提示条独立为画布底部的 `.annotation-draw-hud`（绝对定位于画布列底部居中，`bottom: 14px`，避开左下缩放控件与右下底图切换器），使底部 `.annotation-editor-toolbar` 仅承载单行基础工具，高度稳定在 `48px`（窄于 `480px` 时才自然换行）。
- **窄分屏（`< 860px`）左右浮层自动互斥**：
  - 通过 `ResizeObserver` 跟踪 `.annotation-layout` 宽度 `isNarrowPane = layoutWidth > 0 && layoutWidth < 860`：
    - 当 `isNarrowPane` 为真且打开 `panel = 'layers'` 时：自动清空 `picked / overlap`、收起 `catalogOpen`，若 `form` 存在则置 `editorOpen = false`（保留 `form` 未保存数据与预览，工具栏/胶囊显示「继续对象编辑」）；
    - 当 `isNarrowPane` 为真且打开右侧面板（点选对象详情、展开对象编辑 `resumeEditor`、打开标号库或打开 `management`）时：自动置 `panel = undefined` 收起左侧树面板。
    - 宽屏（`>= 860px`）下左侧 `310px` 面板与右侧 `340px` 面板互不遮挡，允许同时查看图层树与右侧详情/编辑。

### 2.4 同位「标绘 + 来源态势」联合重叠选择（R2.5）

- 在 `MapCanvas.tsx` 的点击处理与 `map-runtime.ts` 之间建立协调：
  - 当非绘制态点击画布像素点 `event.point` 时，同时查询可见标绘图层命中 `annotationHits`（展开同坐标点分组全部成员）与可见来源态势图层命中 `sourceHits`（展开同坐标来源点分组全部成员）。
  - 若 `annotationHits.length + sourceHits.length > 1`（例如 `>= 1` 个标绘对象 + `>= 1` 个来源对象重合，或多个标绘对象重合）：统一打开 `OverlapPicker`，分区展示「地图标注」与「来源态势 · 只读」候选行；
  - 点击标绘候选行 → 触发标绘 `picked` 打开 `annotation-detail`（清空来源 `selected`）；点击来源候选行 → 触发来源 `select(key)` 打开 `situation-detail`（清空标绘 `picked`）。
  - 单一命中时沿用原有直接打开对应详情卡的快捷路径。

### 2.5 版本差异解析器与参考生命周期（R3.1–R3.3）

- **版本差异解析**：
  - 调用 `/api/tasks/:id/annotations/compare` 时，并行按需读取（或直接复用 `groups` 已缓存的）`left` 与 `right` 两个固定 `AnnotationVersion` 文档（固定版本不可变，读取一次即可缓存）。
  - 对每条 `AnnotationChange`：
    - `kind === 'title'`：展示 `标注集名称：修改（「旧标题」→「新标题」）`；
    - `kind === 'layer'`：解析图层名称，展示 `图层「{layerName}」：新增 / 删除 / 修改（名称、顺序、默认显隐）`；
    - `kind === 'object'`：从右侧（删除项从左侧）快照查出 `{layerName} / {featureName}` 及图标，将 `fields` 映射为中文标签（`name→名称`、`geometry→位置几何`、`style→样式与标号`、`informationRole→信息性质`、`note→备注`、`attributes→业务属性`、`resource→资源信息`、`sourceRefs→关联来源`、`layerId→所属图层`）。若该对象存在于当前可见组中，提供「定位」按钮直接聚焦地图。
- **参考版本卸载**：
  - 新增 `removeReference(ref: AnnotationRef)`：从 `references` 数组移除对应项，清理 `visible[key]`，若当前 `picked?.group === key` 则清空 `picked`，若对比选择器选中了该 `key` 则重置对应选择框。

### 2.6 页内确认弹层与路由守卫边界（R4.4）

- **工作区内操作**：使用受控状态 `confirmState: { title: string; message: string; confirmLabel: string; cancelLabel?: string; danger?: boolean; onConfirm: () => void }` 驱动 `<ConfirmDialog>`（原生 `<dialog>` `showModal()`，支持 `Escape` 取消、焦点锁定与关闭后焦点归还触发按钮）。覆盖全部 8 处工作区内确认场景。
- **浏览器与全局跨路由离开拦截**：保留 `beforeunload`、`axon:before-route-pop` 及工作区外导航链接捕获的同步 `window.confirm` 守卫，保证浏览器后退、刷新及切出聊天/任务路由时不会因异步回调丢失拦截时机。

---

## 3. 兼容性与风险控制

1. **既有 E2E 选择器与无障碍语义兼容**：
   - 保留关键 `aria-label` 与角色契约（如 `地图标注工作区`、`标注绘制工具`、`对象编辑面板`、`图层与对象`、`版本与发布`、`核对对象修改`、`保存结果待确认` 等）。
   - 对于因消除裸英文枚举或优化文案而有意变更的交互断言（如图层树对象按钮不再包含裸 `point/line/polygon/text` 后缀、新建会话空白态与已有图层态的展开策略、工作区内确认从原生 `dialog` 事件变为页内 `<dialog>` 按钮点击），在 `annotations.spec.ts` 中同步更新并补充二轮新特性的端到端断言。
2. **未触碰字段保护不变**：
   - `FeatureEditor` 的结构化经纬度、键值属性与日期选择器仅在用户实际交互改动时更新对应状态，初始加载旧对象（含缺省字段、未知属性或跨任务 `taskRelations`）时严格保持 `sameValue(original, formValue) === true` 及 `preserveUntouchedFields` 语义，绝不在只改名称时静默写入默认样式或抹除隐藏字段。
3. **回退策略**：
   - 本次改动全部位于前端组件与样式层，无数据库迁移或协议升级；按 4 个独立批次推进，任一批次出现回归均可按模块独立回退而不影响服务端与历史会话记录。
