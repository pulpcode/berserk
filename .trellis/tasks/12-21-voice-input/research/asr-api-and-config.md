# ASR 接口协议调研（修正版：含国内云厂商实况）

## 1. 行业实况：ASR 协议并未大一统，主要分三大流派

与大语言模型（已高度收敛到 OpenAI Completions / Anthropic Messages）不同，语音识别（ASR）在「开源/私有化生态」与「国内公有云大厂」之间存在明显协议分化：

| 协议流派 | 典型服务 | 传输与协议形式 | 优缺点与定位 |
| --- | --- | --- | --- |
| **1. OpenAI Audio Transcriptions** | **oMLX（本地开发）**、vLLM、Xinference、Faster-Whisper / Speaches、OpenAI、Groq、硅基流动、OneAPI / LiteLLM | `POST /v1/audio/transcriptions`，HTTP `multipart/form-data`（`file` + `model` + 可选 `language`/`prompt`），返回 `{"text":"..."}` | 开源/私有化自建部署和模型网关的**事实标准**；本地开发与内网自建 GPU 通用 |
| **2. OpenAI Chat Completions 多模态音频** | 阿里云百炼 `qwen3-asr-flash`（OpenAI 兼容模式）、vLLM | `POST /v1/chat/completions`，JSON 中通过 `input_audio` 传 Base64 Data URI | 适合兼容百炼等把 ASR 挂在 chat completions 下的云服务 |
| **3. 厂商私有 WebSocket 二进制/事件协议** | **火山引擎豆包流式 ASR 2.0（SAUC v3）**、阿里云百炼 Realtime (`qwen3-asr-flash-realtime`)、讯飞、腾讯云 | WebSocket 长连接；鉴权放 HTTP Upgrade Header（浏览器原生 `WebSocket` 无法传自定义 Header，必须后端代理） | 国内云大厂的主力商用 ASR 形态；原生支持边说边出字（流式）及整句高精度模式 |

---

## 2. 线上已可用样例解析：火山引擎方舟 Plan 豆包流式语音识别 2.0

用户截图展示了团队线上已开通的 **火山引擎方舟 Plan 语音模型**：

- **模型**：豆包流式语音识别模型 2.0（`doubao-seed-asr-2.0`）
- **Resource-Id**：`volc.seedasr.sauc.duration`
- **端点**：
  - 双向流式：`wss://openspeech.bytedance.com/api/v3/plan/sauc/bigmodel_async`
  - 流式输入/整句输出：`wss://openspeech.bytedance.com/api/v3/plan/sauc/bigmodel_nostream`
- **协议规范**：**非 OpenAI 标准**，属于火山引擎 **SAUC v3 WebSocket 自定义二进制帧协议**：
  - **握手头**：`X-Api-Key`（方舟 Plan API Key；另兼容旧版 `X-Api-App-Key` + `X-Api-Access-Key`）、`X-Api-Resource-Id: volc.seedasr.sauc.duration`、`X-Api-Request-Id` / `X-Api-Connect-Id`（UUID）。
  - **音频要求**：16kHz / 16-bit / 单声道 PCM（每帧 100~200ms 分包，约 3200~6400 字节）。
  - **帧结构**：4 字节二进制位域头（版本、头长、消息类型 `0x1` 首帧配置 / `0x2` 音频包 / `0x9` 服务端响应 / `0xF` 错误、末包标记 `0x2`、序列化方式、压缩方式）+ 4 字节大端 Payload 长度 + Payload（首帧 JSON 配置或后续 PCM 音频帧）。
  - **备注**：即使在「录音完成后整段转写」的交互形态下，后端也可将完整 16kHz PCM 分片发往 `bigmodel_nostream`（或 `bigmodel_async`），并在最后发送结束帧取回最终文本——前端交互与 API 契约无需被迫绑定为复杂实时双向流。

---

## 3. 架构启示：在 Axon 后端做「可插拔 ASR 协议适配器（Adapter）」

参考 Axon 对话模型已有的「协议类型（`openai-completions` / `anthropic-messages`）」抽象方式：

1. **统一前后端音频边界**：
   - 前端统一录制并产出 **16kHz / 16-bit / 单声道 WAV（内含标准 16kHz PCM）**。
   - 这一个格式**同时完美适配所有后端协议**：
     - OpenAI `/v1/audio/transcriptions`：直接把 WAV 作为 `file` 字段上传（不依赖上游 `ffmpeg`）；
     - 火山引擎豆包 SAUC v3：剥去 44 字节 WAV 头即得到原始 16kHz 16-bit mono PCM，按 200ms 切块通过 WebSocket 发往 `bigmodel_nostream` / `bigmodel_async`；
     - 阿里云百炼 `qwen3-asr-flash`（未来如需）：直接 Base64 编码后走 `input_audio`。
2. **管理员配置显式区分「协议类型（protocol / api）」**：
   - **协议 1：`openai-audio`（OpenAI 兼容 `/v1/audio/transcriptions`）** → 覆盖本地 **oMLX** + 生产私有化 **vLLM / Xinference / Faster-Whisper / 模型网关**；
   - **协议 2：`volcengine-sauc`（火山引擎豆包语音 SAUC v3 WebSocket）** → 直接覆盖你们线上已有的 **方舟 Plan 豆包流式 ASR 2.0**；
   - 后续如遇阿里云百炼等新云厂商，仅需新增一个轻量的后端 Adapter，无需改动前端与业务流程。

---

## 4. Axon 现有代码锚点与复用边界

- [apps/axon/src/server/model-network.ts](../../../../apps/axon/src/server/model-network.ts)：HTTP 协议的 ASR 代理复用 `createModelFetch`；WebSocket 协议（如火山引擎 SAUC v3）同样复用 `isAllowedModelAddress` / `createModelLookup` 的 DNS 与地址边界校验，禁止重定向并强制 TLS（除非管理员确认 `ws://` 明文风险）。
- [apps/axon/src/web/ModelCatalogSettings.tsx](../../../../apps/axon/src/web/ModelCatalogSettings.tsx) 与 [PlatformSettings.tsx](../../../../apps/axon/src/web/PlatformSettings.tsx)：独立管理员模型管理页与表单规范。
- [apps/axon/src/web/main.tsx](../../../../apps/axon/src/web/main.tsx#L929-L975)：主对话输入框 `.composer` 与 `.composer-toolbar`。
- [apps/axon/.env.example](../../../../apps/axon/.env.example#L59-L61)：内网 HTTP 部署下浏览器 Secure Context 限制，需在部署文档写明 HTTPS 或白名单要求。
