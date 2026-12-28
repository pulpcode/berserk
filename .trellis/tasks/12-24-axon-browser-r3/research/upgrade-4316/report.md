# 线上 Axon 4316 升级至 R3（托管浏览器）实施与验收报告

> 仓库中的报告与配套 JSON 已对主机标识、部署根目录与测试实例相关 ID 做脱敏处理。实测指标保持原值。

- **实施日期**：2026-12-25（UTC+8）
- **目标服务器**：`ubuntu@192.0.2.10`（`test-host`，Linux `5.15.0-106-generic x86_64`，4 vCPU，`3399 MiB` 内存 / 0 Swap，Docker `26.1.3`）
- **升级目录与项目**：`<DEPLOY_DIR>`（Compose 项目 `axon4316`，服务 `axon4316-axon-1` + `axon4316-scenario-1`）
- **源码来源**：本地 `codex/axon-browser-v1` worktree 当前未提交 R3 源码（基线 HEAD `bbfbec8a`，含 V-LINUX 8 项、4316 真实模型实测 3 项及本次上线暴露的 2 项共 **13 项生产缺陷修复**，未提交 Git、未归档）
- **最终状态**：**已升级并保持正式运行**，4316 与 4315 等全部 6 个业务容器均 `running` 且 `RestartCount=0`，宿主机最终 `MemAvailable=1599 MiB`（升级前 `1592 MiB`）、根分区 `58%`（`17G` 可用）。

---

## 一、访问入口、登录方式与试用说明

| 项目 | 实测配置与说明 |
| --- | --- |
| **服务器监听端口** | `127.0.0.1:4316`（仅本机回环监听，未开放任何新端口；宿主机无对外 4316 反代） |
| **实际可访问 URL** | 通过既有 SSH 端口转发 `ssh -L 4316:127.0.0.1:4316 ubuntu@192.0.2.10` 后，在桌面浏览器访问 **`http://127.0.0.1:4316/`** |
| **登录方式** | 保持原正式登录模式（`LAB_AUTH_MODE=login`），使用既有管理员账号或 6 个业务席位（`控制席`、`导演席`、`情报席`、`总体席`、`筹划席`、`态势席`）与原口令登录；所有既有账号、口令、会话、文件、演练数据源与默认模型 `kimi-for-coding`（Kimi K2.8 Preview）均原样保留 |
| **托管浏览器试用入口** | 登录后进入任意业务会话：1）右栏与态势地图共用标签页，切至 **「托管浏览器」** 标签可手动打开/接管/输入地址/暂停隐私/弹出独立窗口（`/managed-browser-popout`）与收回；2）在聊天框向助手发出访问网页任务，助手将按需调用 `browser_open` 启动同会话单实例浏览器并在需要时弹出网络审批卡片 |
| **网络策略边界提醒（重要）** | 本次严格保留 4316 原网络策略（`LAB_SANDBOX_NETWORK_ENABLED=true`、`LAB_SANDBOX_NETWORK_POLICY=ask_unknown`、`LAB_SANDBOX_ALLOWED_DOMAINS` 为空、`privatePolicy=deny`）。按 PD-1 设计：**助手访问公网域名时会逐域名弹窗审批，批准后可正常访问；人工接管严格受管理员域名白名单约束且不弹逐域名审批，因此在 `ask_unknown` 且未配置 `LAB_SANDBOX_ALLOWED_DOMAINS` 时，人工接管访问公网会被 403 策略拦截**（如需人工接管直接访问指定站点，管理员可按需在 `4316/.env` 配置 `LAB_SANDBOX_ALLOWED_DOMAINS` 后执行 `./deploy.sh restart`） |

---

## 二、部署版本、镜像绑定与托管浏览器配额

### 1. 镜像清单与不可变 `imageId` 绑定

新主镜像内置 `/app/release/.managed-deployment`、`/app/release/product.json`（`0.4.0-alpha.3-r3-20261225-3`）与 Schema v2 `/app/release/sandbox-image.json`，完整锁定 3 个运行时镜像 `imageId`：

| 角色 | 镜像标签 | 不可变 `imageId` | 说明 |
| --- | --- | --- | --- |
| **主服务（当前运行）** | `axon:0.4.0-alpha.3-r3-20261225-3` | `sha256:4b33fd163301af4223aa397450c71a0a3d031281f491f4d3ca441b152fb9dcfe` | 基于 `axon:0.4.0-alpha.3-4680c246` 清洁增量构建（`SOURCE_SHA256=50357eda...`，0 个 AppleDouble 文件，OCI 标签完整可追溯） |
| **托管浏览器（单运行时）** | `axon-browser-runtime:0.4.0-alpha.3-r3-20261225` | `sha256:dfce70550e51cba8531becc4c487a4657710de684506bed1d5f4488c074bf035` | `501.0 MiB`，`Google Chrome for Testing 153.0.8010.12`（Headless Shell r1243），非 root `1000:1000`，`fonts-noto-cjk`，`--proxy-bypass-list="<-loopback>"` |
| **文件执行沙箱（原保留）** | `axon-file-runtime:0.3.0-alpha.1` | `sha256:67400c26776153e941ed0d993e4afb6ff209540277ec43c153b9a862afb055f2` | 保持原绑定不变 |
| **技能扫描器（原保留）** | `axon-skill-scanner:0.3.0-alpha.1` | `sha256:0d36660ca2509d4c926f8cc6b4493631130e84c6621b945befd3be16ffd329e7` | 保持原绑定不变 |
| **旧版回退主镜像（原保留）** | `axon:0.4.0-alpha.3-4680c246` | `sha256:5fa31aba44790582f01a9b3f36f784181ec66878b5c8890871ffad3e907807d9` | 完整保留于宿主机用于秒级回退 |

### 2. 4316 生效托管浏览器配额（非涉密运行态核验）

通过 `docker exec axon4316-axon-1` 读取 `loadServerConfig(managedSandboxReleaseEnv(process.env))` 确认：
- `LAB_MANAGED_BROWSER_ENABLED=true`（仅 4316 开启，4315 未改动）
- `LAB_MANAGED_BROWSER_MAX_PER_USER=1`、`LAB_MANAGED_BROWSER_MAX_TOTAL=1`
- `LAB_MANAGED_BROWSER_MEMORY_MB=512`（`shmMb=128`、`tmpfsMb=256`、`cpus=1.5`、`pidsLimit=256`）
- `LAB_MANAGED_BROWSER_MIN_HOST_AVAIL_MB=1024`（**512 MiB 宿主最低余量 + 512 MiB 新增单容器配额上限**，启动前强制门槛检查）
- `idleMinutes=15`、`maxDownloadBytes=20971520`（20 MiB）、`uid=1000`、`gid=1000`

---

## 三、升级时间线、停机情况与线上实时暴露的两项缺陷修复

本次升级在停机前完成全部镜像构建、预检（`deploy-preflight.ts`）与受限权限配置快照备份；实际执行过程如实记录如下：

1. **停机前准备（0 停机）**：
   - 资源限额构建 `axon-browser-runtime:0.4.0-alpha.3-r3-20261225`（非 root 离线探活通过）与初版应用镜像；
   - 先行保存 `0700`/`0600` 配置与 Compose 快照至 `<DEPLOY_DIR>/backups/pre-r3-config-20261225-152358` 与 `backups/env-before-r3-20261225-152358.bak`；
   - 只读核验 `collaboration.sqlite`（`databaseVersion=24`、`activeJobs=0`、`seats=6`、`accounts=7`）及 `preflight` / `seats-check` 均通过。
2. **首次切换受阻与秒级回退（停机约 47 秒，07:38:18Z–07:39:05Z）**：
   - 原因：macOS 打包未带 `COPYFILE_DISABLE=1`，向镜像 `fixtures/agents/` 混入 `._analyst.md`/`._reviewer.md` 等 762 个 AppleDouble 文件，触发 `roles.ts:62` 严格 UTF-8 校验（`ROLE_CONFIG_INVALID`）拒绝启动。
   - 处置：立即使用 `env-before-r3-20261225-152358.bak` 回退至 `axon:0.4.0-alpha.3-4680c246` 恢复可用性；保持角色严格校验不放松，在本地 `.dockerignore` 补齐 `**/.DS_Store`、`**/._*` 并使用 `COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs --exclude='._*'` 清洁重建新标签 `axon:0.4.0-alpha.3-r3-20261225-2`，实测成品镜像 `._*` 计数 `0` 且在隔离临时数据目录下实际启动 `src/server/main.ts` 验证 `/api/health` 与 `managedBrowser.available=true` 通过。
3. **二次切换与线上试用暴露两项生产缺陷（切换停机 10 秒，08:27:29Z–08:27:39Z）**：
   - `axon:0.4.0-alpha.3-r3-20261225-2` 顺利上线并通过服务内 1 容器托管浏览器自检；随后 `seat-overall` 发起真实网页试用时触发两项真实缺陷：
     - **Bug #12（`apps/axon/src/execution/sandbox-network-proxy.ts`）**：`SandboxEgressProxy` 在 `netServer.on('connection')` 未为客户端 UDS socket 绑定 `error` 监听器，Chromium 在网络审批等待期间提前关闭 `CONNECT` socket 时，`handleConnect` 调用 `clientSocket.end(...)` 抛出未捕获 `Error: write EPIPE`，导致主进程异常退出；因 `axon4316-scenario-1` 采用 `network_mode: service:axon`，主容器单方面重启后与演练容器失联引发重启循环。
     - **Bug #13（`apps/axon/src/session/session-service.ts`、`apps/axon/src/pi/approval-engine.ts`）**：`browser_open` 在 `domcontentloaded` 返回 `toolResult` 时，Chromium 仍在后台触发的子资源网络审批请求仍处于 `pending`，导致 `axon.interaction.resolved.v1 (cancelled)` 晚于 `toolResult` 落盘，违反 `interactionEvidence` 回放契约（使该单条试用会话 `redacted-id-23` 被保护性留存且禁止续跑，原文件完整未改）。
   - 修复与验证：为 `SandboxEgressProxy` 所有入站 UDS socket 立即挂载 `error` 监听并补齐 `writable` 保护，新增 `CONNECT` 中途断连不触发 `EPIPE` 的单元测试；在 `session-service.ts` 为每次 `browser_*` 工具调用建立独立 `AbortController` 与 `inFlight` 集合，于 `afterToolCall`（落盘 `toolResult` 之前）及中止清理时同步取消并 `Promise.allSettled` 排空所有未决子资源网络审批，并在 `approval-engine.ts` 队列内补齐微任务竞态 `check()`；本地 `typecheck`、`lint` 与 5 组核心回归（`71 passed / 2 skipped`）全部通过。
4. **最终切换至 `axon:0.4.0-alpha.3-r3-20261225-3`（停机 9 秒，08:46:17Z–08:46:26Z）**：
   - 清洁重建 `axon:0.4.0-alpha.3-r3-20261225-3`（0 个 AppleDouble，隔离 `main.ts` 启动通过）后，执行 `./deploy.sh upgrade` 联动重建 `axon4316-axon-1` 与 `axon4316-scenario-1`，停机仅 **9 秒**，启动时自动清理上次崩溃残留的孤儿浏览器容器，服务一次性就绪。

---

## 四、备份位置与完整回退方案

所有备份文件均位于 `<DEPLOY_DIR>/backups/`，权限均为 `0600` / `0700`：

| 备份类型 | 宿主机路径 | 大小 / 内容 |
| --- | --- | --- |
| **升级前完整配置与 Compose 快照** | `<DEPLOY_DIR>/backups/pre-r3-config-20261225-152358/` | `.env`、`docker-compose.yml`、`docker-compose.override.yml`、`deploy.sh`、`release-manifest.json`、`config/{seats.json,source.env,auth.env,connector-keys.json}` |
| **升级前 `.env` 单文件备份** | `<DEPLOY_DIR>/backups/env-before-r3-20261225-152358.bak` | `2,358 B`，`AXON_IMAGE=axon:0.4.0-alpha.3-4680c246` |
| **升级前一致性数据备份（R3 前原始基线）** | `<DEPLOY_DIR>/backups/data-20261225-153820.tar.gz` | `663,615 B`（停服打包，含 `data/`、`config/auth.env`、`config/connector-keys.json`） |
| **二次切换一致性备份** | `<DEPLOY_DIR>/backups/data-20261225-162732.tar.gz` | `663,771 B`（114 项，含 SQLite、`model-settings.json` 及双密钥） |
| **最终切换前一致性备份** | `<DEPLOY_DIR>/backups/data-20261225-164619.tar.gz` | `670,873 B`（停服打包） |

### 一键回退至升级前版本（`axon:0.4.0-alpha.3-4680c246`）

若需仅回退程序版本（保留升级后新产生的会话与数据）：
```bash
cd <DEPLOY_DIR>
cp -p backups/env-before-r3-20261225-152358.bak .env
chmod 0600 .env
./deploy.sh start
```
若需连同数据与密钥完整回退至升级前基线：
```bash
cd <DEPLOY_DIR>
./deploy.sh restore backups/data-20261225-153820.tar.gz
cp -p backups/env-before-r3-20261225-152358.bak .env
chmod 0600 .env
./deploy.sh start
```

---

## 五、升级后健康检查与验证矩阵（区分实测与未测）

### 已实测通过项
1. **服务与容器状态**：`axon4316-axon-1`、`axon4316-scenario-1` 均 `running`、`RestartCount=0`，镜像为 `axon:0.4.0-alpha.3-r3-20261225-3`；宿主机监听端口仅 `127.0.0.1:4316`（无新增端口）；`axon4316-axon-1` 日志输出 `Axon: http://127.0.0.1:4316 · kimi-for-coding · 模型已配置`，`axon4316-scenario-1` 日志正常监听 `127.0.0.1:38372`。
2. **HTTP 接口与权限门禁**：
   - `GET http://127.0.0.1:4316/api/health` -> `200 {"ok":true}`
   - `GET http://127.0.0.1:4316/api/auth/session` -> `200`，`mode: "login"`，6 个业务席位 + 1 个管理员席完整保留
   - `GET http://127.0.0.1:4316/api/info`（未登录）-> `401`；伪造非 `127.0.0.1:4316` Host（如 `127.0.0.1:14316`）-> `403`（原 Origin/Host 防护 intact）
   - `GET http://127.0.0.1:4316/managed-browser-popout` -> `200`
   - `./deploy.sh seats-check` -> `{"ok": true, "databaseVersion": 24, "issues": []}`
3. **真实桌面前端登录页与独立窗口路由实测**：经 `http://127.0.0.1:4316/` 使用 Playwright 真实 Chromium 加载最新 R3 前端构建产物（`/assets/index-B2QYn42g.js`），页面标题 `Axon · 对话工作台`，6 个业务席位与管理员席全部渲染正常，`/managed-browser-popout` 正常呈现未登录门禁，全程 `0` console error / `0` pageerror。
4. **线上容器内托管浏览器单实例自检（安全无数据侵入）**：在运行中的 `axon4316-axon-1` 内以独立临时 `dataDir` 与唯一 `instanceId` 启动 1 个 `axon-browser-runtime:0.4.0-alpha.3-r3-20261225` 容器，验证 `ManagedBrowserDockerService.initialize()` 就绪、`HeadlessChrome/153.0.8010.12` 在 `1,122 ms` 内拉起、中文页面标题 `4316-R3-自检` 与真实 CDP JPEG 截图（`12,444` 字节）正常，宿主机 `MemAvailable` 从 `1,417 MiB` 变为 `1,312 MiB` 并在销毁后恢复至 `1,395 MiB`，自检容器 `handle.stop()` 零残留回收。
5. **同机其他业务与清理核验**：`axon-jc-330a582104f43e87-axon-1`（`http://127.0.0.1:4315/api/health={"ok":true}`）、`axon-jc-330a582104f43e87-scenario-1`、`crossdesk_server`、`crossdesk_coturn` 全部保持 `running` 且 `RestartCount=0`；临时目录 `/tmp/axon-r3-upgrade-20261225` 与本次废弃中间标签 `axon:0.4.0-alpha.3-r3-20261225`、`axon:0.4.0-alpha.3-r3-20261225-2` 已精确清理，未做任何宽泛清理。

### 未实测项与边界说明
1. **4316 登录后在线交互与真实模型端到端冒烟（本轮未代测）**：严格遵守不重置口令、不冒用业务席位、不绕过认证原则，本次未在 4316 正式账号内登录发起真实 Kimi 网页对话或点击托管浏览器标签（同源码隔离实例复用 4316 `Kimi K2.8 Preview` 模型的 3/3 真实浏览器闭环实测见 [`../real-model-4316/report.md`](../real-model-4316/report.md)）。请用户直接使用已有席位账号登录 `http://127.0.0.1:4316/` 开启新会话进行真实试用；此前因 Bug #12/#13 中断的单条旧试用会话 `redacted-id-23` 按安全策略保持原文件不续跑，新建会话即可正常使用。
2. **线上真实业务站兼容性（V-SITE）与多桌面系统真实 IME（V-IME）**：仍由用户实际试用阶段持续验证。
