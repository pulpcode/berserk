# 实施与验证计划：态势标绘框架与组件二轮 UI 与交互优化

> **关联文档**：[PRD](prd.md) · [技术设计](design.md)

## 1. 分阶段实施清单

按依赖关系拆分为 4 个有序、可独立编译与验证的实施批次（在用户确认本规划并执行 `task.py start` 后启动）：

### 批次一：态势标绘整体框架、空间轨道、顶栏回执与页内确认弹层（R4）
1. 新增 `ConfirmDialog.tsx` 及样式，替换 `AnnotationWorkspace.tsx` 内 8 处工作区按钮级 `window.confirm`（保留 `beforeunload`、`axon:before-route-pop` 及外部跨路由捕获守卫）。
2. 收敛顶部横幅：可写常态隐藏冗余 `.map-entry-context`（仅在只读引导或存在固定引用范围时展示）；`.annotation-map-notice` 增加关闭按钮与 4 秒自动消退定时器（组件卸载与新回执到达时重置定时器）。
3. 调整 `.annotation-layout` / `.annotation-main` 网格与 `.annotation-heading` 归属，消除宽屏右侧标号库顶部的 `66px` 留白割裂；左侧 `.annotation-sidebar` 宽度收紧至 `310px`；基于 `ResizeObserver` 实现 `< 860px` 窄分屏下左右浮层自动互斥（临时折叠对象编辑并保留草稿）。
4. 修复 `MapCanvas.tsx` 底图署名按 `text + url` 去重，下沉右下底图切换器释放右侧浮层可用高度；右上角工具岛增加分组分隔线、合并标注与来源态势刷新动作，并在只读态点击「标绘工具」时就近提供「进入任务选择会话」入口；补齐未保存态点击「引用」时的面板内就近反馈。

### 批次二：标绘工具栏、HUD 绘制胶囊、标号库增强与多顶点/结构化对象编辑（R1）
1. 重构 `DrawingTools.tsx` 与 `annotations.css`：将「标号库」更换为 `Shapes` 图标并支持挂载专业标号时的缩略图+名称回显；将绘制/放置/顶点修形提示与退出动作拆出为画布底部居中 `.annotation-draw-hud` 轻浮胶囊，确保基础栏保持单行恒定高度。
2. 升级 `SymbolPicker.tsx`：自定义搜索清除按钮、分类快捷筛选 Chip + 会话内「最近使用」标号、鼠标 `onPointerEnter` 即时预览底部标准编号说明、窄分屏紧凑头部。
3. 升级 `map-runtime.ts` 与 `AnnotationWorkspace.tsx` 几何编辑流：支持读取当前视口中心经纬度作为「坐标新增」默认值；在 `select` 模式下对折线/多边形保持持续顶点编辑并通过「完成几何调整」（或 `Enter`）收束，在 `FeatureEditor` 内增加「在图上调整位置 / 调整顶点」双向切换；将编辑卡右上角 `<X>` 改为折叠图标与明确 `title`。
4. 新增 `StructuredInputs.tsx` 并接入 `FeatureEditor.tsx` 与 `ResourceFields.tsx`：实现点/文字经纬度双数字框、业务属性键值行列表（双向同步折叠高级 JSON）以及资源依据时间 `datetime-local` 时区转换输入。

### 批次三：图层与对象树、对象详情卡与跨层同位重叠选择（R2）
1. 升级 `LayerTree.tsx` 与 `layer-tree.css`：对象行左侧展示标号缩略图/几何图标、右侧展示中文信息性质与类型（移除裸英文 `kind`）；`当前绘制` 改为紧随图层名的单行胶囊；有草稿图层时打开面板默认展开「本会话标注」与激活目标层；面板顶部增加跨分组对象名称快速筛选框。
2. 将分组与图层 `…` 菜单改为点击即收起的浮动 Popover；图层重命名改为行内原位表单（移除 `window.prompt`）；实现 `isolate` 显隐快照记录与「正在独显 · 恢复显示」横幅。
3. 重构 `annotation-detail`：默认直出信息性质、专业标号/方向、备注与资源摘要，折叠低频元数据；统一「引用到对话」主按钮语义与「删除对象」危险态视觉分离。
4. 在 `map-runtime.ts` 为同坐标标绘聚合点补充简短代表标签；在 `MapCanvas.tsx`、`SituationView.tsx` 与 `OverlapPicker.tsx` 打通「地图标注 + 来源态势」同位点击联合候选列表（保持数据与详情面板完全独立）。

### 批次四：版本与发布流水线、可读化差异对比与冲突核对（R3）
1. 更换右上角「版本与发布」入口图标，在面板顶部增加「本会话草稿 `rX` → 最新已发布 → 任务当前 `vY`」状态概览卡；可写会话默认展开「发布当前修订」主操作区，发布成功后就近提供「比较并设为任务当前」引导；将「标注集重命名」与「保存图层默认显隐」移入左侧「本会话标注」组菜单。
2. 新增 `VersionDiffList.tsx`：结合对比两侧版本快照解析真实图层名、对象名、中文变更动作与中文属性标签，支持点击可见差异对象定位地图；格式化 `任务当前设定历史` 时间显示。
3. 为已加载的只读参考版本补齐「已在图中显示 / 移除参考」状态与左侧参考组菜单「移除此参考」动作；将草稿历史修订输入改为下拉选择器。
4. 升级 `EditComparison.tsx`：输出结构化字段可读中文摘要，将冲突选择 `<select>` 改为分段单选按钮组并补充批量采用快捷按钮。

---

## 2. 验证命令与回归测试

所有命令在 `experiments/harness-lab` 目录下执行：

```bash
# 1. 静态类型检查、代码规范与依赖边界检查、生产构建
npm run typecheck
npm run lint
npm run build

# 2. 单元与契约测试（含新增结构化输入转换、版本差异可读化解析、点分组等单测）
npm test -- tests/annotation-edit-changes.test.ts tests/annotation-point-groups.test.ts tests/map-symbol-contracts.test.ts tests/source-symbols.test.ts

# 3. 桌面浏览器端到端回归测试（更新既有交互选择器并新增二轮验收用例）
npm run test:e2e -- annotations.spec.ts map-symbols.spec.ts situation-map.spec.ts
```

### 重点新增/更新的浏览器验收点
- 折线/多边形连续调整两个顶点后显式完成并保存，核对对象身份、顶点坐标与相机姿态不变；从 `FeatureEditor` 切图上拖点再返回表单保留未保存名称。
- 点经纬度双框、业务属性键值行与高级 JSON 双向同步及非法 JSON 标脏保护；坐标新增默认取地图视口中心。
- 762px 分屏激活绘制时底栏保持单行高度 `<= 52px` 且画布显示 HUD 胶囊；`< 860px` 窄分屏左右面板自动互斥；`1440px` 宽屏右侧标号库无顶部留白；混合底图署名去重。
- 图层树中文对象标签、Popover 菜单收起、行内重命名、独显与一键恢复；标绘点与来源态势点同位点击展开分区 `OverlapPicker` 并分别打开对应详情。
- 版本面板顶部概览、可读化版本差异列表及点击定位、参考版本加载与卸载、CAS 冲突分段单选与页内确认弹层。

---

## 3. 风险文件与回退节点

- **高耦合文件**：
  - `experiments/harness-lab/src/web/annotations/AnnotationWorkspace.tsx`（状态中枢，需特别注意异步回执 `state.pending`、未保存保护 `dirty` 与焦点恢复顺序）；
  - `experiments/harness-lab/src/web/annotations/map-runtime.ts`（TerraDraw 暂停/恢复、点击归属 `ownsDrawingClick` 与旋转手柄生命周期）；
  - `experiments/harness-lab/tests/e2e/annotations.spec.ts`（需精确区分因 UI 升级更新的选择器断言与不可退化的业务契约断言）。
- **回退节点**：四个实施批次各自保持 `typecheck + lint + test` 绿灯，提交前逐批复核；若跨层重叠选择或窄屏互斥引入边缘回归，可独立回退对应子逻辑而不影响表单与版本组件。
- **进入实施前置门禁（Review Gate）**：待用户审阅确认本规划摘要后，执行 `python3 ./.trellis/scripts/task.py start .trellis/tasks/12-03-annotation-ux-polish-r2` 切换至 `in_progress`，再加载 `trellis-before-dev` 开始编码，完成后同步更新 `.trellis/spec/frontend/map-symbols.md`。
