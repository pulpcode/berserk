# 重构 Pi 审批模式、多层门控漏斗与沙盒受控联网机制

> 分支：`feat/approval-modes-and-sandbox-network`（基于 `main`）
> 阶段定位：Beta 阶段架构升级（不保留旧版 `v1~v4` 分裂的交互 JSONL 历史兼容包袱，遵循 Pi `0.85.1` 原生公开 SDK 规范一步到位收敛）。

---

## 1. 目标（Goal）

借鉴 Claude Code 与 OpenAI Codex 的权限与沙盒架构精髓，结合 Axon 多席位业务协同与 Docker 容器执行环境，重构当前散落在 `SessionService.beforeToolCall` 中的硬编码审批逻辑，建立**“显式审批模式（`plan / auto / manual`） + 5 层声明式门控漏斗 + 会话级作用域信任 + 文件敏感路径免疫与乐观锁 + 受控沙盒网络出口代理”**的完整权限安全体系。

---

## 2. 核心需求（Requirements）

### R1. 会话级审批模式（Approval Modes）
1. 前台会话支持三档用户可见、可随时在输入区工具栏切换的审批模式（会话级持久状态，新建会话默认为 `auto`）：
   - **`plan`（规划）**：只读研判与方案推演模式。仅放行动态判定为只读（`isReadOnly(input) === true`）的查询工具与只读 Bash 命令，拦截一切文件/标注草稿写入、非白名单网络出站及跨席位/外部系统业务变更，并向模型注入瞬态只读规划提示，引导模型先查清依据并输出可执行方案。
   - **`auto`（自动审批，默认）**：确定性自动放行常规工作区文件读写（敏感路径除外）、安全 Bash 命令及授信域名访问；对高风险/未知语法 Bash、敏感路径写入、未声明陌生公网域名访问及跨席位/外部系统业务提交触发网页人工确认。
   - **`manual`（手动确认）**：审慎模式。除纯只读（`R0`）操作外，工作区文件写入/编辑、地图标注草稿变更、授信 Skill 首次联网及所有 `R2/R3` 操作均逐次触发人工确认。
2. 后台作业（情报预处理、持续研判、席位后台分析）强制锁定内部 **`non_interactive`** 模式：不挂起等待人员操作，任何命中 `ask` 的操作统一转化为非致命工具阻塞错误返回模型自纠，不再直接熔断整轮任务（基础设施故障与硬性提权逃逸除外）。

### R2. 审批交互增强（本次会话允许 & 拒绝附带批注 & 子专家冒泡）
1. **本次会话允许（Approve for Session）**：
   - 对非破坏性（`!isDestructive`）的沙盒受限 Bash 命令（如绑定文件路径与当时内容 SHA-256 的脚本执行、特定常规命令）以及沙盒网络陌生公网域名确认卡，提供 **「本次会话允许」** 选项，在同一会话后续轮次自动匹配放行并记录策略审计日志。
   - 对破坏性操作（如 `rm`、`git reset --hard`）以及跨席位工作交接（`work_item_action`）、模拟业务指令下达（`simulation_command_send`）、能力草稿落库（`capability_authoring_save`）、外部连接器调用（`mcp_*`）**禁用**会话级免审，强制逐次单签。
2. **拒绝并附带修正意见（Reject with Feedback）**：
   - 操作确认卡支持用户在拒绝时填写可选的修正说明文本，宿主将其拼入阻止结果直接回传给模型，使模型可在同一轮请求内按用户意图调整参数重新发起。
3. **前台 Subagent 权限请求冒泡**：
   - 将单请求单槽位等待升级为 **FIFO 交互互斥队列（`InteractionMutexQueue`）**。
   - 前台会话派生的并行子专家（`subagent`）共享父会话的审批引擎、审批模式与会话信任缓存；当子专家触发沙盒命令或陌生域名 `ask` 时，排队冒泡至主会话底部输入区展示确认卡（显著标识来源子专家名称）。
   - 子专家继续保持不注册 `ask_user` 开放提问与跨席位对外业务提交工具。

### R3. 声明式工具特征契约、5 层检测漏斗与协议瘦身
1. **工具自声明安全特征**：宿主工具封装支持基于动态入参 `input` 声明 `isReadOnly(input)`、`isConcurrencySafe(input)`、`isDestructive(input)` 与 `checkPermissions(input, ctx)`，将各业务工具的 `prepare`、确认卡组装与一次性阅后即焚令牌从 `SessionService` 解耦回各自模块。
2. **不侵入 Pi 内核调度**：保持 Pi `0.85.1` 原生 `AgentSession` 循环不变，不强行魔改内核实现读写锁分段屏障；将纯无状态只读工具静态映射为 Pi `executionMode: 'parallel'`。
3. **统一原生 JSONL 协议（Beta 清理）**：废弃旧版分裂的 `v1~v4` 交互与双套策略 `customType`，统一收敛为 `axon.approval-mode.v1`、`axon.policy.v1`、`axon.interaction.requested.v1`、`axon.interaction.resolved.v1` 判别联合契约；保持 `ask_user`（提问澄清）与 `confirmation`（操作授权）物理通道隔离，保持“批准 ≠ 已执行”的原生结果证据投影。

### R4. `axon-bash-v3` AST 策略升级、文件敏感路径 `bypass-immune` 与 `ReadFileState` 乐观锁
1. **`axon-bash-v3` 命令 AST 升级**：基于现有 `tree-sitter-bash@0.25.1` 补齐防混淆/防解析差异校验（不可见 Unicode/Bidi、反斜杠操作符转义、花括号展开等 Fail-Closed 归入 `ask`）；补齐 `find -delete/-exec*`、`sed -i` / `sed /e`、`git checkout -- / branch -D / push -f`、`curl/wget` 数据外传参数等漏判项；放行 `/workspace` 内虚拟 `cwd` 子目录切换与单引号无展开字面量 Here-Doc；输出 `isReadOnly` 与 `isDestructive` 及写目标路径列表。
2. **文件敏感路径 `bypass-immune`**：对 `write`、`edit` 及 `bash` 提取出的写目标统一执行路径分级：
   - `/workspace/.axon-subagents/**` 及容器系统只读挂载区任何模式下 **Hard Deny**（防止主 Agent 篡改并行子专家隔离区）；
   - `.git/hooks/**`、`.git/config`、`sitecustomize.py`、`usercustomize.py`、`*.pth`、`.bashrc`、`.profile`、`.npmrc`、`pip.conf` / `.pip/**`、`.env*` 免疫 `auto` 模式自动放行，强制升级为 **`ask`**。
3. **`ReadFileState` 写前必读与并发乐观锁**：会话内存跟踪已读文件的 `{ mtimeMs, size, sha256, partial }`。修改已存在文件前必须先完整 `read`；写入/编辑前校验磁盘当前状态未发生外部并发变更（防多会话共享 `/workspace` 静默覆盖），冲突时返回明确错误要求重读合并。

### R5. 沙盒受控联网机制（可配置、默认开启、默认策略 B `ask_unknown`）
1. **默认开启受控代理联网，保持容器 `--network=none`**：容器不分配裸以太网卡（物理杜绝裸 TCP/UDP/ICMP 绕过与局域网扫描），通过单请求专属 Unix Domain Socket 桥接宿主 HTTP/HTTPS 出口代理，自动向容器命令环境（含主 Agent 与获准子专家）注入 `HTTP_PROXY / HTTPS_PROXY`，使 Python `urllib.request.urlopen`、`requests`、`curl`、Node 等零改造透明联网。
2. **100% 硬阻断内网 SSRF**：宿主代理拨号层复用 `isPublicMcpAddress` 与 `createPinnedLookup`，强制拦截所有私网、宿主机回环、链路本地及云元数据地址（管理员显式配置的 `allowPrivateTargets` 除外），防御 DNS Rebinding。
3. **默认策略 B（`ask_unknown`）与配置开关**：
   - 支持配置沙盒网络开关（默认 `enabled: true`）与公网策略（默认 `ask_unknown`，可配置切换 `allow_public`）；
   - 在默认 `ask_unknown` 下：全局配置 `allowedDomains` 与当前请求已激活的**已发布 Skill** 声明的 `allowedDomains` 免审直通；访问未声明的陌生公网域名时，代理挂起连接并通过 `InteractionMutexQueue` 弹出网页域名确认卡（支持「拒绝 / 仅允许本次 / 本次会话允许该域名」）。

---

## 3. 明确不纳入本次范围（Non-Goals）

- **不引入独立小模型/分类器自动代审（Classifier / Guardian Auto-Review）**：仅在 `ApprovalEngine` 中预留干净的 `ApprovalReviewer` 扩展接口，本期全部由确定性规则 + 真人网页交互完成。
- **不设立跳过跨席位业务交接或外部系统派遣指令审批的 `yolo / bypass` 模式**。
- **不建设客户端本地多级规则配置文件（如 `.claude/settings.local.json`）或复杂的网页正则规则编辑器**。
- **不 fork 或侵入修改 `@earendil-works/pi-coding-agent` `0.85.1` 内核源码**。
- **不做旧版 `berserk.interaction.* v1~v4` 存量测试数据的向后兼容保留**（Beta 阶段统一升级测试基线与历史回放校验器）。

---

## 4. 验收标准（Acceptance Criteria）

- [ ] **AC1（三档模式切换与行为）**：桌面对话输入栏可切换 `规划 / 自动审批 / 手动确认` 并持久保存在会话快照中；`plan` 模式下调用 `write`、`edit`、写文件 `bash`、标注修改或业务动作均被精准拦截且不产生预冻结副作用，只读查询与 `ls | wc -l` 等只读 `bash` 正常执行；`manual` 模式下 `write / edit` 触发确认卡；`auto` 模式下常规 `write / edit` 免审而敏感路径与风险 `bash` 触发确认卡。
- [ ] **AC2（会话记忆与拒绝批注）**：非破坏性 `bash`（如执行工作区脚本）与陌生域名确认卡支持点击「本次会话允许」，同会话再次调用免弹窗且落盘 `axon.policy.v1` 审计记录（脚本内容被修改后哈希失配自动重新要求确认）；破坏性与 `R3` 业务确认卡无会话免审按钮；点击拒绝并输入修正意见后，模型在 `toolResult` 中收到该意见并在同轮完成修正重提。
- [ ] **AC3（子专家冒泡与后台软拒绝）**：前台主会话并行启动多个 `subagent` 且同时触发受限命令或陌生域名访问时，通过 `InteractionMutexQueue` 按序在主会话输入区弹出带子专家标识的确认卡，不报错不死锁；后台作业（`background`）命中 `ask` 时返回普通工具错误供模型继续执行，不挂起也不直接炸毁会话。
- [ ] **AC4（`axon-bash-v3`、敏感路径免疫与 `ReadFileState`）**：`find -delete/-exec`、`sed -i`/`sed /e`、`git checkout -- / branch -D / push -f`、`curl -d`、Unicode 混淆均被拦截为 `ask`；`cd subdir && ...` 与 `cat << 'EOF'` 在 `/workspace` 普通路径下正常 `allow`；主 Agent 写 `/workspace/.axon-subagents/**` 被 `deny`，写 `.git/hooks/*`、`sitecustomize.py`、`.npmrc`、`pip.conf`、`.env` 在 `auto` 模式下强制 `ask`；未 `read` 直接覆写已有文件或跨会话并发改写同一文件被 `ReadFileState` 准确拦截。
- [ ] **AC5（沙盒受控联网与防 SSRF）**：真实 Docker 容器（`--network=none` + Unix Socket 代理）内运行 Python `urllib.request.urlopen`：访问宿主机/内网 IP（如 `127.0.0.1`、`10.0.0.1`、`169.254.169.254`）被 100% 硬阻断；激活声明了 `allowedDomains` 的发布态 Skill 后访问该公网域名免审直通；访问未声明公网域名时网页弹出域名确认卡，点击「本次会话允许」后同会话后续请求直通，脚本提前超时断开时待决确认卡自动取消。
- [ ] **AC6（工程质量与边界门禁）**：`npm run typecheck`、`npm run lint`（含 `scripts/check-boundaries.mjs` Pi/Web 依赖边界检查）、`npm run build`、Vitest 全量单测/集成测试与桌面浏览器 Playwright E2E 全部通过。
