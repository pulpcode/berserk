# 聊天输入与流式渲染设计（待审）

## 参考了什么，如何取舍

依据 DeepSeek Harness Web 提交 `841f76d`，按 Axon 实际发生重复工作的路径取舍。

| DSH Web 的做法 | Axon 选择 | 理由 |
| --- | --- | --- |
| 每个会话有输入模型，每条聊天节点按自身的 key 订阅。DSH 的 4,000 个订阅测试中，更新一个 key 只通知一个监听者。[输入模型][dsh-input]、[消息行][dsh-row]、[订阅测试][dsh-test] | **首轮采用更新边界。** 用现有文本框和草稿接口，将聊天记录与输入隔开，让稳定的历史消息行复用上次渲染。 | 静默工具期间敲一个字也会触发 20 条历史解析。此处只需改变 React 的更新范围，整套 Lexical 编辑器、插件注册及通用节点存储会扩大改动面。 |
| 高频正文、思考和工具参数变化在三个动画帧回调后合并发布。正式工具调用、结果立即发布，Bash 终端正文随展开挂载。[调度][dsh-schedule]、[正文][dsh-assistant]、[工具][dsh-tool]、[Bash 详情][dsh-bash] | **Bash 复用 Pi 的进度通知，Web 只更新对应工具行。** 大段输出和 diff 在展开时构建。模型正文和思考单独对照现有 React 批处理与按帧发布。 | DSH 工具路径合并模型生成的参数片段。Axon 的 `tool.updated` 携带执行中的 Bash 累计预览，Pi 已按约 100 ms 合并通知。此处的收益来自缩小一次通知触发的渲染范围。 |
| 流式 Markdown 冻结稳定块，重解析最后两个块及新增部分，对未闭合的顶层代码围栏另行处理。结束时全文解析，校正跨块引用和脚注。[增量解析][dsh-md]、[结束态][dsh-settled] | **同轮测量，按内容决定采用范围。** 先处理前两项，再判断是否给活动回复的普通 Markdown 引入增量路径。 | 此前用相同 GFM 语法逐步追加 40 段，累计送入解析器的字符为 16,076 → 2,387。单表逐行增长时为 17,196 → 17,196。该指标仅反映解析工作量。Axon 的结果围栏还依赖完整原文位置和真实工具证据。 |

## 1. 输入一次，谁需要更新

保留 `useChat` 的草稿所有权。文本、草稿版本和所属会话同步更新。聊天记录入口只接收当前会话的展示数据和稳定回调。输入区只接收草稿、附件和引用、建议、互动卡以及发送/排队等可见状态。普通正文和工具输出追加时，输入区复用同一组件和文本框 DOM 节点，保留光标、选区及输入法合成状态。工具触发待确认时，输入区仍能切换到正确的互动卡。[草稿与版本](../../../experiments/harness-lab/src/web/useChat.ts#L146)、[输入与回车](../../../experiments/harness-lab/src/web/main.tsx#L773)

历史消息按现有消息或内容块 key 复用。分组器在每次快照上会重建某些块和展示消息。复用时传原消息与具体块，或传实际消费的稳定字段。按 request 预建消息位置、分组及完成信息，消除每行重复搜索和构造消息前缀。历史快照整体替换时，以实际内容和证据校验复用，包括旧会话中缺少结构化块的消息。[分组](../../../experiments/harness-lab/src/web/processGroups.ts#L75)、[消息行与证据前缀](../../../experiments/harness-lab/src/web/ChatPresentation.tsx#L108)

Markdown 解析与证据展示分开更新。对每条消息保留其位置之前、属于本会话的有效证据，前方工具或用户引用实际变化时重新计算受影响部分。地图内链沿用原有前序范围，最终答复的地图回执限定本请求。资源结果优先本请求且遵守现有同会话历史查找，计算数据集要求本请求成功的 Bash 回执。正文相同而证据、终态或权限变化时，对应卡片和链接仍需更新。[地图证据](../../../experiments/harness-lab/src/web/situation/evidence.ts#L85)、[资源结果](../../../experiments/harness-lab/src/web/ResourceResultCard.tsx#L9)、[数据集](../../../experiments/harness-lab/src/web/result-ui/dataset-evidence.ts#L4)

## 2. Bash 进度与模型正文如何更新

Pi 0.85.1 在每次 Bash 调用内累计输出。首批可立即通知，连续输出时按 100 ms 间隔发送累计预览，收尾时立即发出仍待通知的内容。用该版本 SDK 注入 50 个连续输出片段，本次收到两次非空预览，分别含 1 行和 50 行，最终结果含完整 50 行。Axon 的工具适配器直接转发这个回调，宿主据此发出 `tool.updated`。[Pi 的间隔常量][pi-bash-interval]、[Pi 的调度与收尾][pi-bash-updates]、[Axon 工具适配器](../../../experiments/harness-lab/src/pi/file-tools.ts#L88)、[进度事件](../../../experiments/harness-lab/src/pi/lab.ts#L2312)

浏览器现在收到一次工具预览就会更新会话快照、会话列表和活动状态。基线中，单次预览和工具静默时的一次按键都让 20 条历史回复重新解析。工具行隔离和折叠详情按需构建直接针对这笔开销。[Web 状态更新](../../../experiments/harness-lab/src/web/useChat.ts#L192)、[浏览器基线](./prd.md)

| 输入 | 处理方式 |
| --- | --- |
| Bash 的 `tool.updated` | 通过会话与请求守卫后，按 toolCallId 用最新累计预览替换旧预览。展开的工具行可随本次更新显示，折叠时只在摘要或状态变化时更新可见内容。工具进度到达即可处理，无需另设定时器或等待动画帧。 |
| 模型的 `text.delta`、`assistant.updated`（正文或思考） | 校验 sessionId、requestId 和流 token 后，按到达顺序应用事件。纯文本逐段累加，同一助手消息的完整投影替换该消息，接入结构化消息时清除临时文本。首个可见块或阶段切换立即发布。对后续连续片段先测实际 React 提交，仅在同帧多次提交且占用输入时间时采用按帧发布。 |
| 工具开始/结束、互动待办、输入队列/已消费、文件/引用、子 Agent 状态、开始/停止/失败/取消/完成等边界 | 在同一轮发布中带上此前已接收的内容，取消过期帧。接到终态整份快照时以其为准。任何边界都不靠待运行的动画帧触发，后续旧帧不能回写。 |

同步更新接收端的最新快照及每会话 revision，再调度展示。将现有 `put` 中的轮询保护、交互合并、草稿恢复等行为与 React 通知分开。迟到的 GET 仍按发起时的 revision 判定，即使浏览器尚未绘制也能识别旧结果。侧栏只在标题、状态、时间、待处理等可见信息变化时更新。切走后继续接收 A 的内容和状态，B 的聊天记录不跟随 A 更新。回到会话或标签页重新可见时发布最新快照，结束、断流、卸载时取消旧调度。[双事件来源](../../../experiments/harness-lab/src/pi/lab.ts#L2267)、[快照与轮询守卫](../../../experiments/harness-lab/src/web/useChat.ts#L178)、[事件接收](../../../experiments/harness-lab/src/web/useChat.ts#L543)

工具行折叠时保留摘要、状态及可聚焦的原生 `summary`。折叠的 Bash 长输出、diff 逐行标记及思考正文在打开后构建，折叠期间收到的数据仍可在展开时完整查看。首轮仅延后这些重内容，保留有独立分页、授权、交互状态的结果卡生命周期。收拢过程、焦点转移、已滚离底部时的新内容提示及自动已读，沿用现有规则。仅当当前会话可见内容或阅读状态变化时运行相关滚动测量。[工具正文](../../../experiments/harness-lab/src/web/ChatMessage.tsx#L63)、[思考与折叠](../../../experiments/harness-lab/src/web/ChatPresentation.tsx#L25)、[跟随滚动](../../../experiments/harness-lab/src/web/main.tsx#L298)

## 3. 哪些长回复值得引入增量 Markdown

在前两项完成后比较同样本的浏览器绘制时延、当前消息的解析耗时、布局及实际绘制耗时。若长内容仍超出输入目标，且性能记录指向当前 Markdown 解析，再用 DSH 的尾部重解析同现有渲染器进行对照。只有观察到按键时延改善、普通 GFM 语义与完整终态一致的内容才采用。若主要耗时在单表布局，则记录该结论及成本，本轮不借此引入表格虚拟化。

原型遇到原文改写、历史回放或终态时走完整解析。普通段落、开放/闭合代码围栏、列表、跨块链接与脚注分别校验。Axon 的 `berserk-ui-v1` 只识别顶层围栏，依靠原文偏移、完整补丁行、收尾状态和真实结果回执。若增量路径不能维持同样的流式显示及授权规则，该消息使用现有整条路径。[围栏识别](../../../experiments/harness-lab/src/web/result-ui/markdown-fence.ts#L4)、[结果展示契约](../../spec/frontend/chat-result-ui.md)

三个改动可独立回退。按消息复用、帧调度和增量解析均只影响 Web 展示。分别恢复原展示路径即可，历史数据与事件格式无需迁移。

[dsh-input]: https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/client/ui-conversation/src/client/input/facade.ts#L168-L180
[dsh-row]: https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/client/ui-chat/src/client/chat/ChatNodeSeat.tsx#L46-L63
[dsh-test]: https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/client/ui-chat/tests/chat-node-source.client.spec.ts#L67-L88
[dsh-schedule]: https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/client/ui-conversation/src/client/conversation/assembly.ts#L201-L237
[dsh-assistant]: https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/client/ui-chat/src/client/conversation-nodes/assistant.ts#L332-L337
[dsh-tool]: https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/client/ui-chat/src/client/conversation-nodes/tool.ts#L339-L353
[dsh-bash]: https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/client/ui-tool/src/client/tool/toolviews/bash-sample.tsx#L124-L133
[dsh-md]: https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/client/ui-primitives/src/client/markdown/incremental.ts#L1-L37
[dsh-settled]: https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/client/ui-primitives/src/client/markdown/MarkdownText.tsx#L189-L215
[pi-bash-interval]: https://github.com/earendil-works/pi/blob/v0.85.1/packages/coding-agent/src/core/tools/renderers/bash.ts#L19
[pi-bash-updates]: https://github.com/earendil-works/pi/blob/v0.85.1/packages/coding-agent/src/core/tools/bash.ts#L261-L312
