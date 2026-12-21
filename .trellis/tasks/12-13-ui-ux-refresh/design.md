# 设计（父任务）：跨子任务原则

## 1. 架构与边界

- 只改 `apps/axon/src/web` 表现层：CSS、TSX 标记与纯前端交互（键盘、分组、标签避让）。不改 `contracts/`、`server/`、`workbench/service.ts` 等后端与接口；可调整前端请求的已有查询参数（如 `limit`，服务端上限 200）。
- 令牌唯一来源：`styles.css` 顶部 `:root`（由 foundation 子任务扩充）。其他 CSS 文件只引用令牌，不再新增颜色字面量；地图业务图层颜色（`MapCanvas.tsx`、`analysis-runtime.ts`、`basemap-style.ts`、`map-runtime.ts` 中的业务色）与默认标注色 `#416858` 为数据/语义颜色，保留原值，不纳入主题。
- 沿用现有令牌名（`--accent*`、`--text`、`--muted`、`--line`、`--surface`、`--control-*` 等，约 600 处引用），通过改值完成换肤；仅新增缺失的语义令牌，并补齐当前被引用却未定义的变量（`--ink`、`--border`、`--bg`、`--surface-hover`、`--surface-subtle`、`--font-mono`）。

## 2. 与测试、规范的兼容策略

- **优先重设样式而非重构标记**：CSS 类名是 e2e 接口（`.workbench-list`、`.work-item-status-{bucket}`、`.annotation-heading`、`.annotation-tree-row` 直接子元素、`.source-tree-objects > li > button` 等）。保留现有类名与 `aria-pressed`/`aria-current` 语义；不把按钮式页签改为 `role=tab`（`capability-tabs` 除外，其本就是 tablist）。
- 必须不存在的类名（`situation-map-error`、`situation-simulation-label`、`situation-object-list`、`annotation-source-controls`、`situation-layer-menu`）不得重新引入；`situation.css` 中的 `.situation-object-list` 死样式可删除。
- 可访问名保持：分桶按钮名需仍匹配 `/^全部 \d/` 等正则（计数 span 与标签之间保持可分隔的块级布局）；保留全部现有按钮/区域/对话框名称。
- 几何断言保持：标绘工具坞高度 ≤52px（规范：地图宽度 ≥762px 时单行 48px）；对象详情卡位于“底图视图”组上方；`.annotation-layout` 宽度断言；地图浮层不得遮挡署名与导航控件，不拦截未覆盖区域的地图手势；<860px 左右面板互斥。
- `tests/e2e/basemap-fixtures.ts` 以正则修补 `MapCanvas.tsx` 中 `map.current = instance;`，该语句须原样保留。
- 有意的结构或类名变化须在同一提交中同步更新断言，不删减覆盖；规范中被改变的 UI 契约（如工具坞形态、详情卡结构）同步更新对应 `.trellis/spec` 文档。

## 3. 视觉一致性原则

- 两类页签：页面分区用**下划线页签**；筛选/视图切换用**分段控件**。
- 一种状态标签形态（浅底深字、6px 圆角、12px/500），色调由语义令牌决定，所有文字状态同时带文字，不只靠颜色。
- 层级靠字号/字重/间距建立：页面标题 20/600、区块标题 16/600、列表主文本 14/600、正文 14/400、元数据 12/400；界面主体文字不低于 12px（地图标签与计数徽标允许 11px）。
- 卡片与浮层只用令牌阴影（xs/sm/md/lg），中性冷灰调，不再使用绿调阴影；对话框遮罩使用中性深色半透明。
- 一屏一个主操作：页面级主按钮唯一，其余为次级/文字按钮。

## 4. 交付与回滚

- 子任务顺序：foundation → workbench → map。foundation 完成后先给用户审阅前后截图确认基调，再进入后两项；后两项各自完成后审阅。
- 每个子任务一个（或少量）中文本地提交，可独立 `git revert`。
- 前后对比使用父任务 `research/baseline-script/`（复制自基线脚本；运行前将 `playwright.config.ts` 的 `webServer.cwd` 改为 worktree 的 `apps/axon`，worktree 内 `node_modules` 软链到主检出）。截图输出到各子任务 `research/after/`。
