# 线上测试服务器基线勘查（V1 Live View）

勘查时间：2026-12-24 · 仅执行只读查询，未修改服务器文件、镜像或运行中服务。

## 主机与网络

| 项目 | 实测基线 |
| --- | --- |
| 目标主机 | `ubuntu@49.232.156.14`（`VM-0-13-ubuntu`） |
| 操作系统与内核 | Ubuntu 22.04，`Linux 5.15.0-106-generic x86_64` |
| CPU | 4 vCPU，Intel Xeon Platinum 8255C @ 2.50GHz |
| 内存 | 总计 `3.3 GiB`，当前已用 `1.6 GiB`，可用 `1.5 GiB`，**Swap `0 B`** |
| 磁盘 | `/`（`/dev/vda2`）总 `40G`，已用 `18G`，可用 `20G`（47%） |
| Docker | Client `26.1.3` / Server `26.1.3`，`ubuntu`（uid 1000）位于 `docker` 组，配置镜像加速 `https://mirror.ccs.tencentyun.com` |
| 宿主机工具 | `/usr/bin/python3`、`/usr/bin/curl`（无宿主机 `node`；Node 运行在实验容器内） |
| 外网镜像源连通性 | `deb.debian.org`、`registry.npmmirror.com`、`mirrors.tuna.tsinghua.edu.cn` 均为 HTTP 200 |
| 客户端到服务器 RTT | 4 次 ICMP ping，0% 丢包，min `9.535 ms` / avg `16.169 ms` / max `33.750 ms` / stddev `10.175 ms` |

## 线上运行中容器（严禁触碰）

| 容器名 | 镜像 | CPU | 内存 | 监听端口 |
| --- | --- | ---: | ---: | --- |
| `axon4316-axon-1` | `axon:0.4.0-alpha.3-4680c246` | 0.23% | 232.3 MiB | `127.0.0.1:4316` |
| `axon4316-scenario-1` | `axon:0.4.0-alpha.3-4680c246` | 0.10% | 69.5 MiB | — |
| `axon-jc-330a582104f43e87-axon-1` | `axon-jc:0.4.0-alpha.3-0a9c704a` | 0.20% | 276.6 MiB | `0.0.0.0:4315` |
| `axon-jc-330a582104f43e87-scenario-1` | `axon-jc:0.4.0-alpha.3-0a9c704a` | 0.09% | 57.0 MiB | — |
| `crossdesk_server` | `crossdesk/crossdesk-server:v1.1.42` | 0.05% | 54.3 MiB | `9099` / `2440` |
| `crossdesk_coturn` | `coturn/coturn:4.17.2-r0-debian` | 0.04% | 8.0 MiB | `3478` / `5349` |

## 对 V1 实验的安全与隔离约束

1. **防 OOM 硬护栏**：宿主机可用内存仅 `~1.5 GiB` 且 `Swap = 0`。为避免 Linux OOM Killer 影响 `axon4316` / `axon-jc`，所有实验容器必须配置显式 `--memory` 上限（单实例 `512m` 或 `640m`）、`--shm-size=128m`（或按需调小验证）、`--cpus=1.5`，且每启动一个新并发实例前必须检查 `/proc/meminfo` 的 `MemAvailable`，一旦 `< 400 MiB` 立即停止加并发并记为本机实测安全上限。
2. **仅回环监听 + SSH 隧道**：全部 V1 实验容器端口一律绑定 `127.0.0.1:<port>`（选用 `18800–18899` 空闲区间），不开放 `0.0.0.0`，通过本机 SSH 本地转发（`ssh -L`）跨越真实 ~16ms 公网 RTT 接入。
3. **标签化与彻底清理**：全部实验容器统一加 `--label axon-v1-lab=true`，临时文件集中放在 `/tmp/axon-v1-lab`，实验完成后全部销毁容器并清理临时目录（可选按需清理实验镜像，不触碰已有 `axon*`/`crossdesk*` 镜像和容器）。
