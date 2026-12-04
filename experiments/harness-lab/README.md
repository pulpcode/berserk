# W01：Web Agent 工作台

基于 Pi SDK 的本地 Web 对话工作台。支持工作区创建与切换、独立多轮会话、流式回答、资料读取、停止，以及工作区 AGENTS.md 的查看和编辑。Agent 可以按用户明确要求修改工作区指令，并按需读取资料综合写作、结果检查两个 Skill。

W01-1 的 C01～C06 已通过；W01-2 的验收结果见 [阶段记录](../../.trellis/tasks/archive/2026-09/09-16-w01-2-workspace-memory/research/validation-results.md)。W01-3 已接入 Pi 默认自动上下文压缩、摘要详情与独立运行时限，见 [验收记录](../../.trellis/tasks/09-17-w01-3-context-compaction/research/validation-results.md)。W01-4 已实现基础多角色子 Agent 并完成 D01～D13 组合验收，见 [阶段入口](../../.trellis/tasks/09-17-w01-4-subagent/review.md)。完整 Run、业务任务管理和外部调度属于后续阶段。

## 启动

应用服务需要 Node.js 24、npm 和 Python 3（仅运行固定的安全文件读写辅助程序）；文件工具和用户脚本需要 Linux Docker 与下文执行镜像。首次安装：

```bash
cd experiments/harness-lab
npm ci
cp .env.example .env.local
```

如 `.env.local` 已存在，直接编辑需要调整的部署默认值。

```dotenv
LLM_PROVIDER=deepseek
LLM_MODEL=deepseek-flash
LLM_BASE_URL=https://api.deepseek.com
```

新目录首次启动会创建“默认工作区”。已有 W01-1 会话的目录需要先按下文迁移，启动不会静默导入。

```bash
npm run dev
```

访问 http://127.0.0.1:5173 。API 在 127.0.0.1:4310，仅监听本地回环地址。按下文初始化管理员后，在网页的「设置 → 模型管理」选择平台，编辑连接并保存 API Key。服务可以在未配置模型凭证时启动。独立的开发验收脚本仍可通过 `LLM_API_KEY` 获得其隔离运行所需的凭证。

构建后也可单服务运行：

```bash
npm run build
npm start
```

访问 http://127.0.0.1:4310 。当前使用单服务进程，默认固定测试席位，可选两个可切换测试席位，不支持两个进程同时写同一数据目录。可在 Ubuntu 同机运行应用和执行容器，通过 SSH 转发本地访问；不直接暴露公网。

## 地图底图

地图支持影像、路网与混合视图，默认 Esri 影像与 OpenFreeMap 矢量数据。切换保留视角、选中对象和绘制进度；区域源、坐标约定、署名与缩放见 [底图配置说明](docs/map-basemaps.md)。

## 人工提问与操作确认

Agent 需要明确输入时会显示问题卡片，支持选项、自定义文字及跳过；提交后继续当前任务。准备执行需确认的命令时，会显示完整命令、工作目录及原因，点击“确认执行”或“拒绝”。回答问题不代表批准操作。

等待期间可以切换会话、刷新或停止；同一标签页的未提交答案会保留。服务重启后待处理项失效，已保存记录仍可查看，不自动重放操作。导航分别显示“待回答”“待确认”，蓝点仍只代表新回复未读。

bash 规则在服务端执行，允许／询问／禁止分别处理；复杂或无法可靠分析的语法需要人工检查。普通 Python／Node 文件脚本仍可执行，其内部行为不做自动语义审计。批准不会开放网络或扩大 Docker 权限。具体范围见 [命令样例](../../.trellis/tasks/09-18-w01-6-hitl/research/command-policy.md)。可选双测试席位模式已接入本机业务分派与成果交接；外部系统上报、下发未接入。

开发验收可运行 `npm run probe:hitl`，使用独立临时数据和测试文件。`LAB_HITL_DEMO_ENABLED=true` 仅启用通用确认演示工具，默认关闭；不是关闭或开启 bash 规则的总开关。

## 使用

页面中的“项目”对应任务范围；实际工作区按任务 × 席位隔离。相同席位在同一项目中的会话共享普通文件和指令，聊天历史独立。默认使用服务端 `LAB_SEAT_ID`；设置 `LAB_TEST_SEATS` 后可在页面切换两个配置的测试席位。每个 API 仍校验当前路径的席位范围，这不是人员登录认证。旧 workspaceId 和原生会话保留。

- 侧栏按项目分组显示会话，点击会话可以直接跨项目进入；分组可折叠，折叠后仍显示处理中和需关注的数量。全局“新建对话”先选择项目，确认后创建；各项目标题旁的加号可直接在该项目新建对话。取消选择窗口不会创建空会话。会话创建后固定属于该工作区，不能跨区移动。同区会话使用相同资料与指令，但不读取彼此的聊天历史。
- “全部动态”汇总各工作区会话，可筛选“全部”“处理中”“需关注”。阶段来自实际执行状态；蓝点仅表示当前标签页尚未查看的新回复，读到回复末尾后消失；普通空闲会话不再显示“本轮完成／等待输入”文字。失败或需要恢复的会话也进入“需关注”。更新失败时保留上次状态并显示提示。
- 支持连续追问和纠正。Enter 发送、Shift+Enter 换行；中文输入法选词不会发送。切换工作区或会话不取消正在执行的请求。
- 输入 `@` 先选择“项目文件或文件夹”或“子 Agent”，再从对应列表选择；文件夹用于浏览，选择文件才添加引用。输入 `/` 选择 Skill；输入框旁的添加菜单提供相同入口。选择后显示可移除标签，填写目标并发送才开始工作。支持多个文件、一个 Skill 和一个子 Agent；选择不会自动带入下一条消息。
- 显式选用 Skill 会直接加载受控方法正文；同时选子 Agent 时，方法和文件引用也交给匹配角色。委派仍由主 Agent 调用工具执行，以实际子任务卡片为准。历史中的 Skill 标签可查看当时正文。
- 从“项目资料”查看资料清单、只读通用指令和 Skill，并编辑“项目指令”。点击保存后，下一次发送使用新内容；正在回复的请求继续使用开始时的版本。
- 也可通过对话要求“请记住，以后报告先给结论”“删除这项约定”，由 Agent 读取并更新本工作区 AGENTS.md。普通问答不会自动抽取长期记忆。
- 保存发生冲突时，编辑器保留草稿。“查看最新内容”单独展示只读文件；自行整理后点击“合并后保存”。只有主动点击“放弃草稿，使用最新内容”才替换草稿，该操作不会写入服务端文件。
- 点击停止后等待执行结束；已经保存的指令不回滚。断线或结果不明时先核对文件，页面不会自动重发修改。
- 可以要求“实际读取 meeting-notes，概括培训条件”“使用 synthesis 综合资料”“使用 review 检查安排”。示例资料是虚构通用文本，Skill 提供工作方法。

页面草稿、选择及已读记录保存在当前标签页的 sessionStorage；浏览器存储不可用时继续保留内存编辑能力。会话阅读位置在页面内切换时保留；正在阅读旧内容时不会跳到底部，只有对话在前台并阅读到末尾才标记新回复已读。已读不跨浏览器同步。刷新只查询状态，不重新发送消息或执行工具。

全局动态通过轻量 `GET /api/activity` 约每 1.8 秒更新，只汇总工作区、会话标题和状态，不加载所有会话正文，也不会把不同工作区的资料或指令混入模型上下文。完整聊天记录仍按选中的会话查询。

## 任务分派与成果交接

在 `.env.local` 加入以下配置并重启，页面将出现测试席位选择和“工作待办”：

```dotenv
LAB_SEAT_ID=test-seat
LAB_TEST_SEATS='[{"id":"test-seat","name":"席位 A"},{"id":"seat-b","name":"席位 B"}]'
```

配置必须包含旧 `LAB_SEAT_ID`，旧会话和工作区 ID 不迁移。仍只运行一个服务；测试席位可主动切换，不可作为公网登录权限。

1. A 在工作待办中分派目标和文件，预览实际固定副本后确认；也可在对话中要求 Agent 分派，由确认卡片批准。
2. B 查看并明确签收，选择新建办理会话或关联同项目的空闲会话。资料可导入自己的目录，使用既有 Pi 文件工具和脚本处理。
3. B 选择一份成果文件提交，确认后 A 查看固定版本并验收或退回。退回意见会进入 B 后续对话的工作信息；修改重提交保存新版本。

各席位文件和聊天独立，仅交接的文件副本对双方可见。普通文件不新增状态机；工作状态为待签收、办理中、待验收、已退回和已完成。工作完成后仍可在“全部”中查看。分派不自动运行对方 Agent，待验收也不占用运行资源。

结果不明时使用“查询结果”核对，勿重新创建同一交接。页面准备和 Agent 确认通道不能互相绕过。重启会使尚未提交的准备失效，已提交版本及回执保留；不重放旧工具。可通过文件面板或 `@` 引用明确要处理的文件；上报仍需业务确认。

真实验收用 `npm run probe:handoff`；需要已配置的模型与同机 Docker，自动使用独立临时数据，输出证据路径。此命令不发布或重启正式服务。备份时停止服务并保存整个 `LAB_DATA_DIR`，包括新协作数据库及副本。

文件／Skill／角色组合输入的真实验收使用 `npm run probe:references`，同样使用独立临时数据及现有模型、Docker 配置，核对实际委派、文件读取、方法使用和重新打开后的历史。不会启动另一个正式实例。

## 模型设置

业务席位在输入框底部选择已开放的「平台－模型」，每个对话分别保存，刷新或服务重启后保留。回复或排队期间不能切换。停用模型不删除原会话，可以改选其他可用模型继续。

管理员席通过「设置 → 模型管理」选择平台，在平台详情内维护连接和模型。平台配置名称、HTTPS 地址、协议、API Key、兼容默认值及启用状态。模型关联平台，配置显示名称、远端模型 ID、容量、已核实的思考能力及兼容覆盖。支持 Pi 原生 OpenAI Chat Completions 与 Anthropic Messages。旧业务席位的 `--manage-model` 标志不再授予管理权限。所有配置保存均检查全局版本与运行状态，成功后下一宿主请求生效。

在「添加平台」选择 Kimi Code，预填 `https://api.kimi.com/coding/` 和 Anthropic Messages。保存连接后，进入该平台详情。点击「选择模型」勾选 `kimi-for-coding`（K2.8 Preview），预设使用 `low` 思考。先核实账号支持的型号、上下文及输出容量和用途，再启用平台与模型。Kimi Code 的在线目录仍待实际 API Key 验证。

已知提供目录的内置平台会预填目录路径。自定义平台可在「平台高级设置」填写该站点已确认支持的目录路径，服务端支持 `data[].id` 格式。保存连接和 Key 后，在平台详情点击「获取模型」并勾选添加。导入模型默认停用，管理员可逐个核实能力和用途。目录不可用或缺少目标型号时，可以通过「手动添加」直接填写模型 ID。

API Key 只写，留空保留同一服务商、地址和协议的已存密钥。更改有密钥的平台的这些字段时，请重新填写密钥。首次保存写入 `LAB_DATA_DIR/model-settings.json`（权限 `0600`），后端在同一文件内管理凭证引用和密钥。兼容旧 schema 1–6，首次写入迁移到 schema 7，保留已存密钥、稳定 ID 和会话选择。仅靠环境变量提供密钥的旧平台需要管理员在网页补填，环境文件仍可用于非密钥部署参数。回退旧程序需配对恢复停服配置备份。

在平台详情点「删除平台」，确认后删除该平台、API Key 和关联模型。历史对话与草稿保留，原先选了这些模型的对话需要改选。系统默认模型迁移到其他平台后，才可以删除原平台。

无凭证、容量不完整、用途未确认或停用时模型均不可选。后台作业与新会话仍使用既有默认模型。保存冲突或结果不明时先读取最新配置再操作。

Kimi 使用 Pi 原生系统提示与历史转换，不复制额外规则提醒。已验证的 DeepSeek 端点和模型组合暂保留请求内瞬时提醒，压缩不注入；连接器的澄清指引对所有平台都进入原生系统提示。真实模型行为验收与离线请求构造验收分别记录，长期收敛见 [issue #4](https://github.com/pulpcode/berserk/issues/4)。

## 子 Agent 与角色配置

可以要求“委派合适的子 Agent 分析两份资料，再由你综合”，或者“请另一个 Agent 检查这份草稿的依据和遗漏”。主 Agent 按任务选择角色，通过 `subagent` 工具委派；普通聊天无需委派。

预置 `analyst` 负责资料分析，`reviewer` 负责内容检查，后者还可读取检查 Skill。一次工具调用委派一个任务，可以先后选择不同角色。子 Agent 有独立上下文，父会话只接收最终结果；子会话原文不会自动拼入父上下文或参与父压缩。

对话中的子任务卡显示角色、状态，并可展开查看任务和结果。子完成后主 Agent 继续处理；点击当前“停止”结束整次处理。刷新不重新委派，子会话不加入普通会话列表。

角色文件位于 `fixtures/agents/*.md`，例如添加一个无工具的文本整理角色：

```markdown
---
name: formatter
description: 按要求整理给定文本的结构和格式
tools: []
---
仅整理任务中给出的内容，保留原意，不添加未经提供的事实。
```

name 唯一，description 描述职责，正文为角色指令；tools 支持逗号分隔文本或 YAML 数组。可声明的工具为 source_list、source_read、instructions_read、skill_read、read、ls、find；文件只读工具需要执行镜像，不支持写入、Shell 或再次委派。工具必须显式声明，无工具用 `[]`；角色文件为 UTF-8，单份不超过 64 KiB。错误配置会明确提示，不回退为全量工具。

角色目录在每次用户请求开始时加载并固定，文件新增／修改／删除在下一请求生效。角色共用父请求模型，不能在文件里配置 model；网页角色管理、独立角色模型、并行／chain、递归和后台独立运行后置。

## 文件存储与旧版本迁移

服务端数据根目录为 `LAB_DATA_DIR`，默认本工程 `.local/`：

```text
.local/
  model-settings.json          # 网页保存的模型配置，包含服务端密钥（可选）
  workspace-index.json          # 工作区及会话归属
  .workspace-initialized        # 初始化标记
  migrations/workspace-v1.json  # 旧版本迁移记录（如执行过）
  workspaces/<id>/AGENTS.md     # 当前工作区指令
  workspaces/<id>/sources/      # 每区独立的两份测试资料
  workspaces/<id>/files/        # 席位持久工作目录：上传、脚本、中间文件和成果
  file-storage/<id>/uploads/    # 上传状态与实际保存路径
  file-storage/<id>/staging/    # 未完成传输，不对 Agent 开放
  file-storage/<id>/downloads/  # 聊天下载卡的固定副本
  file-storage/<id>/executions/ # 持久命令日志，在容器内只读映射为 /logs
  collaboration/collaboration.sqlite # 工作状态、提交、准备单与回执（双席位模式）
  collaboration/files/<id>/content    # 不可变交接副本，不挂载给沙盒
  sessions/                    # 原有 Pi 原生会话文件，位置和 ID 不变
  subagents/<parent>/<child>/   # 内部子会话的 Pi 原生历史
  agent/                       # 受限内核目录
```

通用指令和两个固定 Skill 位于本工程 `fixtures/common`、`fixtures/skills`；不会自动加载开发机全局配置或仓库根 AGENTS.md。`.env.local`、`.local/`、`.backups/`、构建和测试产物均被 Git 忽略。密钥仅在服务端使用。

升级已有 W01-1 数据前，先停止所有使用该目录的 API 服务。下面的备份路径应选一个尚不存在、位于源目录之外的位置；将示例替换为实际绝对路径：

```bash
npm run migrate:workspace -- --data-dir /absolute/path/harness-lab/.local --backup-dir /absolute/path/backups/harness-before-workspace --dry-run
npm run migrate:workspace -- --data-dir /absolute/path/harness-lab/.local --backup-dir /absolute/path/backups/harness-before-workspace --apply --service-stopped
```

`--dry-run` 只检查；`--apply` 先复制整个停服数据目录，核验后登记默认工作区。旧原生文件不重写，不调用模型；无法解析的文件保留并记入报告。中途失败时保留备份和报告，使用相同参数重试。索引损坏或丢失不会通过扫描历史猜测重建。

回退时停止新版本，将升级前备份恢复到另一个独立目录，由旧版本通过 LAB_DATA_DIR 指向恢复目录。保留升级后目录及新增指令、会话供核对；不要直接用旧版打开升级后的活动目录，也不自动合并新旧数据。

已有工作区索引 v1 需要升级为任务／席位索引 v2，同样先停服，使用新的独立备份目录：

```bash
npm run migrate:seats -- --data-dir /absolute/path/harness-lab/.local --backup-dir /absolute/path/backups/before-seats --dry-run
npm run migrate:seats -- --data-dir /absolute/path/harness-lab/.local --backup-dir /absolute/path/backups/before-seats --apply --service-stopped
```

升级只增加归属与普通文件目录，不重写聊天历史。默认把原有工作区归到 `test-seat`，每个原工作区保留独立任务范围；使用其他测试席位时，迁移的 `--seat-id` 必须与服务端 `LAB_SEAT_ID` 一致。

## 文件作业与执行环境

W01-5 已接入文件功能，真实 Ubuntu 容器验收状态见[阶段记录](../../.trellis/tasks/09-17-w01-5-artifact-versions/research/validation-results.md)。

- 输入框加号或拖放上传文件；上传完成即成为当前席位工作目录中的普通文件。同名文件自动改名，不覆盖原文件。移除消息附件只移除引用，文件仍在工作区。
- “文件”面板浏览目录、搜索、引用、预览或下载当前文件。Markdown 不加载外部图片或执行 HTML；HTML／SVG 仅按文本预览；其他格式下载查看。PNG／JPEG 预览限制为 10 MiB、8192 边长和 1600 万像素。
- 发送时需要说明处理目标，文件内容由 Agent 按需读取或编写脚本解析。可要求“分析这份 CSV，生成图表与 Word 报告，并提供下载”。当前模型不直接理解图像。
- 同一工作区多会话并行，共享目录。修改同一文件可能互相覆盖；本期不自动合并、不建立 worktree。不同席位使用不同目录。
- Agent 用 file_output 交付文件后，聊天展示下载卡，指向固定副本；后续修改或删除工作目录中的文件不会改变这张卡的内容。此功能不包含上报、审批或业务成果状态。
- 停止只清理当前请求容器和子进程，已经写出的文件保留；不自动重放失败命令。原生长输出日志归档到持久目录，可从后续请求的 `/logs` 读取。

在 Ubuntu 应用目录构建镜像（构建时需要下载基础镜像和依赖）：

```bash
docker build -t berserk-file-runtime:java17-1 execution-image
npm run probe:execution
```

运行时默认无网络、非 root、只读根目录；只挂载当前席位工作目录和只读日志。模型/API Key、原生会话和工作区索引留在应用宿主，不注入容器。Docker 不可用时文件执行明确失败，不回退宿主执行；普通聊天和文件管理仍可使用。应以普通用户运行应用，容器 UID/GID 默认跟随应用用户；配置其他 UID 时须先保证挂载目录读写权限。

| 环境配置 | 默认值 | 用途 |
| --- | --- | --- |
| LAB_SEAT_ID | test-seat | 服务端固定席位 |
| LAB_EXECUTION_ENABLED | true | 是否注册容器文件工具 |
| LAB_EXECUTION_IMAGE | berserk-file-runtime:java17-1 | 已构建的本地镜像 |
| LAB_EXECUTION_CPUS / LAB_EXECUTION_MEMORY_MB / LAB_EXECUTION_PIDS | 2 / 1024 / 128 | 单请求容器资源 |
| LAB_EXECUTION_UID / LAB_EXECUTION_GID | 应用进程 UID/GID | 非 root 容器身份 |
| LAB_MAX_FILE_BYTES / LAB_MAX_ATTACHMENTS | 104857600 / 20 | 单文件传输与单条消息附件上限 |

执行容器根目录 tmpfs 限制为 256 MiB；单命令输出和 read 整文件读取有边界。持久 bind mount 不提供硬磁盘配额，应监控服务器磁盘空间。每个请求启动独立容器，请求结束销毁；应用启动清理同实例残留容器，不恢复执行。

服务器部署时，代码、应用、持久数据和 Docker 放在同一 Ubuntu 主机；不要将 Mac 的路径直接交给远程 Docker daemon。服务器运行 `npm run build`，再运行 `PORT=4315 npm start`，然后在本机终端建立同端口转发：

```bash
ssh -N -L 4315:127.0.0.1:4315 tencent-server
```

浏览器访问 http://127.0.0.1:4315 （使用独立本地端口，避免与本地开发服务冲突）。

如需开发组通过 IP 直连测试，可在正式登录模式下设置 `LAB_LISTEN_HOST=0.0.0.0` 和 `LAB_PUBLIC_ORIGIN=http://服务器IP:4315`，并放行对应 TCP 端口。外部 Host 和 Origin 仅接受该明确配置，原 loopback 入口继续可用；匿名测试模式禁止启用外部入口。该方式使用明文 HTTP，仅用于已确认访问范围和备案适用条件的测试；长期公网服务应配置 HTTPS。前端 UUID 通过共享 `random-uuid.ts` 在 HTTP 下使用 `crypto.getRandomValues()`。SSH 凭证只保存在本机 SSH 配置中；API Key 仅写入服务器 `.env.local` 或受控模型设置，均不提交 Git。

发布源码包必须包含 `public/`；Vite 会将其中的 Logo 和 favicon 复制到 `dist/`。替换线上 `dist/` 前核对这批静态文件完整；发布后检查 `/brand/axon-app-icon.svg`、`/brand/axon-wordmark.svg` 和 `/favicon.ico` 的 HTTP 状态、图片类型及内容，不能只检查首页和 JS 文件。

## 上下文压缩与运行控制

长对话使用 Pi 0.85.1 默认自动压缩：旧内容生成文本摘要，近期内容按 token 保留。特别长的一轮可压缩前半段。触发位置由 Pi 决定，可能发生在发送前、工具循环中或本轮结束时；遇到上下文溢出，Pi 可执行一次压缩恢复。摘要不用项目自定义提示词。

页面显示“正在压缩上下文”。原始消息和工具结果保留，摘要追加到同一原生会话文件；模型后续使用最近有效摘要与保留原文。通过“查看最近压缩摘要”入口可以查看摘要、原文保留起点和可获得用量。摘要详情只读，不启动模型调用。纯摘要完成不会产生未读蓝点。

AGENTS.md 继续独立加载：下一次发送读取最新版本，同一次请求使用固定快照。项目不会将完整 AGENTS 再注入摘要调用。Pi 默认会将过长工具结果在摘要输入中截短到 2,000 字符，磁盘和网页历史仍保存原文。默认摘要不保证无损，关键数据需按具体业务另行设计保存方式。

停止会取消回答、摘要或重试等待，等待在途操作收敛后显示结果。已提交的文件更新和摘要不回滚；下一次发送重新检查是否需要压缩。最终摘要失败会明确提示并结束本次请求。正常结束后可重启续聊；未完成的请求不自动重放，损坏原生文件会被保留并禁止续跑。

模型设置提供上下文容量 C、模型最大输出量 M，以及高级参数：压缩预留量 R、近期保留量 K。它们是模型能力和 Pi 原生参数，不能当作精确的剩余 token 计数。要求 M≤C、R+K<C，不要求 M≤R。普通窗口默认 R=16,384、K=20,000，小窗口自动缩小。

已核对的 DeepSeek Flash 官方端点预设 C=1,000,000、M=393,216。其他模型或代理地址需填写真实能力；不明时保留草稿并拒绝发送。更换模型身份不会继承上一模型的容量。旧 schema 1–6 可读取，保存时写 schema 7。旧设置中容量的环境补缺只适用于同一模型身份。

| 配置 | 默认值 | 意义 |
| --- | --- | --- |
| LLM_HTTP_IDLE_TIMEOUT_MS | 300000 | 单次模型流连续无进展的时限；0 关闭空闲计时 |
| LLM_REQUEST_TIMEOUT_MS | 不设置 | 单次模型调用时限；未设置时沿用提供方 SDK 默认 |
| AGENT_RUN_TIMEOUT_MS | 0 | 整轮总时限，0 表示不限时；正值覆盖准备、模型、工具、摘要和重试 |
| LLM_CONTEXT_WINDOW | 官方预设或未知 | 尚无网页配置时使用的模型真实上下文容量 |
| LLM_MAX_OUTPUT_TOKENS | 官方预设或未知 | 模型真实最大输出能力，不是每轮任务总额度 |
| LAB_DATA_DIR | .local | 服务端持久化目录，相对本工程目录 |

默认不限制累计工具调用数、模型尝试数或整轮时长。旧 REQUEST_TIMEOUT_MS、MAX_TOOL_CALLS、MAX_OUTPUT_TOKENS 只提示迁移，不再生效，用户环境文件不改写。次数和实际用量用于观测，缺失 usage 显示未知。

正常回答沿用 Pi 的模型输出额度和剩余空间裁剪；摘要沿用原生摘要额度，不统一限为 2,048 token。瞬时错误采用 Pi 原生重试策略，最多额外 3 次；提供方重试关闭，避免叠加。工具可由宿主声明独立时限，当前本地文件工具不附加统一时限；写效果未知时停止并要求核对。

通用指令上限 4 KiB、工作区指令 16 KiB、单 Skill 16 KiB、单份资料 32 KiB，均按 UTF-8 字节计算，超限报错。DeepSeek Flash 显式关闭 thinking。Pi 价格占位值不能当作实际费用。

原有 source.list/read、instructions.read/update、skill.read 继续可用；文件作业增加 Pi 原生 read、write、edit、bash、ls、find 与 file_output。文件及命令只在请求容器中执行；宿主内置文件／Shell 工具与扩展自动发现保持关闭。

## 验证

```bash
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm run build
npm run probe:execution
# 以下命令调用真实模型并消耗额度
npm run probe:files
npm run probe:files-continuation
npm run probe:compaction
npm run probe:subagent
npm run probe:workspace
npm run probe:live -- --case C02
```

普通测试使用确定性模型流，实际运行 Pi 会话、工具和原生历史；浏览器回归使用受控 API 响应。`probe:workspace` 在独立临时目录执行迁移、真实 HTTP/SSE 模型调用、独立进程重启，以及真实 Chrome 页面保存与冲突处理，输出证据路径、请求结果和实际 token 用量，不使用用户当前会话目录。

`probe:execution` 要求真实 Linux Docker 和已构建镜像，验证文件格式、容器隔离、并行及停止，无模型调用。`probe:files` 使用独立数据目录、真实模型和容器验证上传后的脚本处理、修改、固定下载副本、只读子 Agent 与重启；`probe:files-continuation` 验证原生压缩后继续处理原文件，以及停止真实长命令和后续读取。两个文件探针的单轮 600 秒时限仅用于诊断，不改变产品配置。

`probe:compaction` 使用独立临时目录及真实 DeepSeek，验证最新纠正、连续压缩、原文保留、摘要中停止和独立进程重启。只调整隔离目录的 R/K 提前触发，不伪造模型容量；探针单轮 300 秒时限不影响产品默认。真实验收没有 10 条请求总量限制。

macOS 优先使用已安装的 Chrome；其他环境需先准备 Playwright Chromium（例如 `npx playwright install chromium`）。真实探针保留临时目录用于核对，证据中的初始旧历史明确标记为合成测试数据。

`probe:subagent` 在独立临时目录验证真实角色选择、资料分析／内容检查、同轮先后委派、停止及独立进程重新加载；不使用用户会话目录。构建后可通过 `npm run probe:subagent -- --browser <证据目录> <父会话ID>` 查看真实历史的网页展示，验证展开、375px 布局和刷新无重发。探针单轮 300 秒时限仅用于验收。

官方依据：[Pi SDK v0.85.1](https://github.com/earendil-works/pi/blob/v0.85.1/packages/coding-agent/docs/sdk.md)、[DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/)。

## 业务任务与账号入口

新服务先准备一份席位清单，保留实际需要的席位。按下文现有离线命令初始化数据和开通入口，然后按 [Axon 部署规范](../../docs/axon-deployment.md#席位配置与部署核对) 运行 `npm run seats:check`。清单不创建账号，也不授予现有功能权限。

正式启动默认要求登录。一个启用的业务账号固定绑定一个席位；任务空间的说明对启用席位可见，文件／会话仍按任务 × 席位分别保存。个人空间仅所属席位可访问和管理，每个启用席位均可创建自己的空间。任务空间内的工作分派、成果提交与验收继续使用原有确认流程。

系统“管理员”使用独立账号，无需绑定任何席位。总体席继续承担业务职责；其名称、任务或模型权限均不会授予管理员身份。管理员与普通业务用户共用“下拉选择身份＋密码”的登录表单；管理员作为用户选项，登录后进入同一 Axon 界面的能力中心，专家页提供“创建专家”入口。管理员可新建对话并使用账号独有的个人空间和文件，不访问公共任务空间或其他用户的私有资料。管理员账号仍不绑定业务席位，其个人范围不加入业务席位目录。能力中心共用专家、技能、连接器三类页面；技能支持受控内置目录与R3组织技能包，连接器未接入时展示真实空状态。

已有登录数据需先停止服务，完成完整备份和独立账号迁移。迁移仅保留原有账号、密码、业务权限与显式管理员授权，不自动创建管理员。新安装若只需管理员，先执行 `initialize` 准备空登录目录，不创建虚拟席位，然后同样迁移和开通：

```bash
# 仅全新、尚未初始化的登录数据根需要这一行
npm run access:admin -- initialize --data-dir /绝对路径/数据目录 --service-stopped
npm run migrate:access:administrators -- --data-dir /绝对路径/数据目录 --backup-dir /绝对路径/独立迁移备份 --dry-run
npm run migrate:access:administrators -- --data-dir /绝对路径/数据目录 --backup-dir /绝对路径/独立迁移备份 --apply --service-stopped
npm run access:admin -- administrator --data-dir /绝对路径/数据目录 --username system-admin --name 系统管理员 --service-stopped
```

管理员密码仅通过交互终端隐蔽输入，不接受命令行或管道，也没有默认密码。迁移中断时登录服务会拒绝启动；使用原数据根和同一备份参数重试。迁移后的账号库 schema 为19—24，旧程序不能打开；回退须配对旧程序与迁移前完整数据备份，并另行保留新数据。`capabilities:admin grant|revoke|list` 兼容管理同一系统管理员角色，角色存储为账号级 `account_roles`，不属于业务席位。

本期不迁移难以对应的旧实验项目。需要重新初始化时，先停止服务，再备份完整数据根：

```sh
npm run access:admin -- reset --data-dir /绝对路径/数据目录 --backup-dir /绝对路径/独立备份目录 --service-stopped
```

命令将旧目录完整移动到备份位置，并准备空数据目录；只复制模型设置。已有备份不会被覆盖。需要回退时先保留新数据，再用旧程序和原备份恢复。**不要对正在运行的数据根执行维护命令。**

在实验目录内开通账号（密码由终端隐蔽输入两次，不放在命令参数或对话中）：

```sh
npm run access:admin -- account --data-dir /绝对路径/数据目录 --username operator-a --name 席位A用户 --seat seat-a --seat-name 席位A --manage-tasks --service-stopped
npm run access:admin -- account --data-dir /绝对路径/数据目录 --username operator-b --name 席位B用户 --seat seat-b --seat-name 席位B --service-stopped
```

`--manage-tasks` 授权该席位创建、编辑、归档和重新开启所有任务空间的说明，不受创建席位限制；未获授权的席位即使曾创建任务，也不能管理这些说明。该权限不允许读取其他席位的文件／会话或个人空间，不改变工作分派与验收的参与者权限。旧参数 `--create-public` 与 `--manage-tasks` 相同。共享模型配置由管理员席通过「设置 → 模型管理」维护。已有的 `--manage-model` 标志仅为兼容保留，业务席位仍可在自己的会话里选择开放的模型。

场景控制使用独立的 `controlScenarios` 席位能力：新席位及旧数据迁移均默认关闭，不从任务、来源、模型或总览管理权限推导。离线 `account` 命令可显式传 `--control-scenarios` 授予、`--no-control-scenarios` 撤销，两者不能同时使用；省略这两个新参数会保留既有场景授权。与原账号维护命令一致，保存账号需要重新输入密码并使旧登录失效。实际导演页面和控制接口还需校验配置指定的导演席；授予此能力本身不授予业务审批、来源管理或公共任务管理权。

独立能力的认证库版本为13—18，分别保留原7—12的可选模块布局；后台、持续研判与标绘迁移会保留这一版本代际。升级前备份整个数据目录；回退必须恢复匹配旧代码的数据备份，不用旧程序打开新增能力后的数据库。

首次开通生成被 Git 忽略的 `.env.auth.local`，包含数据目录和随机签名密钥；`npm start`／`npm run dev:api` 会加载它。密码只以加盐 scrypt 摘要存储。同用户名再次运行是重置密码和能力，会使旧登录失效；账号不可在此命令中换席位。停用使用 `disable --username operator-b --data-dir ... --service-stopped`。正式配置请移除原 `LAB_TEST_SEATS`，不得与登录模式同时启用。

| 配置 | 用途 |
| --- | --- |
| `LAB_AUTH_MODE=login`（默认） | 正式账号入口；缺签名密钥或启用账号时拒绝启动 |
| `LAB_SESSION_SECRET` | 至少 32 字符，维护命令随机生成，不提交仓库 |
| `LAB_SESSION_HOURS=8` | 绝对登录有效期，不限制 Agent 执行时长 |
| `LAB_AUTH_MODE=test` | 仅供独立测试数据，允许原固定／测试席位接口；不提供认证 |

当前仍仅监听本机，通过已有 SSH 同端口转发访问。Cookie 的 HTTP 例外仅用于此本地连接；此实现未扩大为公网 HTTPS 部署。

退出会清理本页未发送内容与附件引用；已接受的 Agent 处理继续，重新登录后可查结果。不同账号并行验收应使用独立浏览器配置或隐身会话；同一浏览器标签页共享登录。

`npm run probe:access` 使用新临时数据根运行真实模型与 Docker 的任务上下文、席位文件隔离、重启续聊验证；不启动生产监听器，不打开生产会话库。权限与登录主要由 `tests/access.test.ts` 和 `tests/e2e/access.spec.ts` 确定性验收。

## 信息处理与席位投递

登录模式下可选启用本功能：接收来源文本／文件，Pi 后台预处理后投递一个或多个席位；席位人员再选择进入对话，或明确提交后台分析。对话入口只准备资料和草稿，不自动发送。后台分析沿用本席位所选任务的文件，执行完可继续原会话。

先复制 `config/background.example.json` 到受控的本地配置文件，核对来源、处理方案及实际席位 ID。在被 Git 忽略的环境文件中设置：

```dotenv
LAB_BACKGROUND_CONFIG=/绝对路径/background.json
# 至少 24 字符的随机来源凭证；由部署人员设置，不提交 Git
MATERIAL_FEED_TOKEN=填入随机凭证
```

配置的 `enabled:false` 使首次来源接收和队列均暂停。之后网页开关持久保存，重启不会用配置值覆盖。`concurrency` 控制后台作业数，`modelConcurrency` 控制进程内真实模型调用数，`backlogLimit` 统计未匹配信息和排队作业。来源凭证只能提交该来源，不能登录席位或管理规则。

停服备份数据根后，给账号或席位授予指定来源的信息中心权限：

```sh
npm run background:admin -- grant --data-dir /绝对路径/数据目录 --source material-feed --account a --permission manage --service-stopped
# 只读观察权限将 manage 改为 view；按席位授权将 --account a 改为 --seat test-seat
npm run background:admin -- list --data-dir /绝对路径/数据目录 --service-stopped
```

授权者在工作台左侧进入“信息处理中心”，导航保持常驻。默认后台作业看板按“排队中、执行中、执行完成、异常／已停止”分列，可切换列表、按来源与关键词筛选、分别翻页，点击作业查看详情。信息记录按每次作业展示对应投递；“处理与投递规则”保留现有配置入口。普通席位通过“收到的信息”查看各自收件；信息中心权限不授予其他席位的私有分析内容。

集成入口使用 `Authorization: Bearer <来源凭证>`：

- `POST /api/integrations/:sourceId/uploads`，JSON `{name,size}`；随后 `PUT /uploads/:uploadId/content` 上传 `application/octet-stream` 字节。
- `POST /api/integrations/:sourceId/events`，JSON `{sourceMessageId,title,text,uploadIds?,subjectId?,occurredAt?}`；纯附件消息传空 `text`。
- `GET /api/integrations/:sourceId/events?sourceMessageId=...` 查询已接受回执。

同一消息重送沿用 `sourceMessageId`；同键同内容返回原回执，同键异内容返回 409。无启用规则的信息会保存为待匹配，不启动模型；管理人员明确补处理后才入队。投递失败可单独重试，预处理不会重跑。

前后台共用命令规则。普通同目录 `cd` 和文件检查的简单通配可执行；后台遇到待审命令时，该命令不执行，Pi 收到工具错误后可选择获准步骤继续，不创建确认卡或自动转为前台工作。普通对话仍使用现有确认卡。命令检查不审计脚本全部效果，不保证所有等效文件修改都经过审批。

“执行完成”表示 Agent 正常结束，不保证业务目标全部达成；部分结果或无法完成的正常答复也可能投递。查看详情可分别核对实际答复、受阻命令和投递结果。技术失败、取消和中断不新增结果投递；旧失败记录保持原状。明确重新预处理会创建新作业，沿用原输入和规则快照，不增加权限。

信息处理增量最初使用 schema v3；当前背景数据使用 schema v8（含任务关联、补充投递审批及信息处理记录），仅认证数据使用 v7，Pi 原生历史不迁移、不另存一份聊天。文件位于 `background/events`（固定正文）、`background/files`（固定输入与交付副本）、`background/jobs/<id>`（预处理工作文件、原生会话和日志）；人员分析仍在原任务 × 席位目录。运行中异常退出后标为中断，不自动重放工具；排队项重启后重新校验再领取。

`npm run probe:background` 使用临时账号／任务和新临时目录，调用真实模型与 Docker 验证上传、Python 处理、双席位投递、前台接手、后台分析及续聊，并完成 A 分派两份附件、B 签收修订并提交 A 的流程。`npm run probe:background -- --feedback` 单独验证后台命令受阻后继续读取。两者保存 `validation.json`，不启动生产监听器，不自动批准 shell；交接验收只确认脚本核对过的本次合成工作。发布需另行更新服务；回退前保留新收到的数据，使用匹配的旧程序与完整备份。

## 多源上下文能力验证

本阶段验证真实 HTTP 接入、任务关联查询、综合研判和结果后的提问与处理。模拟道路、车辆、资料范围与固定接收席位仅用于验收，不代表后续业务模型或能力边界；未实现地图、路网拓扑、动态路由或权限管理门户。

- `fixtures/context-config.example.json`：系统适配及固定资料范围；复制到本地配置后，以绝对路径设置 `LAB_CONTEXT_CONFIG`。缺省不启用查询；无效配置令相关能力不可用，普通对话继续可用。
- `fixtures/background-context.example.json`：两类来源和综合分析 Profile。按现有后台配置方式设置 `LAB_BACKGROUND_CONFIG`，两份入站来源令牌与 `MOCK_CONTEXT_API_TOKEN` 查询令牌分开配置；席位 ID 应与真实账号一致。来源权限及启用规则仍通过现有管理入口设置。
- `npm run mock:context`：独立模拟 HTTP 服务。推进数据、生成通知及发送方法见 [模拟服务说明](scripts/mock-context/README.md)。新通知仍 POST 到原有集成接入接口。
- 任务管理中的业务引用、区域、时间和主题均可留空。公共任务按当前管理权限维护，私有任务属于自己的席位。查询只返回任务元数据，不读取其文件或聊天。
- 前台主 Agent 和获准 Profile 可使用 `information_search`、`information_read`、`situation_query`、`task_search`、`task_read`；宿主执行 HTTP 查询，沙盒网络及只读 Agents 权限保持原状。查询原文在 Pi 历史中保存，作业及收件详情可展开查看。
- 收件中的“提问与处理”用于基于已有结论追问或开展工作。所选任务是会话和文件保存位置，不限制问题涉及哪些任务；准备会话不会调用模型。

`npm run probe:context -- E1 E2` 使用 `.env.local` 中现有模型，在独立临时目录创建合成任务和两席位，真实调用模型及模拟 HTTP。不修改已有数据或线上服务。省略参数运行全部场景（包括条件互换、未知对象、来源不可用和旧通知晚到）；输出证据目录、作业 ID、实际查询和回答。自动断言只检查执行与查询链路，研判质量还需阅读回答及来源核对。单独验证旧通知晚到可运行 `npm run probe:context -- late-notice`。该查询验证无需 Docker，也不替代既有脚本/文件沙盒验收。


### 统一工作待办与工作总览

正式登录后，`/work` 合并席位间工作交接和已投递外部信息。信息须由接收席位明确“标记已处理”，可重新列入待处理；打开阅读、系统分析成功或工作交接完成均不替代该操作。同一投递重试保留原状态；新的分析投递独立计数，多个任务关联不复制收件。对话的待回应和异常提醒直达原会话；处理中、新回复、待确认分别在对话列表显示转圈、蓝点和橙黄色点。

`/overview` 沿用原来源权限查看信息流转与处理运行。跨席位公共工作摘要另需显式 `viewWorkOverview`，不会因席位名称或任务管理权限自动获得，也不授予交接正文、文件或私有对话访问。离线账号管理 `account ... --view-work-overview --service-stopped` 可授予该能力；省略此参数时关闭。工作操作仍限原发起者和承办者。

升级前停止服务并备份整个数据目录。认证独立数据升级为 schema v7；已启用背景数据升级为 v8（审批、处理表、席位职责和默认关闭的总览能力），首次启用背景也升级为 v8。已有 delivered 收件标为“历史未登记”，在全部列表可查，不伪造历史处理事实；在途记录首次送达后仍是待处理。数据库版本和缺失表/列经过各入口校验，不静默重建。回滚须恢复匹配的旧代码及整份备份，不能仅降级二进制或数据库。补充投递审批按现有规则、指定审批席位与来源权限接入同一待办和总览；未启用时不阻塞基础流程。

## 四席位与补充投递审批

固定接收名单仍由规则确定，成功分析后照常投递。开启补充建议的规则会将候选席位职责提供给同一 Pi 作业；Agent 提出的名单须由指定总体席批准，不自动发送。等待批准只保留数据库记录，不占用后台执行资源。审批与送达状态分别展示。

配置示例：`fixtures/background-seat-routing.example.json`（含总体席 ID、双源 Profile 和工具），搭配 `fixtures/context-seat-routing.example.json`（四席位的演示资料访问范围）。两者分别供 `LAB_BACKGROUND_CONFIG`、`LAB_CONTEXT_CONFIG` 使用；修改实际地址及环境变量引用后再启用。示例不自动创建账号或规则，也不会修改旧 A／B 数据。

| 账号建议名 | 席位 ID | 名称 | 职责文件 |
| --- | --- | --- | --- |
| overall | seat-overall | 总体席 | fixtures/seat-responsibilities/overall.md |
| intelligence | seat-intelligence | 情报席 | fixtures/seat-responsibilities/intelligence.md |
| planning | seat-planning | 筹划席 | fixtures/seat-responsibilities/planning.md |
| situation | seat-situation | 态势席 | fixtures/seat-responsibilities/situation.md |

用现有 `access:admin account` 开通账号，总体席加 `--manage-tasks`（模型由独立系统管理员维护），其他席位不加。然后在服务停止时统一维护职责，例如：

```sh
npm run access:admin -- seat --data-dir /绝对路径/数据目录 --seat seat-overall --seat-name 总体席 --responsibility-file fixtures/seat-responsibilities/overall.md --service-stopped
```

按同样方式维护另外三席。此命令不改密码或注销会话；名称、职责实际改变才增加职责版本。旧空职责席位可继续使用原功能，但不能作为智能补充候选。给总体席授予对应来源 `manage` 权限，例如：

```sh
npm run background:admin -- grant --data-dir /绝对路径/数据目录 --source mock-intel-source --seat seat-overall --permission manage --service-stopped
```

态势来源同样授权。启动服务后，在“处理与投递规则”中选择固定接收席位，并开启补充建议、选择候选；职责只读展示。候选受来源和资料权限限制，不能包含固定接收席位或总体席。

总体席在“工作待办”或“工作总览 → 待批准投递”查看分析与建议，可在候选内调整并批准，或不予补充。每项分析只作一次决定；已批准不代表已送达，发送失败沿原投递入口重试，无需重跑模型。普通收件可展开“为何收到”。

真实模型验证：`npm run probe:recipients` 使用独立临时目录、合成四席位和资料，保留全部调用及判断；不会部署、发送生产消息或改写模型结果。工具调用通过、审批通过和判断质量分别记录；不进行多种分析架构的对比实验。


## R3 技能包

管理员点击“创建专家／创建技能”，在同一方式弹窗中选择手动创建或通过 Skill 创建。后者进入与侧栏相同的新对话草稿页，在页面中选择或新建授权空间，通过原 Skill 标签中的 expert-manager／skill-creator 和原操作确认保存真实草稿；保存后留在对话，主动打开原管理。打开页面或选 Skill 不会创建会话；首次发送才沿原机制创建。同一空间保留自己的草稿和附件，切换空间不搬附件。也可在已有本人个人对话通过原 Skill 选择或明确请求发起创建／修改，一次操作一个目标；管理请求只提供受控草稿工具，不提供发布、授权、Shell或业务写入。手动创建和技能导入保留，不依赖模型。手动新建技能先填写名称、简介和可选使用说明，确认后一次创建完整草稿；取消不写入。内容保存成功后进入使用范围，保存范围后进入检查与发布并检查格式；发布仍须明确确认，成功后查看发布历史。保存失败或冲突时保留输入和当前步骤。日常方法编辑使用表单，包内文件及原始源码可展开编辑，保留导入的扩展字段和资源；归档技能在管理员目录的“已归档”中折叠展示。

能力中心的技能页提供创建、复制、Markdown/单技能ZIP导入、文件草稿、格式检查、自动静态扫描、可选隔离试用、发布、历史、使用范围及普通启停。内置技能只读可复制，保留原中文显示名与旧正文/摘要；组织技能固定完整包修订，脚本或模板变更也改变包摘要。发布无需成功扫描或试用记录，基础格式、完整性、当前管理员与发布基线仍须有效。专家隔离试用同样可选，未试用或试用未通过不单独阻止发布；当前配置检查、风险确认、使用范围、发布说明及管理员发布确认仍必需。

组织技能的业务使用范围为未开放/全部业务席位/指定席位。无席位管理员可管理、隔离试用，并在自己的个人对话中使用已发布且启用的组织技能，无需先向业务席位开放。草稿、停用/归档/封禁、账号拒绝与当前身份失效仍受守卫约束；管理员仍不能访问业务任务空间或业务工具。普通用户在已有空间选择技能，不自动发送；专家引用固定修订。当前请求按需装载获准包到只读`/skills`，输出在`/workspace`。包声明不扩大工具或业务权限。后台Profile/席位分析仍沿用既有内置路径，组织技能后台接入留R5；不会自动投放或静默丢弃固定依赖。

已有R2数据须停服后显式迁移，先dry-run并保留独立完整备份：

```bash
npm run migrate:skills:r3 -- --data-dir /absolute/data --backup-dir /absolute/backups/before-r3 --dry-run
npm run migrate:skills:r3 -- --data-dir /absolute/data --backup-dir /absolute/backups/before-r3 --apply --service-stopped
```

迁移可重入，不改旧revisionId/digest或Pi JSONL，不重跑任务。回退必须将R2程序与迁移前完整备份副本配对，另行保留R3活动数据。认证库不因本次技能包升级改动。

默认扫描使用单独的`berserk-skill-scanner:r3-semgrep-1.182.0`镜像，禁网、非root、只读输入/规则及受限资源；工具、规则来源及有界限额配置见[scripts/skills-scanner](scripts/skills-scanner/README.md)。执行技能资源需包含当前`execution-image/files.py`的新执行镜像，不能原地覆盖共享旧标签。缺扫描工具如实失败，不阻断合法发布；缺执行能力不回退宿主执行。没有试用时只显示未试用，不分析额外环境缺口。

`probe:skills:r3`验证真实配置模型/Docker；`probe:skills:scanner`验证真实扫描器；`probe:skills:rollback`使用真实R2代码与合成模型传输验证配对回退。`measure:skills:r3`测存储/元数据，`measure:skills:context`用原生Pi与明确标记的替身模型测准备时间；均不作SLO或业务集成认证。所有探针使用独立合成数据目录。

R3A真实模型验收：`npm run probe:authoring:r3a`，使用现有配置和独立合成数据，无生产监听器。只自动批准探针中明确约定的合成候选；真实回执、原发布流程与正式使用分别核对。沿用 Node 原生 env-file 加载既有测试模型配置，凭据仅留在进程内存；不复制业务账号、工作区或历史。


### R4 连接器与远程 MCP（待用户验收）

连接器在原能力中心管理：通用 MCP 保存后保持停用，先主动发现工具，再选择开放动作和使用范围，最后启用。业务席位只能使用获准连接及配置本人的凭证；本人凭证可用于个人空间和原权限允许的公共任务，不会供其他席位或后台借用。管理员仍不能访问业务任务空间。

新秘密需要 `LAB_CONNECTOR_KEY_FILE` 指向数据根之外、权限0600的外置密钥文件，格式为 `{"activeKeyId":"r4-v1","keys":{"r4-v1":"32字节随机密钥的base64"}}`。保留已有密钥版本；缺密钥时拒绝保存秘密，不降级明文。无认证 MCP 及原 tokenEnv 引用不要求新增明文存储。

旧数据必须停服后先执行 dry-run，显式列出原外部配置及提供其环境凭证的文件，检查冲突后再 apply。相同业务类型的额外配置不会被取第一条、删除或自动合并。

```sh
npm run migrate:connectors:r4 -- --data-dir /absolute/data --backup-dir /absolute/backup-r4 --context-config /absolute/context.json --background-config /absolute/background.json --credential-file /absolute/service.env --dry-run
npm run migrate:connectors:r4 -- --data-dir /absolute/data --backup-dir /absolute/backup-r4 --context-config /absolute/context.json --background-config /absolute/background.json --credential-file /absolute/service.env --apply --service-stopped
```

使用外置密钥时同时传 `--key-file /absolute/connector-keys.json`；凭证分散在多个文件时重复 `--credential-file`。备份包含完整 `backup/data`、外部配置/可用密钥/凭证 `backup/external` 与 `pairing.json`；回退配对旧程序及这份完整备份，另行保留R4活动数据。迁移后旧配置文件不覆盖数据库权威记录。

`npm run probe:mcp:r4` 验证受控真实HTTP/SDK；`npm run probe:connectors:r4 -- --output-dir /absolute/isolated-report` 使用既有授权方舟配置验证模型闭环，清理合成数据且不使用生产账号或历史。两种协议、真实第三方、合成服务、模型调用与用户验收分别记录。当前支持2026-07-28及2025-11-25；用户已明确不接入Microsoft Learn，不为其扩展旧协议；公开探针使用Cloudflare文档MCP。
