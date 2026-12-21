# T1 · R2 检查点与主线合并回归

2026-12-21 · codex/axon-browser · 通过。仅覆盖 T1，网页划词与通用引用仍走各自的入口，统一留给 T2。

## 版本与冲突

- R2 检查点 11728d9a（扩展 0.7.5），规划 1e438b7d，合并 94a5a442。抓取 origin/main 后核对，远端 9b743c8f 已包含在本地 main 73aa15a6 中，本地另有 5 个提交。合并使用后者，保留双亲历史，未推送。
- server/app.ts 和 turn-routes.ts 同时保留浏览器参数、引用及定位校验，兼容仅带引用的消息。session/session-service.ts 保留浏览器权限和引用提示构造。
- web/Settings.tsx 保留安装入口、偏好及可访问标识。main.tsx 保留侧栏路由和工作台导航、QuoteProvider、资源折叠及网页入口。useChat.ts 用原始草稿比较新输入，在发送时组合浏览器与通用选项。保留已移除冗余状态提示的体验。
- Trellis 工作日志两条记录原编号均为 68，索引冲突且 journal-1 自动合并内容交错。保留 main 的 68–70，浏览器 R1 记录原文移至 journal-2 第 71 条，日期与提交不变。

## 执行结果

在 apps/axon 运行，Playwright 使用 Chromium，扩展探针使用 Chrome for Testing 153.0.8010.12。

| 检查 | 结果 |
| --- | --- |
| npm run build、npm run typecheck、npm run lint | 退出码均为 0。Vite 大包提示，InteractionCard.tsx:232 两条既有 React ref 警告，依赖边界通过 |
| npm test -- --maxWorkers=4 | 251 文件通过，1 跳过。2573 项通过，7 跳过，无失败 |
| npm run test:e2e -- quote-references.spec.ts browser-extract.spec.ts --workers=2 | 通用引用与批注 17、网页读取 12，全部通过 |
| npm run test:e2e -- workbench.spec.ts handoff.spec.ts --workers=3 | 工作台与交接 22/22 |
| npm run test:e2e -- prompt-suggestion.spec.ts work-activity.spec.ts --workers=2 | 输入建议与工作面板 28/28 |
| node --import tsx tests/e2e/browser-package.probe.ts | 原样离线 ZIP、扩展 ID、版本、能力和错误端口拒绝通过 |
| node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions | 21 条 PASS，含网页选区、撤权、跨标签隔离、原生侧栏显隐 |
| 同上追加 --qwen，AXON_LAB_SETTINGS 指向本地模型配置 | Qwen4-35B-A3B-oQ4e-mtp，4/4，见[逐轮事件](t1-qwen.jsonl) |

## 模型实测边界

两个入口各授权一次，分别完成南桥两天水位对比和切回 12 月 18 日翻页核实北湾站。侧栏 42.308、20.078 秒，工作台 20.101、18.012 秒。侧栏首轮先额外查询当天再设为前一天，符合原测试容许范围。每轮结束调试连接已释放。耗时仅代表本次本地测试。

Qwen 回归复用既有模拟水情站及测试预授权，侧栏路径使用独立加载的扩展侧栏页面。原生 Side Panel 显隐单独检查。全新安装、原生侧栏操作授权和完整交互验收留在 T4。未接入生产站点，未运行全部 Playwright 套件。
