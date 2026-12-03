# 技术设计：多 Agent 并行委派与专家团协同

- 任务目录：`.trellis/tasks/12-02-multi-agent-parallel-experts`
- 关联需求：[prd.md](./prd.md)
- 基线内核：`@earendil-works/pi-coding-agent@0.85.1`（不修改 Pi 内核源码）

---

## 1. 架构总览与核心设计原则

本次改造在严格复用 Pi 0.85.1 公开 SDK 和既有 Axon 宿主持久化/审计体系的基础上，将子 Agent 编排从 `src/pi/lab.ts` 中解耦为独立运行时模块，并与能力中心（`src/capabilities/`）彻底打通：

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Web 桌面工作台（输入区 U1 + @专家名 / 并行 SubagentCard 分组 / 能力中心 UI）│
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ HTTP + SSE (subagent.updated / artifacts)
┌───────────────────────────────────▼─────────────────────────────────────┐
│ Axon 宿主控制面                                                          │
│  ┌──────────────────────┐   ┌────────────────────────────────────────┐  │
│  │ CapabilityService /  │   │ PiLab + SubagentRuntime（新拆离模块）    │  │
│  │ ManagementService    │   │ • 混合并发：Pi toolExecution='parallel' │  │
│  │ • builtin analyst/   │◄──┤   仅 subagent/纯只读 parallel，         │  │
│  │   reviewer 收编      │   │   写/确认/地图/MCP 锁死 sequential      │  │
│  │ • modes: interactive │   │ • 单请求 Semaphore 并发池（默认 4）     │  │
│  │   | delegated        │   │ • 护栏：maxDepth=1 / ancestorRoles /   │  │
│  │ • delegateExperts    │   │   maxSubagentsPerRequest / maxTurns    │  │
│  │   固定版本绑定       │   │ • 双通道回传 + 候选产物持久化/晋升      │  │
│  └──────────────────────┘   └───────────────────┬────────────────────┘  │
│                                                 │ ModelPermits 统一削峰  │
│  ┌──────────────────────────────────────────────▼────────────────────┐  │
│  │ SubagentSandboxScope（薄抽象层）                                   │  │
│  │ • 首期实现（选项 A）：复用父 Per-Request 容器                      │  │
│  │   - 输入只读看 /workspace，子写限 /tmp/subagents/<subagentId>/     │  │
│  │   - docker.ts 解耦单 exec 取消/超时不杀父容器                      │  │
│  │ • 预留扩展（选项 B）：未来可平滑替换为按需独立子容器               │  │
│  └───────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
```

### 核心不变式
1. **大脑、记忆、双手三层解耦**：Pi `AgentSession` 循环在宿主进程、`.jsonl` 历史与产物在宿主持久存储、Docker 容器仍保持 Per-Request 懒启动与用完即毁、模型密钥与 MCP 凭证绝不进容器。
2. **权限单调不增**：任何子专家最终注册的工具集必满足：
   `effectiveTools = (childExpert.allowedTools ∩ parentEffectiveTools ∩ seatAndSpaceGrants) \ ALL_SUBAGENT_DISALLOWED_TOOLS`
3. **正式业务写与人工确认收敛于主 Agent**：子专家永不注册 `ask_user`、正式业务写工具和 MCP 连接器。
4. **Pi 内核零魔改**：全部并发池、护栏、产物与历史审计均在 Axon 宿主层完成。

---

## 2. 模块拆解与详细设计

### 2.1 Pi 原生混合并发与 `SubagentRuntime`

#### 2.1.1 工具执行模式分层（复用 Pi 0.85.1 原生机制）
核对 `pi-agent-core/dist/agent-loop.js`（L285-L292）：当 `session.agent.toolExecution = 'parallel'` 时，Pi 对同一轮 assistant 消息中的所有 `toolCall` 检查 `executionMode`——只要本批中**存在任意一个** `executionMode === 'sequential'` 的工具，Pi 自动整批降级为串行执行；只有当本批工具**全部**为 `'parallel'` 时才并发执行（且 `beforeToolCall` 仍按序预检）。

据此在 `openSession` 中明确划分：
- **会话级开关**：`session.agent.toolExecution = 'parallel'`（主会话与子会话均适用，或主会话开启、子会话按需）。
- **显式标注 `executionMode: 'parallel'`**：
  - `subagent` 工具；
  - 纯只读无状态查询工具（`source_list`、`source_read`、`instructions_read`、`read`、`ls`、`find`、`grep`、`information_search`、`information_read`、`task_search`、`task_read`、`task_information_list`、`task_information_read`、`work_item_list`、`work_item_read`、`simulation_command_read`、`annotation_list`、`annotation_read`）。
- **强制显式锁死 `executionMode: 'sequential'`（不可遗漏，需单测防回归）**：
  - 所有文件与脚本写工具：`write`、`edit`、`bash`、`file_output`、`subagent_artifact_save`、`subagent_artifact_promote`；
  - 所有改变请求状态的工具：`skill_read`（涉及 `activateSkill` 落盘，或保留 sequential）、`instructions_update`；
  - 所有地图状态与依赖 `annotationState` 序列的工具：`situation_query`（主会话若写 `observeSources` 则保持 sequential，子会话只读无状态可 parallel）、`annotation_from_source`、`annotation_action`、`annotation_from_analysis`、`spatial_analyze`、`task_resource_query`；
  - 所有人工交互、业务写与外部连接器：`ask_user`、`confirmation_demo`、`work_item_action`、`handoff_import_file`、`simulation_command_send`、`capability_authoring_*`、全部 MCP 工具。

> **安全保障**：新增静态单元测试校验“除明确白名单外的任何工具，一律必须显式声明 `executionMode: 'sequential'`”，杜绝未来新增工具漏标导致误并发。

#### 2.1.2 `src/pi/subagent-runtime.ts`（从 `lab.ts` 拆离）
新增独立调度模块 `SubagentRuntime`，按父请求生命周期托管：
- **配置护栏（`SubagentLimits`，支持环境变量覆盖默认值）**：
  - `maxDepth`: 默认 `1`（0 为主 Agent，到达 `maxDepth` 物理不注册 `subagent` 工具）；
  - `maxConcurrentSubagents`: 默认 `4`（单请求信号量并发池）；
  - `maxSubagentsPerRequest`: 默认 `12`（单次父请求累计委派上限，超限直接返回明确错误）；
  - `maxTurnsPerSubagent`: 默认 `20`（单子任务最大模型回复轮次，在子 `streamFunction` 计数拦截，触顶返回明确失败/收口提示）；
  - `maxSubagentTimeoutMs`: 可选单子任务超时（实际取 `min(singleTimeout, parentDeadlineRemaining)`）；
  - `maxInlineResultBytes`: 默认 `16 * 1024`（16 KiB，超出自动落盘引回）。
- **并发排队状态机**：
  - `SubagentSummary.status` 保持 `'running' | 'stopping' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'`，在 `phase` 中新增 `'queued'`；
  - 超过 `maxConcurrentSubagents` 时，子任务立即写入起始状态（`status: 'running', phase: 'queued'`）并异步等待信号量，不报错拒发；排队期间持续监听父 `AbortSignal`，取消时立即出队收敛为 `cancelled`。
- **深度与防环上下文**：
  - 执行上下文传递 `delegation: { depth: number; ancestorExpertIds: string[] }`；
  - 只有 `depth < maxDepth && roleAllowsSubagent` 才注册 `subagent` 工具，且调用目标不可在 `ancestorExpertIds` 中（防环）。
- **故障单向隔离**：
  - 区分两类错误：
    1. **普通子任务失败**（模型报错、超时、触顶 `maxTurns`、参数无效、脚本 `ask/deny` 拦截、无有效正文）→ 正常写入 `SUBAGENT_RESULT(status: 'failed')`，返回 `{ isError: true, content, details: { subagent } }` 给主 Agent，**不中断父请求与兄弟子任务**；
    2. **宿主持久化损坏**（`child.persistenceFailed` 或父 `SUBAGENT_RESULT` 落盘失败）→ 按既有严格证据原则停父请求并设 `recoveryWarning`。
- **共享资源并发锁**：
  - `activateSkill` 增加 `active.skillActivationLocks: Map<string, Promise<void>>`，避免多个并行子任务同时激活同一个组织技能包时并发创建目录撞 `flag: 'wx'` 失败。
- **并行状态聚合**：
  - `active.toolStartedAt` 改为 `Map<string, number>`（按 `toolCallId` 独立计时）；
  - `active.phase` 在任一子任务 `running` 时维持 `'subagent'`，全部完成后才回切 `'preparing'`。

---

### 2.2 四档工具权限矩阵与执行沙盒隔离（选项 A）

#### 2.2.1 工具权限四档分类（统一维护在 `src/pi/subagent-policy.ts`）
- **`ALL_SUBAGENT_DISALLOWED_TOOLS`（Tier 4 物理硬禁区）**：
  - `ask_user`、`confirmation_demo`、`instructions_update`、`file_output`、`work_item_action`、`handoff_import_file`、`simulation_command_send`、`annotation_from_source`、`annotation_action`、`annotation_from_analysis`、`capability_authoring_draft`、`capability_authoring_save` 等一切写/确认/管理/MCP 工具，以及 `depth >= maxDepth` 时的 `subagent`。
- **Tier 1（基础只读）**：`source_list`、`source_read`、`instructions_read`、`skill_read`、`read`、`ls`、`find`、`grep`。
- **Tier 2（业务只读查询 & 只读空间计算）**：`information_search`、`information_read`、`situation_query`、`task_search`、`task_read`、`task_information_list`、`task_information_read`、`work_item_list`、`work_item_read`、`simulation_command_read`、`annotation_list`、`annotation_read`、`task_resource_query`、`spatial_analyze`。
  - **上下文绑定要点**：
    - `principal` 严格继承父请求（含 `seatId`、`scenarioInstanceId`）；个人空间（`personalOnly`）下自动不注册任何 Tier 2 业务工具；
    - 子会话的 `annotation_read`（`draft` / `reference` 模式）、`spatial_analyze`、`task_resource_query` 以**父会话只读视角**绑定（读取父会话当前草稿/显式引用，传入独立只读 `AnnotationRequestState` 或只读投影，绝不修改父请求的 `annotationState`）；
    - `history-evidence.ts` 扩展子只读会话（`readonly = true`）校验，允许子会话合法记录上述 Tier 2 工具结果与证据。
- **Tier 3（受控沙盒脚本与局部临时写，需子专家显式声明）**：`write`、`edit`、`bash`、`subagent_artifact_save`。
  - **四重硬约束**：
    1. **路径硬限**：子 Agent 的 `write` / `edit` 仅允许路径位于 `/tmp/subagents/<subagentId>/` 内（拒绝路径穿越、拒绝符号链接、拒绝写入或覆盖 `/workspace` 任何路径）；
    2. **命令策略零弹窗**：子 Agent 调用 `bash` 复用既有 `evaluateCommand(cmd, workDir)`——仅 `decision === 'allow'` 自动放行，`ask` 或 `deny` 均直接拦截并返回原因（与后台模式一致，**永不弹人工确认卡**），且命令 `cwd` 默认设为 `/tmp/subagents/<subagentId>`（只读访问 `/workspace` 下的输入文件）；
    3. **防删正式文件加固**：在 `evaluateCommand` 或子命令守卫中，额外阻止子 Agent 针对 `/workspace` 的写/删/移动命令（如 `rm` / `mv` / 重定向写 `/workspace`），从策略层做到类 Cowork 的 `read-only-on-workspace + rw-on-scratch`；
    4. **产物经由专用工具登记**：子 Agent 不注册 `file_output`，仅注册 `subagent_artifact_save`（详见 2.4 节）。

#### 2.2.2 `docker.ts` 单次 `exec` 取消解耦与 `SubagentSandboxScope` 抽象
1. **修复 [docker.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/docker.ts#L216-L259) 故障耦合**：
   - 将 `RequestSandbox` 信号分为两层：
     - `scope.signal`（**父请求级取消**）→ 触发 `this.stop()` 销毁整个容器；
     - 单次 `exec(..., { signal })` / `helper(..., { signal })` 的调用级取消或单次命令超时 → **仅 `SIGKILL` 终止本次 `docker exec` 宿主控制子进程并向容器内发送 `kill` 清理该 exec 进程树，绝不调用 `this.stop()` 销毁父容器**（仅当 `docker` 守护进程本身不可达或容器崩溃退出码异常时才停容器）。
   - 将容器 `--tmpfs /tmp` 上限由 `256 MiB` 适当上调至可配默认值（如 `512 MiB`，`--tmpfs /tmp:rw,nosuid,nodev,size=536870912,mode=1777`），满足并行 4 个子任务临时目录空间需求。
2. **引入薄接口 `SubagentSandboxScope`**（`src/execution/subagent-scope.ts`）：
   ```ts
   export interface SubagentSandboxScope {
     readonly inputsRoot: string;    // 首期 '/workspace'
     readonly workRoot: string;      // 首期 `/tmp/subagents/${subagentId}`
     ensureWorkDir(signal?: AbortSignal): Promise<void>;
     readFile(path: string, signal?: AbortSignal): Promise<Buffer>;
     writeWorkFile(relativePath: string, content: string, signal?: AbortSignal): Promise<void>;
     exec(command: string, options: BashExecutionOptions): Promise<{ exitCode: number | null }>;
     extractArtifact(workRelativePath: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer>;
     dispose(): Promise<void>;
   }
   ```
   - **首期实现 `SharedRequestSandboxScope`（选项 A）**：复用父 `RequestSandbox`，执行 `mkdir -p /tmp/subagents/<id>`，结束时仅清理子目录（容器销毁时自动归零）。
   - **远期切换（选项 B）**：若未来需要每可写子 Agent 独立容器，仅需新增 `IsolatedContainerSandboxScope` 实现同一接口，挂载 `/workspace:ro` + 独占临时卷，上层工具与 `SubagentRuntime` 零改动。

---

### 2.3 能力中心统一角色与专家团（3A-2）

#### 2.3.1 内置子专家收编（消除 `fixtures/agents/*.md` 双轨制）
- 在 `CapabilityService.registerBuiltins()`（[capabilities/service.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/capabilities/service.ts#L136-L162)）启动初始化时，直接从内置定义（以 `fixtures/agents/analyst.md`、`reviewer.md` 为初始内容，并可扩展预置业务只读/数据处理内置子专家）注册为**正式内置子专家**：
  - `expertId`: 沿用 `role-analyst`、`role-reviewer`（**直接兼容历史 `EXECUTION_MANIFEST` 中记录的 `role-<name>` ID**！）；
  - `source: 'builtin'`，`system: true`，`modes: ['delegated']`，`selectable: false`（不出现在新建会话主专家下拉中，但在能力中心管理列表、子专家目录和主专家 `delegateExperts` 绑定选择器中完整可见！）；
  - 默认 `ExpertUsePolicy`: `{ mode: 'all', seatIds: [] }`，管理员可在能力中心查看详情、复制为组织自定义子专家、或按席位管控启用状态。
- 历史兼容：`validateChildren` 校验历史会话时，若遇到旧版 `role-<name>` 修订，直接从能力中心不可变修订库 `capabilities.resolve(expertRef, digest)` 解析，100% 兼容既有会话。

#### 2.3.2 契约扩展（`contracts/capabilities.ts` & `contracts/capability-management.ts`）
- **`ExpertRevision`（`schemaVersion: 3` 向后兼容 `1 | 2`）**：
  - 复用既有 `modes: CapabilityMode[]`：支持 `['interactive']`、`['delegated']`、`['interactive', 'delegated']`；
  - 新增可选字段：
    ```ts
    delegateExperts?: ExpertRef[];  // 主专家显式绑定的固定版本子专家清单（专家团成员）
    maxTurns?: number;              // 可选：作为子专家运行时的最大轮次覆盖（1~50）
    ```
- **`ExpertDraftContent`**：
  - 新增 `modes?: Array<'interactive' | 'delegated'>`（默认 `['interactive']` 兼容旧草稿）；
  - 新增 `delegateExperts?: Array<{ expertId: string; revisionId?: string }>`；
  - 新增 `maxTurns?: number`。
- **校验与发布规则（`CapabilityManagementService`）**：
  1. `modes` 包含 `'delegated'` 时：
     - 若仅含 `'delegated'`，草稿中禁止勾选 Tier 4 硬禁区工具（校验报 `error`）；
     - 若同时含 `'interactive'` 与 `'delegated'`，校验给出 `warning` 提示“作为子专家委派时将自动裁剪交互与正式写工具”，运行时按权限公式自动交集裁剪；
     - 若包含 `'delegated'` 且勾选了 `subagent`，当系统 `maxDepth === 1` 时给出 `warning` 提示“当前系统单层委派，该工具作为子专家时暂不生效”。
  2. 主专家绑定 `delegateExperts` 时：
     - 校验主专家 `allowedTools` 必须包含 `'subagent'`；
     - 校验每个被引用的子专家必须存在、已发布、未归档/未封禁、且 `modes` 包含 `'delegated'`，并禁止自引用（`expertId !== self`）；
     - 发布时固化为不可变 `ExpertRef`（`{ expertId, revisionId }` + `digest` 校验），与现有 `skillRefs` 机制完全一致；
     - 计算 `ExpertImpact.dependentExperts`：查询当前所有最新已发布主专家中引用了目标 `expertId` 的数量，在停用/封禁/归档确认弹窗中展示影响面，并在运行时通过 `capabilities.acceptRequest()` 实现子专家封禁即时熔断。
- **运行时可委派目录解析规则**：
  - **通用助手（`GENERAL_EXPERT_ID`）**：动态加载当前席位获准（`enabled` 且策略覆盖当前 `seatId`）的全部 `modes.includes('delegated')` 专家（含内置 `role-analyst`、`role-reviewer` 与组织发布的子专家）；
  - **绑定了 `delegateExperts` 的主专家（专家团）**：严格锁定只加载其固定版本 `delegateExperts` 清单（逐项核验当前未停用/未封禁且席位获准），实现确定的“团长 + 成员专家 + 编排 Skill”专家团模型；
  - **未绑定 `delegateExperts` 但 `allowedTools` 含 `subagent` 的旧/普通自定义主专家**：向后兼容，默认加载内置 `delegated` 专家（`role-analyst`、`role-reviewer`）。
- **工具目录扩展（`capabilities/catalog.ts`）**：
  - 将 `subagent` 标签更新为 `专家委派`，并暴露 Tier 1/2/3/4 适用标识，方便前端专家编辑器在勾选 `delegated` 模式时高亮/禁用不可选工具。

---

### 2.4 结构化输入、双通道回传与候选产物机制（第 4 题）

#### 2.4.1 `subagent` 工具入参升级
```ts
const subagentParamsSchema = Type.Object({
  agent: Type.String({ minLength: 1, maxLength: 128 }), // 子专家标识（兼容 expertId 或简称/name，宿主唯一解析）
  task: Type.String({ minLength: 1, maxLength: 16000 }),
  context: Type.Optional(Type.String({ maxLength: 16000 })),
  files: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 512 }), { maxLength: 10 })),
  skillId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
}, { additionalProperties: false });
```
- **宿主校验与注入**：
  - `agent` 从当前父请求固化的可委派专家目录解析（不接受任意 ID）；
  - `files` 统一走 `filePath()` 安全校验并验证在当前 `/workspace` 存在，转为 `FileRef[]` 通过 `FILE_INPUT` 注入子会话；若用户本条消息显式选择了该子专家，与用户上传附件自动去重合并；
  - `skillId` 必须在当前父请求 `snapshot.skills` 中存在且允许自动/已选调用，解析后直接激活并注入子会话（若子专家自身在能力中心已固定绑定了 `skills`，也会随 `ExpertRevision.skills` 一并加载并激活）。

#### 2.4.2 双通道输出与候选产物契约（O1）
1. **数据契约扩展（`contracts/index.ts`）**：
   ```ts
   export interface SubagentArtifactRef {
     artifactId: string;
     name: string;
     path: string;        // 虚拟路径，如 `/subagent-artifacts/<subagentId>/<name>`
     size: number;
     hash: string;        // SHA-256
     mimeType?: string;
     description?: string;
     kind: 'file' | 'full_output'; // file=子专家显式产出文件; full_output=超长正文自动落盘
   }
   ```
   `SubagentSummary` 新增可选字段：`artifacts?: SubagentArtifactRef[]`、`resultTruncated?: boolean`、`expertId?: string`、`revisionId?: string`。
2. **通道 A（文本结论长度保护）**：
   - 若子 Agent 最终正文字节数 `<= maxInlineResultBytes`（16 KiB），原样作为 `summary.result` 返回主 Agent；
   - 若超出阈值，宿主自动将完整正文保存为 `kind: 'full_output'` 的子产物（如 `full-result.md`），`summary.result` 保留前段精炼截断文本 + 提示“完整正文已保存为子产物，可用 `read` 按路径读取”，并设置 `resultTruncated: true`。
3. **通道 B（Tier 3 候选产物登记与晋升）**：
   - **子专家侧工具 `subagent_artifact_save({ path, name?, description? })`**（仅 Tier 3 子专家注册）：
     - 校验 `path` 位于 `/tmp/subagents/<subagentId>/` 下、文件大小受限（如单文件 ≤ 20 MiB，单子任务最多 10 个产物）；
     - 宿主通过 `SubagentSandboxScope.extractArtifact` 读取字节、计算 SHA-256，原子写入宿主持久化子产物目录：`file-storage/<workspaceId>/subagent-artifacts/<requestId>/<subagentId>/<artifactId>-<safeName>`；
     - 登记进子任务的 `artifacts` 列表。容器随父请求销毁后，该产物持久保留。
   - **主 Agent 侧晋升工具 `subagent_artifact_promote({ artifactId, targetPath?, deliverToUser? })`**（仅主 Agent 且启用沙盒/文件服务时注册，`executionMode: 'sequential'`）：
     - 将经主 Agent 复核认可的候选产物复制到席位正式 `/workspace/<targetPath>`（同名不覆盖，校验路径安全）；
     - 若 `deliverToUser: true`，同时走既有 `files.publish()` 生成正式 `FileOutput` 交付给用户。
   - **前端只读查看/下载路由**：
     - 新增鉴权路由 `GET /api/sessions/:sessionId/subagents/:subagentId/artifacts/:artifactId`（支持预览/下载），严格校座席位/工作区访问权与文件 hash 一致性；前端展开 `SubagentCard` 可直接查看或下载原始候选产物。

---

### 2.5 历史记录、审计与向后兼容

遵循 Axon 严禁静默破坏老历史的铁律，采用**版本化 Custom Entry**：

| 记录类型 | 历史版本（保持只读兼容） | 新版本 | 关键变化 |
| --- | --- | --- | --- |
| **子任务起始** | `berserk.subagent-start.v1` | `berserk.subagent-start.v2` | 新增 `depth`、`expertRef`、`expertDigest`、结构化 `context`、`skillId`；`role` 兼容新专家元数据 |
| **子任务终态** | `berserk.subagent-result.v1` | `berserk.subagent-result.v2` | 新增 `artifacts?: SubagentArtifactRef[]`、`resultTruncated?: boolean` |
| **输入框选择** | `berserk.composer-input.v1 ~ v8` | `berserk.composer-input.v9` | 新增 `agents?: AgentInfo[]`（支持 0~N 多选/ `@专家名` 结构化绑定，兼容旧单选 `agent`） |

- **`subagent-history.ts` 并发校验升级**：
  - 同一 `requestId` 内允许多个 `SUBAGENT_START` 在对应 `SUBAGENT_RESULT` 之前交错出现；
  - 校验不变量改为：**每个 `toolCallId` 唯一对应 1 个 `subagentId`，每个 `SUBAGENT_START` 在父请求终态前必有唯一 `SUBAGENT_RESULT` 与匹配的 `toolResult` 消息**；
  - 保留对旧版 `v1` 条目（含 `readonlyToolNames` 旧 8 工具集合与旧 `role` 结构）的完整解码校验分支。
- **`validateChildren` 升级**：
  - 校验子目录内子产物引用的文件存在且 SHA-256 一致；
  - 允许子会话包含合法的 Tier 2/3 工具证据记录。

---

### 2.6 前端桌面工作台设计（U1 + `@专家名` + 并行进度组 + 能力中心）

1. **输入区多选 + `@专家名` 补全（`useComposerSelections.ts` & 聊天输入组件）**：
   - 将 `DraftSelection.agent?: AgentInfo` 扩展为兼容支持 `agents?: AgentInfo[]`；
   - 接口 `GET /api/sessions/:id/delegatable-agents`（或随会话快照返回）实时提供**当前会话主专家有权委派的子专家列表**；若为空（主专家未启 `subagent` 工具或无可用子专家），自动隐藏输入区按钮且不触发 `@` 补全；
   - 在输入框键入 `@`（光标前为空白或行首时触发，防邮箱误触）弹出桌面键盘可导航浮层（↑/↓/Enter/Esc），选中后写入结构化 `agents` 列表并在输入框上方/行内展示可移除标签；工具栏下拉勾选与 `@` 补全共享同一份状态，双向同步。
2. **并行子任务展示（`SubagentCard.tsx` & `processGroups.ts`）**：
   - 当同一轮 assistant 消息触发多个并行 `subagent` 调用时，将相邻并行卡片聚合为一个轻量的「并行子任务组」容器，顶部汇总展示进度（如：`专家协同：已完成 2/4 · 进行中 2`），下方展开为各子专家卡片（显示角色名、状态灯：`排队中 / 正在读取资料 / 正在执行脚本 / 已完成 / 失败`）；
   - 展开单张 `SubagentCard` 新增「候选产物」区块，展示文件名、大小、说明及只读预览/下载按钮；
   - 严格遵守不抢占焦点、不跳动滚动条、桌面分屏与窄面板自适应原则。
3. **能力中心管理界面**：
   - 专家列表展示内置子专家（标注“系统内置 · 子专家”）与模式标签（`主专家` / `子专家` / `通用`）；
   - 专家草稿编辑器新增：
     - 「运行模式」勾选（主专家 / 子专家）；
     - 当勾选主专家且允许 `subagent` 时，展示「可委派子专家（专家团成员）」多选绑定区（支持锁定当前发布版本并展示依赖摘要）；
     - 当勾选子专家时，自动高亮提示仅可作为子专家生效的 Tier 1/2/3 工具、置灰 Tier 4 禁区工具，并支持可选配置 `maxTurns`；
   - 停用/封禁/归档专家确认弹窗中展示真实的 `dependentExperts` 影响数。

---

## 3. 演进预留与风险控制

| 风险 / 未来演进点 | 本期应对与预留 |
| --- | --- |
| **共享容器下子脚本误影响父工作区** | `write`/`edit` 路径锁死 `/tmp/subagents/<id>` + `bash` 仅放行 `allow` 级命令且禁止写/删 `/workspace`；若未来真出现强隔离诉求，直接为 `SubagentSandboxScope` 新增选项 B（独立子容器）实现即可 |
| **多路并发打爆上游 LLM 配额** | 强制复用全局 `ModelPermits`（只在 LLM Stream 期间占槽，等待子任务不占槽，零死锁） + 单请求并发池默认 4 |
| **未来演进到异步句柄 / Agent Teams** | `SubagentRuntime` 已独立于 `lab.ts`，且以 `subagentId` 为一等主键；二期只需把子 `AgentSession` 从用完即 `dispose` 改为托管到 `SubagentRegistry` 并复用 Pi 原生 `steer()` / `prompt()` |
| **未来增加角色级异构模型或 `maxDepth = 2`** | `ExecutionManifest` 已有 `model` 字段；`SubagentRuntime` 已有 `depth` 与 `ancestorRoles` 字段，仅需放开配置并升级树形校验/UI |
| **老会话历史校验失败** | 所有新记录采用独立版本号（`subagent-start.v2` / `subagent-result.v2` / `composer-input.v9` / `ExpertRevision.schemaVersion = 3`），旧版解码分支保持原样并由回归测试覆盖 |
