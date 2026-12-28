# R3 托管浏览器研究依据与代码基线审计

2026-12-24 · [父规划](../../12-17-axon-browser/prd.md) · [R3 需求](../prd.md) · [R3 设计](../design.md) · [R3 实施计划](../implement.md)

本文沉淀 R3 详细设计所依赖的实测证据、仓库现状锚点、R2 复用边界、工作区 PDF 能力缺口，以及明确的“实测 vs 假设/待验证”分隔清单。所有代码路径均核对自当前 `codex/axon-browser-v1` 分支（基于 `main 1ca0e197`）。

---

## 1. 上游实测证据索引（V1 与 V1.1）

| 证据来源 | 核心已证实结论 | 对 R3 设计的直接输入 |
| --- | --- | --- |
| [V1 线上实测（含 V1.1 勘误）](../../12-24-axon-browser-v1/research/v1-results.md) | 线上 Ubuntu 22.04（4C / 3.3 GiB 无 Swap，Docker 26.1.3，~16.2 ms RTT / 2.89 Mbps 出口）：CDP 路线中文输入 100% 通过、三栏窄屏 `480×680` 精确 1:1 零偏移、关闭预览停流严格 `0 B/s`；Linux cgroup 单实例内存 `headless-shell` 静息 **197.4 MiB** / 加载 MapLibre **224.5 MiB**，Full Chromium 静息 **~310 MiB** / 地图 **416 MiB** | 淘汰 Xvfb + noVNC；确定 CDP Screencast + WebSocket 为唯一 Live View 底座；用户已确认优先采用 `chromium-headless-shell` |
| [V1.1 报告 §2（含逐步复跑）](../../12-24-axon-browser-v1/research/v1.1/v1.1-report.md) · [逐步 JSON](../../12-24-axon-browser-v1/research/v1.1/results/exp1-cdp-optimization-stepwise.json) | 纠正 V1 地图 `q80`（27/30）/`q90`（25/30）超时静默丢弃与回环下一帧误归因（13.3–14.0 ms vs 真实目标序号 58.3–59.9 ms）。实测实现「1 帧在途 `frameAck` 最新帧背压 + 动态质量/限帧 + 停手 300 ms `q=85` 补帧」后：3 Mbps 滚动/地图超时从 85%/100% 降至 **0%**（P95 `601.5 / 473.6 ms`），10 Mbps 地图 P95 降 **90.8%**（`2344.9 -> 214.6 ms`），100 Mbps 带宽降 **85.7%**（`5456.7 -> 778.4 KB/s`），停手清晰度恢复至 SSIM **0.9905–0.9919**（495 步可独立复算） | 优化版 CDP 推流管线成为 R3 必选基线；同时暴露 100 Mbps 下固定 `10 fps` 会比无上限基线多 ~70 ms P95，提示 R3 增加按单帧往返耗时自适应放宽局域网帧率上限（12–15 fps） |
| [V1.1 实验 2](../../12-24-axon-browser-v1/research/v1.1/results/exp2-takeover-privacy-lifecycle.json) | 真实 Playwright 交互验证：接管立即中止 Agent 周期动作与在途 `browser_read`，使旧待审批 `commit` 失效（强派发被拒、`commitCount=0`）；隐私暂停同步阻断 `observe`/`screenshot`（`403 OBSERVATION_PAUSED`）并拦截在途迟到结果（`BrowserRead` 抛 `409`、`BrowserSnapshot.complete()` 返回 `false`）；断线期间锁态保留、重连 `33.1 ms`；交还后强制重新 `browser_snapshot` | 确立 R3 服务端单调 `controlEpoch` + 请求级 `AbortController` 同步失效与交还强制重观察的硬契约 |
| [V1.1 实验 3](../../12-24-axon-browser-v1/research/v1.1/results/exp3-r2-tools-managed-browser.json) | 未修改的 R2 `BrowserRead` / `BrowserSnapshot` / `browserActionTools` / `ApprovalEngine` / `extractPage` / `snapshots` / `companion-observe.js` / `companion-input.js` 经 `puppeteer-core` 直连本地托管 Chromium（零 Chrome 扩展），与并发 CDP Screencast Live View 共存跑通 `water-ops` 与业务筛选/提交闭环 | 冻结 R3 最大化复用 R2 工具与 `puppeteer-core` 的架构路线，避免重写 DOM/AX 驱动 |
| [V1.1 实验 4 & 4b](../../12-24-axon-browser-v1/research/v1.1/results/exp4b-inline-pdf-check.json) | 同版本 `153.0.8010.12` 下，`headless-shell` 弹窗/JS 对话框/3 类下载（含中文 `Content-Disposition`）/`page.pdf()`/R2 `puppeteer-core` 驱动/MapLibre WebGL/480×680 窄屏均通过；**唯一实测硬差异**：访问 `Content-Disposition: inline` PDF（直连与 `<iframe>`）时，Full Chromium 加载内置 PDF Viewer 扩展帧（`chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html`）真实可见渲染，而 `headless-shell` 稳定触发完整文件下载（SHA-256 精确一致）且 `<iframe>` 区域空白 | R3 不默认引入双运行时，采用 `headless-shell` 单镜像 + CDP 下载截获转存工作区 + `<iframe>` 空白显式提示条 + 明确兼容性回退决策门槛 |

---

## 2. 仓库现有模块锚点与 R2 真实复用边界

### 2.1 R2 浏览器模块复用审计（经 V1.1 实验 3 实测验证）

| 现有路径 | R2 职责 | R3 处理方式 | 说明与约束 |
| --- | --- | --- | --- |
| `apps/axon/src/pi/browser-read.ts` | `BrowserRead` 内存 rendezvous + TypeBox 校验 + 分页缓存 | **零修改复用** | `exchange()` 不依赖 HTTP，托管适配器进程内直接驱动；需保证 `invalidate(true)` 在接管/隐私时同步触发 |
| `apps/axon/src/pi/browser-snapshot.ts` | `BrowserSnapshot` 控件观察与操作请求单槽位、过期与超长保护 | **零修改复用** | `take()` / `complete()` / `close()` 直接由托管适配器进程内消费，省去 800 ms HTTP 轮询延迟 |
| `apps/axon/src/pi/browser-actions.ts` | `browserActionTools`、`mixedBrowserBatch`、审批单次 permit | **零修改复用** | 审批门控、参数防篡改、批处理禁混用、失败暂停逻辑与扩展/托管来源无关 |
| `apps/axon/src/pi/approval-engine.ts` | `ApprovalEngine` 五层审批漏斗、`evaluateNetworkEgress`、`SessionApprovalStore` | **零修改复用** | 同时服务网页动作审批与托管浏览器出口网络审批 |
| `apps/axon/src/pi/browser-files.ts` | `BrowserFiles` 工作区上传候选、格式校验与入库 | **小幅参数化扩展** | R2 扩展受 base64 报文限制硬上限 `browserFileLimit = 64 KiB`；R3 托管浏览器工作区直传下载需支持可配置上限（如 `20 MiB`，受 `fileLimits.maxFileBytes` 约束）及流式写入 |
| `apps/axon/extension/extract.js` | `extractPage()` 浏览器内纯 DOM 正文与表格提取 | **零修改复用** | 零 `chrome.*` API，直接通过 `pupPage.evaluate(extractPage, ...)` 执行 |
| `apps/axon/extension/snapshot.js` | `snapshots()` 短期 ref 分配、脱敏、区域分组与过期核验 | **零修改复用** | 仅依赖 `{ capture(), check(key) }` 抽象驱动 |
| `apps/axon/scripts/companion-observe.js`、`companion-input.js` | 基于 `puppeteer-core` 的 AX/DOM 采集与受控输入派发 | **直接复用（保留 `puppeteer-core`）** | 强绑定 `puppeteer-core@25.16.0`（已在 `apps/axon/package.json` `dependencies` 中）的 `frame.isolatedRealm()`、`adoptBackendNode`、`frame.accessibility.snapshot()`；**不可**直接传 Playwright `Page` |
| `apps/axon/extension/actions.js` | `browserActions()` 动作预检、复核与执行 | **薄封装去扩展耦合** | 仅 `kind==='download' && destination==='local'` 2 处调用 `chrome.permissions.contains` / `chrome.downloads.*`；通过可选 `downloadHandler` 或在托管模式禁用 `local` 分支即可与扩展共享同一核心逻辑 |
| `apps/axon/extension/navigation.js` (`pathGuard`) | 主框架同源导航状态机 | **复用 `pathGuard` 纯逻辑** | 托管模式用 CDP `Page`/`Network` 事件直接喂给 `pathGuard`，替换 `chrome.debugger` / `chrome.tabs` 壳层 |
| `apps/axon/extension/control.js`、`background.js`、`scripts/companion-driver.js`、`src/session/browser-channel.ts` | 扩展票据、窗口焦点、`ExtensionTransport` | **保留给 R1/R2/R2.5，不复用** | 托管模式由新增的 `ManagedBrowserAdapter` 替代，与扩展模式显式隔离共存 |

> **生产驱动与实验工具明确区分**：`apps/axon/package.json` 生产依赖中已锁定 `puppeteer-core@25.16.0`，R3 生产路径统一使用 `puppeteer-core` 连接托管容器 CDP 端点并同时承载 Live View CDP Session（V1.1 实验 3 已证实共存无冲突）；`@playwright/test` 仅位于 `devDependencies`，严格限定于测试与 V1/V1.1 实验脚本，**严禁**引入生产运行时镜像或 `apps/axon/src/` 业务代码。

### 2.2 现有基础设施代码锚点（容器、网络代理、认证、工作台与部署）

| 领域 | 现有代码路径 | 现状关键契约（R3 必须遵循或复用） |
| --- | --- | --- |
| 依赖边界检查 | `apps/axon/scripts/check-boundaries.mjs` | `@earendil-works/pi-*` / `SessionManager` / `.jsonl` 严禁逸出 `src/pi/`；`src/web/` 严禁导入 `src/pi/`、`src/session/`、`src/server/`，共享 DTO 放 `src/contracts/` |
| 兄弟容器管理 | `apps/axon/src/execution/docker.ts`、`host-mount.ts`、`docker-client.ts` | 非 root `1000:1000`、`--network=none`、`--read-only`、`--cap-drop=ALL`、`--security-opt=no-new-privileges:true`、`--pull=never`、按实例哈希标签（`owner`）清理孤儿容器、DooD `LAB_HOST_DATA_DIR` 映射 |
| 出口审批代理 | `apps/axon/src/execution/sandbox-network-proxy.ts`、`sandbox-private-network.ts`、`container-proxy-bridge.py`、`src/pi/approval-engine.ts` | 宿主机 `0600` UDS `SandboxEgressProxy` + `docker exec -i` stdio 多路复用隧道（零宿主机 TCP 端口暴露）；DNS 固定防重绑定、拦截回环/元数据/非 Web 端口/黑名单域名/未授权私网；`handleConnect`（`sandbox-network-proxy.ts:397`）以 `method='CONNECT'` 经 `ApprovalEngine.evaluateNetworkEgress()` 鉴权，而 `plan` 模式（`approval-engine.ts:101`）仅放行 `network.allowed_domain` 的明文 HTTP `GET`/`HEAD`，**不涵盖 `HTTPS CONNECT`**（全部 HTTPS 隧道在 `plan` 模式均返回 `403 mode.plan`）；`endExecution(token)` 可通过 `AbortController` 立即撕毁在途连接与已建 HTTPS 隧道 |
| 镜像清单与离线交付 | `docs/deployment/standard.md`、`release/sandbox-image.json`、`apps/axon/src/server/sandbox-release.ts`、`deploy.sh`、`docker-compose.yml` | 标准三镜像（主应用、文件沙盒、技能扫描器）以 `@sha256` 摘要或离线 `imageId` 绑定；R3 可平滑扩展为第 4 个平级镜像 `axon-browser-runtime`（`platforms.<arch>.browser`） |
| 会话与认证 | `apps/axon/src/server/auth.ts`、`app.ts`、`turn-routes.ts`、`src/session/session-service.ts` | Fastify 5 + `@fastify/session`（SQLite `auth_sessions`、`axon.session` cookie `httpOnly+sameSite=strict`）+ `x-csrf-token` + `x-axon-view` + `request.authValid()` 周期复核 + `trustedOrigins` 校验；`apps/axon/package.json` 尚未安装 `ws`（R3 需新增锁定版本 `ws`） |
| 桌面三栏工作台 | `apps/axon/src/web/main.tsx`、`src/web/situation/MapContext.tsx`、`src/web/BrowserReference.tsx` | 桌面三栏布局（左侧 `WorkspaceNavigation` + 中间 `chat-work-main` + 右侧 `SituationWorkspace` 可拖拽分栏，最小对话区 `320px`、最小右侧区 `420px`）；顶部 `workspace-tools` 挂接工作面板、态势地图、项目文件、项目资料 |
| 工作区文件与 PDF 现状 | `apps/axon/src/files/service.ts`、`src/server/file-routes.ts`、`src/server/file-preview.ts`、`src/web/Files.tsx`、`apps/axon/execution-image/requirements.txt` | **已有能力**：`FileService` 支持流式上传/入库/附件下载，`execution-image` 已内置 `pypdf==5.8.0` 支持沙盒脚本提取文本型 PDF 正文分析。<br>**现有缺口**：① `file-preview.ts` 仅允许 PNG/JPEG（<=16M px）与 UTF-8 纯文本（<=1 MiB），`.pdf` 请求 `?preview=1` 直接返回 `415 FILE_PREVIEW_UNAVAILABLE`（无在线 PDF 预览器）；② `BrowserFiles` 仅允许 `64 KiB`（连 `exp4b` 的单页 PDF 都达 `108 KiB`）；③ 扫描图片型 PDF 尚无 OCR 能力 |

---

## 3. 实测事实 vs 工程假设与待验证项（严格分离）

| 类别 | 条目 | 依据或验证方式 |
| --- | --- | --- |
| **已实测（Linux 容器）** | `headless-shell` Linux cgroup 单实例内存 `197.4 MiB`（静息）/ `224.5 MiB`（加载 MapLibre），Full Chromium `~310–416 MiB`；关闭预览停流严格 `0 B/s`；非 root `1000:1000` + 无 `--privileged` 跑通 | V1 线上 Ubuntu 22.04 Docker 实测（`v1-results.md`） |
| **已实测（本地 macOS 隔离环境）** | 优化版 CDP JPEG 在 3/10/100 Mbps 模拟带宽下清零超时并省带宽 54%–86%；真实 Playwright 接管/旧审批失效/隐私迟到结果拦截/断线重连/交还重观察通过；R2 工具经 `puppeteer-core` 接入托管浏览器并与 Live View 共存通过；`headless-shell` 弹窗/下载/`page.pdf()` 通过，内联 PDF 直连与 `<iframe>` 稳定触发下载且 `<iframe>` 空白 | V1.1 实验 1–4b（`v1.1-report.md`、`verify-v11.mjs`） |
| **未实测 / 工程假设（严禁当作已验收容量）** | ① macOS 进程树 RSS 总和（`373–600 MiB`）**不能**直接换算为 Linux 生产容器配额或并发上限；② `axon-browser-runtime` 在 Linux 容器内 `--read-only --cap-drop=ALL --security-opt=no-new-privileges:true --pids-limit=256 --memory=512m --shm-size=128m` 组合下的真实 OOM/PID 边界；③ `--network=none` + stdio 代理下真实业务站点的子资源并发连接与审批风暴表现；④ 真实内网老旧业务系统（复杂 iframe、SSO、PDF 表单/打印、大表格）兼容性；⑤ 桌面 GUI 浏览器真实系统中文 IME（macOS 拼音 / Windows 微软拼音 / 搜狗 / Linux fcitx）端到端合成、选词与退格体验；⑥ 真实公网弱网丢包/抖动下的自适应帧率收敛表现 | 全部列入 R3 实施计划的物理/现场验证门禁（`../implement.md` 阶段 1 与阶段 6） |
