# 实施顺序与验证 · 待审

1. 在 `main@f697cd7` 和候选版使用同一运行时、真实 HTTP、合成正文与 Pi 测试模型。4316 观察版记录作为复现线索，分别采集主线和候选版实际基线。测量用测试侧探针，不把观察日志带上主线。
2. 在 contracts、Pi 对 Web 的事件生成、server 路由和 web API 贯通能力协商；随后更新 `useChat` 的普通文本归并。测试新旧前后端交叉组合、多块、工具前后续写、结束校准、隐藏字段、试跑检查点与后台生成阶段。
3. 分开处理输入框提示与原请求恢复。桌面 Chrome 主动断开已受理的流，观察同请求活跃、终态、读失败与认证失败。检查首事件前断线、停止、切换会话后迟到的 GET，记录 POST 次数。
4. 在 `experiments/harness-lab/` 运行类型检查、lint、构建与针对性回归。

```sh
npm run typecheck
npm run lint
npm run build
npm test -- --run tests/server.test.ts tests/pi/chat-projection.test.ts tests/pi/capability-trials.test.ts tests/web/api.test.ts
npm run test:e2e -- tests/e2e/chat-streaming-render.spec.ts tests/e2e/chat-stream-subscription.spec.ts tests/e2e/chat-status.spec.ts tests/e2e/result-ui.spec.ts
```

## 复测矩阵

| 分组 | 控制条件 |
| --- | --- |
| 分段与突发 | 32 KiB 分 32 段；间隔 18 ms 对比连续输出。持续读取。 |
| 持续读取与慢读取 | 同一 32 KiB 分 96 段，间隔 10 ms；按商及余数分配字节。固定接收缓冲，比较持续读取与响应头到达后暂停 1.8 秒。 |
| 长历史与断线 | 在固定合成历史中重复短回复，单列终态快照大小；桌面端中途断读，验证同一请求从活跃到终态。 |

每组建议重复 5 次。记录每类 SSE 帧个数和字节、交给 HTTP 写入和客户端实际收到的字节、最大单帧、终态帧、待写峰值、销毁前待写字节、关闭原因、读到的最后事件和最终内容。提前断线样本单列；传输量用相同负载的完整消费对照。如果旧版在该负载总是中断，额外通过测试侧完整编码事件统计理论字节，并与实际交付值分栏报告。

普通文字追加额外携带的累计投影须为零；以正常消费的传输字节、同条件的断流次数与峰值判定改善。仍超阈值时记录具体事件和前序积压，区分正文、结构更新和大终态。隐藏提示不能计作传输修复成功。

协议/渲染与提示策略可分别回退。新旧版本漏字时恢复原事件模式，从权威快照校准在途会话。复测后另审订阅重连和缓冲策略。
