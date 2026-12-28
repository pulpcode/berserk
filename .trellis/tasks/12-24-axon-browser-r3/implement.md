# R3 实施计划与验收门禁 · 工作台托管浏览器

2026-12-24 · [需求 PRD](prd.md) · [技术设计](design.md) · [研究依据与代码基线](research/r3-architecture-evidence.md) · [父规划](../12-17-axon-browser/prd.md)

> [四项产品决策](prd.md#4-产品决策)均已确认。当前处于规划评审阶段，实施前需确认最终方案。

---

## 0. 开发前置条件与决策锁点

| 锁点 | 进入前需确认事项 | 对应阶段 |
| --- | --- | --- |
| **G0-架构评审** | 确认单运行时 `chromium-headless-shell` 方案、R2 复用边界、`viewState`/`controlOwner` 正交状态模型、`plan` 模式不涵盖 HTTPS `CONNECT` 限制及非 root `--network=none` 容器模型 | 进入阶段 1 前 |
| **PD-1 人工接管出口策略（已确认）** | 按管理员网络策略直接放行或拒绝，不设人工域名审批，不扩大助手或沙盒权限 | 阶段 2 / 4 / 5 验收 |
| **PD-2 启动方式（已确认）** | 用户主动打开与助手按需启动共用同一实例，工具可用不等于启动容器 | 阶段 3 / 5 验收 |
| **PD-3 下载策略（已确认，A）** | 验证隔离暂存、用户三种处理方式、隐私期间禁止入库、过期清理、超限取消和助手逐次审批 | 阶段 3 / 5 验收 |
| **PD-4 布局（已确认，C）** | 右侧标签切换，支持浏览器弹出与收回，保持单路订阅 | 阶段 4 / 5 验收 |

---

## 1. 分阶段实施路线图

> 后续改造见 [人工接管网络权限方案](human-network-policy.md) 第 4、5 节，含分阶段清单、自动化验收与 4316 试点回退步骤。P0 与 P1 已在 4316 验证，P2 待评估。

### 阶段 1：单运行时容器镜像与离线交付基线
**目标**：产出单一 `axon-browser-runtime` 镜像（仅含 `chromium-headless-shell`、中文字体与轻量 Python stdio 桥接）并打通离线交付校验，完成 Linux 容器基础隔离冒烟测试。

- **涉及文件**：
  - 新增 `apps/axon/browser-image/Dockerfile`（`debian:bookworm-slim` + 锁定版本 `chromium-headless-shell` + `fonts-noto-cjk` + 最小共享库 + 非 root `1000:1000`）
  - 新增 `apps/axon/browser-image/browser-container-bridge.py`（复用 `sandbox-network-proxy.ts` 帧协议的容器侧 CDP `:9222` + Proxy `:18080` stdio 多路复用桥接）
  - 扩展 `release/sandbox-image.json` 与 `apps/axon/src/server/sandbox-release.ts`（`PlatformImageBindings` 新增可选 `browser` 镜像摘要绑定）
  - 扩展 `deploy.sh`、`deploy/.env.example`、`docs/deployment/standard.md`（支持离线包第 4 个镜像 `axon-browser-runtime-*.tar.gz` 导入、`imageId` 校验与 `LAB_MANAGED_BROWSER_*` 默认配置说明）
- **可验证检查**：
  1. 在 Linux Docker 环境构建 `axon-browser-runtime`（不打包 Full Chromium、不安装 Playwright 全量依赖），记录实际镜像体积。
  2. 以 `--network=none --read-only --init --cap-drop=ALL --security-opt=no-new-privileges:true --user 1000:1000 --cpus=1.5 --memory=512m --memory-swap=512m --shm-size=128m --pids-limit=256 --tmpfs /tmp:rw,nosuid,nodev,size=256m,mode=1777` 启动容器，验证：
     - `chromium-headless-shell` 正常启动并监听容器内 `127.0.0.1:9222`；
     - 容器内直连任意外网/宿主机 IP 均被 `--network=none` 阻断；
     - 容器无法写入根文件系统（`--read-only`）且看不到宿主机 `/workspace`、`/data`、`docker.sock`；
     - 中文离线页渲染无乱码/豆腐块，软件 WebGL（SwiftShader）可渲染离线 MapLibre 页；
     - `sandbox-release.ts` 单元测试覆盖 `browser` 镜像存在/缺失/摘要不匹配三种场景。
- **回滚点**：仅涉及新目录 `apps/axon/browser-image/` 与可选 `browser` 字段；关闭 `LAB_MANAGED_BROWSER_ENABLED=false` 或移除 `browser` 绑定即零影响回退至 R2.5 状态。

---

### 阶段 2：容器管理器、CDP/出口代理隧道与配额回收
**目标**：实现后端容器生命周期管理、`SandboxEgressProxy` 复用、并发配额、Linux `MemAvailable` 护栏、闲置回收与启动孤儿清理。

- **涉及文件**：
  - 新增 `apps/axon/src/contracts/managed-browser.ts`（状态、控制权、错误码、下载通知 DTO）
  - 新增 `apps/axon/src/execution/managed-browser-docker.ts`（复用 `docker-client.ts` 与 `sandbox-network-proxy.ts`，封装容器启停、CDP stdio 隧道、出口代理 stdio 隧道、`/proc/meminfo` 读取与 `io.axon.browser.instance=<ownerHash>` 孤儿清理）
  - 新增 `apps/axon/src/session/managed-browser-manager.ts`（按 `{ actorUserId, seatId, workspaceId, sessionId }` 绑定实例、每用户/全局配额、闲置定时器、会话归档/用户登出联动销毁、容器崩溃 `docker rm -f` 复核）
  - 扩展 `apps/axon/src/server/config.ts`（新增 `LAB_MANAGED_BROWSER_*` 环境变量与默认值）
  - 扩展 `apps/axon/src/server/app.ts`（进程启动时调用 `initialize()` 清理孤儿容器，进程退出时回收托管容器；Docker/镜像不可用时降级关闭托管能力，不影响核心对话与沙盒）
- **可验证检查**：
  1. 单元测试：配额拒绝（单用户超限返回替换提示码、全局超限返回 `503 BROWSER_CAPACITY_FULL`）、`MemAvailable < 512 MiB` 拒扩容、闲置到期销毁、容器清理失败时阻断复用而不谎报成功。
  2. 集成测试（本地 Docker）：
     - 启动托管容器后经 stdio 代理访问本地离线 HTTP/HTTPS 服务，验证：
       - 助手在 `plan` 模式下白名单明文 HTTP `GET`/`HEAD` 放行，而全部 `HTTPS CONNECT` 返回 `403 mode.plan`（对照 `sandbox-network-proxy.ts:397` 与 `approval-engine.ts:101`）；
       - 切入 `plan` 模式、结束轮次或切换 `controlOwner` 时调用 `endExecution()` 立即撕毁既有 HTTPS 长连接隧道；
       - 无活跃 Pi 轮次且非可见人工接管（含 `viewState='closed'` 后台保活页）新出站请求默认拒绝（`403`）；
       - 人工接管下验证公网开放与受限两种部署，覆盖认证跳转、CDN、许可及未许可私网。允许的请求直接通过，未许可请求直接拒绝，全程无逐域名弹窗。交还后验证助手和文件沙盒未新增信任；
       - 黑名单域名、未放行私网/回环/元数据地址或非法端口被 `SandboxEgressProxy` 拦截并落盘审计；
     - 启动时遗留带本实例 `ownerHash` 标签的孤儿容器与残留宿主机暂存目录会被自动清理，不同 `ownerHash` 容器不受影响；
     - 手动 `docker kill` 模拟 OOM/崩溃后管理器检测到退出并执行 `docker rm -f` 复核。
- **回滚点**：未接入 `SessionService` 与前端入口前完全可独立停用。

---

### 阶段 3：R2 工具复用适配、`controlEpoch` 隐私硬阻断与下载/内联 PDF 承接
**目标**：通过 `puppeteer-core` 将托管浏览器接入现有 R2 `BrowserRead` / `BrowserSnapshot` / `browserActionTools` / `ApprovalEngine`，落地控制权与隐私硬阻断，完成安全下载与内联 PDF 入库承接。

- **涉及文件**：
  - 极小解耦 `apps/axon/extension/actions.js`（仅 1 处：`destination === 'local'` 改为可选注入 `localDownloadHandler`，不破坏现有扩展构建与测试）
  - 小幅参数化 `apps/axon/src/pi/browser-files.ts`（保留扩展默认 `64 KiB` 上限；新增托管模式流式入库与可配置上限 `20 MiB <= LAB_MAX_FILE_BYTES`，保留魔数/编码/凭据校验）
  - 新增 `apps/axon/src/session/managed-browser-adapter.ts`：
    - `puppeteer-core` 连接与 `companion-observe.js` / `companion-input.js` / `extract.js` / `snapshot.js` / `navigation.js` 零拷贝复用；
    - 正交状态机 `viewState ('closed'|'open') × controlOwner ('agent'|'human') × privacyPaused` 与单调 `controlEpoch`（关闭当前预览或断线只改 `viewState='closed'` 停流，绝不隐式交还 `controlOwner`；每次 `controlOwner`/`privacyPaused` 切换撕毁对应代理隧道）；
    - `assertModelObservationAllowed()` 统一硬拦截（`browser_read`、`browser_snapshot`、动作附带观察与任何未来截图路径）；
    - 接管/隐私触发时同步 `turnAbort.abort()` + `BrowserRead.invalidate(true)` + `BrowserSnapshot.close('stopped')` + `ApprovalEngine` 旧审批作废 + 迟到观察与迟到下载双核验丢弃；
    - CDP `Browser.setDownloadBehavior` + `Browser.downloadWillBegin`/`downloadProgress` + `Network.responseReceived` 联立监听：按归因矩阵分流至宿主机独立隔离暂存区（`<dataDir>/tmp/managed-browser-staging/<browserId>`，`0700`，Pi/沙盒不可见），严格落实单文件 `20 MiB`/并发 `2`/队列 `5` 个 `50 MiB`/TTL `10 min` 限额与 `Browser.cancelDownload` 清理；隐私期下载禁止入库工作区且不向模型暴露元数据；区分 `<iframe src="*.pdf">` 推送 `inIframe: true` 通知事件；
    - 检测主文档 `input[type=password]` / 登录特征，推送非侵入式隐私暂停提示。
  - 小幅扩展 `apps/axon/src/session/session-service.ts`（`start()` 新增显式 `browserMode?: 'extension' | 'managed'`，与 `browserReadId` 硬互斥、永不静默切换；托管模式下挂接 R2 全套工具与既有 `browserGuidance` / `snapshotGuidance` / `actionGuidance`）。按设计 §2.3 挂载托管专用 `browser_open(url)`，未指定模式且无本机引用时允许符合条件的前台轮次按需启动。
  - 小幅扩展 `apps/axon/src/contracts/interactions.ts`（必要时标注 `source: 'managed'`，保持向后兼容）
- **可验证检查**：
  1. 自动化测试（复用离线测试站，覆盖 V1.1 实验 2 & 3 全场景及修订安全边界）：
     - `browser_read`、`browser_snapshot`、`browser_click/type/select/press/scroll/navigate/download` 在托管模式下形成完整查询与操作闭环；
     - 同一轮次同时传 `browserReadId` 与 `browserMode: 'managed'` 返回 `400/409` 硬拒绝；
     - 覆盖普通对话零启动、首次工具调用启动与导航审批、用户主动打开、并发创建去重、接管或隐私时拒绝、取消与失败清理；
     - `controlOwner='human'`（含 `privacyPaused=false`）下执行 `viewState='closed'`（关闭当前预览或断线）再恢复 `'open'`，`controlOwner` 严格保持 `'human'` 且模型调用仍被 `TAKEOVER_ACTIVE` 拒绝，绝无隐式交还；仅显式交还后才恢复 `'agent'` 并递增 `controlEpoch`；
     - 接管/隐私开启瞬间：在途观察中止、挂起 commit 审批作废、延迟点击旧审批卡被 `409` 拒绝（零 DOM 副作用）、迟到提取结果与跨 epoch 迟到 `browser_download` 0 字节泄露给模型或工作区；
     - 隐私态下模型调用任何读取/快照/截图工具均被硬拒绝 `403 OBSERVATION_PAUSED`，且隐私期下载严格打标 `privacyTainted=true`、禁止入库工作区、退出隐私即物理删除暂存文件；
     - 非 `browser_download` 点击/导航、脚本自动下载、`<iframe src="*.pdf">` 与直连内联 PDF 均**默认不自动入库工作区**，仅进入用户隔离暂存并推送通知（后者带 `inIframe: true`），用户显式确认存入工作区后通过 `%PDF-`/`%%EOF` 校验且 SHA-256 一致；
     - 超出 `20 MiB`、超出 `2` 并发或 `5` 队列/`50 MiB` 暂存限额、或非法格式下载均触发 `Browser.cancelDownload` 并彻底清理容器与宿主机临时文件；
     - 交还后旧 `ref` 全部失效，未重新执行 `browser_snapshot` 前动作工具一律拒绝。
  2. 回归运行既有 R2 全部单测与扩展测试（确保 `actions.js` 解耦零破坏）。
- **回滚点**：通过 `LAB_MANAGED_BROWSER_ENABLED` 入口门控隔离；停用后 R1/R2/R2.5 扩展路径零变更。

---

### 阶段 4：优化版 CDP Screencast + WebSocket 传输与鉴权
**目标**：落地 Live View HTTP 路由、单次票据 + WS 鉴权、18 字节二进制帧协议、1-in-flight 背压、RTT 自适应 6–15 fps、停手高清补帧及多连接/断线策略。

- **涉及文件**：
  - 更新 `apps/axon/package.json` & `package-lock.json`（新增锁定版本 `ws` 及 `@types/ws`，仅用于主应用 WS 升级；不引入 Playwright 到生产依赖）
  - 新增 `apps/axon/src/session/cdp-liveview-stream.ts`（关闭即 `Page.stopScreencast()`、SHA-1 静止去重、`inFlightSeq` + 单槽 `pendingLatest` + 4000 ms 安全阀、运动态异步降质 `q=55` + `ewmaFrameRtt` 自适应 6–15 fps、停手 300 ms `q=85` `flags=1` HD 补帧保护）
  - 新增 `apps/axon/src/server/managed-browser-routes.ts`（`POST/DELETE /api/sessions/:id/managed-browser`、`/control`、`/view`、`/privacy`、`/navigate`、`/liveview-ticket`、`GET/POST/DELETE /downloads/:stagingId` 本机下载/显式入库/丢弃端点，及 `app.server` `upgrade` WS 处理：`Origin` + `axon.session` Cookie + 单次 `ticket` 原子消费 + 5 s `authValid()` 复核）
  - 扩展 `apps/axon/src/server/app.ts` 注册路由与 WS upgrade 钩子
- **可验证检查**：
  1. 鉴权与安全单测：非法 `Origin`、缺失/不匹配 Cookie、重放 `ticket`、过期 `ticket`、跨用户/跨席位访问均被拒绝（`401/403`）；用户登出 5 s 内活跃 WS 被 `4401` 强制断开并停流。
  2. 多连接与断线测试：
     - `controlOwner='agent'` 态同用户第二标签连接以 `4001` 替换旧连接；
     - `controlOwner='human'` / `privacyPaused=true` 态第二标签默认只读提示，未显式转移不中断旧连接；
     - 内嵌时收起或切至地图、关闭独立窗口或当前 WS 断开后 `viewState` 切为 `'closed'` 且出站流量严格降为 `0 B/s`；`controlOwner='agent'` 不取消前台 turn；`controlOwner='human'` 与 `privacyPaused` 严格保持不隐式交还（同步中止无前景人工连接的新出站请求）。
  3. 性能与弱网基准（复跑 V1.1 实验 1 同口径测试页 + 令牌桶限速 3 / 10 / 100 Mbps）：
     - 全场景滚动与 MapLibre 拖动目标帧超时率为 0%；
     - 100 Mbps 下自适应放宽至 15 fps，客户端反馈 P95 优于 V1.1 固定 10 fps 基线；
     - 停手 300 ms 后 `flags=1` 高清补帧到达且 SSIM >= 0.99；
     - 若具备 Linux `tc netem` 环境，补充 1–2% 随机丢包下自适应收敛测试（无条件时纳入阶段 6 Linux 宿主机验证）。
- **回滚点**：WS 路径独立挂载于 `/api/sessions/:id/managed-browser/ws`，关闭开关即不注册/拒绝升级。

---

### 阶段 5：桌面三栏工作台面板与交互集成
**目标**：在现有桌面三栏 `SituationWorkspace` 槽位中实现托管浏览器面板，完整支持观看/接管/交还、隐私暂停、中文 IME 与粘贴、缩放、重连、内联 PDF 通知条。

- **涉及文件**：
  - 新增 `apps/axon/src/web/useManagedBrowser.ts`（ticket 获取、WS 二进制帧解码 `createImageBitmap` + `canvas.drawImage`、`frameAck` 回传、断线指数退避重连、状态同步）
  - 新增 `apps/axon/src/web/ManagedBrowserPanel.tsx` & `managed-browser.css`（工具栏：后退/前进/刷新/地址栏/人工接管与显式交还/隐私暂停/销毁；状态横幅：人工接管保持态、隐私暂停、隔离暂存下载与空白 `<iframe>` 说明 + 「下载本机查看」「显式存入工作区」「丢弃」、多连接接管提示、断线重连遮罩；Canvas + 隐藏 `imeProxy` + `ResizeObserver` 150 ms 防抖缩放）
  - 扩展 `apps/axon/src/web/main.tsx`、`apps/axon/src/web/situation/MapContext.tsx`（或右侧面板宿主组件）与 `apps/axon/src/web/BrowserReference.tsx`：
    - 顶栏提供托管浏览器入口，右侧与地图共用标签。按设计 §4 实现独立窗口、定位与收回、弹窗失败回退、身份校验、旧窗口清屏及会话退出清理。
    - 助手按需启动时显示托管作业状态和展开入口，不抢占地图或自动推流。
    - 对话输入框来源芯片显式区分「本机扩展网页」与「托管浏览器」，单轮互斥不可混选；
    - 仅面向桌面浏览器与三栏/窄面板缩放（最小对话 `320px`、右侧 `420px`），不增加移动端布局或测试。
- **可验证检查**：
  1. 前端静态与构建检查：
     - `npm run typecheck`
     - `npm run lint`
     - `node apps/axon/scripts/check-boundaries.mjs`（确认 `src/web/` 零越界导入、`src/pi/` 零 Pi SDK 逸出）
     - `npm run build`
  2. Playwright 自动化桌面 E2E（模拟 1440×900 与 1280×720 三栏窄面板）：
     - AC7 双窗口测试覆盖弹出被拦截、主窗地图与独立浏览器并用、缩放、显式收回、直接关闭、登录退出和切席位。验证同一实例单路推流、旧窗口输入失效、旧连接关闭不误停新流，隐私及人工控制保持。
     - 内嵌模式展开 -> 观看 -> 滚动/点击 -> 接管 -> **在 `privacyPaused=false` 接管态下收起面板再展开 / 切至态势地图再切回 / WS 断线再重连，验证仍保持人工接管态（无隐式交还）且收起/切地图期间流量归零** -> 开启隐私暂停 -> 显式点击「退出隐私并交还助手」 -> 收起停流全流程；
     - `imeProxy` 模拟中文上屏（`compositionend`）与粘贴、退格/选区编辑准确上屏；
     - 拖拽三栏分栏宽度后视口 1:1 跟随且点击坐标零偏移；
     - 内联 PDF 直连、`<iframe src="*.pdf">`、脚本自动下载与隐私期下载提示条验证：未确认不入工作区、隐私期禁用「存入工作区」、`<iframe src="*.pdf">` 显示空白说明、显式点击「下载本机查看」与「存入工作区供分析」行为正常；
     - 断线重连遮罩与自动恢复；
     - R1/R2/R2.5 既有本机扩展 E2E 与单测全部回归通过。

---

### 阶段 6：生产环境专项验证门禁与 Spec 收尾（不可由本地模拟替代）
**目标**：在真实目标部署环境（Linux Docker + 真实内网业务站点 + 桌面真机输入法）关闭所有「假设/待验证」项，并更新项目 `.trellis/spec/` 文档。

以下 4 项验证**必须在真实环境执行并留存原始记录**，不可用 macOS RSS 或合成测试页替代：

| 门禁编号 | 验证环境 | 验证内容与通过标准 |
| --- | --- | --- |
| **V-LINUX** | Linux Docker 宿主机（与生产同架构、关闭或受限 Swap） | 1) 实测 `N = 1, 2, 4, 6` 并发 `axon-browser-runtime` 容器的 `cgroup memory.current`、`memory.peak` 与 P95 CPU，校准 `LAB_MANAGED_BROWSER_MAX_TOTAL` 与 `--memory=512m --shm-size=128m --pids-limit=256` 参数；<br>2) 压测重型地图页验证 OOM（`exit 137`）清理与 `MemAvailable < 512 MiB` 拒扩容护栏不拖垮宿主；<br>3) `tc netem` 模拟 1–2% 丢包 + 10 Mbps 链路验证自适应限帧收敛与停手 HD 恢复 |
| **V-SITE** | 真实内网试点业务系统（至少 2–3 个高频系统：水情/表单/报表/SSO） | 1) 验证登录跳转（含扫码/密码隐私暂停）、表单查询与填报、复杂嵌套 `iframe`；<br>2) 统计单页加载触发的外部 CDN/API 域名审批次数，形成推荐 `.env` 白名单模板；<br>3) 验证内联 PDF 报表隔离暂存 + 本机下载查看 + 显式存入工作区与 `pypdf` 分析链路；**同步对照 [技术设计 §3.3](design.md#33-兼容性回退决策门槛何时才重评-full-chromium) 核查是否触发 Full Chromium 评审门槛** |
| **V-IME** | 桌面真机浏览器（macOS 拼音、Windows 微软拼音/搜狗、Linux fcitx，Chrome/Edge 桌面版） | 人工实测 `imeProxy` 候选词上屏、中英文切换、连续退格、长段复制粘贴、快捷键（Ctrl/Cmd+A/C/V/Z）无双写、无丢字、无光标错位 |
| **V-OFFLINE** | 离线内网测试机（断外网） | 使用 `deploy.sh` 从离线归档包导入全部 4 个标准镜像（含 `axon-browser-runtime`），验证 `imageId` 校验通过、零外网拉取启动成功、孤儿容器清理正常 |

- **收尾质量门禁（实现完成后、提交前）**：
  - 全量执行 `npm run typecheck && npm run lint && npm test && npm run build` 与 `node apps/axon/scripts/check-boundaries.mjs`；
  - 将稳定契约沉淀到 `.trellis/spec/backend/files-execution.md`、`.trellis/spec/backend/hitl.md` 与 `.trellis/spec/frontend/index.md`；
  - 按 `AGENTS.md` 规范审阅 diff 并使用中文 commit message 提交。

---

## 2. 风险登记与缓解摘要

| 风险 | 严重度 | 缓解策略 |
| --- | --- | --- |
| Linux cgroup 下重型 WebGL/报表页触发 `512 MiB` OOM | 高 | 阶段 1/6 实测校准 `--memory`（如按实测上调至 `768m`）与 `LAB_MANAGED_BROWSER_MAX_TOTAL`；叠加 `MemAvailable` 硬护栏与容器崩溃零静默重试机制 |
| 助手访问多域名页面时重复审批 | 中 | 仅在助手授权域内复用已有站点信任，人工接管直接按部署策略判定 |
| 某核心业务系统强依赖页内 PDF Viewer 交互（如签章/表单） | 中 | 首期通过隔离暂存 + 空白 `<iframe>` 告知 + 本机下载查看/显式存入工作区承接；明确 §3.3 客观门槛，仅在试点命中时才单独立项评估 Full Chromium 镜像 |
| `ws` 通道与桌面浏览器 `imeProxy` 在特定系统输入法下出现双写或组合键拦截 | 中 | 严格以 `compositionstart/compositionend` 门控 `input` 事件并在 `V-IME` 真机清单逐平台验证 |
| 托管浏览器容器清理异常残留占用内存 | 中 | 启动孤儿清理（`io.axon.browser.instance=<ownerHash>`）+ 销毁后 `docker ps` 复核，未确认清理绝不静默复用槽位 |
