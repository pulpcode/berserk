# Phase 1～3 架构审阅交付

日期：2026-12-12（Asia/Singapore）
分支：`feat/approval-modes-and-sandbox-network`
状态：本批次完成，停在 Phase 3 等待架构审阅；未实施 Phase 4/5，未执行 git commit。

## 变更摘要与设计落点

- **契约与回放**：审批模式、来源、确认 payload、会话授权与拒绝反馈共享契约；统一四种 axon v1 记录。一次 bash 支持前置确认与多条 network 确认，按原生结果推导执行；保留 MCP admission、参数摘要、创作回执及问答/授权隔离校验。
- **审批引擎**：GuardedTool、五层漏斗、可替换 ApprovalReviewer、FIFO 交互队列、会话信任缓存。plan 在业务预准备前阻断；拒绝/取消清理预准备资源。脚本信任绑定命令、路径及 SHA-256，内容变化重新确认。
- **执行安全**：axon-bash-v3 保守解析、目录跟踪、Here-Doc、参数语义和写目标；workspace-paths 统一硬拒绝与敏感路径分类。ReadFileState 绑定实际读取字节，已有文件须完整读取，变更哈希不匹配拒绝覆盖。
- **领域与会话接入**：交接、模拟指令、能力创作、MCP、地图、文件及子专家产物工具声明特征；业务一次性令牌在模块闭包内消费。SessionService 移除旧业务批准 Map，通过公开 Pi hooks 接入，无内核改造或宿主调度屏障。
- **模式与子专家**：新增审批模式 API、瞬态 plan 提醒；前台子专家共享引擎与队列，父会话快照/SSE/响应投影保留真实子会话原生证据，支持重复响应及重启回放；后台 ask 返回可恢复工具错误。
- **编译适配**：InteractionCard、探针及测试夹具读取新 payload；前端新增交互控件和联网代理仍留在后续阶段。

## 类型检查

`npm --prefix apps/axon run typecheck`：通过，退出码 0。
详见 [日志](validation/phase-1-3-typecheck.log)。

## Lint 与依赖边界

`npm --prefix apps/axon run lint`：通过，退出码 0；Pi/Web 边界检查通过。
保留 InteractionCard 既有的两条 react-hooks/exhaustive-deps warning；无 lint error。
依赖版本、锁文件及边界检查脚本未修改。
详见 [日志](validation/phase-1-3-lint.log)。

## Vitest 回归

```sh
npm --prefix apps/axon test -- tests/pi tests/execution tests/web tests/commands.test.ts --maxWorkers=2
```

89 个测试文件通过，1 个条件性文件跳过；1107 项测试通过，5 项条件性测试跳过，退出码 0。
包含指定 command-policy、workspace-paths、read-file-state、interactions、collaboration、mcp-runtime、capability-lab，以及新增 approval-engine/approval-runtime、文件工厂与其余 Pi/执行/Web 投影回归。
五个跳过项均为原有 `LAB_TEST_LOCKED_DOCKER=1` 才启用的真实镜像测试；本轮不构成真实 Docker 物理验收。需要本地 HTTP 监听的集成测试在允许回环监听的环境执行。
详见 [日志](validation/phase-1-3-vitest.log)。

`git diff --check`：通过。未运行 Phase 5 浏览器端到端验收。

## 变更文件清单

- `apps/axon/scripts/probe-agent-framework.ts`
- `apps/axon/scripts/probe-authoring-r3a.ts`
- `apps/axon/scripts/probe-background.ts`
- `apps/axon/scripts/probe-connectors-r4.ts`
- `apps/axon/scripts/probe-handoff.ts`
- `apps/axon/scripts/probe-hitl.ts`
- `apps/axon/scripts/probe-skills-r3.ts`
- `apps/axon/src/contracts/index.ts`
- `apps/axon/src/contracts/interactions.ts`
- `apps/axon/src/execution/command-policy.ts`
- `apps/axon/src/execution/docker.ts`
- `apps/axon/src/execution/subagent-scope.ts`
- `apps/axon/src/execution/workspace-paths.ts`
- `apps/axon/src/pi/approval-engine.ts`
- `apps/axon/src/pi/authoring-tools.ts`
- `apps/axon/src/pi/collaboration-tools.ts`
- `apps/axon/src/pi/command-tools.ts`
- `apps/axon/src/pi/file-tools.ts`
- `apps/axon/src/pi/guarded-tools.ts`
- `apps/axon/src/pi/history-evidence.ts`
- `apps/axon/src/pi/interactions.ts`
- `apps/axon/src/pi/map-tools.ts`
- `apps/axon/src/pi/mcp-history.ts`
- `apps/axon/src/pi/mcp-tools.ts`
- `apps/axon/src/pi/read-file-state.ts`
- `apps/axon/src/pi/resource-tools.ts`
- `apps/axon/src/pi/subagent-artifacts.ts`
- `apps/axon/src/pi/subagent-file-tools.ts`
- `apps/axon/src/pi/work-activity.ts`
- `apps/axon/src/server/app.ts`
- `apps/axon/src/session/session-service.ts`
- `apps/axon/src/web/InteractionCard.tsx`
- `apps/axon/tests/background/processing-text.test.ts`
- `apps/axon/tests/commands.test.ts`
- `apps/axon/tests/e2e/chat-fixture.ts`
- `apps/axon/tests/e2e/chat.spec.ts`
- `apps/axon/tests/e2e/files.spec.ts`
- `apps/axon/tests/e2e/hitl.spec.ts`
- `apps/axon/tests/e2e/recovery.spec.ts`
- `apps/axon/tests/execution/command-policy.test.ts`
- `apps/axon/tests/execution/subagent-scope.test.ts`
- `apps/axon/tests/execution/workspace-paths.test.ts`
- `apps/axon/tests/live-turn.test.ts`
- `apps/axon/tests/pi/approval-engine.test.ts`
- `apps/axon/tests/pi/approval-runtime.test.ts`
- `apps/axon/tests/pi/authoring-history.test.ts`
- `apps/axon/tests/pi/authoring.test.ts`
- `apps/axon/tests/pi/background-runner.test.ts`
- `apps/axon/tests/pi/capability-trials.test.ts`
- `apps/axon/tests/pi/chat-projection.test.ts`
- `apps/axon/tests/pi/collaboration.test.ts`
- `apps/axon/tests/pi/file-integration-review.test.ts`
- `apps/axon/tests/pi/file-tools.test.ts`
- `apps/axon/tests/pi/fixtures/handoff-crash.ts`
- `apps/axon/tests/pi/interactions.test.ts`
- `apps/axon/tests/pi/mcp-runtime.test.ts`
- `apps/axon/tests/pi/prompt-suggestion.test.ts`
- `apps/axon/tests/pi/read-file-state.test.ts`
- `apps/axon/tests/pi/result-dataset.test.ts`
- `apps/axon/tests/pi/skill-packages.test.ts`
- `apps/axon/tests/probe-agent-framework.test.ts`
- `apps/axon/tests/scenario-run-isolation-integration.test.ts`
- `apps/axon/tests/web/chat-transcript.test.ts`
- `apps/axon/tests/web/composer-interaction.test.ts`
- `apps/axon/tests/web/mcp-presentation.test.ts`
- `apps/axon/tests/web/observe-turn.test.ts`
- `apps/axon/tests/web/process-groups.test.ts`
- `apps/axon/tests/web/prompt-suggestion.test.ts`
- `apps/axon/tests/web/turn-checkpoint.test.ts`
