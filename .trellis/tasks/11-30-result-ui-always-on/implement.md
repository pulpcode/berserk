# 实施计划

## 执行步骤

1. **配置层清理与兼容**
   - 修改 `experiments/harness-lab/src/server/config.ts`：移除 `resultUiEnabled` 及严格布尔校验，将 `LAB_RESULT_UI_ENABLED` 纳入废弃配置告警忽略列表。
   - 修改 `experiments/harness-lab/.env.example`：移除过时的 `LAB_RESULT_UI_ENABLED` 配置行与注释。

2. **提示词模块化重构与 `lab.ts` 接入**
   - 新增 `experiments/harness-lab/src/presentation/result-ui-instructions.ts` 并精简整理 `resource-ui.ts`、`dataset-ui.ts`，保留完整可执行围栏示例。
   - 修改 `experiments/harness-lab/src/pi/lab.ts`：移除 `config.resultUiEnabled` 分支和关闭态提示词，改用 `buildResultUiInstructions`，统一工具准入条件，对齐资源查询正文答复口径。

3. **测试更新与补充**
   - `experiments/harness-lab/tests/model-config.test.ts`：验证残留 `LAB_RESULT_UI_ENABLED` 告警忽略且不报错。
   - `experiments/harness-lab/tests/result-ui-stream.test.ts`：验证去重组合后的指引文本、触发边界与示例围栏解析。
   - `experiments/harness-lab/tests/pi/result-dataset.test.ts`：移除 `resultUiEnabled` 传参，改为验证默认启用、非前台/无权限不捕获、不同能力组合的系统提示词注入结果及重启恢复。
   - `experiments/harness-lab/tests/e2e/result-ui.spec.ts`、`result-dataset.spec.ts`、`resource-result-details.spec.ts`：移除 `resultUiEnabled` 配置与关闭态提示断言，保留重启恢复与撤权回归。

4. **规范同步**
   - 更新 `.trellis/spec/frontend/chat-result-ui.md`，同步默认启用契约与 `bash` 数据集通道架构边界/演进触发线。

5. **质量验证**
   - 在 `experiments/harness-lab` 运行：
     - `npm run typecheck`
     - `npm run lint`
     - 相关 Vitest：`tests/model-config.test.ts`、`tests/result-ui-stream.test.ts`、`tests/web/result-ui-markdown.test.ts`、`tests/web/result-dataset-chart.test.ts`、`tests/pi/result-dataset.test.ts`、`tests/pi/map-skill.test.ts`、`tests/pi/task-resource.test.ts`
     - `npm run build`
     - 桌面端 Playwright E2E：`tests/e2e/result-ui.spec.ts`、`tests/e2e/result-dataset.spec.ts`、`tests/e2e/resource-result-details.spec.ts`

## 验证记录

2026-11-30 在独立 worktree（`/Users/lau/workspace/berserk-result-ui-always-on`，分支 `feat/result-ui-always-on`，基于 `main` `539cd09`）完成验证：

- `npm run typecheck`：通过（0 errors）。
- `npm run lint`（ESLint + `scripts/check-boundaries.mjs`）：通过（0 errors；保留 `InteractionCard.tsx` 既有 2 条 ref cleanup warning）。
- Vitest 相关测试（7 文件，66 项）：
  - `tests/web/result-ui-markdown.test.ts`（2/2 通过）
  - `tests/result-ui-stream.test.ts`（23/23 通过，含新增组合指引去重与触发边界断言）
  - `tests/web/result-dataset-chart.test.ts`（11/11 通过）
  - `tests/pi/result-dataset.test.ts`（6/6 通过，含默认启用、后台不捕获、重启恢复与撤权断言）
  - `tests/pi/map-skill.test.ts`（7/7 通过）
  - `tests/pi/task-resource.test.ts`（11/11 通过）
  - `tests/model-config.test.ts`（5/6 通过；新增旧 `LAB_RESULT_UI_ENABLED` 告警忽略用例通过；既有 `validates small-window parameters without requiring output <= reserve` 为 `main` 基线已有失败，未改动）
- `npm run build`：通过（3.38s，前端 `ResultUiBlock` 与图表 chunk 保持按需拆分）。
- Playwright 桌面端 E2E（3/3 通过，14.2s）：
  - `tests/e2e/result-ui.spec.ts`
  - `tests/e2e/result-dataset.spec.ts`
  - `tests/e2e/resource-result-details.spec.ts`

