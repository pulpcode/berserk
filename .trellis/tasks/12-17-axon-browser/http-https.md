# 浏览器伴侣 HTTP 与 HTTPS 部署兼容方案

基于[局域网预验证](research/http-lan-compatibility.md)，沿用现有 LAB_PUBLIC_ORIGIN，使用用户实际访问的完整来源。范围为已启用身份验证的桌面工作台。无需新增配置、单独分发服务、证书管理或 Agent 状态。

1. 服务端 app、turn-routes 和 session-service 依据已有配置校验后的来源开放安装包、操作路由和 Snapshot。保留身份校验、扩展来源、会话绑定、审批、撤权及 HTTPS Secure Cookie。无部署来源不开放。禁止从请求头推断打包目标。
2. build-companion 只接受规范的 HTTP 或 HTTPS 主机来源，保留端口匹配校验、iframe CSP 和主机范围。Settings 与 BrowserReference 支持两种协议。BrowserInstall 复用 UUID 回退，剪贴板不可用时支持手动复制。handoff 从扩展侧生成消息 ID。同步更新扩展补丁版本、安装说明和运维手册。
3. 用两种协议的实际 ZIP 核验清单、错误端口和协议拒绝，再在全新 Chrome 配置下分别验证下载加载、登录复用、网页刷新、Qwen 读取、拒绝后重发、查询、撤权与切回工作台。回归类型、构建、静态检查及相关测试。记录环境和未覆盖范围。

HTTP 仅用于受信网络。明文链路存在登录信息泄露和带 debugger 权限的扩展包被替换的风险，优先使用受信 HTTPS。迁移来源须重新下载并加载，不能自动跟随页面地址改变绑定。

## 回归发现的交接问题

两种协议下，原生侧栏创建后台工作台标签页后可能在首次探测失败时被销毁，后续重试和草稿交接中断。将原有目标选择、就绪探测与激活逻辑移至现有扩展 Service Worker，前台继续核验 iframe 来源和用户手势，后台只接受侧栏请求，工作台只接受本扩展后台的消息。无新权限、持久状态或额外重试策略。用全新配置验证实际草稿和激活状态。

[正式版本双协议回归记录](research/http-https-regression.md)
