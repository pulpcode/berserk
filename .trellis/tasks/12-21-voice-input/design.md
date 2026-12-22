# 对话语音输入 · 交互与技术设计

对应需求见 [prd.md](prd.md)，协议调研见 [asr-api-and-config.md](research/asr-api-and-config.md)。

---

## 1. 总体架构与边界

```text
[桌面浏览器：主对话输入框]
  │  Web Audio API 采集 → 实时电平 + 16kHz 16-bit mono PCM → 停录封 44B WAV 头
  │  POST /api/speech/transcribe (Content-Type: audio/wav, ≤ 6 MiB, CSRF + x-axon-view)
  ▼
[Axon Fastify 后端：speech-routes.ts]
  │  鉴权校验 → 校验 WAV 头与时长/体积上限 → 读取 SpeechSettingsStore (内存缓存)
  │  内存中组装 FormData (file=recording.wav, model, language?, prompt?)
  │  通过 createModelFetch (复用 model-network.ts) 转发至上游 ASR
  ▼
[OpenAI 兼容 ASR 服务（本地 oMLX Qwen3-ASR / 生产 vLLM / Xinference / 网关）]
  │  POST <baseUrl>/v1/audio/transcriptions (或自定义 transcriptionPath)
  │  返回 { "text": "..." }（兼容 text/plain）
  ▼
[主对话输入框]
  └─ 在当前光标位置插入转写文本，不覆盖既有草稿，不自动发送
```

### 核心边界原则
1. **零新增 npm 运行依赖**：前端用原生 Web Audio API（`AudioWorklet` + 回退处理）与手写 44 字节 WAV 封装；后端用 Fastify 子作用域 `addContentTypeParser('audio/wav', { parseAs: 'buffer' })` + Node 24 原生 `FormData` / `Blob` / `fetch`。
2. **与对话 LLM 配置解耦**：语音识别配置独立落盘至 `<dataDir>/speech-settings.json`（权限 `0600`），完全不修改 `model-settings.json`（schema 9）与 Pi 运行时。
3. **音频零落盘**：用户录音全程仅存在于请求内存缓冲区中，请求完成、失败或客户端断开时即释放，不写入工作区或 `/data`。

---

## 2. 数据模型与契约设计

新增契约文件 `apps/axon/src/contracts/speech.ts`（并从 `apps/axon/src/contracts/index.ts` 重导出）：

### 2.1 持久化文件 `speech-settings.json`（schemaVersion: 1）
```ts
export type SpeechProtocol = 'openai-audio';

export interface StoredSpeechSettings {
  schemaVersion: 1;
  version: string; // UUIDv4 乐观锁版本号
  protocol: SpeechProtocol;
  enabled: boolean;
  baseUrl: string; // 规范化后的 HTTP / HTTPS 地址，不含尾斜杠
  transcriptionPath?: string; // 可选覆盖路径，例如 /v1/audio/transcriptions
  model: string; // 模型 ID，例如 Qwen3-ASR-1.7B-8bit
  authMode: 'apiKey' | 'none';
  httpConfirmed?: boolean; // 仅 baseUrl 为 http: 时要求为 true
  apiKey: string; // authMode === 'none' 时恒为 ''
  language?: string; // 可选 ISO-639-1 或短语种码，例如 zh / en
  prompt?: string; // 可选热词/领域上下文提示，≤ 1000 字符
}
```
- **未配置态**：文件不存在时视为「未配置」，但仍提供初始内存 `version`（UUIDv4）供首次保存乐观锁校验；清除配置时原子删除文件并轮换 `version`。
- **文件损坏态**：若 `speech-settings.json` 存在但无法安全解析，启动不崩溃整套对话服务，而是记录降级状态：普通业务侧视为不可用（隐藏麦克风），管理员打开模型管理可见明确的损坏提示并允许重新保存覆盖或排查。

### 2.2 对外接口类型
- **公共状态（嵌入 `AppInfo`）**：
  ```ts
  // apps/axon/src/contracts/index.ts -> AppInfo
  speech?: {
    enabled: boolean;        // 已配置 && enabled === true && authReady
    maxDurationSec: number;  // 120
  };
  ```
  普通业务接口 `/api/info` **绝不返回** `baseUrl`、`apiKey`、`model`、`prompt` 等服务端配置细节。

- **管理员读取响应（`GET /api/settings/speech`）**：
  ```ts
  export interface SpeechSettingsView {
    configured: boolean;     // 是否已保存配置（区别于“从未配置”）
    available: boolean;      // configured && enabled && authReady
    version: string;
    protocol: SpeechProtocol;
    enabled: boolean;
    baseUrl: string;
    transcriptionPath?: string;
    model: string;
    authMode: 'apiKey' | 'none';
    httpConfirmed?: boolean;
    hasApiKey: boolean;      // 仅返回布尔值，永不回传明文 apiKey
    language?: string;
    prompt?: string;
    error?: string;          // 配置文件损坏时的可读提示
  }
  ```

- **管理员更新请求（`PUT /api/settings/speech`）**：
  ```ts
  export interface SpeechSettingsUpdate {
    expectedVersion: string;
    protocol: SpeechProtocol;
    enabled: boolean;
    baseUrl: string;
    transcriptionPath?: string;
    model: string;
    authMode: 'apiKey' | 'none';
    httpConfirmed?: boolean;
    apiKey?: string;         // 留空且目标/认证方式未变时沿用已存密钥；更换地址/路径/协议/认证方式时不可沿用旧密钥
    language?: string;
    prompt?: string;
  }
  ```

- **管理员测试结果（`POST /api/settings/speech/test`）**：
  ```ts
  export interface SpeechConnectionTestResult {
    ok: boolean;
    category?: 'policy' | 'dns' | 'network' | 'timeout' | 'tls' | 'auth' | 'quota' | 'not_found' | 'upstream';
    message: string;
    resolvedPath: string;
    httpStatus?: number;
    latencyMs: number;
  }
  ```

- **语音转写响应（`POST /api/speech/transcribe`）**：
  ```ts
  export interface SpeechTranscriptionResult {
    text: string;
    durationMs?: number;
  }
  ```

---

## 3. 后端模块与路由设计

### 3.1 `apps/axon/src/server/speech-settings.ts`（`SpeechSettingsStore`）
- 参照 [model-settings.ts](../../../../apps/axon/src/server/model-settings.ts) 实现串行化读写与原子落盘（`atomicWrite` + `0600` 权限 + `checkDirectory`）。
- 校验规则：
  - `baseUrl`：复用 `normalizeModelEndpoint`（仅允许无凭证、无 query/hash 的 `http://` 或 `https://`）；
  - `transcriptionPath`：若提供，须以 `/` 开头、不含 `..` / `.` 路径段与非法字符（长度 ≤ 300）；
  - `model`：复用 `remoteModelIdPattern`；
  - `authMode === 'none'` 时禁止传 `apiKey`；`authMode === 'apiKey'` 且变更了 `baseUrl` / `protocol` / `transcriptionPath` 或从 `none` 切回 `apiKey` 时，必须提供新 `apiKey`（不得静默沿用旧密钥）；
  - `http:` 地址必须 `httpConfirmed === true`；
  - `language`：可选，trim 后匹配 `/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{2,8})?$/`；
  - `prompt`：可选，trim 后 ≤ 1000 字符，不含控制字符（换行除外）。

### 3.2 `apps/axon/src/server/speech-client.ts`（协议适配器与 WAV 工具）
- **路径推导 `resolveTranscriptionPath(baseUrl, transcriptionPath)`**：
  1. 若管理员填写了 `transcriptionPath`，严格使用该路径；
  2. 否则看 `new URL(baseUrl).pathname`（去尾斜杠）：
     - 为空或 `/` → `/v1/audio/transcriptions`；
     - 已有路径（如 `/v1` 或 `/api/v1`）→ `${basePath}/audio/transcriptions`。
- **内置静音 WAV 生成 `createSilentWavBuffer(durationMs = 500)`**：
  - 内存中生成标准 44 字节 RIFF/WAVE 头 + 16kHz / 16-bit / mono 全零 PCM（500ms 仅 16,044 字节）。
- **入站 WAV 校验 `validateWavBuffer(buffer)`**：
  - 最小 45 字节、最大 6 MiB（6 × 1024 × 1024，覆盖 120s 16kHz mono WAV ≈ 3.84 MiB 并留余量）；
  - 校验 `RIFF`（0..4）与 `WAVE`（8..12）魔数；
  - 校验数据体非空（拒绝 0 字节无效录音）。
- **上游调用 `transcribeAudio(target, wavBuffer, options)`**：
  - 使用 `createModelFetch({ baseUrl, authMode, httpConfirmed })` 发起 `POST <origin><resolvedPath>`；
  - 请求体为 `FormData`：`file`（`new Blob([wavBuffer], { type: 'audio/wav' })`, `'recording.wav'`）、`model`、可选 `language`、可选 `prompt`、`response_format: 'json'`；
  - 认证头：`authMode === 'apiKey'` 时设 `Authorization: Bearer ${apiKey}`，`authMode === 'none'` 不设置；
  - 超时控制：转写请求默认 60 秒（`AbortSignal.any([clientAbort, AbortSignal.timeout(60_000)])`），测试连接默认 15 秒；
  - 响应体上限：512 KiB（流式限长读取，复用 `model-discovery.ts` 的边界思路）；
  - 响应解析：优先按 JSON 读取 `typeof body?.text === 'string'`；若上游返回 `text/plain` 则取文本并 trim；剔除异常情况下可能回显的 `apiKey`。
  - 错误诊断：复用与 `model-discovery.ts` 一致的分类（`policy` / `dns` / `network` / `timeout` / `tls` / `auth` / `quota` / `not_found` / `upstream`）。

### 3.3 `apps/axon/src/server/speech-routes.ts` 与鉴权接入
- **管理员配置路由**（复用 `authorizeModelSettings`，仅独立管理员可访问）：
  - `GET /api/settings/speech`
  - `PUT /api/settings/speech`
  - `DELETE /api/settings/speech`（请求体含 `{ expectedVersion }`，清空并删除配置文件）
  - `POST /api/settings/speech/test`（使用已保存配置或支持“保存前暂存草稿测试”？**设计决策：与平台测试保持一致，仅测试已保存配置，避免未确认 HTTP/未保存密钥越权探针**，与现有 `/api/settings/platforms/:id/test` 完全同构！）
- **业务转写路由**（所有具备对话能力的登录用户可用，含业务席位与管理员私密创作会话；测试模式 `LAB_AUTH_MODE=test` 下同步挂在 `${scope.base}/speech/transcribe`）：
  - 在独立 Fastify 插件作用域内注册 `addContentTypeParser('audio/wav', { parseAs: 'buffer' }, ...)` 与 `bodyLimit: 6 * 1024 * 1024`；
  - `POST ${scope.base}/speech/transcribe`：
    - 校验登录仍有效（`request.authValid?.()`）；
    - 检查 `speechSettings.isAvailable()`：未配置/已停用时返回 `503 SPEECH_NOT_CONFIGURED`（提示「语音输入当前未启用。」）；
    - 绑定 `request.raw.once('close', ...)` 感知客户端中途取消并中止上游请求；
    - 返回 `{ text }`（若识别结果为空字符串，正常返回 `{ text: '' }`，由前端轻提示「未识别到有效语音」）。
- **[auth.ts](../../../../apps/axon/src/server/auth.ts#L64-L74) 放行更新**：
  - `modelSettingsPath` 增加 `path === '/api/settings/speech' || path === '/api/settings/speech/test'`；
  - `personalPath` 增加 `path === '/api/speech/transcribe'`（注意：非 GET 请求仍强制校验 `Origin`、`x-csrf-token` 和 `x-axon-view`）。
- **`/api/info` 扩展**：
  - `SessionService.info()` 附带 `speech: { enabled: speechStore.isAvailable(), maxDurationSec: 120 }`。

---

## 4. 前端交互与组件设计

### 4.1 音频采集模块：`apps/axon/src/web/speech-recorder.ts`
- **环境探测 `detectSpeechEnvironment()`**：
  1. `!window.isSecureContext` → `{ supported: false, reason: 'insecure-context', message: '当前页面为 HTTP 非安全连接，浏览器限制调用麦克风。请改用 HTTPS 访问，或在 Chrome/Edge 中将当前站点加入安全来源白名单。' }`
  2. `!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined'` → `{ supported: false, reason: 'unsupported', message: '当前浏览器不支持麦克风录音，请使用新版 Chrome、Edge、Firefox 或 Safari。' }`
  3. 否则 `{ supported: true }`。
- **采集与 WAV 封装**：
  - 仅在用户点击麦克风后调用 `navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })`；
  - 优先通过 inline Blob URL 加载精简 `AudioWorkletNode` 收集 Float32 采样并计算 RMS 音量电平（0~1），在极少数受 CSP 或旧内核限制无法注册 Worklet 时平滑回退到 `ScriptProcessorNode`；
  - 实时（或停录时线性插值）重采样到 **16kHz / 16-bit / mono PCM**，停录瞬间拼 44 字节 WAV 头生成 `Blob(['audio/wav'])`；
  - 无论完成、取消、出错还是组件卸载，均在 `finally` 中停止全部 `MediaStreamTrack` 并关闭 `AudioContext`，确保浏览器标签页红点立即消失。
- **权限与设备错误映射**：
  - `NotAllowedError` / `PermissionDeniedError` → 「未获得麦克风权限，请在浏览器地址栏允许本站点使用麦克风后重试。」
  - `NotFoundError` / `DevicesNotFoundError` → 「未检测到可用麦克风设备，请检查音频输入设备连接。」
  - `NotReadableError` / `TrackStartError` → 「麦克风正被其他程序占用，请释放后重试。」

### 4.2 状态管理 Hook：`apps/axon/src/web/useVoiceInput.ts`
状态机：`idle` | `starting` | `recording` | `transcribing`
- `recording` 状态包含：`elapsedSec`（每秒递增，到 `maxDurationSec`（120s）自动触发 `finish()`）、`level`（0~1 节流更新供音量指示条渲染）。
- `finish()`：停止录音 → 若录音时长 < 300ms 提示「录音时间过短，请重试」并返回 `idle` → 发起 `POST /api/speech/transcribe`（通过 `useApi().request` 自动携带 `x-csrf-token` 与 `x-axon-view`，并传 `AbortController.signal` 支持取消）。
- `cancel()`：
  - 若在 `recording`：直接销毁采集器与缓冲，不发请求；
  - 若在 `transcribing`：abort 请求，恢复 `idle`。
- **转写结果回填**：
  - 记录开始录音前（或当前）`textarea` 的 `selectionStart` / `selectionEnd`；
  - 转写返回非空 `text` 后，将文本插入到草稿对应位置（保留前后原有文字），并把光标定位到插入文本末尾、触发 `prediction.edit()`（避免旧的输入建议残留），**不自动调用 `submitComposer()`**；
  - 若返回 `text.trim() === ''`，提示「未识别到语音内容，请靠近麦克风重试」，不改动草稿。
  - 若后端返回 `503 SPEECH_NOT_CONFIGURED`，提示「语音输入当前已停用」，并回调 `refreshInfo()` 使按钮自动隐藏。
- **会话与视图切换保护**：
  - 监听 `scope`（即 `${chat.draftKey}:${view}:${seatActive}`）：只要在 `starting` / `recording` / `transcribing` 期间离开当前对话或切走页面，自动取消录音/请求并释放麦克风，防止转写结果错写进另一个会话草稿！

### 4.3 主对话输入框集成：[main.tsx](../../../../apps/axon/src/web/main.tsx#L929-L975)
- **显示条件**：`!companion && Boolean(chat.info?.speech?.enabled)`。
- **入口位置**：放在 `.composer-toolbar` 右侧、发送/停止按钮（`composerControl`）紧左侧，使用 `lucide-react` 的 `Mic` 图标（`.icon-button` 风格，保持紧凑与一致高度）。
- **录音态与转写态呈现（方案 A：工具栏原位变形 + 原地结束双按钮，零高度跳动）**：
  - 录音中：输入框不增高，外框呈现柔和的松针青监听态边框（`.composer.is-voice-recording`）；底部 `.composer-toolbar` 原位切换为 `.voice-inline-bar`：左侧圆形「取消录音」按钮（`×`）+ 中间圆角胶囊（6px 呼吸微点 + Canvas 实时滚动松针青声纹波形 + 等宽计时 `0:03`，最后 15 秒切为「还剩 Ns」提醒）+ 右侧像素级对齐的双按钮槽位：
    - **原地停止按钮**（浅底描边圆角方块 `■`，`停止录音并填入`，与待机态麦克风按钮 `x/y/w/h` 严丝合缝对齐，鼠标零移动即可停录并回填草稿；同时绑定 `Esc` 快捷键，防误触丢稿）；
    - **最右侧发送按钮**（保留松针青实心 `↑`，`停止录音并发送` / Agent 回复中可排队时为 `停止录音并加入排队`；同时绑定 `Enter` 快捷键，空草稿起录亦可点亮；若识别为空、录音过短或报错则取消自动发送并保留原草稿）。
  - 请求权限中 / 转写中：底部工具栏保持同一高度，原位展示左侧取消按钮（`×` / `Esc` 可中止等待并取消待自动发送）+ 旋转加载指示与 Axon 流光渐变文字（`正在请求麦克风权限…` / `正在转写语音…` / `正在转写并发送…` / `正在转写并加入排队…`）+ 右侧禁用发送位占位；期间不清空草稿。
  - 错误/环境提示：复用 `.attachment-notice` 样式行展示可读中文提示并带关闭按钮（`role="alert"` 或 `role="status"`），不弹窗打断。

### 4.4 管理员配置界面：`apps/axon/src/web/SpeechSettings.tsx` + [ModelCatalogSettings.tsx](../../../../apps/axon/src/web/ModelCatalogSettings.tsx)
- **在「模型管理」主页中的位置（统一左栏分层 Split View）**：
  - 左栏按权重分为「对话模型」（置顶，内嵌 `+ 添加平台` 紧凑操作按钮，消除页头与右区双主按钮竞争）与「辅助能力 › 语音识别」（位于分隔线下方，单条目常驻左侧首屏可见）；
  - 选中「语音识别」后，右侧主区展示与平台详情卡同构的 `SpeechDetailPane`（未配置时显示简洁空态卡 + 单个「配置语音识别」主按钮；已配置时以三列事实表展示服务地址、模型 ID、认证方式，并提供热启停开关、测试连接、编辑以及带视觉分隔线的清除配置）。
- **编辑子页（复用 `ModelSubpage`）**：
  - 点击「配置 / 编辑」打开 `SubviewState = { kind: 'edit-speech' }`，使用 [ModelSubpage.tsx](../../../../apps/axon/src/web/ModelSubpage.tsx) 与 [PlatformSettings.tsx](../../../../apps/axon/src/web/PlatformSettings.tsx) 相同的表单风格：
    - 协议类型（当前展示 `OpenAI 兼容（/v1/audio/transcriptions）`，说明后续可扩展其他协议）
    - 启用开关（默认开启）
    - 服务地址（`baseUrl`，支持 `http://` / `https://`，`localhost` 显示容器部署提示，`http://` 显示必须勾选的明文传输风险确认框）
    - 转写路径（可选，占位符展示自动推导的默认路径如 `/v1/audio/transcriptions`）
    - 模型 ID（必填，如 `Qwen3-ASR-1.7B-8bit`）
    - 认证方式（`API Key` / `无需认证`，与平台配置完全一致；更换地址/路径或切换认证方式时重置 HTTP 确认且不沿用旧密钥）
    - 高级/识别参数（选填）：默认语言（如 `zh`，留空自动识别）、识别提示词/热词（`prompt`，多行输入框，说明可填写消防专有名词或辖区地名）
    - 底部操作：保存、取消、以及已配置时的「清除配置」（二次确认）。
  - 保存或清除后调用 `saved()`（即 `chat.refreshInfo`），并支持离开未保存表单的 `dirty` 离开拦截（复用 `registerLeaveGuard`）。

---

## 5. 兼容性、部署与回退说明

- **向后兼容**：老实例升级后无 `speech-settings.json` 文件，默认表现为「未配置」——前端隐藏麦克风、不改变任何既有对话与模型管理行为，无需离线迁移脚本。
- **备份与回退**：`speech-settings.json` 位于 `./data/` 下（权限 `0600`），自动纳入 `./deploy.sh backup` 与 `./deploy.sh upgrade` 停服备份范围；回退旧版镜像时旧版会直接忽略该文件（按标准规范随备份恢复即可）。
- **部署文档同步**：
  - [docs/deployment/operations-and-migrations.md](../../../../docs/deployment/operations-and-migrations.md)：在第 1 节数据目录树补充 `speech-settings.json`；在第 5.1 节补充启用语音输入所需的 HTTPS 安全上下文前置要求（含固定席位 Chrome/Edge `unsafely-treat-insecure-origin-as-secure` 备选方案）与反代请求体大小建议（`client_max_body_size 10m;`）。
  - [apps/axon/README.md](../../../../apps/axon/README.md)：补充本地 oMLX (`Qwen3-ASR-1.7B-8bit`) 开发对接说明。
