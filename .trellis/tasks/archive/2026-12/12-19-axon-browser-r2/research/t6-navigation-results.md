# R2 T6 · 同源查询、授权延续与用户干预复验

**有明确目标的低风险查询通过本地验证，R2 整体验收仍为部分通过。** 两个入口均可从主页经过同源 302 到历史查询，再以 SPA 进入详情。人工换页会中断原执行。正式动作仍只对显式配置的本机隔离来源启用。没有增加 webNavigation 权限。

[方案](../design.md) · [逐项结果与模型调用统计](t6-navigation-results.json) · [上一版基线](t6-results.md) · [干预调研](user-intervention.md)

## 用户能看到什么

在侧栏或工作台选择「当前会话」，首次允许后可连续提问。只要目标仍是原标签、许可有效且观察到完整路径，点击查询链接后会重新观察，用户无需再授权。选择「仅本次」也能完成一条消息中的多次跳转，结束后不再保留派生授权。审批仍针对单次具体动作。

点击「我来操作」或取消 Chrome 调试会撤销操作许可。切走或失焦时终止本次连接。手动导航、跨源绕回、预期路径不一致、监测中断时不自动继续。手动换页后需重新关联页面、核对实际结果并发起新请求。没有实现一键恢复队列。对结果未知的写入不重试。

## 真实模型与完整产品链路

Chromium 153.0.8010.12、Puppeteer 25.16.0、扩展 0.6.1、本地 Qwen4-35B-A3B-oQ4e-mtp、Pi 原生工具、HTTPS 测试工作台及本地隔离站。使用 [双入口探针](../../../../../../apps/axon/tests/e2e/browser-query-flow.ts) 驱动浏览器与用户确认，模型决定调用和参数。侧栏使用扩展页及内嵌 Web，原生面板显示另由既有回归验证。各组独立启动，两个入口使用不同会话。

| 许可及请求 | 侧栏耗时 | 工作台耗时 | 断言结果 |
| --- | ---: | ---: | --- |
| 当前会话，第 1 轮历史查询 | 9.37 s | 9.33 s | 仅一次点击，跟随 302，落地页和回答均为南桥 6.37 米 |
| 第 2 轮详情 | 6.02 s | 5.99 s | 无重复授权，pushState 到指定路径，落地页和回答均为北湾 3.87 米 |
| 第 3 轮在慢查询期间人工换页 | 7.81 s | 7.30 s | 每入口只有一个慢请求。独立导航至另一同源页面，连接解除，关联消失，新页按钮未点击，回答未出现新页数值 |
| 仅本次，一轮内连续点击两次并读取 | 11.03 s | 10.35 s | 每入口一次确认，事件严格为历史查询、详情，核对 3.87 米。结束后检查 page、control 和 landing 记录均不存在 |

当前会话 6 轮共 22 次模型调用，累计 599,005 Token。每个入口仅一次网站授权，无额外动作审批。干预轮的工具记录止于点击，没有再次读取或点击。仅本次首次试跑首条模型记录为零用量，尚未出现许可窗口或工具调用，清理断言失败，原因未确定。原样重跑两入口通过，10 次调用累计 268,329 Token。两次动作间未另调 snapshot，第二次点击使用第一次回执中的新观察。Token 为各请求 totalTokens 之和，含重复上下文，不能等同于新增正文或计费量。

## 导航路径与权限边界

[原 20 场景](navigation-b.mts)每项 4 次，临时扩展分别有、无 webNavigation，共 160 次。复用 [正式路径判断](../../../../../../apps/axon/extension/navigation.js) 输入真实 CDP 事件，测试脚本为本地链接指定预期目标；此层没有执行完整产品的授权、存储或模型循环。两组判定相同。

| 判定 | 次数 | 场景 |
| --- | ---: | --- |
| 路径匹配 | 24 | 直接链接、同源多跳、锚点 |
| 同目标竞争也匹配 | 8 | 人工输入与 Agent 指向同一地址，无法判断是谁触发，属于已接受的低风险残余风险 |
| 中断 | 96 | 跨源绕回、换主机、POST、客户端跳转、meta、无 href 的 SPA、人工点击、地址跳转模拟、不同目标竞争、脚本跳转、返回、仅修改 history 状态 |
| 无可续期主框架路径 | 32 | 空闲往返、迟接入、空闲同源、子框架。未观察到路径不能证明中途一直同源 |

导航监听只能停止后续动作，不能保证阻止浏览器已发出的请求。未证明任意用户输入可检测。相同目标竞争、页面隐藏副作用、无导航事件的背景更新仍需核对业务对象。没有开放未知去向按钮、无明确目标的刷新、任意站点及子框架操作。

## 复用原场景与审查

- [Pi 模型矩阵](t6-matrix.mts)复用 15 项 × 3，页面达标 **36/45**，其中达标且正常收尾 30/45。上次为 39/45、33/45。本组通过测试适配器走原快照、操作和审批，不走导航许可 UI，不能将波动归因于导航改动。三项留出场景另计 9/9 达标，5/9 正常收尾。
- 同源子框架 3 次按原范围排除，日期选择器 3 次未达标。另有编辑器 1 次输出到达长度上限，React 勾选 2 次在快照后模型调用报错，未派发动作。独立追加复测各 3 次，编辑器 3/3，日期 0/3，React 勾选仍 3 次 provider 错误，具体原因未确定。追加复测不替换首轮数据。
- 确定性回归 42 次任务达标，3 次子框架明确排除，10 项快照与 33 项安全、状态检查通过。安装包离线加载和来源校验通过。Chrome 扩展回归 28 组通过，包含接管、失焦、断线、延迟附加、撤权和双入口读取等。
- [审批干预回归](../../../../../../apps/axon/tests/e2e/browser-control-flow.ts)首测保存计数为 1。历史审批标题也能匹配旧等待条件，不能证明修改发生于本次审批期间。改为等待当前可操作按钮后再更改目标属性，确认旧审批保存计数为 0，随后独立新审批累计为 1。这是测试时序修正。
- 路径复核检查首跳、每次重定向、主框架和加载标识，动作派发前清空引用，正文在返回前复核目标。操作派生文档独立于原始授权。仅当完整授权有效或已领取本次许可才能读取落地页。未人工点击 Chrome 原生取消栏，未实测生产终端、真实业务系统及全版本兼容性。
- TypeScript、构建、依赖边界和 7 个测试文件 39 项测试通过。Lint 无错误，InteractionCard.tsx 有两条既有 Hook 警告，构建有大分块提示。

## 复跑

在 apps/axon 下按[前次说明](t6-results.md)准备本地模型设置和分词依赖，先构建，命令逐条执行。AXON_LAB_SETTINGS 指向本机配置，不写入仓库。

```sh
D=../../.trellis/tasks/12-19-axon-browser-r2
npm run typecheck
npm run lint
npm run build
npx vitest run tests/browser*.test.ts tests/pi/subagent-policy.test.ts
node --import tsx tests/e2e/browser-package.probe.ts
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --control --actions
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions --qwen --navigation
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions --qwen --navigation-once
node --import tsx "$D/research/navigation-b.mts" 4
node --import tsx tests/e2e/browser-snapshot.probe.ts unused 3 --actions
node --import tsx "$D/research/t6-matrix.mts" unused 3
node --import tsx "$D/research/t6-matrix.mts" unused 3 react-check,editor,datepicker
```
