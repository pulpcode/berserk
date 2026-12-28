# Axon 浏览器 R3 · 复用 4316 真实模型端到端测试报告

> 仓库中的报告与配套 JSON 已对主机标识、部署根目录与测试实例相关 ID 做脱敏处理。实测指标保持原值。

- **验证时间**：2026-12-25 10:40 – 11:15（+08:00）
- **目标测试主机**：`ubuntu@192.0.2.10`（`test-host`，Ubuntu 22.04，`Linux 5.15.0-106-generic x86_64`，4 vCPU，`3399 MiB` RAM / `0 Swap`）
- **4316 原实例实测与隔离补测区分**：
  - **4316 原实例（只读核查，未测试原实例对话）**：`axon4316-axon-1` 运行镜像 `axon:0.4.0-alpha.3-4680c246`，容器内无 R3 代码（`NO_R3_IN_4316`），且启用了正式登录 `LAB_AUTH_MODE=login`。按协调者明确指示，**未索取业务席位口令，跳过 4316 原实例普通聊天，也未重启、修改或覆盖 4316/4315**。
  - **同机隔离 R3 测试实例（本次全部真实模型 R3 端到端实测位置）**：使用当前 `codex/axon-browser-v1` 未提交 R3 实现，在专属目录 `/tmp/axon-r3-realmodel-20261225` 与专属标签 `axon.r3.realmodel=20261225` 下启动仅回环绑定 `127.0.0.1:18917`、独立空数据目录的临时 R3 服务实例，**仅受信任的 Axon 服务端容器**以单文件只读挂载方式引用 4316 默认模型配置（`-v <DEPLOY_DIR>/data/model-settings.json:/data/model-settings.json:ro`），全程不复制生产库、不写入原文件、不导出或打印任何明文凭据、不换模型。
- **被测真实模型标识**（与 4316 默认配置一致）：
  - `id`: `redacted-id-01`
  - `platformName`: `Kimi Code` / `provider`: `kimi-coding` / `api`: `anthropic-messages`
  - `model`: `kimi-for-coding` / `displayName`: `Kimi K2.8 Preview`
  - `contextWindow`: `262144` / `maxOutputTokens`: `32768`
- **脱敏原始证据与复跑脚本**：
  - [raw-host-audit.json](./raw-host-audit.json)（BEFORE / AFTER 主机健康、隔离证明与精确清理证据）
  - [raw-round1-real-model-e2e.json](./raw-round1-real-model-e2e.json)（首轮未修复前基线实测，1/3 通过，暴露 Bug #9/#10）
  - [raw-round2-real-model-e2e.json](./raw-round2-real-model-e2e.json)（修复 Bug #9/#10 后二轮复测，2/3 通过，覆盖交互式表单筛选与 3 次真实审批，暴露 Bug #11）
  - [raw-round3-real-model-e2e.json](./raw-round3-real-model-e2e.json)（修复 Bug #11 后三轮复测，**3/3 全通过 + 全部独立执行证据通过**）
  - [water-ops-site.py](./water-ops-site.py)（离线受控水情测试站：运行时随机种子、独立真值文件、HTTP 访问日志）
  - [run-real-model-e2e.mjs](./run-real-model-e2e.mjs)（正式 HTTP + SSE + Interaction API 驱动与独立证据核对脚本）

---

## 一、调用真实模型前的六面隔离门禁核验

在发起任何真实模型请求前，先逐项验证并记录如下硬隔离边界：

| 隔离面 | 实测核验方式与结果 |
| --- | --- |
| 1. 隔离测试身份 | 通过 `access-admin.ts` 在独立 `/data` 创建一次性非管理员业务席位 `realmodel-user / realmodel-seat`（不授予模型管理或管理员权限）；实测 `GET /api/settings/model` -> **`403`**、`GET /api/settings/platforms` -> **`403`**、`GET /api/admin/access` -> `administrator=false` |
| 2. 模型配置只读引用 | 仅 `axon-r3-realmodel-server-20261225` 挂载 `<DEPLOY_DIR>/data/model-settings.json:/data/model-settings.json:ro`（`docker inspect` 确认 `rw=false`）；容器内尝试写打开返回 `OSError errno=30 (EROFS)`；测试驱动容器与浏览器容器均**未挂载**该文件；测试结束后核验原文件 `mtime=2026-11-30 14:33:38` 未发生变化 |
| 3. 关闭本机文件与命令工具 | 设置 `LAB_EXECUTION_ENABLED=false`、`SUBAGENT_MAX_DEPTH=0`、`AXON_EDITION=intel-only`；`GET /api/info` 确认 `files.executionAvailable=false`；Pi 启用 `noTools: 'builtin'`，无 `bash`/`read`/`write`/`edit`/`ls`/`find` 及子代理工具，仅暴露 R3 托管浏览器与最小受控工具 |
| 4. 浏览器与测试页面隔离 | 浏览器容器 `LAB_MANAGED_BROWSER_MAX_TOTAL=1`，`--network=none`、`--read-only`、零宿主机挂载、`--proxy-bypass-list="<-loopback>"`；出口策略仅允许显式私网测试夹具 `172.30.0.2`（需走真实审批流），无法访问 4316/4315、回环端口或公网 |
| 5. 工作区与网络暴露隔离 | 独立临时空 `/tmp/axon-r3-realmodel-20261225/data`（`0700`）；服务端仅绑定 `-p 127.0.0.1:18917:18917`，不对外暴露；未挂载任何 4316 业务数据库或工作区目录 |
| 6. 凭据零泄露检查 | `/api/models` 响应、全部 3 轮 Pi 会话 JSONL、3 份脱敏报告 JSON 及服务端容器日志扫描凭据模式命中数均为 **`0`** |

---

## 二、自然语言测试任务设计（无工具提示、随机真值、禁止预设）

测试站 `water-ops-site.py` 每次重启生成全新随机种子（覆盖批次号、实时入库流量、18 站随机水位与流量、10 条跨 2 页闸门调度随机下泄水量及详情页独有随机复核校验码 `CHK-xxxx`），独立真值写入 `/fixture-meta/water-ops-ground-truth.json`（不经任何 HTTP 路由暴露）。3 个串行自然语言提示仅给出业务目标、测试网址和统计条件，不包含任何工具名称、操作步骤或答案提示：

1. **任务 1（自主打开 + 读取 + 基础核对）**：打开 `/overview`，提取调度批次编号、实时入库总流量、总监测站点数与 4 个流域名称。
2. **任务 2（条件筛选/翻页 + 统计计算）**：访问 `/stations`，找出「流域=汉江流域」且「状态=超警」的全部监测站点，列出编号/站名/实测水位/流量并计算平均实测水位（保留两位小数）与总流量（整数）。
3. **任务 3（跨分页汇总 + 下钻详情页）**：访问 `/dispatch` 全部页面，统计「高」优先级记录条数、计算下泄水量总和（保留一位小数），进入下泄水量最大记录的详情页提取调度单号与复核校验码。

---

## 三、三轮实测结果对比（保留首轮与复测全记录）

| 轮次 | 随机种子 | 代码状态 | 任务 1（总览读取） | 任务 2（筛选/翻页计算） | 任务 3（跨页汇总 + 详情下钻） | 审批次数 | 最低 `MemAvailable` | 综合结果 |
| --- | ---: | --- | --- | --- | --- | ---: | ---: | --- |
| **首轮** | `547161` | 修复前原始 R3 | **PASS**（`7.5 s`，`OPS-1777` / `25398` 全匹配） | **FAIL**（`17.8 s`，先遇 Keep-Alive `Proxy Denied`，后 `browser_click` 翻页返回 `dispatch: unknown` 锁死本轮读取） | **FAIL**（`14.1 s`，`browser_click` 翻页返回 `dispatch: unknown` 锁死本轮读取） | 1（网络会话审批） | `1153 MiB` | **FAIL**（暴露 Bug #9、#10） |
| **二轮** | `765650` | 修复 Bug #9/#10 后 | **PASS**（`11.1 s`，`OPS-9710` / `24650` 全匹配） | **PASS**（`18.3 s`，模型自主调用 `browser_set` 设流域+状态并 `browser_click` 点击「筛选」，命中 `/stations?basin=汉江流域&status=超警`，10/10 精确匹配 `29.90 m / 10323 m³/s`） | **FAIL**（`20.5 s`，成功翻完 2 页并算对 `4` 条、`631.2 万m³` 及最大单号 `DP-202601`；仅因 6 位数字脱敏致详情链接同名，模型尝试 `scope="g1"` 触发 Bug #11 关闭通道未取 `CHK-7385`） | 4（1 次网络 + 3 次表单交互审批） | `1188 MiB` | **2/3 PASS**（暴露 Bug #11） |
| **三轮** | `934892` | 修复 Bug #11 + 台账详情链接改为闸门名 | **PASS**（`8.9 s`，`OPS-2008` / `15008` 全匹配） | **PASS**（`26.6 s`，模型自主连翻 3 页 `page=1->2->3`，精确筛选 4 站并算对平均水位 `30.49 m`、总流量 `8742 m³/s`） | **PASS**（`23.3 s`，翻完 2 页算对 `4` 条、`1007.1 万m³`，点击进入 `/dispatch/DP-202610` 精确提取详情页独有校验码 `CHK-6990`） | 1（网络会话审批；翻页/详情链按 R2 常规规则 `browser.checked` 自动核验放行） | `1198 MiB` | **3/3 PASS + 全部证据 PASS** |

---

## 四、独立执行证据核对（不以模型自述为依据）

以**二轮（验证交互筛选表单 + 3 次真实浏览器动作审批）**与**三轮（3/3 全通过含详情下钻）**的独立多源证据交叉核验：

1. **真实模型与 Token 消耗证据（Pi 原生 JSONL `assistant` 记录）**：
   - 三轮共记录 21 次真实模型调用（全部为 `provider: "kimi-coding"`, `model: "kimi-for-coding"`, `api: "anthropic-messages"`）：
     - 任务 1：`3` 次模型调用，`2` 次工具调用，`input=1,353 / output=231 / cacheRead=14,954`（总 `16,538` tokens），耗时 `8,913 ms`。
     - 任务 2：`10` 次模型调用，`9` 次工具调用，`input=2,762 / output=849 / cacheRead=68,350`（总 `71,961` tokens），耗时 `26,595 ms`。
     - 任务 3：`8` 次模型调用，`7` 次工具调用，`input=2,519 / output=708 / cacheRead=76,988`（总 `80,215` tokens），耗时 `23,255 ms`。
2. **真实工具调用与服务端 HTTP 访问日志一致性**：
   - **二轮任务 2**（筛选表单路径）：Pi JSONL 记录真实依次调用 `browser_open(/stations)` -> `browser_read` -> `browser_snapshot` -> `browser_set(e4, "汉江流域")` [人工审批 `approve`] -> `browser_set(e14, "超警")` [人工审批 `approve`] -> `browser_click(e25 筛选)` [人工审批 `approve`] -> `browser_read`；测试站独立 HTTP 访问日志同步记录 `GET /stations?basin=%E6%B1%89%E6%B1%9F%E6%B5%81%E5%9F%9F&status=%E8%B6%85%E8%AD%A6&q= -> 200`，返回 4 条匹配记录。
   - **三轮完整访问轨迹（7 次真实浏览器页面命中）**：
     - `GET /overview` -> `200`（任务 1 命中 `OPS-2008` / `15008 m³/s` / 18 站 / 4 流域）
     - `GET /stations` -> `GET /stations?...&page=2` -> `GET /stations?...&page=3`（任务 2 经真实 `browser_click(下一页)` 连续翻页，独立真值 4 站 `ST-107/ST-109/ST-110/ST-111`、`30.49 m`、`8742 m³/s` 100% 一致）
     - `GET /dispatch` -> `GET /dispatch?page=2` -> `GET /dispatch/DP-202610`（任务 3 经真实 `browser_click(下一页)` 与 `browser_click(查看葛洲坝冲砂闸详情)` 下钻详情页，独立真值 4 条、`1007.1 万m³`、`DP-202610`、`CHK-6990` 100% 一致）
3. **审批与策略审计证据（`axon.policy.v1` + `axon.interaction.resolved.v1`）**：
   - 首次访问私网测试站 `172.30.0.2:18985` 均正常触发 `network.ask_local` 审批弹窗，经正式 `/api/sessions/:id/interactions/:iid/response` 批准会话级信任后，后续同源请求命中 `session.trust`；
   - 二轮任务 2 中 2 次 `browser_set` 下拉选择与 1 次 `browser_click` 提交按钮均正常触发逐次确认（`allowSessionApproval=false`），响应 `200` 后再派发，零绕过。
4. **单容器与宿主机内存护栏**：
   - 全程 `managedBrowserActiveCount <= 1`，宿主机 `MemAvailable` 最低 `1153 MiB`（首轮）/ `1188 MiB`（二轮）/ `1198 MiB`（三轮），远高于 `512 MiB` 安全底线。

---

## 五、本轮真实模型测试发现并已修复的 3 项生产缺陷（Bug #9 – #11）

1. **Bug #9 · 跨轮次 HTTP/1.1 Keep-Alive 复用已吊销代理令牌导致首跳 `Proxy Denied`**
   - **现象（首轮任务 2）**：任务 1 结束吊销其 `AXON-EXEC` 令牌后，任务 2 首次 `browser_open("/stations")` 页面内容返回 `Proxy Denied: 未关联有效的沙盒命令执行上下文。`。
   - **根因**：`ManagedBrowserManager.rotateProxyExecution` 结束旧令牌时未关闭代理隧道内 Chromium 复用的空闲 Keep-Alive TCP 连接。
   - **修复**：在 `apps/axon/src/execution/managed-browser-docker.ts` 为 `openManagedBrowserProxyTunnel` 新增 `resetConnections()`（向容器桥发送 `FRAME_CLOSE` 并销毁旧 UDS socket），经 `ManagedBrowserAdapter.resetProxyConnections()` 在 `rotateProxyExecution` 吊销旧令牌时主动清理；补充真实 UDS 单元回归测试，二轮/三轮零复现。
2. **Bug #10 · 助手自身同源链接点击/表单提交触发 `framenavigated` 误递增 `controlEpoch` 且未等文档加载完成，导致整轮锁死**
   - **现象（首轮任务 2/3）**：模型调用 `browser_click` 点击「下一页」触发同源整页导航，返回 `unknown / unverified / not_checked · 回执中断，已停止，需人工核对`，随后同轮所有 `browser_read` / `browser_snapshot` 永久失败。
   - **根因**：`ManagedBrowserAdapter` 的 `page.on('framenavigated')` 在助手控制期同源导航时也执行 `this.controlEpoch++`，触发 `runTurnPump` 误判“控制权已变更”并调用 `hook.browserSnapshot.close('stopped')` 退出泵循环；同时调用 `browserActions` 时未传入 Puppeteer 导航跟踪器导致表单提交/链接跳转销毁旧 JS 上下文。
   - **修复**：在 `apps/axon/src/session/managed-browser-adapter.ts` 中限定 `framenavigated` 仅在非助手控制或意外跨来源跳转时递增 `controlEpoch`；接入 Puppeteer 原生同源导航跟踪器 `navTracker` 与抗导航上下文重建的 `dispatch`/`waitForResult` 包装；补充本地真实 Headless Shell 翻页点击回归测试，二轮/三轮翻页与表单提交全部顺畅通过。
3. **Bug #11 · `browser_snapshot` 传入失效 `scope` 抛 `stale_ref` 时错误关闭整轮操作通道**
   - **现象（二轮任务 3）**：模型传入不存在的 `scope: "g1"`，导致后续 `browser_snapshot` 永久报 `网页操作已停止，通道已关闭`。
   - **根因**：`ManagedBrowserAdapter` 未对齐 R2 插件 `extension/control.js:203-204` 的可恢复观察失败处理，直接落入外层 `catch` 关闭了 `browserSnapshot`。
   - **修复**：在 `managed-browser-adapter.ts` 对非操作类 `observer.observe(scope)` 的 `stale_ref` 返回 `'区域引用已失效，请重新观察概览。'` 而不关闭通道；补充本地回归测试。

> **附观察项（R2 既有安全设计）**：R2 的 `extension/snapshot.js:3` 会将 6 位及以上连续数字脱敏为 `…`，因此表单/表格若仅用 6 位纯数字编号区分操作链接（如 `查看 DP-202601 详情`）会被脱敏后判为 `同名待核对`。本轮三轮将测试站详情链接文案改为业务闸门名（如 `查看葛洲坝冲砂闸详情`），未放松 R2 脱敏与防误点规则；后续对接真实业务站时若遇到同类纯编号按钮，可结合 `V-SITE` 评估是否需要补充行上下文提示。

---

## 六、本地回归与远端精确清理证明

- **本地代码回归（修复 Bug #9–#11 后）**：
  - `cd apps/axon && npm run typecheck && npm run lint && npm run build`：**PASS**（0 TS 错误，0 ESLint 错误，依赖边界通过，`vite build` 3.48 s）。
  - 14 组核心 Vitest（标准 macOS `TMPDIR`，含新增 Bug #9/#10/#11 回归断言）：**14/14 文件通过（164 passed / 3 skipped）**。
  - 桌面 Playwright E2E（`managed-browser.spec.ts`）：**1/1 通过（3.6 s）**，本地残留 `chrome-headless-shell` 进程 **`0`**。
- **远端精确清理与线上零影响核验**：
  - 仅按完整容器 ID 精确删除本轮 2 个隔离容器（`93cca7ba9aa6...`、`628585bf0a02...`，浏览器子容器均已由 Axon 自动回收，残留 `0`）、1 个测试网（`axon-r3-realmodel-net-20261225`）、2 个测试镜像（`axon-r3-realmodel-browser:20261225`、`python:3.12.11-slim-bookworm`）与 `/tmp/axon-r3-realmodel-20261225`（未按通配或共享前缀清理）。
  - BEFORE vs AFTER：`MemAvailable` `1606 -> 1583 MiB`，磁盘 `/` `56% -> 56%`，`axon.r3.realmodel=20261225` 残留 `0`，4316 `model-settings.json` `mtime` 未变；全部 6 个线上业务容器维持原启动时间、`RestartCount=0`，`4316/4315 /api/health` 均返回 `{"ok":true}`。

---

## 七、遗留项

1. 线上 4316 原实例仍运行 `axon:0.4.0-alpha.3-4680c246`（无 R3），未做升级或原实例聊天实测；待后续正式发布升级后可在 4316 复核。
2. 既有的上线前现场门禁 `V-SITE`（真实内网业务站兼容性）、`V-IME`（多平台真实系统输入法）、全量 4 镜像打包/气隙 `deploy.sh` 与 `linux/arm64` 实建仍待具备现场条件时完成。
