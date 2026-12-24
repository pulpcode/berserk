# V1 技术设计 · Live View 对比实验方案

关联文档：[prd.md](prd.md) · [implement.md](implement.md) · [线上服务器基线](research/server-baseline.md)

## 1. 同构实验架构与防偏差控制

为了保证「同一桌面视口、同一页面、同一容器基线、同一网络 RTT」下的公平对比，两条路线共享同一基础操作系统、同一 Chromium 主版本、同一中文字体集、同一非 root 运行身份（`uid/gid 1000`）和同一离线测试站点，仅在画面采集与输入转发层分叉。

```text
本机 macOS（Playwright 驱动端 + 桌面观测浏览器）
        │
        │  SSH 本地端口转发（真实公网 RTT ~16ms，零公网端口暴露）
        ▼
线上服务器 ubuntu@49.232.156.14 (127.0.0.1:18800-18899)
  ├── 离线测试页服务容器（或内嵌于容器回环静态页：水情表 / 长报 / 离线 MapLibre / 扫码登录 / 延迟标靶）
  ├── 方案 A 容器（axon-v1-cdp:latest，non-root 1000:1000）
  │     └── Chromium (headless=new) ── CDP ── Node WS Bridge (Screencast + Input + 状态机)
  └── 方案 B 容器（axon-v1-vnc:latest，non-root 1000:1000）
        ├── 主对照：Xvfb → Chromium (headful) → x11vnc → websockify (RFB over WS)
        └── 补充对照：TigerVNC (Xvnc) → Chromium (headful) → websockify (RFB over WS)
```

### 共同基线固定项

- 基础镜像：`node:24-bookworm-slim`（与仓库根目录 `Dockerfile` 一致）+ `fonts-noto-cjk`（与 `apps/axon/execution-image/Dockerfile` 一致，确保中文渲染完整）。
- 浏览器核心：使用固定版本的 `playwright-core` 安装同版本 Chromium（Debian bookworm Linux x86_64 原生二进制），避免两路线 Chromium 版本差异。
- 默认桌面视口：`1280×800`（DPR=1）；三栏缩放测试档位：`480×680`（窄分屏）、`760×780`（中分屏）、`1120×860`（宽分屏）。
- 单容器默认资源限额：`--memory=640m --memory-swap=640m --shm-size=128m --cpus=1.5 --label axon-v1-lab=true`（非 root `1000:1000`，无 `--privileged`）。

---

## 2. 两条路线的协议与实现细节

### 方案 A：CDP Screencast + WebSocket

- **服务端桥接（Node + `ws` + `playwright-core`）**：
  - 使用 Playwright 启动隔离的 Chromium（`headless: true` / `--disable-dev-shm-usage` 视需要对比），通过 `context.newCDPSession(page)` 建立控制会话。
  - **三态状态机**：
    - `closed`：调用 `Page.stopScreencast()`，断开/停止向客户端推帧；页面保持打开。
    - `watching`：调用 `Page.startScreencast({ format: 'jpeg', quality, maxWidth, maxHeight, everyNthFrame: 1 })`（主测 `jpeg q=80`，补充对照 `jpeg q=90` / `png` 以观测清晰度与带宽权衡），每帧收到 `Page.screencastFrame` 后立即回传 `Page.screencastFrameAck` 并通过二进制 WebSocket 帧推送至前端（帧头携带 8 字节服务端时间戳 + 帧号）。此状态下服务端硬拒绝所有前端发来的输入消息。
    - `takeover`：先调用 `abortAutomation()` 取消后台模拟 Agent 定时操作；开放输入转发（`Input.dispatchMouseEvent`、`Input.dispatchKeyEvent`、`Input.insertText`、滚轮 `mouseWheel`）。当用户开启「登录隐私模式」时置 `modelObservationPaused = true`，阻断一切模拟 Agent 的 `read/snapshot/screenshot` RPC 请求并返回 `OBSERVATION_PAUSED`。
  - **三栏缩放**：前端面板 resize 后发送 `{ type: 'resize', width, height }`（防抖 150ms），服务端调整 `page.setViewportSize({ width, height })` 并重启 Screencast 匹配新尺寸，实现 1:1 像素清晰渲染（同时对照“仅前端 CSS 等比缩放不改远端视口”模式）。
  - **中文输入**：前端监听隐藏/焦点 `<textarea>` 的 `compositionend` 与 `beforeinput`/`paste`，直接发 `{ type: 'insertText', text }`，服务端执行 `Input.insertText`，不依赖任何服务端 IME。
- **前端视图**：独立轻量 HTML/JS 页，使用 `<canvas>` + `createImageBitmap` 零拷贝解码渲染，内置三态切换按钮、隐私模式开关、三栏宽度切换器、吞吐与延迟统计探针。

### 方案 B：Xvfb + noVNC（含 TigerVNC 补充对照）

- **服务端栈**：
  - **主对照（`x11vnc`）**：`Xvfb :99 -screen 0 1280x800x24 -ac +extension RANDR` → 轻量无边框窗口（`chromium --kiosk` 或 `openbox` 全屏单窗，避免额外桌面壳干扰；仍保留 Playwright 经 `--remote-debugging-port=9222` 连接以执行 Agent 自动化与三态控制）→ `x11vnc -display :99 -rfbport 5900 -shared -forever -nopw -localhost -xrandr resize` → `websockify` 提供 WebSocket 入口；再配一个极薄的 Node 控制面（用于三态切换、登录隐私阻断、模拟 Agent 停止、并在 `closed` 态断开/拒绝 VNC WebSocket 以确保真正停流）。
  - **补充对照（`TigerVNC Xvnc`）**：在同一镜像内仅替换显示服务为 `Xvnc :99 -geometry 1280x800 -depth 24 -SecurityTypes None -localhost yes -AcceptSetDesktopSize=1`，直接对接 `websockify` + noVNC，同样走完整指标矩阵。
- **前端视图**：加载官方 `@novnc/novnc` RFB 客户端（绑定真实 WebSocket URL），外层复用与方案 A 相同的控制栏、三态状态机（`closed` 断开 RFB、`watching` 设 `rfb.viewOnly = true`、`takeover` 设 `rfb.viewOnly = false` 并通知控制面停止自动操作）、三栏宽度切换器（对照 `rfb.resizeSession = true` 动态改远端分辨率 vs `rfb.scaleViewport = true` 客户端等比缩放）及同样的吞吐/延迟探针。
- **中文输入验证**：分别测试 noVNC 原生键盘/IME 输入与通过 `rfb.clipboardPasteFrom()` + `Ctrl+V` 粘贴中转的真实表现，如实记录兼容性边界。

---

## 3. 离线自包含测试页套件（6 场景合一）

构建一套无外网依赖的静态测试页（复刻并扩展 [water-ops/index.html](../../../apps/axon/fixtures/water-ops/index.html)），所有页面左上角统一嵌入一个 **`48×16` 像素高对比度 8-bit 视觉信标条**（纯黑 `#000` / 纯白 `#fff` 块编码事件序号 `seq` + 校验位，抗 JPEG/Tight 压缩失真），专用于 Glass-to-Glass 端到端视觉反馈延迟测量：

1. **Tab 1 · 水情表格与中文小字 + 延迟标靶**：12px/14px 密集表格、动态数值刷新按钮、模拟 Agent 周期性点击器（验证接管立即中断）、交互点击标靶区。
2. **Tab 2 · 中文输入实验室**：普通 `<input>`、`<textarea>`、`contenteditable` 富文本区；DOM 每次收到输入立即回显字符码点与长度，并刷新视觉信标 `seq`。
3. **Tab 3 · 长报表滚动**：200 行密集水情巡查记录与固定表头表格，滚动时实时更新可视行号与视觉信标 `seq`。
4. **Tab 4 · 离线 MapLibre GL 交互地图**：直接复用仓库内 `maplibre-gl` 6.4.0 打包到本地静态资源，加载纯离线生成的 GeoJSON 矢量图层（200+ 条精细道路折线、流域多边形、60+ 个带中文标注的监测站点与水闸图标），支持连续鼠标拖拽平移与滚轮缩放，视角每次 `move` 事件更新坐标与视觉信标 `seq`。
5. **Tab 5 · 扫码登录模拟页**：使用标准确定性算法在 Canvas/SVG 生成高密度 **Version 5 QR Code（37×37 模块，含 48 字节登录 token）** 与 30s 倒计时刷新动画 + 密码输入框；配合「登录隐私模式」开关测试 Agent 观察阻断。
6. **Tab 6 · 响应式三栏自适应校验页**：包含固定像素标尺、细边框、小字号文字与跨栏卡片，直观检验三栏宽度缩放后的清晰度与坐标点击命中偏移。

---

## 4. 指标采集口径与公平度量方法

| 指标 | 测量方法（双路线完全一致） |
| --- | --- |
| **TTFF（首帧耗时）** | 客户端点击「展开观看」记 `t0` → Canvas 首次出现非纯黑/有效视觉信标帧记 `t1`，重复 10 次取 P50 / P95 |
| **输入反馈 P95（G2G）** | 客户端在 `t0` 发送点击/按键/滚轮/拖拽指令（附预期下一 `seq`）→ 客户端 `requestAnimationFrame` 持续采样 Canvas 左上角视觉信标，解码到目标 `seq` 记 `t1`，单场景重复 30 次取 P50 / P95 / Max |
| **清晰度（客观 + 主观）** | 在静态文字表格、地图、二维码三页，同时抓取容器内 `page.screenshot()` 无损 PNG 与客户端 Canvas 导出的 PNG，经 Python (`PIL`/`numpy`) 计算全图与关键 ROI 的 **PSNR / SSIM**，并用标准二维码解码器（`jsqr` 或 `opencv/pyzbar`）对客户端 Canvas 截图解码核验 100% 识别率；同时留存并排对比截图 |
| **带宽（KB/s）** | 在客户端与服务端之间的透明 WS 计数代理（或控制面统计）按 1 秒滑动窗口统计真实 WebSocket 入站/出站字节数，分「关闭预览 / 静态观看 10s / 连续滚动 10s / 连续地图拖动 10s」记录均值与峰值 |
| **CPU / 内存** | 在线上宿主机每 1 秒采样 `docker stats --no-stream` + 容器内 `ps -eo pid,rss,pcpu,comm`（获取 Chromium / Xvfb / x11vnc / Xvnc / node 进程拆分），分别在「关闭预览 15s / 静态观看 15s / 连续地图交互 15s」取稳态均值与峰值 |
| **并发与瓶颈** | 阶梯启动 `1, 2, 3, ...` 个同构容器，每次启动前检查 `/proc/meminfo` 的 `MemAvailable`（`< 400 MiB` 立即停止加并发）。分别记录：(1) 全部 Closed 态（后台静息）；(2) 1 活跃 Watching + N-1 Closed；(3) 全部活跃 Watching/持续交互。记录宿主机总 CPU/内存及首帧/P95 退化 |
| **部署条件** | 实测 `docker images` 真实镜像体积、`apt`/npm 依赖项清单、是否以 `1000:1000` 非 root 无 `--privileged` 跑通、离线打包难度、及与 Playwright 并发连接时的冲突项 |

---

## 5. 实验代码落点与零污染清理策略

- 所有实验源码、Dockerfile、离线测试页构建脚本、采集脚本、原始 JSON、对比截图与两份报告均放入任务目录：
  `.trellis/tasks/12-24-axon-browser-v1/research/liveview-lab/`
  （延续 R2 `12-19-axon-browser-r2/research/framework-lab/` 的既有仓库惯例）。
- 线上服务器临时运行目录固定为 `/tmp/axon-v1-lab`，执行结束由清理脚本统一执行：
  1. `docker rm -f $(docker ps -aq --filter label=axon-v1-lab=true)`
  2. 删除 `/tmp/axon-v1-lab`
  3. 记录镜像大小后可清理临时构建缓存与实验镜像，核对线上 6 个业务容器状态零变化。
