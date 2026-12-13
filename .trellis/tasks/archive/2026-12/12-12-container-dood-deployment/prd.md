# 重构 DooD 容器化构建打包与部署运维体系

> 分支：`feat/container-dood-deployment`（基于 `main`）
> 定位：以「非 root 主应用容器 + 宿主机兄弟容器（DooD）+ 仓库自带离线打包通路」全面替代旧版宿主机 systemd 现场编译部署方案。

---

## 1. 目标（Goal）

消除主线与支线在部署交付上的巨大割裂，建立一套**主线开发与支线离线/信创交付共用**的标准容器化体系：
1. 主服务以非 root 容器运行，通过宿主机 Docker 启动平级沙盒与扫描兄弟容器（DooD），既具备标准容器交付与多模块联合编排能力，又无需 `--privileged` 特权 DinD 和运行时源码权限热补丁。
2. 解除代码中对 `linux/amd64` 平台、`ghcr.io` 域名、`http:` 单一来源及演练 6 席预设的硬编码锁死，原生支持 `amd64` 与 `arm64` 双架构以及 HTTPS 反向代理。
3. 提供不依赖 GitHub Actions 的仓库内置一键打包脚本，让运维在任何可连公网或私有源的构建机上都能打出完整离线交付包；GitHub Actions 仅作为调用同一打包通路的自动化辅助。
4. 将运维在现场的初始化、升级备份、回退恢复与日常账号管理收敛为「镜像自带非交互后台命令 + 宿主机 1 个简单入口脚本」，大幅降低交付与维护出错率。

---

## 2. 已确认现状与问题基线（Confirmed Facts）

1. **宿主机部署与兼容历史债**：
   - 根目录 `deploy.sh` 仅支持宿主机 systemd、要求目标服务器联网执行全量 `npm ci` + `npm run build`（`deploy.sh:72-73`），且创建了历史兼容软链 `experiments/harness-lab -> ../apps/axon`（`deploy.sh:68-69`）。
   - `deploy.sh:18-19,126-135` 与 `apps/axon/scripts/deploy-init.ts:32-37` 硬编码锁死 `--preset scenario` 演练 6 席及外部来源配置，普通业务实例与常规升级无法复用。
   - `docs/deployment/standard.md` 将单台测试机路径（`/home/ubuntu/axon/4316/`、`axon-4316.service`）写成了产品通用规范。
2. **平台、镜像仓库与配置硬编码限制**：
   - `apps/axon/src/server/sandbox-release.ts:4,20-25` 硬编码要求镜像匹配 `ghcr.io/pulpcode/berserk-file-runtime@sha256:...` 且进程必须为 `linux/x64`；`apps/axon/scripts/deploy-preflight.ts:20-23` 硬编码 `--platform=linux/amd64`，直接阻断 `linux/arm64`（`aarch64`）与离线/私服镜像启动。
   - `apps/axon/src/server/config.ts:144-198` 对多个可选环境变量不兼容空字符串（`.env` 出现 `KEY=` 空值行即启动报错）；`config.ts:173` 硬编码拒绝 `https://` 的 `LAB_PUBLIC_ORIGIN`；`apps/axon/src/server/auth.ts:34` 固定 Cookie `secure: false`，且 `apps/axon/src/server/app.ts:74` 未支持反向代理 `trustProxy`。
3. **沙盒挂载路径与历史命名遗留**：
   - 系统中仅有两处调用 `docker run --mount type=bind`：`apps/axon/src/execution/docker.ts:266-267`（工作区、执行日志、请求激活技能目录，含 `apps/axon/src/pi/capability-trials.ts:144` 的试用子目录，均位于主 `LAB_DATA_DIR` 下）和 `apps/axon/scripts/skills-scanner/semgrep-sandbox.py:30-31`（当前挂载系统 `/tmp/axon-skill-scan-*` 与容器内 `fixtures/skill-scanning` 源码目录，在 DooD 下宿主机不可见）。
   - 沙盒受控联网代理（`apps/axon/src/execution/sandbox-network-proxy.ts:507-549`）通过 `docker exec -i` 标准流隧道通信，不依赖跨容器挂载 Unix Socket，天然兼容 DooD。
   - 镜像名与容器标识仍沿用旧代号 `berserk-file-runtime`、`berserk-skill-scanner`、`berserk-*`、`io.berserk.harness.*`（`apps/axon/src/execution/docker.ts:135,146,207`、`semgrep-sandbox.py:34`）。
4. **运行时与运维接口约束**：
   - `apps/axon/src/spatial/worker.ts:11-15` 在工作线程内通过 `import('tsx/esm/api')` 加载同目录 `.ts` 模块，且多处服务按 `import.meta.url` 相对路径读取同目录 `.py` 辅助脚本（如 `docker.ts:20`、`files/service.ts:13`）；保留轻量 `tsx` 作为生产运行时依赖并剥离其余庞大 `devDependencies`（Playwright、Vitest、ESLint、TypeScript、Vite）可零风险瘦身镜像。
   - `apps/axon/scripts/access-admin.ts:59-61` 强制要求交互终端 TTY 输入密码并要求 `--service-stopped`，缺少供自动化脚本使用的非交互传密入口。

---

## 3. 核心需求（Requirements）

### R1. 非 root 主容器 + 宿主机兄弟容器（DooD）路径映射与命名统一
1. **非 root 同 UID 运行**：主应用镜像以非 root 用户（默认 `1000:1000`，与沙盒及扫描镜像默认运行 UID/GID 一致）运行，严禁使用 `--privileged` 或在容器内启动 `dockerd`。
2. **挂载目录收口与宿主机路径映射**：
   - 新增可选环境变量 `LAB_HOST_DATA_DIR`，表示宿主机上挂载到容器 `LAB_DATA_DIR` 的真实绝对路径。
   - 将技能扫描临时目录（`apps/axon/src/skills/scanner.ts:12`）收口到 `<LAB_DATA_DIR>/tmp/` 下，并在扫描镜像构建时直接内置只读扫描规则文件 `/opt/axon-scanner/rules.yaml`（构建与运行期校验规则 SHA256 摘要），使扫描器在 DooD 模式下只需挂载 `<LAB_HOST_DATA_DIR>/tmp/axon-skill-scan-*` 一个目录。
   - 当配置了 `LAB_HOST_DATA_DIR` 时，`docker.ts`（含 `CapabilityTrials` 子目录）与 `semgrep-sandbox.py` 自动将位于 `LAB_DATA_DIR` 下的容器路径转换为 `LAB_HOST_DATA_DIR` 下的宿主机路径后再传给 `docker run --mount`；不在 `LAB_DATA_DIR` 下的路径直接拒绝挂载并报错。未配置 `LAB_HOST_DATA_DIR` 时保持本地开发原路径行为不变。
3. **交付物与沙盒命名统一为 `axon-*`**：
   - 三个标准镜像统一命名为 `axon`、`axon-file-runtime`、`axon-skill-scanner`。
   - 沙盒容器名前缀改为 `axon-sandbox-`，Docker Label 改为 `io.axon.sandbox.instance` / `io.axon.sandbox.request`（初始化清理残留容器时兼容清理旧 `io.berserk.harness.instance` 标签）。
   - 执行镜像内辅助脚本目录迁移为 `/opt/axon/`（镜像内保留 `/opt/berserk -> /opt/axon` 只读兼容软链，`workspace-paths.ts` 同时硬拒绝 `/opt/axon` 与 `/opt/berserk`）。

### R2. 解除平台、镜像仓库与配置硬编码限制
1. **双架构与多来源镜像绑定校验**：
   - 升级 `release/sandbox-image.json` 清单结构与 `sandbox-release.ts` / 预检校验逻辑，同时管理 `axon-file-runtime` 与 `axon-skill-scanner` 两个辅助镜像，原生支持 `linux/amd64` 与 `linux/arm64`。
   - 移除 `process.platform !== 'linux' || process.arch !== 'x64'` 与固定 `ghcr.io/pulpcode/...` 正则限制；改为查询宿主机 Docker 守护进程实际架构匹配对应平台条目，同时兼容「远程镜像仓库 Digest（按需拉取）」与「本地离线打包写入的镜像标识 + Image ID 摘要（离线直接校验复用）」。
2. **容器与生产反代友好的配置解析**：
   - 在 `config.ts` 中将可选环境变量的空字符串（`""` 或纯空白）统一按未配置（`undefined`）处理，消除 `.env` 空值行启动报错。
   - `LAB_PUBLIC_ORIGIN` 同时支持 `http://` 与 `https://`；当为 `https://` 时登录会话 Cookie 自动启用 `secure: true`。
   - 新增可选 `LAB_TRUST_PROXY=true|false`（默认 `false`），开启时 Fastify 启用 `trustProxy`，保证反向代理后登录限流获取真实客户端 IP。

### R3. 不绑定 GitHub Actions 的仓库内置一键打包通路
1. **应用与辅助镜像标准化构建**：
   - 新增主应用 `Dockerfile`（基于 `node:24-bookworm-slim`，仅装 `python3`、`ca-certificates` 和 `docker` 客户端 CLI，多阶段构建前端 `dist/` 并剔除测试/编译类 `devDependencies`，仅保留生产依赖与 `tsx` 运行时）。
   - 更新 `axon-file-runtime` 与 `axon-skill-scanner` 的 Dockerfile，均支持通过构建参数覆盖 `DEBIAN_MIRROR`、`PIP_INDEX_URL`、`NPM_REGISTRY`。
2. **本地一键打包脚本 `scripts/release/pack-delivery.sh`**：
   - 运维或开发者在任意可访问公网或内网私有源的 `x86_64` / `aarch64` 构建机上执行一条脚本，即可按当前架构完成：构建 3 个镜像 → 运行沙盒与扫描真实探针验证 → 生成绑定当前镜像摘要的发布清单 → 导出自包含离线交付包（含离线镜像 tar、`docker-compose.yml`、宿主机 `deploy.sh`、`.env.example`、席位配置示例及 `release-manifest.json`）。
3. **GitHub Actions 退化为自动化辅助封装**：
   - 更新 `.github/workflows/` 工作流以复用上述仓库构建与校验逻辑，简化主线开发者的双架构构建与公开镜像发布，不引入任何仅限 GitHub 环境的专有约束。

### R4. 运维数据初始化、备份升级与日常账号管理（镜像内置命令 + 宿主机单脚本）
1. **镜像内置非交互后台运维命令**：
   - **环境预检（`preflight`）**：校验环境变量、Docker 连通性与架构、辅助镜像摘要就绪、非 root 沙盒试运行；当配置了 `LAB_HOST_DATA_DIR` 时，额外通过临时探针文件校验「主容器写入 → 沙盒容器挂载读取」往返一致，提前拦截挂载路径填错或宿主机权限拦截问题。
   - **通用数据初始化（`init`）**：支持传入任意合规 `seats.json` 清单（不再锁死 `scenario` 演练预设；演练清单仅作为可选模板之一）；自动生成缺失的 `auth.env`（`LAB_SESSION_SECRET`，权限 `0600`）与 R4 `connector-keys.json`（权限 `0600`）；幂等创建独立管理员与业务席位、同步职责文本与已启用来源的席位授权，将新建账号的随机强密码输出至 `0600` 的 `initial-credentials.json`（已存在且无冲突的账号跳过，保留原密码与在线会话），最后执行 `checkSeatDeployment` 校验。
   - **非交互日常账号管理**：扩展账号管理入口支持 `--password-stdin` 从标准输入传入密码（保留原有终端交互模式，不通过命令行参数明文传密），覆盖新增/更新账号、停用账号、重置密码与更新席位职责。
2. **宿主机唯一薄入口脚本（重写根目录及交付包 `deploy.sh`）**：
   - 全面替换旧版宿主机 systemd `deploy.sh` 及 `experiments/harness-lab` 兼容软链。
   - 脚本不含复杂业务逻辑，仅按顺序编排宿主机操作：建挂载目录与权限 → 自动导入离线镜像包（若存在）→ 调用一次性容器执行 `preflight` 与 `init` → 启动服务容器 → 轮询 `/api/health` 与 `/api/auth/session` 确认可用并打印版本回执。
   - **停服后宿主机挂载目录备份与恢复**：提供 `upgrade`、`backup`、`restore` 子命令；在 `docker compose stop` 停服、SQLite 完全刷盘关闭后，直接在宿主机对挂载的 `./data` 文件夹做**保留权限与属主（`0600`）**的打包备份至同级 `./backups/` 目录，支持配对回滚与离线迁移挂载。

### R5. 跨系统与跨服务器环境自动适配
1. 宿主机 `deploy.sh` 与 `docker-compose.yml` 自动处理 4 类常见现场环境差异：
   - 自动识别服务器架构（兼容 `x86_64/amd64` 与 `aarch64/arm64` 命名）；
   - 自动读取宿主机 `/var/run/docker.sock` 的用户组编号（`DOCKER_GID`）注入主容器 `group_add`，兼容不同 Linux 发行版；
   - 自动读取宿主机 Docker 服务端 `APIVersion` 注入 `DOCKER_API_VERSION`，向下兼容客户现场老版本 Docker；
   - 挂载卷默认兼容开启 SELinux 的国产系统（麒麟/统信）与 RHEL/CentOS 共享读写标记（`:z`）。
2. 更新仓库根目录 `.gitattributes`，强制 `*.sh`、`*.py`、`Dockerfile*`、`*.env*` 使用 `LF` 换行符，杜绝 Windows 环境检出编辑导致的 `CRLF` 脚本报错。

### R6. 部署与运维文档重构
- 重写 `docs/deployment/standard.md`、`docs/deployment/preset-setup.md`、`docs/deployment/operations-and-migrations.md`（并同步 `README.md` / `apps/axon/README.md` 相关段落），移除 `/home/ubuntu/axon/4316/`、`releases/current`、`experiments/harness-lab` 等旧测试机与 systemd 假设，以直白清晰的步骤说明本地打包、离线首次部署、日常账号运维、停服备份升级与回退流程。

---

## 4. 明确不纳入本次范围（Out of Scope）

- **不新增模型配置种子文件导入（如 `model-seed.json`）**：主线继续保持模型平台与 API Key 仅由系统管理员登录网页「设置 → 模型管理」配置。
- **不拆分或迁移 `collaboration.sqlite` 中既有的 `annotation_*` 标绘表**：保持现有数据库文件结构不变，不做破坏性拆库。
- **不建设纯断网构建机的 `.deb` / PyPI wheelhouse 离线源镜像仓**：约定构建打包机可访问公网或企业私有镜像源，目标部署服务器纯离线。
- **不引入 Docker-in-Docker（DinD）或 Kubernetes 编排**，也不保留旧版宿主机 systemd `deploy.sh` 双轨并存。
- **不针对手机端浏览器做任何额外适配**（严格遵循桌面浏览器平台定位）。

---

## 5. 验收标准（Acceptance Criteria）

- [ ] **AC1（DooD 路径映射与 `axon-*` 命名闭环）**：在配置 `LAB_HOST_DATA_DIR` 的非 root（`1000:1000`、无 `--privileged`）主容器模式下，文件读写工具、`bash` 执行、并行子专家（`subagent`）、专家试用沙盒（`CapabilityTrials`）、沙盒受控联网代理以及 R3 技能包静态扫描（`axon-skill-scanner`）均通过宿主机 Docker 正常创建 `axon-sandbox-*` 兄弟容器并完成读写与清理；当 `LAB_HOST_DATA_DIR` 故意填错时，`preflight` 在启动前准确拦截并报出挂载不一致错误。
- [ ] **AC2（跨架构与配置限制解除）**：`sandbox-release.ts` 与 `preflight` 在 `linux/amd64` 和 `linux/arm64`（含本地离线打包生成的 Image ID 清单及远程 Digest 清单）下均能正常完成校验，关闭沙盒（`LAB_EXECUTION_ENABLED=false`）时可在无 Docker 环境启动；`.env` 中存在空值可选变量行不报错；`LAB_PUBLIC_ORIGIN=https://...` 与 `LAB_TRUST_PROXY=true` 校验通过且正确设置 `secure` Cookie 与真实客户端 IP。
- [ ] **AC3（本地一键打包通路）**：不依赖 GitHub Actions，在本地直接运行 `scripts/release/pack-delivery.sh` 可成功构建 `axon`、`axon-file-runtime`、`axon-skill-scanner` 三个镜像，通过探针验证并产出完整的离线交付目录/压缩包（含镜像 tar、`docker-compose.yml`、`deploy.sh`、`.env.example`、`release-manifest.json`）。
- [ ] **AC4（通用幂等初始化、非交互账号管理与停服备份恢复）**：
  - 使用普通业务 `seats.json`（非演练 6 席）及演练 `seats.json` 分别执行初始化，均能自动生成 `0600` 的 `auth.env`、`connector-keys.json` 与 `initial-credentials.json` 并通过登录接口验证；重复执行初始化不覆盖已有密码、会话和数据，席位或角色冲突时准确报错退出。
  - 通过 `--password-stdin` 非交互创建账号、重置密码、停用账号正常工作且终端输出不含明文密码。
  - 执行 `deploy.sh backup` / `upgrade` / `restore` 时，先停服再将宿主机 `./data` 保留 `0600` 权限备份至 `./backups/`，恢复后服务与历史数据库正常启动（不触发权限过宽错误）。
- [ ] **AC5（跨系统兼容与仓库换行符防护）**：`deploy.sh` 通过 `bash -n` 校验，具备架构归一、`DOCKER_GID` 与 `DOCKER_API_VERSION` 自动探测及 SELinux 挂载兼容；`.gitattributes` 已配置脚本与 Dockerfile 的 `eol=lf` 规则；不再生成 `experiments/harness-lab` 软链。
- [ ] **AC6（代码质量门禁与文档对齐）**：`npm --prefix apps/axon run typecheck`、`npm --prefix apps/axon run lint`（含 `check-boundaries.mjs`）、`npm --prefix apps/axon run build` 与 `npm --prefix apps/axon test` 全量通过；`docs/deployment/*.md` 已同步更新且无旧测试机硬编码路径残留。
