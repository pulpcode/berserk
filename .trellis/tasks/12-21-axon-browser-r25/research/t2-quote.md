# R2.5 T2 · 统一网页选文与通用引用

2026-12-21 · A2、A3 · codex/axon-browser · 基线 bdc20e5f

## 交付

- 选文通过原扩展消息通道追加到当前会话的引用草稿。复用通用编号、批注、折叠、历史回放与提交恢复。网页来源仅保存 host（可含端口），以原文快照回放，不保存完整 URL、标签 ID 或授权句柄。既有文本摘录仍按原样显示。
- 含网页选文的消息不建立网页读取或操作连接。服务端同时拒绝选文搭配 browserReadId 的请求。后续普通消息可沿用仍有效的授权。此规则不清除会话已有历史。
- 侧栏加载中收到选区时发现两个相邻组件共用 React key，导致引用栏重复渲染。给选文接收组件使用独立键后，单条和多条断言均通过。

![侧栏中两条网页选文与一条消息，第二条附批注，第三条折叠](t2-mixed.png)

## 验证

在 apps/axon 运行。扩展探针使用 Chrome for Testing 153.0.8010.12、隔离扩展副本、模拟水情站及可检查 Pi 输入的测试模型。原生侧栏开关单独检查，混合引用在加载扩展侧栏页的测试窗口中验证。

| 检查 | 结果 |
| --- | --- |
| npm run build、npm run typecheck、npm run lint、git diff --check | 通过。既有构建大包提示、InteractionCard.tsx 两条 ref 警告 |
| npm test -- --maxWorkers=4 | 2574 通过，7 跳过。补充服务端冲突请求断言后定向复跑 browser-read 与 composer-selections 两文件，16 通过 |
| npm run test:e2e -- quote-references.spec.ts browser-extract.spec.ts --workers=2 | 29 通过，覆盖消息及文件定位、批注、折叠、读取 |
| node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions | 22 条 PASS |
| node --import tsx tests/e2e/browser-companion.probe.ts --https --read --legacy | 22 条 PASS |

两条发送路径均验证以下行为。

1. 加载期间选文不丢失，连续追加、刷新、移除保留其他引用。超长选文提示，草稿按会话隔离。
2. 两条网页选文与一条消息混排，批注保留，默认显示两条，展开编号 1–3。检查 Pi 上下文，指定选文与批注各出现一次，私有查询参数未进入上下文，未提供浏览器工具。后续普通追问可读取最新水位。
3. 注入 HTTP 400 模拟拒收，草稿可重试。重试接纳后模拟模型失败，刷新后历史仅一组引用，草稿不回填。日志中的该次 400 为预期结果。

未重新打包扩展或更改权限。真实 Qwen、全新安装和双入口联合验收留在 T4。本次没有重启既有试用服务。
