# 技术设计（Technical Design）：DooD 容器化构建打包与部署运维体系

> 对应需求：[prd.md](./prd.md) · 执行计划：[implement.md](./implement.md)

---

## 1. 总体架构与职责边界

```text
[ 构建打包侧（任意联网或配私有源的 Linux x86_64 / aarch64 构建机，或 GitHub Actions） ]
  scripts/release/pack-delivery.sh
    ├── 1. 构建 axon-file-runtime   ──> 跑 probe:execution 校验
    ├── 2. 构建 axon-skill-scanner  ──> 内置 rules.yaml + 跑扫描探针校验
    ├── 3. 生成绑定清单 release/sandbox-image.json（记录平台镜像标识与摘要）
    ├── 4. 多阶段构建主应用镜像 axon:<version>（非 root 1000:1000，含前端 dist/ 与生产依赖）
    └── 5. 导出自包含离线交付包 axon-<version>-<arch>.tar.gz

[ 目标部署侧（可纯离线 Linux 宿主机：Ubuntu / 麒麟 / 统信 / CentOS / Rocky，amd64 或 arm64） ]
  /srv/axon/<instance>/                  <-- 唯一实例目录（无 releases/current 软链）
    ├── deploy.sh                        <-- 宿主机薄入口脚本（up / upgrade / backup / restore / account / status）
    ├── docker-compose.yml               <-- 非 root、零 --privileged 的标准编排
    ├── .env                             <-- 实例参数（端口、LAB_PUBLIC_ORIGIN 等）
    ├── config/ (0700)                   <-- seats.json + 自动生成的 auth.env / connector-keys.json (0600)
    ├── data/   (1000:1000)              <-- 挂载至主容器 /data (LAB_DATA_DIR)，同步传入 LAB_HOST_DATA_DIR
    └── backups/                         <-- 停服后直接对宿主机 ./data 保留 0600 权限打包的快照

  宿主机 dockerd ──┬── [常驻主容器] axon (uid 1000:1000, 挂载 /var/run/docker.sock + ./data:/data:z)
                   ├── [按请求销毁] axon-sandbox-* (axon-file-runtime, --network=none, 挂载宿主机 ./data 子路径)
                   └── [按扫描销毁] axon-skill-scan-* (axon-skill-scanner, --network=none, 挂载宿主机 ./data/tmp 子路径)
```

### 核心边界决策
1. **为什么选 DooD（宿主机兄弟容器）而非 DinD**：
   - 主容器与沙盒容器统一以 `1000:1000` 运行，主容器按 `0700/0600` 创建的工作区、日志、激活技能包与扫描快照对沙盒天然可访问，彻底消除 DinD 所需的 `--privileged`、`vfs` 存储驱动、`cgroup v2` 嵌套兼容以及启动期修改业务源码的 `sed` 权限补丁。
   - 沙盒受控联网代理（`sandbox-network-proxy.ts`）本来就是通过 `docker exec -i` 标准输入输出帧隧道转发流量，无需跨容器挂载 Unix Domain Socket，DooD 下零改造直接生效。
2. **为什么镜像内保留 `tsx` 而剥离其余 `devDependencies`**：
   - `apps/axon/src/spatial/worker.ts` 显式通过 `import('tsx/esm/api')` 在 Worker 线程加载 `.ts` 计算模块，且多处模块通过 `new URL('./*.py', import.meta.url)` 和 `new URL('../../fixtures/...', import.meta.url)` 定位同目录文件。
   - 将轻量级 `tsx` 移入 `dependencies`，在 Dockerfile 构建阶段完成 `vite build` 后执行 `npm prune --omit=dev`，既能移除 Playwright、Vitest、ESLint、TypeScript、Vite 等重型开发依赖，又能保持源码相对路径与 Worker 加载机制 100% 一致、零回归风险。

---

## 2. 详细模块与契约设计

### 2.1 容器路径 ↔ 宿主机路径映射契约（`host-mount.ts`）

新建轻量纯函数模块 `apps/axon/src/execution/host-mount.ts`：

```ts
export interface HostMountMapping {
  /** 容器内主数据根目录（已解析的绝对路径，对应主实例 LAB_DATA_DIR） */
  containerRoot: string;
  /** 宿主机对应的数据根目录（规范绝对路径，对应 LAB_HOST_DATA_DIR） */
  hostRoot: string;
}

export function resolveHostMountSource(localRealPath: string, mapping?: HostMountMapping): string
```

- **锚定在 `config.execution.hostMountMapping`**：
  - 主实例启动时，若设置了 `LAB_HOST_DATA_DIR`，则构造 `{ containerRoot: config.dataDir, hostRoot: LAB_HOST_DATA_DIR }` 存入 `config.execution.hostMountMapping`。
  - 当专家试用服务 `CapabilityTrials`（`apps/axon/src/pi/capability-trials.ts:144-146`）构造子 `LabConfig`（其 `dataDir` 为 `<主 dataDir>/capabilities/trials/<id>/data`）并透传 `m.execution` 时，`hostMountMapping.containerRoot` 仍指向主 `LAB_DATA_DIR`，子路径 `<containerRoot>/capabilities/trials/<id>/data/...` 能被准确映射为 `<hostRoot>/capabilities/trials/<id>/data/...`。
- **安全失败关闭（Fail-Closed）**：
  - 未配置 `hostMountMapping`（本地宿主机开发态）：直接返回 `localRealPath`。
  - 已配置 `hostMountMapping`（容器 DooD 态）：解析 `containerRootReal = realpathSync(mapping.containerRoot)`，要求 `localRealPath === containerRootReal` 或以 `containerRootReal + '/'` 开头，否则抛出明确错误（绝不把容器私有路径直接扔给宿主机 `dockerd` 造成宿主机静默创建空 root 目录）。
- **技能静态扫描路径收口**：
  - `SkillScannerOptions` 增加可选 `tempDir?: string`；`SkillService.open(dataDir)` 创建 `<dataDir>/tmp`（`0700`，启动时清理上次异常退出遗留的 `axon-skill-scan-*` 目录）并作为 `tempDir` 传入 `semgrepScanner`。
  - `axon-skill-scanner` 镜像构建时将 `fixtures/skill-scanning/rules.yaml` 置入 `/opt/axon-scanner/rules.yaml`（只读 `0444`）。
  - `semgrep-sandbox.py` 读取环境变量 `LAB_DATA_DIR` / `LAB_HOST_DATA_DIR` 将当前扫描工作目录映射为宿主机挂载源 `--mount type=bind,src=<hostScanDir>,dst=/input,readonly`；优先使用扫描镜像内置的 `/opt/axon-scanner/rules.yaml`（若显式设置了本地规则挂载回退开关，才挂载宿主机规则目录），在 DooD 模式下无需挂载应用镜像内部源码目录。

### 2.2 统一命名与历史兼容清理

| 维度 | 旧标识 | 新标识 | 兼容处理 |
| :--- | :--- | :--- | :--- |
| 主应用镜像 | 无官方定义 | `axon` | 新增 `Dockerfile` |
| 执行沙盒镜像 | `berserk-file-runtime` | `axon-file-runtime` | 默认值改为 `axon-file-runtime:java17-1` |
| 技能扫描镜像 | `berserk-skill-scanner` | `axon-skill-scanner` | 默认值改为 `axon-skill-scanner:semgrep-1.182.0`，支持 `LAB_SKILL_SCANNER_IMAGE` |
| 沙盒容器名 | `berserk-<owner>-<req>` | `axon-sandbox-<owner>-<req>` | 无外部持久化依赖 |
| 沙盒 Label | `io.berserk.harness.instance` / `.request` | `io.axon.sandbox.instance` / `.request` | `DockerExecutionService.initialize()` 同时清理新旧两种 Label 的残留容器 |
| 沙盒内脚本目录 | `/opt/berserk/` | `/opt/axon/` | `execution-image/Dockerfile` 内建只读软链 `/opt/berserk -> /opt/axon`；`workspace-paths.ts` 同时拒绝 `/opt/axon` 与 `/opt/berserk` |

### 2.3 双架构与多来源辅助镜像绑定清单（`release/sandbox-image.json` & `sandbox-release.ts`）

将 `release/sandbox-image.json` 升级为支持双平台与双辅助镜像的结构（同时向下兼容读取旧单字段格式以便平滑测试过渡）：

```json
{
  "schemaVersion": 2,
  "platforms": {
    "linux/amd64": {
      "runtime": {
        "image": "ghcr.io/pulpcode/axon-file-runtime@sha256:<64位摘要>",
        "imageId": "sha256:<可选：本地离线打包时的镜像ID摘要>"
      },
      "scanner": {
        "image": "ghcr.io/pulpcode/axon-skill-scanner@sha256:<64位摘要>",
        "imageId": "sha256:<可选：本地离线打包时的镜像ID摘要>"
      }
    },
    "linux/arm64": {
      "runtime": { "image": "...", "imageId": "..." },
      "scanner": { "image": "...", "imageId": "..." }
    }
  }
}
```

- **平台判定去硬编码**：
  - 不再检查 Node 宿主进程的 `process.platform === 'linux' && process.arch === 'x64'`（在 macOS Apple Silicon 开发机或 `linux/arm64` 服务器上均会误杀）。
  - `preflight` 通过 `docker info --format '{{.OSType}}/{{.Architecture}}'` 获取目标 Docker Engine 的真实平台（将 `x86_64` 归一为 `amd64`，`aarch64` 归一为 `arm64`），从 `platforms[daemonPlatform]` 取绑定的镜像定义。
  - 服务端正式启动（存在 `release/.managed-deployment` 标记时），`managedSandboxReleaseEnv()` 按当前运行架构（或显式 `LAB_DOCKER_PLATFORM`）读取对应平台的 `runtime.image` 与 `scanner.image` 注入 `LAB_EXECUTION_IMAGE` 与 `LAB_SKILL_SCANNER_IMAGE`（若环境变量已被手工覆盖为不一致的值则明确报错提示移除旧覆盖）。
- **在线拉取与离线镜像双模兼容**：
  - `preflight` 先执行 `docker image inspect <image>`：
    - 若本地已存在镜像：若清单记录了 `imageId`，核对本地镜像 `{{.Id}}` 一致；若引用含 `@sha256:<digest>`，核对 `RepoDigests` 包含该摘要——**命中即直接通过，全程零网络请求**。
    - 若本地不存在镜像：仅当 `image` 为包含仓库域名的远程镜像地址时尝试 `docker pull --platform=<daemonPlatform> <image>`；若为本地离线打包标签且本地未加载，直接报错提示先导入离线镜像包（`./deploy.sh` 会自动执行 `docker load`）。

### 2.4 配置解析与反向代理支持（`config.ts` / `app.ts` / `auth.ts`）

1. **空字符串归一**：在 `loadConfig(rawEnv)` 入口对除显式需要区分空串的变量外的可选环境变量统一做预处理（空白或 `""` 归一为 `undefined`），使 `.env` 文件中保留 `LAB_EXECUTION_UID=`、`LLM_CONTEXT_WINDOW=`、`LAB_PUBLIC_ORIGIN=` 等空值行不再报错。
2. **HTTPS 与反向代理**：
   - `config.ts` 中 `LAB_PUBLIC_ORIGIN` 校验协议放宽为 `url.protocol === 'http:' || url.protocol === 'https:'`。
   - `config.ts` 新增 `trustProxy: boolean`（解析自 `LAB_TRUST_PROXY=true|false`，默认 `false`）。
   - `app.ts` 初始化 Fastify 时传入 `trustProxy: lab.config.trustProxy === true`。
   - `auth.ts` 注册 `@fastify/session` 时，当 `publicOrigin` 以 `https://` 开头时设置 `cookie.secure = true`（本地回环或 `http://` 内网直连时保持 `false`）。

### 2.5 镜像内置后台运维命令与宿主机薄脚本设计

#### （1）镜像内置后台命令（统一入口 `apps/axon/scripts/axon-ops.ts`）
提供清晰的 4 类子命令，全部支持非交互执行，逻辑由 TypeScript 实现并接受 Vitest 单测覆盖：
- `preflight`：
  1. 校验环境变量合法性（并确认 `instance.env` 未混入应由 `auth.env` 管理的 `LAB_SESSION_SECRET`）；
  2. 在 `LAB_EXECUTION_ENABLED !== 'false'` 时校验 Docker Engine 连通性、辅助镜像摘要匹配及非 root 试运行；
  3. 当配置了 `LAB_HOST_DATA_DIR` 时，在 `<LAB_DATA_DIR>/tmp/` 创建写入随机校验码的探针目录，启动一次性 `axon-file-runtime` 兄弟容器挂载转换后的宿主机路径读取该校验码——若读不到或不一致，立即报错指出 `LAB_HOST_DATA_DIR` 挂载路径不匹配或宿主机目录权限/SELinux 拦截。
- `init --manifest <seats.json> --data-dir <dir> --config-dir <dir> --service-stopped`：
  1. **通用席位清单支持**：不再要求 `preset === 'scenario'`，也不强制要求开启 `simulation` 或 `commands`；按传入的任意合规 `seats.json`（普通业务清单或演练清单）工作。
  2. **密钥自动生成**：若 `<config-dir>/auth.env` 不存在，自动生成 `0600` 的 `auth.env`（含 48 字节随机 `LAB_SESSION_SECRET`、`LAB_AUTH_MODE=login`、`LAB_DATA_DIR`）；若 `<config-dir>/connector-keys.json` 不存在，自动生成 `0600` 的 R4 连接器外置加密密钥文件。
  3. **幂等建库与建号**：初始化/升级管理员表结构；核对已有账号与席位无角色/绑定冲突；仅为缺失账号创建记录并将随机初始密码写入 `0600` 的 `<config-dir>/initial-credentials.json`（已有账号保持原密码与原会话不变）；同步席位职责文本；若当前环境配置了 `LAB_BACKGROUND_CONFIG` / `LAB_CONTEXT_CONFIG`，自动按配置补齐缺失的来源席位授权。
  4. **收尾对账**：调用 `checkSeatDeployment({ manifestPath, dataDir })` 确保全量配置与库状态一致。
- `account`（复用并增强 `access-admin.ts`）：
  - 在保留交互终端隐藏输入的同时，新增 `--password-stdin` 选项（从 `stdin` 读取单行密码，去尾换行，校验 10～256 字符），供宿主机 `./deploy.sh account` 非交互调用，覆盖 `administrator`、`account`、`seat`、`disable`、`reset`。
- `migrate`：
  - 保留既有 `migrate:*` 脚本入口，并支持通过容器挂载 `/data` 与 `/backups` 执行离线数据迁移。

#### （2）仓库自带本地打包脚本（`scripts/release/pack-delivery.sh`）
不依赖 GitHub Actions，在任意 `x86_64` 或 `aarch64` Linux 构建机（或本地 macOS Docker 环境）一键执行：
1. 支持参数：`--arch <amd64|arm64>`（默认当前 Docker 守护进程架构）、`--output <dir>`、`--npm-registry <url>`、`--debian-mirror <url>`、`--pip-index-url <url>`、`--skip-probes`、`--no-archive`。
2. 构建顺序：
   - 构建 `axon-file-runtime:<tag>`（`apps/axon/execution-image`）；
   - 构建 `axon-skill-scanner:<tag>`（基于上述 runtime 镜像，拷入 `apps/axon/fixtures/skill-scanning/rules.yaml` 并校验 SHA256 与 `manifest.json` 一致）；
   - 默认运行真实容器执行探针与扫描器探针（确认镜像在当前架构真能跑通）；
   - 生成包含上述两个镜像精确 `image` 与 `imageId` 的临时绑定清单，注入主应用镜像构建上下文（带 `release/.managed-deployment` 标记）；
   - 多阶段构建主应用镜像 `axon:<version>`。
3. 组装离线交付目录并打包：
   - 使用 `docker save | gzip` 将 `axon`、`axon-file-runtime`、`axon-skill-scanner` 三个镜像导出为 `images/axon-images-<arch>.tar.gz`；
   - 拷入标准 `docker-compose.yml`、宿主机 `deploy.sh`、`.env.example`、`config/seats.json`（默认日常业务示例 + `seats.scenario.example.json` 演练示例）及 `release-manifest.json`（记录产品版本、Git commit、架构、三个镜像 ID 与 SHA256）。

#### （3）宿主机薄入口脚本（`deploy.sh`）与 `docker-compose.yml`
- **环境自适应**：
  - 架构归一：`x86_64 -> amd64`、`aarch64 -> arm64`。
  - 自动探测宿主机 `/var/run/docker.sock` 的组 GID 导出为 `DOCKER_GID`（注入主容器 `group_add`）。
  - 自动探测宿主机 `docker version --format '{{.Server.APIVersion}}'` 导出为 `DOCKER_API_VERSION`。
  - 自动将当前实例 `./data` 的规范绝对路径导出为 `LAB_HOST_DATA_DIR`。
  - 数据卷挂载使用 `./data:/data:z` 与 `./config:/config:z`，兼容开启 SELinux 的国产操作系统（麒麟/统信）与 CentOS/Rocky，同时允许沙盒兄弟容器共享访问 `./data` 子目录。
- **核心运维命令流**：
  - `./deploy.sh up`：创建 `./config(0700)`、`./data`、`./backups` → 若 `images/*.tar*` 存在且本地缺镜像则自动 `docker load` → `docker compose run --rm axon preflight` → `docker compose run --rm axon init` → `docker compose up -d` → 轮询 `/api/health` 与 `/api/auth/session`（核对返回的业务席位与管理员列表同 `./config/seats.json` 完全一致）→ 打印部署回执。
  - `./deploy.sh backup`：若容器运行中需确认或配合停服，先 `docker compose stop`，再用 `tar -czpf ./backups/data-<YYYYMMDD-HHMMSS>.tar.gz -C ./data .` 完整保留 `0600` 文件权限与目录结构打包备份。
  - `./deploy.sh upgrade`：加载新镜像 → 新镜像 `preflight` → `docker compose stop` → 自动执行宿主机 `./data` 权限保留备份 →（可选执行指定 `migrate`）→ `docker compose up -d` → 健康检查。
  - `./deploy.sh restore <backup-tar>`：`docker compose stop` → 将当前受损/待回退 `./data` 移至安全暂存目录 → 用 `tar -xzpf` 恢复备份至 `./data` → 按需切回原镜像启动验证。
  - `./deploy.sh account ...`：透传调用容器内 `axon-ops.ts account`（密码走 stdin 管道，不落宿主机历史命令或磁盘）。

---

## 3. 兼容性、风险与回滚考量

1. **本地开发流程零干扰**：
   - `cd apps/axon && npm run dev` / `npm test` / `npm run probe:*` 继续完全在宿主机工作，未配置 `LAB_HOST_DATA_DIR` 时 `resolveHostMountSource` 原样返回本地路径；未存在 `release/.managed-deployment` 时开发机仍可自由使用本地构建的 `axon-file-runtime` 镜像。
2. **存量测试机从旧 systemd 切换到新容器部署**：
   - 仅需停止并禁用旧 `axon-*.service` → 将旧实例的 `data/`（保留 `0600` 权限，必要时 `chown -R 1000:1000`）与 `seats.json` / 来源 JSON 放入新容器实例目录 → 执行 `./deploy.sh up`，幂等 `init` 会自动识别已有库与账号并跳过重设密码，平滑接管。
3. **升级失败回滚**：
   - 因为 `upgrade` 在停服后、启动新容器或跑迁移前，已经在宿主机 `./backups/` 生成了保留 `0600` 权限的完整 `./data` 归档，任何阶段失败只需执行 `./deploy.sh restore <归档路径>` 并改回 `.env` 中的旧镜像标签即可实现「程序镜像 + 沙盒镜像摘要 + 数据目录」三者配对回退。
