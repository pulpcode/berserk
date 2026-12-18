# Agent 内网服务调用与沙箱网络审批调研

2026-12-15 · Axon 基线 `main@9d7dc3a1` · 调研基线。后续已选定[方案 C](../../.trellis/tasks/12-15-sandbox-private-network/design.md)，下文的现状和候选项保留调研时的结论。

## 结论与范围

**一次 GET 请求是否需要沙箱，取决于当前会话有没有能调用该接口的工具。** Axon 已接入的业务查询和 MCP 工具可以直接调用对应服务。用户临时提供一个普通 HTTP API 地址时，当前默认工具集没有通用 HTTP 请求入口，即使只查一次也可能需要 Bash。执行一条命令和编写完整脚本是不同的成本，两者都受沙箱网络策略约束。

前两个专题已经落地。[MCP 连接策略](../../.trellis/tasks/12-14-mcp-connection-policy/prd.md)（ad4e434）和[模型平台配置](../../.trellis/tasks/12-15-model-platform-config/prd.md)（705df31）允许管理员在各自的信任范围内接入内网 HTTP 服务。模型 Base URL 只决定推理请求发往哪里。普通 REST 接口也不会因填写到 MCP 配置中就自动成为 MCP 工具。

本专题关注对话期间由用户、模型或脚本动态决定的访问目标。暂不变更模型平台、MCP、模拟业务连接器、部署配置及审批行为。

## 一次真实请求为何没有弹出审批

4316 试用会话中，用户要求测试内网连通性。以下为已核对的审批记录摘要，省略会话、用户标识和业务内容。

| 顺序 | 对象 | 模式与规则 | 结果 |
| --- | --- | --- | --- |
| 1 | 执行 Python 脚本的 Bash 命令 | auto，shell.ordinary | 允许执行 |
| 2 | 脚本请求 http://192.168.1.1/ | network.ssrf_blocked | 在用户审批前拒绝 |

这条记录证明代理执行了地址限制。它无法证明目标服务是否在线，也无法证明用户浏览器所在局域网与服务器网络互通。将 HTTP 换成 HTTPS 也不会改变私网分类。

### 访问路径

| 用户任务 | 谁建立连接 | 沙箱网络规则是否参与 |
| --- | --- | --- |
| 正常对话 | Axon 通过 Pi 调用配置好的模型平台 | 否 |
| 调用已授权的 MCP 工具 | Axon 的 MCP 客户端 | 否，按连接与工具权限处理 |
| 查询模拟态势、特情 | 内置工具按席位范围调用后端业务服务 | 否 |
| 临时请求未接入的 HTTP API | 当前通常靠沙箱命令，经受控代理出网 | 是 |
| 处理已下载的表格、统计绘图 | 沙箱在工作区读写文件 | 离线处理无需联网 |

[Pi 初始化](../../apps/axon/src/pi/runtime.ts#L82) 关闭内置工具，[会话工具装配](../../apps/axon/src/session/session-service.ts#L1640) 按会话、权限及实际配置注册工具。[业务工具](../../apps/axon/src/pi/context-tools.ts#L16) 使用已配置的系统标识，[后端请求](../../apps/axon/src/context/http.ts#L35) 携带业务认证。当前 Axon 未注册通用 HTTP 工具，这一点不能用于判断 Pi SDK 本身是否提供可复用实现。

### localhost 指向哪里

4316 核对时，Axon 和模拟业务是使用同一镜像的两个常驻容器。模拟服务与主服务共享网络命名空间，业务配置使用回环端口 38372。沙箱按需启动，具有独立网络环境。

- [沙箱容器](../../apps/axon/src/execution/docker.ts#L268) 使用 Docker [none 网络](https://docs.docker.com/engine/network/drivers/none/)。遵循 [NO_PROXY 设置](../../apps/axon/src/execution/call-supervisor.py#L100) 的程序直接请求 localhost 时，指向沙箱自身。能否启动临时服务器另受进程和系统调用限制。
- 经代理向回环目标发起连接时，目标位于代理所在的网络环境。此处可能有主服务和仅供内部访问的业务接口。普通内网放宽与否应单独决定。
- 浏览器所在电脑的 localhost 与以上两者相互独立。内置业务查询不依赖沙箱获得回环许可。

## 当前沙箱策略

[配置解析](../../apps/axon/src/server/config.ts#L196) → [代理启动与技能授权](../../apps/axon/src/session/session-service.ts#L2400) → [地址及规则检查](../../apps/axon/src/execution/sandbox-network-proxy.ts#L286) → [会话审批](../../apps/axon/src/pi/approval-engine.ts#L71)。

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| LAB_SANDBOX_NETWORK_ENABLED | true | 关闭后不提供受控出网代理 |
| LAB_SANDBOX_NETWORK_POLICY | ask_unknown | 普通未授信目标需审批，另支持 allow_public |
| LAB_SANDBOX_ALLOWED_DOMAINS | 空 | 全局授信域名，仍受地址校验和审批模式约束 |
| LAB_SANDBOX_BLOCKED_DOMAINS | 空 | 域名拒绝规则优先于授信 |
| LAB_SANDBOX_ALLOW_PRIVATE_TARGETS | 空 | 指定目标通过私网地址检查后仍进入后续授权判断 |

名单为空不代表所有目标都能审批。代理先检查禁止域名、受限端口、裸 IP、保留主机名和 DNS 结果。未经例外许可的普通内网、回环和公网裸 IP 均会被拒绝。通过检查后，代理再判断全局授信域名、已激活且可用的技能授权及公网策略。最终由审批引擎处理。

- 自动模式可以使用授信规则。手动模式仍可能要求确认。会话已有授权可复用。计划模式仅允许全局授信域名的 GET/HEAD，HTTPS 代理隧道看到的是 CONNECT。非交互任务遇到需要询问的请求会拒绝。
- 当前会话授权键只含主机名，未区分协议、端口和实际 IP。放宽私网之前应单独评估授权范围。
- 当前[私网例外匹配](../../apps/axon/src/execution/sandbox-network-proxy.ts#L82)可以覆盖部分特殊地址限制。通过例外检查的目标可能继续命中 allow_public 或技能授权。新增私网审批时要验证这些规则的组合。
- 4316 核对时采用 ask_unknown，三项名单均为空。此前清理仅移除空配置行及已被保存目录覆盖的模型默认值，未更改策略。

## 六款 Agent Harness 对照

以下基于调研时的官方文档和公开源码。链接指向持续更新的页面。各产品未在同一环境对同一个私网目标进行统一实测，不能据此推断所有版本的默认行为。

| 产品 | 命令与网络访问如何管理 | 对私网审批能确认到什么程度 |
| --- | --- | --- |
| [Codex CLI 配置](https://developers.openai.com/codex/config-reference/) | 启用受控代理后，域名授权与本地网络许可分开。allow_local_binding 默认关闭 | [主机策略](https://github.com/openai/codex/blob/main/codex-rs/network-proxy/src/runtime.rs#L1047-L1088)允许精确本地 IP 或 localhost 例外。[审批后复核](https://github.com/openai/codex/blob/main/codex-rs/network-proxy/src/network_policy.rs#L316-L358)和[实际连接校验](https://github.com/openai/codex/blob/main/codex-rs/network-proxy/src/connect_policy.rs#L190-L251)仍限制私有地址 |
| [Claude Code](https://code.claude.com/docs/en/sandboxing) | Bash 沙箱需开启。手动模式可对新主机询问，拒绝规则和严格名单可提前拦截 | [权限模式表](https://code.claude.com/docs/en/sandbox-reference)及[运行时源码](https://github.com/anthropic-experimental/sandbox-runtime/blob/main/src/sandbox/sandbox-manager.ts#L747-L830)展示主机与端口审批。未证实所有环境均可批准任意私网 IP |
| [WorkBuddy](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Permission-Modes) | 文档区分远程 HTTP 默认询问、本地 HTTP 默认放行。可按规则管控 HTTP 类 MCP | 未明确本地是否覆盖整个局域网，不能等同于私网全部放行 |
| [Antigravity](https://antigravity.google/docs/sandbox/) | 终端沙箱限制网络，可依据 read_url 授权域名，也可申请在沙箱外执行 | 未确认逐个私网 IP 的审批行为。共享服务端不宜开放宿主机执行 |
| [TRAE](https://docs.trae.cn/ide_sandbox?lang=zh) | 沙箱专页的 Windows 配置支持域名、IP、CIDR 和端口，默认策略可设 allow 或 deny | 静态规则明确，逐目标交互审批及其他平台适用性待核实 |
| [OpenCode](https://opencode.ai/docs/permissions/) | Shell 使用宿主用户网络权限，shell 命令与 webfetch URL 分别授权 | 工具审批不能保证对子进程每次连接进行独立检查 |

共同启示是先明确谁有权指定目标、请求从哪台机器发出，再决定审批范围。共享服务端用户能批准任务，并不自然拥有服务器所在内网的全部访问权限。

## 下一步要验证的产品需求

| 任务 | 最小可用能力 | 脚本是否需要联网 |
| --- | --- | --- |
| 查询一次设备状态 | 已接入的业务工具或 MCP，临时地址则需要 HTTP 请求能力 | 有对应工具时无需联网脚本 |
| 少量接口汇总、根据上一步结果查询 | Agent 连续调用工具 | 通常无需脚本 |
| 下载数据后生成 Excel 或图表 | 工具安全地将响应保存到工作区，沙箱离线处理 | 保存能力和容量限制待验证 |
| 大量分页、批处理、持续交互或专用协议 | 专用连接器或具备受控网络的代码执行环境 | 更可能需要，取决于现有工具覆盖 |

尚无足够的实际任务样本估算频率。建议对经授权的脱敏样本区分「单次请求」「少量工具编排」「取数后离线处理」「必须在执行期间联网」四类，记录已有工具覆盖率、审批次数、失败原因与任务完成率。不能将今天使用 Bash 的全部请求算作必须写联网脚本。

### 调研阶段的候选路线

1. **调整沙箱审批。** 沿用已有命令与网络代理。候选变量 LAB_SANDBOX_PRIVATE_NETWORK_POLICY 尚未实现。deny 维持默认拒绝，ask 允许普通私网进入审批。旧部署默认 deny、新模板显式 ask 只是讨论过的选项。
2. **提供通用 HTTP 工具。** 先核实 Pi 能力和复用成本。若需要新增工具，应复用网络检查与审批，限定凭证范围、响应大小和文件落盘位置。避免临时 URL 获得业务连接器的凭证。
3. **分阶段组合。** 先验证简单 HTTP 调用和工作区文件交接能覆盖多少任务，再决定哪些部署需要联网脚本。保留现有沙箱公网能力。

任何路线都应分别处理公网裸 IP、普通私网、代理回环和特殊地址。候选约束包括特殊目标始终拒绝，回环默认拒绝，普通私网不因公网或技能授信直接放行。会话授权考虑绑定协议、主机、端口和已批准的解析地址，变化后重新判定。后台任务不得因无人审批自动放行。

### 后续调研清单

- 核对项目锁定的 Pi SDK 中是否有通用请求或下载工具及其公开扩展点。
- 对六款产品分别核对网页读取、任意 HTTP API 和 Shell 的适用范围，尤其是 POST、自定义认证、私网 IP、文件下载与响应截断。
- 用可控的模拟服务比较同一个 GET、分页查询和文件导出在不同路径下的审批次数、工作区结果及凭证隔离。
- 依据结果再审阅是否增加 HTTP 工具、是否开放私网审批及默认值。当前没有启用任何候选策略。
