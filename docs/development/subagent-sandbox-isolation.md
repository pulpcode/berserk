# 多 Agent 并行子任务沙盒隔离设计与演进复盘

> 本文记录 Axon（`experiments/harness-lab`）将单会话 Multi-Agent 从「单层串行只读委派」升级为「受控并行 + Tier 3 沙盒执行」过程中的核心架构设计、Linux 内核隔离机制（Landlock + seccomp）、真实踩坑复盘与业界方案对比，供后续技术复盘、系统演进与项目答辩/面试参考。

---

## 1. 背景与核心问题

在接入并行子专家（Fork-Join）与 Tier 3 沙盒工具（`write` / `edit` / `bash` / `subagent_artifact_save`）之前，Axon 的文件执行环境采用 **「每请求一个懒启动、用完即毁的 Docker 容器 + 宿主机持久化的席位 `/workspace` 读写挂载」**。

当同一个父请求内并发运行多个子专家，且允许部分子专家执行写入和脚本命令时，原有架构立刻暴露出 **5 个硬性安全与并发冲突**：

1. **取消耦合冲突**：原有实现中，单次命令取消/超时会直接销毁整个请求容器；并行场景下，一个子专家超时会“误杀”同容器内正在正常工作的兄弟子专家。
2. **正式工作区污染风险**：父专家需要编辑席位正式文件，因此容器内的 `/workspace` 必须以可读写（`rw`）挂载；如果子专家直接运行任意 `python` / `node` 脚本，静态命令检查无法审计脚本内部代码，脚本可以直接篡改、删除或清空 `/workspace` 中的正式交付文件。
3. **兄弟子任务越权互访**：同一请求内并发运行的 `child-a` 和 `child-b` 共享同一个容器，必须防止一个子专家读取或污染另一个兄弟子专家的临时目录。
4. **符号链接 / 硬链接穿透**：即便做了路径前缀校验，攻击脚本或异常文件仍可通过 `symlink` 或指向 `/workspace` 正式文件的硬链接（`st_nlink > 1`）绕过目录边界。
5. **跨宿主机内核与开发机兼容性**：团队本地开发机存在 macOS Apple Silicon 跨架构仿真运行锁定 `linux/amd64` 镜像的情况，而线上腾讯云宿主机实测为 `Linux 5.15.0-106-generic`（Ubuntu 22.04），内核能力差异巨大，且本期不希望为了子任务隔离去重建已锁定的生产执行镜像（`release/sandbox-image.json`）。

---

## 2. 架构选型：为什么选方案 A + 薄抽象，而不是一步到位独立子容器？

我们在设计阶段对比了两种隔离路线：

| 维度 | 方案 A（本期采用）：单请求共享容器 + 进程级内核隔离 | 方案 B（预留演进）：每子任务独立只读挂载子容器 |
| --- | --- | --- |
| **核心原理** | 复用父请求容器，宿主机在每次执行前注入固定启动器，对单个子进程施加 `Landlock + seccomp` 或受控 FD 通道 | 每个子任务由宿主机 Docker 单独起容器：`/workspace:ro` + 子工作目录 `:rw` |
| **资源与延迟** | 零额外容器冷启动开销、不翻倍内存/容器数配额，适合短平快并行子任务 | 每次 Tier 3 子任务需独立起停容器，冷启动与并发容器数开销更高 |
| **镜像兼容性** | 不需要重建已锁定的 `release/sandbox-image.json` 镜像 | 同样无需重建镜像，但需扩展宿主机容器生命周期管理 |
| **内核依赖** | 任意脚本通道依赖 Linux Landlock + seccomp | **不依赖 Landlock**，利用 Linux VFS 原生只读挂载，任意内核一致 |
| **演进方式** | 抽象出 [SubagentSandboxScope](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/subagent-scope.ts) 接口，当前实现为 `SharedRequestSandboxScope` | 未来若出现强隔离诉求或需在完全无 Landlock 的内核运行脚本，直接新增一个实现类替换即可，业务层零改动 |

### 为什么子工作目录放在 `/workspace/.axon-subagents/<requestId>/<subagentId>`，而不是 `/tmp`？

这是一个很典型的工程约束权衡：
- 生产锁定的执行镜像内已有固定辅助脚本 `/opt/berserk/files.py`，它只允许读写 `/workspace`、`/logs`、`/skills`，不开放 `/tmp`。
- 同时，将子工作目录放在 `/workspace/.axon-subagents/<requestId>/<subagentId>` 下，即便父容器已经异常退出，宿主机仍可通过 [safe-fs.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/files/safe-fs.py) 的 `scratch-dispose` 完成无链接遍历的安全清理。
- 副作用是必须彻底隐藏 `.axon-subagents`：公开文件 API（[service.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/files/service.ts) 的 `filePath()` 与 `safe-fs.py`）在搜索、计数、分页、上传和发布前均屏蔽 `.axon-subagents`（大小写不敏感匹配）。

---

## 3. 四层纵深防御架构

整个 Phase B 的执行隔离由四层机制协同构成：

```mermaid
flowchart TD
    A["子专家调用工具"] --> B{"工具类型"}
    B -->|"read / write / edit / extractArtifact"| C["受控文件通道<br/>subagent-files.py<br/>O_NOFOLLOW + dirfd + st_nlink==1"]
    B -->|"bash"| D["AST 静态策略门禁<br/>command-policy.ts<br/>evaluateSubagentCommand"]
    D -->|"命中便携受控命令集<br/>cat/grep/head/tail/wc/sed/ls/cp/mv..."| E["便携分析通道<br/>subagent-inspect.py<br/>打开校验 FD 经 /proc/self/fd 传入<br/>不依赖 Landlock"]
    D -->|"任意脚本或复杂命令<br/>python / python3 / node / rg..."| F["内核双锁通道<br/>subagent-command.py<br/>Landlock 路径白名单 + seccomp 系统调用白名单"]
    C --> G["单次调用监督进程<br/>call-supervisor.py<br/>PR_SET_CHILD_SUBREAPER + 随机确认标记"]
    E --> G
    F --> G
```

### 第 1 层：单次调用取消与后代回收（解耦父容器）

- **核心文件**：[docker.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/docker.ts)、[call-supervisor.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/call-supervisor.py)
- **解决什么问题**：普通的 `docker exec` 在宿主机杀掉客户端进程时，容器内已经派生的孙子进程（如后台子进程）可能继续运行并延迟写入文件；如果为了稳妥直接 `docker rm -f` 销毁容器，又会连坐同容器里的兄弟子专家。
- **实现机制**：
  1. 宿主机每次 `docker exec` 先拉起 `call-supervisor.py`，调用 `prctl(PR_SET_CHILD_SUBREAPER, 1)`，将所有后代孤儿进程收编到当前监督进程名下。
  2. 监督进程把 `stdin` 拆分为「定长载荷 + 独立控制流」：载荷读完后保持 `stdin` 打开监听；一旦宿主机要取消或超时，只需关闭 `stdin`（发送 EOF）。
  3. 监督进程收到 EOF 后，在 `finally` 中调用镜像内置回收器 `cleanup()` 清理全部后代进程，完成后才向 `stderr` 写出本次调用专属的随机确认标记（`\x1e<uuid>\x1f`）。
  4. 宿主机在 [docker.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/docker.ts) 收到完整确认标记才认定本次取消干净完成，**保留共享容器**；只有父请求取消、Docker 传输断开或 8 秒内未收到确认标记时，才触发销毁请求容器。

### 第 2 层：路径防穿透与候选产物防篡改

- **核心文件**：[subagent-scope.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/subagent-scope.ts)、[subagent-files.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/subagent-files.py)、[safe-fs.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/files/safe-fs.py)、[subagent-artifacts.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/pi/subagent-artifacts.ts)
- **关键防线**：
  - 所有目录遍历一律使用 `O_DIRECTORY | O_NOFOLLOW` 配合 `dir_fd` 逐级打开，杜绝 TOCTOU 和路径中途的符号链接替换。
  - 所有文件读写与产物提取均检查 `S_ISREG(st_mode) and st_nlink == 1`，杜绝通过硬链接把 `/workspace` 正式文件映射到子工作区。
  - 候选产物提取后写入宿主机 `file-storage/<workspaceId>/subagent-artifacts/<requestId>/<subagentId>/` 并持久化 `index.json`（单子任务并发互斥上限 10 个、单文件上限 20 MiB）；下载与晋升前均校验归属五元组（席位/工作区/会话/父请求/子任务）及 SHA-256 摘要；晋升到正式 `/workspace` 使用 `os.link` 原子拒绝同名覆盖。

### 第 3 层：AST 命令分析与便携受控通道

- **核心文件**：[command-policy.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/command-policy.ts)、[subagent-inspect.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/subagent-inspect.py)
- **设计动机**：在 macOS arm64 Docker Desktop 仿真运行 `amd64` 镜像等不支持 Landlock 的环境，不能让 `cat`、`grep`、`head -n 20`、`tail -n +2`、`wc`、`sed`、`ls`、`cp`、`mv` 这些最常用的文本分析命令全挂掉。
- **实现机制**：
  - `evaluateSubagentCommand()` 先用 Tree-sitter 解析 Bash AST，拒绝所有提权/破坏性/未白名单命令及指向 `/workspace` 的显式写重定向（无 HITL，直接 `deny`）。
  - `inspectionPipeline()` 提取结构化流水线计划，由 `subagent-inspect.py` 先用安全 FD 逐个打开文件，再把 `/proc/self/fd/<n>` 直接喂给 `/usr/bin/<tool>` 执行，**不经过 shell、不依赖 Landlock**。

### 第 4 层：任意 Python/Node 脚本的内核双锁（Landlock + seccomp）

- **核心文件**：[subagent-command.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/subagent-command.py)
- **为什么需要两把锁？**
  - **Landlock（Linux 5.13+ LSM）管「能碰哪些路径」**：普通非特权进程可直接向内核提交文件系统访问白名单并自锁（`PR_SET_NO_NEW_PRIVS` + `landlock_restrict_self`），生效后不可撤销、所有子进程（`bash` → `python`/`node`）自动继承。
    - 仅放行系统运行库（`/usr`、`/bin`、`/lib`、`/etc`、`/dev/null`、`/dev/urandom`）和 `/tmp`（可写），显式排除 `/proc`、`/logs`、`/skills`、`/`；
    - 遍历 `/workspace` 下非 `.axon-subagents` 的单硬链接普通文件，逐个授予只读权限（子脚本既改不了正式文件，也完全看不到兄弟子目录）；
    - 仅对自己的 `workRoot` 授予读写权限。
  - **seccomp-bpf 管「能调哪些内核动作」**：Landlock 管不到网络、跨进程信号、改文件权限、造链接等侧门。因此再加载 `libseccomp.so.2` 白名单（默认返回 `ENOSYS`），封死 `chmod`/`chown`/`symlink`/`link`/`socket`/`ptrace`/`kill`/`mount`/`unshare`/`io_uring_setup` 以及多余的 `ioctl`（仅放行 CPython 启动必需的 `FIOCLEX`/`TCGETS`/`TIOCGWINSZ`）。

---

## 4. 核心实战历程：线上 5.15 内核适配与 Code Review 踩坑记录

这一部分是整个阶段最具含金量的工程实践。

### 历程一：实测生产宿主机为 Linux 5.15（Landlock ABI 1），设计分级降级 Fallback

1. **发现问题**：
   - Phase B 初版实现为了封堵「无写权限时通过 `truncate` / `open(O_RDONLY | O_TRUNC)` 清空 `/workspace` 只读文件」的漏洞，将 [subagent-command.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/subagent-command.py) 的内核门槛硬卡在 **Landlock ABI 3（Linux ≥ 6.2）**（因为 `LANDLOCK_ACCESS_FS_TRUNCATE` 是在 6.2 引入的）。
   - Code Review 时识别到这是极高的线上部署风险，随即 SSH 核验腾讯云目标宿主机（`49.232.156.14`）：
     - `uname -sr` 返回 **`Linux 5.15.0-106-generic`**（Ubuntu 22.04，仅支持 **Landlock ABI 1**）；
     - `cat /sys/kernel/security/lsm` 返回 **`lockdown,capability,landlock,yama,apparmor`**（确认宿主机**已开启 Landlock**）。
   - 若按初版直接上线，线上所有 Tier 3 子专家运行 `python`/`node` 脚本都会 100% 失败。

2. **方案推演与数学验证**：
   - Landlock ABI 1 已经完整封死了对只读文件的 `O_WRONLY`/`O_RDWR` 打开、创建和删除；对只读文件真正致命的缺口只有两条截断路径：
     1. 按路径截断：`truncate("/workspace/foo", 0)`；
     2. POSIX 未定义行为的只读截断打开：`open("/workspace/foo", O_RDONLY | O_TRUNC)` 或 `openat(..., O_RDONLY | O_TRUNC)`（Linux VFS 在同 UID 下可能放行）。
     - （注：`ftruncate(fd, 0)` 在内核 VFS 层要求 `FMODE_WRITE`，而 Landlock ABI 1 已经阻止了对只读文件以写模式打开，因此 `ftruncate` 天然安全；`creat`、`openat2`、`fallocate` 均不在 seccomp 白名单内。）
   - 因此我们在 [subagent-command.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/subagent-command.py) 实现了**按内核 ABI 自动分级降级（Fallback）**：

| 宿主机内核能力 | 生效策略 | 具体实现 |
| --- | --- | --- |
| **Linux ≥ 6.2（ABI ≥ 3）** | 原生 **Landlock ABI 3+ + seccomp** | Landlock 原生拦截截断；ABI 5 加 `IOCTL_DEV`，ABI 6 加信号域隔离 |
| **Linux 5.13 ~ 6.1（ABI 1~2）** | **Fallback：Landlock ABI 1/2 + seccomp 截断补强** | 1. `handled_fs_mask(abi)` 与 `work_access_mask(abi)` 按 ABI 位宽收敛，`ruleset_attr_size(abi)` 对齐内核结构体大小（ABI < 4 为 8 字节）；<br/>2. seccomp 移除 `truncate` 系统调用；<br/>3. 对 `open`（arg 1）和 `openat`（arg 2）施加 **3 条严格互斥的 `SCMP_CMP_MASKED_EQ` 允许规则**：<br/>　• `(flags & O_TRUNC) == 0`（所有不带截断的打开）<br/>　• `(flags & (O_ACCMODE \| O_TRUNC)) == (O_WRONLY \| O_TRUNC)`（带截断的只写打开，交由 Landlock `WRITE_FILE` 拦截）<br/>　• `(flags & (O_ACCMODE \| O_TRUNC)) == (O_RDWR \| O_TRUNC)`（带截断的读写打开，交由 Landlock `WRITE_FILE` 拦截）<br/>由此精确封死 `O_RDONLY \| O_TRUNC`（以及非标准 `3 \| O_TRUNC`），且不影响任何正常读写和 `open('out.txt', 'w')` |
| **无 Landlock / 跨架构仿真（ABI < 1）** | **fail-closed 拒绝脚本** | 不降级放水，仅允许 `subagent-inspect.py` 便携命令 |

3. **透明记录 ABI 1 的客观行为边界与实机验收证据**：
   - Linux 5.15（ABI 1，5.19 ABI 2 之前缺少 `LANDLOCK_ACCESS_FS_REFER`）下，进程把文件从一个子目录跨目录 `os.rename('a/x', 'b/x')` 会收到 `EXDEV`（同目录改名正常，Python `shutil.move` 会自动退回 copy+unlink，属可接受边界）。
   - **实机验证记录**：已在 `49.232.156.14`（`Linux 5.15.0-106-generic x86_64`，Landlock ABI 1，UID `1000`，锁定 `linux/amd64` 镜像）完成 7/7 冒烟验证：读 `/workspace/input`（26 字节）与 `child-a` 内 `open('w')` + `ftruncate` 通过；写/追加 `/workspace/input` 与读兄弟 `child-b/secret` 被 Landlock 返回 `EACCES`；`os.truncate('/workspace/input', 0)` 与 `open('/workspace/input', O_RDONLY | O_TRUNC)` 被 seccomp 返回 `ENOSYS`；全程核对 `/workspace/input` 长度与 SHA-256 零变化。

### 历程二：Code Review 阶段修复的 4 个关键工程缺陷

1. **工具三方交集逻辑缺陷（[subagent-policy.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/pi/subagent-policy.ts)、[management.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/capabilities/management.ts)）**：
   - *问题*：`subagent_artifact_save` 是纯子专家工具，父会话永远不会注册它；但旧逻辑直接做 `parentEffectiveTools ∩ childAllowedTools ∩ seatAndSpaceGrants`，会导致 Phase C 接入后子专家的 `subagent_artifact_save` 被静默裁掉；同时复制 `axon-general` 会把 `subagent_artifact_save` 污染进纯交互草稿。
   - *修复*：当父会话具备文件沙盒权限（`write`/`edit`/`bash`/`subagent_artifact_promote` 任一）时即视同父侧放行，仍严格要求子专家显式授权与席位/空间环境授权；复制纯交互内置专家时过滤掉 `subagent_artifact_save`。
2. **跨架构 `ctypes` 变参结构体 ABI 隐患（[subagent-command.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/subagent-command.py)）**：
   - *问题*：初版通过变参 `seccomp_rule_add` 按值传入 24 字节的 `ArgCompare` 结构体，在 `aarch64` / libffi 下存在 ABI 错位风险；且结构体字段命名把 `datum_a`（mask）和 `datum_b`（expected）写反了注释语义。
   - *修复*：统一改用 libseccomp 官方面向 FFI 的非变参接口 `seccomp_rule_add_array(..., ctypes.byref(cmp_rule))`，字段名严格对齐 `<seccomp.h>` 的 `datum_a`/`datum_b`。
3. **取消竞态误毁共享容器（[docker.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/docker.ts)）**：
   - *问题*：在已经收到 `call-supervisor.py` 随机 `completionMarker` 的前提下，仍用 `(interrupted && code >= 128)` 判传输失败；若子进程恰巧在取消前夕因信号退出（如 OOM 137），会误毁整个共享容器并中断并发兄弟子任务。
   - *修复*：只要完整收到随机确认标记且退出码非 `null`，即确认监督进程已执行完 `finally: cleanup()`，安全保留容器。
4. **便携分析管线补齐 `head -n N` / `tail -n +N`（[command-policy.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/command-policy.ts)）**：
   - 初版仅放行 `head -20` 而不放行 LLM 最常用的 `head -n 20` / `tail -n +2` / `head -c 64`，会导致常见读取命令在仿真环境误回落到 Landlock 路径并报错，已补齐并限定纯数字参数。

---

## 5. 与业界方案（OpenAI Codex CLI）的横向对比

| 维度 | OpenAI Codex CLI（`codex-rs/linux-sandbox`） | Axon（`experiments/harness-lab`） |
| --- | --- | --- |
| **运行位置** | 开发者本机宿主机（裸机 CLI） | 服务端多租户 Web 宿主 + 外层 Docker 请求容器 |
| **Linux 主隔离方案** | 早期为 `Landlock + seccomp`；现默认演进为 **`Bubblewrap (bwrap) + seccomp`**（基于非特权 User/Mount/PID/Net Namespace 做 `:ro`/`:rw` 挂载） | 外层由 Docker 负责容器与网络隔离；容器内子进程采用 **`Landlock + seccomp`**（ABI ≥ 3 原生，ABI 1~2 自动降级 seccomp 截断补强）+ 便携 FD 通道 |
| **为什么不直接用同一套？** | 宿主机可以直接用 `bwrap` 建 namespace，但遇到 Docker 容器内嵌套或严格 AppArmor 时会失败，因此 Codex 专门保留 `use_legacy_landlock` 作为兜底 | Axon 已经运行在去特权、禁 `mount`/`unshare` 的 Docker 容器内，容器内**无法嵌套 `bwrap`**；想获得等价于 `bwrap` 的无内核依赖只读挂载，需要由宿主机 Docker 另起独立子容器（已预留为方案 B） |
| **macOS 处理** | 使用苹果原生 Seatbelt（`sandbox-exec`） | macOS 仅作本地开发机，生产目标统一为 Linux 宿主机；开发机仿真环境下常规命令走 `subagent-inspect.py`，脚本隔离在原生 Linux 验证 |

---

## 6. 面试 / 技术答辩高频追问速查（Q&A）

### Q1：多 Agent 并行执行时，你们是怎么防止子 Agent 之间互相踩踏、又防止破坏主工作区文件的？
- **答法要点**：先讲业务约束（父容器 `/workspace` 必须可读写 + 不重建锁定镜像 + 低延迟），再讲「共享容器 + 逻辑隔离 + 内核双锁」的四层防线：
  1. 路径层：每个子任务独占 `/workspace/.axon-subagents/<req>/<child>`，公开文件 API 彻底隐藏，所有文件操作走 `O_NOFOLLOW + dirfd + st_nlink==1` 防软硬链接穿透；
  2. 生命周期层：`call-supervisor.py` 用 `PR_SET_CHILD_SUBREAPER` 接管后代进程，以 stdin EOF + 随机确认标记解耦单次取消与容器销毁；
  3. 命令执行层：AST 静态检查后分流——简单文本命令走 FD 绑定的便携通道，任意 Python/Node 脚本走 `Landlock + seccomp` 内核自锁；
  4. 产物交付层：子任务产物只能写入宿主机受控候选区并计算 SHA-256，由主 Agent 显式复核后通过原子 `os.link` 晋升到正式区（O1 模型）。

### Q2：你们在容器里已经用了 Docker，为什么还要在容器内部叠一层 Landlock 和 seccomp？
- **答法要点**：Docker 隔离的是「容器与宿主机 / 不同用户请求之间」，但同一个请求内的父专家和多个并发子专家**共享同一个容器**，且 `/workspace` 必须可读写挂给父专家。要在**不增加特权、不嵌套 namespace** 的前提下，把容器内单个子进程的权限再收窄到「读 `/workspace`、只写自己的子目录、且不能干扰同容器兄弟进程」，Linux 原生非特权手段就是 **Landlock（管路径白名单）+ seccomp（管系统调用白名单）**。

### Q3：如果线上服务器内核较老（比如 Ubuntu 22.04 的 Linux 5.15），Landlock 有什么坑？你们怎么解决的？
- **答法要点**：这是一个非常加分的真实生产踩坑。Linux 5.15 只有 **Landlock ABI 1**，而 `LANDLOCK_ACCESS_FS_TRUNCATE` 是 Linux 6.2（ABI 3）才加入的——这意味着 ABI 1 拦得住 `write` 和 `unlink`，却拦不住 `truncate('/workspace/file', 0)` 和 `open(O_RDONLY | O_TRUNC)` 把只读文件清空。
  我们的解法是做**按内核 ABI 自动分级降级**：6.2+ 走原生 ABI 3+；5.13~6.1（确认宿主机已启用 `landlock` LSM）自动按 ABI 收敛 Landlock 规则位宽与结构体大小，同时在 `seccomp` 中剔除 `truncate` 系统调用，并对 `open`/`openat` 的 `flags` 参数施加 3 条互斥的 `SCMP_CMP_MASKED_EQ` 规则精准封死 `O_RDONLY | O_TRUNC`（正常写打开仍由 Landlock `WRITE_FILE` 拦截）；如果宿主机连 Landlock 都没开，则 fail-closed 拒绝脚本执行。

### Q4：为什么不直接像 Codex CLI 一样用 Bubblewrap（`bwrap`）？
- **答法要点**：Codex CLI 跑在用户裸机宿主机上，可以直接利用非特权 user/mount namespace 跑 `bwrap`；而我们的服务端执行环境外层已经是去特权的 Docker 容器，容器内部禁掉了 `unshare`/`mount`，嵌套 `bwrap` 会被宿主机安全策略拦截（实际上 Codex CLI 自己为了兼容容器环境也保留了 `use_legacy_landlock`）。如果想彻底摆脱内核 ABI 差异，我们在宿主侧预留了 `SubagentSandboxScope` 接口，可以无缝切换为「宿主机 Docker 为子任务另起 `:ro` 挂载独立子容器」（方案 B），等价于由外层 Docker 承担 `bwrap` 的挂载隔离职责。

### Q5：候选产物机制（`subagent_artifact_save` / `promote`）在权限模型上踩过什么坑？
- **答法要点**：子专家工具权限默认取「父专家有效工具 ∩ 子专家配置工具 ∩ 席位/空间授权」三方交集，但 `subagent_artifact_save` 是**只注册在子专家侧的专属工具**，父专家没有它（父专家拿的是 `subagent_artifact_promote`）。如果机械做字面交集，子专家的保存工具会被父侧静默裁掉。我们在策略层区分了「父侧文件沙盒授权等价推导」与「子侧显式授权」，既避免了越权（只读父专家依然不能委派带产物的沙盒写子任务），又避免了工具配置错配。

---

## 7. 关键源码索引

| 文件 | 职责 |
| --- | --- |
| [subagent-scope.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/subagent-scope.ts) | `SubagentSandboxScope` 抽象接口与 `SharedRequestSandboxScope` 共享容器实现 |
| [subagent-command.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/subagent-command.py) | 容器内 Landlock（ABI 1~6 自适应）+ seccomp-bpf（含 ABI 1~2 截断补强）启动器 |
| [subagent-inspect.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/subagent-inspect.py) | 不依赖 Landlock 的受控 FD 便携分析执行器 |
| [subagent-files.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/subagent-files.py) | 子专家读写/编辑/提取产物辅助脚本（`O_NOFOLLOW` + 单链接校验） |
| [call-supervisor.py](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/call-supervisor.py) | 单次 `docker exec` 监督进程（`PR_SET_CHILD_SUBREAPER` + 控制流 EOF 回收 + 随机确认标记） |
| [docker.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/docker.ts) | 宿主机 Docker 控制客户端、确认标记解析与请求容器生命周期管理 |
| [command-policy.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/execution/command-policy.ts) | Tree-sitter Bash AST 静态审计与便携流水线解析 |
| [subagent-policy.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/pi/subagent-policy.ts) | 四档工具权限收口、三方交集计算与并发安全 `executionMode` 校验 |
| [subagent-artifacts.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/pi/subagent-artifacts.ts) | 候选产物持久化存储、SHA-256 核验、保存与原子晋升工具 |
