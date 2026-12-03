# 实施顺序与验收方法

方案已在分支 `codex/chat-streaming-input` 单独提交为 `cee841c`。该提交的应用代码与建树时的 `8b3511f` 相同。历史解析计数和浏览器功能结果见[回归记录](./regression.md)，各场景的真实按键时延见[桌面实测](./performance.md)。

现有契约可直接按章节核对。[会话与草稿](../../spec/frontend/harness-lab.md#L21)、[消息过程展示](../../spec/frontend/harness-lab.md#L158)、[输入队列](../../spec/frontend/harness-lab.md#L399)、[Pi 接收排队输入](../../spec/backend/harness-lab.md#L105)

## 1. 对照与采样（R1、R2）

- 在两个会话各放入 20 或 200 条已完成的助手回复，混合普通段落和 GFM 表格。正文追加、按键、工具开始、进度、结束分别测试。每次操作触发的历史 Markdown 解析次数及空 B 的早期观察见[需求与基线](./prd.md)和[结构回归](./regression.md)。
- 在同机、同桌面 Chrome 的生产构建上测量按键到呈现帧的时间。常规负载包含空闲、正文、Bash 折叠和展开时输出、Bash 运行中静默，以及 A 输出时在等长的 B 输入。每种负载三轮，每轮 100 个按键。时延采样和解析计数分开执行。
- [性能记录](./performance.md)保留三轮 P95、中位数、超过 50 ms 的按键数、同长度空闲差值和复测结果。部署现场的设备、真实会话和浏览器尚待现场复验，可复用同一脚本和口径。
- 200 条历史下，当前会话持续生成正文时，按键上屏 P95 从 39.1 ms 降至 34.0 ms。A 运行时在等长 B 输入的 P95 为 32.35 ms，比同一 B 空闲时多 17.55 ms，超过本机一帧目标约 0.9 ms。

## 2. 输入、历史与工具（R1、R3、R4）

- 会话快照和版本号在收到事件时更新。当前可见的聊天记录单独订阅同阶段的内容变化。会话与请求归属、状态切换、停止及终态由现有快照路径处理。测试覆盖旧查询晚到、切换会话、后台标签重新可见和终态后迟到事件。
- 消息正文、前序工具证据和最终答复标记可分别更新。在旧格式与结构化历史中，按键、正文追加或工具事件触发的未变历史解析次数均为 0。另有正文相同、前序地图证据变更的用例。
- 展开时挂载 Bash 输出、diff 和思考正文。暂停动画帧时，两个工具的累计预览各自更新，再次展开能看到折叠期间的最新进度。带有独立交互或分页状态的结果卡沿用原有生命周期。
- 已执行覆盖中文输入法、草稿、附件与引用、输入建议、首发建会话切区、排队、消息顺序、子 Agent、结果回执和阅读位置的浏览器套件。完整套件的已知失败和定向复跑结果逐项记录在[功能回归](./regression.md)。

## 3. 模型更新和长回复（R2、R5）

对正在生成的多段正文、未闭合代码围栏、单张增长的 GFM 表和 Axon 数据集卡分别测量。上述四组的按键 P95 均在同长度空闲加一帧以内，保留现有完整 Markdown 和结果围栏解析。Bash 继续接收 Pi 的累计预览。模型正文与思考继续随事件发布。本地采样、突发事件的实际提交次数、草稿写入与滚动耗时详见[性能记录](./performance.md)。

## 4. 回归入口

从 `experiments/harness-lab` 执行。功能套件使用项目既有 Playwright 配置，性能对照单独指向生产构建。

```sh
npm run typecheck
npm run lint
npm run build
npm test -- tests/web tests/result-ui-stream.test.ts
npm run test:e2e -- tests/e2e/chat.spec.ts tests/e2e/message-queue.spec.ts tests/e2e/prompt-suggestion.spec.ts tests/e2e/hitl.spec.ts tests/e2e/recovery.spec.ts tests/e2e/references.spec.ts tests/e2e/files.spec.ts tests/e2e/result-ui.spec.ts tests/e2e/result-dataset.spec.ts tests/e2e/resource-result-details.spec.ts tests/e2e/chat-stream-subscription.spec.ts tests/e2e/chat-streaming-render.spec.ts
```

生产构建的历史计数、交错 Bash 与标签恢复用例另见 `tests/e2e/chat-streaming-render.spec.ts` 和 `tests/e2e/chat-stream-subscription.spec.ts`。
