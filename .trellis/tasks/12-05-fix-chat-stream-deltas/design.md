# 技术设计

## 主线定位

[Pi 事件生成](../../../experiments/harness-lab/src/pi/lab.ts) 在文字更新时先发 `text.delta`，随后对同一更新生成 `assistant.updated`。[公开投影](../../../experiments/harness-lab/src/pi/chat-projection.ts) 的文本同时存在于展示字段和内容块，长回复会反复传输之前的前缀。[Web 消费端](../../../experiments/harness-lab/src/web/useChat.ts) 在收到结构化消息后用整轮的 `structuredAssistant` 标记忽略后续旧格式纯文字追加。两端需要一起调整。

[HTTP 写入](../../../experiments/harness-lab/src/server/app.ts) 在下一条事件写入前检查 `writableLength > 256 * 1024`。写后高峰不能单独证明已经断流。结束事件还携带会话快照，需要把终态帧与正文分片分别测量。

## 第一阶段协议

建议新 Web 客户端通过请求头声明支持按块追加，服务端只为这种 POST 启用增量模式。旧标签页及内部执行调用默认沿用旧语义；新客户端可消费旧服务的无定位字段事件。这样可以独立验证浏览器缓存残留和服务端回退。保留原 POST、SSE 和鉴权入口。

复用 Pi 原生内容索引、助手消息序号及现有投影 ID。新格式的 `text.delta` 带会话 ID、请求 ID、`presentationId` 和内容块 ID。新模式在原生普通文字增量分支发一次有定位的追加，跳过随后的累计投影。客户端按消息与块定位，即使收到过结构化更新仍能追加；在块结束、结构变化或消息结束收到权威投影时用同一标识替换。一次工具调用前后的两条助手消息分别归并，拒绝旧轮或旧视图事件。

第一阶段首先处理普通正文。思考、工具输入、结果预览、子代理沿用既有公开投影及卡片准备信号。禁止透传原生隐藏思考、签名或私有工具参数。[后台任务](../../../experiments/harness-lab/src/background/service.ts) 用文字增量更新生成阶段，[能力试跑](../../../experiments/harness-lab/src/pi/capability-trials.ts) 用结构化更新驱动进度检查点；默认内部调用保留这些行为。

## 恢复与提示

拆开“原请求仍待跟踪”和“需要显示错误”。已受理的 reader 提前结束时保留请求 ID 和已有内容，复用详情读取；收到同一活跃请求的详情后，继续用快照追上进度并保持生成状态。权限错误立即走对应处理；连续瞬时读取失败沿用现有门槛；匹配的终态结束跟踪。成功读取不能绕过会话归属、视图版本、请求身份检查。首事件之前的不确定提交继续使用单 POST 及已有核对分支。

## 第二阶段决策

真正的重连需要服务端独立受理、本轮回执和可重新打开的只读订阅。回执丢失时用幂等提交标识核对；订阅建好后，以有版本的快照对齐较新的事件，防止覆盖、漏字或重复追加。复用 Pi 运行中快照和现有追加输入回执，按用户、席位与会话授权，并处理凭证失效。

按单帧大小、慢读时间、并发订阅数与积压字节评估队列容量。预览可合并，权威终态、交互和权限变化要能补读。受控样例全部通过也仍需考虑真实网络中断的恢复体验。

参考 [OpenCode 文字块处理](https://github.com/anomalyco/opencode/blob/v2.4.5/packages/client/src/solid/data.ts#L1231-L1250)、[订阅者队列](https://github.com/anomalyco/opencode/blob/v2.4.5/packages/server/src/event-feed.ts#L8-L70)、[上一轮状态提示方案](../12-04-fix-chat-status-notice/prd.md)。
