# 实施计划：工作待办与工作总览

前置：12-13-ui-foundation 已提交（令牌、状态标签、分段控件、字段基线可用）。开始前加载 `trellis-before-dev`，阅读 `.trellis/spec/backend/workbench.md`（统一工作台契约）。

## 步骤

1. 页头与工具栏（W1、W2）：`Workbench.tsx:74-78` 标记重排 + 样式；跑 `workbench.spec.ts`。
2. 列表行（W3、W5）：`WorkbenchRow`、`relativeTime()`、类型图标、统一状态标签；更新 `.work-item-status` 相关断言；跑 workbench/information/continuous/task-* e2e。
3. 分组（W4）：`limit=100`（仅全部）+ 分组渲染；新增 e2e：全部分桶四组标题与条数。
4. 键盘（W6）：列表 keydown；新增 e2e：↑/↓/Home/End/Enter/返回聚焦。
5. 详情统一（W7）：WorkInbox → Inbox → DeliveryReviews → ContinuousNotification 逐个改造；每个完成后跑 handoff/information/continuous e2e。
6. 未选中概况（W8）：`WorkbenchSummary`；新增 e2e：点击计数切换分桶。
7. 工作总览表格与工具栏（W9）：`workStateTone`；跑 `workbench.spec.ts` 总览部分。
8. 泳道与抽屉（W10）：样式、箭头、抽屉；必要时更新 `work-overview-layout.ts` 与单测；新增 e2e：卡片→抽屉→进入工作详情/返回泳道图。
9. 截图对比（01–08、23）输出到 `research/after/`；检查 1440 与 1100 宽。
10. 门禁 G2：用户审阅后中文提交（例：`功能：重组工作待办与工作总览的信息层级和交互`）。

## 验证

```bash
cd /Users/lau/workspace/berserk-ui-ux-refresh/apps/axon
npm run typecheck && npm run lint && npm test && npm run build
npx playwright test tests/e2e/workbench.spec.ts tests/e2e/information.spec.ts tests/e2e/continuous.spec.ts tests/e2e/task-information.spec.ts tests/e2e/task-overview.spec.ts tests/e2e/handoff.spec.ts
npm run test:e2e   # 收尾全量，沙盒外
```

## 风险与回滚

- `.work-item-status` 扩展到非交接行会改变断言计数：先列出受影响断言再改。
- “全部”100 条渲染：行组件保持轻量，不引入虚拟列表（≤100 行）。
- 详情改造涉及四个组件的处理按钮：只改类名/布局，不改回调；每个组件改完即跑相关 e2e。
- 回滚：单提交 revert；如仅泳道抽屉出问题，可单独回退步骤 8。
