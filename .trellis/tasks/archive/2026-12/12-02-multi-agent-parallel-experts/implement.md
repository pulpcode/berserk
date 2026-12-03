# 实施计划：多 Agent 并行委派与专家团协同

- 任务目录：`.trellis/tasks/12-02-multi-agent-parallel-experts`
- 关联文档：[prd.md](./prd.md) · [design.md](./design.md)
- 分支：`feat/multi-agent-parallel-experts`（基线：`main`）

> 注意：本文为规划期实施路线，待用户审阅确认后再执行 `task.py start` 进入实现阶段。

---

## 阶段总览（5 个可独立验证的里程碑）

| 阶段 | 核心交付 | 独立验证目标 |
| --- | --- | --- |
| **Phase A** | 能力中心收编内置子专家 + `delegated` 模式 + `delegateExperts` 专家团契约与 API | 能力中心单测、草稿校验/发布/封禁影响测试全绿 |
| **Phase B** | 执行隔离加固（`docker.ts` 单 `exec` 解耦 + `SubagentSandboxScope`）+ 4 档工具策略 + 候选产物存储/晋升 | 沙盒单点取消不杀父容器、Tier 2/3/4 权限边界与产物提取单测全绿 |
| **Phase C** | `SubagentRuntime` 并行调度（Pi 原生 `toolExecution: 'parallel'` + 并发池 + 护栏）+ 历史 v2/v9 兼容校验 | 并发扇出、排队、部分失败隔离、混合串行降级、老历史回归全绿 |
| **Phase D** | 桌面前端交互（U1 + `@专家名`、并行子任务组卡片、产物预览下载、能力中心专家团配置 UI） | 前端组件/Hook 测试 + Playwright 桌面浏览器端到端验收通过 |
| **Phase E** | 综合回归、文档与 Spec 回写、审阅收尾 | 全量 lint / type-check / vitest / playwright + 真实模型联调验证 |

---

## 详细执行清单

### Phase A：能力中心统一子专家与专家团绑定
1. **契约扩展**：
   - `experiments/harness-lab/src/contracts/capabilities.ts`：`ExpertRevision` 升 `schemaVersion: 3` 支持可选 `delegateExperts?: ExpertRef[]`、`maxTurns?: number`；
   - `experiments/harness-lab/src/contracts/capability-management.ts`：`ExpertDraftContent` 新增 `modes`、`delegateExperts`、`maxTurns`；
   - `experiments/harness-lab/src/contracts/index.ts`：扩展 `SubagentSummary`（`phase: 'queued'`、`artifacts`、`resultTruncated`、`expertId`、`revisionId`）、`SubagentArtifactRef` 与 `ComposerSelection.agents`。
2. **内置子专家收编与存储迁移**：
   - `experiments/harness-lab/src/capabilities/service.ts`：`registerBuiltins()` 正式注册内置 `role-analyst`、`role-reviewer`（`source: 'builtin', system: true, modes: ['delegated']`），扩展 `listDelegatable(seatId)` 查询；
   - `experiments/harness-lab/src/capabilities/management.ts`：草稿支持编辑 `modes` / `delegateExperts` / `maxTurns`，实现 Tier 4 禁区校验、自引用校验、版本固化与 `ExpertImpact.dependentExperts` 统计；
   - `experiments/harness-lab/src/capabilities/catalog.ts`：补充工具分组与子专家适用元数据；
   - `experiments/harness-lab/src/server/capability-management-routes.ts` & `src/server/app.ts`：透出子专家目录与草稿/详情新字段，新增会话级 `GET /api/sessions/:id/delegatable-agents`。
3. **验证门禁**：新增/更新 `tests/capabilities.test.ts`、`tests/capability-management-api.test.ts`、`tests/capability-management-security.test.ts`。

### Phase B：沙盒执行隔离加固、4 档工具策略与候选产物
1. **容器取消解耦与 `SubagentSandboxScope`**：
   - `experiments/harness-lab/src/execution/docker.ts`：拆分父请求级 `scope.signal` 与单次 `exec`/`helper` 调用级 `signal`；单次调用取消或超时仅终止该次 `docker exec` 进程树而不销毁父容器；将 `--tmpfs /tmp` 上限调整为可配默认 512 MiB；
   - 新增 `experiments/harness-lab/src/execution/subagent-scope.ts`：定义 `SubagentSandboxScope` 接口及首期 `SharedRequestSandboxScope` 实现（写路径锁死 `/tmp/subagents/<subagentId>/`，禁止修改/删除 `/workspace`）。
2. **工具策略与执行模式加固**：
   - 新增 `experiments/harness-lab/src/pi/subagent-policy.ts`：集中声明 `ALL_SUBAGENT_DISALLOWED_TOOLS`、Tier 1/2/3 白名单、权限交集计算公式，以及工具 `executionMode`（`parallel` vs `sequential`）声明表；
   - 核查并补全全量工具文件的 `executionMode: 'sequential'`（`file-tools.ts`、`annotation-tools.ts`、`spatial-tools.ts`、`task-resource-tools.ts`、`mcp-tools.ts`、`collaboration-tools.ts`、`command-tools.ts`、`authoring-tools.ts`、`interactions.ts`）；
   - `experiments/harness-lab/src/execution/command-policy.ts`：增加子 Agent 专用 `/workspace` 防写/防删拦截规则（仅放行 `allow` 级安全命令）。
3. **双通道产物存储与晋升工具**：
   - 新增 `experiments/harness-lab/src/pi/subagent-artifacts.ts`：子产物持久化（`file-storage/<workspaceId>/subagent-artifacts/<requestId>/<subagentId>/` + SHA-256 校验 + 大小/数量限额）、`subagent_artifact_save`（子工具）与 `subagent_artifact_promote`（主工具）；
   - `experiments/harness-lab/src/server/file-routes.ts`：新增鉴权只读预览/下载路由 `GET /api/sessions/:sessionId/subagents/:subagentId/artifacts/:artifactId`。
4. **验证门禁**：新增沙盒单 `exec` 取消、子目录写越界拦截、Tier 2/3/4 权限裁剪与产物提取/晋升单元测试。

### Phase C：`SubagentRuntime` 并行调度与历史审计 v2/v9
1. **拆离并发运行时**：
   - 新增 `experiments/harness-lab/src/pi/subagent-runtime.ts`：封装信号量并发池（默认 4）、总委派上限（默认 12）、`maxDepth = 1` + `ancestorRoles` 防环、`maxTurns`（默认 20）计数熔断、单子超时、部分失败隔离、正文超 16 KiB 自动落盘引回、结构化 `context`/`files`/`skillId` 校验与注入；
   - `experiments/harness-lab/src/pi/lab.ts`：接入 `SubagentRuntime`，将 `session.agent.toolExecution` 切换为 `'parallel'`，`active.toolStartedAt` 改为 `Map`，`activateSkill` 加并发去重锁，接入能力中心解析可委派目录（通用助手 / 专家团 / 旧专家兼容），完善专家试用（`trial`）对新委派工具的合成适配。
2. **历史与输入契约升级**：
   - `experiments/harness-lab/src/pi/subagent-history.ts`：新增 `berserk.subagent-start.v2` 与 `berserk.subagent-result.v2` 解码与**并行交错落盘校验**，完整保留 `v1` 向后兼容；
   - `experiments/harness-lab/src/pi/composer-input.ts`：新增 `berserk.composer-input.v9` 支持 `agents?: AgentInfo[]` 多选结构化绑定与提示词生成，保留 `v1~v8` 精确字节校验；
   - `experiments/harness-lab/src/pi/history-evidence.ts` & `lab.ts#validateChildren`：支持校验子会话 Tier 2/3 工具证据与子产物 SHA-256 完整性。
3. **验证门禁**：编写并行扇出、并发排队、混合工具自动降级串行、部分失败不连坐、整轮级联取消、以及 v1 历史文件重启回放兼容性测试。

### Phase D：桌面前端交互与能力中心管理 UI
1. **输入区 U1 + `@专家名` 补全**：
   - `experiments/harness-lab/src/web/useComposerSelections.ts`：支持 `agents: AgentInfo[]`（0~N 多选）及草稿持久化/恢复；
   - 聊天输入组件：新增 `@` 触发浮层补全（支持键盘 ↑/↓/Enter/Esc，不误触邮箱文本），与工具栏多选下拉共享数据源与选中态；无可用子专家时自动隐藏入口。
2. **并行子任务组与候选产物 UI**：
   - `experiments/harness-lab/src/web/SubagentCard.tsx` & `processGroups.ts`：同一轮并行子任务聚合为并行进度组，补充 `排队中` 状态文案，卡片展开区展示候选产物清单及只读预览/下载入口。
3. **能力中心管理 UI**：
   - 专家列表展示内置子专家与模式徽标；
   - 专家编辑表单新增运行模式多选、`delegateExperts` 专家团成员选择、Tier 1~4 工具提示与可选 `maxTurns`；停用/封禁弹窗展示 `dependentExperts` 影响提示。
4. **验证门禁**：桌面浏览器 Playwright 端到端测试（含标准宽屏、三栏分屏与窄面板，不测手机端）。

### Phase E：全量检查、真实联调与 Spec 沉淀
1. 运行完整静态与自动化检查：
   ```bash
   cd experiments/harness-lab
   npm run typecheck
   npm run lint
   npm test
   npx playwright test
   ```
2. 执行真实模型并行委派联调验证（如更新或新增 `scripts/probe-subagent.ts` 并行/专家团/Tier 3 解析探针），核实真实并发耗时、产物晋升与重启恢复。
3. 更新 `.trellis/spec/backend/harness-lab.md`、`.trellis/spec/backend/capabilities-r2.md`、`.trellis/spec/backend/conversation-references.md` 与 `.trellis/spec/frontend/harness-lab.md`，回写最新契约。

---

## 回滚与风险控制策略
- 每个阶段（Phase A~D）均可独立提交并保持测试全绿；
- 所有新增历史记录均使用新版本号（`v2`/`v9`/`schemaVersion: 3`），不破坏任何现有生产会话与专家数据库记录；
- 若上线后需临时收敛并发行为，可通过服务端配置将 `maxConcurrentSubagents` 设为 `1` 快速退回串行调度，无需回滚代码结构。
