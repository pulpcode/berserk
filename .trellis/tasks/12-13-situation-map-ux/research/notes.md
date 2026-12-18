# 实施笔记：12-13-situation-map-ux（态势地图布局与组件统一）

## 1. 交付摘要

在独立 worktree `/Users/lau/workspace/berserk-ui-ux-gemini`（分支 `feat/ui-ux-refresh-gemini`，基线 `8adcd574`）完成态势地图布局与组件统一，并融合 Apple Maps / macOS Liquid Glass 浮层工艺与 WCAG AA 无障碍标准。

### 核心改造清单

| 模块 | 涉及文件 | 关键变更 |
| --- | --- | --- |
| **M7 / M8 浮层玻璃令牌与画布底色** | `apps/axon/src/web/styles.css`、`situation/map-chrome.css`、`situation/situation.css` | 新增 `--map-surface`（`rgb(255 255 255 / .93)`）、`--map-surface-strong`、`--map-surface-border`、`--map-glass-blur`（`blur(20px) saturate(165%)`）、`--map-glass-highlight`、`--map-shadow` 与同心圆角（`14px` 外框 / `9px` 内控件）；补齐 `prefers-reduced-transparency: reduce` 与 `prefers-contrast: more` 纯白高对比回退；全套业务图层配色、专业标号字形与默认标注色 `#416858` 保持原值。 |
| **M1 三类地图统一布局** | `situation/MapChrome.tsx`、`situation/SituationView.tsx`、`annotations/AnnotationWorkspace.tsx`、`situation/MapCanvas.tsx` | 新增 `MapChromeRegion`（容器 `pointer-events: none`，子控件 `pointer-events: auto`）；全局地图“图层与对象”按钮从标题栏移入地图左上并带可见文字与展开箭头，与任务/会话地图左上完全对齐；任务/会话顶部保留 `header.annotation-heading` 并拆为左组（`图层与对象` + `.annotation-map-status` + 紧凑只读/独显胶囊）与右组（`标绘工具`、`版本与发布`、`刷新标注`、`workspaceControls`）；`NavigationControl` 由 `bottom-left` 迁至 `bottom-right`，以水平胶囊形态与 `底图视图`（`影像/路网/混合`）并排在 `底图署名` 上方；`map.current = instance;` 保持原样。 |
| **M2 紧凑单行图层与对象面板** | `situation/SourceTree.tsx`、`situation/canvas-workspace.css`、`annotations/layer-tree.css` | 面板收敛至 `320px` 宽、去除对象卡片边框，改为 `34px`（≤36px）单行紧凑行（状态圆点 + 名称 + 右侧截断说明，悬停 `title` 全文）；保留 `.annotation-tree-row` 直接子元素契约与眼睛列亚像素对齐；展开 24 个车辆对象时面板内部单滚动条平滑滚动且不超出地图区域。 |
| **M3 统一对象详情卡片** | `situation/map-chrome.css`、`situation/SituationView.tsx`、`annotations/AnnotationWorkspace.tsx` | 以 `.map-detail-card` 统一 `.situation-detail` 与 `.annotation-detail`：头部（类型图标块 + 15/600 名称 + 语义状态徽标 + 圆形关闭键）→ 两列关键事实网格（`.map-detail-facts`）→ 琥珀提示行（如“最后记录08:50，当前位置待确认”）→ 底部操作（`引用到对话` 主按钮、`定位对象` 次按钮）→ 带指示箭头的折叠详情区（保留 `.situation-object-info > summary`）。卡片严格位于右上工具组下方与右下控件/署名上方。 |
| **M4 标签碰撞避让** | `situation/label-declutter.ts`、`situation/source-labels.ts`、`annotations/map-runtime.ts`、`tests/label-declutter.test.ts` | 新增纯函数 `declutter(labels, padding)` 及单测；按 `MapLibre` 实例共享跨来源/标注的 `requestAnimationFrame` 节流避让控制器（批量读→批量写，基于 `map.project(lngLat)` 零闪烁计算）；优先级严格遵循 `选中 > 悬停 > 未保存/预览 > 聚合数量 > 关键站点 > 其他`（同级稳定）；收起态呈现紧凑圆点/计数徽标，悬停/键盘聚焦临时展开，选中常显，绘制态下标注标签自动透传点击。 |
| **M5 统一提示卡片** | `situation/MapCanvas.tsx`、`situation/SituationView.tsx`、`annotations/AnnotationWorkspace.tsx` | 以 `.map-toast`（图标 + 文案 + 内联操作）统一 `.situation-map-feedback`（底图加载/失败含 `重试底图`、缩放上限提示、图标失败）、`.source-query-error` / `.situation-source-error`（保留来源标识与文案）与 `.annotation-map-notice`（居中自适应宽度胶囊）。未使用禁用类名 `situation-map-error`。 |
| **M6 居中悬浮 48px 标绘工具条** | `annotations/annotations.css`、`annotations/AnnotationWorkspace.tsx`、`.trellis/spec/frontend/map-symbols.md` | `.annotation-tools-dock` 改为底部居中悬浮玻璃条（单行 48px，≥762px 宽高度 ≤52px，宽屏与右下控件同底对齐、中窄屏及标号库展开时自动抬升 10px 避开右下控件与署名）；`.annotation-draw-hud` 悬浮于其上方 8px；只读上下文 `.map-entry-context` 收敛为左上紧凑胶囊，待确认/冲突 `.annotation-conflict` 仍保留醒目决策横幅；同步更新 `.trellis/spec/frontend/map-symbols.md`。 |

## 2. 对比度与无障碍校验

通过 `apple-design/scripts/contrast.mjs` 验证浅色玻璃表面 `--map-surface`（`rgb(255 255 255 / .93)`）叠加在最极端纯黑影像底图（合成底色 `#ededed`）上的全部核心配色组合（WCAG AA 标准 ≥ 4.5:1）：

- `#5f6b7a`（`--muted`）on `#ededed`：**4.63:1**（PASS）
- `#5c6675`（`--subtle`）on `#ededed`：**4.97:1**（PASS）
- `#0b5f75`（`--accent-text`）on `#ededed`：**6.17:1**（PASS）
- `#b42318`（`--danger`）on `#ededed`：**5.62:1**（PASS）
- `#92400e`（`--tone-action-text`）on `#fffaeb`：**6.79:1**（PASS）
- `#067647`（`--tone-success-text`）on `#dcfae6`：**5.11:1**（PASS）

## 3. 验证记录

- `npm run typecheck`：PASS（0 错误）
- `npm run lint`：PASS（0 errors，2 existing warnings in `InteractionCard.tsx`；Pi & browser dependency boundaries PASS）
- `npm test`（全量 Vitest）：**241 passed | 1 skipped (242 files)，2458 passed，0 failed**（含新增 `tests/label-declutter.test.ts` 5/5 及 `map-basemaps.test.ts` 34/34、`spatial-map-ui.test.ts` 6/6、`annotation-ux-r2.test.ts` 6/6）
- `npm run build`：PASS（Vite 3.11s）
- Playwright E2E（独立端口 `5196`）：
  - `tests/e2e/situation-map.spec.ts`：**8 / 8 PASS**（含新增标签避让、悬停展开、选中常显、车辆行高 ≤36px 及 1440/1100 宽下详情卡与右下控件/署名几何零遮挡断言）
  - `tests/e2e/annotations.spec.ts`：**46 / 46 PASS**
  - `tests/e2e/map-symbols.spec.ts`：**5 / 5 PASS**
  - `tests/e2e/spatial.spec.ts`：**6 / 7 PASS**（注：`spatial.spec.ts:79` 第 85 行在未打开地图的对话阶段出现既有 `prompt-suggestion` 后台请求抢占 `fakeRuntime` index 2 导致 `ANNOTATION_READ_REQUIRED`，与地图 UI 改造无关，其余 6 项含三底图切换、无 WebGL、距离/点线测量、点面分类均通过）
- 27 张门禁 G3 截图：已全部输出至 `.trellis/tasks/12-13-situation-map-ux/research/after/`（`SKIPPED []`），已逐张复核 `01`–`26`。

## 4. 全站 Apple HIG 三档精修与审阅问题修复

在门禁 G3 审阅后，同步落实用户确认的 2 项界面问题修复与全站三档（共 8 项）Apple HIG 精修：

- **审阅问题修复**：
  1. 提高 `.situation-view .situation-basemap-switch button` 等选择器优先级，修复标绘工作区中底图切换按钮被 `.annotation-workspace button` 撑高溢出的问题（在 `annotations.spec.ts` 新增 `buttonsContained: true` 断言）。
  2. 为 `.composer textarea` 显式清除 `:where(..., textarea):focus` 继承的圆角与内焦点环，消除对话框双层焦点框。
- **第 1 档（布局修复 + 高频控件统一）**：
  1. 修复分屏对话底栏（`.composer-toolbar` 补齐 `min-width: 0; max-width: 100%`、发送与附件按钮 `flex-shrink: 0`、模型与专家标签平滑截断），彻底解决窄分屏模型名截断与发送按钮被裁切问题。
  2. 微调地图收起徽标偏移（`margin-left: -30px; margin-top: -22px`），徽标稳妥停靠于自身图标肩角，彻底不触碰邻站标签文字。
  3. 统一全站分段控制器（工作待办分类、队列/逐条模式、工作总览列表/泳道图、地图底图视图）为 macOS 浅灰凹槽 + 悬浮白卡轻投影样式。
  4. 全站 `<select>` 统一为细箭头外观（避免 `background:` 简写覆盖），工作待办与工作总览搜索框加入前置搜索图标并保持单行对齐，`办理对话` 下拉收敛至 `max-width: 360px`，`外部信息` / `重要研判提醒` 页头与 `工作交接` 对齐并将元信息平衡为 3 列 6 格。
- **第 2 档（分栏景深 + 跨页语义 + 画布材质）**：
  5. 左侧导航升级为 macOS Source List 极浅冷灰底（`#f6f8fb`，主画布保持纯白），展开态「新建对话」为轻投影白卡，任务树与子对话缩进层次清晰。
  6. 任务首页「与专家协作」按钮并入标题行右侧对齐；空态「最近来报分析」去除粗重竖线改为柔和浅灰圆角卡；「工作进展」接入全站统一红/紫/琥珀语义状态胶囊。
  7. 泳道图右侧详情抽屉与缩放控件沿用 `--map-surface` 轻量磨砂玻璃；专业标号库搜索框焦点态柔化为 1px 细边配 3px 半透明光晕。
- **第 3 档（系统设置分组卡片与拨动开关）**：
  8. 设置弹窗升级为 macOS System Settings 风格（`#f0f3f7` 导航栏 + `#f5f7fa` 内容底 + 白色分组圆角卡），开关采用直接作用在原生 `<input type="checkbox">` 的拨动开关（100% 保留 `getByRole('checkbox', { exact: true })` 契约），未改动禁用态保存按钮收敛为低调中性灰。
- **补充验证结果**：
  - 对比度（`contrast.mjs`）：侧栏 `#5f6b7a/#f6f8fb`（5.10:1）、选中态 `#0b5f75/#e3f2f6`（6.29:1）、设置导航 `#5f6b7a/#f0f3f7`（4.87:1）、分段轨道 `#475467/#edf0f4`（6.72:1）、底图玻璃轨道最暗合成 `#475467/#dde1e5`（5.85:1），全部 ≥ 4.5:1。
  - `npm run typecheck && npm run lint && npm test && npm run build`：全量通过（241/241 测试文件、2458 通过、0 失败）。
  - 10 个核心 Playwright E2E 套件（`workbench`、`situation-map`、`annotations`、`map-symbols`、`continuous`、`prompt-suggestion`、`work-activity`、`capabilities`、`capability-management`、`model-selection`）：**128 / 128 PASS**；修正搜索栏标签单行对齐后重跑 `workbench.spec.ts` **14 / 14 PASS**。
  - 旧绿色 UI 字面量审计：0 残留（仅地图业务层与默认标注色 `#416858` 依规保留）。
  - 27 张验收截图已全部重截并逐张视觉核查通过（`SKIPPED []`）。
