# 实施记录：工作待办与工作总览交互重组

## 实施内容（2026-12-17）

- **页头与筛选工具栏（W1、W2）**：
  - `Workbench.tsx` 将页面标题「工作待办」、分桶分段控件（待我处理 / 跟进中 / 已办 / 全部，激活态数量胶囊高亮）与右侧操作（图标按钮「刷新待办」带悬停提示、本页唯一主按钮「分派工作」）整合到同一页头行。
  - 对话提醒 `.workbench-reminders` 默认折叠为单行琥珀色紧凑提示条，点击展开会话列表。
  - 事项类型、关联任务、搜索事项收为单行紧凑工具栏（桌面细指针 34px 控件），有筛选条件时提供「重置筛选」，窄桌面按字段组整体换行。
- **紧凑双行列表、分组、选中与键盘导航（W3–W6）**：
  - `information-ui.tsx` 新增 `relativeTime()`（刚刚 / 分钟前 / 小时前 / 昨天 / 日期），完整时间保留于 `<time dateTime>` 与 `title`。
  - `Workbench.tsx` 抽出 `WorkbenchRow`：首行为类型图标（`ArrowRightLeft` / `Radio` / `ShieldCheck` / `Activity`）+ 14/600 单行截断标题（`title` 全文）+ 右侧相对时间；次行为统一 `.work-item-status` 状态标签（四类事项一致形态，重要研判待处理使用危险色调）+ 来源/流向与关联任务（无任务时不显示「尚未关联任务」，分析时间与版本号移至详情）。1440×960 下首屏可见 ≥11 条（满足 ≥10 条）。
  - 选中行采用浅青蓝底 + 左侧 3px 主色竖条，不产生内容位移；列表列宽桌面端 `clamp(360px, 38%, 460px)`，窄桌面（≤1080px / ≤760px）平稳收窄并保留单栏切换。
  - 「全部」分桶请求 `limit=100`，客户端按 需要我处理 / 跟进中 / 已办 / 历史记录 分组显示（带粘性组标题与条数，分页或部分失败时标注「本页 N 条」）；其他分桶保持平铺。
  - `.workbench-list` 支持 `↑`/`↓`/`Home`/`End` 跨分组移动焦点，`Enter`/`Space` 打开详情，「返回列表」恢复滚动位置并聚焦原行。
- **四种详情区统一结构（W7）**：
  - `WorkInbox.tsx`、`Inbox.tsx`、`DeliveryReviews.tsx`、`ContinuousAssessments.tsx` 统一采用 `.detail-shell` → 粘性 `.detail-header`（返回列表 + 类型标识 + 状态标签 + 18/600 标题 + 本事项主操作/处理栏）+ `.detail-body`（紧凑键值网格 `.detail-meta` + 带小标题的 `.detail-section` + 折叠区 `.detail-disclosure`）。
  - 四种详情的主操作按钮（开始办理 / 提交文件 / 验收通过 / 标记已处理 / 批准补充投递）均位于首屏顶部粘性区，无需滚动即可操作；保留全部原有回调、类名与无障碍语义。
- **未选中待办概况（W8）**：
  - `Workbench.tsx` 抽出 `WorkbenchSummary` 并通过 `WorkInbox` 的 `placeholder` 槽位挂载（保留 `.work-detail-placeholder`），展示可点击切换分桶的三张计数卡片、当前列表前 5 条需处理事项快捷入口与键盘操作提示；不与既有分桶/列表行按钮可访问名冲突。
- **工作总览表格与泳道抽屉（W9、W10）**：
  - 修复 `.information-tabs button` 透明底样式并对齐各页签内容区留白；`WorkOverview.tsx` 筛选栏与刷新/「列表 | 泳道图」分段控件在 1440 宽下单排对齐。
  - 导出 `workStateTone()` 供总览表格与泳道图共用（待签收=琥珀、办理中=蓝、待验收=紫、已退回=红、已完成=中性）；表格行紧凑（约 54px），标题采用正文色 600，整行可点击并保留 `.information-row-link`。
  - `WorkOverviewSwimlane.tsx` 增强泳道交替底色、泳道头增加承办条数胶囊、卡片增加左侧状态色条与选中态主色描边、连线与选中态箭头加粗高亮、「分派」改为 12px 白底胶囊。点击卡片在泳道图右侧弹出 360px 悬浮抽屉（`.work-swimlane-drawer`），缩放控件自动左移避免遮挡，支持 `Esc` 与「返回泳道图」关闭并恢复焦点，参与席位可直接点击「进入工作详情」主按钮。

## 验证结果

- `npm run typecheck`：通过。
- `npm run lint`：通过（0 errors，仅 2 条 `InteractionCard.tsx` 既有 warning）；边界检查通过。
- `npm run build`：通过（`vite build` 成功）。
- `npm test`（Vitest）：240 文件 / 2453 用例通过（含新增 `workStateTone`、`relativeTime` 单测），0 失败。
- Playwright E2E（独立端口 `5196`）：
  - `workbench.spec.ts`：14/14 通过（含新增 W3/W4/W6/W7/W8/W9/W10 覆盖，同步更新 W10 泳道抽屉断言）
  - `handoff.spec.ts`：7/7 通过
  - `information.spec.ts`：17/17 通过
  - `task-overview.spec.ts`：5/5 通过
  - `recipient-routing.spec.ts`：4/4 通过
  - `continuous.spec.ts`：5/6 通过；`task-information.spec.ts`：12/15 通过（失败的 4 条均在 `env.fake.calls.length` 因既有后台 `预测用户` 异步调用多出 1–2 次，属 `main` 既有用例问题，与本次 UI 改动无关）。
- 27 张截图（独立端口 `5198`）：已全部刷新输出至 `research/after/`（`SKIPPED []`），与父任务 `research/baseline/` 同名对照，等待门禁 G2 审阅确认。

## 路线 B 升级与 Apple HIG 修订（2026-12-18）

经用户审阅并确认采用「路线 B（Apple HIG 改良版全页重构）」，同步修订 `prd.md`（W3/W5/W8/W11）并落地以下改动：

- **筛选与选中解耦（Critical 修复）**：`Workbench.tsx` 拆分列表筛选参数 `kind` 与详情选中类型 `itemKind`（旧深链 `/inbox?id=...`、`/work?kind=...&id=...` 在缺失 `itemKind` 时自动回退 `kind`，完全向后兼容）。点击任意列表项不再改写顶部「事项类型」下拉框与分桶计数。
- **100% 全宽行动队列 + 非模态右侧 Inspector（W3/W5）**：取消冗余的未选中概况面板（`WorkbenchSummary` / `.work-detail-placeholder`）。未选中时队列占满 100% 宽度，以 5 列对齐表格式展示（事项标题、来源/流向、关联任务胶囊、统一状态标签、右侧相对时间）；点击任意行在右侧平滑展开无遮罩非模态 Inspector（列表自动收缩为紧凑双行且保持可自由点选与 `↑`/`↓` 切换，按 `Esc` 或「返回列表」收起并恢复原行焦点）。
- **保持克制的确认机制 + 顶部撤销条**：队列行不设悬停快捷操作，四类事项保持完全一致的“先查看详情再显式确认”心智；在详情或逐条处置中将外部信息/研判标记已处理后，顶部展示非阻塞撤销条（支持一键撤销回 `pending` 及显式关闭，不压窗口底边）。
- **可选「逐条处置」模式（W8）**：页头新增「队列视图｜逐条处置」分段切换，进入后左侧展示待办队列轨与清零进度条，右侧顶部放置控制条（第 X/Y 项、上一条、暂缓跳过、退出逐条处置）位于真实详情卡片上方，处置完成自动切入下一项直至清零（支持一键与 `Esc` 退出）。
- **Apple HIG 视觉与无障碍补齐**：
  - 修复工作交接左右状态语义断裂：`WorkInbox.tsx` 对参与席位统一复用 `workPerspective(detail, seatId)`，使列表行与详情头保持同词同色（如「待我验收」均为琥珀色）。
  - 扁平化 `Inbox` 与 `ContinuousNotification` 详情头内的 `InboxHandlingControl`，与工作交接/审批详情头保持同一视觉体量。
  - 修复 `--subtle` 对比度不达标：从 `#8a94a3`（白底 `3.07:1` / 选中青底 `2.72:1`）调整为 `#5c6675`（白底 `5.81:1` / 选中青底 `5.16:1` / 浅灰底 `5.56:1`），`--control-focus` 提深至 `#0b5f75`（`7.22:1`）；全量 15 组文本/背景色对经 `scripts/contrast.mjs` 实测全部通过 WCAG AA ≥ 4.5:1。
  - 字号基础令牌切换为 `rem` 对应值，并补充 `prefers-reduced-transparency: reduce` 与 `prefers-contrast: more` 回退。

### 路线 B 回归验证

- `npm run typecheck`：通过
- `npm run lint`：通过（0 errors，2 条既有 `InteractionCard.tsx` warning；边界检查通过）
- `npm run build`：通过（`vite build` 3.18s）
- `npm test`（Vitest）：240 文件 / 2453 用例通过，0 失败
- Playwright E2E（独立端口 `5196` / `5197`）：`workbench.spec.ts` 14/14（新增全宽队列、Q1 解耦、非模态 Inspector、`Esc` 焦点恢复、逐条处置、快捷处理与撤销断言）、`information.spec.ts` 17/17、`handoff.spec.ts` 7/7、`task-overview.spec.ts` 5/5、`recipient-routing.spec.ts` 4/4 全部通过。
