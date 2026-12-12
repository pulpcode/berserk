# Phase 1~3 审计修复与 Phase 4~5 完成摘要

## 1. Phase 1~3 架构审阅修复（5 项）

1. **工作区与激活技能包内 Python / Node 脚本在 `auto` 模式免审放行**
   - 在 [command-policy.ts](../../../apps/axon/src/execution/command-policy.ts) 将 `python*` / `node` / `nodejs` 非 flag 脚本文件执行与 shell 脚本（`sh` / `bash`）拆离：当前工作区与当前请求已激活 `/skills/**` 下的脚本文件在 `auto` 模式归入 `allow`（`isReadOnly: false` → `R1_WORKSPACE_WRITE`），内联代码（`-c` / `-e`）、敏感路径（`ask_immune`）与 shell 脚本仍保持 `ask`，跨子专家私有目录（`.axon-subagents/**`）保持硬拒绝。
2. **文件写入前置校验与尾换行精确行数**
   - 在 [file-tools.ts](../../../apps/axon/src/pi/file-tools.ts) 增加 `countTextLines`（去除单次尾换行后再计行），避免带尾换行文件按精确总行数 `limit` 读取被误判为 `partial`；在 `write` / `edit` 的 `checkPermissions` 中提前执行 `readState.assertWritable`（未读或哈希漂移直接返回 `recoverable_error`，不弹无效审批卡），同时保留审批后 `writeFile` 内的二次 TOCTOU 复核；`bash` 会话信任键按 `[cwd, command]` 归一化（排除 `timeout`）并写回 `payload.sessionKey`。
3. **会话审批模式切换准入防线与 O(1) Turn 增量快照**
   - 在 [session-service.ts](../../../apps/axon/src/session/session-service.ts) 对齐 `selectApprovalMode` 与 `selectModel` 的全套准入防线（`requestGuard`、`settingsUpdating`、`record.active || isSessionReserved`、`record.warning`、`workspaces.acquireWrite` `try/finally`、幂等跳过重复落盘），并在 `RecordState` 缓存 `approvalMode`，保证 `turnState`（`scope: 'turn'`）保持零 `getBranch()` 扫描；在 [approval-engine.ts](../../../apps/axon/src/pi/approval-engine.ts) 对损坏的 `axon.approval-mode.v1` 记录抛出 `stateError()`。
4. **子专家冒泡等待期间的父会话相位与插话门禁**
   - 在 [session-service.ts](../../../apps/axon/src/session/session-service.ts) 通过 `waitingInteraction(active)` 聚合根会话与 `approvalChildren` 的待决交互，锁定父会话 `MessageIntake`（禁止 `steer` 插话绕过待决确认），向 `requestState` / `activity()` / `LiveTurn` 同步投影 `waiting_confirmation`，并在 `validateChildren` 递归传入根会话标识以覆盖二级嵌套子专家重启恢复投影。
5. **原生历史回放闭合校验**
   - 在 [interactions.ts](../../../apps/axon/src/pi/interactions.ts) 拒绝 `toolResult` 返回后迟到追加的策略或交互记录，并按 `toolCallId` FIFO 队列严格配对单次 `bash` 调用期间的多次 `subjectKind: 'network'` 审批记录。

## 2. Phase 4：沙盒受控联网与激活技能包域名白名单

- **配置与契约**：新增 [network.ts](../../../apps/axon/src/contracts/network.ts) 与环境变量解析 [config.ts](../../../apps/axon/src/server/config.ts)（`LAB_SANDBOX_NETWORK_ENABLED` 默认 `true`、`LAB_SANDBOX_NETWORK_POLICY` 默认 `ask_unknown`、`LAB_SANDBOX_ALLOWED_DOMAINS`、`LAB_SANDBOX_BLOCKED_DOMAINS`、`LAB_SANDBOX_ALLOW_PRIVATE_TARGETS`）。
- **技能包 `SKILL.md` 网络声明**：在 [skills.ts](../../../apps/axon/src/contracts/skills.ts) 与 [package.ts](../../../apps/axon/src/skills/package.ts) 支持可选 `network.allowedDomains` frontmatter 校验（拦截 IP、内网后缀、单标签主机与非法通配符，保持未声明技能包既有 `packageDigest` 不变），并在 [session-service.ts](../../../apps/axon/src/session/session-service.ts) 仅对当前请求已激活且实时通过 `skills.assertAvailable` 复核的已发布技能包生效。
- **跨平台 `--network=none` 受控出口代理桥**：
  - 宿主侧 [sandbox-network-proxy.ts](../../../apps/axon/src/execution/sandbox-network-proxy.ts) 监听 `0600` Unix Domain Socket，绑定单次 `bash` 调用级 `execToken`，复用 `isPublicMcpAddress` 执行单次 DNS 解析与连接直连固定（防 SSRF、内网/元数据地址、高危端口与 DNS Rebinding），未知公网域名经同一 `ApprovalEngine` FIFO 队列发起 `ConfirmationPayload (type: 'network')` 审批，支持 `domain:<host>` 会话级信任及客户端断连自动取消待决审批卡。
  - 容器侧保持 `--network=none` 不变，通过 [container-proxy-bridge.py](../../../apps/axon/src/execution/container-proxy-bridge.py)（`docker exec -i` stdio 多路复用桥 + `READY` 握手）、[call-supervisor.py](../../../apps/axon/src/execution/call-supervisor.py)（临时 loopback 转发器自动注入 `AXON-TOKEN` 与 `HTTP_PROXY`/`HTTPS_PROXY`）、[docker.ts](../../../apps/axon/src/execution/docker.ts)（`RequestSandbox.exec` 在构造代理参数前显式 `await this.ensureStarted(...)`，消除首个工具直接调用 `bash` 时的懒启动竞态）及 [subagent-command.py](../../../apps/axon/src/execution/subagent-command.py)（seccomp `ArgCompare` 将 `socket` 精确收敛为 `AF_UNIX`/`AF_INET`/`AF_INET6` × `SOCK_STREAM`/`SOCK_DGRAM`，封禁 `SOCK_RAW`/`AF_NETLINK` 及 `bind/listen/accept`）兼容 Linux 与 macOS Docker Desktop/OrbStack，且无需重建锁定沙盒镜像。

## 3. Phase 5：桌面端审批模式 UI 与规范文档同步

- **桌面端交互组件**：新增 [ApprovalModePicker.tsx](../../../apps/axon/src/web/ApprovalModePicker.tsx)（`规划` / `自动审批` / `手动确认` 三档桌面浮层选择器，支持草稿会话与已有会话切换、运行中锁定与非默认态染色），升级 [InteractionCard.tsx](../../../apps/axon/src/web/InteractionCard.tsx)（子专家来源徽标、`network` 域名/协议端口详情、`allowSessionApproval` 条件展示“本次会话允许该域名/此脚本”按钮、可选拒绝修改意见输入框及历史回显），接入 [useChat.ts](../../../apps/axon/src/web/useChat.ts)、[main.tsx](../../../apps/axon/src/web/main.tsx) 与 [styles.css](../../../apps/axon/src/web/styles.css)。
- **规范文档同步**：已更新 [hitl.md](../../spec/backend/hitl.md)、[files-execution.md](../../spec/backend/files-execution.md)、[capabilities-r3.md](../../spec/backend/capabilities-r3.md) 与 [harness-lab.md](../../spec/frontend/harness-lab.md)。

## 4. 物理验证结果

- `npm --prefix apps/axon run typecheck`：通过（0 错误）。
- `npm --prefix apps/axon run lint`（含 `eslint .` 与 `scripts/check-boundaries.mjs`）：通过（0 错误，保留 `InteractionCard.tsx` 既有 2 条 React Hooks warning；Pi 与浏览器依赖边界检查通过）。
- `npm --prefix apps/axon run build`：通过（Vite 生产构建成功）。
- `git diff --check`：通过（0 空白或格式异常）。
- 本机全量 Vitest（`npm --prefix apps/axon test -- --maxWorkers=3`）：**240** 个测试文件中 **239 个文件通过（2,443 项用例通过，0 失败）**。
- **线上 Linux 宿主机锁定沙盒镜像实机验收（`LAB_TEST_LOCKED_DOCKER=1`）**：在 `Linux 5.15.0-106-generic`（Landlock ABI 1）隔离 `/tmp` 目录，针对 `release/sandbox-image.json` 锁定镜像 `ghcr.io/pulpcode/berserk-file-runtime:sha-d73ac2e0f6b76b7a5810d2fed5fd8cf1cd7747db` 实跑全部 **6 个锁定镜像测试文件（共 74 项用例，含全部 7 项 `LAB_TEST_LOCKED_DOCKER=1` 真实容器用例，0 跳过、0 失败）**：
  - `tests/execution/sandbox-network-proxy.test.ts`（7/7 通过：主会话 `--network=none` 容器内真实 Python `urllib` 经代理桥拦截 SSRF `403` + 公网域名会话级确认放行；子专家 `subagent-command.py` Landlock ABI 1 + seccomp 拦截 `bind` 与 `SOCK_RAW` 返回 `ENOSYS (38)`、激活技能 `network.allowedDomains` 免审直通、未知域名带子专家身份冒泡确认放行）。
  - `tests/execution/docker.test.ts`（13/13 通过）、`tests/execution/subagent-scope.test.ts`（35/35 通过）、`tests/pi/subagent-runtime.test.ts`（14/14 通过）、`tests/pi/skill-packages.test.ts`（4/4 通过）、`tests/pi/subagent-files-runtime.test.ts`（1/1 通过）。
  - 验证完成后已清理远端 `/tmp` 临时目录并核对无残留测试容器。
- Playwright 桌面端 E2E（`tests/e2e/hitl.spec.ts` 新增桌面三档模式切换、子专家联网审批、会话级放行与拒绝反馈用例，以及 `commands.spec.ts`、`handoff.spec.ts` 全量）：通过。
