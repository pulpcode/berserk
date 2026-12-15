# 实施顺序
1. contracts/network、server/config、env-bootstrap、部署模板和说明定义部署策略与范围校验。
2. execution/sandbox-network-proxy 在解析和连接处落实策略，复用 network-address，保留容器隔离。测试代理分级、拒绝、DNS 及 CIDR。
3. session-service 传递分类，pi/approval-engine、interactions 契约和 Web InteractionCard 落实审批与展示。仅修正 file-tools 与 session-service 的过时描述。验证授权范围、旧历史和卡片。
4. 在 apps/axon 运行 typecheck、lint、Vitest --maxWorkers=2、构建和相关桌面测试。检查 git diff。无线上部署。
