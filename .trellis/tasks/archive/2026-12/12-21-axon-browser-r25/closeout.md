# R2.5 本地合并前检查

2026-12-21 · 基线 main 73aa15a6，交付代码 7e494b8d，扩展 0.8.1。冻结正式功能，允许本地快进合并。T4 仍为有条件通过，未在生产环境验收。

## 本轮复跑

在 apps/axon 执行以下检查。

| 命令 | 结果 |
| --- | --- |
| npm run typecheck、npm run lint、npm run build | 通过。InteractionCard 两条既有 ref 警告及构建体积提示 |
| npm test -- --maxWorkers=4 | 2580 通过，7 跳过 |
| npm run test:e2e -- quote-references.spec.ts browser-extract.spec.ts --workers=2 | 29/29 |
| node --import tsx tests/e2e/browser-package.probe.ts | 原样 ZIP、固定身份、版本、权限和错误端口拒绝通过 |
| node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions --control | Chrome 153，31 条 PASS，含跨文档重放、同意前隔离、目标改变、撤权、接管和断开 |

复核会话连接的站点、绑定、票据和拒绝终态，检查打包源站及 Dockerfile 的 extension、scripts 和运行依赖。独立目录 npm ci --omit=dev --offline 后成功生成扩展，未构建容器镜像。新增内容常见密钥模式扫描仅命中文件上传检查自身的正则。

## 保留边界

- [联合验收](research/t4-acceptance.md)和[拒绝后重发及备选任务](research/t4-denial.md)沿用此前本地 Qwen 证据，本轮未重复模型评测。拒绝后只允许新消息按需再次申请。
- 试点前用原样包手动加载，复核首次工作台 tabs 和陌生站点访问提示。此前工作台自动化使用预授 tabs 的临时副本。保留对重复查询、点击前中断、混合引用展开稳定性及模型回复长度的观察。
- [R2 陌生站点与既有 Issue #26–#29](../12-19-axon-browser-r2/research/t6-holdout.md)继续独立跟踪。未关闭外部 Issue，未启动 R3。
