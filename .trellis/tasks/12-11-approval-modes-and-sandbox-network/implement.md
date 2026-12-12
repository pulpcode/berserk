# 分阶段实施与验证计划（Execution Plan）

> 对应需求：[prd.md](./prd.md) · 技术设计：[design.md](./design.md)
> 分支：`feat/approval-modes-and-sandbox-network`（Base: `main`）
> 提交规范：所有 Git commit message 以中文为主体，技术标识符可保留英文；Trellis 自动提交保持关闭，阶段验证通过后手动审阅提交。

---

## 1. 阶段划分总览（5 个渐进可验证批次）

为降低跨层大改风险，按“底层纯逻辑 → 核心审批引擎与协议 → 文件/命令安全层 → 容器网络代理层 → 桌面 UI 与端到端联调”拆分为 5 个顺序阶段，每个阶段结束均保持 `typecheck` + `lint`（含边界检查）通过：

```
Phase 1: 统一契约、5层审批引擎、互斥队列与协议瘦身 (核心骨架)
   │
   ▼
Phase 2: axon-bash-v3 AST 升级、敏感路径 bypass-immune 与 ReadFileState 乐观锁
   │
   ▼
Phase 3: 领域工具 GuardedTool 迁移、SessionService 解耦收口与 Subagent 权限冒泡  <-- [审阅停靠点 1：后端主干编译与测试闭环]
   │
   ▼
Phase 4: 沙盒受控联网代理 (--network=none + Unix Socket + Skill 域名白名单 + SSRF 防护)
   │
   ▼
Phase 5: 桌面端三档模式切换器 (plan/auto/manual)、会话信任/拒绝批注 UI 与全量回归验收  <-- [审阅停靠点 2：全量交付审阅]
```

---

## 2. 各阶段文件级实施清单

### Phase 1：统一契约、`ApprovalEngine` 5 层漏斗与 JSONL 协议收敛
1. **更新共享契约**
   - 修改 `apps/axon/src/contracts/interactions.ts`：定义 `SessionApprovalMode`（`'plan' | 'auto' | 'manual'`）、`EffectiveApprovalMode`、`InteractionOrigin`、`ConfirmationPayload` 判别联合、支持 `approve_session` 与 `reject + feedback` 的 `InteractionResponse`。
   - 修改 `apps/axon/src/contracts/index.ts`：在 `SessionSnapshot` 中增加 `approvalMode: SessionApprovalMode`。
2. **新建核心审批与排队模块**
   - 新建 `apps/axon/src/pi/guarded-tools.ts`：定义 `ToolRiskTier`、`ToolSafetyTraits`、`GuardedTool`、`GateCheckOutcome`。
   - 新建 `apps/axon/src/pi/approval-engine.ts`：实现 `InteractionMutexQueue`（FIFO 异步互斥队列，支持取消清理）、`SessionApprovalStore`（内存会话信任表，支持精确键、域名键与脚本路径+SHA256 校验回调）、以及 5 层检测漏斗与可插拔 `ApprovalReviewer` 接口（默认 `WebHumanReviewer`）。
3. **重构原生 JSONL 交互回放与历史校验**
   - 重写 `apps/axon/src/pi/interactions.ts` 与更新 `apps/axon/src/pi/history-evidence.ts`：清理旧 `v1~v4` 分裂常量，统一为 `axon.approval-mode.v1`、`axon.policy.v1`、`axon.interaction.requested.v1`、`axon.interaction.resolved.v1`；支持同一 `bash` `toolCallId` 关联运行期派生的多条 `network` 确认记录；保持 `Approval ≠ Execution` 的原生结果推导。

### Phase 2：`axon-bash-v3`、敏感路径 `bypass-immune` 与 `ReadFileState` 乐观锁
1. **工作区敏感路径分类器**
   - 新建 `apps/axon/src/execution/workspace-paths.ts`：实现 `classifyWorkspacePath(path, context)`，对 `/workspace/.axon-subagents/**` 及只读挂载区返回 `deny`，对 `.git/hooks/**`、`.git/config`、`sitecustomize.py`、`usercustomize.py`、`*.pth`、`.bashrc`、`.profile`、`.npmrc`、`pip.conf`、`.pip/**`、`.env*` 返回 `ask_immune`。
2. **升级 `axon-bash-v3` 命令策略引擎**
   - 重构 `apps/axon/src/execution/command-policy.ts`：
     - 增加防混淆/不可见 Unicode Bidi 检查器（不提前短路）；
     - 增加顺序命令链虚拟 `cwd` 跟踪（放行 `/workspace` 子目录合法 `cd`）与单引号无展开 Here-Doc 放行；
     - 补齐 `find (-delete/-exec*)`、`sed (-i / e标志)`、`git (checkout -- / branch -D / push -f)`、`curl/wget` 数据外传参数、`tar/unzip/cp/mv/tee/sort -o` 写目标提取并联动 `classifyWorkspacePath`；
     - 输出 `{ decision, isReadOnly, isDestructive, writeTargets, sessionTrustCandidate, ruleId, reason, version: 'axon-bash-v3' }`。
3. **引入 `ReadFileState` 乐观锁**
   - 新建 `apps/axon/src/pi/read-file-state.ts` 并接入 `apps/axon/src/pi/file-tools.ts`：在 `read` 时采集 `{ mtimeMs, size, sha256, partial }`；在 `write` / `edit` 执行前强制校验“已存在文件必须先完整读取”且“磁盘当前哈希与上次读取一致”，写入成功后自动刷新快照；同时将 `write / edit` 接入 `classifyWorkspacePath` 门控。

### Phase 3：领域工具 `GuardedTool` 解耦、`SessionService` 收口与 Subagent 权限冒泡（审阅停靠点 1）
1. **迁移业务工具模块自持门控与单次令牌**
   - 改造 `collaboration-tools.ts`、`command-tools.ts`、`authoring-tools.ts`、`mcp-tools.ts`、`map-tools.ts` 返回 `GuardedTool`；删除 `SessionService` 中硬编码的工具分支与 `Active` 上的 4 套业务批准 Map。
2. **接通 `SessionService` 模式路由与前台 Subagent 冒泡**
   - 修改 `apps/axon/src/session/session-service.ts` 与 `apps/axon/src/server/app.ts`：
     - 新增 `POST /api/sessions/:id/approval-mode` 接口与 `selectApprovalMode` 方法；
     - `plan` 模式下注入瞬态只读规划系统提醒（参考 `instruction-reminder.ts`，不污染持久历史）；
     - 前台 `runSubagent` 共享父请求的 `ApprovalEngine` 与 `InteractionMutexQueue`，注入子专家 `InteractionOrigin` 实现安全排队冒泡；后台作业与后台子专家统一走 `non_interactive` 软拒绝。
3. **前端契约最小编译兼容与后端测试闭环**
   - 对 `src/web/InteractionCard.tsx` 等消费旧 `ConfirmationInteraction.action` 平铺字段的位置做 `action.payload` 判别联合读取适配，确保在 Phase 3 结束时全局 `npm --prefix apps/axon run typecheck`、`npm --prefix apps/axon run lint` 与核心后端单测（`command-policy`、`workspace-paths`、`read-file-state`、`interactions`、`collaboration`、`mcp-runtime`）100% 通过，达到**可运行审阅基线**。

### Phase 4：沙盒受控联网（`--network=none` + Unix Socket 出口代理 + Skill 域名白名单）
1. **抽离公共防 SSRF 拨号基础函数**
   - 从 `apps/axon/src/connectors/network.ts` 抽离或导出零业务耦合的公网 IP 校验与固定 DNS 拨号工具（`isPublicAddress` / `createPinnedLookup`），保持 R4 MCP 现有行为与测试 100% 不变。
2. **扩展配置与 Skill 域名声明**
   - 修改 `apps/axon/src/server/config.ts`：新增 `sandboxNetwork` 配置解析（默认 `enabled: true, policy: 'ask_unknown'`）。
   - 修改 `apps/axon/src/contracts/skills.ts`、`apps/axon/src/skills/package.ts` 与 `apps/axon/src/pi/skill-metadata.ts`：支持解析并校验 `SKILL.md` frontmatter 中的可选 `network.allowedDomains`，纳入技能包摘要。
3. **实现 `SandboxEgressProxy` 与容器回环桥接**
   - 新建 `apps/axon/src/execution/sandbox-network-proxy.ts`：监听单请求专属 Unix Socket，处理 HTTP 与 HTTPS `CONNECT`，执行 `createPinnedLookup` 防内网 SSRF → 校验激活发布态 Skill / 全局域名白名单 / `SessionApprovalStore` → 陌生域名回调 `ApprovalEngine.requestNetworkApproval`（绑定客户端 socket `close` 自动取消未决确认卡）。
   - 修改 `apps/axon/src/execution/docker.ts` 与新建 `apps/axon/src/execution/container-proxy-bridge.py`：容器保持 `--network=none`，挂载只读 socket 目录，启动容器内 `127.0.0.1:3128 -> /run/axon-net/egress.sock` 轻量桥接，并在命令执行环境注入 `HTTP_PROXY / HTTPS_PROXY / NO_PROXY`。
   - 修改 `apps/axon/src/execution/subagent-command.py`：在沙盒启用联网代理时，按需放开客户端流式 `socket / connect / sendto / recvfrom` 等非监听系统调用（继续严禁 `bind / listen / accept`）并透传代理环境变量。

### Phase 5：桌面端 UI 与全套单元 / 集成 / E2E / 真容器验收
1. **前端组件改造**
   - 新建 `apps/axon/src/web/ApprovalModePicker.tsx` 并接入会话输入栏（`main.tsx` 及态势页对话输入栏），支持 `规划 / 自动审批 / 手动确认` 三档桌面切换与状态提示。
   - 升级 `apps/axon/src/web/InteractionCard.tsx`、`apps/axon/src/web/useChat.ts` 及配套样式：支持子专家来源标签、网络域名确认展示、「本次会话允许」按钮、以及拒绝时可选填写修改意见 `feedback`。
2. **测试基线更新与新增专项测试**
   - `tests/execution/command-policy.test.ts`：补齐 `axon-bash-v3` 新增的 20+ 正反用例（混淆、`find -exec/-delete`、`sed -i/e`、`git` 破坏性子命令、`curl -d`、虚拟 `cwd`、单引号 Here-Doc、`isReadOnly` 判定）。
   - `tests/execution/workspace-paths.test.ts` & `tests/pi/read-file-state.test.ts`：覆盖 `.axon-subagents` 硬拒绝、敏感路径强制 `ask`、写前必读与跨会话并发写入冲突拦截。
   - `tests/execution/sandbox-network-proxy.test.ts`：覆盖私网/宿主机/云元数据 SSRF 硬阻断、激活发布态 Skill 域名免审、陌生域名挂起审批与「本会话允许」、客户端超时断连自动取消确认卡，以及真实 Docker 容器内 Python `urllib.request.urlopen` 联通测试。
   - `tests/pi/interactions.test.ts`、`collaboration.test.ts`、`mcp-runtime.test.ts`、`capability-lab.test.ts`：升级至新统一协议，新增 `plan / auto / manual / non_interactive` 四模式切换、拒绝带 `feedback` 同轮自纠、并行 Subagent 权限冒泡排队测试。
   - `tests/e2e/hitl.spec.ts`：桌面浏览器（1060 / 1440 视口）端到端验证三档模式切换、会话允许、拒绝批注与域名确认交互。
3. **规范文档同步更新（Phase 3.3）**
   - 更新 `.trellis/spec/backend/hitl.md`、`.trellis/spec/backend/files-execution.md`、`.trellis/spec/backend/capabilities-r3.md` 与 `.trellis/spec/frontend/harness-lab.md`。

---

## 3. 验证命令与质量门禁（Quality Gates）

每阶段及最终合入前必须在 `apps/axon` 下完整通过以下检查：

```bash
# 1. 类型检查与模块依赖边界检查（确保 Pi 与 Web 零越界引用）
npm --prefix apps/axon run typecheck
npm --prefix apps/axon run lint

# 2. 前端生产构建检查
npm --prefix apps/axon run build

# 3. 单元与集成测试（含 AST 策略、乐观锁、代理 SSRF 防护、Pi 循环与多模式回归）
npm --prefix apps/axon test -- --maxWorkers=2

# 4. 桌面浏览器 Playwright E2E 回归
npm --prefix apps/axon run test:e2e -- tests/e2e/hitl.spec.ts tests/e2e/chat.spec.ts tests/e2e/commands.spec.ts tests/e2e/handoff.spec.ts
```

---

## 4. 审查门禁（Review Gate）

当前任务处于 **`planning`** 状态：
- 待用户审阅 `prd.md`、`design.md` 与 `implement.md` 确认无误后，执行 `python3 ./.trellis/scripts/task.py start 12-11-approval-modes-and-sandbox-network` 切换至 `in_progress`，按 Phase 1 → Phase 5 顺序逐步落地。
