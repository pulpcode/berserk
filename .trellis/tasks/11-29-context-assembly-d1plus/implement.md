# 执行清单：D1+ 主业务收敛（Issue #4）

- [x] 从 `main` (`3a991e8`) 切出独立分支 `feat/context-assembly-d1plus` 与 worktree `/Users/lau/workspace/berserk-context-assembly-d1plus`。
- [x] 新增 `experiments/harness-lab/src/pi/instruction-reminder.ts`（生产级 D1+ 变更检测、同轮写入锁定与瞬态 `Context` 注入纯函数）。
- [x] 清理 `experiments/harness-lab/src/pi/controlled-stream.ts`（移除 `reminder` 参数与 `onPayload` wire `messages` 插队）。
- [x] 收窄 `experiments/harness-lab/src/pi/model-runtime.ts` 的 `providerPayload` 兜底至 `isVerifiedDeepSeekModel(config)`。
- [x] 更新 `experiments/harness-lab/src/pi/lab.ts` 全平台统一接入 D1+，移除 `<host_request_instructions>` 特判。
- [x] 升级受影响测试套件（`provider-payload.test.ts`、`multi-provider-context.test.ts`、`model-thinking.test.ts`、`model-permits.test.ts`、`probe-map-query-scope.test.ts`）。
- [x] 更新后端规范与设计文档（`.trellis/spec/backend/model-thinking.md`、`harness-lab.md`、`docs/mvp/model-provider-integration.md`）。
- [x] 运行 `npm run typecheck`、`npm run lint`、`npm run build` 及全量 `tests/pi/` + `tests/probe-map-query-scope.test.ts` 回归验证：
  - `npm run typecheck`: 0 errors
  - `npm run lint`: 0 errors（Pi/browser 边界检查通过）
  - `npm run build`: 通过
  - 60 个测试文件：59/60 通过（仅既有基线 `tests/pi/transport.test.ts` 在 Node v24.22.3 + fake timer 下存在与 `main` 一致的 `heartbeats=true` 既有失败，已在基线分支交叉复现确认与本改动无关；全部受影响的 8 套测试 `provider-payload`、`multi-provider-context`、`model-settings`、`model-thinking`、`model-permits`、`probe-map-query-scope`、`compaction`、`resource-preflight` 100% 全绿）。
