# 浏览器自动审批与副作用识别 · 开源实现对照

关联 [执行机制](execution-sources.md) · [架构](../design.md) · [T3 验证范围](../implement.md)。本篇记录源码审阅与候选策略，未改动正式权限规则，未开展新的运行实验。结论限于所列版本和入口。

## 最值得复用的判断顺序

1. 模型根据用户要求规划动作、选择 ref，可以提出风险或请求帮助。网页文字和模型自报的用途都不能扩大许可。
2. 扩展解析当前文档与节点，取得控件角色、可访问名称、表单归属、默认提交按钮、目标地址、输入类型和焦点等事实。只传决策所需信息。
3. 代码识别可能的敏感后果。宿主再结合用户许可和审批模式裁决。未命中敏感词只能说明没识别到，无法证明安全。
4. 审批后复核实际目标、分类依据和批准的值。派发以后单独核验结果，结果未知不重放。

## 四条源码路径

### Nanobrowser · 分类和放行分开

- [classify.ts](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/classify.ts) 用中英文词表、金额、授权页面路径、控件与表单结构识别支付、授权、删除和提交。Enter 会检查默认按钮、搜索表单及无表单文本框。按键也能触发业务后果。该分类器无需额外模型。
- [gate.ts](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/gate.ts#L163-L237) 接受工具明确标注的上传类别。在[扩展会话](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/extension/agent-session.ts#L14-L24)启用接管时，支付、授予访问权交给用户。提交、删除、上传交由宿主裁决。
- [权限入口](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/extension/permissions.ts#L39-L49)与[模式规则](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/store/settings.ts#L300-L307)显示，有站点时优先考虑 allow / ask 规则，无覆盖时 auto 可放行上述写入。不能将“识别为提交”等同于“必经人工审批”。
- [复查依据](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/gate.ts#L104-L148)与[单次激活](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/act.ts#L81-L110)值得复用。类别相同也要复核批准时的依据，敏感双击不能凭一次批准连续派发。不能据此推断该实现核验了整份业务表单。

### Browser Use · 限定可达范围

[域名规则](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/domains.py#L1-L24)约束导航，源码明确说明子资源限制等边界。[Agent 配置](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/service.py#L254-L325)支持按域配置敏感值。允许访问水情站并不代表可以删除站内记录。审阅路径未见与 Nanobrowser 等价的通用点击审批器。

### OpenBUA · 模型承担部分判断

[表单 Agent](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/agent/form-agent.ts#L697-L700)依据 autoConfirmSubmit 改写提交前征询用户的系统提示。[工具代码](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/agent/tools.ts)另含表单校验与具体场景保护。提示词适合说明意图，无法单独保证拦住误提交。

### Playwright MCP · 操作执行

[点击处理函数](https://github.com/microsoft/playwright/blob/e9e9edc4517c0c26113861c59b1a0708f7998671/packages/playwright-core/src/tools/backend/snapshot.ts#L64-L98)定位、点击、等待并请求快照。此函数中未见业务审批分类。[来源配置](https://github.com/microsoft/playwright-mcp#configuration)也不能替代业务授权。换驱动仍须保留宿主审批。

## Axon 候选方案，待审阅

| 路线 | 取舍 |
| --- | --- |
| A 只拦已知敏感操作 | 打断少，易漏掉自定义保存和无提示写入 |
| B 只放行能证明安全的操作 | 保守，陌生站点可能反复弹窗 |
| C 本次任务许可结合分类 | 推荐。限定页面、动作类别、参数与目标范围，允许可核验的常规操作。超范围重新授权，后果不清先询问或接管 |

[ApprovalEngine](../../../../../../apps/axon/src/pi/approval-engine.ts#L176-L218) 先执行 precheck，R0 和部分 R1 会提前返回，会话信任也可能早于 checkPermissions 命中。[工具 tier](../../../../../../apps/axon/src/pi/guarded-tools.ts) 仅凭同步参数难以识别 ref 背后的业务行为。因此建议：

- R1 网页阅读路径不变。只读 Snapshot 仍需先核验操作许可。规划模式不开启控制。
- 通用动作经 R2_SANDBOX_GUARDED 异步检查真实目标，不提供可绕过检查的通用会话信任。手动逐项确认，自动仅放行许可内且依据充分的动作。禁止后台静默代批。
- 明确业务提交执行 R3_BUSINESS_COMMIT 同等强制单次确认，禁用会话免审。若需审计准确标注动态风险级别，另行评审。审批绑定目标、字段和参数，变化后原批准失效。身份验证和支付交人。
- 避免新增风险模型、全局规则引擎、永久站点授信或通用网络拦截。自定义 JS、自动保存、下拉框 onchange 可能写入。GET/POST 不能证明业务语义，事后观察不能撤销已发生的副作用。

## 放入既有 T3 的验证建议

同一控件分别测查询与业务提交、Enter 搜索与发送、自动保存、审批中替换元素或改值、拒绝后改用按键、重复提交及结果未知。分别记录漏拦、误拦、用户确认次数、执行耗时、完成率。未验证前不承诺一次授权就能跑完所有陌生站点。
