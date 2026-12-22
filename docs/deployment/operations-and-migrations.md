# 运行维护、配置与数据迁移手册

本手册说明 Axon 容器化实例在日常运维中的数据目录结构、账号与密码管理、停服备份与恢复、版本升级、反向代理配置及历史数据迁移命令。部署架构规范见 [Axon 部署规范](standard.md)，打包与首次部署见 [构建打包与首次部署操作手册](preset-setup.md)。

---

## 1. 数据目录布局

容器内持久化目录固定为 `/data`（对应宿主机实例目录下的 `./data/`）：

```text
./data/
├── model-settings.json                # 管理员在网页保存的模型平台与密钥（权限 0600，schema 9）
├── speech-settings.json               # 可选：管理员在网页保存的语音识别（ASR）配置与密钥（权限 0600，schema 1）
├── workspace-index.json               # 工作区与会话归属索引
├── .workspace-initialized             # 初始化标记
├── tmp/                               # 技能静态扫描与挂载预检的受控临时目录（与宿主机共享映射）
├── workspaces/<id>/
│   ├── AGENTS.md                      # 当前工作区指令（文件式 Memory）
│   ├── sources/                       # 工作区预置资料
│   └── files/                         # 席位持久工作目录（挂载至沙盒 /workspace）
├── file-storage/<id>/
│   ├── uploads/                       # 上传元数据与落盘路径
│   ├── staging/                       # 未完成传输暂存区（不对沙盒开放）
│   ├── downloads/                     # 聊天下载卡的不可变副本
│   ├── executions/                    # 持久命令日志（沙盒内只读挂载为 /logs）
│   └── subagent-artifacts/            # 并行子专家候选产物与摘要索引
├── collaboration/
│   ├── collaboration.sqlite           # 账号、席位、会话认证、任务协作、交付版本与回执（0600）
│   └── files/<id>/content             # 不可变交接副本（不挂载给沙盒）
├── capabilities/
│   ├── capabilities.sqlite            # 专家、组织技能包（R3）与连接器（R4）元数据
│   └── skill-packages/                # 已发布组织技能包的不可变内容块
├── request-skills/<requestId>/        # 单次请求激活的只读技能目录（沙盒内只读挂载为 /skills）
├── background/                        # 后台事件正文、输入/交付副本与预处理作业目录
├── sessions/                          # Pi 原生会话文件（JSONL）
└── subagents/<parent>/<child>/        # 内部子会话的 Pi 原生历史
```

---

模型平台首次写入时升级至 schema 9，旧配置按 API Key 模式读取。升级前停服备份数据目录。回退旧版本时同步恢复兼容的配置备份并核对已轮换或撤销的密钥，旧版不支持 HTTP 和免认证平台。参见 [模型平台连接](../../apps/axon/README.md#模型平台连接)。

## 2. 日常服务启停与日志查看

在宿主机实例目录下通过 `./deploy.sh` 操作：

```bash
./deploy.sh status      # 查看容器运行状态
./deploy.sh logs        # 查看实时容器日志
./deploy.sh restart     # 重启服务容器（注：修改 .env 后应执行 ./deploy.sh up 使新环境变量生效）
./deploy.sh stop        # 停止服务容器
./deploy.sh start       # 预检后按 .env 启动，恢复后会重新创建容器
```

---

## 3. 账号、密码与席位日常维护（非交互支持）

服务运行时，账号命令和显式初始化会拒绝执行，避免误停服务。所有离线账号变更命令均须在**停止服务容器后**执行，避免并发写入 SQLite。`./deploy.sh account` 封装了镜像内置的账号管理命令，既支持交互式终端隐藏输入，也支持 `--password-stdin` 从标准输入非交互传入密码（密码不出现在进程命令行参数或终端回显中）。

```bash
# 1. 先停止服务
./deploy.sh stop

# 2. 新增业务席位账号或重置已有业务账号密码（非交互传入密码）
printf '%s\n' 'NewStrongPass#2026' | ./deploy.sh account account \
  --username operator-a \
  --name 席位A用户 \
  --seat seat-a \
  --seat-name 席位A \
  --manage-tasks \
  --password-stdin \
  --service-stopped

# 3. 重置独立系统管理员密码
printf '%s\n' 'AdminStrongPass#2026' | ./deploy.sh account administrator \
  --username system-admin \
  --name 系统管理员 \
  --password-stdin \
  --service-stopped

# 4. 停用指定账号（立即注销其已有登录会话，保留历史记录）
./deploy.sh account disable --username operator-b --service-stopped

# 5. 若新增或停用了席位，同步更新 ./config/seats.json 后执行一次只读对账，再启动服务
./deploy.sh seats-check
./deploy.sh start
```

常用权限开关：
- `--manage-tasks`：允许创建、编辑、归档与重开公共任务说明（不授予读取其他席位私有文件或对话的权限）。
- `--view-work-overview`：允许在 `/overview` 查看跨席位公共工作摘要。
- `--control-scenarios` / `--no-control-scenarios`：显式授予或撤销演练导调控制权限。

---

## 4. 停服备份、常规升级与故障回退

### 4.1 宿主机停服备份（直接备份挂载的 `./data`）

执行以下命令会自动先停止运行中的 `axon` 容器（确保 SQLite 完全刷盘关闭），随后在宿主机将 `./data`、`config/auth.env` 和 `config/connector-keys.json` **完整保留 `0600` 文件权限与目录属主**打包到 `./backups/data-<时间戳>.tar.gz`：

```bash
./deploy.sh backup
```

备份包含签名与加密密钥，应按密钥管理要求限制访问。另行保存 `.env`、席位清单和外部配置。若停服或状态查询失败，备份和恢复都会中止。已初始化实例丢失密钥时，使用配套备份恢复，不能生成同名新密钥替代。

### 4.2 常规版本升级

1. 将新版本离线交付包中的 `images/axon-images-<架构>.tar.gz` 放入实例的 `./images/` 目录（在线镜像环境跳过此步）；
2. 更新实例 `.env` 中的 `AXON_IMAGE=axon:<新版本号>`（必要时对比 `.env.example` 补充新增配置项）；
3. 执行一键升级：
   ```bash
   ./deploy.sh upgrade
   ```
   若本次发布说明注明需要执行某项离线数据迁移（见第 6 节），可附加 `--migrate <迁移目标>`：
   ```bash
   ./deploy.sh upgrade --migrate connectors-r4
   ```
   升级和重复部署保留新增与停用的账号，不自动重放初始席位清单。需要严格对账时可运行 `./deploy.sh seats-check`。

   `upgrade` 会依次自动执行：导入新镜像 → 新镜像预检 → 停服 → 配套备份数据与密钥 →（可选数据迁移）→ 启动新容器与健康检查。

### 4.3 故障回退与备份恢复

若升级后需要回退到旧版本：
1. 将 `.env` 中的 `AXON_IMAGE` 改回升级前的旧版本号；
2. 使用升级时自动生成的备份包恢复数据及配套密钥。脚本校验备份后移除已停止的服务容器，将原数据与密钥移到 `./backups/pre-restore-<随机串>/`。旧版纯数据备份需提前备好对应的原密钥。随后 `start` 预检目标镜像，重新创建容器并检查健康状态：
   ```bash
   ./deploy.sh restore ./backups/data-<升级前时间戳>.tar.gz
   ./deploy.sh start
   ```

---

## 5. HTTPS 反向代理与跨系统适配说明

### 5.1 配置 Nginx / Caddy HTTPS 反向代理

推荐主容器保持绑定宿主机回环地址（`.env` 中 `LAB_LISTEN_BIND=127.0.0.1`、`PORT=4316`），并开启反代支持：

```dotenv
LAB_LISTEN_BIND=127.0.0.1
PORT=4316
LAB_PUBLIC_ORIGIN=https://axon.example.com
LAB_TRUST_PROXY=true
```

反代转发时请保留客户端 `Host`、`X-Forwarded-For`、`X-Forwarded-Proto` 请求头，并对 `/api/` 流式对话（SSE）关闭代理缓冲（如 Nginx 设置 `proxy_buffering off;` 与充足的 `proxy_read_timeout`）。

**启用对话语音输入（ASR）的前置要求**：
- 现代桌面浏览器将麦克风采集 API（`navigator.mediaDevices.getUserMedia`）硬性限制在安全上下文（`https://`、`http://localhost` 或 `http://127.0.0.1`）内。若内网正式实例需要启用语音输入，**必须按本节前置 HTTPS 反向代理**（可使用内部 CA 签发证书并导入席位机信任列表）；若仅在受控内网固定席位电脑临时走 HTTP 演练，需在客户端 Chrome/Edge 的 `chrome://flags/#unsafely-treat-insecure-origin-as-secure`（或企业组策略 `OverrideSecurityRestrictionsOnInsecureOrigin`）中将该内网地址加入白名单。
- 浏览器会将单次录音（上限 120 秒）封装为 16kHz 单声道 WAV（≤ 6 MiB）上传至 `/api/speech/transcribe`，请在反向代理中确保允许足够请求体大小（例如 Nginx 设置 `client_max_body_size 10m;`），且音频仅在 Axon 后端内存中代理转写、不落盘到 `./data/`。
- 未配置或停用语音识别服务时，主对话输入框自动隐藏麦克风按钮；独立管理员可在「模型管理」页面左栏「辅助能力 › 语音识别」随时配置、测试连接与热启停。

### 5.2 沙盒挂载与跨平台自动适配机制

- **DooD 路径映射**：`deploy.sh` 自动将宿主机 `./data` 的真实绝对路径通过 `LAB_HOST_DATA_DIR` 传入主容器；启动前 `preflight` 会创建一次性探针文件实测沙盒兄弟容器挂载读取是否一致。注意在 Windows WSL2 测试环境中，实例目录必须位于 Linux 原生文件系统（如 `/srv/axon`），不可放在 `/mnt/c` 等 Windows 挂载盘上（Windows 挂载盘不支持数据库所需的 `0600` 权限位）。
- **跨发行版自动适配**：`deploy.sh` 与 `docker-compose.yml` 已自动处理宿主机 `/var/run/docker.sock` 组 GID 探测、老版本宿主机 Docker `DOCKER_API_VERSION` 向下兼容，以及麒麟/统信/CentOS 等开启 SELinux 系统的 `:z` 共享卷标签。

---

## 6. 历史版本专项数据迁移参考

新部署实例无需执行任何历史迁移。从早期历史版本跨代升级时，可通过 `./deploy.sh upgrade --migrate <目标>`（或在本地源码 `apps/axon/` 下使用 `npm run ops -- migrate <目标> ...`）执行对应迁移：

| 迁移目标标识 | 适用历史升级场景 |
| --- | --- |
| `workspace` | W01-1 → 工作区索引 v1 |
| `seats` | 工作区索引 v1 → 任务/席位 v2 |
| `capabilities` / `capabilities-r2` | 早期会话 → R1/R2 专家能力库 |
| `administrators` | 认证库 schema < 19 → 独立系统管理员角色 |
| `skills-r3` | R2 → R3 组织技能包表结构初始化 |
| `connectors-r4` | 旧外部连接配置与凭据迁移入库（R4） |
| `director-sources` | 演练导演台多来源合并迁移 |
