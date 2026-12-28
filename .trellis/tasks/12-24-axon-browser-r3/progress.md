# Axon 浏览器 R3（工作台托管浏览器）实施进展与验证证据

- **任务目录**：`.trellis/tasks/12-24-axon-browser-r3`
- **工作区分支**：`codex/axon-browser-v1`（未切分支、未提交/推送、未归档，完整保留 V1/V1.1 成果；线上 4316 已按授权升级至 R3 持续运行）
- **确认产品决策**：
  - **PD-1**：人工接管在管理员网络边界内直接操作（无逐域名审批弹窗，越界策略返回 403，永不扩大助手/Bash 沙箱权限）；私网仅放行**显式匹配** `LAB_SANDBOX_ALLOW_PRIVATE_TARGETS` 且 `privatePolicy !== 'deny'` 的目标，拒绝空目标表（即使 `privatePolicy=ask`）、未匹配私网及全部回环地址（含旧版未设 `privatePolicy` 配置）；R3 助手同样硬拦截所有回环地址，普通 Bash 沙箱既有策略保持不变。
  - **PD-2**：用户主动打开与助手按需 `browser_open(url)` 并存，同会话单实例并发去重；普通对话 0 容器；助手启动不抢占右栏且默认不推流。
  - **PD-3（方案 A）**：非 `browser_download` 触发的一切下载（点击/导航/内联 PDF/脚本/`<iframe>`）落入宿主机 `0700` 隔离暂存区（Pi/沙箱不可见；单文件上限 `<= min(20 MiB, LAB_MAX_FILE_BYTES)`、并发上限 2、队列上限 5 / 50 MiB、10 分钟 TTL），用户显式选择下载到本地、保存到工作区或丢弃；隐私期间禁止保存到工作区（403 `PRIVACY_DOWNLOAD_FORBIDDEN`）且退出隐私时自动清理；`browser_download` 维持 R2 逐次审批。
  - **PD-4（方案 C）**：右栏由态势地图与托管浏览器共用标签页切换，并支持托管浏览器弹出独立窗口（`/managed-browser-popout`）与收回；全会话单活流、单输入入口；切标签/收起/弹出/收回/断线均不改变 `controlOwner` 或 `privacyPaused`。

---

## 一、六阶段变更清单（含复核修复）

### Phase 1：单运行时 Headless Shell 镜像与离线交付骨架
- **镜像与容器桥接**：
  - `apps/axon/browser-image/Dockerfile`：基于 `python:3.12.11-slim-bookworm`，与 `apps/axon/node_modules/playwright-core/browsers.json` 及 `coreBundle.js` 精确对齐，固定单运行时 `chromium-headless-shell` **r1243 / `153.0.8010.12`**，Debian 12 双架构统一采用 Playwright CfT 下载路径（`${PLAYWRIGHT_CDN}/builds/cft/${HEADLESS_SHELL_VERSION}/linux64/chrome-headless-shell-linux64.zip` 与 `linux-arm64/chrome-headless-shell-linux-arm64.zip`），保留 `PLAYWRIGHT_CDN`（内网镜像基址）与 `HEADLESS_SHELL_URL`（完整包 URL）构建参数覆盖，`fonts-noto-cjk` 与最小系统库，`USER 1000:1000`（非 root），不内置 Full Chromium 或双运行时切换。
  - `apps/axon/browser-image/entrypoint.sh`：加固参数启动 `chrome-headless-shell`（`--remote-debugging-port=9222`、`--remote-debugging-address=127.0.0.1`、`--proxy-server=http://127.0.0.1:18080`、**`--proxy-bypass-list="<-loopback>"`** 防 Chromium 隐式回环绕过代理直连容器本地管理端口、`--host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"`、`--user-data-dir=/tmp/profile`、SwiftShader WebGL、`--lang=zh-CN`）。
  - `apps/axon/browser-image/browser-container-bridge.py`：支持 `--mode proxy`、`--mode cdp`、`--mode read-download`（`dir_fd + O_NOFOLLOW` 防符号链接穿越读取）、`--mode unlink-download`。
- **发布清单、部署预检与离线打包**：
  - `apps/axon/src/server/sandbox-release.ts`：扩展 `PlatformImageBindings.browser?`，加入 `LAB_MANAGED_BROWSER_IMAGE` 冲突与不可变 imageId 校验。
  - `apps/axon/scripts/deploy-preflight.ts`：当 `LAB_MANAGED_BROWSER_ENABLED=true` 时校验托管浏览器镜像绑定并探活非 root `chrome-headless-shell`。
  - `scripts/release/pack-delivery.sh` 与 `scripts/release/write-release-notes.py`：新增 `--with-browser`、`--playwright-cdn`、`--headless-shell-url` 选项构建并导出第 4 镜像（`axon-browser-runtime`），并同步写入 `release-manifest.json` 与 `版本说明.md`。
  - `deploy/.env.example` 与 `docs/deployment/standard.md`：补充 `LAB_MANAGED_BROWSER_*` 环境变量与离线交付说明。
- **离线校验测试**：`apps/axon/tests/server/managed-browser-release.test.ts`（5 用例，覆盖 `sandbox-release`、`deploy-preflight`、`browser-container-bridge.py`、`Dockerfile` 与 `playwright-core/browsers.json` + `coreBundle.js` 双架构 CfT URL/二进制路径/镜像源覆盖一致性，以及 `pack-delivery.sh --with-browser` 离线假 Docker 端到端打包校验）。

### Phase 2：容器生命周期、CDP/出口双隧道、配额回收与孤儿清理
- **共享契约与服务端配置**：
  - `apps/axon/src/contracts/managed-browser.ts`、`apps/axon/src/contracts/index.ts`：定义状态枚举、视图/控制正交模型、下载暂存 DTO、`AppInfo.managedBrowser`。
  - `apps/axon/src/server/config.ts`：新增 `ManagedBrowserConfig` 及 `LAB_MANAGED_BROWSER_*` 校验。
- **容器隔离、UDS 隧道与 PD-1 严格网络边界**：
  - `apps/axon/src/execution/sandbox-private-network.ts`：保持普通 Bash 沙箱 `privateTargetPolicy` 原逻辑不变；新增 `matchesExplicitPrivateTarget`，仅匹配显式配置的非回环私网目标（拒绝 `privatePolicy=deny`、空目标表及全部回环/特殊地址）。
  - `apps/axon/src/execution/managed-browser-docker.ts`：
    - 硬编码安全参数：`--network=none`、零宿主机 bind mount、`--read-only`、`/dev/shm` + `/tmp` tmpfs、`--cap-drop=ALL`、`--security-opt=no-new-privileges:true`、CPU/内存/PID 限额、`io.axon.browser.*` 实例归属标签、Linux `MemAvailable` 准入保护；
    - **`openManagedBrowserProxyTunnel` 同批帧序修复**：参照 `sandbox-network-proxy.ts:493`，建立 UDS 后立即同步排队写入 `AXON-EXEC <token>\r\n`（不再等待 `connect` 回调），避免同批到达的 `FRAME_OPEN` + `FRAME_DATA` 导致 payload 抢先写入 socket；无活跃令牌时 fail-closed 403；
    - **`openManagedBrowserCdpTunnel.close()` 拆流顺序修复**：关闭时先销毁活跃 `peers` 再等待 `server.close()`，避免 keep-alive/WS 导致 30s 停止挂起；
    - **`isManagedBrowserLoopbackTarget` + `evaluateHumanTakeoverEgress`（PD-1 严格化）**：硬拦截一切回环地址（含 `127.*`、`::1`、`localhost`、`*.localhost`、IPv4 映射 IPv6 `::ffff:7fxx:xxxx` 与旧版配置）；人工私网仅放行显式匹配 `LAB_SANDBOX_ALLOW_PRIVATE_TARGETS` 且 `privatePolicy !== 'deny'` 的目标，拒绝 `privatePolicy=ask` 空目标表与未匹配私网；
    - 启动孤儿容器/暂存清理，删除未确认时触发 `markUnavailable()` 阻止静默续跑。
  - `apps/axon/src/session/managed-browser-manager.ts`：
    - **`tokenToSession` 键名泄漏修复**：在 `ManagedBrowserEntry` 中显式记录 `activeExecId`，每次 `rotateProxyExecution` / `destroySession` / `close` 均按 `activeExecId` 精确删除映射，新增 `activeProxyExecutionCount()` 供多次轮换回收回归校验；
    - **R3 助手与人工双路径回环硬拦截**：`authorizeProxyRequest` 在分流人工/助手前统一硬拒 `isManagedBrowserLoopbackTarget`，确保即便旧版 `allowPrivateTargets` 含 `127.0.0.1`，R3 助手亦直接 403 且不弹审批；
    - 每会话单实例并发去重、`maxPerUser` + `replaceExisting`、`maxTotal`、空闲超时回收、`SandboxEgressProxy.start` 集成、`onApprovalModeChange` 主动拆毁活跃隧道、15 秒一次性 Live View ticket、单流 WS 槽位与防抢占/`transfer` 原子切换。
- **测试**：`apps/axon/tests/execution/managed-browser-docker.test.ts`（5 用例，含不依赖 Docker 的真实 UDS + 同批 `FRAME_OPEN`/`FRAME_DATA` 回归、PD-1 严格私网/空表/未匹配/回环含 legacy 矩阵、普通 Bash 沙箱策略保留断言及 `plan` 模式 `HTTPS CONNECT` 403 验证）。

### Phase 3：R2 工具复用、`browser_open`、正交控制/隐私与 PD-3 下载隔离
- **最小化 R2 复用改动**（零改动 `browser-read.ts`、`browser-snapshot.ts`、`browser-actions.ts`、`approval-engine.ts`、`extract.js`、`snapshot.js`、`companion-observe.js`、`companion-input.js`）：
  - `apps/axon/extension/actions.js`：增加可选第 6 参数 `localDownload`，保持插件路径不变，托管路径关闭浏览器本地直存。
  - `apps/axon/src/pi/browser-files.ts`：增加可选 `maxLimitBytes` 与 `saveBytes()`，供 PD-3 显式保存到工作区使用。
- **托管浏览器适配器与会话集成**：
  - `apps/axon/src/pi/browser-open.ts`：新增 `browser_open(url)` 与 `managedBrowserGuidance`。
  - `apps/axon/src/session/managed-browser-adapter.ts`：正交状态 `viewState × controlOwner × privacyPaused + controlEpoch`（零隐式交还）、`puppeteer-core` 进程内复用 R2 驱动泵、浏览器级 CDP session 监听下载与 `<iframe src="*.pdf">` 检测、宿主机 `0700` 隔离暂存区（位于 `/workspace` 之外）及隐私期间禁入工作区与退出自动清理。
  - `apps/axon/src/session/session-service.ts`：集成 `managedBrowser` 生命周期、`info()`、`selectApprovalMode` 拆毁隧道、`browserMode: 'extension' | 'managed'` 互斥（409 冲突）、独立 `record.managedBrowserApprovalStore`（与 Bash 沙箱和人工浏览隔离）、懒注册 `browser_open` 与 R2 工具。

### Phase 4：优化版 CDP Screencast + WebSocket 实时画面路由
- **依赖与类型**：`apps/axon/package.json` 显式声明 `"ws": "8.23.4"`；新增 `apps/axon/src/types/managed-browser-deps.d.ts`。
- **帧流引擎**：`apps/axon/src/session/cdp-liveview-stream.ts`（18 字节大端二进制帧头、无人订阅 `Page.stopScreencast`、1-in-flight `frameAck` 最新帧背压与 4000 ms 安全阀、RTT 自适应 6–15 fps / 观看 ~3 fps + SHA-1 去重、停手 300 ms `q=85` `flags=1` 高清补帧、2.5 s CDP 超时保护）。
- **HTTP & WS 路由与登出回收**：`apps/axon/src/server/managed-browser-routes.ts`、`auth.ts`、`turn-routes.ts`、`app.ts`。
- **真实本地 Headless Shell 集成测试与无 Docker 生产桥接冒烟**：`apps/axon/tests/session/managed-browser-lifecycle.test.ts`（3 组全链路用例，直连本地 `chrome-headless-shell 153.0.8010.12`）：
  1. 完整 HTTP + WS 生命周期（PD-2 并发去重、正交视图/控制零隐式交还、PD-3 `<iframe src="*.pdf">` 隔离暂存与隐私 403 阻断、WS 票据一次性消费与防抢占/`transfer`）。
  2. 真实 Agent R2 工具闭环（`browser_open` -> `browser_read` -> `browser_snapshot` -> `browser_set` + `ApprovalEngine` 审批 + 接管阻断）。
  3. **无 Docker 生产桥接集成冒烟**：直接串联真实本地 `chrome-headless-shell`（采用与 `entrypoint.sh` 一致的 `--proxy-server` + `--proxy-bypass-list=<-loopback>` + `--host-resolver-rules`）+ 生产 `browser-container-bridge.py` 全部 4 种模式（`proxy`/`cdp`/`read-download`/`unlink-download`）+ 生产 `openManagedBrowserProxyTunnel` / `openManagedBrowserCdpTunnel` + 生产 `SandboxEgressProxy` + 生产 `ManagedBrowserManager`/`ManagedBrowserAdapter`/`CdpLiveViewStream`，实测：
     - 多次控制/隐私/断流/轮次切换下 `tokenToSession` 零泄漏（`activeProxyExecutionCount() <= 1`，停用/销毁归 `0`）；
     - 显式私网目标经完整代理桥接返回 200、真实 Screencast 帧经 CDP 桥接推流、内联 PDF 经 `read-download`/`unlink-download` 落入隔离暂存；
     - 网页 `<img>`/`<iframe>`/`fetch`/`WebSocket` 子资源及顶层导航访问 `127.0.0.1:<cdpPort>`、`127.0.0.1:<secretPort>`、`localhost`、`[::1]`、`127.0.0.1:<proxyPort>` 均无法绕过代理且 100% 返回 403，本地管理端口 0 命中；
     - 旧版 `allowPrivateTargets: ['127.0.0.1']` 下 R3 人工与助手双路径对 `127.0.0.1` 均直接 403 硬拦截（助手不触发审批）。

### Phase 5：桌面三栏共享右栏、中文 IME 与独立窗口（PD-4）
- **独立窗口与 Live View Hook**：`managed-browser-popout.ts`、`useManagedBrowser.ts`。
- **桌面 UI 与地图共享右栏**：`ManagedBrowserPanel.tsx`、`ManagedBrowserPopoutPage.tsx`、`managed-browser.css`、`MapContext.tsx`、`main.tsx`。
- **前端 E2E 测试（明确范围：后端 HTTP/WS 为 Mock）**：`apps/axon/tests/e2e/managed-browser.spec.ts` 通过 Playwright `page.route` 与前端 mock WebSocket 验证桌面三栏右栏标签切换、接管、合成 `CompositionEvent` IME、收起再开不隐式交还、`<iframe src="*.pdf">` 空白告知与显式入工作区、隐私下载隐藏入工作区按钮、弹窗拦截回退与独立窗口单流迁移/收回保隐私锁。**该用例仅覆盖前端 UI 与状态机交互，不替代后端真实服务或容器实测**（后端真实本地 Headless Shell + 生产桥接覆盖见 `tests/session/managed-browser-lifecycle.test.ts`）。

### Phase 6：回归验证、Linux 真机容器集成验收（V-LINUX）、规范同步与证据留存
- **规范同步**：已更新 `.trellis/spec/backend/files-execution.md`、`.trellis/spec/backend/hitl.md`、`.trellis/spec/frontend/index.md`，明确记录 R3 镜像版本与 CfT 布局、`<-loopback>` 防绕过、PD-1 严苛私网与 R3 助手/人工回环硬拦截、UDS 同步写令牌及 `execId` 轮换清理契约。
- **Linux Docker 真机容器集成验收（V-LINUX · 功能通过，容量部分通过，详见 [`research/v-linux/report.md`](./research/v-linux/report.md)）**：
  - 在 V1 测试主机 `ubuntu@49.232.156.14`（`Linux 5.15.0-106-generic x86_64`、4 vCPU、`3399 MiB` / 0 Swap、Docker `26.1.3` cgroup v2）全程使用隔离标签 `axon.r3.verify=20261225` 与未提交 R3 源码完成真实验证：
    - 实建 `apps/axon/browser-image/Dockerfile`（59 s，`501.0 MiB`，非 root `1000:1000`，`Google Chrome for Testing 153.0.8010.12`，30 个 `Noto CJK` 字体）；
    - 验证生产 Axon DooD 容器编排、非 root/只读/`--network=none`/零宿主机挂载/直连 `Errno 101`、Chromium `<-loopback>` + PD-1 6/6 硬阻断与未匹配私网 0 命中、真实 Agent R2 闭环（`2,948 ms`）、`plan` 模式 HTTPS CONNECT 403、启动孤儿清理与 `SIGTERM` 优雅停机（`429 ms` 自动清子容器）；
    - 经 SSH 转发完成**零 mock 真实桌面前端 E2E**（正式 `LAB_AUTH_MODE=login` 登录 UI、实时 Canvas `1,441 ms`、人工接管/中文标题/IME、零隐式交还、`<iframe src="/inline.pdf">` 空白告知与入工作区、隐私阻断、独立窗口单流迁移与收回保隐私、`DELETE` 销毁与退出登录自动销毁容器，0 `pageerror`）；
    - 完成提高阈值 `MemAvailable` 拒绝（`HOST_MEMORY_LOW`）、隔离 128 MiB 单容器 OOM（exit 137 / `266 ms` 自动回收 / 0 残留）、`N=1/2/4` Linux cgroup v2 实测（单容器重负载 `~198–203 MiB`，`pids 63–68`，`/dev/shm=0 KiB`，`N=4` 总 `810.7 MiB` 且最低可用内存下探至 `483 MiB`，`N=6` 由护栏安全跳过；校准 4 GiB 共享机建议 `maxTotal=2`，8 GiB+ 的 `4–6` 为待验证估算）；
    - 在隔离客户端容器 netns 内完成 `tc netem` 三档弱网实测（基线 `14.85 fps / 9.32 Mbps`、10 Mbps+25ms+1.5% `13.06 fps / 8.27 Mbps`、3 Mbps+80ms+2% 自适应收敛至 `2.97 fps / 1.88 Mbps`，停手高清补帧 `325 / 449 / 1000 ms` 全部通过）；
    - 完成独立浏览器镜像 `docker save | gzip -1`（`247.8 MiB`）+ `docker load`（`5.04 s`）+ 真实 `deploy-preflight.ts` 四场景（含仅托管浏览器启用与 fail-closed）；
    - **发现并修复 8 项真实生产缺陷**（`approval-engine.ts`/`interactions.ts`/`session-service.ts` 浏览器网络审批 JSONL 回放、`managed-browser-routes.ts` Fastify `preClose` WS 停机死锁、`cdp-liveview-stream.ts` 并发启停串行化、`managed-browser-adapter.ts` cgroup 渲染进程 OOM 监测与即时回收、`deploy-preflight.ts` 独立校验托管浏览器镜像、`web/api.ts` 空体 `DELETE` 误发 `GET`、`useManagedBrowser.ts`/`ManagedBrowserPanel.tsx` 接管抢占地址栏焦点、以及销毁/崩溃后重启不重连 WS），均已重测通过并补齐本地回归测试；
    - 精确清理全部本轮临时容器 ID/网络/镜像/目录后，BEFORE vs AFTER `MemAvailable` `1603 -> 1605 MiB`、磁盘 `56% -> 56%`、0 残留、6 个既有业务容器 `RestartCount=0` 且 `4316/4315 /api/health` 均返回 `{"ok":true}`。
- **复用 4316 真实模型（`Kimi K2.8 Preview`）隔离 R3 端到端实测（已通过，详见 [`research/real-model-4316/report.md`](./research/real-model-4316/report.md)）**：
  - 只读核实 4316 原实例（`axon:0.4.0-alpha.3-4680c246`）未部署 R3，按协调者指示跳过 4316 原实例聊天，在同机独立空数据目录、仅 `127.0.0.1:18917` 回环可达的隔离 R3 实例中，仅由受信任 Axon 服务端容器以内核只读单文件挂载（`rw=false / EROFS=30`）引用 4316 `model-settings.json` 默认模型 `kimi-for-coding`（`Kimi K2.8 Preview`），关闭本地文件与命令沙箱（`LAB_EXECUTION_ENABLED=false`、`SUBAGENT_MAX_DEPTH=0`、`AXON_EDITION=intel-only`），单浏览器硬限额（`maxTotal=1`），测试前验证六面隔离（非管理员 `/api/settings/model*` 返回 403、零凭据泄露）。
  - 使用离线随机种子受控水情测试站（`water-ops-site.py`），以无工具提示的 3 个自然语言任务（总览读取、条件筛选/翻页统计、跨分页汇总+下钻详情页取随机校验码）完成三轮串行实测：
    - **首轮（`seed=547161`）**：1/3 通过，暴露 **Bug #9**（跨轮 HTTP Keep-Alive 复用已吊销代理令牌致首跳 `Proxy Denied`）与 **Bug #10**（助手自身同源链接/表单导航误递增 `controlEpoch` 且未跟踪文档加载致 `browser_click` 返回 `dispatch: unknown` 锁死本轮）；
    - **二轮（`seed=765650`，修复 Bug #9/#10 后）**：2/3 通过，任务 2 经真实 `browser_set` + `browser_click(筛选)` 与 3 次逐次审批 100% 命中独立真值（`29.90 m / 10323 m³/s`），任务 3 暴露 **Bug #11**（失效 `scope` 抛 `stale_ref` 错误关闭整轮通道而非对齐 R2 `control.js` 可恢复提示）；
    - **三轮（`seed=934892`，修复 Bug #11 后）**：**3/3 全通过 + 全部独立执行证据（Pi JSONL 21 次真实模型调用 / 18 次工具调用 + 测试站 7 次真实 HTTP 访问日志 + 独立真值 + 0 凭据泄露）通过**（任务 1 `8.9 s`，任务 2 自主连翻 3 页 `26.6 s`，任务 3 翻完 2 页并下钻 `/dispatch/DP-202610` 取得 `CHK-6990` `23.3 s`；全程最低 `MemAvailable=1198 MiB`）。
  - 已在本地为 Bug #9–#11 补充单元/集成回归断言并通过全套静态检查、14 组核心 Vitest（`164 passed / 3 skipped`）与 Playwright E2E；远端按精确 ID 清理完毕，4316 `model-settings.json` `mtime` 未变，6 个业务容器 `RestartCount=0` 且 `4316/4315 /api/health` 正常。
- **线上 Axon 4316 正式升级至 R3 供持续试用（已完成并保持运行，详见 [`research/upgrade-4316/report.md`](./research/upgrade-4316/report.md)）**：
  - 停机前完成单运行时 `axon-browser-runtime:0.4.0-alpha.3-r3-20261225`（`sha256:dfce7055...`，`Google Chrome for Testing 153.0.8010.12`，非 root `1000:1000`）与清洁构建主镜像 `axon:0.4.0-alpha.3-r3-20261225-3`（`sha256:4b33fd16...`，内嵌 3 镜像 `imageId` 绑定，0 AppleDouble），保存受限权限配置快照 `backups/pre-r3-config-20261225-152358` 与 `backups/env-before-r3-20261225-152358.bak` 及停服一致性数据备份（`data-20261225-153820.tar.gz` / `162732` / `164619`），保留旧镜像 `axon:0.4.0-alpha.3-4680c246` 回退点；
  - 升级全流程如实记录并现场修复两项真实问题：首切因 macOS 打包混入 AppleDouble `._*` 触发 `ROLE_CONFIG_INVALID`，47 秒内秒级回退并补齐 `.dockerignore` + `COPYFILE_DISABLE=1` 清洁重建与隔离启动校验；二次切换后真实试用暴露 **Bug #12**（`sandbox-network-proxy.ts` UDS socket 缺 `error` 监听致 `CONNECT` 提前关闭触发 `EPIPE` 崩溃）与 **Bug #13**（`session-service.ts`/`approval-engine.ts` `browser_*` 返回 `toolResult` 前未终止排空迟到子资源网络审批致 JSONL 回放违约），均已于本地修复并补回归测试，最终切换至 `axon:0.4.0-alpha.3-r3-20261225-3`（停机 9 秒）；
  - 仅开启 4316 托管浏览器（`maxTotal=1`、`maxPerUser=1`、`memoryMb=512`、`minHostAvailMb=1024`），完整保留账号口令、会话、文件、Kimi 默认模型、`ask_unknown` 网络策略、`127.0.0.1:4316` 绑定与 `scenario` 演练服务；验证 `/api/health`、`/api/auth/session`、`seats-check`、Playwright 真实登录页与 `/managed-browser-popout`（0 报错）、容器内单实例浏览器自检（`1,122 ms` / `12,444 B` JPEG / 0 残留）以及 4315 与 CrossDesk 全部 6 容器 `RestartCount=0`、最终 `MemAvailable=1599 MiB`，已精确清理临时构建目录与废弃中间标签。
- **进程与临时文件清理**：已核验本地无残留 `chrome-headless-shell` 进程，远端无任何 `axon.r3.verify=20261225`、`axon.r3.realmodel=20261225` 或 `/tmp/axon-r3-upgrade-20261225` 残留资源。

---

## 二、已执行校验命令与真实结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| Shell 语法检查 | `sh -n apps/axon/browser-image/entrypoint.sh && bash -n scripts/release/pack-delivery.sh` | **PASS**（exit 0） |
| 类型检查 + Lint + 边界检查 + 生产构建（修复 8 项缺陷后复跑） | `cd apps/axon && npm run typecheck && npm run lint && npm run build` | **PASS**（0 TS 错误，0 ESLint 错误，仅 2 条既有 `InteractionCard.tsx` warning；依赖边界通过；Vite 构建完成 `3.66 s`） |
| 核心 Vitest 回归（修复 8 项缺陷后在标准 macOS `TMPDIR` 复跑，含新增回归断言） | `cd apps/axon && TMPDIR=/var/folders/j3/h3z7nmr13593b36tn7dwrp600000gn/T/ npx vitest run tests/execution/managed-browser-docker.test.ts tests/execution/sandbox-network-proxy.test.ts tests/execution/docker.test.ts tests/server/managed-browser-release.test.ts tests/session/managed-browser-lifecycle.test.ts tests/browser-actions.test.ts tests/browser-channel.test.ts tests/browser-files.test.ts tests/browser-navigation.test.ts tests/browser-read.test.ts tests/browser-snapshot.test.ts tests/pi/approval-runtime.test.ts tests/pi/interactions.test.ts tests/pi/lab.test.ts` | **PASS**（14/14 文件通过，164 passed / 3 skipped；含未修改原断言的 `docker.test.ts` 与本地无 Docker 生产桥接冒烟及 V-LINUX 回归断言） |
| 桌面端 Playwright E2E（Mock 回归，含 `DELETE` 与重启重连断言） | `cd apps/axon && npx playwright test tests/e2e/managed-browser.spec.ts` | **PASS**（1/1 通过，`3.4 s`，本地 `chrome-headless-shell` 残留 `0`） |
| Linux Docker 真机后端与并发集成（Suite A/B/C/D + OOM 复测） | 远端隔离容器执行 `research/v-linux/run-linux-backend-verify.ts`（结果见 `raw-backend-verify.json` / `raw-oom-reverify.json`） | **PASS**（Suite A/B/C 复测 / D `N=1,2,4` 全部通过，`N=6` 按安全护栏跳过） |
| Linux Docker 零 Mock 真实桌面前端 E2E（正式 `login` 模式 + SSH 转发） | `research/v-linux/run-real-frontend-e2e.mjs`（结果见 `raw-real-frontend-e2e.json`） | **PASS**（10 项核心断言全通过，0 `pageerror`） |
| Linux 隔离 netns `tc netem` 三档弱网实测 | 隔离 `--cap-add=NET_ADMIN` 容器运行 `research/v-linux/run-netem-client.mjs`（结果见 `raw-netem.json`） | **PASS**（基线 / 10 Mbps / 3 Mbps 全部通过） |
| Linux 独立浏览器镜像离线导出导入与真实 `deploy-preflight.ts` | `docker save \| gzip -1` + `docker load` + `deploy-preflight.ts` 四场景（结果见 `raw-offline-preflight.json`） | **PASS**（4/4 场景符合预期） |
| Bug #12/#13 修复后静态检查与核心回归 | `cd apps/axon && npm run typecheck && npm run lint && TMPDIR=/var/folders/... npx vitest run tests/execution/sandbox-network-proxy.test.ts tests/execution/managed-browser-docker.test.ts tests/pi/approval-runtime.test.ts tests/pi/interactions.test.ts tests/session/managed-browser-lifecycle.test.ts` | **PASS**（0 TS/ESLint 错误；5/5 文件通过，71 passed / 2 skipped） |
| 线上 4316 正式升级与上线后验收 | `deploy.sh upgrade` 至 `axon:0.4.0-alpha.3-r3-20261225-3` + `seats-check` + Playwright `http://127.0.0.1:4316/` + 容器内单实例浏览器自检（结果见 `research/upgrade-4316/report.md`） | **PASS**（最终切换停机 9 s，6/6 业务容器 `RestartCount=0`，4316/4315 健康，登录页 0 报错，最终 `MemAvailable=1599 MiB`） |

---

## 三、已知缺口与待物理环境验证清单

> `V-LINUX`（x86_64 真机镜像实建、容器加固隔离、DooD 编排、零 mock 前端 E2E、Linux cgroup 并发与 OOM、隔离 netns `tc netem`、独立浏览器镜像离线导包与真实 `deploy-preflight.ts`）已完成部分实测。四实例最低可用内存 483 MiB，低于 512 MiB 要求，六实例未测。原脚本按每实例 180 MiB 估算，稳态采样越线未计失败，原始 JSON 中的 `safeMaxN=4` 不成立。已测满足余量的最高档为 2。详见 [`research/v-linux/report.md`](./research/v-linux/report.md)。以下项因现场条件/范围限制**尚未完成物理实测**，仍保留为上线前门禁：

1. **V-SITE（真实内网业务站与 Headless Shell 兼容性门禁）**
   - 覆盖真实业务系统的 SSO/OAuth 跳转、Cookie/LocalStorage 持久态、复杂表单、多层跨域 `<iframe>`、Canvas/WebGL 地图与内联 PDF 预览降级提示（本轮严格仅访问离线测试夹具，未接触真实业务系统）。
   - 核验是否触发“引入 Full Chromium 兜底运行时”的决策门禁（当前坚持单运行时 Headless Shell，无实测证据不默认引入双运行时）。

2. **V-IME（多桌面平台真实操作系统输入法实测）**
   - 桌面 E2E 仅验证了合成 `CompositionEvent` 路径，未覆盖真实 OS 级 IME。
   - 需在 macOS 拼音、Windows 微软拼音/搜狗、Linux IBus/Fcitx 桌面 Chrome/Edge 下实测隐藏 `imeProxy` 的候选词上屏、退格、回车、复制粘贴、中英切换及独立窗口焦点切换。

3. **V-OFFLINE-FULL（全量 4 镜像打包、断网机 `deploy.sh` 与 `linux/arm64` 实建）**
   - 独立浏览器镜像 `save/gzip/load` 与真实 `deploy-preflight.ts` 已在 x86_64 Linux 实测通过；为保护共享测试机磁盘与既有线上部署，未运行全量 4 镜像 `scripts/release/pack-delivery.sh --with-browser` 与宿主机 `deploy.sh` 气隙导入。
   - 目标若包含 `linux/arm64` 部署节点，还需在 arm64 Linux 环境实建并验收 arm64 镜像。
