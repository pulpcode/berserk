# 对话语音输入 · 待审阅

配套阅读 [交互与技术设计](design.md) 和 [实施与验证](implement.md)。调研依据见 [ASR 接口协议调研](research/asr-api-and-config.md)。

## 目标与价值

为 Axon 桌面端主对话引入语音输入能力：用户在对话输入框点击麦克风口述内容，音频由浏览器本地采集并经 Axon 后端代理调用管理员配置的语音识别（ASR）服务转写为文本，插入输入框当前光标处由用户核对后手动发送，提升消防救援值班、信息初析与应急研判场景下的录入效率。

## 需求与验收

| 编号 | 需求 | 可观察的验收结果 |
| --- | --- | --- |
| R1 | 管理员在「模型管理」页通过独立的「语音识别（ASR）」单槽位配置区管理语音服务 | 仅独立管理员在 [ModelCatalogSettings.tsx](../../../../apps/axon/src/web/ModelCatalogSettings.tsx) 可见「语音识别」区块，不混入对话 LLM 平台/模型列表与普通用户选模器。支持配置协议（一期 `OpenAI 兼容`）、服务地址、可选转写路径、模型 ID、认证方式（`API Key` / `无需认证`）、HTTP 明文确认、可选默认语言与识别提示词/热词，以及启用/停用、清除配置和并发冲突保护。配置独立持久化（`speech-settings.json`，权限 `0600`），保存后热生效且重启保留 |
| R2 | 语音服务连接与网络边界沿用现有模型安全规范 | 复用 [model-network.ts](../../../../apps/axon/src/server/model-network.ts) 的 `createModelFetch`：支持公网、普通私网、Docker 服务名与本机（`localhost` 显示部署提示），拒绝受限特殊地址与重定向，HTTPS 强制校验证书；HTTP 地址须勾选明文传输风险确认，更换目标地址或认证方式后重置确认且不沿用旧密钥；免认证请求不携带任何认证头 |
| R3 | 管理员「测试连接」以极短内置静音 WAV 实测转写端点 | 点击「测试连接」后，服务端在内存中生成 0.5 秒 16kHz 单声道静音 WAV，真实调用配置的转写端点；成功显示端点路径与耗时；失败清晰区分策略限制、DNS、网络连接、超时、证书、鉴权、限流、端点缺失（404/405）及上游响应异常，且不泄露 API Key |
| R4 | 麦克风按钮遵循分级显隐与环境提示策略 | 服务端未配置语音服务或管理员已停用时，主对话输入框不渲染麦克风按钮；管理员在「模型管理」仍可见「未配置 / 已停用」状态。服务端已启用但当前浏览器非安全上下文（如内网 HTTP）、麦克风权限被拒或无麦克风设备时，保留麦克风按钮，点击后给出清晰的中文原因与处理指引 |
| R5 | 主对话输入框支持单击启停录音、整段转写与光标处插入 | 在桌面主对话输入框（[main.tsx](../../../../apps/axon/src/web/main.tsx#L929-L975)）点击麦克风开始录音，展示录音计时、实时音量电平、「完成并转写」与「取消」操作；取消直接丢弃音频不发起转写；停止或达到单次 **120 秒** 上限时自动封包 16kHz 单声道 WAV 上传至 Axon 后端代理转写（转写中可取消）；结果插入输入框当前光标处、保留原有草稿、**不自动发送**；Agent 回复期间允许照常语音录入草稿；切换会话或离开对话页时自动停止录音并释放麦克风设备 |
| R6 | 服务端代理转写遵循 OpenAI 兼容协议且音频不落盘 | 后端 `POST /api/speech/transcribe` 校验登录态、CSRF/ViewID 与 WAV 体积/头合法性，仅在内存中组装 `multipart/form-data`（`file`、`model`、可选 `language`/`prompt`）转发至配置的 OpenAI 兼容 `POST /audio/transcriptions` 端点，兼容 JSON（`{ text }`）与纯文本返回；整个过程不向工作区或 `/data` 写入任何音频文件，客户端取消时同步中止上游请求；未配置/停用时返回明确错误并促使前端同步隐藏按钮 |
| R7 | 桌面窄面板适配与部署前置文档同步 | 桌面窗口缩放、三栏分屏与地图窄面板下，麦克风按钮、录音态控制条及管理员配置表单布局完整不遮挡；在 [operations-and-migrations.md](../../../../docs/deployment/operations-and-migrations.md) 与 [apps/axon/README.md](../../../../apps/axon/README.md) 中补充 `speech-settings.json` 目录说明、启用语音的 HTTPS 安全上下文前置要求（含固定席位 Chrome/Edge 白名单备选）、反代请求体大小建议及本地 oMLX / OpenAI 兼容 ASR 对接说明 |

## 约束与架构前提

- **仅面向桌面浏览器**：不针对手机端做额外设计或验收；保持桌面窄面板与分屏适配。
- **Pi 集成边界**：转写结果作为普通输入框文本草稿，不修改 Pi 会话历史格式、消息协议或上下文组装机制。
- **协议扩展位**：配置持久化结构显式包含 `protocol: 'openai-audio'`，一期仅实现 OpenAI 兼容协议，保留后续扩展火山引擎豆包 SAUC v3、阿里云百炼等协议的适配器边界。
- **开发验证基线**：本地联调对接本机 **oMLX** 运行的 `Qwen3-ASR-1.7B-8bit`（`POST /v1/audio/transcriptions`）。

## 范围外

- 浏览器扩展侧边栏（`companion` / [sidepanel.html](../../../../apps/axon/extension/sidepanel.html#L30)）与 `ask_user` 提问卡片自定义回答框（[InteractionCard.tsx](../../../../apps/axon/src/web/InteractionCard.tsx#L81-L83)）的语音输入。
- 火山引擎豆包 SAUC v3 WebSocket、阿里云百炼 `input_audio` / Realtime、讯飞等厂商私有协议实现（留待后续增量扩展）。
- 实时边说边出字（Streaming ASR）、语音消息气泡、录音文件持久化/回放、录音结束后自动发送、TTS 语音播报。
- 普通用户自填或切换语音识别模型。
