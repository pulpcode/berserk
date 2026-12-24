# V1 实施与验证计划

关联文档：[prd.md](prd.md) · [design.md](design.md) · [线上服务器基线](research/server-baseline.md)

## 执行顺序

### 步骤 1 · 搭建离线自包含测试页与统一前端观测器
- [x] 在 `research/liveview-lab/fixtures/` 构建 6 场景合一的离线测试页（复用 `maplibre-gl@6.4.0` 与 `qrcode@1.5.4`，内嵌 8-bit 视觉信标条）。
- [x] 在 `research/liveview-lab/client/` 实现双路线统一观测前端（方案 A Canvas 客户端、方案 B `@novnc/novnc` RFB 客户端，共享三态切换、登录隐私模式、三栏尺寸切换与视觉信标 G2G 延迟探针）。

### 步骤 2 · 构建同构实验容器镜像（方案 A 与方案 B）
- [x] 编写 `research/liveview-lab/cdp/`（Node WS 桥接 + CDP Screencast/Input + 三态控制与 Agent 自动化模拟器）。
- [x] 编写 `research/liveview-lab/vnc/`（Xvfb + x11vnc 与 TigerVNC Xvnc 双模式入口 + RFB WS 桥接）。
- [x] 编写同构 `Dockerfile.base` / `Dockerfile.cdp` / `Dockerfile.vnc-x11vnc` / `Dockerfile.vnc-tigervnc`（基于 `node:24-bookworm-slim`，固定 Chromium 153.0.8010.12 + `fonts-noto-cjk`，非 root `1000:1000`，无 `--privileged`）。

### 步骤 3 · 线上服务器镜像构建与单实例冒烟
- [x] 同步 `liveview-lab/` 至 `ubuntu@49.232.156.14:/tmp/axon-v1-lab`，完成 4 个同构镜像构建并记录真实体积（base/cdp 2.15 GB、x11vnc 2.34 GB、tigervnc 2.39 GB）。
- [x] 三类容器单实例冒烟全部通过，`1280×800` 视口与离线 `maplibre-webgl` 均正常工作。

### 步骤 4 · 单实例全指标与六大场景自动化实测（跨越真实 RTT）
- [x] 经本机 SSH 隧道完成 `cdp-jpeg60`、`cdp-jpeg80`、`cdp-jpeg90`、`vnc-x11vnc`、`vnc-tigervnc` 5 组全指标实测及专项补测（`chromium-headless-shell` 内存、服务端无公网限速回环编码延迟、TigerVNC 直接 RFB 键延迟与 Unicode KeySym 核验），全部原始 JSON 与对比截图归档于 `research/liveview-lab/results/`。

### 步骤 5 · 多实例并发阶梯压测（带宿主机内存保护护栏）
- [x] 完成 `cdp`、`vnc-x11vnc`、`vnc-tigervnc` 1 → 4 实例并发阶梯测试，采集静息/单活跃/全活跃资源与点击 P95 曲线，并结合单实例实测成本完成标准宿主机容量推导。

### 步骤 6 · 清理线上环境并沉淀 V1 实测报告与选型建议
- [x] 销毁线上全部 `axon-v1-lab=true` 容器、删除 4 个实验镜像及 `/tmp/axon-v1-lab`，核验线上 6 个业务容器（`axon4316` / `axon-jc` / `crossdesk`）零重启、宿主机恢复 1.6 GiB 可用内存。
- [x] 撰写 [v1-results.md](research/v1-results.md) 与 [v1-selection.md](research/v1-selection.md)，并更新父任务 `12-17-axon-browser/prd.md` 引用。

## 验证与核查命令

```sh
# 1. 线上实验容器清理与既有服务复核（实验收尾必跑）
ssh ubuntu@49.232.156.14 'docker ps --filter label=axon-v1-lab=true && docker ps --format "table {{.Names}}\t{{.Status}}" && free -h'

# 2. 本地数据完整性核对（由脚本校验原始 JSON 与报告口径一致）
python3 .trellis/tasks/12-24-axon-browser-v1/research/liveview-lab/verify_results.py

# 3. 确认未意外改动生产代码与主干构建不受影响
git status --short
```

## 风险点与回滚策略

| 风险 | 预防与处理 |
| --- | --- |
| 线上主机仅 3.3 GiB 无 Swap，多 Chromium 触发 OOM 误杀业务容器 | 所有实验容器强制 `--memory=640m --memory-swap=640m`，每次加并发前强制检查 `MemAvailable >= 400 MiB`；触线即停，不硬冲并发数 |
| 软件 WebGL 渲染 MapLibre 在无 GPU 容器内极高 CPU 占用 | 同时记录 Chromium SwiftShader 渲染下的真实 CPU/帧率；若软件 WebGL 掉帧严重，同步记录无 WebGL 降级/2D Canvas 对比项以区分渲染瓶颈与传输瓶颈 |
| 实验容器误暴露公网端口或遗留磁盘空间 | 端口一律绑定 `127.0.0.1`，所有资源打 `axon-v1-lab=true` 标签，实验脚本用 `trap` 兜底清理并在结束时二次人工核验 `docker ps` 与 `df -h` |
| 主工作区回滚 | 全部改动局限在独立分支 `codex/axon-browser-v1` 的 `.trellis/tasks/12-24-axon-browser-v1/` 内，零生产代码变更，随时可无副作用丢弃或合并 |
