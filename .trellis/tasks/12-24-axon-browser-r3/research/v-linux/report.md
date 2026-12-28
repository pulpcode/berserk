# Axon 浏览器 R3 · Linux Docker 真机集成验收报告（V-LINUX）

> 仓库中的报告与配套 JSON 已对主机标识、部署根目录与测试实例相关 ID 做脱敏处理。实测指标保持原值。

- **验证时间**：2026-12-25 08:52 – 10:11（+08:00）
- **被测代码**：当前本地 worktree `codex/axon-browser-v1` 未提交 R3 实现（最小化只读同步至远端唯一临时目录，未上传 `.env`、密钥或业务数据）
- **目标测试主机**：`ubuntu@192.0.2.10`（`test-host`，Ubuntu 22.04，`Linux 5.15.0-106-generic x86_64`，4 vCPU，`3399 MiB` RAM，**Swap `0 MiB`**，Docker `26.1.3` / cgroup v2 / systemd）
- **隔离标签与边界**：专属临时目录 `/tmp/axon-r3-verify-20261225`、专属镜像 `axon-r3-verify-browser:20261225`、专属桥接网 `axon-r3-verify-net-20261225`、专属标签 `axon.r3.verify=20261225`、仅回环端口 `127.0.0.1:18916` + SSH 隧道转发；全程未覆盖现有部署、未重启任何线上服务、未修改宿主机网络或全局配置、未执行全局 Docker 清理。
- **原始证据文件**：
  - [raw-host-audit.json](./raw-host-audit.json)（BEFORE / AFTER 宿主机资源、业务容器重启计数与精确清理核验）
  - [raw-backend-verify.json](./raw-backend-verify.json)（Suite A/B/C/D：加固与网络隔离、R2 闭环、Live View、PD-3 下载、内存准入与 `N=1/2/4` 并发 cgroup 实测）
  - [raw-oom-reverify.json](./raw-oom-reverify.json)（修复 Bug #4 后的隔离 128 MiB 单容器 OOM 复测）
  - [raw-real-frontend-e2e.json](./raw-real-frontend-e2e.json)（零 mock 真实桌面前端 Playwright E2E：正式 `login` 认证 + SSH 隧道 + 真实 Linux Docker 浏览器容器）
  - [raw-netem.json](./raw-netem.json)（隔离容器 netns 内 `tc netem` 三档弱网对照实测）
  - [raw-offline-preflight.json](./raw-offline-preflight.json)（离线镜像 `save/gzip/load` 与真实 `deploy-preflight.ts` 四场景）

---

## 一、总体结论与验收矩阵

**复核结论：功能通过，容量部分通过。** 四实例最低可用内存 483 MiB，低于 512 MiB 要求，六实例未测。原脚本按每实例 180 MiB 估算，稳态采样越线未计失败，原始 JSON 中的 `safeMaxN=4` 不成立。已测满足余量的最高档为 2。原始记录不改写。复跑脚本现按每实例 512 MiB 限额另加业务余量预扣，稳态采样越线即终止该档，不再将跳过档位计为全量通过。修订后未在共享机重跑。CPU 为采样值，未验证 P95。

| 编号 | 验收项 | 结果 | 关键实测指标 / 结论 |
| --- | --- | --- | --- |
| V-LINUX-1 | Headless Shell 单运行时镜像实建 | **PASS** | `apps/axon/browser-image/Dockerfile` 默认参数（r1243 / `153.0.8010.12`）59 s 建成；解压后 `501.0 MiB`（`525,362,290 B`）；非 root `1000:1000`；`Python 3.12.11`；30 个 `Noto CJK` 中文字体 |
| V-LINUX-2 | 容器安全加固与零直连隔离 | **PASS** | `docker inspect` 核验 `NetworkMode=none`、`ReadonlyRootfs=true`、`mounts=0`、`portBindings=0`、`CapDrop=["ALL"]`、`no-new-privileges:true`、`User=1000:1000`、`shm=128m`、`mem=512m`、`pids=256`、`init=true`；容器内直连外网/宿主机业务端口/169.254.169.254/测试夹具 100% 返回 `Errno 101 Network is unreachable` |
| V-LINUX-3 | Chromium `<-loopback>` 防绕过与 PD-1 私网边界 | **PASS** | `/loopback-probe`（内嵌 `127.0.0.1:9222`、`localhost:9222`、`[::1]:9222`、`127.0.0.1:18080`、`169.254.169.254` 及未匹配私网 `172.29.0.3:18981`）6 项全部返回 `policy_denied`（6/6），未匹配私网夹具外部命中 `0`；`plan` 模式 `HTTPS CONNECT` 403 拒绝 |
| V-LINUX-4 | 生产 Axon DooD 容器编排与真实 Agent R2 工具闭环 | **PASS** | 真实 Pi + R2 工具链路（`browser_open -> browser_read -> browser_snapshot -> browser_set -> browser_click`）耗时 `2,948 ms`（网络审批 1 次、写动作审批 1 次）；普通对话 0 容器；服务启动自动清理同实例孤儿容器；`SIGTERM` 优雅停机 `429 ms` 自动销毁子容器 |
| V-LINUX-5 | 真实零 Mock 桌面前端 E2E（正式 `login` 模式） | **PASS** | 经 SSH 本地端口转发直连真实 Linux Fastify + 真实 React `dist/` + 真实 Docker 容器（0 mock、0 `pageerror`）：真实登录页（`axon.session` HttpOnly Cookie + CSRF）-> 打开实时 Canvas (`1,441 ms`) -> 人工接管/中文标题/IME -> 收起再开零隐式交还 -> `<iframe src="/inline.pdf">` 空白告知与显式入工作区 -> 隐私期间隐藏入工作区按钮 -> 独立窗口弹出/收回保持隐私锁 -> `DELETE` 销毁与退出登录自动销毁容器全部通过 |
| V-LINUX-6 | Live View 鉴权、背压、防抢占与 `tc netem` 弱网 | **PASS** | 非信任 Origin 403、ticket 重放 401、反抢占 4001、`transfer:true` 原子切换全部通过；隔离 client netns 内 `tc netem` 三档实测：无整形 `14.85 fps / 9.32 Mbps`（停手补帧 `325 ms`）、`10 Mbps + 25 ms + 1.5% 丢包` `13.06 fps / 8.27 Mbps`（补帧 `449 ms`）、`3 Mbps + 80 ms + 2% 丢包` 自动收敛至 `2.97 fps / 1.88 Mbps`（补帧 `1000 ms`，零积压断流） |
| V-LINUX-7 | `MemAvailable` 护栏与隔离 128 MiB 单容器 OOM | **PASS** | 提高阈值（`1865 MiB > 实测 1353 MiB`）返回 `HOST_MEMORY_LOW` 且 0 容器启动；隔离 128 MiB 单容器触发 OOM 后（修复 Bug #4）`oomExitCode=137`、`status="crashed"`、`266 ms` 自动回收、清理前残留 `0`，宿主机 `MemAvailable=1355 MiB` 且业务零影响 |
| V-LINUX-8 | 并发增量压测（`N=1/2/4`）与 `N=6` 安全停扩 | **部分通过** | 单容器重负载（WebGL + Canvas + 200 行中文表格）实测 Linux cgroup v2 `memory.current ≈ 198–203 MiB`（`anon ≈ 167 MiB`、`pids ≈ 64–68`、`/dev/shm = 0 KiB`）、冷启动 `1.26–1.77 s`；`N=4` 总计 `810.7 MiB`（期间宿主机最低 `MemAvailable` 瞬时下探至 `483 MiB`，清理后回升 `1350 MiB`）；`N=6` 因预扣 `1080 MiB` 低于 `512 MiB` 保护线由脚本自动安全跳过；每阶残留均 `0` |
| V-LINUX-9 | 独立浏览器镜像离线导包与真实 `deploy-preflight.ts` | **PASS** | `docker save \| gzip -1` 产物 `247.8 MiB`（`259,865,988 B`，耗时 `19.9 s`），`docker load` 回载 `5.04 s`；真实 `deploy-preflight.ts` 四场景全部符合预期：双开启 PASS (`608 ms`)、仅托管浏览器 PASS (`269 ms`)、篡改 `imageId` FAIL CLOSED (`58 ms`)、缺 `browser` 绑定 FAIL CLOSED (`30 ms`) |
| V-LINUX-10 | 清理与线上业务零影响核验 | **PASS** | 仅精确删除本轮验证的 3 个容器 ID、1 个测试网、2 个测试镜像与 `/tmp/axon-r3-verify-20261225`；BEFORE/AFTER `MemAvailable` `1603 -> 1605 MiB`、磁盘 `/` `56% -> 56%`、全部 6 个既有业务容器 `RestartCount=0` 且 `4316/4315 /api/health` 均返回 `{"ok":true}` |

---

## 二、Linux cgroup v2 资源实测与生产容量校准

> 注：测试主机内核为 Linux `5.15.0-106-generic`，cgroup v2 `memory.peak` 自 Linux 5.19 起引入故为 `null`，本次采用同屏实时采集的 `memory.current`、`memory.stat`（`anon`/`file`/`shmem`）、`pids.current`、`/dev/shm` 与 `docker stats` 作为权威指标。

| 并发数 `N` | 启动前 `MemAvailable` | 峰值期最低 `MemAvailable` | 单容器冷启动 (ms) | 总 `memory.current` (MiB) | 单容器均值 (MiB) | 单容器 `pids` | `/dev/shm` | 单容器 CPU | 清理后残留 |
| ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `N = 1` | 1371 MiB | 1149 MiB | `1361` | 198.4 | 198.4 | 64 | 0 KiB | 13.29% | 0 |
| `N = 2` | 1356 MiB | 932 MiB | `1255, 1387` | 396.0 | 198.0 | 63–63 | 0 KiB | 14.03–14.23% | 0 |
| `N = 4` | 1365 MiB | 483 MiB | `1380, 1325, 1546, 1771` | 810.7 | 202.7 | 64–68 | 0 KiB | 11.64–15.55% | 0 |
| `N = 6` | 1348 MiB | —（安全跳过） | — | — | — | — | — | — | 0 |

**实测容量校准结论（替代前期 macOS RSS 估算）**：
1. 在 Linux cgroup v2 下，单实例重页负载稳定消耗 **`~200 MiB` `memory.current`**（其中不可回收匿名页 `anon ≈ 167 MiB`）、**`~64–68` 个线程/进程**、**`0 KiB` `/dev/shm`**（因 `--disable-dev-shm-usage` 转用 `/tmp` tmpfs）。默认单容器配额 `LAB_MANAGED_BROWSER_MEMORY_MB=512`、`LAB_MANAGED_BROWSER_PIDS=256`、`LAB_MANAGED_BROWSER_TMPFS_MB=256` 具备充裕余量。
2. 在 **3399 MiB / 0 Swap 且与业务容器混部** 的宿主机上，启动 `N=4` 时宿主机 `MemAvailable` 已短暂下探至 `483 MiB`（低于 `512 MiB` 护栏 29 MiB）。建议：
   - 4 GiB 共享机部署将 `LAB_MANAGED_BROWSER_MAX_TOTAL` 设为 `2`（保留 `> 900 MiB` 安全余量）；
   - 如需支持默认 `LAB_MANAGED_BROWSER_MAX_TOTAL=6` 并发，目标生产主机建议配置 **8 GiB+ 内存**（为 6 实例预留 `>= 1.5–2.0 GiB` 运行与峰值余量）。

---

## 三、隔离网络命名空间内 `tc netem` 弱网实测

测试仅在一次性客户端容器（`--cap-add=NET_ADMIN`，仅挂载于测试专网 `axon-r3-verify-net-20261225`）的独立网络命名空间内设置 `eth0` 出向 `netem` + 入向 `ingress police`，全程不触碰宿主机网卡、SSH 或任何既有业务流量；场景为 `/heavy` 页面持续滚动 ~3.4 s 后停手观察 1.4 s 高清补帧：

| 档位（隔离 client netns `eth0`） | 滚动期交付帧数 | 滚动期实际 FPS | 平均帧大小 | 实际带宽 (Mbps) | 运动期质量 | 停手高清补帧 (`flags=1, q=85`) |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| 基线（无整形） | 50 | 14.85 fps | 78.4 KB | 9.316 Mbps | 85 -> 55 | **PASS**（`325 ms`，`121.8 KB`） |
| `10 Mbps + 25 ms + 1.5% 丢包` | 44 | 13.06 fps | 79.2 KB | 8.271 Mbps | 85 -> 55 | **PASS**（`449 ms`，`121.8 KB`） |
| `3 Mbps + 80 ms + 2% 丢包` | 10 | 2.97 fps | 79.1 KB | 1.880 Mbps | 85 -> 55 | **PASS**（`1000 ms`，`121.8 KB`） |

可见 1-in-flight `frameAck` 最新帧背压 + RTT 自适应步调在 3 Mbps 高抖动弱网下自动将吞吐收敛至 `1.88 Mbps`（无队列爆炸、无断流），且三档停手均能稳定触发 `q=85` 高清补帧。

---

## 四、Linux 真机实测发现并已修复的 8 项生产缺陷

本次真机集成与零 mock 联调共暴露 **8 个在纯单测/前端 mock 阶段未显现的真实生产缺陷**，均已在当前 `codex/axon-browser-v1` worktree 中修复、复测并在本地补齐回归断言：

1. **Bug #1 · `browser_*` 运行时网络审批原生 JSONL 回放报错（`RESOURCE_STATE_INVALID`）**
   - **定位**：`apps/axon/src/pi/approval-engine.ts`、`apps/axon/src/pi/interactions.ts`、`apps/axon/src/session/session-service.ts`。
   - **根因**：`authorizeNetwork` 硬编码 `toolName: 'bash'`，`interactions.ts` 拒绝非 `bash` 工具的 `network` 策略/确认条目且 `payload.type === 'browser'` 漏列 `browser_open`，`session-service.ts` 回调未关联当前活跃的 `browser_*` `toolCall`。
   - **修复**：跟踪 `active.currentBrowserToolCall`，网络审批准确归属当前 `browser_*` 工具调用并经 `browserAudit()` 脱敏，非工具期背景请求 fail-closed 不写入孤立交互；新增原生 JSONL 回放单测回归。
2. **Bug #2 · 存在活跃 Live View WS 时 Fastify `app.close()` / `SIGTERM` 死锁**
   - **定位**：`apps/axon/src/server/managed-browser-routes.ts`。
   - **根因**：`wss.clients` 仅在 `onClose` 钩子内终止，而 Fastify 需等待 `httpServer.close()` 全部连接关闭后才进入 `onClose`，导致服务停机永久挂起。
   - **修复**：在 Fastify `preClose` 钩子解绑 `upgrade` 并立即终止活跃 WS 客户端；实测 `docker stop` 优雅停机耗时 `429 ms` 且自动销毁全部托管浏览器容器。
3. **Bug #3 · WS 打开后快速点击接管偶发 HTTP 500 `Screencast is already active`**
   - **定位**：`apps/axon/src/session/cdp-liveview-stream.ts`。
   - **根因**：`start()`（q=70）与 `setControlOwner('human')`（q=85）并发交错执行 `Page.stopScreencast` / `Page.startScreencast`。
   - **修复**：引入 `screencastChain` 串行化与单调 `screencastGen` 丢弃过时切换，加并发单测回归。
4. **Bug #4 · Linux cgroup v2 渲染进程 OOM-kill 未触发适配器崩溃清理**
   - **定位**：`apps/axon/src/session/managed-browser-adapter.ts`。
   - **根因**：Linux cgroup 内存超限时内核优先 OOM-kill Chromium 渲染子进程（触发 `page.on('error', 'Page crashed!')`），PID 1 未立即退出导致 `browser.on('disconnected')` 不触发；且崩溃路径同步等待 `stream.stop()`（2 s 超时）。
   - **修复**：监听 `page.on('error')` 与目标崩溃、防重入并在崩溃时同步调用 `stream.dispose()` 立即回收；隔离 128 MiB OOM 复测 `266 ms` 自动清理且 `residual=0`。
5. **Bug #5 · `deploy-preflight.ts` 在 `LAB_EXECUTION_ENABLED=false` 时跳过浏览器镜像预检**
   - **定位**：`apps/axon/scripts/deploy-preflight.ts`。
   - **根因**：托管浏览器镜像校验块误嵌套于 `if (execution?.enabled)` 内，且缺少 `bindings.browser` 时静默放行。
   - **修复**：独立检查 `if (managedBrowser?.enabled)`，缺失绑定即 fail-closed 报错；真机 4 场景与本地单测均已覆盖。
6. **Bug #6 · 前端 `createApiClient.api(path, undefined, 'DELETE')` 误发 `GET`**
   - **定位**：`apps/axon/src/web/api.ts`。
   - **根因**：`body === undefined` 时忽略显式传入的 `method='DELETE'`，导致点击“销毁托管浏览器”和“丢弃暂存下载”发出 `GET` 而非 `DELETE`，真实容器无法销毁。
   - **修复**：区分 `method ?? (body === undefined ? 'GET' : 'POST')`，空体 `DELETE` 正常携带 CSRF/viewId 发出；零 mock 实测与桌面 E2E 均已回归验证。
7. **Bug #7 · 点击“人工接管”后 `imeProxy.focus()` 抢占地址栏焦点并清空输入草稿**
   - **定位**：`apps/axon/src/web/useManagedBrowser.ts`、`apps/axon/src/web/ManagedBrowserPanel.tsx`。
   - **根因**：WS 先推态后 HTTP 返回时无条件聚焦隐藏 `imeProxy`，打断正在地址栏输入的用户并触发 `onBlur`/`onFocus` 清空 `urlDraft`。
   - **修复**：仅在当前焦点非 `INPUT`/`TEXTAREA` 时聚焦 `imeProxy`，并保护 `editingUrl` 草稿状态。
8. **Bug #8 · 销毁/崩溃后在面板内点击“启动托管浏览器”未重连 Live View WS**
   - **定位**：`apps/axon/src/web/useManagedBrowser.ts`。
   - **根因**：`start()` 仅发起 `POST /managed-browser` 更新状态，未递增 `connectSeq` 重新触发 WS 订阅效应。
   - **修复**：显式 UI 触发 `start()` 在无活跃 WS 时自动递增 `connectSeq` 重连画面；零 mock E2E 与 Playwright E2E 均已验证。

---

## 五、清理核验与既有业务健康快照

- **清理策略**：先只读列举全部容器与镜像，仅按完整容器 ID 与专属标签/名称精确删除本轮创建资源（严格遵守不使用 `name=axon-browser-` 批量通配删除，不执行 `docker system prune`）。
- **精确清理清单**：
  - 容器 ID：`d9d578298389...`（`axon-r3-verify-server-20261225`）、`6f24c6bcad20...`（`axon-r3-verify-unmatched-20261225`）、`46ac7f586415...`（`axon-r3-verify-fixture-20261225`）；所有测试托管浏览器容器均已由 Axon 自动回收，清理前残留 `0`。
  - 网络：`axon-r3-verify-net-20261225`。
  - 镜像：`axon-r3-verify-browser:20261225`、`python:3.12.11-slim-bookworm`（原既有镜像与历史镜像零改动）。
  - 临时目录：`/tmp/axon-r3-verify-20261225`（已确认 `TMP_CLEAN`）。
- **BEFORE vs AFTER 对比**：
  - `MemAvailable`：`1603 MiB` -> **`1605 MiB`**；`/` 磁盘：`22G / 56%` -> **`22G / 56%`**；`axon.r3.verify=20261225` 残留容器：`0`。
  - 全部 6 个既有业务容器（`axon4316-axon-1`、`axon4316-scenario-1`、`axon-jc-330a582104f43e87-axon-1`、`axon-jc-330a582104f43e87-scenario-1`、`crossdesk_server`、`crossdesk_coturn`）均维持原始启动时间、`RestartCount=0`，`127.0.0.1:4316/api/health` 与 `127.0.0.1:4315/api/health` 均返回 `{"ok":true}`。

---

## 六、剩余未满足现场条件项（如实记录，不越权替代）

以下项因不具备目标业务环境/物理设备或受隔离约束，**仍保留为上线前现场门禁**：
1. **`V-SITE`（真实内网业务站与 Headless Shell 兼容性）**：本轮按隔离要求仅访问本地离线测试夹具，未接触任何真实业务系统；上线前需在真实内网业务站验证 SSO/OAuth、复杂表单、跨域 `<iframe>`、Canvas/WebGL 地图与内联 PDF 降级体验，并据此确认是否满足单运行时 Headless Shell 决策条件。
2. **`V-IME`（多平台真实操作系统输入法）**：本轮 E2E 仅覆盖合成 `CompositionEvent`，仍需在真实 macOS 拼音、Windows 微软拼音/搜狗与 Linux IBus/Fcitx 桌面浏览器手工实测候选窗上屏、退格、回车、复制粘贴与独立窗口焦点切换。
3. **`V-OFFLINE-FULL`（全量 4 镜像 `pack-delivery.sh --with-browser` 与断网机 `deploy.sh`）**：本轮已完成浏览器镜像独立 `docker save/gzip/load` 与真实 `deploy-preflight.ts` 四场景，但为保护共享主机磁盘与线上部署未执行全量 4 镜像打包与宿主机 `deploy.sh` 安装，亦未在 `linux/arm64` 主机实建 arm64 镜像。

---

## 七、可复跑脚本说明

均已保存在 `.trellis/tasks/12-24-axon-browser-r3/research/v-linux/`：
- `fixture-server.py`：离线多场景测试站（`/ops`、`/heavy`、`/login`、`/inline.pdf`、`/iframe-pdf`、`/oversized.pdf`、`/loopback-probe`、`/oom-alloc`）。
- `run-linux-backend-verify.ts`：Suite A/B/C/D 后端与容器集成全自动验证脚本（含 `MemAvailable` 安全监控与 `N=1/2/4/6` 增量护栏）。
- `run-real-frontend-e2e.mjs`：通过 SSH 本地转发直连真实 Linux Axon 服务与真实 Docker 容器的零 mock 桌面前端 Playwright E2E 脚本。
- `run-netem-client.mjs`：在隔离 `--cap-add=NET_ADMIN` 容器网络命名空间内测试 Live View 帧率、带宽与停手高清补帧的客户端脚本。
