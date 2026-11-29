# PRD：多平台上下文组装统一收敛为 D1+（GitHub Issue #4）

**关联 Issue：** [GitHub Issue #4：评估并收敛 DeepSeek 额外指令提醒，统一多平台上下文组装约定](https://github.com/pulpcode/berserk/issues/4)
**实证依据：** `exp/context-assembly-eval` 分支两批共 471 次真实模型请求（8 策略全空间对照、`D1+` 23/23 严格机检 100% 通过、S8 抗提示注入 4/4、DeepSeek `high` 思考模式 5/5）。
**分支与基线：** 基于 `main` (`3a991e8`) 创建 `feat/context-assembly-d1plus`（独立 worktree `/Users/lau/workspace/berserk-context-assembly-d1plus`）。

## 目标与范围

1. **全平台统一采用 `D1+` 上下文组装机制**：
   - 顶部 `systemPrompt` 持续通过 `agentsFilesOverride` 同步加载通用与工作区指令（保障重启与自动压缩后的天然权威）；
   - 会话首轮与未变更回合尾部零注入（不增加冗余 token，最大化前缀缓存命中）；
   - 仅在检测到同会话 `AGENTS.md` hash/正文相对上一轮 `berserk.request-resources.v1` 发生更新或清空，或本轮刚执行 `instructions_update` 工具后的同轮续轮时，于 Pi 协议编码前的 `Context` 副本最新 `UserMessage` 附加一次瞬态协议无关的 `<system-reminder>` 文本块；
   - 不落盘至原生 `SessionManager` JSONL，不篡改持久化用户原文，不附加至 `tool_result`，不注入 compaction 摘要流。
2. **彻底清除传输层分层污染**：
   - 移除 `controlledStream` 的 `reminder` 参数与 `onPayload` 中扫描最终 wire `messages` 硬插 `role: 'system'` 的代码；
   - 移除 `lab.ts` 中基于 `isVerifiedDeepSeekModel` 的 `<host_request_instructions>` 特殊路径。
3. **收窄 `providerPayload` 旧思考兜底**：
   - 将 `model-runtime.ts` 中 `providerPayload` 的 `config.provider.toLowerCase() === 'deepseek'` 兜底收窄至 `isVerifiedDeepSeekModel(config)`，避免误伤非白名单的第三方兼容网关。
4. **更新后端规范与完整回归校验**：
   - 同步更新 `.trellis/spec/backend/model-thinking.md`、`harness-lab.md` 与 `docs/mvp/model-provider-integration.md`；
   - 通过 `npm run typecheck`、`npm run lint`、`npm run build` 及全量受影响/核心 Vitest 回归测试。
