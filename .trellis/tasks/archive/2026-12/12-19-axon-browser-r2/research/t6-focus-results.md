# T6 · 0.7.1 接管、失焦与链接回归

2026-12-20 · [审查起点](t6-navigation-review.md) · [方案](../design.md) · [验证数据](t6-focus-results.json)

## 先复现，再修复

在 macOS 使用 Google Chrome for Testing 153.0.8010.12，有界面、独立临时配置、真实扩展服务和 HTTPS 工作台。由脚本激活原生 Chrome 窗口、等待 600 毫秒再操作按钮。聚焦场景用模拟模型挂起会话，以隔离模型决策。使用调试命令验证实际连接，检查扩展存储中的会话许可及下一轮能否复用。未使用用户日常配置或人工鼠标。测试包仅为测试站点预授主机和标签权限，正式包权限未扩大。

0.7.0 两次基线均出现相同问题。直接点击接管成功，但先激活弹窗时失焦触发停止，弹窗在点击前已关闭，连接已解除而会话许可仍保留。基线遇此断言失败即退出。修订后有界面专项 8/8。

| 动作 | 0.7.1 结果 | 次数 |
| --- | --- | ---: |
| 切入其他浏览器窗口 | 断开，控制窗关闭，保留会话许可 | 1 |
| 复用许可后接管 | 无需重新确认，接管后撤权 | 2 |
| 直接接管 | 断开并撤权 | 1 |
| 先聚焦控制窗再接管 | 点击前已断开、许可仍在，接管后许可清除 | 3 |
| 先聚焦控制窗再关闭 | 已停止，保留会话许可 | 1 |

数据中 closed 是操作按钮之前的窗口状态，retained 是结束后会话许可是否仍在。首次修复试跑中，说明文字和按钮包含相同文案，旧测试文本定位存在歧义。改为按按钮角色和完整名称定位后复测。

## 改动与边界

- [连接](../../../../../../apps/axon/extension/control.js)与[控制窗](../../../../../../apps/axon/extension/control-prompt.js)分开处理停止和撤权。聚焦控制窗立即中止连接，保留停止后的按钮。导航中断和退出共用本连接的一次关联清理，保留原句柄复核。没有放宽后台操作，也没有合并审批前后的检查。
- [输入驱动](../../../../../../apps/axon/scripts/companion-input.js)在隔离环境仅监听本次可信点击，检查默认跳转是否被页面取消，随后释放监听。统一核验链接与 base 的有效窗口。[导航保护](../../../../../../apps/axon/extension/navigation.js)只在未收到导航证据时结束等待。已有请求和 SPA 变更优先，事后意外导航仍中断。没有取消证据时沿用五秒上限。异步业务结果需从新观察或读取中核验。
- 真实浏览器离线样例中，取消默认跳转且原位更新耗时 25 ms，取消后 pushState 耗时 186 ms。均仅点一次，并观察到新控件。默认指向其他窗口的链接被拒绝。耗时取单次执行阶段，未含模型和预检。探针初测未授予回放页 URL 读取权限，SPA 落地核验超时。只在临时测试包加入回放来源后复验通过。
- 未覆盖所有系统窗口管理策略、审批等待中手动接管及生产网站隐藏副作用。迟到跳转由事件序列单测试验。测试不能证明已发送的请求可以撤回。未重测上轮第三方网站通用成功率。

## 回归

本地 Qwen4-35B-A3B-oQ4e-mtp 使用独立的无头 Chrome 测试配置。侧栏以真实扩展页和嵌入式工作台运行。两入口的会话许可各覆盖 302 查询、SPA 详情和慢请求中途手动换页，共 6/6。干预时每入口只有一个慢请求，连接断开，无后续点击或新页数值。仅本次许可各完成一轮两次跳转，2/2，结束后 page、control、landing 记录均清空。未记录模型回复全文。

浏览器单元测试 6 文件 40 项通过，扩展回归 28 组通过。离线场景 42 项通过，3 项子框架按原范围排除，12 项快照和 37 项动作检查通过。正式 ZIP 安装和错误端口拒绝通过。类型检查和依赖边界通过，Lint 无错误，InteractionCard.tsx 原有两条警告。未执行仓库全量测试。

## 复跑

在 apps/axon 下依次运行。FIXTURES 使用 [T2 测试资源](t2-snapshot-results.md)，AXON_LAB_SETTINGS 指向本地模型配置。首条需桌面会话。建议不要在测试时人工切换窗口。

```sh
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions --control --focus
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions --control
node --import tsx tests/e2e/browser-package.probe.ts
node --import tsx tests/e2e/browser-snapshot.probe.ts "$FIXTURES" 3 --actions
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions --qwen --navigation
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions --qwen --navigation-once
node_modules/.bin/vitest run tests/browser-*.test.ts --maxWorkers=3
npm run typecheck
npm run lint
```
