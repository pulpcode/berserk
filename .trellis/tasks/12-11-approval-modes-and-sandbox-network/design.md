# 技术架构设计：Pi 审批模式、多层门控漏斗与沙盒受控联网

> 对应需求：[prd.md](./prd.md)
> 适用范围：`apps/axon/src/{contracts,execution,pi,session,skills,server,web}`
> 架构边界约束：严格遵守 `apps/axon/scripts/check-boundaries.mjs`——一切 `@earendil-works/pi-*`、`SessionManager`、`.jsonl` 引用仅限 `src/pi/`；`src/web/` 仅引用 `src/contracts/`。

---

## 1. 总体架构与核心解耦图

```
┌────────────────────────────────────────────────────────────────────────────┐
│                           Web Desktop UI (src/web/)                        │
│  ┌───────────────────────────────────┐ ┌────────────────────────────────┐  │
│  │ ApprovalModePicker                │ │ ComposerConfirmation Card      │  │
│  │ [规划 plan | 自动审批 auto | 手动] │ │ • 来源标签（主会话 / 子专家名） │  │
│  └─────────────────┬─────────────────┘ │ • 批准 / 本次会话允许 / 拒绝+批注│  │
│                    │                   └───────────────┬────────────────┘  │
└────────────────────┼───────────────────────────────────┼───────────────────┘
                     │ POST /approval-mode               │ POST /interactions/:id/response
                     ▼                                   ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                     ApprovalEngine & SessionService (src/pi/)              │
│  • 持有会话级 ApprovalMode ('plan'|'auto'|'manual') / 后台 'non_interactive'│
│  • SessionApprovalStore（会话内存信任：绑定脚本路径+SHA256 / 授权公网域名） │
│  • InteractionMutexQueue（FIFO 互斥队列，支持并行 Subagent 安全排队冒泡）   │
│  • 统一原生 JSONL 协议：axon.approval-mode.v1 / policy.v1 / interaction.v1 │
└───────────────┬─────────────────────────────────────────┬──────────────────┘
                │ 拦截入口 A: Pi beforeToolCall           │ 拦截入口 B: 代理连接回调
                ▼                                         ▼
┌──────────────────────────────────────┐  ┌──────────────────────────────────┐
│     5-Layer Tool Gate Funnel         │  │   SandboxEgressProxy (宿主机)    │
│  L1: Hard Deny & 敏感路径 (.axon-*)  │  │  • Unix Socket <- 容器 127.0.0.1 │
│  L2: ApprovalMode 短路 (plan/后台)   │  │  • createPinnedLookup 硬封内网   │
│  L3: SessionApprovalStore 匹配       │  │  • 全局 + 激活发布态 Skill 白名单│
│  L4: GuardedTool.prepare (冻结快照)  │  │  • 陌生域名 -> 排队弹域名确认卡  │
│  L5: 排队弹窗 -> 二次校验 -> 单次令牌 │  └──────────────────────────────────┘
└──────────────────────────────────────┘
```

---

## 2. 共享契约与统一原生 JSONL 协议（Beta 协议收敛）

### 2.1 `src/contracts/interactions.ts` 契约定义

```typescript
/** 前台会话可见与可切换的三档审批模式 */
export type SessionApprovalMode = 'plan' | 'auto' | 'manual';
/** 运行期实际生效模式（后台作业内部固定为 non_interactive） */
export type EffectiveApprovalMode = SessionApprovalMode | 'non_interactive';

/** 交互来源归属（支持前台子专家权限请求冒泡展示） */
export interface InteractionOrigin {
  kind: 'main' | 'subagent';
  subagentId?: string;
  roleName?: string;
  displayName?: string;
  taskSummary?: string;
}

/** 判别联合的确认载荷，彻底替代旧版平铺可选字段与 v1~v4 分裂 schema */
export type ConfirmationPayload =
  | { type: 'bash'; command: string; cwd: string; destructive: boolean; writeTargets?: string[]; sessionKey?: string }
  | { type: 'file'; operation: 'write' | 'edit' | 'annotation'; path?: string; sensitiveReason?: string }
  | { type: 'network'; host: string; port: number; protocol: 'http' | 'https'; skillId?: string; sessionKey: string }
  | { type: 'handoff'; handoff: HandoffConfirmation }
  | { type: 'command'; commandReference: { id: string; contentHash: string } }
  | { type: 'authoring'; authoring: AuthoringConfirmation }
  | { type: 'mcp'; mcp: McpConfirmation }
  | { type: 'demo'; content: string };

export interface ConfirmationInteraction extends InteractionBase {
  schemaVersion: 1;
  kind: 'confirmation';
  origin: InteractionOrigin;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired';
  /** 是否允许用户在 UI 上点击「本次会话允许」（仅非破坏性 R2 bash / network 为 true） */
  allowSessionApproval: boolean;
  /** 用户批准时的作用域记录 */
  approvedScope?: 'once' | 'session';
  /** 用户拒绝时附带的修正说明 */
  feedback?: string;
  action: {
    title: string;
    description: string;
    parameters: Record<string, unknown>;
    payload: ConfirmationPayload;
  };
  rule: { ruleId: string; reason: string; version: string };
  execution?: 'succeeded' | 'failed' | 'unknown' | 'not_started';
}

export type InteractionResponse =
  | { requestId: string; kind: 'question'; action: 'answer'; answers: InteractionAnswer[] }
  | { requestId: string; kind: 'question'; action: 'skip' }
  | { requestId: string; kind: 'confirmation'; decision: 'approve' | 'approve_session' }
  | { requestId: string; kind: 'confirmation'; decision: 'reject'; feedback?: string };
```

### 2.2 原生 JSONL 自定义条目收敛（`src/pi/interactions.ts` & `history-evidence.ts`）

彻底移除旧版 `berserk.interaction.requested/resolved.v1~v4`、`berserk.mcp-interaction.*`、`berserk.command-policy.v1`、`berserk.mcp-policy.v1`，统一收敛为 4 类单一版本原生条目：

1. **`axon.approval-mode.v1`**：`{ schemaVersion: 1, workspaceId, sessionId, mode: SessionApprovalMode, updatedAt }`（缺省回退 `'auto'`）。
2. **`axon.policy.v1`**：
   - 记录所有受控工具或沙盒网络连接的决策：`{ schemaVersion: 1, requestId, workspaceId, sessionId, seatId, toolCallId, toolName, origin, mode: EffectiveApprovalMode, subjectKind: ConfirmationPayload['type'], parameters, policy: { decision: 'allow' | 'ask' | 'deny', ruleId, reason, version, sessionMatched?: boolean } }`。
3. **`axon.interaction.requested.v1`** & **`axon.interaction.resolved.v1`**：
   - 统一承载 `QuestionInteraction` 与 `ConfirmationInteraction`。
   - **重要回放规则修正**：旧版 `interactionEvidence` 限制同一 `toolCallId` 只能存在 1 条交互记录；在引入沙盒网络动态审批后，**一次 `bash` `toolCallId` 可能先有 0~1 条前置 `bash` 确认，并在执行期派生 0~N 条 `payload.type === 'network'` 确认**。回放器改为：按 `interactionId` 唯一索引，校验同一 `toolCallId` 至多 1 条前置工具确认 + 任意条运行期 `network` 确认，且同一时刻整个 `requestId`（含子专家）至多 1 条处于 `pending` 态。

---

## 3. 声明式 `GuardedTool` 与 5 层门控漏斗（解耦 `SessionService`）

### 3.1 `src/pi/guarded-tools.ts` 工具自声明特征契约

不侵入 Pi 内核 `ToolDefinition`，在宿主适配层定义 `GuardedTool`：

```typescript
export type ToolRiskTier =
  | 'R0_READ'             // 纯只读查询/无副作用计算
  | 'R1_WORKSPACE_WRITE'  // 工作区文件读写、会话草稿修改、授信 Skill 域名访问
  | 'R2_SANDBOX_GUARDED'  // 受限/未知 Bash 命令、敏感路径修改、陌生公网域名访问
  | 'R3_BUSINESS_COMMIT'; // 跨席位工作交接、模拟指令下达、能力草稿保存、远程 MCP 调用

export interface ToolSafetyTraits<TArgs = Record<string, unknown>> {
  tier: (args: TArgs) => ToolRiskTier;
  isReadOnly: (args: TArgs) => boolean;
  isConcurrencySafe: (args: TArgs) => boolean;
  isDestructive: (args: TArgs) => boolean;
}

export type GateCheckOutcome =
  | { kind: 'allow'; policy?: PolicyMeta; sessionKeyMatched?: boolean }
  | { kind: 'deny'; reason: string; policy?: PolicyMeta; terminate?: boolean }
  | { kind: 'recoverable_error'; reason: string } // 模型传参业务错误，直接 block 回传自纠，不弹窗
  | {
      kind: 'ask';
      policy: PolicyMeta;
      title: string;
      description: string;
      payload: ConfirmationPayload;
      allowSessionApproval: boolean;
      sessionTrustSpec?: SessionTrustSpec; // 批准为 session 级时写入 SessionApprovalStore 的凭证规则
      onApproved?: (interactionId: string) => Promise<GateCheckOutcome | void> | GateCheckOutcome | void;
      onRejected?: () => void;
    };

export interface GuardedTool {
  definition: ToolDefinition; // 向 Pi 注册的原生定义；纯无状态只读工具静态设 executionMode: 'parallel'
  traits: ToolSafetyTraits;
  checkPermissions?: (call: { toolCallId: string; args: Record<string, unknown>; rawArgs: unknown }, ctx: GateEvalContext, signal?: AbortSignal) => Promise<GateCheckOutcome>;
  afterExecute?: (call: { toolCallId: string; result: unknown; isError: boolean }) => Record<string, unknown> | undefined;
  dispose?: () => void; // 请求结束 finally 统一回收预冻结资源
}
```

### 3.2 各领域工具模块物归原主（彻底消灭 `Active.grants / commandApprovals / authoringApprovals`）

- **`collaborationTools`（`src/pi/collaboration-tools.ts`）**：内部闭包自持 `Map<toolCallId, ApprovedWorkAction>`，`work_item_action` 的 `checkPermissions` 执行 `service.prepare`，`onApproved` 调 `authorizeAgent` 并发放内部单次令牌，`execute` 阅后即焚。
- **`commandTools`（`src/pi/command-tools.ts`）**：内部闭包自持 `Map<toolCallId, ApprovedCommand>` 与 `preparedIds: Set<string>`，`dispose()` 自动 `service.expire`。
- **`authoringTools`（`src/pi/authoring-tools.ts`）**：内部闭包自持 `Map<toolCallId, AuthoringApproval>`，`checkPermissions` 校验 `getProposal` 并构造 diff 卡片。
- **`RequestMcpTools`（`src/pi/mcp-tools.ts`）**：直接导出 `GuardedTool[]`，移除 `SessionService` 中所有 `if (active.mcp?.has(...))` 特判分支。
- **`writableFileTools` & `foregroundMapTools`**：`write`、`edit`、`file_output`、`instructions_update`、`annotation_action / annotation_from_source` 声明 `R1_WORKSPACE_WRITE`（当 `write/edit` 命中敏感路径时动态升为 `R2_SANDBOX_GUARDED`）。

### 3.3 `ApprovalEngine` 5 层短路检测漏斗（`src/pi/approval-engine.ts`）

每次 `beforeToolCall` 统一流经以下 5 层，前层命中立即短路返回，绝不执行后层重操作：

1. **Layer 1：请求存活、权限守卫与静态 `Hard Deny`**
   - 检查请求停止信号、当前账号/席位/专家/连接器实时有效性；
   - 若工具静态检查命中 `Hard Deny`（如 `sudo`、写入 `/workspace/.axon-subagents/**`），任何模式下直接写入 `axon.policy.v1(deny)` 并 `{ block: true, reason }`。
2. **Layer 2：`EffectiveApprovalMode` 模式短路**
   - **`plan` 模式**：若 `!tool.traits.isReadOnly(args)`，直接短路 `{ block: true, reason: '当前处于「规划」只读模式，未执行写入或变更操作；请基于只读查询结果输出方案，待用户切换至自动审批或手动确认模式后再执行。' }`（**在 `prepare` 之前拦截，零数据库/文件预冻结副作用**）。
   - **`auto` 模式**：若 `tier === 'R0_READ'`，直接放行；若 `tier === 'R1_WORKSPACE_WRITE'` 且未命中敏感路径，直接放行（进入 `execute` 后仍受 `ReadFileState` 乐观锁保护）。
   - **`manual` 模式**：仅 `tier === 'R0_READ'` 直接放行，`R1 / R2 / R3` 均需向下进入确认流程。
3. **Layer 3：`SessionApprovalStore` 会话信任匹配**
   - 仅当 `!tool.traits.isDestructive(args)` 且 `tier !== 'R3_BUSINESS_COMMIT'` 时查询当前会话的 `SessionApprovalStore`（对于脚本型信任，实时异步校验容器内对应脚本当前 SHA-256 与授权时一致）；
   - 命中则写入 `axon.policy.v1(allow, sessionMatched: true)` 并直接放行。
4. **Layer 4：工具 `checkPermissions / prepare` 预准备**
   - 调用工具自身的 `checkPermissions`（如冻结交接文件副本、预检车辆指令）；若返回 `recoverable_error`，直接 `{ block: true, reason }` 供模型自纠，不弹窗。
   - **`non_interactive` 短路**：若当前为后台作业（或后台派生的子专家）且结果为 `ask`，写入 `axon.policy.v1(ask)` 并立即返回 `{ block: true, reason: '后台非交互模式无法等待人工确认，本次操作未执行：' + policy.reason }`。
5. **Layer 5：`InteractionMutexQueue` 排队弹窗 + 二次核验 + 单次令牌**
   - 进入父请求的 `InteractionMutexQueue` 串行获取弹窗槽位（支持主 Agent 与多个并行前台 Subagent 安全排队）；
   - 写入 `axon.interaction.requested.v1`，推送 SSE `interaction.updated`；
   - 用户响应后同步写入 `axon.interaction.resolved.v1`：
     - 若 `decision === 'reject'`：调 `onRejected?.()`，返回 `{ block: true, reason: feedback ? `用户拒绝了本次操作，尚未执行。用户修改要求：${feedback}` : '用户拒绝了本次操作，尚未执行。请说明或调整方案。' }`；
     - 若 `decision === 'approve' | 'approve_session'`：二次校验 `authorizeRequest()` + `!stopped()` + `isDeepStrictEqual(snapshotArgs, context.args)`；若为 `approve_session`（且 `allowSessionApproval === true`）则登记至 `SessionApprovalStore`；最后调用 `onApproved()` 签发模块私有一次性令牌放行。

---

## 4. `axon-bash-v3` AST 策略、文件 `bypass-immune` 与 `ReadFileState`

### 4.1 文件敏感路径分级（`src/execution/workspace-paths.ts`）

统一供 `write`、`edit` 与 `axon-bash-v3` 写入目标调用：

- **`deny`（绝对禁写区）**：
  - `/workspace/.axon-subagents` 及其一切子路径（主 Agent 严禁触碰子专家工作区；子专家仅能写自身 `<requestId>/<subagentId>`）；
  - 容器只读区 `/logs/**`、`/skills/**`、`/opt/berserk/**` 及任何越出 `/workspace` 与 `/tmp`（仅 `bash` 临时输出允许 `/tmp` 与 `/dev/null`）的路径。
- **`ask_immune`（免疫 `auto` 模式免审，强制升级 `ask`）**：
  - Git 钩子与配置：`(^|/)\.git/(hooks(/|$)|config$)`；
  - Python 自启动/路径劫持：`(^|/)(sitecustomize\.py|usercustomize\.py|[^/]*\.pth)$`；
  - Shell / 包管理器源与凭证环境：`(^|/)(\.bashrc|\.bash_profile|\.profile|\.zshrc|\.npmrc|\.yarnrc.*|pip\.conf|\.pip(/|$)|\.pypirc|\.netrc|\.env(\..+)?)$`。
- **`normal`**：其余 `/workspace/**` 普通业务路径。

### 4.2 `axon-bash-v3` 三段式 AST 策略（`src/execution/command-policy.ts`）

继续锁定 `tree-sitter@0.25.1` + `tree-sitter-bash@0.25.1`，输出丰富结构：
```typescript
export interface BashEvaluation {
  decision: 'allow' | 'ask' | 'deny';
  isReadOnly: boolean;
  isDestructive: boolean;
  writeTargets: string[];
  /** 若可安全支持「本会话允许」，生成的精确命令键或脚本文件绑定描述 */
  sessionTrustCandidate?: { kind: 'exact_command'; command: string } | { kind: 'script_file'; scriptPath: string; interpreter: string };
  ruleId: string;
  reason: string;
  version: 'axon-bash-v3';
}
```
1. **阶段 1：防混淆与解析差异检查（永不提前短路）**
   - 扫描原始文本是否含双向控制字符（U+202A..U+202E, U+2066..U+2069）、零宽字符（U+200B..U+200F, U+FEFF）、非标准 Unicode 空白符或 NUL 字节 → 命中则强制 `ask`（`shell.obfuscated`，`isDestructive: true` 禁会话记忆）；
   - 检测 AST `ERROR` / `isMissing`、词间 `\\\n` 拼接分裂、未加引号的花括号展开 `{a,b}`、进程替换 `<(...)`、动态命令名 → 标记 `ask (shell.review)`，同时继续遍历所有后代 `command` 节点确保内部潜藏的 `sudo` 等 `deny` 规则绝不被漏过。
2. **阶段 2：虚拟 `cwd` 跟踪与安全 Here-Doc 支持**
   - 在线性列表/管道中维护 `virtualCwd`（初值 `/workspace`）：遇到字面量 `cd <dir>` 时计算 `next = posix.resolve(virtualCwd, dir)`；只要 `next === '/workspace' || next.startsWith('/workspace/')`（且不进入 `.axon-subagents`），更新 `virtualCwd` 并判为 `allow`；否则判为 `ask`。
   - 支持 `heredoc_redirect`：当 `heredoc_start` 带单引号（如 `<< 'EOF'` / `<<-'EOF'`，AST 中无 `expansion` / `command_substitution` 子节点）时，作为安全的字面量标准输入放行。
3. **阶段 3：命令与参数精细语义表**
   - **`deny`**：`sudo, su, doas, mount, umount, nsenter, chroot`。
   - **破坏性 `ask`（`isDestructive: true`，禁会话记忆）**：
     - `rm, rmdir, unlink, shred, truncate, chmod, chown, chgrp`；
     - `find` 含 `-delete`；
     - `git` 子命令为 `clean`、`restore`、`checkout`（含 `--` 或路径覆写）、`reset --hard`、`branch -D / --delete --force`、`push -f / --force*`。
   - **执行/外传/修改类 `ask`（非破坏性可支持会话记忆，破坏性除外）**：
     - `find` 含 `-exec, -execdir, -ok, -okdir`；
     - `sed` 含 `/e` 执行标志（`isDestructive: true`）；
     - `curl` 含 `-d, --data*, -F, --form*, -T, --upload-file` 或 `wget` 含 `--post-data, --post-file, --body-*` 或 `scp, rsync, nc, ncat, socat, ssh, telnet`（提示存在外部数据传输载荷）；
     - 子 shell / 委托器 / 行内代码（`bash -c`, `sh script.sh`, `python -c`, `node -e`, `eval`, `xargs` 等）：若形如 `bash /workspace/foo.sh args...` 或 `python /workspace/foo.py args...`，生成 `script_file` 会话信任候选（绑定 `/workspace/foo.sh` 实时 SHA-256）。
   - **只读与普通命令分类**：
     - 纯只读命令集（无写重定向时 `isReadOnly: true`）：`cat, head, tail, wc, ls, pwd, grep, rg, cut, tr, diff, stat, file, du, df, md5sum, sha256sum, echo, printf, true, false, test, [`，以及无写标志的 `find / sed / sort / uniq`，以及 `git status / log / diff / show / rev-parse / branch(纯展示)`。
     - 写入目标收集：重定向目标、`tee`、`cp / mv` 目标路径、`sed -i`、`sort -o`、`touch / mkdir`、`tar -x / unzip` 均设置 `isReadOnly: false`，并将解析后的目标路径送入 `classifyWorkspacePath`——命中 `.axon-subagents` 升为 `deny`，命中 `ask_immune` 敏感路径升为 `ask`！
   - **子专家 `evaluateSubagentCommand` 协同**：子专家不再在 `beforeToolCall` 中因 `ask` 直接 `this.stop()` 炸毁会话；前台子专家对白名单外但非 `deny` 的命令（且写路径未越出自身 `workRoot`）可冒泡走父会话 `ApprovalEngine`，后台子专家走 `non_interactive` 软拒绝。

### 4.3 `ReadFileState` 写前必读与并发乐观锁（`src/pi/read-file-state.ts`）

在每个会话的 `RecordState` 中维护 `readFiles = new Map<string, FileReadStamp>()`（键为规范化后的容器内绝对路径如 `/workspace/report.md`）：

- `FileReadStamp`: `{ mtimeMs: number; size: number; sha256: string; partial: boolean }`。
- **采集**：当 `read` 工具读取文件时，容器侧 `stat` + 读取字节返回后，计算全文件（或记录 `partial: Boolean(offset || limit && truncated)`）的 `mtimeMs`、`size`、`sha256` 存入 `readFiles`。
- **校验（`write` 与 `edit` 执行前）**：
  1. 先查容器内目标路径当前是否存在及当前 `{ mtimeMs, size, sha256 }`：
     - 若文件**不存在**：`write` 直接允许创建，写完后将新内容的 stamp 记入 `readFiles`；`edit` 按原逻辑报错文件不存在。
     - 若文件**已存在**：
       - 若 `readFiles` 中无记录，或（调用 `write` 全量覆盖但 `stamp.partial === true`）：抛出工具错误 `"文件已存在且当前会话尚未完整读取最新内容；为防止盲写覆盖，请先调用 read 读取该文件后再修改。"`；
       - 若当前磁盘 `sha256 !== stamp.sha256`（说明其他并发会话、后台任务、用户上传或刚才的 `bash` 脚本修改了该文件）：抛出工具错误 `"文件自上次读取后已被其他操作修改；为防止覆盖并发变更，请重新调用 read 获取最新内容后再编辑。"`。
  2. 写入成功后立即用新内容的 `{ mtimeMs, size, sha256, partial: false }` 刷新 `readFiles`。

---

## 5. 沙盒受控联网机制（`--network=none` + Unix Socket 出口代理）

### 5.1 配置契约（`src/server/config.ts`）

新增沙盒网络环境变量配置（默认开启，默认策略 B `ask_unknown`）：
- `LAB_SANDBOX_NETWORK_ENABLED`：`true`（默认） | `false`
- `LAB_SANDBOX_NETWORK_POLICY`：`ask_unknown`（默认，策略 B） | `allow_public`（策略 A）
- `LAB_SANDBOX_ALLOWED_DOMAINS`：可选逗号分隔的全局授信域名模式（如 `api.example.com,*.gov.cn`）
- `LAB_SANDBOX_BLOCKED_DOMAINS`：可选逗号分隔的全局黑名单域名
- `LAB_SANDBOX_ALLOW_PRIVATE_TARGETS`：可选精确 `origin` 或内网 IP 白名单（默认空，100% 封死私网）

### 5.2 Skill 域名白名单声明（`src/contracts/skills.ts` & `src/skills/`）

- 支持在 `SKILL.md` YAML frontmatter 中声明可选字段：
  ```yaml
  network:
    allowedDomains:
      - api.tianditu.gov.cn
      - "*.weather.com.cn"
  ```
- 导入与校验：校验域名格式合法性（禁止 IP 字面量私网地址、禁止 `*` 全通配符、禁止带路径/凭据），纳入 `SkillPackageContent` 与 `packageDigest` 计算（修改域名白名单即改变包摘要，需管理员重新发布生效）。
- **激活生效边界**：仅当该 Skill **处于已发布启用状态**且在**当前请求中已被激活**（用户显式选中或模型调用 `skill_read` 激活）时，其 `allowedDomains` 才动态注册进当前请求 `SandboxEgressProxy` 的免审集合；未发布草稿在 `SkillTrial` 试用中访问外部域名仍走 `ask_unknown` 由管理员在试用界面确认。

### 5.3 容器桥接与宿主机 `SandboxEgressProxy`（`src/execution/sandbox-network-proxy.ts` & `docker.ts`）

1. **宿主机侧 `SandboxEgressProxy`**：
   - 在宿主机临时目录（如 `os.tmpdir()/axon-net-<requestId>/egress.sock`，权限 `0o700` 目录 + `0o666` socket 供容器内非 root `uid:gid` 连接）启动 Node `http.Server` 监听 Unix Domain Socket：
     - 处理明文 HTTP 代理请求（`GET http://host/path`）与 HTTPS 隧道请求（`CONNECT host:443`）。
   - **连接门控流水线**：
     1. 校验协议与端口（默认仅允许 HTTP/HTTPS 标准及常见开发端口，拒绝非法主机名与黑名单 `blockedDomains`）；
     2. **防内网 SSRF 硬门控**：调用复用的 `createPinnedLookup(allowPrivateTargets)`（提取自 `src/connectors/network.ts` 公共基础模块）预解析目标主机 IP——若解析出任何私网、`127.0.0.0/8`、`169.254.0.0/16`、IPv6 本地/映射私网地址，立即返回 `403 Forbidden (Internal network access is blocked)` 并写入 `axon.policy.v1(deny, 'network.ssrf_blocked')`；
     3. **审批策略判定**：
        - `plan` 模式：除显式全局只读白名单外一律 `403 Proxy Denied (Plan mode is read-only)`；
        - `auto` 模式 + `ask_unknown`：若 `host` 匹配全局 `allowedDomains`、当前请求已激活发布态 Skill 的 `allowedDomains`、或 `SessionApprovalStore` 中已授权的 `network:<host>` → 直接使用上面已固定的安全 IP 建立上游 TCP/HTTP 连接（杜绝二次 DNS 解析重绑定）并记录审计；
        - 若未匹配（陌生公网域名）：在 `non_interactive` 模式下直接返回 `403 Proxy Denied (Unapproved external domain)`；在前台 `auto` / `manual` 模式下，**挂起该代理连接**，向 `ApprovalEngine` 提交 `payload: { type: 'network', host, port, protocol, sessionKey: 'domain:' + host }` 确认请求！
     4. **断连自清理**：监听客户端代理 socket 的 `close` 事件——若容器内脚本因自身超时或 Ctrl-C 提前断开 socket，立即 abort 该次挂起的域名审批，确认卡自动转为 `cancelled`，绝不残留僵死卡片。

2. **容器侧透明桥接（不改基础镜像也能跑）**：
   - Docker `run` 保持 `--network=none`（容器仅拥有内核自带的 `lo` `127.0.0.1` 回环接口，无任何外部网卡），额外只读挂载 `--mount type=bind,src=<hostSockDir>,dst=/run/axon-net,readonly`。
   - 容器启动后由宿主通过 `docker exec -d` 启动内置 Python 轻量回环桥接协程（约 35 行纯标准库 `asyncio`：监听容器内 `127.0.0.1:3128` 并双向 pipe 到 `/run/axon-net/egress.sock`）。
   - **关键细节适配**：
     - 主 Agent 命令执行：`/opt/berserk/command.py` 会重置环境变量，因此在 `RequestSandbox.exec` 执行命令时，由宿主包装注入 `HTTP_PROXY=http://127.0.0.1:3128`、`HTTPS_PROXY=http://127.0.0.1:3128`、`http_proxy=...`、`https_proxy=...`、`NO_PROXY=localhost,127.0.0.1`。
     - 子专家 `subagent-command.py` 适配：当沙盒开启网络代理时，在 `subagent-command.py` 的 `restrict_syscalls` 白名单中放开客户端流式连接所需的最小 socket 系统调用（`socket, connect, sendto, recvfrom, sendmsg, recvmsg, setsockopt, getsockopt, getsockname, getpeername, shutdown`——**继续严禁 `bind, listen, accept` 防止子专家起服务**），并在 `execve` 环境变量中传入上述 `HTTP_PROXY / HTTPS_PROXY`。由于容器本身是 `--network=none`，子专家即便有了 `connect` 系统调用，除 `127.0.0.1:3128` 受控代理外也物理无法连接任何其他地址；若激活了 `/skills`，按需只读授权已激活技能包目录。

---

## 6. 桌面端交互设计（`src/web/`，仅面向桌面浏览器）

1. **输入栏三档审批模式选择器（`src/web/ApprovalModePicker.tsx`）**：
   - 置于会话底部 Composer 工具栏（与 `ModelPicker` 并列），采用紧凑清晰的胶囊/下拉触发器：
     - `规划`（`plan`）：图标 + 琥珀/蓝灰强调态，提示“仅只读查询与输出方案，不修改文件或发起业务操作”；
     - `自动审批`（`auto`，默认）：提示“常规工作区读写与授信技能联网自动执行，高风险命令、陌生域名与业务提交需确认”；
     - `手动确认`（`manual`）：提示“所有文件修改、命令执行、联网与业务操作均逐次手动确认”。
   - 切换接口：`POST /api/sessions/:id/approval-mode { mode }`（当会话无运行中请求时立即切换并返回更新后的 `SessionSnapshot`）。
2. **增强版底部确认卡（`src/web/InteractionCard.tsx` -> `ComposerConfirmation`）**：
   - **子专家来源徽标**：当 `item.origin.kind === 'subagent'` 时，在卡片顶栏显示 `[子专家 · {displayName || roleName}]` 标签。
   - **网络确认详情视图**：当 `payload.type === 'network'` 时，清晰展示目标协议、域名、端口及触发说明。
   - **三级动作按钮组**：
     - `拒绝` + 可展开/内联的轻量输入框 `补充拒绝原因或修改要求（可选）`（回车或点击“拒绝并发送要求”提交 `{ decision: 'reject', feedback }`）；
     - `本次会话允许`（仅当 `item.allowSessionApproval === true` 时渲染，如“本次会话允许该域名” / “本次会话允许此脚本”）；
     - 主按钮 `允许本次执行` / `确认分派` / `确认下达` 等（提交 `{ decision: 'approve' }`）。
   - 完整保留现有的 `needsQuery` 断网先查询对账（GET-before-retry）防盲目重提机制。
