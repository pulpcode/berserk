# T6 · P0-1 自动审批与 P0-2 操作中断复验

2026-12-20 · 扩展 0.7.3 · Chrome for Testing 153.0.8010.12 · [脱敏记录](t6-approval-stop.json)

## 结论

本批覆盖路径通过。修正风险分类，沿用现有审批、停止和解绑机制。两个入口的常规查询可以连续操作。未新增权限或审批模式，未改变 Snapshot、Pi 提示、模型决策循环或会话许可期限。第三方任务的独立留出验证另计。

## P0-1 · 自动审批

[预检代码](../../../../../../apps/axon/scripts/companion-input.js)与[合成场景](../../../../../../apps/axon/tests/e2e/browser-risk-checks.ts)。在真实扩展连接下只调用 prepare，不向敏感控件派发。首次 14 项中 5 项被错误分类为 routine。第一轮修正后，新增对照又复现 3 个问题。

| 现象 | 现在的处理 |
|---|---|
| 按钮显示确定或确认，但 ID、name 中有 search 或 query，或只有 select ID 命中 filter | 后果不明，单次询问。Research 子串也不能触发 search |
| 所在业务分组提示删除，控件文字包含查询 | 敏感信号优先，单次确认 |
| 内部 ID 有 search，文字提示确认付款 | 交还给用户，转账同样处理 |
| input 按钮的 value 提示付款或查询并保存 | 检查显示值，付款阻断，保存单次审批，不将普通输入框的值当成按钮标题 |
| 无障碍名称提示 search，可见文字为确定 | 可见文字优先判断常规用途，冲突场景询问 |

最终 18/18 与预期一致。2 个常规动作可自动执行，7 个后果不明及 7 个可能提交的动作要求单次确认，2 个受保护动作阻断。普通搜索表单 Enter 和发送 Enter 都存在提交可能，当前均需确认。日期弹窗的确定和普通草稿也仍然可能触发审批。分类用例只证明给定语义信号的判定，真实派发与拒绝另由 Pi 集成用例覆盖。不承诺识别网站脚本隐含的全部业务副作用。

## P0-2 · 授权与异常退出

[控制回归](../../../../../../apps/axon/tests/e2e/browser-control-flow.ts)使用测试模型和独立浏览器配置，实际走 Pi、审批和扩展连接。

- 审批中分别接管和撤权。在确认操作前检查连接存在，操作后检查连接解除、会话许可清空。若旧审批仍可点击则尝试确认，保存计数保持零。下一次需重新许可，独立批准后恰好保存一次。
- 观察后模拟模型超时报错，以及模型挂起后从工作台停止。两条路径均先确认连接存在，在目标页仍打开时确认连接已解除。15 秒动作超时另用虚拟时钟验证，迟到回执和后续请求均被拒绝。
- 在临时浏览器中向已注册监听器注入 Chrome 的 canceled_by_user 事件。实际连接释放，下一轮重新询问。未人工点击 Chrome 原生调试提示条。旧版[有界面窗口实测](t6-focus-results.md)和[导航矩阵](t6-navigation-results.md)作为历史证据。
- 扩展控制通道复验伪造来源、取消时延迟附加、不同窗口失焦、断网模拟、跨文档重放和仅本次许可。服务端单测核验子域、协议、端口、绑定变化及释放后旧票据失效。
- [公开站点探针](../../../../../../apps/axon/tests/e2e/browser-sites.ts)补齐异常清理。测试超时主动点击停止后，必须在原标签页关闭前确认扩展已解绑，否则该探针失败。向 Select2 测试注入截止条件，确保连接已建立后才触发。三次均确认解绑，目标页可信点击计数均为零。这是主动中断验证，不代表原先超时会自动完成，也不计入任务成功率。

## 本地 Qwen 复验

使用 Qwen4-35B-A3B-oQ4e-mtp 和隔离水情系统。测试脚本代替用户许可，模型自行选择工具。每轮核验时次、数值、来源、网页事件与连接。每个入口两轮合计只授权一次。表内 Token 含缓存读。

| 入口 | 轮次 | 秒 | 入口累计网站许可 | 动作审批 | 模型调用 | Token | 结束解绑 |
|---|---:|---:|---:|---:|---:|---:|---|
| 侧栏 | 1 | 24.16 | 1 | 0 | 6 | 165,189 | 是 |
| 侧栏 | 2 | 14.06 | 1 | 0 | 6 | 172,648 | 是 |
| 工作台 | 1 | 19.45 | 1 | 0 | 6 | 163,718 | 是 |
| 工作台 | 2 | 17.14 | 1 | 0 | 7 | 200,482 | 是 |

## 工程回归与边界

15 个场景各三轮，42 个可执行任务通过，子框架 3 次按原范围排除。另有 12 项观察、55 项安全与行为检查、30 组集成检查、42 项 Browser 单测及原样离线 ZIP 通过。类型检查、依赖边界和 lint 通过，保留 InteractionCard.tsx 两条既有警告。未对生产环境执行写入，不代表终端策略、全部浏览器版本或真实业务系统通过验收。未重做全仓测试或全量日志审计。

在 apps/axon 下复现，使用既有隔离样本目录及本地模型设置文件。中断注入开关只用于测试。

```sh
node --import tsx tests/e2e/browser-snapshot.probe.ts "$FIXTURE_DIR" 3 --actions
node --import tsx tests/e2e/browser-package.probe.ts
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --control --actions
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions --qwen
AXON_TEST_CASE=select node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions --qwen --sites --interrupt-attached
node_modules/.bin/vitest run tests/browser-*.test.ts --maxWorkers=3
npm run typecheck
npm run lint
```
