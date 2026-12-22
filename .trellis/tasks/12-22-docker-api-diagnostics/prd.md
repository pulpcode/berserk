# 修复 Docker API 版本透传并补充脱敏诊断

代理桥接遗漏部署指定的 Docker API 版本，启动错误被统一转换，无法从服务端判断故障阶段。现场原因仍待复验。

在 execution/docker.ts、sandbox-network-proxy.ts 与 skills/scanner.ts 共用 Docker CLI 环境构造和受限诊断。保留扫描专用 HOME。初始化、挂载、启动、桥接与扫描失败只记录阶段、固定类别及退出码，不记录路径、原始输出、命令和环境变量。保持前台提示、网络权限、代理启动时机和失败清理行为不变，暂缓 P2。

通过模拟 Docker CLI、扫描失败与已有生命周期测试验证版本透传、隔离、清理和日志脱敏。运行 Axon 类型检查、lint 和测试。

## 验证结果

- Axon 全量 Vitest 在允许监听回环地址的环境中通过 2596 项，跳过 7 项。最终定向复测 execution、skills-import-scanner 和 skills-review 通过 294 项，跳过 4 项。
- 类型、依赖边界和 lint 检查通过，InteractionCard.tsx 存在两条既有警告。
- 使用临时 Docker CLI 替身验证桥接和 Python 扫描启动链路。未在现场 Docker 20.10.24 部署验证。现场可保持代理开启，分别执行本地文件读取与技能重扫，对照服务端 [docker] 日志的 stage、reason、code 和扫描报告。
