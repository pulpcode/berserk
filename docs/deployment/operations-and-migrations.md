# 运行维护、配置与数据迁移手册

本手册收拢 Axon（`apps/axon/`）在单机部署与日常运维中涉及的数据目录布局、账号与席位管理、执行沙盒与网络配置、外部接入参数，以及各代际数据迁移与回滚命令。实例目录结构与发布流程见 [Axon 部署规范](standard.md)，首次预设部署见 [Axon 预设部署操作手册](preset-setup.md)。

> 以下 `npm run ...` 命令默认在 `apps/axon/` 目录下执行。**所有离线维护与迁移命令均须在停止服务后执行，切勿对正在运行的数据目录操作。**

## 1. 数据目录布局

服务端持久化根目录由 `LAB_DATA_DIR` 指定（本地开发默认为 `apps/axon/.local/`）：

```text
<LAB_DATA_DIR>/
├── model-settings.json                # 网页保存的模型平台与服务端密钥（权限 0600，schema 7）
├── workspace-index.json               # 工作区与会话归属索引
├── .workspace-initialized             # 初始化标记
├── migrations/                        # 历史迁移记录
├── workspaces/<id>/
│   ├── AGENTS.md                      # 当前工作区指令（文件式 Memory）
│   ├── sources/                       # 工作区预置资料
│   └── files/                         # 席位持久工作目录：上传、脚本、中间文件与成果
├── file-storage/<id>/
│   ├── uploads/                       # 上传元数据与落盘路径
│   ├── staging/                       # 未完成传输暂存区（不对 Agent 开放）
│   ├── downloads/                     # 聊天下载卡的不可变副本
│   ├── executions/                    # 持久命令日志（容器内只读挂载为 /logs）
│   └── subagent-artifacts/            # 并行子专家候选产物与摘要索引
├── collaboration/
│   ├── collaboration.sqlite           # 任务协作、交付版本、准备单与回执
│   └── files/<id>/content             # 不可变交接副本（不挂载给沙盒）
├── background/                        # 后台事件正文、输入/交付副本与预处理作业目录
├── sessions/                          # Pi 原生会话文件（JSONL）
├── subagents/<parent>/<child>/        # 内部子会话的 Pi 原生历史
└── agent/                             # 受限内核目录
```

- 备份数据时应先停服，完整备份整个 `LAB_DATA_DIR`。
- 通用指令和内置技能位于 `apps/axon/fixtures/common` 与 `apps/axon/fixtures/skills`；服务不会自动读取开发机全局配置或仓库根目录的 `AGENTS.md`。

## 2. 账号与管理员维护

正式运行默认启用登录模式（`LAB_AUTH_MODE=login`）：一个业务账号固定绑定一个席位；系统“管理员”使用独立账号（账号级 `account_roles`），不绑定业务席位、不访问公共任务空间。

| 认证环境变量 | 默认值 / 说明 |
| --- | --- |
| `LAB_AUTH_MODE` | 默认 `login`（缺签名密钥或启用账号时拒绝启动）；设为 `test` 仅用于独立测试数据的匿名/测试席位模式 |
| `LAB_SESSION_SECRET` | 至少 32 字符随机签名密钥；首次开通自动写入被 Git 忽略的 `.env.auth.local`，禁止提交仓库 |
| `LAB_SESSION_HOURS` | 默认 `8`（绝对登录有效期，不限制 Agent 单轮执行时长） |

### 初始化与独立管理员

全新目录初始化并开通系统管理员（密码均由交互终端隐蔽输入，不接受命令行参数或管道，无默认密码）：

```bash
# 全新、尚未初始化的登录数据目录
npm run access:admin -- initialize --data-dir /绝对路径/数据目录 --service-stopped
npm run access:admin -- administrator --data-dir /绝对路径/数据目录 --username system-admin --name 系统管理员 --service-stopped
```

`capabilities:admin grant|revoke|list` 兼容管理同一系统管理员角色。

### 业务账号与席位能力

开通或更新业务账号（同用户名再次执行将重置密码与能力并使旧登录失效，不能通过此命令换席位）：

```bash
npm run access:admin -- account \
  --data-dir /绝对路径/数据目录 \
  --username operator-a \
  --name 席位A用户 \
  --seat seat-a \
  --seat-name 席位A \
  --manage-tasks \
  --service-stopped
```

常用能力参数与维护命令：
- `--manage-tasks`：授权创建、编辑、归档与重开所有公共任务说明（不授予读取其他席位文件/会话的权限）。
- `--view-work-overview`：授权在 `/overview` 查看跨席位公共工作摘要（默认关闭，不授予交接正文或私有对话访问）。
- `--control-scenarios` / `--no-control-scenarios`：显式授予或撤销场景演练控制能力（默认关闭，实际入口仍校验 `simulation.directorSeatId`；省略时保留既有授权）。
- 维护席位名称与职责文件（不改密码、不注销会话）：
  ```bash
  npm run access:admin -- seat \
    --data-dir /绝对路径/数据目录 \
    --seat seat-overall \
    --seat-name 总体席 \
    --responsibility-file fixtures/seat-responsibilities/overall.md \
    --service-stopped
  ```
- 停用账号：`npm run access:admin -- disable --username operator-b --data-dir /绝对路径/数据目录 --service-stopped`
- 备份并重置数据目录（仅保留模型设置）：`npm run access:admin -- reset --data-dir /绝对路径/数据目录 --backup-dir /绝对路径/独立备份目录 --service-stopped`
- 核对席位清单与配置：`npm run seats:check -- --manifest /实例配置/seats.json --data-dir /实例数据/data`（详见 [Axon 部署规范](standard.md#席位配置与部署核对)）。

> 正式登录模式请移除旧测试变量 `LAB_TEST_SEATS`，两者不可同时启用。

## 3. 执行沙盒、镜像与网络访问

### 执行镜像与容器资源

应用宿主运行在普通用户下，文件工具与脚本执行在每请求独立的无网络、非 root、只读根目录 Linux Docker 容器内完成（只挂载当前席位工作目录与只读 `/logs`；API Key、会话库与工作区索引留在宿主）：

```bash
# 本地源码构建执行镜像（正式部署由 deploy.sh 按 release/sandbox-image.json 拉取锁定镜像）
docker build -t berserk-file-runtime:java17-1 execution-image
```

R3 技能静态扫描使用独立的无网络扫描镜像 `berserk-skill-scanner:r3-semgrep-1.182.0`，构建与规则说明见 [scripts/skills-scanner/README.md](../../apps/axon/scripts/skills-scanner/README.md)。

### 监听地址与发布静态文件检查

- 默认监听回环地址（`127.0.0.1`），日常可通过 SSH 端口转发访问：
  ```bash
  ssh -N -L 4315:127.0.0.1:4315 <server>
  ```
- 若需内网/受控测试环境通过 IP 直连，仅允许在正式登录模式下显式配置 `LAB_LISTEN_HOST=0.0.0.0` 与 `LAB_PUBLIC_ORIGIN=http://服务器IP:端口`；匿名测试模式禁止开启外部监听，长期公网服务应配置 HTTPS。
- 构建与发布包必须包含 `apps/axon/public/`（Vite 会将其复制到 `dist/`）；上线后需校验 `/brand/axon-app-icon.svg`、`/brand/axon-wordmark.svg` 与 `/favicon.ico` 的返回状态与内容类型。

## 4. 后台信息处理、多源上下文与连接器配置

### 后台信息处理与席位投递

1. 复制 `apps/axon/config/background.example.json`（或四席位示例 `fixtures/background-seat-routing.example.json`）到受控本地路径，在环境文件设置 `LAB_BACKGROUND_CONFIG=/绝对路径/background.json` 及对应来源凭证环境变量（至少 24 字符随机令牌）。
2. 停服备份后授予账号或席位信息处理中心权限（`manage` 或只读 `view`）：
   ```bash
   npm run background:admin -- grant \
     --data-dir /绝对路径/数据目录 \
     --source material-feed \
     --account a \
     --permission manage \
     --service-stopped
   npm run background:admin -- list --data-dir /绝对路径/数据目录 --service-stopped
   ```
3. 外部系统接入接口使用 `Authorization: Bearer <来源凭证>`：
   - `POST /api/integrations/:sourceId/uploads`（`{name,size}`）与 `PUT /uploads/:uploadId/content`（`application/octet-stream`）
   - `POST /api/integrations/:sourceId/events`（`{sourceMessageId,title,text,uploadIds?,subjectId?,occurredAt?}`，同键同内容幂等、同键异内容返回 `409`）
   - `GET /api/integrations/:sourceId/events?sourceMessageId=...`

### 多源上下文查询与地图配置

- 复制 `fixtures/context-config.example.json`（或 `fixtures/context-seat-routing.example.json`）到受控本地路径，并设置 `LAB_CONTEXT_CONFIG=/绝对路径/context.json` 及对应查询令牌环境变量。
- 地图底图覆盖配置位于 `LAB_CONTEXT_CONFIG` 顶层的 `map` 字段，详见 [地图底图配置说明](../../apps/axon/docs/map-basemaps.md)。
- 本地模拟上下文服务通过 `npm run mock:context` 单独启动，详见 [scripts/mock-context/README.md](../../apps/axon/scripts/mock-context/README.md)。
- 仅含特情的裁剪版实例通过 `AXON_EDITION=intel-only` 启动，配置示例见 [模块边界与目录结构](../architecture/module-boundaries.md#启动仅含特情的版本)。

### 连接器外置加密密钥（R4）

保存连接器或远程 MCP 的新增秘密前，需通过 `LAB_CONNECTOR_KEY_FILE` 指向数据目录之外、权限 `0600` 的密钥文件：

```json
{
  "activeKeyId": "r4-v1",
  "keys": {
    "r4-v1": "<32字节随机密钥的Base64>"
  }
}
```

缺密钥文件时服务端拒绝保存秘密，不降级明文存储。

## 5. 历史版本数据迁移与回滚

升级涉及数据 Schema 变更时，**务必先停服 → 执行 `--dry-run` 检查 → 使用尚不存在且位于数据目录之外的 `--backup-dir` 执行 `--apply --service-stopped`**。回退时必须将对应旧版本程序与迁移前完整备份配对恢复，保留升级后活动数据另行核对，不要用旧程序直接打开新库。

| 迁移场景 | 命令（先 `--dry-run`，确认后再 `--apply --service-stopped`） | 说明 |
| --- | --- | --- |
| W01-1 → 工作区索引 v1 | `npm run migrate:workspace -- --data-dir <DATA> --backup-dir <BAK> --dry-run` | 不重写原生会话文件 |
| 工作区索引 v1 → 任务/席位 v2 | `npm run migrate:seats -- --data-dir <DATA> --backup-dir <BAK> --dry-run` | 仅增归属与文件目录；自定义默认席位可传 `--seat-id` |
| 独立系统管理员（认证库 schema 19–24） | `npm run migrate:access:administrators -- --data-dir <DATA> --backup-dir <BAK> --dry-run` | 保留原有账号与显式授权，不自动创建管理员 |
| R2 → R3 组织技能包 | `npm run migrate:skills:r3 -- --data-dir <DATA> --backup-dir <BAK> --dry-run` | 可重入，不改旧 `revisionId`/`digest` 或原生会话 |
| R4 连接器与凭据入库 | `npm run migrate:connectors:r4 -- --data-dir <DATA> --backup-dir <BAK> --context-config <CTX> --background-config <BG> --credential-file <ENV> --dry-run` | 使用外置密钥时附加 `--key-file <KEY>`；多环境文件可重复 `--credential-file` |

模型配置文件 `model-settings.json` 兼容读取旧 schema 1–6，管理员在「设置 → 模型管理」首次保存时自动迁移为 schema 7（保留稳定 ID 与已存密钥；曾仅靠环境变量提供密钥的旧平台需由管理员在页面补填 API Key）。
