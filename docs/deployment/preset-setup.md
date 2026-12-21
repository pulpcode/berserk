# 构建打包与首次部署操作手册

本手册覆盖两项核心工作：
1. **打包侧**：如何在任意能访问网络（或企业私有源）的构建机上打出离线交付包（不依赖 GitHub Actions）；
2. **部署侧**：运维人员如何在目标 Linux 服务器（含纯离线内网、`x86_64` 或 `aarch64`）上完成首次初始化与启动验收。

---

## 一、在构建机生成离线交付包（打包通路）

主线与支线仓库共用仓库内置的 `scripts/release/pack-delivery.sh`。构建机只需安装并启动 **Docker**（及基础的 `bash`、`tar`、`gzip`、`python3`），无需依赖 GitHub Actions 或 `ghcr.io`。

> 注意：构建机 CPU 架构应与目标部署服务器一致（`x86_64` 服务器在 `x86_64` 机器打包，`aarch64` 服务器在 `aarch64` 机器打包），以保证镜像内原生二进制模块完全匹配。

### 1. 标准打包命令

在仓库根目录执行：

```bash
./scripts/release/pack-delivery.sh
```

若构建机访问海外官方源较慢，或位于仅有内网私有源的环境，可通过参数指定软件源镜像：

```bash
./scripts/release/pack-delivery.sh \
  --npm-registry https://registry.npmmirror.com \
  --debian-mirror https://mirrors.cloud.tencent.com \
  --pip-index-url https://mirrors.cloud.tencent.com/pypi/simple
```

### 2. 打包自动完成的动作与产物

脚本会自动依次完成：
1. 构建文件执行沙盒镜像 `axon-file-runtime:<版本>`；
2. 构建内置固定扫描规则的技能扫描镜像 `axon-skill-scanner:<版本>`；
3. 启动无网络只读探针容器，实测两个辅助镜像的权限隔离、语言运行库与扫描功能；
4. 将两个辅助镜像的精确 Image ID 写入镜像绑定清单，多阶段构建主应用镜像 `axon:<版本>`（自动构建前端静态资源并剔除开发测试依赖）；
5. 在 `dist-release/` 下输出自包含离线交付包 `axon-<版本>-<amd64|arm64>.tar.gz`（及 `.sha256` 校验文件）。

*(注：主线仓库的 `.github/workflows/publish-sandbox-image.yml` 只是面向开发者的云端自动化辅助，用于自动构建并推送公开镜像，与本地打包使用同一套 Dockerfile 定义。)*

---

## 二、在目标服务器首次部署

交付包根目录包含《运维操作手册.md》和《版本说明.md》，解压后可直接离线阅读。版本说明按交付清单生成，提取 CHANGELOG.md 中与打包版本完全匹配的章节。自定义版本缺少记录时会提示升级前确认兼容性。发布前请核对变更记录中的迁移要求。

### 1. 服务器前置要求

- Linux 服务器（Ubuntu、Debian、麒麟、统信、Rocky/CentOS 等均可，`x86_64` 或 `aarch64`）；
- 已安装并启动 Docker Engine 与 Docker Compose（`docker compose` 或 `docker-compose`）。
- 宿主机无需安装 Node.js、npm、Git 或 Python。

### 2. 解压交付包并准备配置

将离线交付包上传至目标服务器，解压到目标实例目录（示例 `/srv/axon/prod`）：

```bash
sudo mkdir -p /srv/axon
sudo tar -xzf axon-<版本>-<架构>.tar.gz -C /srv/axon
sudo mv /srv/axon/axon-<版本>-<架构> /srv/axon/prod
cd /srv/axon/prod
```

#### （1）填写 `.env`
```bash
cp .env.example .env
```
按现场环境编辑 `.env` 中的少量必要字段（未启用的可选字段保留 `KEY=` 空值即可，无需注释）：
- `PORT`：服务监听端口（默认 `4316`）。
- `LAB_LISTEN_BIND` 与 `LAB_PUBLIC_ORIGIN`：
  - **仅本机反代或 SSH 端口转发访问**：保持 `LAB_LISTEN_BIND=127.0.0.1`、`LAB_PUBLIC_ORIGIN=http://127.0.0.1:4316`；
  - **局域网通过服务器 IP 直连**：设 `LAB_LISTEN_BIND=0.0.0.0`、`LAB_PUBLIC_ORIGIN=http://<服务器IP>:4316`；
  - **通过 Nginx/Caddy 提供 HTTPS 服务**：保持 `LAB_LISTEN_BIND=127.0.0.1`（反代连本机端口），设 `LAB_PUBLIC_ORIGIN=https://<域名>`、`LAB_TRUST_PROXY=true`（会自动启用 `Secure` 登录 Cookie 与真实客户端 IP 限流）。
- 如无需文件与代码容器沙盒，可显式设 `LAB_EXECUTION_ENABLED=false`。

**浏览器扩展** 沿用 `LAB_PUBLIC_ORIGIN`，无需额外变量。启用登录后，用户按此地址打开工作台，从「设置 → 浏览器扩展」下载实例专用 ZIP。该地址只含协议、主机和可选端口，不带路径或末尾斜杠。更换协议、主机或端口后，即使版本号不变也需重新下载、替换本地扩展目录、重新加载并刷新工作台。HTTP 仅适合受信网络，登录凭据和扩展包可能被截获或篡改，生产优先使用 HTTPS。

#### （2）准备席位清单 `config/seats.json`
交付包的 `config/` 下自带两份模板：
- **普通日常业务实例**：`cp config/seats.example.json config/seats.json`，按实际业务编辑管理员与各业务席位的 `id`、`name`、`type`、`responsibility`（写几个席位就开通几个席位）。
- **六席演练与下达实例**：`cp config/seats.scenario.example.json config/seats.json`，并将演练对应的 `context.json` 与 `background.json` 放入 `config/`，在 `.env` 中设置 `LAB_CONTEXT_CONFIG=/config/context.json`、`LAB_BACKGROUND_CONFIG=/config/background.json` 及对应来源凭证环境变量。

### 3. 一键初始化并启动

在实例目录执行唯一部署命令：

```bash
./deploy.sh up
```

该命令会自动完成以下全部工作：
1. 创建 `./config`（`0700`）、`./data`、`./backups`，自动识别 CPU 架构、宿主机 Docker 权限组 GID、Docker 接口版本及 `./data` 真实宿主机路径；
2. 自动导入 `./images/` 下的离线镜像包；
3. 运行启动前预检（含主容器到沙盒兄弟容器的真实目录挂载读写校验）；
4. **首次初始化数据与密钥**：自动生成 `config/auth.env`（随机登录签名密钥，`0600`）与 `config/connector-keys.json`（连接器加密密钥，`0600`），按 `config/seats.json` 创建独立管理员和全部业务席位账号，生成随机强密码写入 `config/initial-credentials.json`（`0600`），并完成席位一致性对账；
5. 启动常驻服务容器并自动访问 `/api/health` 与 `/api/auth/session` 完成就绪检查。

> 若中途因端口占用或外部配置填错而中断，修正 `.env` 或 `config/` 后直接再次执行 `./deploy.sh up` 即可；首次初始化未完成时会继续核对清单。完成后的 `up` 不再改动账号和席位。若需显式应用初始预设，先停服再执行 `./deploy.sh init`，预设与已有账号冲突时会报错。

### 4. 交付凭据与配置模型

1. 查看并安全交付 `config/initial-credentials.json` 中的管理员与各席位初始密码，交付完成后**立即从服务器转移或删除该明文密码文件**（保留 `auth.env` 与 `connector-keys.json`）。
2. 在桌面浏览器打开服务地址，先使用独立管理员账号（默认 `system-admin`）登录，进入「设置 → 模型管理」配置模型平台与 API Key。
3. 登录任一业务席位发起一次读写工作区文件的对话，确认模型调用与沙盒执行均正常。
