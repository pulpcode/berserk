# Axon 变更记录

## 未发布

## 0.3.0-alpha.1 · 2026-12-13

### 部署与运维

- 主服务改用非 root 容器运行，通过宿主机 Docker 启动执行沙盒和技能扫描容器。同机多实例和专家试用分别管理自己的沙盒。
- 新增按 Linux amd64 或 arm64 构建的离线交付包，包含三个镜像、校验清单、版本说明与运维手册。离线辅助镜像按 Image ID 锁定，远程镜像支持仓库摘要。
- 支持 HTTPS 反向代理、可配置席位清单、交互式及标准输入密码管理。重复部署与升级保留新增和停用的账号。

### 升级注意事项

- 从 0.2 系列的 systemd 部署迁移时，先停服并备份数据、登录签名配置、连接器密钥及外部配置。在独立目录准备容器实例，核对路径、属主和密钥后再切换。请勿直接用新版部署脚本覆盖旧实例或让两个服务同时访问同一数据库。
- 容器实例升级前自动停服并配套备份数据与密钥。恢复后核对 `AXON_IMAGE`，执行 `./deploy.sh start` 按目标版本重建服务。已有实例丢失密钥时须恢复原密钥。
- 本次已在 Linux amd64 上验证容器部署和回退。真实 arm64 环境及跨版本数据迁移仍待验证。

## 0.2.0-alpha.1 · 2026-12-12

- 新增会话级三档审批模式（`规划 plan` / `自动审批 auto` / `手动确认 manual`，默认 `auto`）与桌面端审批模式选择器：支持新会话草稿与既有会话持久化切换、运行与后台保留期间锁定及非默认态视觉提醒；重构 `ApprovalEngine` 五层门控漏斗、`GuardedTool` 工具安全契约、FIFO `InteractionMutexQueue` 串行交互队列与 `SessionApprovalStore` 会话级信任（仅限非破坏性 R1/R2 脚本与网络域名，R3 业务提交永久单次确认），严格维持 `ask_user` 提问澄清与操作授权确认的强类型物理隔离。
- 接通委派子专家操作确认冒泡与后台非交互软拒绝：前台子专家触发 `ask` 决策时携带子专家身份徽标冒泡至父会话确认卡并锁定父会话插话（`steer`），子专家继续禁用 `ask_user`；后台作业统一映射为 `non_interactive` 模式，命中 `ask` 立即软拒绝并返回结构化原因供同轮继续降级处理。
- 升级 Bash AST 命令策略（`axon-bash-v3`）、工作区敏感路径分级门控（`ask_immune`）与 `ReadFileState` 文件防盲写机制：`auto` 模式下工作区与已激活 `/skills/**` 内的 Python / Node 脚本文件免审执行（内联 `-c` / `-e`、shell 脚本与敏感路径保持确认），会话级脚本信任绑定文件内容 SHA-256 指纹；修改已有文件前强制校验本会话完整读取记录与当前 SHA-256 一致性（审批前预检 + 落盘前二次复核）。
- 新增沙盒受控联网与激活技能包域名白名单：在保持 Docker 容器 `--network=none` 的前提下，通过宿主 `0600` Unix Socket `SandboxEgressProxy` 与容器侧 stdio/loopback 代理桥按单次 `bash` 调用注入 `HTTP_PROXY`/`HTTPS_PROXY`；单次 DNS 解析固定目标 IP 并硬拦截内网、回环、链路本地、云元数据、裸 IP、高危端口与 DNS Rebinding（`403`）；支持已激活技能包 `SKILL.md` 声明 `network.allowedDomains` 免审直通，未知公网域名走同一审批队列并支持会话级域名放行与客户端断连自动撤卡；子专家 `subagent-command.py` seccomp 精确放行非监听客户端套接字（`AF_UNIX`/`AF_INET`/`AF_INET6` × `SOCK_STREAM`/`SOCK_DGRAM`），继续硬封禁 `bind`/`listen`/`accept` 与 `SOCK_RAW`。
- 重构应用源码目录与模块边界：主应用目录由 `experiments/harness-lab` 迁移至 `apps/axon`，宿主核心入口拆分为 `src/session/session-service.ts`（`SessionService`）与独立地图模块边界，并分层整理 `docs/` 架构、部署与开发规范文档。
- 升级兼容性：无 SQLite 数据库 Schema 变更，锁定沙盒镜像（`release/sandbox-image.json`）无需重建；原生会话 JSONL 交互与策略记录统一切换为 `axon.approval-mode.v1`、`axon.policy.v1`、`axon.interaction.requested.v1`、`axon.interaction.resolved.v1` 及 `ConfirmationPayload` 可辨识联合契约，不再双读旧版 `berserk.interaction.*` / `berserk.command-policy.*` 记录（含旧交互记录的历史会话加载时会自动隔离并保留原文件）；支线按 [版本规范](docs/development/versioning.md) 引用 `axon-v0.2.0-alpha.1` 标签同步时，需同步将定制代码路径迁移至 `apps/axon`。

## 0.1.0-beta.3 · 2026-12-08

- 管理员私密空间的通用助手对话原生接入 `expert-manager` 与 `skill-creator`：取消句首正则硬编码路由与互斥模式切换，Agent 可按用户自然语言意图通过原生 `skill_read` 自主选用管理方法，并与工作区文件工具、沙箱文档解析、`file_output`、连接器和 `ask_user` 共存，支持先传文件后创建与跨轮连续创作。
- 统一管理员准入口径：纯管理员账号与兼任管理员的业务席位账号在本人未归档私密空间的通用助手会话中均可使用创作能力；公共业务任务空间、受限业务专家会话、子 Agent、后台任务与隔离试用严格隔离。
- `expert-manager` 原生支持 R2 单专家与固定修订专家团草稿（`modes`、`maxTurns`、`delegateExperts`、`connectorRequirements` 及显式 `null` 清除），目录补充模式/状态/发布修订信息；支持先建子专家草稿再绑定主专家草稿（返回先发子专家提示，保持 R2 发布门禁不变）；`skill-creator` 支持只读参考系统内置技能内容。
- 优化桌面端创作体验与健壮性：保存确认卡展示可读目标名称、字段与文件行级 diff 以及专家团/连接器可读摘要，保存成功后外显“查看专家/技能详情”按钮；含脚本、二进制或安装配置的技能包前置禁用对话修改并说明原因；`capability_authoring_save` 遇到过期或冲突的 `proposalId` 返回可恢复工具错误，不再误中断整轮对话。
- 升级兼容性：无数据库 Schema 变更；既有提案 v1/v2、交互 v1–v3、composer-input v1–v9 与 request-resources schema1–3 保持兼容；含委派字段或清除连接器依赖的专家提案使用提案 v3 与交互 v4（`berserk.interaction.requested/resolved.v4`），支线可按 [版本规范](docs/development/versioning.md) 引用 `axon-v0.1.0-beta.3` 标签同步。

## 0.1.0-beta.2 · 2026-12-08

- 拆分新建专家弹窗与单专家管理弹窗。手动创建改为提交时原子落库，取消不再残留“未命名专家”草稿；全局“席位默认专家”拆为独立弹窗。
- 重构单专家管理弹窗头部与单层发布流程 Tab（基本与能力配置 → 使用范围 → 检查与发布 → 隔离试用 → 发布历史 → 状态管理），增加吸底保存栏、发布就绪清单与中文审计记录，修复标题栏按钮居中错位与吸底栏渗漏；状态管理改为按当前状态呈现的语义化按钮与原地影响评估确认卡片，只读紧急封禁影响评估独立折叠。
- 统一能力中心“专家 / 技能 / 连接器”三页签双行头部对齐，消除切换页签时的搜索框跳动，并同步修复技能管理弹窗头部按钮居中问题。
- 管理员专家页签统一展示全部管理态卡片，新增状态分类筛选（全部 / 已发布 / 草稿 / 已停用 / 已归档）、来源筛选（全部 / 组织专家 / 系统内置）、时间与名称排序（默认最近更新优先）及卡片时间联动展示。
- 升级兼容性：无数据库 Schema 变更；`POST /api/admin/capabilities/experts` 新增可选 `content` 参数并完全兼容旧调用；管理摘要新增只读时间字段（`createdAt` / `updatedAt` / `publishedAt`）。

## 0.1.0-beta.1 · 2026-12-05

- 对话发送后会生成提交回执。浏览器短暂断线、刷新或丢失回包时，可找回原请求并接回同一轮实时回复，避免重复提交。
- 普通正文按增量推送。浏览器已有完整历史时，重连和结束核对只补当前轮；历史起点变化、上下文压缩或需要重新鉴权时，服务端返回完整状态。
- 同一轮的每个订阅者独立处理背压。短暂慢读可在原连接追平；持续积压超过 4,096 帧或 2 MiB 时，仅断开该订阅者。
- 首次为主线产品编号。桌面设置显示产品版本，部署脚本的成功回执同时记录产品标识和 Git 提交。
- 升级期间，无参数状态查询继续返回完整快照。新客户端的按轮请求若被旧服务以 HTTP 400 拒绝，会自动重试一次完整查询。支线可按 [版本规范](docs/development/versioning.md) 引用本次发布标签。
