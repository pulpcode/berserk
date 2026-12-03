# PRD：态势标绘框架与组件二轮 UI 与交互优化

> **状态**：规划待审阅（`planning`） · 基线分支：`codex/annotation-ui-review`（承接 `12-01-annotation-ui-review`）
> **关联文档**：[技术设计](design.md) · [实施与验证计划](implement.md) · [专业标号规范](../../spec/frontend/map-symbols.md) · [地图标注契约](../../spec/backend/map-annotations.md)

## 1. 目标与用户价值

在 `12-01-annotation-ui-review` 完成底部基础栏、原位建首层、连续标绘与同坐标点计数的基础上，打通**标绘工具与对象编辑、图层与对象、版本与发布、以及整个态势标绘框架**剩余的 16 项 UI 与交互短板，让桌面端业务席位用户在宽屏与三栏窄分屏下都能做到：

1. **编辑不断流、表单免手写 JSON**：属性编辑与图上挪位置/多顶点修形顺畅衔接，坐标、业务属性与资源时间均可通过结构化控件直观录入，同时保留高级 JSON 粘贴与校验能力。
2. **树与详情一眼可读、操作就近闭环**：图层树与详情卡消除裸英文枚举和过度折叠，浮动菜单、原位重命名、独显一键恢复以及标绘/来源同位重叠选择形成完整闭环。
3. **版本演进清晰透明**：「草稿 → 发布 → 任务当前」状态一眼可见，版本差异对比与并发冲突核对展示真实中文对象名与可读字段，参考版本支持查看加载状态并随时卸载。
4. **画布空间干净不打架**：消除顶部重复标题横幅、常驻成功回执、宽屏右侧栏顶部留白、混合底图重复署名、窄分屏左右双浮层遮死地图及工作区内原生阻塞弹窗。

---

## 2. 背景与已确认事实

1. **平台与工作区形态**：本软件仅面向桌面浏览器，覆盖独立宽屏地图、任务详情「态势」页签（[TaskInformation.tsx](../../../experiments/harness-lab/src/web/TaskInformation.tsx#L50-L53)）及对话三栏分屏（[MapContext.tsx](../../../experiments/harness-lab/src/web/situation/MapContext.tsx#L71-L102)，含 `350px ~ 850px` 窄地图面板）。
2. **不可破坏的核心契约**：
   - 单一保留的 MapLibre 实例与相机状态（保存新建/已有对象、切换面板均不重置 `center/zoom/bearing/pitch`）；
   - 编辑、保存会话草稿（`rN`）、发布固定版本（`publication`）、设为任务当前（`vM`）及设为会话基线仍是各自独立显式提交的动作，后端 HTTP / Pi 工具契约保持不变；
   - 浏览器跨路由离开拦截依赖同步可取消事件 `beforeunload` 与 `axon:before-route-pop`（[main.tsx](../../../experiments/harness-lab/src/web/main.tsx#L142)、[AnnotationWorkspace.tsx](../../../experiments/harness-lab/src/web/annotations/AnnotationWorkspace.tsx#L57-L71)），工作区外路由级拦截需保留同步守卫，工作区内交互可全面升级为非阻塞页内弹层。

---

## 3. 功能与交互需求

### R1 · 标绘工具、标号库与对象编辑闭环

- **R1.1 连续多顶点几何编辑与图上位置联动**
  - 修复 `TerraDrawSelectMode` 单次拖动松手（`mouseup`）即强制结束顶点编辑的问题（[map-runtime.ts](../../../experiments/harness-lab/src/web/annotations/map-runtime.ts#L169-L174)、[AnnotationWorkspace.tsx](../../../experiments/harness-lab/src/web/annotations/AnnotationWorkspace.tsx#L144-L152)）：编辑折线或多边形时支持连续拖动/增删多个顶点并实时同步本地预览，由用户显式点击「完成几何调整」（或按 `Enter`）返回表单保存；点对象在图上拖动后同步更新表单坐标预览。
  - 在对象编辑卡（[FeatureEditor.tsx](../../../experiments/harness-lab/src/web/annotations/FeatureEditor.tsx#L96-L124)）内直接提供「在图上调整位置 / 调整顶点」入口，无需先取消属性编辑再去详情卡点选另一按钮；`select` 模式的取消动作文案修正为「取消位置调整 / 取消顶点调整」（替代原误导性的「退出绘制」，[DrawingTools.tsx](../../../experiments/harness-lab/src/web/annotations/DrawingTools.tsx#L160)）。
- **R1.2 对象编辑结构化录入与视口中心默认坐标**
  - 「坐标新增」新建对象时默认采用**当前地图视口中心经纬度**（保留 6 位小数；仅在 WebGL 不可用无地图实例时回退 `[116.4, 39.9]`，[FeatureEditor.tsx](../../../experiments/harness-lab/src/web/annotations/FeatureEditor.tsx#L47-L58)）。
  - 点与文字对象提供独立的「经度」「纬度」数字输入框；「坐标 JSON（经度在前）」作为高级折叠项双向同步保留（支持直接粘贴或排查非法 JSON 输入）。
  - 「业务属性」提供结构化键值行编辑器（支持文字/数字/布尔/空值类型切换、增删属性行），同时保留「业务属性 JSON」高级折叠双向同步，不破坏自有属性（`Object.hasOwn`）与未知/原型键拦截测试契约。
  - 资源信息依据中的「报告时间 / 生效时间 / 失效时间」（[ResourceFields.tsx](../../../experiments/harness-lab/src/web/annotations/ResourceFields.tsx#L16)）提供桌面日期时间快捷选择器（`datetime-local` 联动生成带本地时区偏移的 ISO-8601 字符串），同时兼容手动编辑与清空。
- **R1.3 对象编辑卡收起语义消歧**
  - 将对象编辑卡右上角的 `<X>` 图标（[AnnotationWorkspace.tsx](../../../experiments/harness-lab/src/web/annotations/AnnotationWorkspace.tsx#L279)）替换为明确的折叠图标（如 `ChevronDown` / `Minimize2`），补齐可见 `title="收起对象编辑（保留未保存内容）"`，与底部「取消编辑」明确区分。
- **R1.4 恒定单行底部工具栏与画布底部轻浮绘制胶囊（HUD Pill）**
  - 区分图标语义：「标号库」改用独立符号图标（如 `Shapes`），不再与「绘制到」「图层与对象」共用 `<Layers>`（[DrawingTools.tsx](../../../experiments/harness-lab/src/web/annotations/DrawingTools.tsx#L123-L142)）；当挂载了专业标号且收起标号库时，「标号库」按钮显示当前标号缩略图与名称并保持激活态。
  - 将激活绘制/放置/顶点调整时的状态提示与操作按钮（`点击地图放置…` / `单击添加顶点，双击完成` / `继续放置` / `结束放置` / `完成几何调整`）从底部工具栏折行区（[annotations.css](../../../experiments/harness-lab/src/web/annotations/annotations.css#L103)）上移为**地图画布底部居中的轻浮胶囊（HUD Pill）**，消除切换工具时底栏在 `48px ↔ 84px` 间反复撑高引发的地图画布抖动。
- **R1.5 专业标号库检索、分类筛选与窄屏紧凑头部**
  - 窄分屏展开标号库时，将标题、搜索框与收起按钮整合为紧凑头部，节省纵向高度；替换 `input[type="search"]` 原生蓝色清除叉号为统一主题清除按钮（[SymbolPicker.tsx](../../../experiments/harness-lab/src/web/annotations/SymbolPicker.tsx#L28-L55)）。
  - 增加分类快捷筛选 Chip（含「全部」及「最近使用」会话内记录），并支持鼠标 `hover` 标号卡片时在底部说明栏即时预览标准编号与朝向属性。

### R2 · 图层与对象树、对象详情卡与跨层重叠选择

- **R2.1 图层树对象行视觉图标化与中文化**
  - 移除图层树对象行直出的裸英文 `{feature.kind}`（`point/line/polygon/text`，[LayerTree.tsx](../../../experiments/harness-lab/src/web/annotations/LayerTree.tsx#L24)），左侧展示专业标号缩略图或几何图标，右侧展示中文信息性质与类型摘要（如 `拟定 · 点`）。
  - 将挤压在 `32px` 列内的双行 `当前<br/>绘制` 改为紧跟图层名称后的单行语义胶囊 `当前绘制`（[LayerTree.tsx](../../../experiments/harness-lab/src/web/annotations/LayerTree.tsx#L23)、[layer-tree.css](../../../experiments/harness-lab/src/web/annotations/layer-tree.css#L12)），保持右侧显隐眼睛列严格垂直对齐。
- **R2.2 图层树智能展开与面板内快速筛选**
  - 当会话已存在草稿图层并主动打开「图层与对象」时，「本会话标注」及当前目标图层默认展开（空白未建层初始态保持收起）；新加载只读参考版本或空间分析结果时自动展开对应分组。
  - 在「图层与对象」面板顶部提供轻量对象筛选输入框，支持按对象名称即时过滤本会话标注、参考标注与来源态势列表，输入筛选词时自动展开含匹配项的分组。
- **R2.3 浮动行级操作菜单、行内重命名与独显一键恢复**
  - 将分组与图层的 `…` 更多菜单从撑开文档流的内联盒子（[LayerTree.tsx](../../../experiments/harness-lab/src/web/annotations/LayerTree.tsx#L16)）改为浮动 Popover 菜单，点选菜单动作、点击外部或按 `Escape` 后自动收起。
  - 图层「重命名」改为树行原位内联输入框（取代 `window.prompt`，[AnnotationWorkspace.tsx](../../../experiments/harness-lab/src/web/annotations/AnnotationWorkspace.tsx#L220)），支持 `Enter` 提交、`Escape` 取消及非空校验。
  - 执行「独显此组 / 独显图层」（`isolate`，[AnnotationWorkspace.tsx](../../../experiments/harness-lab/src/web/annotations/AnnotationWorkspace.tsx#L204)）前保存当前显隐快照，并在面板顶部与地图状态区提供「正在独显：XX · [恢复显示]」一键还原原显隐组合。
- **R2.4 标注对象详情卡摘要直出与主次操作重构**
  - 选中标绘对象打开 `annotation-detail`（[AnnotationWorkspace.tsx](../../../experiments/harness-lab/src/web/annotations/AnnotationWorkspace.tsx#L286)）时，默认直接展示核心业务摘要（信息性质标签、专业标号及标准号、方向、备注与资源摘要），仅将低频元数据（坐标点计、来源快照引用 ID、扩展键值属性）放入可展开的「更多详情」。
  - 统一标绘详情卡与来源详情卡（[SituationView.tsx](../../../experiments/harness-lab/src/web/situation/SituationView.tsx#L117)）的视觉层级与引用文案（统一为「引用到对话」主样式按钮）；合并编辑入口，将破坏性操作「删除对象」赋予语义危险色并做空间/菜单隔离。
- **R2.5 同坐标聚合点简短标签与「标绘 + 来源态势」同位点选**
  - 同坐标可见已保存标绘点聚合时，在代表图标下方保留简短聚合标签（如 `{代表对象名} 等 {N} 项`，[map-runtime.ts](../../../experiments/harness-lab/src/web/annotations/map-runtime.ts#L123-L147)），避免关键点位聚合后失去文字辨识。
  - 当用户在地图非绘制态点击某处，同时命中可见标绘对象与可见来源态势对象时（如刚将来源对象导入为标绘草稿后），不再由标绘层直接吞没来源点击（[MapCanvas.tsx](../../../experiments/harness-lab/src/web/situation/MapCanvas.tsx#L120)），而是在 [OverlapPicker.tsx](../../../experiments/harness-lab/src/web/annotations/OverlapPicker.tsx) 中按「地图标注」与「来源态势 · 只读」分区列出全部候选，点选后按各自真实身份打开对应详情卡（绝不合并底层对象数据）。

### R3 · 版本与发布组件

- **R3.1 版本差异对比可读化与地图定位联动**
  - 重构版本对比结果与「设为任务当前」变更预览（[AnnotationWorkspace.tsx](../../../experiments/harness-lab/src/web/annotations/AnnotationWorkspace.tsx#L267-L268)）：从已加载或对比两侧快照解析真实图层名与对象名（不再直出裸 UUID 与 `layer/object/added/changed` 英文枚举），映射中文变更类型（`新增 / 删除 / 修改`）与中文属性名（`名称 / 位置几何 / 样式 / 信息性质 / 备注 / 业务属性 / 资源信息`）；对地图可见的差异对象提供点击定位能力。
  - 将「任务当前设定历史」（[AnnotationWorkspace.tsx](../../../experiments/harness-lab/src/web/annotations/AnnotationWorkspace.tsx#L265)）中的原始 `selectedAt` ISO 字符串统一格式化为本地可读时间。
- **R3.2 版本流水线顶部概览与发布主路径提权**
  - 将右上角「版本与发布」入口图标从泛化的 `<Settings2>` 更换为版本语义图标（如 `GitCompareArrows` / `History`）。
  - 打开面板顶部固定展示**当前版本流水线概览**（对照设计样稿：本会话草稿修订 `rX` 及未保存状态、最新已发布版本、任务当前方案 `vY`）。
  - 在可写会话下默认展开「发布当前保存修订」区域；发布成功后在状态反馈旁（当具备 `canSetCurrent` 权限时）提供「比较并设为任务当前」快捷跳转并自动滚动至确认区。将「标注集名称修改」与「保存图层默认显隐」收归左侧「本会话标注」分组菜单，减轻版本面板认知负担。
- **R3.3 只读参考版本状态闭环与历史修订便捷选择**
  - 在版本列表与历史列表中，已加载到当前地图的参考版本明确标识「已在图中显示」并提供「移除参考」按钮；左侧「图层与对象」中的参考标注分组菜单同步增加「移除此参考」（从 `references` 与 `visible` 状态中干净卸载）。
  - 将「查看本草稿历史修订」（[AnnotationWorkspace.tsx](../../../experiments/harness-lab/src/web/annotations/AnnotationWorkspace.tsx#L264)）从盲填数字框改为 `r1 ~ r{headRevision}` 下拉选择。
- **R3.4 CAS 并发冲突核对可读化与分段单选交互**
  - 优化 [EditComparison.tsx](../../../experiments/harness-lab/src/web/annotations/EditComparison.tsx)：对坐标、样式、信息性质、资源声明等字段输出可读中文摘要（支持展开查看原始 JSON），将逐项 `<select>` 下拉框替换为直观的分段单选按钮组（「采用我的修改」/「采用最新保存值」），并在存在多项冲突时提供「全部采用我的修改 / 全部采用最新值」快捷填充（初始仍保持无默认选中，遵守安全核对契约）。

### R4 · 态势标绘整体框架与桌面分屏协调

- **R4.1 左侧树面板收窄与窄分屏左右浮层自动互斥**
  - 将左侧「图层与对象」面板最大宽度从 `400px` 收紧至 `310px`（[annotations.css](../../../experiments/harness-lab/src/web/annotations/annotations.css#L13)）。
  - 当地图工作区宽度处于窄分屏（`< 860px`）时，打开左侧「图层与对象」自动收起右侧详情卡/重叠选择卡/标号库，若右侧正在显示对象编辑卡则将其临时折叠（等同于 `收起对象编辑`，完整保留未保存输入与地图预览）；反之在窄分屏展开右侧编辑或详情时自动收起左侧面板，彻底消除左右双浮层把地图盖死的问题。宽屏（`>= 860px`）保留左右并存能力。
- **R4.2 顶部状态横幅收敛与瞬态成功回执**
  - 在可编辑会话常态下隐藏与地图左上角胶囊重复的 `.map-entry-context` 顶栏（仅在只读态需提示/跳转选择会话、或存在固定引用范围提示时展示，消除任务详情「态势」页签下的三处标题重复，[AnnotationWorkspace.tsx](../../../experiments/harness-lab/src/web/annotations/AnnotationWorkspace.tsx#L254)、[TaskInformation.tsx](../../../experiments/harness-lab/src/web/TaskInformation.tsx#L51-L53)）。
  - 普通操作成功回执（`.annotation-map-notice`：已保存到会话草稿、已发布等）支持手动关闭并在 4 秒后自动平缓收起（同时在左上角状态胶囊保留最新修订号），不再永久占据画布顶部高度；错误告警（`role="alert"`）与结果待确认（`state.pending`）继续常驻直到用户处理。
- **R4.3 宽屏右侧标号库顶栏归属修正、底图署名去重与工具岛分组**
  - 将 `.annotation-heading` 移入地图画布列（而非跨越右侧 `340px` 专业标号库侧栏，[annotations.css](../../../experiments/harness-lab/src/web/annotations/annotations.css#L3-L106)），消除宽屏打开标号库时右侧顶部的 `66px` 空白割裂。
  - 修复 [MapCanvas.tsx](../../../experiments/harness-lab/src/web/situation/MapCanvas.tsx#L136) 底图署名拼接未去重缺陷（按 `text + url` 去重，解决「混合」视图下重复渲染两遍相同署名的问题）；适度下沉右下角底图切换器（`bottom: 30px`），为右侧浮动编辑卡与版本面板释放约 `36px` 纵向可视空间。
  - 右上角工具岛用视觉分隔线区分「地图业务工具（标绘工具、图层与对象、版本与发布、刷新）」与「窗口布局控制（放大/还原地图、关闭态势地图）」；点击右上角「刷新」时同步触发标注状态刷新与当前来源态势刷新；只读会话下点击「标绘工具」在提示旁直接提供「进入任务选择会话」快捷按钮。
- **R4.4 工作区内非阻塞确认弹层与就近受阻反馈**
  - 新增统一轻量页内确认弹层组件，替换 [AnnotationWorkspace.tsx](../../../experiments/harness-lab/src/web/annotations/AnnotationWorkspace.tsx) 内全部 8 处工作区按钮级 `window.confirm`（退出未完成绘制、取消未保存对象编辑、切换绘制目标图层、删除图层、删除对象、版本面板切换所属会话、新建会话继续标注、进入任务选择会话），提供明确动词按钮（「放弃修改 / 继续编辑」「删除图层 / 取消」等）及危险动作红色视觉强调；保留浏览器级 `beforeunload`、`axon:before-route-pop` 与工作区外全局链接捕获的同步 `window.confirm` 守卫以确保跨页路由安全。
  - 当存在未保存修改而用户点击详情卡或图层菜单中的「引用到对话 / 引用图层 / 引用版本」时，在触发面板内或浮动提示处就近展示受阻原因并提供「返回对象编辑」快捷入口，不再仅在画布最顶端刷出远距离报错。

---

## 4. 验收标准

1. **标绘与对象编辑（R1）**：
   - 选中已有折线或多边形进入顶点编辑，可连续拖动至少 2 个不同顶点而不中途跳出，点击「完成几何调整」后进入对象编辑表单并保留全部顶点修改，保存后相机中心、缩放、方位与倾角不变。
   - 在对象编辑卡内可一键切换至图上拖动点位，修改后表单经纬度与地图预览实时同步；「坐标新增」初始经纬度等于当前地图中心；点经纬度双输入框、键值属性行与高级 JSON 双向同步，非法 JSON 仍准确标脏并受离开保护；资源依据时间可通过日期时间控件填入合法带时区 ISO 字符串。
   - 激活点/线/面/专业标号绘制时，底部工具栏高度保持单行（762px 分屏下 `<= 52px`），提示文案与「结束放置 / 退出绘制」呈现在画布底部 HUD 胶囊；收起标号库后主栏按钮仍显示当前挂载标号；标号库支持分类筛选与悬停说明预览。
2. **图层、详情与同位点选（R2）**：
   - 图层树对象行展示图标与中文类型/信息性质，无裸英文 `point/line/polygon/text`；已有图层时打开面板默认展开「本会话标注」与当前目标图层，顶部搜索框可跨分组过滤对象。
   - 行级 `…` 为浮动菜单且点击动作后自动关闭；重命名图层在行内输入框完成，不触发 `window.prompt`；点击「独显」后出现「恢复显示」入口并能一键还原此前显隐状态。
   - 选中标绘对象立即展示信息性质、标号与备注，主按钮统一为「引用到对话」，「删除对象」呈危险色隔离；同坐标聚合点显示简短代表标签；来源态势点与标绘点同位时点击地图可在 `OverlapPicker` 中分别选到标绘对象或来源对象。
3. **版本与发布（R3）**：
   - 打开「版本与发布」顶部可见草稿修订、最新发布与任务当前状态概览；可写会话默认可见发布操作区，发布成功后可快捷进入「比较并设为当前」。
   - 版本差异对比列表与设为当前预览显示真实图层名、对象名、中文变更类型与中文属性名（无裸 UUID 与英文枚举），格式化设定历史时间，点击可见差异对象可定位地图。
   - 加载参考版本后按钮状态变为「已在图中显示 / 移除参考」，移除后图层树与地图同步清理；草稿历史修订可通过下拉框选择；CAS 冲突核对使用分段单选按钮与可读字段摘要。
4. **整体框架与回归（R4）**：
   - 在 `< 860px` 窄分屏下左右浮层自动互斥，地图中心不被双面板遮死；宽屏（`>= 860px`）打开右侧标号库时顶部无 `66px` 空白割裂；「混合」底图下相同署名仅渲染一次。
   - 可写常态无重复任务标题横幅，普通保存/发布回执支持自动消退与手动关闭；工作区内删除、取消编辑、退出绘制等操作均弹出页内确认弹层而非原生 `window.confirm`，浏览器后退与跨路由离开仍正常拦截保护未保存输入。
   - `npm run typecheck`、`npm run lint`、`npm run build`、相关 Vitest 单测及更新后的 Chrome Playwright E2E 用例（`annotations.spec.ts`、`map-symbols.spec.ts`、`situation-map.spec.ts`）全部通过。

---

## 5. 不在本次范围

- 后端数据库表结构变更、HTTP 路由签名变更或 Pi Agent 工具协议（`annotation_*` / `composer-input` 版本）修改。
- 基于屏幕像素距离的动态缩放聚类（点聚合仍仅针对精确同坐标的可见已保存点标注；跨层重叠点选仅针对同一次点击命中的候选列表）。
- 将来源态势对象与会话标绘对象在数据模型上自动合并或建立实时位置跟随绑定。
- 手机端专项布局与触控手势改造。
