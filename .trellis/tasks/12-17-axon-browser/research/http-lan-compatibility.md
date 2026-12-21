# Axon 浏览器扩展 · 内网 HTTP 兼容性验证

2026-12-21 · main 1f7002c3 · 扩展 0.8.1 · Chrome for Testing 153.0.8010.12 · 本地 Qwen4-35B-A3B-oQ4e-mtp

**原版无法安装。限定来源的实验副本跑通了下载、加载、登录复用、读取、拒绝、重新发送、批准查询与撤权。** 本次仅验证可行性，未更改正式代码、部署配置或发布包。

## 两组环境

工作台使用本机网卡实际 IPv4 的 HTTP 4610 端口，模拟南桥水情页使用同一 IP 的 4611 端口。用仅接受本机连接的 TCP 转发把 4610 接到回环 4609 的 Axon，浏览器直接访问局域网地址。未使用 TLS、域名映射、忽略证书、把 HTTP 标为可信来源或关闭同源检查。两组分别启动独立空白 Chrome 配置。使用测试部署数据副本，未操作生产系统。结束后关闭临时服务，删除数据副本，原 HTTPS 服务健康检查通过。

1. 原版。登录网页体验席，打开设置。浏览器报告 isSecureContext=false，crypto.randomUUID 为 undefined。「浏览器扩展」入口不可见，登录后直接请求 /api/extensions/chrome/version 和 /api/extensions/chrome/axon-0.8.1.zip 均为 404。此处已阻断安装，后续结果均来自实验副本。
2. 实验版。从 git archive 导出同一提交，在副本内仅匹配本次工作台精确 HTTP 来源，重新构建 Web 并启动服务。未预装扩展，未预授可选权限，未改 Cookie、审批、模型、工具反馈或侧栏代码。

## 临时调整范围

| 位置（apps/axon 下） | 实验改动 |
| --- | --- |
| src/web/Settings.tsx、BrowserReference.tsx | 设置入口和工作台引用入口允许测试来源。后者只调整入口，未跑工作台选页全流程 |
| src/web/BrowserInstall.tsx | 调用项目已有 random-uuid 回退实现。未测试剪贴板复制 |
| src/server/app.ts | 在测试来源注册版本和 ZIP 路由，保留认证条件 |
| scripts/build-companion.ts | 校验测试来源，生成 HTTP 主机匹配规则，保留精确来源校验及 frame-src |
| src/server/turn-routes.ts、src/session/session-service.ts | 放行该来源的操作连接路由和 Snapshot 初始化，保留扩展来源、登录、用户、会话和授权检查 |

## 单次实测证据

- 在设置中确认未连接，点击下载，解压原样 ZIP。SHA-256 为 acbe67a892b5c432abe25be59b8b54559964597eb8aae5b947534870ffafa929。通过 Chrome 自动化接口 Extensions.loadUnpacked 加载并核对固定 ID，刷新后显示已连接。自动化使用调试管道及扩展调试开关，未手动点击开发者模式或目录选择器。
- 用 Extensions.triggerAction 打开真实 Side Panel。iframe 位于工作台 /browser-companion，isSecureContext=false，直接看到已有工作空间与最近会话。仅在工作台输入过一次密码。业务页刷新后默认勾选保持，取消勾选再刷新也保持。重新勾选后进入新会话。
- 模型和工具记录与模拟页事件交叉核对如下。

| 用户步骤 | Pi 工具结果 | 页面与回复 |
| --- | --- | --- |
| 只读当前时次和水位 | browser_read 成功 | 12 月 18 日 08:00，南桥 6.42 米，无操作事件 |
| 请求切换到 12 月 17 日查询，按 Esc | browser_snapshot 返回拒绝 | 栏内许可卡片 360 × 271，默认当前会话，无独立控制窗。拒绝后事件为空，未同轮重试 |
| 重发同一消息，允许操作 | 新的 browser_snapshot、browser_set、browser_click、browser_read 均成功 | 批准前事件仍为空。批准后仅 set 2026-12-17、query 2026-12-17 各一次。结果表与回答一致，12 月 17 日 08:00，6.31 米 |
| 撤销操作许可 | 检查扩展会话存储 | control: 记录清空，网页关联入口仍在 |

## 决策边界

可沿用现有 iframe 与浏览器驱动继续评估。单独放开下载不足以启用操作。验证仅覆盖本机同 IP 不同端口，未覆盖独立客户端、陌生主机的首次 Chrome 站点授权、企业策略、其他版本、手动安装或部署镜像。未评估 HTTP 链路防篡改能力。涉及登录凭据及含 debugger 权限的安装包，生产仍建议使用受信 HTTPS。实验包不可用于交付。
