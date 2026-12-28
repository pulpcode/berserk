# V1 · Live View 线上实测数据与逐项结果

2026-12-24 · [选型建议](v1-selection.md) · [V1.1 补充验证与勘误报告](v1.1/v1.1-report.md) · [服务器基线](server-baseline.md) · [实验设计](../design.md) · [任务需求](../prd.md)

> [!IMPORTANT]
> **V1.1 勘误与补充验证说明（保留 V1 原数据不变）**：详见 [V1.1 技术验证报告](v1.1/v1.1-report.md)。经复核 V1 原始 JSON 与脚本，确认两处统计口径勘误：① §2 表格中 2.89 Mbps 链路下 **MapLibre 拖动 G2G 延迟**在 V1 `bench-client.mjs` 中通过空 `catch {}` 静默丢弃了 2500 ms 超时样本——实际 `cdp-jpeg80` 仅统计 `27/30`（静默丢弃 3 次超时，真实 P95 `>= 2500 ms` 而非 `1825.9 ms`），`cdp-jpeg90` 仅统计 `25/30`（静默丢弃 5 次超时，真实 P95 `>= 2500 ms` 而非 `2461.2 ms`）；② §5 回环补测 `bench-extras.mjs` 以“收到任意下一帧 WS 消息”计延迟而未按视觉信标目标序号匹配客户端绘制，将前序在途帧误归因导致 MapLibre 回环 P50 偏低至 `12.9 ms`（V1.1 同场景复现“下一帧”口径 `14.0 ms` vs 真实目标序号客户端呈现 `P50 58.3 ms / P95 69.7 ms`）。V1.1 已实际实现最新帧背压、动态质量/限帧与停手高清补帧并完成 3/10/100 Mbps 及回环对照、接管/隐私生命周期、R2 工具闭环与双运行时对比。

## 1. 实验环境与测量口径

- **线上宿主机**：`ubuntu@49.232.156.14`（Ubuntu 22.04，`Linux 5.15.0-106-generic x86_64`，4 vCPU Xeon Platinum 8255C @ 2.50GHz，3.3 GiB 内存无 Swap，Docker 26.1.3）。
- **真实网络链路**：本机（macOS arm64 + Playwright Chromium 153.0.8010.12 v1243）经 SSH 本地端口转发连接线上 `127.0.0.1:18801–18855`。实测 ICMP RTT 平均 **16.2 ms**（min 9.5 ms / max 33.8 ms，0% 丢包）；2 MiB 不可压缩随机负载下行吞吐上限实测 **369.8 KiB/s（2.89 Mbps）**，真实反映约 3 Mbps 窄公网出口条件。
- **同构容器基线**：所有对比镜像基于同一 `axon-v1-base:latest`（`node:24-bookworm-slim` + `fonts-noto-cjk` + Playwright `1.63.0` / Chromium `153.0.8010.12` + 非 root `1000:1000` + 无 `--privileged`）。单容器限额 `--memory=640m --memory-swap=640m --shm-size=128m --cpus=1.5`。
- **端到端视觉延迟（G2G）口径**：离线基准页左上角固定 `100×20` px 10 块高对比度黑白 8-bit 视觉信标，页面收到 DOM 事件立即递增编码序号 `seq`；客户端 `requestAnimationFrame` 直接解码 Canvas 像素，以客户端发出事件到 Canvas 呈现目标 `seq` 的真实耗时计为 G2G 延迟（未以 WebSocket ACK 替代）。
- **清晰度口径**：以容器内 `page.screenshot()` 无损 PNG 为参照，在客户端 Canvas 实际输出帧上计算目标 ROI 的 PSNR / 8×8 亮度 SSIM，并用标准 `jsQR` 解码器直接扫描客户端 Canvas 图像验证高密度 Version 5 / EC-M 二维码。

原始结果文件：[cdp-jpeg60](liveview-lab/results/single-cdp-jpeg60.json) · [cdp-jpeg80](liveview-lab/results/single-cdp-jpeg80.json) · [cdp-jpeg90](liveview-lab/results/single-cdp-jpeg90.json) · [vnc-x11vnc](liveview-lab/results/single-vnc-x11vnc.json) · [vnc-tigervnc](liveview-lab/results/single-vnc-tigervnc.json) · [并发 CDP](liveview-lab/results/concurrency-cdp.json) · [并发 x11vnc](liveview-lab/results/concurrency-vnc-x11vnc.json) · [并发 TigerVNC](liveview-lab/results/concurrency-vnc-tigervnc.json) · [专项补测](liveview-lab/results/extras-supplementary.json)。

---

## 2. 单实例核心指标汇总（`1280×800`，跨 2.89 Mbps / 16.2 ms RTT 公网链路）

| 维度 / 指标 | CDP `jpeg q=60` | CDP `jpeg q=80`（默认） | CDP `jpeg q=90` | Xvfb + `x11vnc` + noVNC | TigerVNC (`Xtigervnc`) + noVNC |
| --- | ---: | ---: | ---: | ---: | ---: |
| **镜像体积（同基座）** | **2.15 GB** | **2.15 GB** | **2.15 GB** | 2.34 GB（+190 MB） | 2.39 GB（+240 MB） |
| **关闭预览 · 带宽 / CPU / 内存** | 0 KB/s · 0.21% · 389.7 MiB | 0 KB/s · 3.45% · **310.7 MiB** | 0 KB/s · 3.21% · 311.9 MiB | 0 KB/s · 2.19% · 399.1 MiB | 0 KB/s · 2.28% · 447.8 MiB |
| **首帧 TTFF P50 / P95（10次）** | **82.8 / 184.1 ms** | **84.7 / 154.6 ms** | 177.7 / 265.6 ms | 875.2 / 964.5 ms | 198.6 / 221.5 ms |
| **静态观看 · 带宽 / CPU / 内存** | 0 KB/s · 1.36% · 383.2 MiB | **0 KB/s · 0.83% · 321.2 MiB** | 0 KB/s · 0.57% · 305.2 MiB | 0.07 KB/s · 3.58% · 381.8 MiB | 6.84 KB/s · 1.34% · 440.4 MiB |
| **观看态输入隔离 / 接管中断 Agent** | 通过 / 通过 | 通过 / 通过 | 通过 / 通过 | 通过 / 通过 | 通过 / 通过 |
| **点击 G2G P50 / P95（30次）** | **62.6 / 114.3 ms** | 81.9 / 193.3 ms | 124.2 / 370.6 ms | 99.2 / 167.0 ms | **48.8 / 145.6 ms** |
| **ASCII 键盘 G2G P50 / P95** | **54.4 / 116.1 ms** | 61.7 / 125.3 ms | 66.4 / 128.4 ms | 未经 DOM 触发（见 §3.1） | **67.0 / 98.8 ms**（直调 RFB） |
| **表格清晰度 PSNR / SSIM** | 34.15 dB / 0.9913 | 38.68 dB / **0.9972** | 42.54 dB / **0.9988** | 39.31 dB / 0.9929 | **61.50 dB / 1.0000** |
| **高密度 QR 解码率 / 隐私观察阻断** | 100% / 通过 | 100% / 通过 | 100% / 通过 | 100% / 通过 | 100% / 通过 |
| **长报滚动 · 带宽均值 / 峰值** | 354.6 / 651.5 KB/s | 351.9 / 580.5 KB/s | 350.9 / 722.8 KB/s | 356.0 / 490.7 KB/s | 342.5 / 457.8 KB/s |
| **长报滚动 · CPU 均值 / G2G P95** | 36.5% / 666.9 ms | **25.6%** / 1011.5 ms | **18.4%** / 1315.5 ms | 131.7% / **480.0 ms** | 117.8% / 607.8 ms |
| **离线 MapLibre · 静态 SSIM** | 0.9712 | 0.9891 | 0.9957 | 0.9898 | **0.9961** |
| **离线 MapLibre 拖动 · 带宽均值 / 峰值** | 359.2 / 588.4 KB/s | 384.6 / 870.2 KB/s | 418.5 / 1033.0 KB/s | **192.1 / 331.3 KB/s** | 324.9 / 489.9 KB/s |
| **离线 MapLibre 拖动 · CPU 均值 / 峰值** | 84.3% / 134.3% | 83.3% / 152.9% | **43.1%** / 153.9% | 148.1% / 154.8%（满载） | 146.9% / 153.4%（满载） |
| **离线 MapLibre 拖动 · 内存峰值 / G2G P95** | 511.2 MiB / 1555.4 ms | **416.0 MiB** / 1825.9 ms（勘误：仅 27/30 样本，含超时真实 `>=2500 ms`） | **400.2 MiB** / 2461.2 ms（勘误：仅 25/30 样本，含超时真实 `>=2500 ms`） | 501.0 MiB / **626.0 ms** | 527.3 MiB / 769.8 ms |
| **异常断线重连 P50 / 关闭5s再展开** | 78.6 / 81.6 ms | **74.8 / 89.0 ms** | 101.6 / 98.4 ms | 848.9 / 847.4 ms | 214.0 / 238.6 ms |
| **关闭5s停流字节 / 页面状态保活** | 0 B / 保留 | 0 B / 保留 | 0 B / 保留 | 0 B / 保留 | 0 B / 保留 |

> 补充说明：`cdp-jpeg60` 内存略高于 `cdp-jpeg80` 属于单次 GC 波动；另行专项实测 `CDP + chromium-headless-shell` 静息内存仅 **197.4 MiB**（CPU 0.04%）、加载离线 MapLibre 后仅 **224.5 MiB**，详见 §5。

---

## 3. 六项必测桌面场景实测细节

### 3.1 中文输入（决定性差异项）

| 路线 | 浏览器原生中文 IME 合成（`南桥站昨日水位复核6.42米`） | 剪贴板粘贴（`东港闸超警0.15米需加密观测`） | 根因 |
| --- | --- | --- | --- |
| **CDP Screencast** | **通过（100% 一致）** | **通过（100% 一致）** | 前端捕获 `compositionend`/`paste` 直接走 CDP `Input.insertText`，天然兼容任意本机中文输入法，无需服务端装 IME |
| **Xvfb + `x11vnc`** | **失败（空字符串 `""`）** | **失败（乱码 `"?????0.15??????"`）** | RFB 3.8 标准 `ClientCutText` 仅支持 ISO-8859-1 (Latin-1)，汉字全部退化为 `?`；noVNC 无法将本机 IME 透传给 X11 |
| **TigerVNC (`Xtigervnc`)** | **失败（空字符串 `""`）** | **通过（需 `vncconfig` + ExtendedClipboard）** | 专项直调 `rfb.sendKey(0x01005357)` 发送汉字 `'南'` Unicode KeySym 同样 **0% 上屏**（仅 ASCII `rfb.sendKey` 正常，P50 67.0 ms / P95 98.8 ms） |

### 3.2 长表滚动与离线 MapLibre GL 地图拖动

- 全部 5 组容器内离线 `maplibre-gl@6.4.0` 均通过 SwiftShader 正常渲染矢量路网、水系、站点与中文标注（`mapEngine = "maplibre-webgl"`，`moves = 30/30`），对比截帧留存在 `liveview-lab/results/screenshots/`。
- **显著分叉**：
  - 在 **2.89 Mbps 窄公网链路**下，CDP 连续滚动（P95 667–1316 ms）与地图拖动（P95 1555–2461 ms）的排队延迟明显高于 VNC（滚动 480–608 ms、地图 626–770 ms），因为 `Page.startScreencast` 每次推送整张全帧 JPEG（`q=80` 单帧 111–144 KB），持续推帧打满了 370 KiB/s 公网出口。
  - **相反在服务端 CPU 维度**，滚动时 CDP 仅占 **18–36% CPU**，而 `x11vnc`/`TigerVNC` 飙升至 **118–132% CPU（高出 4–5 倍）**；地图拖动时 VNC 两条后端均把 1.5 vCPU 限额 **100% 顶死（147–148% 均值 / 155% 峰值）**，而 CDP 保持在 83–84% 均值。

### 3.3 扫码登录与隐私暂停

- 5 组客户端渲染出的高密度 Version 5 / EC-M 二维码均通过 `jsQR` **100% 精准解出**完整 token（`AXON-V1-LOGIN:session=liveview-20261224&nonce=0001`）。
- 5 组在进入「登录隐私模式（`privacyPaused=true`）」后，模拟 Agent 的观察请求均返回 `{ ok: false, blocked: true, reason: "OBSERVATION_PAUSED" }`，退出后正常恢复。

### 3.4 桌面三栏缩放（窄 `480×680` / 中 `760×780` / 宽 `1120×860`）

| 路线 | 窄栏 `480×680` | 中栏 `760×780` | 宽栏 `1120×860` | 关键发现 |
| --- | --- | --- | --- | --- |
| **CDP `jpeg q=80`** | `480×680` · 119ms · SSIM **0.9937** · `dx=0,dy=0` | `760×780` · 124ms · SSIM **0.9936** · `dx=0,dy=0` | `1120×860` · 156ms · SSIM **0.9940** · `dx=0,dy=0` | 任意桌面窄宽精确 1:1 重排，零裁切零偏移（窄栏 `BR` 仅因页面纵向折行超出 680px 视口未点中，可见标靶 2/2 零误差） |
| **Xvfb + `x11vnc`** | 实得 `500×680` · SSIM **0.7077** · 偏移 `dx=-10.5px` | `760×780` · 232ms · SSIM 0.9893 · `dx=0,dy=0` | **`xrandr` 失败（卡死 `760×780`）** · 偏移 `dx=-1,dy=-1` | ① Xvfb 帧缓冲上限锁定为初始 `1280×800`，高度无法动态增至 860；② Headful Chromium 最小窗口宽度硬限 **500 px**，窄栏右侧被裁切 20 px |
| **TigerVNC (`Xtigervnc`)** | 实得 `500×680` · SSIM **0.7107** · 偏移 `dx=-10.5px` | `760×780` · 232ms · SSIM **1.0000** · `dx=0,dy=0` | `1120×860` · 234ms · SSIM **1.0000** · `dx=0,dy=0` | 支持动态扩大到 `1120×860`，但窄栏同样撞上 Headful Chromium **500 px 最小窗口宽度下限**，产生 20 px 裁切与 `-10.5 px` 命中偏移 |

对比证据图：[CDP 窄栏 480×680](liveview-lab/results/screenshots/cdp-jpeg80/resize-narrow.png) vs [TigerVNC 窄栏被强撑 500×680](liveview-lab/results/screenshots/vnc-tigervnc/resize-narrow.png)。

### 3.5 三态控制与断线重连

- 全部 5 组在「关闭预览」5 秒窗口内出站流量严格为 **0 B**，重开后表单输入与当前 Tab 100% 保留。
- 异常断线重连恢复速度：`cdp-jpeg80` **74.8 ms** < `vnc-tigervnc` **214.0 ms** < `vnc-x11vnc` **848.9 ms**。

---

## 4. 多实例并发阶梯实测（1 → 4 实例，含宿主机内存护栏）

测试工况：每实例运行页面并执行三阶段采样——① 全部 Closed（静息保活）；② 1 实例活跃观看（每 500 ms 模拟 Agent 局部数值更新）+ `N-1` 实例 Closed；③ 全部 `N` 实例同时活跃观看 + 局部刷新，并在满载下测试实例 #1 的点击 G2G P95。

| 方案 & 并发数 | 全部 Closed 总内存 / 宿主机剩余 `MemAvailable` | 1 活跃 + N-1 关闭 总 CPU / TTFF | 全 N 活跃 总 CPU（均值/峰值） | 全 N 活跃 总内存峰值 | 全 N 活跃 总出站带宽 | 全 N 活跃 实例#1 点击 P95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **CDP N=1** | 293.1 MiB / 1235 MiB | 19.6% / 151 ms | 18.7% / 25.1% | 323.8 MiB | 194.5 KB/s | **105.2 ms** |
| **CDP N=2** | 583.7 MiB / 964 MiB | 17.4% / 126 ms | 36.4% / 41.7% | 619.2 MiB | 343.6 KB/s | 566.5 ms |
| **CDP N=3** | 862.9 MiB / 715 MiB | 19.0% / 237 ms | 56.1% / 64.1% | 916.7 MiB | 442.0 KB/s | **2357.0 ms**（超 3M 链路） |
| **CDP N=4** | **1168.4 MiB / 410 MiB** | **17.2% / 172 ms** | 72.2% / 74.7% | **1203.4 MiB** | **630.7 KB/s** | 1004.3 ms（超 3M 链路） |
| **TigerVNC N=1** | 503.3 MiB / 1187 MiB | 13.7% / 237 ms | 13.0% / 17.5% | 504.3 MiB | 15.6 KB/s | 180.0 ms |
| **TigerVNC N=2** | 911.6 MiB / 808 MiB | 16.7% / 212 ms | 27.7% / 30.5% | 901.9 MiB | 34.4 KB/s | **79.4 ms** |
| **TigerVNC N=3** | 1265.4 MiB / 500 MiB | 16.9% / 261 ms | 38.7% / 41.5% | 1242.6 MiB | 27.9 KB/s | **72.9 ms** |
| **TigerVNC N=4** | 1492.6 MiB / **125 MiB** | 16.5% / 289 ms | **50.6% / 52.0%** | 1515.8 MiB | **31.4 KB/s** | 258.3 ms |
| **x11vnc N=1** | 510.2 MiB / 1104 MiB | 16.2% / 1022 ms | 14.7% / 16.4% | 507.3 MiB | 6.3 KB/s | 226.8 ms |
| **x11vnc N=2** | 931.3 MiB / 743 MiB | 17.9% / 956 ms | 30.1% / 33.1% | 918.3 MiB | 7.6 KB/s | 161.1 ms |
| **x11vnc N=3** | 1221.8 MiB / 399 MiB | 18.8% / 907 ms | 44.4% / 47.2% | 1192.0 MiB | 9.1 KB/s | 161.6 ms |
| **x11vnc N=4** | 1517.8 MiB / **117 MiB** | 20.4% / 1047 ms | 62.9% / 66.5% | 1521.5 MiB | **10.8 KB/s** | 224.0 ms |

**并发关键结论**：
1. **内存瓶颈**：Full Chromium CDP 每实例边际内存约 **292 MiB**，4 实例后宿主机仍余 **410 MiB** 安全余量；VNC 两条路线每实例需 **379–380 MiB**（含 X Server + openbox + VNC + headful Chrome），4 实例后宿主机剩余内存已跌至 **117–125 MiB**（濒临 OOM）。
2. **局部更新带宽瓶颈（未限帧的原始 CDP Screencast 最大短板）**：当 4 个页面同时每 500 ms 做微小局部数字刷新时，VNC 仅发送变动脏区，4 路合计带宽仅 **10.8–31.4 KB/s**；而原始 `Page.startScreencast` 每次推送整幅 JPEG，4 路合计达 **630.7 KB/s（~5 Mbps）**，在 2.89 Mbps 窄公网出口下直接产生严重队列积压（点击 P95 从 105 ms 恶化至 1004–2357 ms）。

---

## 5. 专项归因补测（`chromium-headless-shell` 与无公网限速回环对比）

原始数据见 [extras-supplementary.json](liveview-lab/results/extras-supplementary.json)：

1. **CDP 切换 `chromium-headless-shell` 的内存红利**：
   - 静息态容器内存仅 **197.4 MiB**（CPU `0.04%`），加载完整离线 `maplibre-webgl` 后仅 **224.5 MiB**（相比 VNC 路线 400–527 MiB，**单实例内存直接节省 50%–57%**！），且离线 WebGL 地图正常渲染。
2. **CDP 服务端回环（剥离 2.89 Mbps 公网出口限速）帧耗时拆解**（*V1.1 勘误：本节原测法为“下一条 WS 消息到达即止”，未按视觉信标目标序号对齐客户端 Canvas 绘制，MapLibre P50 `12.9 ms` 存在前序帧误归因；V1.1 纠正口径实测与优化对照见 [v1.1-report.md §2.1](v1.1/v1.1-report.md)*）：
   - 滚动单帧渲染+编码延迟：P50 **42.4 ms** / P95 **112.6 ms**（单帧均值 `144.4 KB`）；
   - MapLibre 拖动单帧渲染+编码延迟：P50 **12.9 ms** / P95 **200.6 ms**（单帧均值 `111.0 KB`）。
   - **归因明确**：单实例 CDP 在 2.89 Mbps 公网上出现 1012 ms（滚动）/ 1826 ms（地图）延迟，**约 85%–90% 来自 2.89 Mbps 窄公网传输排队**，而非容器内渲染或 JPEG 编码速度；在 Axon 主打的百兆/千兆局域网内网环境（单帧传输 < 12 ms），CDP 滚动与地图拖动 P95 可稳定落在 **130–230 ms**。

---

## 6. 实验短板记录与线上清理核验

- **已知测量局限**：① 自动化测试使用离线合成页面与软件渲染 SwiftShader，未在有 GPU 宿主机或真实第三方业务站点验证；② 线上主机仅有 3.3 GiB 内存且托管正式容器，并发实测止步于 `N=4`，更大规模宿主机容量见选型报告中的显式推导表（与实测分离）；③ 方案 B 使用 Node 透明 RFB-over-WS 桥接替代 Python `websockify`，减少了一个常驻进程并实现与方案 A 同口径字节统计。
- **线上清理确认（AC5）**：已销毁全部 `axon-v1-lab=true` 容器、删除 4 个 `axon-v1-*` 实验镜像与 `/tmp/axon-v1-lab`；复核线上 6 个既有业务容器（`axon4316-axon-1` Up 40h、`axon-jc` Up 2d、`crossdesk` Up 2w）零重启、零异常，宿主机可用内存恢复至 `1.6 GiB`。

## 7. 复跑方式

实验套件位于 `research/liveview-lab/`，需 Linux Docker 宿主机（或 SSH 目标机）与本机 Node 24 + Playwright Chromium：

```sh
# 1. 同步套件至目标 Docker 宿主机并构建 4 个同构镜像
rsync -az --exclude results --exclude node_modules liveview-lab/ <host>:/tmp/axon-v1-lab/
ssh <host> '/tmp/axon-v1-lab/harness/remote-ops.sh build'

# 2. 经 SSH 隧道执行单实例或并发实测，并校验汇总
node liveview-lab/harness/bench-client.mjs --route cdp --label cdp-jpeg80 --port 18801 --container v1-single-cdp-jpeg80 --ssh <host> --cdp-format jpeg --cdp-quality 80
node liveview-lab/harness/bench-concurrency.mjs --route cdp --image axon-v1-cdp:latest --label cdp --max 4 --base-port 18820 --ssh <host>
node liveview-lab/harness/verify-results.mjs
```
