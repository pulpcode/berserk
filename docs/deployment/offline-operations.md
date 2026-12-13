# Axon 离线运维操作手册

先读同目录的 [版本说明](版本说明.md)，核对架构、镜像标签和升级兼容性。本手册适用于使用本套 Compose 布局的实例。传统 systemd 部署或需要跨代迁移的旧库，请先取得对应迁移方案，不要直接覆盖。

## 1. 接收与校验

目标机需要 Linux、Bash、Docker Engine、Docker Compose v2、tar、gzip、sha256sum 和 curl。使用有权访问本机 Docker 和实例目录的运维账号。默认容器 UID/GID 为 1000:1000，建议使用相同身份部署，或由 root 执行部署脚本。预留镜像解压、数据库备份和恢复暂存空间。

在收到交付包的目录执行。将示例文件名换成实际文件名，校验失败立即停止。每次解压到新的空目录，保留原包与校验文件供回退。

```bash
uname -m
docker info
docker compose version
df -h .
PKG=axon-版本号-amd64.tar.gz
sha256sum -c "$PKG.sha256" && tar -xzf "$PKG"
cd "${PKG%.tar.gz}"
```

如交付的是已解压目录，直接进入该目录。按《版本说明》的命令核对内部镜像归档。下文以固定实例目录 `/srv/axon/prod` 为例。每个实例使用独立目录、不同目录名和端口。

## 2. 首次安装

在已校验的交付目录执行以下命令。目标目录必须尚不存在，父目录需可写。

```bash
mkdir -p /srv/axon
mkdir /srv/axon/prod && cp -a . /srv/axon/prod/
cd /srv/axon/prod
cp .env.example .env
cp config/seats.example.json config/seats.json
```

逐步执行，任何一步失败先排查。编辑 `.env`，保留包内的 `AXON_IMAGE`。默认仅本机访问 `http://127.0.0.1:4316`。局域网直连可设 `LAB_LISTEN_BIND=0.0.0.0`，并将 `LAB_PUBLIC_ORIGIN` 改为浏览器实际访问的完整来源，如 `http://192.168.1.20:4316`。HTTPS 反代时保留回环绑定，填写 HTTPS 来源，设 `LAB_TRUST_PROXY=true`，由可信代理设置 Host 和转发头。

按现场要求编辑 `config/seats.json`，保留管理员。首次启动前确认端口空闲。后续命令均在实例目录执行。

```bash
./deploy.sh up
./deploy.sh status
```

脚本导入镜像、预检挂载、初始化账号和密钥，再启动并检查服务。中断时排除故障后重试 `up`。初始化成功后重复执行不会重置账号。安全交付 `config/initial-credentials.json` 中的初始密码，随后移走或销毁该明文文件。保留 `config/auth.env` 和 `config/connector-keys.json`。用独立管理员登录「设置 → 模型管理」，配置现场可访问的模型服务和 API Key。

## 3. 日常操作与停服备份

- `./deploy.sh status` 查看状态，`./deploy.sh logs` 跟踪日志，按 Ctrl+C 退出日志。
- `./deploy.sh restart` 重启现有容器。修改环境配置后用 `./deploy.sh up`。用 `./deploy.sh seats-check` 核对席位。
- 账号操作先执行 `./deploy.sh stop`，再执行如 `./deploy.sh account administrator --username system-admin`，按提示输入两次密码。完成后执行 `./deploy.sh start`。
- 单独备份用 `./deploy.sh backup`，记录输出的归档路径。**备份后服务保持停止**，用 `./deploy.sh start` 恢复服务。
- 备份含 `data/`、`config/auth.env` 和 `config/connector-keys.json`。另行保管 `.env`、席位清单和外部配置。将备份和旧版交付包安全转存到其他磁盘。密钥丢失时恢复原件，不能用新生成的密钥替代。

## 4. 常规升级

安排停服窗口，暂停业务写入。确认旧版原包可用，新旧镜像版本标签不同。先校验新版交付目录，**不要把整个新目录覆盖到运行实例**。下例中 NEW 指向已解压的新版目录。逐条执行，出错立即停止。

```bash
cd /srv/axon/prod
NEW=/srv/axon/新版交付目录
umask 077
OLD=$(mktemp -d "$PWD/backups/release-XXXXXXXX")
echo "$OLD"
cp -p .env deploy.sh docker-compose.yml release-manifest.json .env.example "$OLD/"
for f in 运维操作手册.md 版本说明.md; do
  if [ -f "$f" ]; then cp -p "$f" "$OLD/"; fi
done
cp -a config "$OLD/"
mv images "$OLD/"
cp -a "$NEW/images" .
cp -p "$NEW"/{deploy.sh,docker-compose.yml,release-manifest.json,.env.example,运维操作手册.md,版本说明.md} .
grep '^AXON_IMAGE=' .env.example
```

记录 OLD 的完整路径。编辑原 `.env`，仅将 `AXON_IMAGE` 改为上面显示的新值，按需合入新增参数，保持实例目录、端口和挂载配置不变。

```bash
./deploy.sh upgrade
```

脚本导入镜像、预检、停服、备份、启动并验收。记录本次输出的 `backups/data-*.tar.gz` 完整路径，与 OLD 配对。只有版本说明明确要求迁移时才用 `./deploy.sh upgrade --migrate 目标名` 替代普通升级。若预检失败且尚未生成备份，恢复原部署文件和镜像目录，检查原服务状态，不要套用其他日期的数据库备份。

## 5. 回退

回退会撤销快照之后的业务变更。确认对应的旧版文件和升级前备份都在，先停止写入。下例两个变量必须改为第 4 节记录的实际路径。使用**新版脚本**恢复它生成的快照，成功后再换回旧版脚本。

```bash
cd /srv/axon/prod
OLD=/srv/axon/prod/backups/release-实际编号
SNAP=/srv/axon/prod/backups/data-实际时间戳.tar.gz
ls -l "$OLD/deploy.sh" "$SNAP"
tar -tzf "$SNAP" >/dev/null
./deploy.sh restore "$SNAP"
```

恢复失败时不要启动。成功后原数据和密钥暂存在 `backups/pre-restore-*/`。继续逐步执行。

```bash
cp -p deploy.sh "$OLD/new-deploy.sh"
mv images "$OLD/failed-images"
cp -a "$OLD/images" .
cp -p "$OLD"/{.env,deploy.sh,docker-compose.yml,release-manifest.json,.env.example} .
for f in 运维操作手册.md 版本说明.md; do
  if [ -f "$OLD/$f" ]; then cp -p "$OLD/$f" .; fi
done
grep '^AXON_IMAGE=' .env
```

核对旧版本号，若升级期间更改了席位或外部配置，从 OLD 中单独恢复相应文件。保留快照带回的密钥。若旧镜像已被清理，先执行 `docker load -i images/axon-images-amd64.tar.gz`（arm64 换对应文件名），再执行 `./deploy.sh start`。若旧版脚本的 start 只能启动已有容器，先将新版脚本复制到实例目录执行，再移走临时脚本。

```bash
cp -p "$OLD/new-deploy.sh" ./recovery-deploy.sh
./recovery-deploy.sh start
```

## 6. 每次启动后的验收

```bash
./deploy.sh status
curl -fsS http://127.0.0.1:4316/api/health
curl -fsS -o /dev/null http://127.0.0.1:4316/api/auth/session
```

端口按实际配置替换。确认健康接口返回 `{"ok":true}`，容器使用预期版本。用浏览器验证登录、席位、历史会话和沙盒文件读写。失败时查看 `./deploy.sh logs`，检查磁盘、目录权限、Docker 服务和镜像架构。停服失败或密钥缺失时先解决原因，切勿强行覆盖数据。
