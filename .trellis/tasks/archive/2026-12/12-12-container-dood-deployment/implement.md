# 分阶段实施与验证计划（Execution Plan）

> 对应需求：[prd.md](./prd.md) · 技术设计：[design.md](./design.md)
> 分支：`feat/container-dood-deployment`（Base: `main`）
> 提交规范：所有 Git commit message 以中文为主体；Trellis 自动提交保持关闭，全部验证通过后审阅提交。

---

## 1. 阶段划分总览（5 个顺序可验证批次）

```text
Phase 1: 配置友好化、双架构镜像绑定解锁与 DooD 宿主机路径映射核心层
   │
   ▼
Phase 2: 镜像与沙盒命名统一为 axon-*、扫描器路径收口与三套 Dockerfile 标准化
   │
   ▼
Phase 3: 镜像内置非交互运维命令（preflight / 通用 init / --password-stdin 账号管理）
   │
   ▼
Phase 4: 仓库自带一键打包脚本（pack-delivery.sh）、宿主机薄 deploy.sh、Compose 与 CI 适配
   │
   ▼
Phase 5: 部署运维文档重写、单测/集成测试与本地真实打包 + 容器启动端到端验收
```

---

## 2. 各阶段文件级实施清单

### Phase 1：配置层容器友好化、双架构镜像绑定与 DooD 路径映射
1. **仓库换行符防护**
   - 修改 `.gitattributes`：新增 `*.sh`、`*.py`、`Dockerfile*`、`*.env*` 的 `text eol=lf` 规则。
2. **配置解析升级**
   - 修改 `apps/axon/src/server/config.ts`：
     - 对可选环境变量统一做空字符串归一（空白/空串按 `undefined` 处理）；
     - 新增可选 `LAB_HOST_DATA_DIR` 解析与路径合法性校验，存入 `config.execution.hostMountMapping`；
     - 新增可选 `LAB_SKILL_SCANNER_IMAGE` 与 `LAB_TRUST_PROXY` 解析；
     - `LAB_PUBLIC_ORIGIN` 允许 `http:` 与 `https:` 两种协议。
   - 修改 `apps/axon/src/server/app.ts` 与 `apps/axon/src/server/auth.ts`：
     - 支持 `trustProxy: Boolean(lab.config.trustProxy)`；
     - 当 `LAB_PUBLIC_ORIGIN` 为 `https://` 时，Session Cookie 自动启用 `secure: true`。
3. **DooD 路径映射纯函数**
   - 新建 `apps/axon/src/execution/host-mount.ts`：实现 `resolveHostMountSource(localRealPath, mapping)`，支持子目录精确替换与容器越界路径 Fail-Closed 拦截。
4. **解除单平台与单镜像源硬编码锁死**
   - 重构 `apps/axon/src/server/sandbox-release.ts` 与更新 `release/sandbox-image.json`：
     - 支持 Schema v2（双架构 `linux/amd64` + `linux/arm64`，同时包含 `runtime` 与 `scanner` 绑定，兼容读取旧 v1 结构方便平滑测试）；
     - 去除 `process.platform !== 'linux' || process.arch !== 'x64'` 与 `ghcr.io/pulpcode/...` 固定域名正则锁死，兼容远程 Registry Digest 与本地离线打包 `imageId`。

### Phase 2：`axon-*` 命名统一、技能扫描器 DooD 收口与三套 Dockerfile
1. **沙盒执行与工作区路径命名更新**
   - 修改 `apps/axon/execution-image/Dockerfile` 与 `apps/axon/execution-image/README.md`：脚本安装至 `/opt/axon/` 并建立 `/opt/berserk -> /opt/axon` 只读兼容软链；支持 `DEBIAN_MIRROR`、`PIP_INDEX_URL`。
   - 修改 `apps/axon/src/execution/docker.ts`、`apps/axon/src/execution/subagent-files.py`、`apps/axon/src/execution/workspace-paths.ts`：
     - 默认镜像名改为 `axon-file-runtime:java17-1`；
     - 容器名前缀改为 `axon-sandbox-`，Label 改为 `io.axon.sandbox.instance` / `io.axon.sandbox.request`（`initialize()` 兼容清理旧 `io.berserk.harness.instance` 容器）；
     - 辅助脚本调用路径切为 `/opt/axon/files.py` 与 `/opt/axon/command.py`；
     - `workspace-paths.ts` 同时硬拒绝 `/opt/axon` 与 `/opt/berserk`；
     - `RequestSandbox.start()` 挂载源通过 `resolveHostMountSource` 转换。
   - 同步更新断言了旧容器 Label 或 `/opt/berserk/...` 参数的模拟 Docker 单元测试。
2. **技能静态扫描器 DooD 适配**
   - 修改 `apps/axon/src/skills/scanner.ts` 与 `apps/axon/src/skills/service.ts`：
     - `SkillScannerOptions` 增加可选 `tempDir` 與 `env` 透传；`SkillService.open(dataDir)` 创建并清理 `<dataDir>/tmp`，将扫描临时快照收口至 `<dataDir>/tmp/axon-skill-scan-*`。
   - 修改 `apps/axon/scripts/skills-scanner/Dockerfile`、`Dockerfile.offline` 与 `semgrep-sandbox.py`：
     - 扫描镜像改名为 `axon-skill-scanner`，构建时内置只读 `/opt/axon-scanner/rules.yaml`；
     - `semgrep-sandbox.py` 支持 `LAB_SKILL_SCANNER_IMAGE` 及 `LAB_DATA_DIR` / `LAB_HOST_DATA_DIR` 挂载路径转换，镜像内已有 `/opt/axon-scanner/rules.yaml` 时无需再挂载应用源码目录。
3. **主应用镜像 `Dockerfile`**
   - 修改 `apps/axon/package.json`：将 `tsx` 从 `devDependencies` 移入 `dependencies`（确保 `spatial/worker.ts` 与服务端入口在剥离 `devDependencies` 后正常运行）。
   - 新建仓库根目录 `Dockerfile`（及 `.dockerignore`）：基于 `node:24-bookworm-slim`，安装 `python3`、`ca-certificates` 与 `docker` CLI 客户端（不含 `dockerd`），多阶段完成 `vite build` 与 `npm prune --omit=dev`，以非 root `1000:1000` 运行。

### Phase 3：镜像内置非交互后台运维命令
1. **升级预检命令（`apps/axon/scripts/deploy-preflight.ts`）**
   - 查询宿主机 Docker 真实架构匹配对应平台的 `runtime` 与 `scanner` 镜像（本地已命中 Image ID / Digest 直接离线通过，缺失远程镜像才按平台 `pull`）；
   - 执行非 root 沙盒试运行；
   - 若设置了 `LAB_HOST_DATA_DIR`，在 `<LAB_DATA_DIR>/tmp` 写入一次性随机令牌文件并由沙盒兄弟容器挂载校验，提前拦截挂载路径不一致或权限错误。
2. **泛化通用数据初始化命令（`apps/axon/scripts/deploy-init.ts`）**
   - 支持 `--manifest <seats.json>` 任意合规席位清单（保留 `--preset scenario` 作为指向演练示例清单的便捷别名，兼容已有调用）；
   - 自动生成缺失的 `0600` `auth.env`（`LAB_SESSION_SECRET`）与 `0600` `connector-keys.json`（R4 密钥文件）；
   - 幂等创建独立管理员与业务席位、输出 `0600` `initial-credentials.json`、同步席位职责及（当启用了外部配置时）来源席位授权，并完成 `checkSeatDeployment` 校验。
3. **扩展非交互账号管理与统一 CLI 入口**
   - 修改 `apps/axon/scripts/access-admin.ts`：新增 `--password-stdin` 非交互密码输入模式（保留终端交互模式）。
   - 新建统一运维命令入口 `apps/axon/scripts/axon-ops.ts`（并在 `apps/axon/package.json` 注册 `ops` 脚本）：整合 `preflight`、`init`、`account`、`seats-check` 及 `migrate` 子命令转发。

### Phase 4：仓库本地一键打包通路、宿主机 `deploy.sh`、Compose 与 CI
1. **新建标准部署模板与宿主机薄入口脚本**
   - 新建/放置交付模板（如 `deploy/docker-compose.yml`、`deploy/.env.example`）并重写根目录 `deploy.sh`：
     - `docker-compose.yml`：主容器 `user: "1000:1000"`、`group_add: ["${DOCKER_GID}"]`、无 `--privileged`，挂载 `/var/run/docker.sock`、`./data:/data:z`、`./config:/config:z`。
     - `deploy.sh`：自动完成架构识别、`DOCKER_GID` 与 `DOCKER_API_VERSION` 探测、`LAB_HOST_DATA_DIR` 注入，提供 `up`、`upgrade`、`backup`、`restore`、`account`、`status`、`down` 子命令；`backup` / `upgrade` / `restore` 严格执行「先 `stop` 停服 → 在宿主机对 `./data` 用 `tar -czpf` 保留 `0600` 权限打包至 `./backups/`」。
2. **新建仓库内置一键打包脚本 `scripts/release/pack-delivery.sh`**
   - 支持本地一键构建 `axon-file-runtime`、`axon-skill-scanner`、`axon` 三个镜像（支持覆盖软件源镜像参数），运行执行与扫描探针，写入镜像摘要清单，并导出自包含离线交付包 `dist-release/axon-<version>-<arch>.tar.gz`。
3. **更新 GitHub Actions 工作流**
   - 更新 `.github/workflows/publish-sandbox-image.yml`：对齐 `axon-file-runtime` / `axon-skill-scanner` 命名与双架构构建结构，作为仓库打包脚本的云端辅助调用方。

### Phase 5：测试补齐、端到端实测与部署文档重构
1. **单元与集成测试**
   - 新增/更新 `tests/host-mount.test.ts`、`tests/direct-access-config.test.ts`、`tests/preset-deployment.test.ts`、`tests/skills-import-scanner.test.ts` 等：
     - 覆盖 `LAB_HOST_DATA_DIR` 正常子路径/试用子路径映射与越界路径拒绝；
     - 覆盖空字符串环境变量兼容、`https://` `LAB_PUBLIC_ORIGIN` + `secure` Cookie + `LAB_TRUST_PROXY`；
     - 覆盖 `amd64` / `arm64` 及远程 Digest / 本地离线 `imageId` 预检与 `LAB_HOST_DATA_DIR` 探针失配拦截；
     - 覆盖普通业务 `seats.json` 与演练 `seats.json` 的幂等初始化、`connector-keys.json` 生成及 `--password-stdin` 账号管理。
2. **Shell 与本地容器化实测**
   - 对 `deploy.sh` 与 `scripts/release/pack-delivery.sh` 执行 `bash -n` 及宿主机备份/恢复权限保留测试（验证 `0600` 文件备份恢复后权限不变）。
   - 若当前环境 Docker 可用，实跑一次本地构建与 DooD 容器启动 + `/api/health` + 沙盒文件读写验证。
3. **重写部署与运维文档**
   - 更新 `docs/deployment/standard.md`、`docs/deployment/preset-setup.md`、`docs/deployment/operations-and-migrations.md`、`apps/axon/execution-image/README.md`、`apps/axon/scripts/skills-scanner/README.md` 及 `README.md` 相关说明，彻底清理 `4316` 测试机目录与 `experiments/harness-lab` 历史描述。

---

## 3. 验证命令清单（Validation Commands）

```bash
# 1. 类型检查、代码规范与模块边界检查
npm --prefix apps/axon run typecheck
npm --prefix apps/axon run lint

# 2. 前端生产构建检查
npm --prefix apps/axon run build

# 3. 全量单元与集成测试
npm --prefix apps/axon test

# 4. Shell 脚本语法检查
bash -n deploy.sh scripts/release/pack-delivery.sh
```

---

## 4. 风险点与回滚锚点（Risky Files & Rollback Points）

- **风险点 1**：修改 `/opt/berserk/` 为 `/opt/axon/` 及容器 Label `io.axon.sandbox.*` 时，需确保所有使用模拟 `DockerRunner` 断言命令参数的单测（`tests/execution/docker.test.ts`、`tests/pi/*.test.ts` 等）同步更新，且镜像内保留 `/opt/berserk -> /opt/axon` 软链。
- **风险点 2**：`config.ts` 空字符串归一时，确保 `loadServerConfig` 显式抹除 `LLM_API_KEY` 的既有安全语义及现有配置单测（`tests/direct-access-config.test.ts`、`tests/model-config.test.ts`）完全保持兼容。
- **风险点 3**：`package.json` 将 `tsx` 移至 `dependencies` 后，需确保 `package-lock.json` 一致，使得 `npm ci` 不报错。

---

## 5. 进入 `task.py start` 前的检查项

- [x] `prd.md`、`design.md`、`implement.md` 已完整落盘并通过收敛自检
- [x] 阻塞性开放问题已清零
- [ ] 向用户展示最终规划摘要并获得明确批准（批准后再运行 `task.py start 12-12-container-dood-deployment` 进入编码阶段）
