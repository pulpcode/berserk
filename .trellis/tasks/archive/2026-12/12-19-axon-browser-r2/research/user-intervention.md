# R2 · 用户干预、暂停与恢复的源码调研

**状态为待审阅建议。** 本文没有改变[已确认的导航与授权规则](../design.md)，没有新增任务或权限。仅静态审阅下列固定版本，结合[方案 B 的 160 次实验](navigation-b.md)。外部项目没有在本轮实跑。不能从框架源码推断闭源产品、特定开关、实际部署的默认行为。

## 结论

建议保留用户优先和证据不足即暂停。把两个问题拆开判断。

1. **谁有权继续？** 用户明确停止、接管、撤权、权限中断或出现竞争时，宿主立即停止后续派发。模型无权把任何观察解释为用户同意交还。
2. **原计划下一步还成立吗？** 导航后废弃页面状态。即使无法证明上一跳是谁发起的，也能检查新页面是否仍在授权范围、是否符合原任务、下一步是否有独立风险。允许以这些条件替代“证明操作者”属于产品取舍，未获确认前按原规则暂停。

不建议引入鼠标轨迹评分、输入静默计时、全页 Diff、第二个 Agent Loop、强制覆盖网页或为此增加 webNavigation。当前失败模式不需要这些机制。

## 源码证据

### Nanobrowser · 最接近 Axon 的扩展宿主

- 版本 09ffdf47。[运行管理](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/extension/run-manager.ts#L134-L141)将 Chrome 调试条用户取消映射为 Stop。[停止实现](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/extension/run-manager.ts#L188-L199)中止本次运行、撤下等待卡片，排队消息退回输入框。用户之后可在同一会话发消息继续。
- [控制层](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/controller.ts#L271-L308)和[断开事件](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/controller.ts#L347-L362)区分用户取消与普通断开。用户取消后设置 detachedByUser，禁止自动重新附加。[重新共享标签页](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/controller.ts#L578-L587)才能清除此标记。
- 对 Agent 请求用户完成敏感步骤，[授权门](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/gate.ts#L175-L202)识别受保护输入、支付与授权。[交还流程](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/agent/loop.ts#L559-L653)保存本次部分结果，等待明确答复。交还后重新获取快照，原调用不会再派发。取消则向模型返回取消信息。
- [重启恢复](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/agent/restore.ts#L1-L38)区分中断的读和可能已派发的写。[Resume](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/extension/run-manager.ts#L505-L516)要求先观察。[标签监听](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/extension/bindings.ts#L57-L73)主要更新当前标签和展示信息，不能据此推断任意手动点击都会自动暂停。
- 可借鉴明确的控制权交还、取消后不静默重连、重新观察与已派发动作不重放。Axon 保留更严格的单标签、精确来源、前台要求。

### Chromium Actor · 浏览器原生控制权

- 版本 f905b610。[浏览器测试](https://chromium.googlesource.com/chromium/src/+/f905b610a0a20660049a2335ca031f5aebf93c02/chrome/browser/actor/ui/actor_overlay_browsertest.cc#372)中，执行覆盖层可见时 WebContents 忽略输入。该路径通过浏览器自身分配控制权，减少人机同时输入。这不是对所有 Chrome 产品配置的断言。
- [标签控制器](https://chromium.googlesource.com/chromium/src/+/f905b610a0a20660049a2335ca031f5aebf93c02/chrome/browser/actor/ui/actor_ui_tab_controller.cc#233)由用户触发暂停和恢复。[ActorTask](https://chromium.googlesource.com/chromium/src/+/f905b610a0a20660049a2335ca031f5aebf93c02/chrome/browser/actor/actor_task.cc#479)分开记录用户暂停、Agent 暂停和等待用户。暂停可取消或挂起执行中的动作，恢复进入 reflecting 状态。另有针对等待用户的独立恢复路径，不能把所有中断等同为重新开始。
- Axon 可借鉴明确显示当前由谁操作。普通扩展的网页遮罩不能提供相同的浏览器级保证，也会妨碍用户随时干预。建议复用侧栏、工作台与控制窗口。

### Browser Use · 注意版本差异

- [0.11.2 暂停接口](https://github.com/browser-use/browser-use/blob/a102128317f8051c49d2a55ced556a95700176c3/browser_use/agent/service.py#L2977-L2990)设置状态和事件。[主循环](https://github.com/browser-use/browser-use/blob/a102128317f8051c49d2a55ced556a95700176c3/browser_use/agent/service.py#L2227-L2237)等待明确恢复。[模型返回后](https://github.com/browser-use/browser-use/blob/a102128317f8051c49d2a55ced556a95700176c3/browser_use/agent/service.py#L1084-L1101)与[每个动作前](https://github.com/browser-use/browser-use/blob/a102128317f8051c49d2a55ced556a95700176c3/browser_use/agent/service.py#L2387-L2406)再次检查。暂停无法撤回网站已接收的请求。
- 项目此前留存的 [68dd14f0 版本](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/service.py#L180-L196)已将旧接口列为移除，给出[取消运行任务](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/service.py#L76-L81)的替代方式。不能把旧版 pause/resume 当成通用前提。
- 对 Axon 最有价值的是多处检查停止信号。无需在 Pi 上构建另一套可持久暂停的推理循环。

### Playwright MCP · 等待完成和人工授权职责分开

[工具等待逻辑](https://github.com/microsoft/playwright/blob/e9e9edc4517c0c26113861c59b1a0708f7998671/packages/playwright-core/src/tools/backend/utils.ts#L20-L55)在派发前监听请求，按导航和资源响应有界等待。[结果生成](https://github.com/microsoft/playwright/blob/e9e9edc4517c0c26113861c59b1a0708f7998671/packages/playwright-core/src/tools/backend/response.ts#L295-L344)可生成新快照。这两处不判断用户是否已交还控制权。[browser_resume](https://github.com/microsoft/playwright/blob/e9e9edc4517c0c26113861c59b1a0708f7998671/packages/playwright-core/src/tools/backend/devtools.ts#L27-L41)属于脚本调试。页面加载结束、等待超时和脚本恢复都不能作为 Axon 的继续授权。

## 对照 Axon 当前实现

| 已有机制 | 发现与建议 |
|---|---|
| [控制窗口](../../../../../../apps/axon/extension/control.js#L19-L47) | stop 结束本次控制，take 与 revoke 都清除操作许可，take 另激活目标页。保留这项语义。用户主动「我来操作」后不可静默接回。 |
| [断开事件](../../../../../../apps/axon/extension/control.js#L96-L104) | onDetach 仅按 tabId 停止，未区分 reason。若原文档还在，不能据此保证 session 许可已清理。建议对 canceled_by_user 显式撤销操作许可，终止待确认动作，下次重授。此为源码发现，未真人复现。 |
| [前台与审批切换](../../../../../../apps/axon/extension/control.js#L125-L188) | 保留只有发起工作台及匹配 reviewToken 才能回切的例外。其他切标签、失焦均停。扩展停控不自动等于 Pi 整轮已取消，需分别核验待审批和迟到模型结果。 |
| [动作执行](../../../../../../apps/axon/extension/actions.js#L30-L76) 与 [工具回执](../../../../../../apps/axon/src/pi/browser-actions.ts#L38-L86) | 复用单次令牌、目标复核、结果未知暂停和正文失效。当前单步 paused 防止继续派发，尚不能提供用户交还后的跨页恢复。 |
| [网页关联](../../../../../../apps/axon/extension/background.js#L112-L123) | 页面加载或 URL 变化清除旧文档关联。实现授权延续前仍按现状停止。R1 只读与划词不扩大。 |

## 建议的继续规则，尚未批准

上轮独立输入通道模拟点击，与扩展点击的所选信号 8/8 相同。Agent 派发后用户抢先点同一目标，8/8 也相同。不同请求竞争 8/8 可见。上述数据无法证明真人输入可以被完整分类。单独的 isTrusted、时间窗、相同 URL、鼠标无动作、页面稳定均不能授权。

| 情况 | 宿主立即处理 | 如何继续 |
|---|---|---|
| 明确停止、我来操作、撤权、Chrome 用户取消 | 停止新派发、撤下旧审批、释放连接，标记已发动作的已知结果 | 停止不自动恢复。接管、撤权和原生取消后须重新申请操作许可 |
| 非预期换页、竞争导航、明显用户干预、切走或失焦 | 冻结后续动作，旧引用和审批失效 | 用户点「在当前页继续」后重新核验目标、许可与操作期限，获取新快照再决策 |
| 原许可有效，预期同源导航，持续观察完整，前台与任务一致，无冲突 | 先废弃旧页面状态，复核目标和页内业务对象 | 建议只允许重新观察、只读核对和低风险查询。若证据不足仍暂停。敏感写入另审 |
| 用户按 Agent 请求手动完成一步 | 不读取输入秘密，不重放该步骤 | 用户明确交还后核对新页面及可见结果。只确认用户已交还，不能推断业务成功 |
| 发送、登记或上传后回执中断 | 记录结果未知，禁止自动重试 | 优先查看回执或记录。无法确认时交用户核对，不能用继续按钮再次提交 |
| 经未授权来源、目标已变、许可到期 | 终止此前执行，不能用旧授权访问新目标 | 新目标重新选择和授权。空闲期间未能追溯完整路径，需重新确认当前目标 |

**低风险例外是本次待决点。** 即使链路完整、无可见冲突，同目标竞争仍可能漏检。若坚持每次必须证明操作者，普通同源跳转也会频繁暂停。若接受按可验证后果放行，可完成用户原本要求的只读查询。无论哪种选择，字段值或目标对象发生变化、授权边界不明、页面仍在加载或存在写入结果未知时，都不允许沿用旧动作。仅 URL 同源不足以证明业务对象一致。

## 交互和实施边界

工作台及侧栏共同展示一份任务状态，沿用现有控制窗口。示例文案为「页面从南桥站切到了东港站，已暂停。上一次登记结果尚未确认。」此时优先展示「核对登记结果」「结束」，不提供直接重新登记。普通同源变化可显示「在当前页继续」「结束」。用户点击继续后由扩展核验前台目标和来源，宿主核验身份、许可期限和取消状态，Pi 使用新观察重新决定。仅本次不得借新一轮消息自动续期。

先用现有 Pi 工具、会话、审批、取消和回执机制。用户停止后允许从同一会话发起新请求，保留历史信息，不保存待重放动作队列。恢复时先发起新的观察请求，不把暂停前的点击当作未完成指令。暂不新增模型工具、常驻监听、权限或建设轮次。

复验优先覆盖原生取消后再提问、审批等待中切走、同目标竞争、手动改业务对象、已提交但未收到回执、人工步骤交还和旧响应迟到。分别统计漏停、误停、重复派发、重授次数。方案 B 不能阻止已经发出的跨源请求。以上为调研建议，未开展新实验。
