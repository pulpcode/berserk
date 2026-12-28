# R3 技术设计 · 工作台托管浏览器（Chromium Headless Shell + CDP Live View + R2 复用）

2026-12-24 · [需求 PRD](prd.md) · [研究依据与代码基线](research/r3-architecture-evidence.md) · [实施计划](implement.md) · [父规划](../12-17-axon-browser/prd.md)

---

## 1. 总体架构与模块边界

R3 坚持「**单一 Pi 循环 + 最大化复用 R2 工具与审批 + 非 root 无直连网络兄弟容器 + 优化版 CDP Screencast Live View**」原则，不引入独立 Agent 框架、预热池或双运行时。

```mermaid
flowchart LR
  subgraph Web["桌面工作台 (apps/axon/src/web/)"]
    Chat["对话区 (useChat / BrowserReference)"]
    Tab["右侧分栏: 托管浏览器面板\nCanvas + imeProxy + 控制条"]
  end

  subgraph Host["Axon 主应用进程 (非 root 1000:1000)"]
    API["Fastify HTTP + WS Upgrade\n(Cookie/CSRF/viewId/ticket)"]
    SS["SessionService\n(前台 turn / 授权 / 互斥路由)"]
    Pi["Pi 工具与审批 (src/pi/)\nBrowserRead / BrowserSnapshot /\nbrowserActionTools / ApprovalEngine"]
    MBA["ManagedBrowserAdapter\n(controlEpoch / 隐私硬阻断 /\npuppeteer-core + CDP LiveView)"]
    MGR["ManagedBrowserManager\n(容器配额 / 闲置回收 / 孤儿清理)"]
    EGP["SandboxEgressProxy\n(0600 UDS / DNS 固定 / SSRF 拦截)"]
    FS["FileService\n(工作区入库与下载)"]
  end

  subgraph Container["兄弟容器 axon-browser-runtime (--network=none, --read-only, 1000:1000)"]
    Bridge["stdio 多路复用桥接\n(CDP :9222 + Proxy :18080)"]
    Chrome["chromium-headless-shell\n--proxy-server=127.0.0.1:18080\n--user-data-dir=/tmp/profile"]
  end

  Chat <-->|"HTTP / SSE (含审批卡片)"| API
  Tab <-->|"WS 二进制帧 + frameAck + 键鼠/IME"| API
  API --> SS
  SS --> Pi
  Pi <-->|"进程内直连 rendezvous"| MBA
  MBA <-->|"docker exec -i stdio 隧道 (CDP)"| Bridge
  Bridge <--> Chrome
  Chrome -->|"HTTP/CONNECT (127.0.0.1:18080)"| Bridge
  Bridge <-->|"docker exec -i stdio 隧道 (Egress)"| EGP
  EGP -->|"代理审批"| Pi
  MBA -->|"下载流式入库"| FS
  MGR -->|"Docker CLI / 限额 / 回收"| Container
```

### 1.1 严守仓库边界与目标文件规划

对照 `apps/axon/scripts/check-boundaries.mjs`（`@earendil-works/pi-*` / `SessionManager` / `.jsonl` 禁止逸出 `src/pi/`；`src/web/` 禁止导入 `src/pi/`、`src/session/`、`src/server/`）：

| 层次 | 具体路径 | 变更性质 | 职责 |
| --- | --- | --- | --- |
| 共享契约 | `apps/axon/src/contracts/managed-browser.ts` | 新增 | `viewState`/`controlOwner`/隐私态、多连接错误码、隔离暂存下载通知 DTO（前后端共享） |
| 共享契约 | `apps/axon/src/contracts/interactions.ts` | 小幅扩展 | 如有需要在 `ConfirmationPayload` 的 `network` / `browser` 载荷标注来源为 `managed`，保持向后兼容 |
| Pi 工具层 | `apps/axon/src/pi/browser-read.ts`、`browser-snapshot.ts`、`browser-actions.ts`、`approval-engine.ts` | **零修改复用** | 保持 R2 已验证的工具定义、审批五层漏斗、参数防篡改与混合批拦截 |
| Pi 文件层 | `apps/axon/src/pi/browser-files.ts` | 小幅参数化 | 保留扩展模式 `browserFileLimit = 64 KiB`；增加托管模式可选下载上限与直接字节/流式入库方法（复用既有 `FileService` 与格式/凭据校验） |
| 浏览器动作核心 | `apps/axon/extension/extract.js`、`snapshot.js`、`navigation.js` (`pathGuard`)、`scripts/companion-observe.js`、`companion-input.js` | **零修改复用** | 直接通过 `puppeteer-core` 在托管浏览器上运行 |
| 浏览器动作核心 | `apps/axon/extension/actions.js` | 极小解耦（1 处） | 将 `destination === 'local'` 对 `chrome.permissions` / `chrome.downloads` 的直接调用改为可选注入 `localDownloadHandler`，托管模式不注入即返回禁用提示，零破坏扩展构建 |
| 托管容器层 | `apps/axon/src/execution/managed-browser-docker.ts`、`browser-container-bridge.py` | 新增 | 复用 `docker-client.ts` 与 `sandbox-network-proxy.ts` 隧道模式，负责启动/监督/停止 `--network=none` 托管浏览器容器、CDP stdio 隧道、出口代理隧道、配额与内存护栏、启动孤儿清理 |
| 托管会话适配 | `apps/axon/src/session/managed-browser-manager.ts`、`managed-browser-adapter.ts`、`cdp-liveview-stream.ts` | 新增 | 会话级浏览器实例管理、`controlEpoch` 状态机、隐私硬阻断与迟到拦截、R2 `BrowserRead`/`BrowserSnapshot` 进程内驱动泵、优化版 CDP Screencast 推流管线、下载截获与工作区转存 |
| 会话编排 | `apps/axon/src/session/session-service.ts` | 小幅扩展 | `start()` 支持显式 `browserMode?: 'extension' | 'managed'`（二者单轮互斥）；托管模式下自动挂载 `BrowserRead` + `BrowserSnapshot` + `browserActionTools` 并绑定至 `ManagedBrowserAdapter` |
| 服务端路由 | `apps/axon/src/server/managed-browser-routes.ts`、`app.ts`、`config.ts`、`sandbox-release.ts` | 新增/小幅扩展 | 托管浏览器启停/导航/视图与控制权/隐私/暂存下载/票据 HTTP 路由；`app.server` `upgrade` 挂载 `ws` Live View 通道；新增 `LAB_MANAGED_BROWSER_*` 配置与 `release/sandbox-image.json` `browser` 字段 |
| 前端工作台 | `apps/axon/src/web/ManagedBrowserPanel.tsx`、`useManagedBrowser.ts`、`managed-browser.css`、`main.tsx`、`SituationWorkspace` 宿主、`BrowserReference.tsx` | 新增/小幅扩展 | 右侧分栏托管浏览器面板（Canvas、隐藏 `imeProxy`、地址栏、控制归属/隐私控制条、隔离暂存下载与内联 PDF 通知条）；与本机扩展引用芯片明确区分标识 |
| 容器与交付 | `apps/axon/browser-image/Dockerfile`、`release/sandbox-image.json`、`deploy.sh`、`deploy/.env.example`、`docs/deployment/standard.md` | 新增/小幅扩展 | 单一 `axon-browser-runtime` 镜像构建（`chromium-headless-shell` + `fonts-noto-cjk` + Python 桥接）与离线归档交付 |

---

## 2. 生产驱动选型、R2 复用与模式互斥

### 2.1 生产驱动与实验工具严格分离
- **生产路径统一使用 `puppeteer-core@25.16.0`**（已在 `apps/axon/package.json` `dependencies` 中锁定）：
  - `ManagedBrowserAdapter` 通过 `puppeteer.connect({ browserWSEndpoint, defaultViewport: null })` 连接托管容器经隧道映射的本地 CDP 端点，同时通过 `page.createCDPSession()` 驱动 Live View `Page.startScreencast` / `Input.*` 与 `Browser.setDownloadBehavior`（V1.1 实验 3 已证实双用途 CDP 并发无冲突）。
  - 直接复用 `apps/axon/scripts/companion-observe.js`（`frame.isolatedRealm()`、`frame.accessibility.snapshot()`、`backendNodeId`）与 `companion-input.js`（`adoptBackendNode`、`inspect`、`dispatch`），无需重写整套无障碍树与风险分类器。
- **Playwright 仅限测试与验证**：`@playwright/test` 保持在 `devDependencies`，用于自动化回归、E2E 探测与 V1/V1.1 实验，不进入主应用生产运行链路或 `axon-browser-runtime` 容器镜像。

### 2.2 托管浏览器模式与本机扩展模式显式互斥
遵循父规划「两种运行环境应明确标识，不能在用户不知情时切换执行位置」：
1. 每轮 `POST /api/sessions/:id/messages` 或 `/submissions` 新增可选字段 `browserMode?: 'extension' | 'managed'`（向后兼容：传入 `browserReadId` 且未传 `browserMode` 时等价 `'extension'`）。
2. 同时传 `browserReadId` 与 `browserMode: 'managed'` 返回 `400/409`。指定扩展时不挂载托管工具。未指定模式且无扩展引用时，若部署已启用托管能力且前台轮次具备权限，允许助手按需使用托管工具；无就绪实例不构成请求错误。禁止跨端回退。
3. 后台任务（`internal`）、子代理（`role`）、规划模式下的变更动作、导演台/无业务席位权限账号均拒绝挂载托管浏览器工具（与 `SessionService.allowsBrowserRead` 一致）。
4. 工作台输入框芯片与系统提示词明确区分「本机扩展网页（当前标签页）」与「工作台托管浏览器（云端隔离会话）」，且后者沿用 R2 同等安全提示词（`browserGuidance` + `snapshotGuidance` + `actionGuidance`），不另造新提示词套路。

### 2.3 用户主动打开与助手按需启动（PD-2 已确认）
- 用户打开面板时创建或连接当前会话实例，先显示画面，点击接管后可输入地址或登录。已有实例保持页面、控制归属与隐私状态。
- R2 依赖已有标签页，无法从空白实例发起首次导航。托管路径增加 `browser_open(url)`，与 R2 工具同轮可用。只在实际调用时分配资源，不靠解析聊天中的 URL 自动启动。无页面时读取和动作工具提示先打开页面。有页面时优先复用；新导航仍受同源限制，跨站由用户接管。不得在人工控制或隐私期间另开实例绕过限制。
- 两个入口共用会话管理器，按现有席位、用户、工作区和会话校验归属，合并并发创建。助手首次导航只接受 HTTP(S)，先检查轮次、模式、动作审批和配额，就绪后复核控制权与取消状态，再经助手出口策略访问，成功后重新获取快照。用户同时打开面板只订阅现有实例。
- 助手启动时在对话中标明执行位置并提供展开入口。默认保持原分栏，未订阅时不推流。启动失败释放预留配额并清理半成品，拒绝访问时返回原因，不改用本机扩展。

---

## 3. `chromium-headless-shell` 单运行时与内联 PDF 承接方案

### 3.1 单一运行时决策与镜像构成
- 依据用户决策与 V1/V1.1 实测，R3 **仅构建和交付单一 `axon-browser-runtime` 镜像**（`node` 非必需，基础镜像 `debian:bookworm-slim` + `python3` 轻量桥接 + 锁定版 `chromium-headless-shell` 153.x + `fonts-noto-cjk` + 最小共享库），不默认打包 Full Chromium 或提供运行时双切开关。
- 预估单镜像体积约 `1.0–1.3 GB`（基于 V1 同基座去除 Full Chromium 与 Playwright 全量测试依赖后的工程估算，实际体积以阶段 1 Linux Docker 构建产物为准）。

### 3.2 内联 PDF、非 `browser_download` 下载归因、隐私防旁路与暂存限额清理

V1.1 `exp4b-inline-pdf-check.ts` 实测证实：`headless-shell` 访问 `Content-Disposition: inline` PDF（直连 URL 或 `<iframe src="*.pdf">`）时不会内联渲染，而是触发文件下载并使 `<iframe>` 保持空白。结合仓库代码审计，现状能力与缺口如下：

| 维度 | 仓库现有能力 | 明确缺口 | R3 工程承接方案 |
| --- | --- | --- | --- |
| 文件入库与下载 | `FileService`（`src/files/service.ts`）支持工作区流式入库、同名防覆盖后缀、按工作区/席位鉴权下载 | `BrowserFiles`（`src/pi/browser-files.ts`）受 R2 扩展 base64 限制硬上限为 `64 KiB`（低于常见 PDF 体积） | R3 经 CDP `Browser.setDownloadBehavior({ behavior: 'allowAndName', downloadPath: '/tmp/downloads', eventsEnabled: true })` 截获下载；先按归因与隐私规则分流至**宿主机独立隔离暂存区**（`<dataDir>/tmp/managed-browser-staging/<browserId>`，`0700`，位于工作区外、Pi 与沙盒不可见），仅在获得合法授权后校验格式（`%PDF-`/`%%EOF`、UTF-8 文本白名单）并流式写入 `FileService`（上限 `LAB_MANAGED_BROWSER_MAX_DOWNLOAD_BYTES = 20 MiB <= LAB_MAX_FILE_BYTES`） |
| 在线预览 | `src/server/file-preview.ts` 支持 PNG/JPEG（<=16M px）与 UTF-8 纯文本（<=1 MiB） | `.pdf` 请求 `?preview=1` 返回 `415 FILE_PREVIEW_UNAVAILABLE`，**无工作区在线 PDF 预览器** | **本轮不新建在线 PDF 渲染器**。暂存完成后在托管浏览器面板顶部展示非阻塞提示条：「检测到下载/PDF 文件 `<name>`（来源 `<origin>`，`<size>`）」，提供按钮：①「下载本机查看」（经鉴权端点直接流式下载到用户本机，不经过工作区）；②「存入工作区供分析」（仅 `privacyPaused === false` 且用户显式点击后写入 `FileService` 并可引用到对话）；③「丢弃」 |
| `<iframe>` 空白体验 | 无既有提示 | `headless-shell` 下 `<iframe src="*.pdf">` 触发下载后原框体呈纯空白（`exp4b` 实测），用户易误判为加载故障 | 宿主机联立监听 CDP `Network.responseReceived`（`mimeType === 'application/pdf'` 且 `frameId !== mainFrameId`）与 `Browser.downloadWillBegin`；命中时向前端推送 `{ type: 'downloadStaged', stagingId, filename, origin, size, inIframe: true, isPdf: true, privacyTainted }`，在面板顶部显式告知“当前托管浏览器不支持页内预览 PDF，原嵌入区空白属正常现象” |
| 模型解析分析 | `axon-file-runtime` 已预装 `pypdf==5.8.0`，Pi 可在沙盒中读取工作区 PDF 文本 | `pypdf` 仅支持文本层 PDF，**扫描图片型 PDF 暂无 OCR 能力** | 用户显式存入工作区并引用到对话后，由现有沙盒 `pypdf` 提取文本；若提取文本为空，如实回复“可能为扫描件，当前执行镜像不含 OCR，请下载本机查看” |

#### 全场景下载归因矩阵（严禁以“当前处于接管态”作为人工授权证明）

CDP `Browser.downloadWillBegin` 无法可靠证明下载一定出自用户主动意图（接管期间恶意页面脚本、隐藏 `<iframe>` 或跳转均可静默触发下载）；且工作区文件对 Pi/沙盒可见，自动入库将构成隐私泄露旁路。因此每个下载在 `downloadWillBegin` 瞬间即打标 `{ guid, startEpoch: controlEpoch, startOwner: controlOwner, startPrivacy: privacyPaused, toolCallId?, sourceUrl }`，按以下硬规则处置：

| 下载触发/时序场景 | 归因判定 | 允许动作与硬边界 |
| --- | --- | --- |
| **1. 助手 `browser_download` 触发（同 epoch、`agent`、`privacyPaused=false`）** | 已绑定 R2 `ApprovalEngine` 单次确认许可与 `toolCallId` | 仅当完成时仍满足 `controlEpoch === startEpoch`、`controlOwner === 'agent'`、`privacyPaused === false` 且通过类型/大小校验，方流式入库工作区；否则按跨 epoch 迟到下载直接作废删除 |
| **2. 非 `browser_download` 点击/导航（含直连内联 PDF，接管期间 `privacyPaused=false`）** | **无法仅凭接管态证明人工入库授权**（`unverified_page_download`） | **默认不自动入库工作区（PD-3 已确认）**；流式移入宿主机隔离暂存区并立即删除容器副本，仅通知人类在顶栏选择「下载本机查看」「显式存入工作区」或「丢弃」 |
| **3. 脚本自动下载（`a.click()` / `Blob` / 重定向）与 `<iframe>` 下载（含 `<iframe src="*.pdf">`）** | **未归因页面下载**（不论处于 `agent` 或 `human` 态） | **严禁自动入库工作区**；若发生于 `agent` 态且无对应 `browser_download` 许可，绝不绕过审批写入工作区，仅入用户隔离暂存并提示人类处理（`<iframe>` PDF 附空白原因说明） |
| **4. `privacyPaused === true` 期间发起或完成的下载** | **隐私污染（`privacyTainted = true`）** | **绝对禁止入库工作区，且严禁向模型/Pi 暴露任何文件名、URL 或下载事件（阻断工作区旁路泄露）**；界面仅提供「下载本机查看」与「丢弃」（禁用「存入工作区」）；**退出隐私模式或销毁容器时立即物理删除全部残留隐私暂存文件**（若用户确需让助手分析，须先下载本机检查后再通过常规文件上传手动分享） |
| **5. 跨 `controlEpoch` 迟到下载**（如 `agent` 期间发起、接管/开启隐私后才完成；或 `privacyPaused` 期间发起、退出隐私后才完成） | **已失效 / 可能被隐私污染** | ① 若 `startPrivacy === true` 或完成时 `privacyPaused === true`：按场景 4 标记 `privacyTainted = true`，绝不入库工作区；② 若属 `browser_download`：立即作废并删除容器与暂存文件，工具返回中止/失效；③ 若属非 `browser_download` 跨代次完成：严禁自动入库，若已交还给 `agent` 则直接丢弃清理（不遗留未确认文件） |

> [PD-3 已确认采用 A](prd.md#4-产品决策)。未获单次下载审批的文件不自动入库。隔离暂存文件仅由用户处理，隐私与跨代次下载按上表执行。

#### 下载资源限额与强制清理契约
为防止恶意页面连续自动下载打满容器 `/tmp`（`256 MiB tmpfs`）或宿主机磁盘：
- **单文件硬上限**：`LAB_MANAGED_BROWSER_MAX_DOWNLOAD_BYTES = 20 MiB`（不超过 `LAB_MAX_FILE_BYTES`）；`Browser.downloadProgress` 一旦观测到 `totalBytes` 或 `receivedBytes` 超限，立即调用 `Browser.cancelDownload({ guid })` 并删除容器内半成品。
- **并发与队列限流**：单容器最多同时进行 `2` 个活跃下载；单浏览器隔离暂存区最多保留 `5` 个未确认文件且总计不超过 `50 MiB`；超额时直接 `Browser.cancelDownload` 拦截并在面板告警「检测到页面连续自动下载，已拦截多余文件」。
- **生命周期清理**：容器 `/tmp/downloads/<guid>` 在流式读入宿主机暂存、取消或失败后立即 `unlink`；宿主机暂存文件（`<dataDir>/tmp/managed-browser-staging/<browserId>`，`0700`）在用户点击「下载本机查看」传输完毕、「存入工作区」完成、「丢弃」、达到 `10 min` TTL、退出隐私（针对 `privacyTainted` 文件）或容器停止/崩溃时立即删除；Axon 进程启动时同步清扫残留孤儿暂存目录。

### 3.3 兼容性回退决策门槛（何时才重评 Full Chromium）
R3 默认不引入双运行时；仅当**真实内网业务试点**中满足以下任一硬条件时，才发起独立变更评审引入可选 Full Chromium 镜像（按配置切换，仍不强制双开）：
1. 核心高频业务系统要求必须在网页内联 PDF Viewer 中直接完成交互（如页内电子签章、不可导出的动态 PDF 表单填写或浏览器内置打印预览）。
2. 核心业务系统依赖 `headless-shell` 明确缺失且无替代方案的完整 Chromium 特性（如特定内置组件/扩展协议）。
3. 生产试点实测出现无法通过启动参数修复的渲染/兼容性 P0 阻塞。

---

## 4. Live View 传输协议、自适应优化与三栏桌面交互

### 4.1 鉴权与 WebSocket 连接建立（复用 Fastify 现有认证体系）
为复用 `apps/axon/src/server/auth.ts` 的完整会话 Cookie、CSRF 与 `x-axon-view` 校验，避免在 `upgrade` 阶段重复实现脆弱的自定义鉴权：
1. 前端展开托管浏览器面板时，先发普通 Fastify POST：`POST /api/sessions/:id/managed-browser/liveview-ticket`（自动经过 `axon.session` Cookie、`x-csrf-token`、`x-axon-view`、席位/会话归属与 `authValid()` 校验），服务端签发 **15 秒有效、单次消费**的内存票据 `ticket`，绑定 `{ userId, seatId, sessionId, viewId, browserId }`。
2. 前端发起 `WS /api/sessions/:id/managed-browser/ws?ticket=<ticket>`；服务端 `app.server` `upgrade` 处理器校验：
   - `Origin` 必须命中 `app.ts` 同源 `trustedOrigins`（防 CSWSH）；
   - 请求头必须携带同一登录会话的 `axon.session` Cookie 且与票据绑定一致；
   - 原子消费 `ticket`（禁止重放）。
3. 连接存活期间，服务端每 `5 s` 复核 `authValid()`（与 `turn-routes.ts` SSE 鉴权保活一致），登录失效或被登出立即关闭 WS（`4401 AUTH_EXPIRED`）并停流。

### 4.2 二进制帧协议与优化版 CDP Screencast 管线（落地 V1.1 实测机制）

#### 帧格式（服务端 -> 客户端，Binary WS Frame）
沿用 V1.1 验证的 18 字节定长头 + JPEG 负载：
- `[0..3]` `uint32 BE` `frameSeq`（单调递增帧号）
- `[4..11]` `float64 BE` `serverTs`（服务端发送毫秒时间戳）
- `[12..13]` `uint16 BE` `width`（远端视口宽）
- `[14..15]` `uint16 BE` `height`（远端视口高）
- `[16]` `uint8` `flags`（`bit 0 = 1` 表示停手高清补帧 `hdRecovery`）
- `[17]` `uint8` `quality`（实际编码 JPEG 质量 `55 / 70 / 85`）
- `[18..]` JPEG 图像字节

#### 控制与背压消息（JSON Text WS Frame）
- 客户端 -> 服务端：`frameAck { frameSeq }`、`mouse { action, x, y, button, buttons, clickCount }`、`wheel { x, y, deltaX, deltaY }`、`insertText { text }`、`key { action, key, code, windowsVirtualKeyCode, modifiers }`、`resize { width, height }`。
- 服务端 -> 客户端：`state { viewState, controlOwner, privacyPaused, controlEpoch, url, title, canGoBack, canGoForward, viewport }`、`notice { kind, message, ... }`（含隔离暂存下载/内联 PDF 通知、闲置倒计时提醒）。

#### 四项核心优化策略（基于 V1.1 实验 1 实测参数 + 自适应微调）
1. **关闭即停流**：`viewState === 'closed'` 或无活跃 WS 时立即 `Page.stopScreencast()`，清零定时器与待发帧，出站严格 `0 B/s`（**仅停流，不改变 `controlOwner` 与 `privacyPaused`**）。
2. **1 帧在途最新帧背压**：服务端维护 `inFlightSeq` 与单槽位 `pendingLatest`；在客户端回传 `frameAck` 前到达的新帧覆盖 `pendingLatest`（丢弃陈旧中间帧），并设 `4000 ms` 异常丢包安全阀，彻底消除 TCP 队列积压。
3. **按控制归属分级质量与 RTT 自适应限帧**：
   - `controlOwner === 'agent'`（`viewState === 'open'` 观看态）：默认 `quality = 70`、上限 `2.5–3 fps`（最小间隔 `333–400 ms`），叠加 SHA-1 帧去重跳过静止重复帧。
   - `controlOwner === 'human'`（`viewState === 'open'` 接管态）运动期（收到 `wheel` 或按键拖拽 `mouseMoved`）：异步切换 `Page.startScreencast` 至 `quality = 55`（绝不阻塞输入派发）；帧率上限按服务端观测到的单帧 `frameAck` EWMA 往返耗时自适应：
     - `ewmaFrameRtt < 70 ms`（百兆/千兆局域网）：放宽至 **`15 fps`**（`minInterval = 66 ms`），弥补 V1.1 实验 1 中 100 Mbps 下固定 10 fps 带来的 ~70 ms 额外延迟；
     - `70 ms <= ewmaFrameRtt < 160 ms`（10 Mbps 专线）：收敛至 **`10 fps`**（`minInterval = 100 ms`）；
     - `ewmaFrameRtt >= 160 ms`（3 Mbps 窄链路）：收敛至 **`6–8 fps`** 并依靠 1-in-flight 背压自然贴合链路吞吐。
4. **停手高清补帧**：最后一次运动输入 `300 ms` 后退出运动态，先恢复 Screencast 至 `q=85`，再经 `Page.captureScreenshot({ format: 'jpeg', quality: 85 })` 发送 `flags=1` 高清静帧；背压槽位中保护待发 HD 帧不被静止普通帧覆盖（V1.1 已验证 4 档网络均稳定恢复至 SSIM `0.9905–0.9919`）。

### 4.3 桌面三栏集成、中文 IME 与重连
- **桌面布局（PD-4）**：保留 `SituationWorkspace` 三栏布局及可拖拽分隔条（对话区最小 320px，右侧最小 420px）。右侧用标签切换地图和浏览器。内嵌时切走浏览器即停流，地图视角与选中项保留。浏览器弹出后原位提供「定位窗口」「收回」。
- **弹出与收回**：参考 `apps/axon/src/web/situation/popout.ts` 与 `SituationPopoutPage.tsx` 的窗口生命周期，使用独立窗口名与同源入口，不传地图快照。仅由用户点击同步打开，窗口受阻或握手失败保留原视图。目标窗口核验来源、窗口引用及当前身份和会话，独立申请一次性票据，URL 不携带票据。复用同一浏览器实例和面板组件。
- **单路切换**：用户显式弹出或收回是同一用户发起的显示位置迁移，沿用多连接校验。新窗口就绪后由服务端原子替换订阅，旧连接停止输入、清除画面且不重连。旧连接迟到的关闭事件不能停止新流。新视口就绪后恢复输入，控制权、隐私锁与页面不变。未参与迁移的标签页仍受 §5 防抢占规则约束。
- **关闭与故障**：独立窗口展示期间主窗切到地图不发送关闭事件。显式收回时激活浏览器标签。直接关闭独立窗口则停流并保留主窗当前布局，用户可重新展开。主窗离开会话、退出登录或切换席位时撤销原窗口订阅并清屏，禁止旧连接重连。以下停流条件只针对当前有效订阅。
- **视口动态缩放**：前端 `ResizeObserver` 监听画布容器尺寸，防抖 `150 ms` 发送 `{ type: 'resize', width, height }`（夹紧 `360..2560 × 320..1600`），服务端调用 `page.setViewportSize` 并重启 Screencast，实现 1:1 像素渲染与零坐标偏移（规避 Headful Chromium 500 px 最小窗限制）。
- **中文 IME 与剪贴板**：前端在 Canvas 旁维护隐藏 `<textarea id="ime-proxy">`，鼠标点击 Canvas 聚焦时同步聚焦 `ime-proxy`；监听 `compositionstart` / `compositionend` / `input` / `paste`，将合成上屏文本与粘贴文本直接发 `{ type: 'insertText', text }`，服务端经 CDP `Input.insertText` 写入远端页面（完全由用户桌面浏览器承接 OS IME，不依赖容器内安装中文输入法）；退格/方向键/Enter/Ctrl+A 等走 `Input.dispatchKeyEvent`。
- **异常断线重连**：前端监听 WS `close`（排除主动 `closed`、被新标签替换 `4001` 或登录过期 `4401`），按 `1s -> 2s -> 4s -> 8s` 退避重申一次性 `liveview-ticket` 重连，展示“连接已断开，正在重连…”遮罩且不清空页面。

---

## 5. 画面订阅与控制权分离状态机、隐私硬阻断、多连接与断线策略

### 5.1 正交状态模型与单调 `controlEpoch`（彻底消除隐式交还）

为避免“接管态收起面板 -> 重新展开变成观看态”导致的隐式交还风险，服务端将**画面订阅**与**控制归属**拆分为正交状态，再叠加密闭隐私锁与单调递增整数 `controlEpoch`：

| 状态维度 | 取值 | 职责与迁移约束 |
| --- | --- | --- |
| **`viewState`**（画面订阅） | `'closed' \| 'open'` | 仅控制 Live View WS 与 `Page.startScreencast`/`stopScreencast`。内嵌时切走、关闭独立窗口、离开会话或当前 WS 断线仅迁移 `open -> closed`（立即停流 `0 B/s`）；重新展开仅迁移 `closed -> open` 恢复画面。**`viewState` 变化绝不修改 `controlOwner` 或 `privacyPaused`** |
| **`controlOwner`**（控制归属） | `'agent' \| 'human'` | 唯一决定谁可驱动浏览器。每次迁移均强制 `controlEpoch += 1` 且调用 `proxy.endExecution()` 撕毁旧执行上下文的活跃代理连接/隧道。**从 `'human'` 回到 `'agent'` 有且仅有用户显式点击「交还助手」**（且要求 `privacyPaused === false` 或同步显式确认「退出隐私并交还助手」） |
| **`privacyPaused`**（隐私暂停锁） | `boolean` | 开启时自动切入 `controlOwner = 'human'` 并 `controlEpoch += 1`；仅能由用户显式关闭；收起、切地图、断线、重连均不自动解除 |

```mermaid
stateDiagram-v2
  state "画面订阅 (viewState)" as VS {
    [*] --> closed : 容器就绪
    closed --> open : 展开面板 + 鉴权 WS 连接\n(保持原 controlOwner 与 privacyPaused)
    open --> closed : 关闭当前预览或断线\n(立即 stopScreencast 0 B/s;\n绝不改变 controlOwner 与 privacyPaused)
  }

  state "控制归属 (controlOwner) + 隐私锁" as CO {
    [*] --> agent : 容器就绪 (privacyPaused=false)
    agent --> human : 点击「人工接管」或开启「隐私暂停」\n(epoch++, 同步中止 turn/读取/旧审批,\n撕毁 agent 代理隧道)
    human --> agent : 仅显式点击「交还助手」且退出隐私\n(epoch++, 清空旧 ref/隐私暂存,\n撕毁 human 代理隧道, 强制新 snapshot)
  }
```

> **UI 呈现映射**：前端工具栏仍向用户清晰呈现直观状态徽标——`viewState='closed'` 时显示「已收起（后台保活 · 人工接管中/助手待命）」；`viewState='open' & controlOwner='agent'` 为「观看助手」；`viewState='open' & controlOwner='human'` 为「人工接管中（助手已暂停）」（若 `privacyPaused=true` 叠加红色隐私锁横幅）。当用户在人工接管中收起或切走地图后再切回，面板仍处于「人工接管中」并持续阻断助手，直至用户主动点击「交还助手」。

### 5.2 接管、隐私阻断与迟到结果拦截时序

```mermaid
sequenceDiagram
  participant Human as 桌面用户 (Live View)
  participant Host as ManagedBrowserAdapter
  participant Proxy as SandboxEgressProxy
  participant Pi as Pi Tools / ApprovalEngine
  participant Chrome as Headless Shell (CDP)

  Note over Host,Pi: controlOwner=agent: 正在运行 browser_read / 挂起 commit 审批
  Human->>Host: POST /control {owner:'human'} 或 /privacy {paused:true}
  Host->>Host: controlEpoch++ ; controlOwner='human' ; (privacyPaused=true)
  Host->>Proxy: endExecution(agentExecToken) 撕毁 agent 既有连接/HTTPS 隧道
  Host->>Pi: 同步触发 turnAbort.abort('TAKEOVER_ACTIVE' / 'OBSERVATION_PAUSED')
  Host->>Pi: BrowserRead.invalidate(true) + BrowserSnapshot.close('stopped')
  Pi-->>Pi: 挂起中的 ApprovalEngine.review() 立即中止, permit 作废
  Chrome-->>Host: 迟到的 extractPage / observe / browser_download 结果返回
  Host->>Pi: 校验 epoch 不匹配 / BrowserRead 409 / BrowserSnapshot.complete()===false
  Note over Host,Pi: 迟到观察与迟到下载 100% 丢弃, 零字节进入模型或工作区
  Human->>Host: (若关闭当前预览或断线) viewState -> 'closed'
  Note over Host: 仅停流 0 B/s; controlOwner 保持 'human', privacyPaused 保持 true
  Human->>Host: WS 键鼠/IME 输入账号密码或扫码 (viewState='open')
  Host->>Chrome: Input.dispatch* / Input.insertText (仅人类通道放行)
  Pi->>Host: (若误触) 模型请求 observe / screenshot / read
  Host-->>Pi: 硬拒绝 403 OBSERVATION_PAUSED / TAKEOVER_ACTIVE (零像素/零文本)
  Human->>Host: 显式点击「退出隐私并交还助手」
  Host->>Proxy: endExecution(humanExecToken) 撕毁 human 既有连接/HTTPS 隧道
  Host->>Host: 清除隐私暂存, privacyPaused=false, controlOwner='agent', controlEpoch++
  Note over Host,Pi: 旧 ref 与旧审批已清空; 新一轮必须先执行 browser_snapshot 才允许动作
```

### 5.3 核心安全硬不变式（全部已在 V1.1 实验 2 实测验证原型）
1. **模型所有观察通道统一过 `assertModelObservationAllowed()`**：涵盖 `browser_read`、`browser_snapshot`、动作回执附带观察、以及未来若引入的任何模型截图接口；只要 `privacyPaused === true` 或 `controlOwner !== 'agent'` 或 `epoch !== turnEpoch`，全部同步抛错 `OBSERVATION_PAUSED` / `TAKEOVER_ACTIVE`。
2. **在途迟到结果零泄露（含观察与下载）**：工作协程完成提取/快照/下载后，写入 `BrowserRead.exchange()` / `BrowserSnapshot.complete()` / `FileService` 前后双次核验 `epoch`、`controlOwner` 与 `privacyPaused`，配合 `BrowserRead` 的 `409` 与 `BrowserSnapshot.complete() === false` 双保险拦截；隐私期间任何下载绝对禁止进入工作区，关闭工作区文件旁路。
3. **旧审批不可复活**：`ApprovalEngine` 与 `browserActionTools` 的 `authorize` 回调绑定 `turnAbort.signal` 与 `controlEpoch`，接管/隐私触发时即使前端延迟点击旧审批卡片的「确认执行」，服务端 `respondInteraction` / `execute` 均返回 `409` / 拒派发，零 DOM 副作用。
4. **交还后强制重新观察且无隐式交还**：唯有显式「交还助手」动作可将 `controlOwner` 迁回 `'agent'`；交还时清空 `snapshots` 引用表、撕毁人类代理隧道、清除残留隐私暂存并递增 `controlEpoch`，新轮次未调用新 `browser_snapshot` 前任何动作工具均被 `checkPermissions` 硬拒绝。
5. **敏感页自动提示**：宿主机监测主框架 URL/DOM 含 `input[type=password]` 或登录页特征时，向前端发送非侵入提醒「检测到密码/登录表单，建议开启隐私暂停后接管输入」（不强行篡改用户状态，提示明确可控）。

### 5.4 多连接策略与断线策略

| 场景 | 策略设计 | 设计理由 |
| --- | --- | --- |
| **跨用户 / 跨席位访问同一托管浏览器** | 严格 `403 FORBIDDEN` | 容器绑定 `{ actorUserId, seatId, workspaceId, sessionId }`，绝不跨人共享画面或会话 Cookie |
| **同一用户在第二标签页打开同一会话（`controlOwner === 'agent'`）** | 新连接接管 Live View 流，服务端以关闭码 `4001 REPLACED_BY_NEW_VIEW` 断开旧 WS，旧页展示「已在其他标签页打开预览，点击切回」 | 避免双路同时编码推流浪费 CPU 与带宽 |
| **同一用户在第二标签页打开同一会话（`controlOwner === 'human'` 或 `privacyPaused === true`）** | 禁止静默抢占：新标签页默认只读提示「当前正在另一标签页人工接管/隐私登录中」，需显式点击「转移到当前标签页接管」才触发 `4001` 替换旧连接 | 防止同一用户误开新标签打断正在进行的登录或泄露隐私态 |
| **内嵌时收起或切至地图 / 关闭独立窗口 / 当前 WS 异常断线（`controlOwner === 'agent'`）** | `viewState` 置为 `'closed'` 并立即 `Page.stopScreencast()` 停流（`0 B/s`）；若当前存在前台 Pi 请求，**不取消该请求**（对齐 `hitl.md` 既有约定） | 仅关闭画面推流，不因前端网络抖动或切看地图误杀正常查询 |
| **内嵌时收起或切至地图 / 关闭独立窗口 / 当前 WS 异常断线（`controlOwner === 'human'` 或 `privacyPaused === true`）** | `viewState` 置为 `'closed'` 立即停流（`0 B/s`），**严格保持 `controlOwner = 'human'` 与 `privacyPaused` 不变**（绝不因收起、切地图或断线隐式交还给助手，同时中止无前景人工连接的新出站请求）；容器在闲置时限内保活等待重新展开或重连 | 彻底杜绝收起再展开或网络抖动期间模型趁机接管或读取敏感页面 |

---

## 6. 容器隔离、出口审批代理、配额回收、离线交付与故障处置

### 6.1 容器与席位/会话隔离参数

完全对齐 `apps/axon/src/execution/docker.ts` 与 `docs/deployment/standard.md`：

```text
docker run --detach --pull=never \
  --name axon-browser-<ownerHash>-<browserId> \
  --label io.axon.browser.instance=<ownerHash> \
  --label io.axon.browser.session=<sessionId> \
  --label io.axon.browser.seat=<seatId> \
  --network=none \
  --read-only \
  --init \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  --user <uid>:<gid> \
  --cpus=1.5 \
  --memory=512m --memory-swap=512m \
  --shm-size=128m \
  --pids-limit=256 \
  --tmpfs /tmp:rw,nosuid,nodev,size=256m,mode=1777 \
  --env HOME=/tmp --env LANG=zh_CN.UTF-8 \
  <immutableBrowserImageId>
```

- **零宿主机端口与零宿主机卷挂载**：
  - 容器**不挂载** `/workspace`、`/data` 或 `/var/run/docker.sock`（比文件沙盒更隔离，防止浏览器零日漏洞直接读写工作区文件！）；
  - 容器**不暴露**任何宿主机 TCP 端口（`--network=none`）；
  - 宿主机通过两条 `docker exec -i` stdio 多路复用桥接进程（复用 `sandbox-network-proxy.ts` 帧协议 `FRAME_READY/OPEN/DATA/EOF/CLOSE`）分别连接容器内 `127.0.0.1:9222`（CDP）与提供容器内 `127.0.0.1:18080`（HTTP/HTTPS 出口代理）；
  - Chromium 启动参数：`--remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --proxy-server=http://127.0.0.1:18080 --host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE 127.0.0.1" --user-data-dir=/tmp/profile --no-sandbox --disable-dev-shm-usage --disable-background-networking --disable-sync --no-first-run --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --enable-webgl --ignore-gpu-blocklist --lang=zh-CN`。
  - **安全权衡透明说明**：因容器以非 root + `--cap-drop=ALL` + 无 `--privileged` 运行，无法启用 Chromium 内部 Linux userns 沙盒，故需 `--no-sandbox`；安全边界由外层容器的 `--network=none`、`--read-only`、`--cap-drop=ALL`、`no-new-privileges`、`--pids-limit`、零工作区直挂与出口代理共同兜底（须在阶段 1 Linux Docker 环境实测验证 `--shm-size=128m` + `--disable-dev-shm-usage` + `--pids-limit=256` 稳定性）。

### 6.2 出口网络审批代理（复用 `SandboxEgressProxy`，严格限制 `plan` 模式与人机隔离）

> 本节记录 R3 现行机制。已实施的人工策略配置、判定顺序与故障诊断见 [人工接管网络权限方案](human-network-policy.md)。

直接复用 `apps/axon/src/execution/sandbox-network-proxy.ts` 与 `sandbox-private-network.ts`（同一套 `SandboxNetworkConfig`：`LAB_SANDBOX_NETWORK_*` + `LAB_SANDBOX_PRIVATE_NETWORK_POLICY` + `LAB_SANDBOX_ALLOW_PRIVATE_TARGETS`，避免造两套网络策略配置），并严格对齐两处核心源码契约：

- **源码事实 1（`sandbox-network-proxy.ts:397`）**：`handleConnect` 对全部 HTTPS 请求以 `method = 'CONNECT'` 调用 `evaluateTarget`，代理只看见目标 `host:port`，**无法检查 TLS 隧道内的 HTTP 方法和路径**。
- **源码事实 2（`approval-engine.ts:101`）**：`mode === 'plan'` 时，仅当 `allowRule?.ruleId === 'network.allowed_domain' && ['GET', 'HEAD'].includes(input.method)` 才放行；因此 **`plan` 模式白名单 `GET`/`HEAD` 不涵盖 `HTTPS CONNECT`**，所有 `HTTPS CONNECT` 均返回 `403 mode.plan`。**R3 不承诺规划模式下的 HTTPS 只读访问，也不放宽 `approval-engine.ts:101` 规则。**
- **长连接隧道撕毁（`sandbox-network-proxy.ts:177, 409`）**：浏览器容器会复用 HTTP/2 与 TLS `CONNECT` 长隧道。每次发生 **Pi 轮次起止、会话模式切换（尤其切入 `plan` 或 `manual`）、`controlOwner` 切换（`agent <-> human`）、或开启/退出 `privacyPaused`** 时，宿主机必须立即轮换/撤销当前代理执行上下文令牌并调用 `proxy.endExecution(prevToken)`，通过 `AbortController` 强制撕毁所有既有连接与已建 `CONNECT` 隧道，防止旧阶段授权的 HTTPS 隧道在模式收紧或控制权移交后继续透传流量。

#### 全运行态网络审批与人机授权边界矩阵

| 运行上下文 | 代理判定路径与授权域 | 硬安全底线与限制 |
| --- | --- | --- |
| **所有请求（前置硬拦截）** | `matchesAnyDomainPattern(blockedDomains)` + `resolvePinnedTarget()`（DNS 固定防重绑定、拦截 `BLOCKED_PORTS`、元数据/回环地址/Axon 自身管理端口、混合地址族、未许可私网 CIDR） | **任何模式（含人工接管与后台保活）均不可绕过** |
| **Agent 活跃前台轮次（`controlOwner === 'agent'` 且存在活跃 Pi turn，含 `viewState = 'closed'` 收起面板）** | 路由至现有 `ApprovalEngine.evaluateNetworkEgress()`，使用托管浏览器独立的 **Agent 授权域**（不与 `bash` 沙盒共享 `network:<endpoint>` 信任键，也不因人工访问扩大权限）：<br>• `plan` 模式：严格按 `approval-engine.ts:101`，仅放行 `network.allowed_domain` 的明文 HTTP `GET`/`HEAD`，**所有 `HTTPS CONNECT` 与非白名单目标一律 `403 mode.plan`**（助手在 `plan` 模式下仅可读取已加载页面 DOM，新 HTTPS 导航须切至 `manual`/`auto` 或人工接管）；<br>• `manual` / `auto` 模式：按现有策略在主对话区展示审批卡片，支持会话级信任 | 沿用 `hitl.md` 审计记录（`axon.policy.v1`）与 `InteractionMutexQueue`；轮次结束或中止时 `endExecution()` 立即撕毁本次建立的代理连接与隧道 |
| **人工接管活跃前端（`controlOwner === 'human'` 且 `viewState === 'open'`）** | **PD-1 已确认**。代理执行管理员部署策略。允许公网时普通公网直接放行，受限部署仅放行明确许可的目标，私网须单独满足管理员许可。页面导航、认证跳转和子资源执行同一规则。未获准则返回 `403` 并提示策略限制，不弹确认框。 | 保留全部硬拦截与审计。不创建人工授权表，不读写助手或沙盒信任记录。交还时 `endExecution()` 关闭人工隧道，助手后续请求重新按自身权限判定。 |
| **无活跃 Pi 轮次且非可见人工接管**（含 `viewState === 'closed'` 后台保活页面、`controlOwner === 'agent'` 轮次间闲置、`controlOwner === 'human'` 面板收起或 WS 断线） | **默认拒绝（fail-closed，`403 NO_ACTIVE_EXECUTION_CONTEXT`）**：不回退 `defaultExecution`，不弹出无人值守审批，不延续旧隧道，防止已收起或闲置的后台页面脚本静默回传数据或扩大访问面 | 若在 `human` 态关闭当前预览或断线，立即撕毁活跃人工隧道；重新展开处于 `human` 态后用户刷新/操作再按部署策略评估 |

> **子资源与认证跳转**：人工接管时无需逐域名确认。若统一认证或 CDN 受限，提示管理员检查允许范围。助手仅在自己的授权域内复用已批准的站点信任。

### 6.3 凭据、下载暂存与数据留存边界
- **零凭据留存**：`--user-data-dir=/tmp/profile` 位于容器临时 `tmpfs`，容器销毁即物理清零；关闭自动填充、密码保存与浏览历史同步；模型审批与审计日志对表单输入沿用 `browserAudit` 脱敏。
- **隔离暂存与安全入库链路**：下载落入容器 `/tmp/downloads` -> 宿主机流式拉取至位于工作区外的独立暂存目录 `<dataDir>/tmp/managed-browser-staging/<browserId>`（`0700`，Pi 与文件沙盒完全不可见；同步检查防路径穿越、非符号链接、单文件 `<= 20 MiB` 与 `<= LAB_MAX_FILE_BYTES`）并立即删除容器副本 -> 按 §3.2 归因矩阵处置（`privacyTainted` 严禁入库工作区；非 `browser_download` 未归因下载默认不自动入库，由人类选择本机下载、显式校验入库或丢弃）-> 仅在授权入库时执行格式魔数校验（PDF `%PDF-`/`%%EOF`、TXT/CSV UTF-8 无 NUL/无 HTML 脚本头）并经 `FileService.createUpload` + `receiveUpload` 写入当前工作区（同名自动追加后缀），写入后立即清除暂存副本。

### 6.4 配额、内存护栏与自动回收

| 控制项 | 建议默认值（可经 env 调整） | 行为与说明 |
| --- | --- | --- |
| `LAB_MANAGED_BROWSER_ENABLED` | `false`（镜像未就绪时自动降级关闭，待试点成熟后可默认 `true`） | 关闭时隐藏/置灰入口，不影响聊天与本机扩展 |
| `LAB_MANAGED_BROWSER_MAX_PER_USER` | `1` | 同一登录用户最多同时保活 1 个托管浏览器容器；在新会话打开时提示「关闭旧会话浏览器并在此打开」 |
| `LAB_MANAGED_BROWSER_MAX_TOTAL` | `6`（随宿主机规格按 Linux 实测调整） | 宿主机级总并发上限；超限时返回 `503 BROWSER_CAPACITY_FULL` 提示稍后重试 |
| `LAB_MANAGED_BROWSER_MIN_HOST_AVAIL_MB` | `512` | Linux 宿主机创建新容器前读取 `/proc/meminfo` `MemAvailable`（无 Swap 宿主机防 OOM 硬护栏），低于阈值直接拒绝扩容 |
| `LAB_MANAGED_BROWSER_IDLE_MINUTES` | `15`（收起态且无活跃 turn 计时） | 到期前 `2 min` 若有 WS 推送提醒；到期自动停止并销毁容器，释放全部内存；用户登出或删除/归档会话时同步触发清理 |
| 启动孤儿清理 | 与 `DockerExecutionService.initialize()` 同机制 | Axon 启动时扫描 `label=io.axon.browser.instance=<ownerHash>` 并强制 `docker rm -f`，绝不误删同机其他 Axon 实例容器 |

### 6.5 离线交付与部署集成
对照 `docs/deployment/standard.md` 与 `apps/axon/src/server/sandbox-release.ts`：
1. 新增第 4 个平级非 root 标准镜像：`axon-browser-runtime:<版本或摘要>`（支持 `linux/amd64` 与 `linux/arm64`）。
2. 扩展 `release/sandbox-image.json` 的 `PlatformImageBindings`：`{ runtime, scanner?, browser? }`，保持 `@sha256:` 摘要或离线 `imageId` 强校验。
3. 扩展 `deploy.sh` 离线导入与预检逻辑：若交付包 `images/` 包含 `axon-browser-runtime-*.tar.gz` 则自动 `docker load` 并校验 `imageId`；运行时容器严格 `--pull=never`，全程零外网拉取。
4. 主应用容器新增依赖 `ws`（锁定版本），已在 `apps/axon/package.json` 中的 `puppeteer-core@25.16.0` 直接复用，不新增 Chromium 到主应用容器镜像内（浏览器运行在独立兄弟容器，主镜像体积零膨胀）。

### 6.6 故障处置矩阵

| 故障类型 | 检测方式 | 处置与用户反馈 |
| --- | --- | --- |
| Docker 不可用 / 浏览器镜像缺失 | 启动 `initialize()` 预检失败 | 托管浏览器标记不可用并记录日志；工作台普通对话、文件沙盒与 R1/R2 扩展 100% 不受影响 |
| 托管容器崩溃 / OOM（`exit 137`）/ CDP 断开 | `puppeteer` `disconnected` 事件 / stdio 隧道退出 | 立即中止当前活跃 Pi turn（若动作已派发未回执则按 `dispatch: 'unknown'` 停止，禁止静默重试或自动重放）；强制执行 `docker rm -f` 确认清理；前端弹出“托管浏览器已意外退出，点击重新启动”（不静默重建以免隐藏登录态丢失） |
| 容器清理无法确认成功 | `docker rm -f` 后 `docker ps` 复核仍有残留 | 沿用 `files-execution.md` 原则：标记该槽位/服务异常并阻断复用，告警提示运维核查残留容器，绝不谎称已停止 |
| 出口代理隧道中断 | `openContainerProxyTunnel` 进程退出 | 立即拒绝新出站连接并关闭已建隧道，中止当前依赖网络的动作并提示重连/重启容器 |
| 前端 WS 长时间失联 | 心跳/超时检测 | 停流保活至闲置回收上限；接管与隐私锁永不自动解除 |

---

## 7. 实测依据 vs 工程假设与验证门禁总表

| 维度 | V1/V1.1 已有实测 | 尚属假设/推导（严禁当作生产承诺） | R3 必过验证门禁 |
| --- | --- | --- | --- |
| 单实例内存与并发容量 | Linux Ubuntu Docker 实测 `headless-shell` `197–225 MiB`（仅单实例）；macOS arm64 进程树 RSS 总和 `373–600 MiB`（`N=1..6` 线性扩展，**不可直接当 Linux 生产容量**） | Linux cgroup 下 `N=4..8` 并发内存与 `--memory=512m --pids-limit=256 --shm-size=128m` 稳定性 | 阶段 1/4 在真实 Linux Docker 宿主机实测 `N=1,2,4,6` cgroup `memory.current`、OOM 边界与 `MemAvailable` 护栏 |
| 推流与窄网流畅度 | 本地模拟 3/10/100 Mbps 令牌桶下 0 超时、10 Mbps P95 降 91%、停手 SSIM 恢复 `0.9905–0.9919` | 真实弱网丢包/抖动下的自适应帧率（6–15 fps）收敛 | 阶段 4 跨真实公网/模拟丢包（如 `tc netem` 1–2% 丢包）复测 |
| 中文输入体验 | 模拟 `CompositionEvent` + CDP `Input.insertText` + 光标编辑 100% 精确 | 桌面 GUI 浏览器真实系统 IME（macOS 拼音、Windows 微软拼音/搜狗、Linux fcitx）选词、联想与退格手感 | 阶段 5 桌面真机人工验收清单 |
| 真实业务站点兼容性 | 离线 `water-ops`、`MapLibre`、`QR`、弹窗/下载/内联 PDF 通过 | 真实内网水情/业务系统（SSO 跳转、复杂嵌套 iframe、老旧框架、多 CDN 子资源审批体验、PDF 报表导出） | 阶段 5 真实内网试点验收（触发 §3.3 兼容性评审门槛核对） |
