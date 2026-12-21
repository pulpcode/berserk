# T3 单步操作验证

[逐步结果及事件计数](t3-action-results.json) · [原始用例](framework-lab/lab.cjs) · [执行探针](../../../../../../apps/axon/tests/e2e/browser-snapshot.probe.ts) · [异常测试](../../../../../../apps/axon/tests/e2e/browser-action-checks.ts)

Chromium 153.0.8010.12，1200 × 850，隔离配置。15 个既有场景各执行三轮。主文档 14 项共 42/42 次满足原页面断言。按全部任务计算覆盖 42/45。same-frame 三次均明确返回子框架受限，没有签发引用或操作。R1 同源框架阅读能力保持独立。

测试 Worker 加载扩展正式驱动、观察和执行模块。固定步骤用测试选择器核对当前引用，模拟批准后通过扩展实际派发，最终独立读取页面结果。78 次动作全部派发，其中 30 次核对目标状态已满足，48 次仅报告派发，业务完成由测试端另验。该矩阵没有让模型选择工具，也不计审批耗时。

| 场景 | 页面通过 | 派发数 | 单步中位 ms | 最大回执字节 | 最大估算 Token |
| --- | ---: | ---: | ---: | ---: | ---: |
| react-query | 3/3 | 12 | 22.8 | 218 | 67 |
| same-frame | 受限 3/3 | 0 | — | — | — |
| water-level | 3/3 | 3 | 47.3 | 472 | 149 |
| water-list | 3/3 | 6 | 37.7 | 467 | 147 |
| selenium-form | 3/3 | 9 | 42.0 | 714 | 181 |
| datepicker | 3/3 | 6 | 67.9 | 963 | 403 |
| range-key | 3/3 | 3 | 43.0 | 737 | 189 |
| css-hover | 3/3 | 3 | 54.1 | 483 | 145 |
| react-add | 3/3 | 6 | 29.1 | 459 | 142 |
| react-check | 3/3 | 9 | 31.3 | 507 | 152 |
| delayed-date | 3/3 | 6 | 27.1 | 364 | 113 |
| tab-focus | 3/3 | 3 | 26.4 | 363 | 113 |
| enter-submit | 3/3 | 6 | 26.2 | 405 | 124 |
| editor | 3/3 | 3 | 31.3 | 340 | 105 |
| event-trust-control | 3/3 | 3 | 39.6 | 366 | 113 |

| 指标 | 中位 | P95 | 最大 |
| --- | ---: | ---: | ---: |
| 单步 ms | 34.1 | 64.74 | 82.81 |
| 任务 ms | 220.0 | 540 | 658 |
| 回执字节 | 432.0 | 963 | 963 |
| 回执估算 Token | 133.0 | 403 | 403 |

单步从发出测试 Worker 请求到收到回执，包括预检、输入和后续观察。任务计时另含初始观察、定位核验及固定等待。原始 ms 为观察数据，复用快照时不累加。Token 按模型可见文本和局部观察用 cl100k_base 估算，不含工具定义或历史，不代表 Qwen 实际用量。并行构建或检查会影响耗时。

## 边界与异常

- 继承 T2 九项观察检查。额外记录 15 条事件计数。复选、单选和开关已满足时均零派发，批准后替换节点零派发。两次独立翻页和两次按键各触发一次，重复领取翻页令牌均无事件。
- 部分输入一次，重试零次。模拟派发后丢失回执，页面收到一次，回执为 unknown，重放零次且暂停新动作。派发后观察失败保留 sent。
- 另断言页面及嵌套容器实际滚动、批准后撤权中止、密码框不暴露、含密码表单的提交受阻。修正无表单按钮默认 submit 和邻近密码标签导致的普通操作误拦。
- HTTPS 联调使用受控模型响应走真实 Pi 工具和审批链路。按页面事件核验自动查询一次、混合调用零次、拒绝保存零次、同意保存一次。独立检查离线 ZIP 加载、版本、能力及端口限制。
- 仅验证本地隔离页。未覆盖生产系统、真实模型自主规划、文件传输及跨页连续业务，不将本次数据外推为通用网站成功率。

## 复现

在 apps/axon 下执行。FIXTURES 按 [T2 资源说明](t2-snapshot-results.md) 准备，AXON_TOKENIZER_DIR 指向装有 js-tiktoken 的目录。

```sh
npm run build
npm run typecheck
npm run lint
npm test -- tests/browser-actions.test.ts tests/browser-channel.test.ts tests/browser-read.test.ts tests/browser-snapshot.test.ts tests/chat-submissions.test.ts tests/pi/approval-engine.test.ts tests/pi/approval-runtime.test.ts
node --import tsx tests/e2e/browser-package.probe.ts
AXON_TOKENIZER_DIR="$AXON_TOKENIZER_DIR" node --import tsx tests/e2e/browser-snapshot.probe.ts "$FIXTURES" 3 --actions
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --control --actions
```
