# 实施与验证清单

- [x] 对照 R4 规范确认 HTTP 首次信任、地址变更、两种策略和专家名称边界，补充受控回归用例。梳理 session-service.ts 的提交、专家解析及重试时序，确认预检点早于所有 MCP 出站路径。
- [x] 更新 contracts/connectors.ts、connector-routes.ts、connectors/{validation,service,network,network-approval}.ts。验证旧修订摘要、凭证绑定、已有空名单和旧库迁移。保留固定端点与逐次审批。
- [x] 接入账号确认和网页重试，覆盖缓存与多连接。完善 ConnectorLibrary.tsx 管理员风险说明、模式单选、批量勾选、禁用名单和切换预览。检查桌面三栏与窄面板。
- [x] 统一 session-service.ts、pi/mcp-tools.ts、ConnectorService.exposedTools 和 prepareIntent 的策略校验。检查首次无缓存、旧空名单、当前身份热缓存、不同账号并发、禁用项消失后重现和发现失败。
- [x] 用受控 MCP 在两轮之间新增工具并更换同名工具 Schema，全程无管理员刷新。分别断言普通用户与专家看到的名称和参数、意图摘要、调用次数及组织修订不变。模拟审批中发现摘要变化，确认旧批准不能发送。
- [x] 补齐 A1–A4 自动化回归，更新 R4 规范与管理员使用说明。测试桩仅用虚拟凭证，按请求阶段记录请求数量，不记录请求头值。
- [x] 在 apps/axon 安装仓库锁定依赖后运行以下检查。生产回退演练不在本次本地验证范围。

```sh
npm run typecheck
npm run lint
npm test -- tests/connectors-network.test.ts tests/connectors-api.test.ts tests/connectors-store.test.ts tests/connectors-legacy.test.ts tests/pi/mcp-runtime.test.ts
npm run test:e2e -- tests/e2e/connectors.spec.ts
```

## 本地实施记录

- 连接器管理界面显式提交自动策略。旧客户端未带策略的修订保留原语义，不能覆盖已指定策略的新修订。
- 首次信任使用账号与连接器联合主键，确认时核对当前修订。地址或认证变动时在同一事务删除旧信任并撤销凭证，切回旧配置也需要重新确认。
- 自动模式使用本轮实时目录。多个隐式候选中有自动模式时，通用助手引导用户从输入区选择，避免向多个服务发送发现请求。明确选取管理技能时不隐式发现，保留显式引用能力。
- 类型检查、构建、依赖边界检查通过。Lint 无错误，InteractionCard.tsx 两条既有警告。Vitest 2477 通过、7 跳过。连接器桌面 Playwright 覆盖 1060 与 1440 宽度、账号信任及取消恢复、策略切换、版本冲突及一次性工具审批。使用本机受控 MCP，未连接生产服务。
- 扩展回归中，authoring.spec.ts:204 读取上一轮上传的交接步骤文件失败，同一失败在原始 main e0fa92b 复现。references.spec.ts:179 的 375px 用例未通过，不在桌面交付范围内。未改动这些测试以规避失败。
