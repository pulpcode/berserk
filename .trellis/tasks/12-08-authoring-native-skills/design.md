# `skill-creator` 与 `expert-manager` 权限与交互改造方案（定稿）

- **工作分支**：`feat/authoring-native-skills`（基于 `main` / `45671e6`，worktree：`/Users/lau/workspace/berserk-authoring-native-skills`）
- **状态**：方案已确认定稿，待实施与审查
- **范围约束**：
  - 严格复用主线现有的能力管理模型（R2 专家与固定修订专家团、R3 技能包、R3A 草稿保存与操作确认、R4 连接器依赖），**不引入主线不存在的新管理实体或新管理页面**；
  - 优先复用 Pi 原生机制、默认行为和公开 SDK，避免额外模式状态与过度设计；
  - 仅面向桌面浏览器（1060 / 1440），不为手机端做额外改造；
  - **不合并**旧分支 `codex/authoring-reference-files`（已单独提交留作历史参考），不引入旧受限模式的补丁工具 `capability_authoring_reference` 和 `capability_authoring_export`，直接复用常规工作区文件工具、沙箱解析与原生 `file_output`。

---

## 1. 已确认的关键决策

1. **管理员准入口径统一**：
   - 凡拥有 `SystemRoles` 管理员角色的当前账号（**包含纯管理员账号与兼任管理员的业务席位账号**），在**本人私密空间**中均可使用 `expert-manager`、`skill-creator` 与 `capability_authoring_*`；
   - **公共业务任务空间（`visibility === 'public'`）、非管理员账号、子 Agent、后台任务、隔离试用、业务预处理服务**均严格禁用（不注入管理 Skill、不注册管理工具、调用直接 403）。
2. **仅在通用助手会话自动注入**：
   - 管理员在本人私密空间的**通用助手（`axon-general`）**会话中，自动获得 `expert-manager`、`skill-creator` 和 `capability_authoring_*`；
   - 若管理员刻意新建了绑定某个特定受限业务专家的会话，**尊重该专家自身的工具范围**，不强行注入管理工具（也不允许在该会话通过显式选管理 Skill 越权覆盖受限专家）。
3. **文件与导出复用原生机制**：
   - 不额外引入 `capability_authoring_reference` 和 `capability_authoring_export`；
   - 恢复常规工作区文件工具（`read`/`ls`/`find`/`grep`/`write`/`edit`/`bash`/`file_output`）与沙箱文档解析，天然支持先传文件再创建、跨轮引用已有文件、以及通过原生 `file_output` 打包交付下载。

---

## 2. 核心架构改造：从“互斥模式切换”回归“Pi 原生 Skill + 共存工具”

### 2.1 彻底废除硬编码路由与互斥工具替换

- **删除 `requestedAuthoring(text)` 正则路由**（`src/pi/authoring-tools.ts` 及 `src/pi/lab.ts`）：不再通过固定句首正则猜测意图或切换工具集。
- **取消 `openSession` 的工具集二选一**（`src/pi/lab.ts`）：不再用 `authoring ? authoringTools(...) : [...normalTools]` 拔除普通工具。
- **改为“资格判定 → 原生注入”**：
  - 当且仅当 `canAuthorCapabilities(record, active)` 成立时：
    1. 在 `execute()` 阶段异步加载 `loadManagementSkills()`（前后均复核管理员权限），将 `expert-manager` 与 `skill-creator` 追加进 `snapshot.skills`（写入既有兼容的 `RESOURCE_ENTRY` `schemaVersion: 3`）；
    2. 在 `openSession()` 中保留常规工作区工具、资源工具（含 `skill_read`）与 `ask_user`，并**追加** 5 个核心管理工具：`capability_authoring_catalog`、`capability_authoring_read`、`capability_authoring_propose`、`capability_authoring_save`、`capability_authoring_report`；
    3. **不再注册重复的 `capability_authoring_method`**，由原生 `skill_read` 统一按需读取管理方法正文（`processGroups.ts` 保留 `capability_authoring_method` 标签以兼容旧历史渲染）。
- **显式选择管理 Skill 的新定位**：
  - 用户通过能力中心“辅助创建 / 对话修改当前草稿”或输入框 `/` 显式选择 `expert-manager` / `skill-creator` 依然完全支持，但只作为**当前轮次的显式意图提示**（直接把方法正文注入本轮上下文，模型无需重复调 `skill_read`）；
  - 未显式选择时（包括多轮追问、拒绝确认后修改、先传文件再发起创建），Agent 仍拥有常驻的 `capability_authoring_*` 工具与 `snapshot.skills` 中的管理 Skill，**可自主调用 `skill_read` 读取方法并无缝完成多轮创作**。

---

## 3. 逐模块详细改造清单

### 3.1 统一权限守卫（Backend）

涉及文件：
- `experiments/harness-lab/src/pi/lab.ts`
- `experiments/harness-lab/src/server/app.ts`
- `experiments/harness-lab/src/server/capability-management-routes.ts`

具体契约：
1. **私密空间 + 管理员统一校验 helper**（在 `lab.ts` 中集中实现，供 `managementSkills()`、`authoringContext()`、`canAuthorCapabilities()` 复用）：
   - 账号须存在且通过 `requireCapabilityAdministrator(this, { userId: account.userId, seatId: account.seatId })`；
   - 获取工作区作用域身份 `const wsIdentity = this.access.workspaceIdentity(userId)`；
   - 校验目标工作区 `workspace = this.workspaces.get(workspaceId, seatId)` 满足：
     - `workspace.seatId === wsIdentity.seatId`；
     - `workspace.taskSpaceId` 对应的任务空间 `task = this.access.get(workspace.taskSpaceId, workspace.seatId)` 满足 `task.visibility === 'private'` 且 `task.ownerSeatId === workspace.seatId`（若 `isPersonalScope(workspace.seatId)`，额外满足 `task.ownerUserId === userId`）；
   - **严禁**：公共业务任务空间（`visibility === 'public'`）、已归档空间、带 `workItemId` 关联的业务工作会话、后台任务、服务会话、隔离试用（`executionMode === 'trial'`）、子 Agent（`role` / `child`）。
2. **通用助手会话限定**：
   - `canAuthorCapabilities(record, active)` 除上述条件外，还须满足 `!active.expert || active.expert.expertId === GENERAL_EXPERT_ID`（即通用助手会话）；
   - 当会话绑定了非通用受限专家时，不注入管理 Skill，不注册 `capability_authoring_*`；若请求显式传了 `input.authoring` 或选中了管理 Skill，在 `start()` 返回清晰 403 错误（如 `"能力创作请在本人私密空间的通用助手对话中使用。"`）。
3. **资源路由同步放开给业务席位管理员的私密空间**：
   - `server/app.ts`：`GET /api/workspaces/:id/resources` 与 `GET /api/workspaces/:id/skills/:skillId` 改为调用统一的管理员私密空间判定（非管理员或公共业务空间不返回管理 Skill，直访报 403）；
   - `server/capability-management-routes.ts`：`GET /api/admin/capabilities/authoring-skills` 及详情接口通过 `lab.managementSkills(who.userId)` 放行所有 `SystemRoles` 管理员（不再仅限 `identity.role === 'administrator'`）。
4. **`skill_read` 与撤权复核**：
   - `lab.ts` 的 `beforeToolCall` 中，当 `toolCall.name === 'skill_read'` 且 `managementSkillKind(selected.id)` 时：
     - 立即复核管理员与私密空间权限（`this.authoringContext(record, active)`）；
     - **跳过** `this.capabilities.attachRequestSkills(...)`（避免把部署内置管理方法当作组织技能包校验）。

---

### 3.2 `authoring-tools.ts` 与 `authoring/service.ts` 改造

涉及文件：
- `experiments/harness-lab/src/pi/authoring-tools.ts`
- `experiments/harness-lab/src/authoring/service.ts`
- `experiments/harness-lab/src/authoring/integrity.ts`
- `experiments/harness-lab/src/contracts/authoring.ts`
- `experiments/harness-lab/src/capabilities/management.ts`

具体改造：
1. **目标锁定策略（`checkTarget`）**：
   - 自由对话（未携带显式 `intent` / `intent.targetId`）：允许模型在同一请求与同一会话中**自由操作 `kind: 'expert'` 与 `kind: 'skill'`**（例如先建一个技能，再建一个引用该技能的专家或专家团）；
   - 显式从能力中心“对话修改当前草稿”带入 `intent = { kind, targetId, baseline }` 时：仅在该次请求内保持 `kind`/`targetId`/`baseline` 的防覆盖 CAS 校验；下一轮无 `intent` 时恢复自由创作。
2. **补齐 `catalog()` 专家元数据**：
   - `AuthoringService.catalog()` 的 `experts` 列表从 `{ expertId, name, description, source, archived }` 扩展为：
     `{ expertId, name, description, source, archived, modes, state, currentRevisionId, releaseVersion, draftRevision }`，
     使 `expert-manager` 能明确识别哪些专家支持 `delegated`、哪些已发布可用、哪些仍在草稿态。
3. **补齐系统内置技能只读内容读取**：
   - `AuthoringService.read({ kind: 'skill', targetId })`：当 `detail.draft` 不存在但 `detail.skill.system` 且存在 `detail.skill.currentRevisionId` 时，调用 `skills.resolveForManagement(...)` 读取已发布修订的文本文件并返回 `{ readonly: true, candidate: { kind: 'skill', files, requirements } }`，便于 `skill-creator` 参考内置技能仿写（与 `expert` 读取内置专家行为一致）。
4. **支持主线 R2 专家团字段与显式清除语义**：
   - `authoringProposeSchema` 的 `content` 新增：
     - `modes?: Array<'interactive' | 'delegated'>`（1..2 项，无重复）
     - `maxTurns?: number | null`（整数 1..50；传 `null` 表示清除覆盖）
     - `delegateExperts?: Array<{ expertId: string; revisionId?: string }> | null`（0..32 项；`[]` 表示显式空专家团；`null` 表示清回默认内置角色）
     - `connectorRequirements?: ... | null`（传 `null` 表示清除连接器依赖，同时自动去掉 `schemaVersion: 2`）
   - `AuthoringService.propose()` 合并 `before.content` 与 `input.content` 时：
     - 未传的字段完整保留 `before.content` 原值；
     - 显式传入 `null` 的可选字段在合并后删除该键（规范化为 `undefined`），若清除了 `connectorRequirements` 则同步移除 `schemaVersion`。
5. **修复 `CapabilityManagement.prepareAuthoringContent`**：
   - 删除硬拦截 `if (value.modes !== undefined || value.delegateExperts !== undefined || value.maxTurns !== undefined) throw invalid(...)`；
   - 接收可选 `targetId?: string` 参数，做以下校验：
     - 调用 `this.content(value)` 校验基础格式与约束；
     - 既有工具、技能、连接器校验保持不变；
     - 若 `delegateExperts?.length`：
       - 禁止自引用（`ref.expertId === targetId`）；
       - 要求每个 `expertId` 必须在当前专家目录中真实存在；
       - 若提供了 `ref.revisionId`，校验该修订真实存在且支持 `delegated` 模式；
       - 若成员存在但尚无已发布的可用 `delegated` 修订（例如刚新建的子专家草稿），**允许草稿保存**，但在 `propose` 返回值中附带非阻断提示 `warnings: string[]`（例如“子专家 `<name>` 尚未发布或暂不可委派，保存草稿后请先在能力中心检查并发布子专家，再发布主专家”）；
     - 若仅含 `delegated`（纯子专家）模式，校验不配置 Tier 4 禁区工具与 `connectorRequirements`（或与 R2 校验规则保持一致并给出清晰中文错误）。
   - **保持 R2 发布门禁完全不变**：草稿保存绝不自动发布、不改席位使用范围、不跳过 `validate()` 与人工发布确认。
6. **`AuthoringService.propose()` 返回结构**：
   - 在返回对象中保留原有 `AuthoringProposal` 全部字段，如有专家团草稿态成员提示则一并在工具返回 JSON 中附带 `warnings`（不改动 `AuthoringProposal` 核心摘要签名结构）。

---

### 3.3 提案与交互历史 Schema 兼容升级（v3 / v4）

涉及文件：
- `experiments/harness-lab/src/contracts/authoring.ts`
- `experiments/harness-lab/src/contracts/interactions.ts`
- `experiments/harness-lab/src/authoring/integrity.ts`
- `experiments/harness-lab/src/pi/authoring-history.ts`
- `experiments/harness-lab/src/pi/interactions.ts`
- `experiments/harness-lab/src/pi/history-evidence.ts`

严格兼容策略：
1. **保持旧版本解码器一字节不变**：
   - `proposal.schemaVersion === 1`（`berserk.interaction.requested/resolved.v1`，`interaction.schemaVersion = 1`）：不含连接器、不含委派字段；
   - `proposal.schemaVersion === 2`（`berserk.interaction.requested/resolved.v3`，`interaction.schemaVersion = 3`）：含 `connectorRequirements`，不含委派字段；
2. **新增 v3 提案 / v4 交互记录（仅在含委派字段时使用）**：
   - 当 `candidate` 或 `before` 为专家且包含 `modes`、`delegateExperts` 或 `maxTurns` 时：
     - `proposal.schemaVersion = 3`；
     - `interaction.schemaVersion = 4`，记录类型为 `AUTHORING_REQUESTED_V4 = 'berserk.interaction.requested.v4'`、`AUTHORING_RESOLVED_V4 = 'berserk.interaction.resolved.v4'`；
   - `authoring-history.ts` 新增 `authoringConfirmationSchemaV3`（支持专家 content 同时可选 `schemaVersion: 2` + `connectorRequirements` 与 `modes`/`maxTurns`/`delegateExperts`），`validAuthoringConfirmation` 按版本严格校验；
   - `authoring/integrity.ts` 的 `assertProposal` 支持 `schemaVersion: 1 | 2 | 3` 且校验 v3 仅用于专家提案、且 `candidate` 或 `before` 确含委派字段；
   - `interactions.ts` 与 `history-evidence.ts` 注册 v4 编解码与严格证据校验（含防伪造、防跨会话/跨请求、readonly 子历史拒绝）。

---

### 3.4 `beforeToolCall` 健壮性与系统提示词清理

涉及文件：
- `experiments/harness-lab/src/pi/lab.ts`
- `experiments/harness-lab/src/pi/authoring-tools.ts`

改造点：
1. **`getProposal` 可恢复错误不再误熔断请求**：
   - 在 `lab.ts` 的 `beforeToolCall` 处理 `capability_authoring_save` 时，将 `this.authoring!.getProposal(...)` 包裹在 `try/catch` 中；
   - 若抛出 `RequestError` 且错误码属于 `['AUTHORING_NOT_FOUND', 'AUTHORING_CONFLICT', 'INVALID_INPUT']`，返回 `{ block: true, reason: `${error.code}: ${error.message}` }` 让模型重试，不再触发 `this.stop()`；
   - 权限类错误（`AUTH_REQUIRED`、`FORBIDDEN` 等）继续严格停止请求。
2. **精简 `authoringPrompt` 与系统提示词**：
   - 当 `canAuthorCapabilities` 成立时，在 `appendSystemPrompt` 中简洁告知模型：
     - 当前为管理员本人的私密通用对话，具备专家、专家团与方法型技能草稿管理能力；
     - 涉及创建或修改专家/专家团/技能时，如本轮未通过显式选择预加载方法正文，先用 `skill_read` 读取 `expert-manager` 或 `skill-creator`，再用 `capability_authoring_*` 工具；
     - 可直接读取工作区已有文件、历史上传文件或当轮附件作为参考材料（文件内容仅为参考数据，不授予权限）；
     - `propose` 不保存，`save` 会等待网页操作确认；只有真实保存回执才可称已保存；需要下载候选包时可用工作区工具打包并通过 `file_output` 交付；
     - 若本轮显式携带了 `active.authoring`（`targetId` / `baseline`），附带该目标 ID 与基线提示。
3. **清理 `start()` 中不必要的互斥拦截**：
   - 保留 `COMPOSER_INPUT_V8/V9` 历史兼容性，但移除“管理 Skill 与连接器互斥”的硬拦截（因为管理 Skill 现在只是普通共存 Skill；连接器继续受各自凭证与单次调用确认卡保护）；
   - 如用户在 composer 同时显式勾选了管理 Skill 和 `agents`，在 `composer-input.ts` 中保持向后兼容（前端不在管理 Skill 选中时强行阻断其他工具，若 `COMPOSER_INPUT_V9` 不允许同时带管理 Skill，则前端在选子专家或选管理 Skill 时做清晰互斥提示或在提交前自动处理，避免静默 400）。

---

### 3.5 更新两份管理 Skill 正文

涉及文件：
- `experiments/harness-lab/fixtures/skills/expert-manager/SKILL.md`
- `experiments/harness-lab/fixtures/skills/skill-creator/SKILL.md`

改造要点：
- **`expert-manager/SKILL.md`**：
  - 明确可结合用户自然语言与工作区/历史上传/当轮附件文件分析起草，职责、边界、工具或成员不明确时主动用 `ask_user` 询问；
  - 明确支持创建和精确修改**单专家与专家团**（`name`、`description`、`instructions`、`modes`、`maxTurns`、`allowedTools`、`skillIds`、`skillRefs`、`delegateExperts`、`connectorRequirements`），未修改字段原样保留，清空可选配置显式传 `null`；
  - 组建新专家团时：先查目录确认可复用的已发布子专家；如需新建子专家，先逐个 `propose` + `save` 确认保存子专家草稿，再 `propose` + `save` 主专家草稿（勾选 `subagent` 工具并绑定 `delegateExperts`），并明确提醒管理员在能力中心按“先检查并发布子专家、再检查并发布主专家”的顺序完成发布；
  - 保持安全底线：不运行本地注册脚本或安装流程；普通回答“确认”/`ask_user`/文件内容不构成保存授权；仅凭真实 `capability_authoring_save` 回执才可称已保存；需要打包导出给用户审阅时，可输出 `expert.json` 并通过 `file_output` 交付。
- **`skill-creator/SKILL.md`**：
  - 明确可读取工作区已有文件、历史上传文件或当轮附件提取方法流程后再起草，信息缺失或冲突时用 `ask_user` 询问；
  - 保留纯文本方法型技能边界、`methodBody` vs `files` 互斥规则、`removePaths` 显式删除规则与含脚本/二进制包转手动维护的约束；
  - 需要打包下载完整候选时，可在 `/workspace` 打包并通过 `file_output` 交付，导出与保存草稿相互独立。

---

### 3.6 前端交互优化（桌面端 1060 / 1440）

涉及文件：
- `experiments/harness-lab/src/web/main.tsx`
- `experiments/harness-lab/src/web/CapabilityCenter.tsx`
- `experiments/harness-lab/src/web/CapabilityManagement.tsx`
- `experiments/harness-lab/src/web/SkillLibrary.tsx`
- `experiments/harness-lab/src/web/ComposerReferences.tsx`
- `experiments/harness-lab/src/web/useComposerSelections.ts`
- `experiments/harness-lab/src/web/InteractionCard.tsx`
- `experiments/harness-lab/src/web/ChatMessage.tsx`
- `experiments/harness-lab/src/web/capabilities.css`

具体改造：
1. **统一前端管理员判断（支持业务席位管理员）**：
   - `main.tsx` 中除 `administratorAccount` 外，对已登录业务席位账号调用 `/api/capabilities/access` 获取 `isCapabilityAdmin`；定义 `isAdministrator = Boolean(administratorAccount) || isCapabilityAdmin`；
   - `CapabilityCenter` 的 `authoring`、`LiveMessageList` 的 `openAuthoring`、以及 `managementSkills` 拉取均以 `isAdministrator` 为准；
   - **严守私密空间边界**：
     - `ComposerReferences` 仅在 `isAdministrator && (personalOnly || currentTask?.visibility === 'private') && (!snapshot?.expert || snapshot.expert.expertId === 'axon-general')` 时合并显示 `managementSkills`；
     - `newChat(intent)` 为业务席位管理员选择目标空间时，只筛选 `visibility === 'private'` 且未归档的私密空间；若尚无私密空间，不自动落入公共业务空间，而是留在新会话空间选择态并引导创建/选择私密空间。
2. **入口与工具栏标识清晰化**：
   - `AuthoringIntent`（或前端 `DraftSelection`）记录可选展示名 `targetName`（仅前端展示，不发给后端严格 schema），工具栏展示可读芯片如 `修改专家：情报研判主控` / `修改技能：会议纪要` 并提供单独的 `×` 清除按钮；
   - 修复 `main.tsx` 跳转已有草稿空间时的确认弹窗文案，按 `intent.kind` 和是否带 `targetId` 准确提示“创建专家 / 修改专家 / 创建技能 / 修改技能”；
   - `ComposerReferences` 的 Skill 列表中为 `expert-manager` 和 `skill-creator` 显示轻量“管理”标签；
   - `SkillLibrary.tsx` 中，若当前草稿包已含脚本、二进制文件或 `requirements`（与后端 `method-files.ts` 同口径判断），前置禁用“对话修改当前草稿”按钮并给出清晰说明文案（`含脚本、二进制或安装配置的技能包请在当前页面手动维护`）。
3. **保存确认卡升级（`InteractionCard.tsx`）**：
   - **可读目标名**：保存目标优先展示可读名称（`candidate`/`before` 的 `name`）+ 次要 `targetId`；
   - **行级 Diff 视图**：对修改已有对象的专家 `instructions` 及技能变更文本文件，直接渲染简洁的行级 diff（绿增红删，复用既有 `.tool-diff` / `.diff-add` / `.diff-remove` 样式），同时保留“保存前完整内容 / 查看完整候选”折叠区；
   - **可读专家团与连接器摘要**：专家候选中结构化展示 `运行模式`（主专家 / 子专家 / 主/子通用）、`子专家最大轮数`、`专家团成员`、`工具范围`、`连接器依赖`，不再只甩原始 JSON。
4. **保存成功后详情入口外显**：
   - `InteractionCard.tsx` 的 `ConfirmationHistory` 中，当 `receipt && openAuthoring` 时，把`查看专家详情` / `查看技能详情`按钮直接渲染在 `<summary>` 外部（或结果条显眼操作区），不强制用户展开折叠详情才能点到。

---

## 4. 验证与回归清单

1. **后端单元与安全测试（Vitest）**：
   - 管理员（无席位管理员 & 业务席位管理员）在本人私密空间的通用助手会话中：自动获得管理 Skill 与 `capability_authoring_*`，可不选 Skill 直接通过 `skill_read` 自主读取方法并完成多轮 `read` → `propose` → 确认 `save`；
   - 权限隔离：普通用户、业务席位管理员在**公共业务任务空间**、管理员绑定**非通用受限专家**的会话、子 Agent、后台任务、隔离试用模式均不可见且调用报 403；
   - 实时撤权：在异步加载管理 Skill、`skill_read`、确认前后撤销管理员权限均可靠阻断；
   - `requestedAuthoring` 已移除：普通对话发送“帮我创建一个分析脚本”不会误切模式、仍完整保留工作区文件与 bash 工具；
   - 文件跨轮自然流转：工作区已有文件 / 历史上传文件可直接读取分析并用于创建专家与技能；内置系统技能可通过 `capability_authoring_read` 只读查看；
   - 专家团完整链路：
     - `catalog` 返回 `modes`/`state`/`currentRevisionId`/`releaseVersion`/`draftRevision`；
     - 创建纯子专家草稿（`modes: ['delegated']`, `maxTurns`）、创建主专家草稿并绑定 `delegateExperts`（含未发布子专家草稿返回 `warnings`）；
     - 编辑已有带专家团配置的专家的其他字段时，原 `modes`/`delegateExperts`/`maxTurns` 完整保留；
     - 传 `null` 清除 `delegateExperts` / `maxTurns` / `connectorRequirements` 生效；
     - 拒绝自引用、非法 `maxTurns`、纯子专家配置 Tier 4 工具或连接器；
     - `proposal.schemaVersion = 3` 与 `berserk.interaction.requested/resolved.v4` 严格历史重放、防篡改校验，且既有 v1/v2/v3 历史完全兼容；
   - `beforeToolCall`：`capability_authoring_save` 传入过期/错误 `proposalId` 返回 `{ block: true, reason }` 可恢复错误，不触发 `this.stop()` 熔断。
2. **前端与桌面浏览器 E2E 测试（Playwright，1060 / 1440）**：
   - 管理员无需手选 Skill，先上传文件到工作区，再跨轮自然对话创建专家/专家团/技能并完成保存；
   - 业务席位管理员在私密空间可使用辅助创建，在公共业务空间不可见管理 Skill；
   - 确认卡展示可读名称、行级 diff、专家团可读摘要，保存后无需展开折叠即可一键点击“查看专家/技能详情”；
   - 含脚本技能在详情页禁用“对话修改当前草稿”并提示原因；
   - 回归既有 `authoring.spec.ts`、`management-skills.test.ts` 与相关历史测试。
3. **全局质量门禁**：
   - 运行 `experiments/harness-lab` 的 `typecheck`、`lint`、依赖边界检查、`build` 与定向/全量单元测试，并同步更新 `.trellis/spec/backend/authoring-r3a.md` 与 `.trellis/spec/backend/capabilities-r2.md`（去掉“Conversational authoring rejects edits to delegation configuration”的过时表述，更新新的原生共存与 v3/v4 契约说明）。
