# 设计：工作待办与工作总览

## 1. 组件边界

- `Workbench.tsx`：页头（W1）、工具栏（W2）、列表与分组（W3–W6）、未选中概况（W8）。列表行抽为同文件内的小组件 `WorkbenchRow`（不新建公共库）。概况抽为 `WorkbenchSummary`。
- 详情（W7）：在 `WorkInbox.tsx`、`Inbox.tsx`、`DeliveryReviews.tsx`、`ContinuousAssessments.tsx` 各自详情根节点内统一使用 `.detail-header`（sticky，含标签行、h2、`.detail-actions`）+ `.detail-section`（带 h3 小标题）+ `.detail-meta`（`<dl>` 键值网格）。只调整标记分区与按钮样式类，不改处理逻辑与回调；h2 打开时聚焦的行为保留。
- `WorkOverview.tsx` / `WorkOverviewSwimlane.tsx` / `work-overview-layout.ts`：表格状态标签、工具栏同排（W9）；泳道外观与右侧抽屉（W10）。布局常量如需调整（卡片高度）同步 `work-overview-layout.test.ts`。

## 2. 列表行数据映射

| 元素 | work | information | delivery_review | continuous |
| --- | --- | --- | --- | --- |
| 类型图标（lucide，`aria-hidden`，类型文字写入标签或 `sr-only`） | `ArrowRightLeft` | `Radio` | `ShieldCheck` | `Activity` |
| 状态标签文本 | `item.label` | `item.label` | `item.label` | `item.label` |
| 状态标签色调 | 按 `bucket`：actionable→行动（琥珀），following→等待（蓝），done→完成（中性），legacy→完成 | 同左 | 同左 | 同左；重要研判在待处理时用危险色调 |
| 第二行文本 | `item.source`（流向）· 任务名 | `item.source` · 任务名 | `item.source` | `item.source` · 任务名 |
| 时间 | `updatedAt` 相对时间，`title`/`<time dateTime>` 为完整时间 | 同左 | 同左 | 同左 |

- 交接行保留 `.work-item-heading`、`.work-item-meta`、`.work-item-status.work-item-status-{bucket}` 类名与文案（测试依赖）；非交接行新增同样的 `.work-item-status` 结构（当前为纯文本）——这会使 `.work-item-status` 计数类断言变化，需同步更新测试并核对语义。
- `.work-item-meta` 在“类型筛选≠交接”时含“工作交接”文字的现有断言：类型文字改为视觉隐藏但仍在可访问文本中（`sr-only`），或保留可见类型小字；以测试语义（可访问文本）为准。
- 相对时间工具：在 `information-ui.tsx` 旁新增 `relativeTime()`（<1 分钟“刚刚”、分钟、小时、昨天、日期），完整时间沿用 `informationTime()`。

## 3. 分组（W4）

- 仅 `route.bucket === 'all'` 时，请求 `limit=100`；其他分桶仍为 25。
- 客户端按 `bucket` 顺序 actionable → following → done → legacy 分组，组内保持服务端顺序；组标题 `<h3>`（`需要我处理 · 本页 N 条`），列表语义为多个 `<ul>`，行按钮 id 不变。
- 保留现有“分区读取失败时保留上次结果”的 retained 逻辑，分组在合并结果上进行。

## 4. 键盘（W6）

- 在 `.workbench-list` 上处理 `keydown`：ArrowUp/ArrowDown/Home/End 在 `button[id^=work-row-]` 间移动焦点（跨分组），`preventDefault` 防止滚动跳动并 `scrollIntoView({block:'nearest'})`；不在输入框内生效。
- 不引入 roving tabindex（保持每行可 Tab，兼容现有测试与读屏习惯）。

## 5. 未选中概况（W8）

- 数据：`list.data.counts`（null 时显示“—”并提示部分读取失败）与当前已加载 `items` 中 bucket=actionable 的前 5 条。
- 结构：三张统计块（待我处理/跟进中/已办，按钮，点击即 `navigate({bucket})`）+ “需要我处理”快捷列表（点击同列表行）+ 键盘提示。保留 `.work-detail-placeholder` 类名于概况根节点（测试依赖其存在性；如断言检查原文案则同步更新）。

## 6. 工作总览与泳道（W9、W10）

- 状态色调映射函数 `workStateTone(state)` 放在 `WorkInbox.tsx`（已有 `workStateLabel`）旁，表格与泳道共用；CSS 中 `.work-swimlane-status.state-*` 改为引用 `--tone-*`。
- 工具栏：`.information-toolbar` 与 `.information-view-toggle` 放同一 flex 行，刷新为图标按钮（保留名称“刷新工作”）。
- 泳道：泳道底色交替 `--surface` / `--surface-subtle`，泳道分隔 1px `--line`；泳道头 sticky 左列，显示席位名 + 条数；卡片 `border-left: 3px solid` 状态色；连线 `stroke-width:1.5`、`--line-strong` 深一级颜色、SVG marker 箭头；“分派”标签 12px 白底胶囊。
- 抽屉：泳道容器内右侧绝对定位面板（宽 360px，`--shadow-md`），内容沿用 `.work-overview-summary`；Esc 与“返回泳道图”关闭；不遮挡缩放控件（控件随抽屉左移或位于左上）。

## 7. 兼容性

- 路由、可访问名、`aria-pressed` 分桶按钮、`/^全部 \d/` 名称格式保持。
- 统一详情结构只增加包裹元素与类名，不删除现有测试依赖的类（`.work-detail-pane`、`.work-state`、`.information-detail`、`.inbox-handling`、`.work-review-actions`、`.work-confirmation` 等）。
- 窄桌面（<1100px）沿用现有 `has-selection` 单栏切换规则。
