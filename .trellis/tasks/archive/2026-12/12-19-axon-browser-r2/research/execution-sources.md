# Browser 操作执行机制 · 源码对照

范围限于[上一轮 Pi 轨迹](pi-results.md)暴露的重复操作、结果反馈和异常恢复。结论针对下列具体版本与入口。未运行新实验。落地取舍见[执行设计](../execution.md)。

## 四条调用链

| 项目与观察层次 | 重复控制 | 操作反馈 | 异常恢复 |
| --- | --- | --- | --- |
| Playwright MCP 与底层 Locator | 一次工具内等待可操作条件。不能据此假定能识别模型第二次要求点击 | 点击前要求附带快照，执行后有界等待并构造结果 | 操作性检查可重试，失效引用应重新观察。等待结束不证明业务成功 |
| Nanobrowser 浏览器控制层 | 目标复核、审批、派发前重试，按风险限制单次调用的点击次数 | 输入派发、是否到达、页面影响、后置条件独立记录 | 反馈区分未送达、已送达和未知，观察失败保留回执 |
| Browser Use 的 Python Agent | 最终交付冲突检查、步数与交付预算 | 返回 REPL 执行输出、错误与可选图片，独立交付工具 | 有界修正交付或推理错误，不据此重放浏览器输入 |
| Pi Agent Core | 顺序调度与调用前拦截点 | 结构化工具结果、失败信息进入下一轮 | 参数校验、阻断、终止及调用后处理，由宿主解释业务效果 |

这些是不同层次的机制。所查路径没有显示一套可直接套用、能跨模型回合判定所有重复业务动作的通用算法。下文将实证和 Axon 提案分开。

## Playwright MCP

- [snapshot.ts 的 browser_click](https://github.com/microsoft/playwright/blob/e9e9edc4517c0c26113861c59b1a0708f7998671/packages/playwright-core/src/tools/backend/snapshot.ts#L65-L98)先 setIncludeSnapshot，再解析目标，进入 waitForCompletion，调用 locator.click 或 dblclick。显式双击有自己的语义。
- [dom.ts 的 _retryAction](https://github.com/microsoft/playwright/blob/e9e9edc4517c0c26113861c59b1a0708f7998671/packages/playwright-core/src/server/dom.ts#L340-L405)处理元素不可见、超出视口、命中受阻等可重试状态。不能把底层 Locator 重试理解为请求超时后再次提交的许可。
- [utils.ts](https://github.com/microsoft/playwright/blob/e9e9edc4517c0c26113861c59b1a0708f7998671/packages/playwright-core/src/tools/backend/utils.ts#L20-L55)在动作期间观察请求，默认等待 500 ms，按导航或资源响应走不同的有界等待。[response.ts](https://github.com/microsoft/playwright/blob/e9e9edc4517c0c26113861c59b1a0708f7998671/packages/playwright-core/src/tools/backend/response.ts#L281-L355)按配置构造观察。[快照说明](https://playwright.dev/mcp/snapshots)明确过期引用需重新获取。Axon 可借鉴动作回执附带观察，结果时次仍须另验。无需复制等待常数或引入全页 Diff。

## Nanobrowser

复核上轮锁定的 browser-control 源码，范围限扩展执行器。

- [actionability.ts](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/actionability.ts)把检查重试放在派发前。[act.ts](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/act.ts#L76-L139)复核目标、限制敏感动作次数、确认后重新检查，以 withEvidence 包裹点击。一次调用内的次数限制不能阻止模型用两个请求 ID 先勾选再取消。
- [text.ts](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/text.ts#L123-L158)将派发状态转成可读提示。[navigate.ts 的 withPageState](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/navigate.ts#L108-L137)可按模式省略观察，或在观察出错时保留 outcome 并附 pageError。模态框阻塞时不会执着于采集。
- [fill.ts](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/fill.ts#L39-L78)部分填写成功后提示从失败处继续，避免整批重做。Axon 仍采用单动作方案 A。

## Browser Use

- 本次固定上游 68dd14f 的 [Python REPL 入口](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/loop.py#L187-L222)。返回受限输出和错误，浏览器消失时标记预算终止。与逐按钮工具的反馈粒度不同。
- [check_split_delivery](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/loop.py#L238-L263)检查同一回复里多次交付或交付后又调用工具，有限次要求重新交付。允许先执行再交付的特定组合。它检查的是交付工具顺序，不能直接识别 Axon 实验的普通文本 DONE，也不保证撤回此前动作。
- [预算与重试](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/loop.py#L549-L645)区分最终交付和模型请求重试。旧参数 [loop_detection_window 等](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/service.py#L119-L147)不能单凭名字推断本版本仍按相同方式去重。[check_loop](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/repl/session.py#L68-L75)检查 Windows 事件循环兼容性。只借鉴交付冲突与预算边界，不引入 REPL 或第二个 Agent。

## Pi 与 Axon

- 实际依据为项目安装的 [pi-agent-core 0.85.1](https://www.npmjs.com/package/@earendil-works/pi-agent-core/v/0.85.1)，[本地 agent-loop.js](../../../../../../apps/axon/node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-agent-core/dist/agent-loop.js) 124–154、286–330、410–456、490 起。复查需先安装锁定依赖。
- Pi 提取消息中所有 toolCall。截断调用有专门失败路径，普通 DONE 文本没有终止优先级。sequential 依次执行整个批次，shouldStopAfterTurn 在该批次之后才运行。只在回合结束检查会错过首个误操作。
- 参数验证后 beforeToolCall 收到完整 assistantMessage、当前调用、参数和上下文，可 block 并按需 terminate。校验不通过时不会进入该钩子。afterToolCall 处理已执行结果，不能代替派发前把关，也不能假定所有阻断或参数错误均经过它。
- [Axon session-service.ts](../../../../../../apps/axon/src/session/session-service.ts#L1738)已包装原钩子，负责停止、权限和审批，也已有回执后处理失败时保留实际结果的先例。扩展前应保留原有检查顺序和最终参数审批。Pi 本身不掌握网页节点和站点提交语义。
