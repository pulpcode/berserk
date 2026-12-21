# T6 · 重复滚动、无效操作与 Token 消耗专项分析

[第三方网站主测](t6-third-party.md) · [原汇总](t6-third-party.json) · [三轮逐步统计](t6-scroll-analysis.json) · [现行执行规则](../execution.md) · [回执设计](../receipts.md)

2026-12-20。复核 0.7.0 实测与 0.7.1 当前源码。只分析，不改产品、协议或已确认范围。没有用新版复跑第三方站点。下文是待验证建议。

## 1. 一次点击如何扩展成 19 次模型调用

任务是在 [DataTables 示例](https://datatables.net/examples/core/server_side/simple.html)翻到第二页，读取并核对首行姓名。三轮使用同一套 Qwen4-35B-A3B-oQ4e-mtp、Pi 和扩展。脱敏逐步统计由原探针临时日志抽取，与原汇总逐轮核对工具顺序、回执、用量及次数。只保留工具名、结果类别和用量。

| 主测 | 模型返回记录 | snapshot | scroll | click 请求 / 派发 | read | 秒 | 累计 Token |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 成功 | 9 | 3 | 2（1 次报错） | 2 / 1 | 1 | 25.53 | 276,335 |
| 2 成功 | 8 | 3 | 1 | 2 / 1 | 1 | 21.45 | 244,840 |
| 3 超时 | 19 | 6 | 7 | 5 / 0 | 1 | 125.19 | 742,941 |

前两轮各含一次最终回答。第三轮未产生正常最终回答。成功轮也曾被拒，先前完整批次还有一轮滚动 7 次后成功，用时 106.20 秒、23 次模型调用、957,746 Token。固定次数截断会误拦。其他站点的选页窗口超时和模型请求错误另计，不能用此例解释整批失败。

| 第三轮调用序号 | 发生了什么 | 累计 Token |
| --- | --- | ---: |
| 1–3 | 两次观察后尝试点击，目标在下方，未派发 | 83,193 |
| 4–7 | 连续四次滚动，均返回 sent | 129,796 |
| 8–9 | 再观察，点击被拒，目标在上方 | 73,374 |
| 10–18 | 三次重复「滚动 → 观察 → 点击」，三次均报告目标在上方 | 402,947 |
| 19 | 请求读取，未通过第二页断言 | 53,631 |

**能确认的是反复未命中，不能确认物理滚动轨迹。** [探针](../../../../../../apps/axon/tests/e2e/browser-sites.ts#L28)没有留方向、容器、滚动前后位置、目标标识、快照 scope、各次输出及缓存拆分。上下方变化符合滚过目标的表现，也可能是不同控件、容器或布局变化。不能认定始终同方向、同一个按钮、所有快照都重复，或某次确实没有位移。125 秒是探针总时限，包含页面与许可时间，和 5 秒导航确认无关。这一轮未实际点击，0.7.1 的取消默认导航优化不解决此例。

## 2. 本地代码因果链

1. [观察驱动](../../../../../../apps/axon/scripts/companion-observe.js#L70)可列出视口外控件，常规状态没有逐项标明相对视口位置。[引用校验](../../../../../../apps/axon/extension/snapshot.js#L94)要求节点签名、位置和命中均有效。[命中检查](../../../../../../apps/axon/scripts/companion-observe.js#L109)把上方和下方返回为不可点击。[动作层](../../../../../../apps/axon/extension/actions.js#L30)直接返回未派发及新观察。因此底层 Puppeteer 的自动滚入没有执行机会。对遮挡和失效引用应保持拒绝。
2. [滚动](../../../../../../apps/axon/scripts/companion-input.js#L170)每次移动指定容器或整页高度的 80%，[回执](../../../../../../apps/axon/extension/actions.js#L108)只给绝对位置及下方是否还有内容。顶端向上、底部向下也可能 sent，未报告实际移动量或距目标变化。模型很难判断是否需要再滚。sent 只能说明指令已派发。
3. [调用说明](../../../../../../apps/axon/src/pi/browser-actions.ts#L27)同时要求“每轮操作前”取快照与使用回执里的新观察。实际 [观察状态](../../../../../../apps/axon/src/pi/browser-snapshot.ts#L55)按用户执行维护。观察会重置控件编号，拒绝和滚动也常附新观察。措辞有歧义，但连续 snapshot 也可能是概览加分区，未记录参数，无法断定模型为何这么选。
4. [快照序列化](../../../../../../apps/axon/extension/snapshot.js#L54)只有 compact 且候选不超过 12 项时用 1,600 字节预算，复杂页仍可输出最多 40 项、正文部分 5,500 字节，含省略区受 6,144 字节约束。字节数不等于 Token。单条观察有界，但对话会带历史。
5. [Pi 调用前审批](../../../../../../apps/axon/src/session/session-service.ts#L1752)、[服务端去重](../../../../../../apps/axon/src/pi/browser-actions.ts#L67)和[扩展单次令牌](../../../../../../apps/axon/extension/actions.js#L50)防同请求重放。模型用新 ID 作新尝试仍可通过检查。中间观察成功也会打断简单的连续错误计数。

## 3. 成熟实现可借鉴什么

| 源码位置 | 实际做法 | Axon 取舍 |
| --- | --- | --- |
| [Playwright MCP 点击](https://github.com/microsoft/playwright/blob/e9e9edc4517c0c26113861c59b1a0708f7998671/packages/playwright-core/src/tools/backend/snapshot.ts#L65-L98)与[底层指针操作](https://github.com/microsoft/playwright/blob/main/packages/playwright-core/src/server/dom.ts#L389-L465) | Locator 在一次动作内部完成滚入、可操作性和指针命中检查，工具返回页面观察 | 借鉴单次调用内定位，禁止在已派发或结果未知后重放 |
| [Puppeteer 25.16.0](https://github.com/puppeteer/puppeteer/blob/puppeteer-v25.16.0/packages/puppeteer-core/src/api/ElementHandle.ts#L769-L782)及[本地 CDP 实现](../../../../../../apps/axon/node_modules/puppeteer-core/src/cdp/ElementHandle.ts#L89) | click 内部有 scrollIntoViewIfNeeded，显式 scrollIntoView 走 CDP 或 DOM 回退 | 复用既有驱动的公开滚入方法，复检后再点击，不直接删除命中检查 |
| [Nanobrowser 定位](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/actionability.ts#L71-L175)和[滚动](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/act.ts#L201-L268) | 目标滚入后核对几何与遮挡。按方向滚动则比较前后 offset，报告边界和实际效果 | 把已知目标定位与浏览未知内容分开，保留现有工具 |
| [Nanobrowser guards](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/agent/guards.ts#L7-L84)及[Agent 调用点](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/agent/loop.ts#L532-L555) | 最近 6 次中相同调用与结果达 3 次则提示。连续 5 次错误停止。指定工具同目标无效果 2 次提示、3 次停止，该组不含 scroll | 这是 Agent 层策略。三步循环在 6 次内每种仅两次，编号也可能变，照抄未必触发。上轮只看控制层，此处补充 |
| [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/src/tools/input.ts#L137-L179)与[agent-browser](https://github.com/vercel-labs/agent-browser/blob/main/cli/src/native/snapshot.rs#L2462-L2502) | 前者可选是否随点击带快照，后者提供交互项和结构裁剪 | 回执粒度有多种成熟做法。保留可用的新引用，按任务裁剪，暂不做全页 Diff |

## 4. 成本解释

第三轮累计约为第二轮 3.03 倍，来自调用次数 19/8 与单次平均用量 39,102/30,605 的共同放大。首条模型记录在三轮均约 2.67 万，早于本轮首次快照结果。即便只按第三轮首条用量作等量算术参照，19 × 26,675 = 506,825，约占 68%。这不是固定系统提示的实测占比。其余 236,116 也不等于浏览器工具的净成本。

三组重复调用占该轮 54.2%。这是关联用量，不能承诺直接节省 54.2%。模型上报的 totalTokens 逐请求累加，含重复上下文，缺少输入、输出、缓存及预填充时间分解，不能推算唯一内容、费用、显存或缓存命中。成功轮也高，值得独立归因首包，不能只压缩网页。19 条为截止时可见的模型记录，未计迟到结果。

## 5. 建议顺序，仅供评审

1. **先补测试证据，再对照两个小改动。** 在现有 T6 探针按会话与请求配对，记录目标临时匿名键、相对位置、容器、方向、前后偏移、scope、回执字节数和模型 input/output/cacheRead/cacheWrite（缺失留空）。仅测试采样，不记录原文、表单值或密钥。区分取快照、服务端等待、人工确认与模型耗时。
2. **已知目标交给驱动定位。** 先限已获许可、自动模式、普通低风险且目标明确的点击。把身份校验与视口检查分开，先核对节点和风险。审批前不滚动，批准后或自动放行后仅对上下方目标尝试一次滚入。重新核对前台、许可、同一节点和业务前提、模态、遮挡及命中点，保持原审批约束。任一变化就不点，返回新观察。滚动本身可触发懒加载，需区分“已滚动”和“未点击”，使旧正文及引用失效。定位与执行不自动重试。敏感操作、手动审批与不可见目标之外的阻断先沿用原流程。
3. **探索保留 browser_scroll。** 返回对象、方向、实际位置变化和上下边界。无位移就明确说未移动，不能推断列表加载结束。建议把提示收敛为“每条新用户请求首次操作前观察。回执有可用新引用时直接复用。需要区域、页面变化或引用失效时重取。翻页后按任务读取核对”。不强加 next。
4. **先减往返，再调回执体积。** 目标组、可见操作、模态、失败原因和省略范围优先，必要时用既有 scope 补取。单测裁剪是否迫使额外观察。单独比较同配置无网页、仅阅读、可操作三组首条请求，分清宿主提示、工具表和历史来源。暂不改 Pi 历史、压缩策略或重写 Agent Loop。
5. **不引入通用循环检测。** 若仍复现，先给当前执行内同容器同方向反复零位移的事实提示。有进展就不限制。对不同引用、滚动容器、正常长列表不按固定次数终止。已发未知、审批变化和接管始终走原有停止规则。

## 6. 最小复验

在原 T6 内用相同模型、视口、提示、审批和超时，基线、仅定位、仅反馈与提示、两者合并各跑相同任务至少 3 次。记录每次成败和极值，不用少量样本推断长期成功率。先用可重复的本地长表、嵌套滚动、固定遮挡、滚动后节点替换和无位移边界；再用 DataTables 公开演示交叉核对。成功需落到第二页、首行姓名正确、业务点击恰好一次。单列误点、未审批派发和接管后新增动作，三者均要求为零。比较完成任务总耗时、模型轮数、额外观察、滚动次数、Token 和失败代价，不能把提前中止当节省。无新增建设轮次。
