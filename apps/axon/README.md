# Axon Web 应用（`apps/axon`）

Axon 的主应用工程，基于 Pi SDK 构建的桌面端 Agent 作业与协同 Web 工作台。

## 环境要求与本地启动

运行环境要求 **Node.js 24**（`>=24 <25`）、**npm**、**Python 3**（用于受控安全文件辅助脚本）；启用文件工具与脚本沙盒执行需要本机或同机 **Linux Docker** 与执行镜像。

```bash
cd apps/axon
npm ci
cp .env.example .env.local
```

编辑 `.env.local` 中的默认部署参数（服务可在未配置模型 API Key 时启动；管理员登录后在页面「设置 → 模型管理」配置各平台连接与密钥）：

```dotenv
LLM_PROVIDER=deepseek
LLM_MODEL=deepseek-flash
LLM_BASE_URL=https://api.deepseek.com
```

开发模式启动（前端 Vite `http://127.0.0.1:5173`，API `http://127.0.0.1:4310`）：

```bash
npm run dev
```

构建后单服务运行（默认监听 `http://127.0.0.1:4310`）：

```bash
npm run build
npm start
```

> 正式运行默认要求账号登录（`LAB_AUTH_MODE=login`），新数据目录初始化管理员与业务账号见 [运行维护、配置与数据迁移手册](../../docs/deployment/operations-and-migrations.md#2-账号与管理员维护)。仅用于本地匿名体验或双席位交接测试时，可在独立临时数据目录中设置 `LAB_AUTH_MODE=test` 与 `LAB_TEST_SEATS`。当前单实例为单进程写数据目录，不支持多进程并发挂载同一 `LAB_DATA_DIR`。

## 模型平台连接

在「设置 → 模型管理」添加平台。地址可使用 HTTPS 或 HTTP，例如同一 Docker 网络中的 `http://ollama:11434/v1`。localhost 指向 Axon 服务所在的环境。容器访问宿主机时请使用容器可达的地址，例如 Docker Desktop 支持的 `host.docker.internal`。

- 优先使用 HTTPS。HTTP 会明文传输对话、工具结果和可能的凭证。管理员保存时确认风险，更换地址、服务商标识、协议或认证方式后需重新确认。部署者显式设置 HTTP 的 `LLM_BASE_URL` 即表示接受该目标的风险，启动时会出现警告。
- 默认使用 API Key。自建服务不要求密钥时请选择「无需认证」，保存会清除旧密钥。仅留空输入框不会切换认证方式。Web 服务不会从环境补入模型密钥。
- 「测试连接」只探测模型目录，不生成内容。服务未提供目录时可使用「手动添加」并填写模型 ID、上下文及输出容量。若服务返回重定向，请直接填写最终地址。云元数据和链路本地等特殊地址不可用。

## 语音输入（ASR）配置与本地联调

独立管理员可在「模型管理」页面左栏「辅助能力 › 语音识别」中接入 OpenAI 兼容的 `POST /v1/audio/transcriptions` 语音识别服务（配置独立保存于 `speech-settings.json`，权限 `0600`，不混入对话模型目录）：

- 未配置或停用时，主对话输入框自动隐藏麦克风按钮；启用后，桌面主对话输入框右侧显示麦克风按钮，录音结束后封装 16kHz 单声道 WAV 经 Axon 后端内存代理转写（不落盘），文本插入输入框光标处由用户核对后手动发送。
- **本地开发联调示例（oMLX + `Qwen3-ASR-1.7B-8bit`）**：在「语音识别」配置表单中选择 `OpenAI 兼容`，填写本机 oMLX 地址（如 `http://127.0.0.1:8000/v1`）、模型 ID（`Qwen3-ASR-1.7B-8bit`）、认证方式选择「无需认证」（或填写对应 API Key）、勾选 HTTP 风险确认并保存，随后点击「测试连接」（服务端以 0.5 秒内存静音 WAV 实测转写端点）确认可用。
- 本地开发访问 `http://127.0.0.1:5173` 天然属于浏览器安全上下文；若通过内网非 HTTPS 地址部署，浏览器会禁用麦克风，部署前置要求见 [运行维护、配置与数据迁移手册](../../docs/deployment/operations-and-migrations.md#51-配置-nginx--caddy-https-反向代理)。

## 功能使用概览

- **工作区与多轮对话**：页面“项目”对应任务范围，实际按「任务 × 席位」隔离文件与指令文件（`AGENTS.md`）；同区会话共享项目文件与指令。新建普通对话独享工作目录与已发附件，只读访问项目文件。已有对话保留原共享工作目录。输入框支持 `@` 引用项目文件或专家/子 Agent、`/` 选用 Skill，支持流式中断与断线重连恢复。
- **上下文自动压缩**：长对话使用 Pi 原生自动压缩，保留原始消息并追加摘要，可在界面只读查看最近压缩摘要；`AGENTS.md` 仍每次独立按最新版本加载。
- **文件作业与人工确认（HITL）**：聊天附件添加后即预上传，未发送的草稿在 24 小时后过期。发送后可在「文件 → 当前对话」预览、下载或保存到项目。正式交付卡（`file_output`）保留固定版本；文件读写与脚本在无网络、非 root 的每请求 Docker 容器中执行；`ask_user` 提问、敏感操作确认与 Bash 命令策略门禁由服务端强制执行。
- **多角色子 Agent / 专家团**：支持在能力中心配置专家与专家团（及本地 `fixtures/agents/*.md` 角色文件），支持受控并行委派与独立沙盒隔离（详见 [沙盒隔离设计](../../docs/architecture/subagent-sandbox.md)）。
- **席位协作、后台处理与态势地图**：支持统一工作待办（`/work`）、工作总览（`/overview`）、任务分派与成果提交/退回/验收、外部信息后台预处理与席位投递、多源上下文查询、桌面地图影像/路网/混合视图与标绘（详见 [底图配置说明](docs/map-basemaps.md)）。
- **能力中心与模型管理**：独立管理员账号在「设置 → 模型管理」维护多平台连接与模型目录（支持 OpenAI Chat Completions 与 Anthropic Messages），并在能力中心管理专家、组织技能包、连接器与远程 MCP，或通过管理员私密对话原生创作专家与技能草稿。

## 管理远程 MCP 连接

1. 在能力中心添加远程 MCP，填写服务地址与认证方式，保存后默认停用。优先使用 HTTPS。HTTP 会明文传输凭证、参数和响应。
2. 在「工具」页点击「测试连接并发现工具」。按提示核对 HTTP 或非公网目标，回环地址指向 Axon 服务端或容器。内网域名更换 IP 后可能需要重新测试。元数据、链路本地等受限地址无法通过旧许可继续使用。
3. 新建默认「自动开放」，每轮实际使用时重新读取当前凭证可见的工具，自动接受新增工具和同名工具的新定义。取消勾选会按名称禁用，改名视为新增。若只允许已核对的工具，选「仅开放指定工具」，工具定义变化后再手动核对。升级前的连接沿用指定名单。
4. 配置使用范围并启用。用户首次通过 HTTP 使用连接时可取消并保留草稿，确认后仍要逐次批准具体操作。变更地址或认证方式会撤销原有凭证与 HTTP 信任，需重新绑定并确认。专家仍只使用已声明的工具名称。

## 核心环境变量速查

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `LAB_DATA_DIR` | `.local` | 服务端持久化数据根目录（相对本工程或绝对路径） |
| `LAB_AUTH_MODE` | `login` | 认证模式：`login`（正式账号登录）或 `test`（仅独立测试数据） |
| `LAB_EXECUTION_ENABLED` | `true` | 是否启用 Docker 容器文件与命令执行工具 |
| `LAB_EXECUTION_IMAGE` | `berserk-file-runtime:java17-1` | 本地开发使用的执行镜像标签（正式发布读取 `release/sandbox-image.json`） |
| `LAB_EXECUTION_CPUS` / `MEMORY_MB` / `PIDS` | `2` / `1024` / `128` | 单请求执行容器资源限额 |
| `LAB_MAX_FILE_BYTES` / `LAB_MAX_ATTACHMENTS` | `104857600` / `20` | 单文件大小上限（100 MiB）与单消息附件数上限 |
| `LLM_HTTP_IDLE_TIMEOUT_MS` | `300000` | 单次模型流连续无进展时限（`0` 关闭） |
| `LLM_REQUEST_TIMEOUT_MS` | 未设置 | 单次模型调用总时限（未设沿用 SDK 默认） |
| `AGENT_RUN_TIMEOUT_MS` | `0` | 整轮总时限（`0` 表示不限时） |
| `AXON_EDITION` | `full` | 装配版本：`full`（完整版）或 `intel-only`（仅特情裁剪版） |

后台信息处理（`LAB_BACKGROUND_CONFIG`）、多源上下文（`LAB_CONTEXT_CONFIG`）、连接器外置密钥（`LAB_CONNECTOR_KEY_FILE`）与外部监听配置详见 [运行维护、配置与数据迁移手册](../../docs/deployment/operations-and-migrations.md)。

## 常用校验命令

```bash
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm run build
```

容器沙盒验证与各项真实模型探针（`probe:*`）说明见 [本地测试与真实探针验收指南](../../docs/development/testing-and-probes.md)。

## 相关文档

- [文档总索引](../../docs/README.md)
- [Axon 部署规范](../../docs/deployment/standard.md) · [预设部署操作手册](../../docs/deployment/preset-setup.md)
- [运行维护、配置与数据迁移手册](../../docs/deployment/operations-and-migrations.md)
- [模块边界与目录结构](../../docs/architecture/module-boundaries.md)
- [地图底图配置说明](docs/map-basemaps.md)
- [多源上下文模拟服务](scripts/mock-context/README.md) · [R3 技能静态扫描器](scripts/skills-scanner/README.md)
