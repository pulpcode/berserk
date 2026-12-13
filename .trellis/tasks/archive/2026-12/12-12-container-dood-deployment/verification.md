# DooD 部署修复验证记录

2026-12-12 在 `feat/container-dood-deployment` 工作区验证，基线为 `7c98106`。未替换测试机既有实例。

## 本地

- `npm test -- --maxWorkers=4` 在允许本机回环监听的环境下通过 2451 项，跳过 7 项。限制回环监听的沙箱会触发 `listen EPERM`。
- 全量测试后又调整了健康检查重试和交互密码提示顺序。最终复跑 `preset-deployment`、`execution/host-mount`、`skills-core`，11 项均通过。停服失败和初始化中断由本地模拟 Compose 配合真实 SQLite 验证。
- TypeScript、模块边界、前端构建、Shell 语法和 `git diff --check` 通过。Lint 保留 InteractionCard.tsx 的两条既有 Hook 警告，Vite 报告大分块提醒。

## Linux amd64 测试机

Docker Engine 26.1.3、Compose 2.27.1。使用独立目录、回环端口 14316 和 14317，两个应用容器均使用 UID/GID 1000。构建使用腾讯 Debian、PyPI 镜像源及 npmmirror，执行 `pack-delivery.sh --no-archive` 生成交付目录，实测导出并重新导入三个镜像的压缩归档。

- 留空 LAB_PUBLIC_ORIGIN 后可初始化，健康和会话接口可访问。实测 Docker 端口就绪早于 Node 监听，修复连接重置后的重试并验证。
- 运行时账号操作被拒绝。停服后用标准输入新增并停用业务账号。缺少连接器密钥时升级中止，未生成替代密钥。
- 使用同一代码加独立镜像标签和构建元数据模拟版本升级。通过 Docker inspect 核对升级和回退后的镜像，通过只读 SQLite 查询确认附加账号仍停用。未验证跨版本数据库迁移。
- 实例 A 同时运行主目录和试用子目录的真实执行沙盒。重启实例 B 后，两沙盒仍可读取各自写入的文件。验证离线绑定使用镜像 ID，真实 Semgrep 完成扫描。试用测试直接调用执行服务，未调用外部模型。
- 最终账号 CLI 用测试镜像附加更新文件验证，伪终端收到提示后立即输入两次密码，管理员账号保存成功且密码未回显。
- 验证后清理两个实例、网络、测试镜像、本次构建缓存和临时目录。既有 4315 与 4316 保持监听。

尚未在真实 arm64 主机验证。未执行外层交付目录压缩，也未在完全断网的主机独立部署。
