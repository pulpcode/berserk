# R2 T2 · 页面观察验证

[逐次记录](t2-snapshot-results.json) · [原始页面与任务](framework-lab/lab.cjs) · [观察探针](../../../../../../apps/axon/tests/e2e/browser-snapshot.probe.ts) · [观察设计](../snapshot.md)

## 结论

Chromium 153.0.8010.12、1200 × 850、扩展 0.3.0。每个场景三次，每次使用新标签和新驱动连接。14 个主文档场景的 42 次运行全部找到预期原节点，78 个观察点通过动作资格、原节点和命中核验。余下 1 个同源 iframe 场景的 3 次运行均提示子框架未采集，未签发子框架引用。按原任务总量统计，主文档覆盖为 42/45。三次边界拦截单列。

本次验收发现目标的能力。测试专用 Worker 装载正式驱动与观察模块，先生成快照，再以原用例选择器独立取得真实节点 ID，与输出引用逐项核对。测试端 Playwright 负责推进页面到下一个观察点，不将选择器交给生产工具。没有验证模型自主选工具、实际派发或最终业务结果。iframe 在入口即检查边界，不进入框内执行第二步。原隔离实验允许进入子框架，统计口径不同。

| 场景 | 运行次数 | 观察点数 | 通过依据 | 最大输出字节 |
| --- | ---: | ---: | --- | ---: |
| react-query | 3 | 12 | 目标节点一致 | 132 |
| same-frame | 3 | 3 | 明确受限，无引用 | 57 |
| water-level | 3 | 3 | 目标节点一致 | 383 |
| water-list | 3 | 6 | 目标节点一致 | 397 |
| selenium-form | 3 | 9 | 目标节点一致 | 702 |
| datepicker | 3 | 6 | 目标节点一致 | 894 |
| range-key | 3 | 3 | 目标节点一致 | 680 |
| css-hover | 3 | 3 | 目标节点一致 | 373 |
| react-add | 3 | 6 | 目标节点一致 | 172 |
| react-check | 3 | 9 | 目标节点一致 | 402 |
| delayed-date | 3 | 6 | 目标节点一致 | 281 |
| tab-focus | 3 | 3 | 目标节点一致 | 274 |
| enter-submit | 3 | 6 | 目标节点一致 | 299 |
| editor | 3 | 3 | 目标节点一致 | 274 |
| event-trust-control | 3 | 3 | 目标节点一致 | 274 |

## 输出预算与安全边界

- 81 次观察从调用 observe 到紧凑文本生成，含 AX 获取、局部核验和整理。样本中位数 7.1 ms，最慢 34.4 ms。不含调试器附加、等待授权、额外引用复核、网络和模型耗时。输出中位数 274 字节、最大 894 字节，最多 40 个引用。字节数不能换算为真实模型账单。
- 另测 9 组断言，覆盖同名行、无法消歧及禁用控件、密码和自由输入值、遮挡、行节点复用、旧代次、同名替换、区域展开与过期、模态弹窗。均通过。裁剪场景按完整行保留说明，区域展开重新采集。
- 首轮发现日期输入框没有标注 click，TodoMVC 的原生复选框透明。已补输入框点击资格。透明复选框仅在有可见重叠标签、关联不冲突且实际命中原节点时通过。最终三轮使用原实验视口，另以 1440 × 1050 复跑三轮，结论一致。
- 真实 HTTPS 服务、临时登录、隔离 Chromium 和模拟模型共通过 25 组集成检查。工作台经 Pi 发起两次 browser_snapshot，仅一次明确授权，收到 s1、s2 两代过滤结果，结束后释放连接。集成副本预授测试站点权限，独立离线探针另测原包加载、版本和错误来源。侧栏连续查询、真实模型消耗及生产环境仍未验收。
- 四组单元与服务测试 14 项通过，生产 Web 构建、类型检查、依赖边界和离线包探针通过。Lint 仅有 InteractionCard.tsx 两条已有警告。未新增模型动作、自动滚动、跨框架操作或跨页自动恢复。

## 复跑

从 apps/axon 执行。FIXTURES 指向按 [input-lab 的 assets 清单](input-lab/replay.py)保存的原网页资源目录，保留相对路径。探针复用 framework-lab 页面与任务定义并校验已有基准摘要。独立测试的浏览器无需登录个人账号。

```sh
npm run build
npm run typecheck
npm run lint
npm test -- tests/browser-snapshot.test.ts tests/browser-channel.test.ts tests/browser-read.test.ts tests/chat-submissions.test.ts
node --import tsx tests/e2e/browser-package.probe.ts
node --import tsx tests/e2e/browser-snapshot.probe.ts "$FIXTURES" 3
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --control
```
