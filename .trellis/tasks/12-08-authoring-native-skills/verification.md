# 管理 Skill 原生接入验收记录

分支 `feat/authoring-native-skills`，实施前提交 `f08b89d`。以下命令在目标 worktree 的 `experiments/harness-lab` 目录运行，Git 差异检查在 worktree 根目录运行。

## 实现与审查入口

- `pi/lab.ts` 集中判断账号、私密空间归属、工作项、执行环境和专家绑定。管理方法异步加载前后、原生读取、提案及事务保存均有实时授权检查。受限专家、只读子 Agent、后台、服务和试用共用原有隔离机制。
- 原生快照同时列出两个管理方法。常规资源、工作区文件、沙箱、下载、问答与五个草稿工具共存，各工具继续遵守原有准入规则。自由轮次可以跨类型创作，带目标的修改在本轮检查目标及基线。
- R2 单专家和固定修订专家团共用原草稿与发布服务。已有但尚不可委派的成员可保存为草稿并产生提醒。发布时仍须校验可用修订并固定成员。内置方法包可只读查看。
- 桌面创作入口支持兼任管理员的业务席位。从能力中心进入或手选管理方法后首次发送，在原有建会话请求中指定 `generalAssistant: true`，避免私密空间的受限默认专家接管创作。既有会话保持原绑定。
- 草稿更新确认卡展示签名提案上的名称、字段与文件行级差异、专家团和连接器。待确认时从管理员目录补充展示名称；实际保存与重放仍校验原始 ID、修订、摘要与批准记录。

## 历史兼容

| 情形 | 提案 | 原生交互 |
| --- | --- | --- |
| 既有普通草稿 | v1 | v1 |
| 既有连接器候选 | v2 | v3 |
| 专家候选或基线含 modes、maxTurns 或 delegateExperts | v3 | v4 |
| 基线有连接器，候选同时移除 connectorRequirements 与内容 schemaVersion，双方均无委派字段 | v3 | v4 |

最后一项采用本次明确确认的窄例外。MCP 的交互 v2、旧提案和交互、composer-input v1–v9、request-resources schema1–3 继续使用原语义。v4 需要私密任务资源、通用助手绑定和同轮交互清单，校验请求、账号、席位、参数、提案摘要及真实结果。没有数据库迁移。

## 验证

| 命令 | 实际结果 |
| --- | --- |
| `npm ci --offline --no-audit --no-fund` | 从锁文件安装 worktree 依赖 |
| `npm run typecheck` | 退出 0 |
| `npm run lint` | 退出 0，0 个错误，InteractionCard 的两条既有 React ref 清理警告 |
| `node scripts/check-boundaries.mjs` | 退出 0，Pi 与浏览器依赖边界通过 |
| `npm run build` | 退出 0，Vite 提示部分分块超过默认 500 kB 预警线 |
| `LAB_TEST_LOCKED_DOCKER=1 npm test -- --maxWorkers=3` | 235 个文件，2314 项通过，含五个真实 Docker 测试，零跳过 |
| `LAB_TEST_LOCKED_DOCKER=1 npm test -- --maxWorkers=4` | 最终交付快照再跑 235 个文件，2314 项通过，零跳过，166.92 秒 |
| `npm test -- tests/admin-personal-runtime.test.ts tests/authoring-desktop.test.ts tests/authoring-storage.test.ts tests/connectors-experts.test.ts tests/pi/authoring-history.test.ts tests/pi/authoring.test.ts tests/pi/management-skills.test.ts tests/pi/mcp-runtime.test.ts tests/pi/transport.test.ts tests/model-config.test.ts --maxWorkers=2` | 10 个文件，84 项通过 |
| `AXON_E2E_PORT=5193 npm run test:e2e -- tests/e2e/authoring.spec.ts tests/e2e/skills.spec.ts tests/e2e/administrator.spec.ts tests/e2e/capability-management.spec.ts --workers=1 --output=/private/tmp/axon-native-delivery-desktop` | 4 份 spec，31 项通过，包含 1060 / 1440 桌面场景 |
| `git diff --check` | 退出 0 |

### 首轮失败与复测

- 首轮全量 Vitest 在实现期间启动，记录了管理技能与 MCP 的旧互斥断言、两处尚未装入完整守卫的用例，以及模型容量边界和传输计时夹具失败。最终单独验证了 MCP 共存、新 v4 证据、服务隔离，并全量复跑。
- 模型配置旧正例将输出与上下文容量设为相同值，与现有严格小于规则冲突。正例调整为上限减一，新增相等时拒绝的断言。传输测试从首次 HTTP 请求开始推进虚拟时钟。两项仅改测试。
- 浏览器回归发现会话标题与首条消息重复匹配，正向断言限定到对话内容区。手动新建技能时延后一帧聚焦名称会抢走简介输入，打开表单时立即聚焦后重跑。迭代期间也出现过登录等待超时与确认卡重复文本定位，两者均以最终套件结果验收。

### 验证边界

- 桌面用例覆盖 1060 和 1440。创作流程使用真实应用、授权、Pi 工具循环、上传和保存；模型传输使用测试替身，创作附件浏览器用例使用受控 Docker runner。未使用线上模型或生产数据，也未进行人工业务验收。
- 严格资源记录最多容纳 256 个 Skill，包括两个管理方法；超限在写入资源记录前返回错误。composer v8 对显式管理方法与子专家、地图／态势引用的组合有限制，前端提示分轮操作。
- 此次桌面回归运行上述四份相关 spec。全量 Vitest 另含锁定镜像的真实沙箱执行与产物测试。

## 修改文件

以下为相对该 worktree 根目录的完整文件清单。

```text
.trellis/spec/backend/authoring-r3a.md
.trellis/spec/backend/capabilities-r2.md
.trellis/tasks/12-08-authoring-native-skills/verification.md
experiments/harness-lab/fixtures/skills/expert-manager/SKILL.md
experiments/harness-lab/fixtures/skills/skill-creator/SKILL.md
experiments/harness-lab/package-lock.json
experiments/harness-lab/package.json
experiments/harness-lab/src/authoring/integrity.ts
experiments/harness-lab/src/authoring/method-files.ts
experiments/harness-lab/src/authoring/service.ts
experiments/harness-lab/src/capabilities/management.ts
experiments/harness-lab/src/contracts/authoring.ts
experiments/harness-lab/src/contracts/capabilities.ts
experiments/harness-lab/src/contracts/interactions.ts
experiments/harness-lab/src/contracts/skills.ts
experiments/harness-lab/src/pi/authoring-history.ts
experiments/harness-lab/src/pi/authoring-tools.ts
experiments/harness-lab/src/pi/history-evidence.ts
experiments/harness-lab/src/pi/interactions.ts
experiments/harness-lab/src/pi/lab.ts
experiments/harness-lab/src/pi/resource-tools.ts
experiments/harness-lab/src/pi/skill-trials.ts
experiments/harness-lab/src/pi/subagent-runtime.ts
experiments/harness-lab/src/server/app.ts
experiments/harness-lab/src/server/capability-management-routes.ts
experiments/harness-lab/src/server/skill-routes.ts
experiments/harness-lab/src/web/AuthoringConfirmationDetails.tsx
experiments/harness-lab/src/web/CapabilityCenter.tsx
experiments/harness-lab/src/web/CapabilityManagement.tsx
experiments/harness-lab/src/web/ComposerReferences.tsx
experiments/harness-lab/src/web/InteractionCard.tsx
experiments/harness-lab/src/web/SkillLibrary.tsx
experiments/harness-lab/src/web/capabilities.css
experiments/harness-lab/src/web/main.tsx
experiments/harness-lab/src/web/useChat.ts
experiments/harness-lab/src/web/useComposerSelections.ts
experiments/harness-lab/tests/admin-personal-runtime.test.ts
experiments/harness-lab/tests/authoring-desktop.test.ts
experiments/harness-lab/tests/authoring-storage.test.ts
experiments/harness-lab/tests/connectors-experts.test.ts
experiments/harness-lab/tests/e2e/administrator.spec.ts
experiments/harness-lab/tests/e2e/authoring.spec.ts
experiments/harness-lab/tests/e2e/skills.spec.ts
experiments/harness-lab/tests/model-config.test.ts
experiments/harness-lab/tests/pi/authoring-history.test.ts
experiments/harness-lab/tests/pi/authoring.test.ts
experiments/harness-lab/tests/pi/management-skills.test.ts
experiments/harness-lab/tests/pi/mcp-runtime.test.ts
experiments/harness-lab/tests/pi/transport.test.ts
```
