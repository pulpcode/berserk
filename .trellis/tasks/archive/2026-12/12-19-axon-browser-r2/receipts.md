# 操作回执与 Token 控制 · 语义已确认，预算待验证

## T6 · 滚动优化（以此为准）

显式滚动返回页面或容器、方向、前后位置、实际位移和边界。零位移返回 unchanged。自动滚入后复核失败返回 not_sent，指点击未发出，滚动可能已发生。

[A4 已确认](browser-tools.md)。[T3 已测单步回执](research/t3-action-results.md)，[T6 真实模型用量](research/t6-results.md)已按任务统计，尚未拆分单条回执的精确模型 Token。沿用[执行规则](execution.md)与[快照契约](snapshot.md)。目标是让 Pi 判断已发生什么、是否还有未决风险、下一步可操作什么。

## 源码取舍

| 复核位置 | 实际机制 | Axon 建议 |
| --- | --- | --- |
| [Playwright MCP response.ts](https://github.com/microsoft/playwright/blob/e9e9edc4517c0c26113861c59b1a0708f7998671/packages/playwright-core/src/tools/backend/response.ts#L295-L362) | 按配置和输出格式渲染快照。在有修订号的非显式观察路径中，变化列表受长度与相对大小约束，可额外输出 | 动作返回可用的新观察。暂不维护差异库，不要求模型拼接多次补丁 |
| [Nanobrowser text.ts](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/text.ts#L123-L164)、[window.ts](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/perception/window.ts#L107-L139) | 将送达、效果、后置条件分行表达。按视口距离和层级裁剪，保留文档顺序和省略信息 | 借鉴短文本与成组保留。沿用 AX 路线，不为了排序引入完整布局采集 |
| [Nanobrowser withPageState](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/navigate.ts#L108-L137) | 动作事实和可选页面状态分离，采集失败可以单列 pageError | 观察失败不得抹掉已派发事实 |
| [Browser Use loop.py](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/loop.py#L193-L221)、[历史整理](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/loop.py#L1298-L1320) | 限制执行输出，历史中较旧截图可以被占位符替代 | 借鉴按内容生命周期控制预算。不是已有的 AX 历史压缩实现 |
| [Pi 0.85.1 agent-loop.js](../../../../../apps/axon/node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-agent-core/dist/agent-loop.js#L179)、[OpenAI 适配器](../../../../../apps/axon/node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js#L1063) | 先 transformContext 再 convertToLlm。当前 OpenAI 兼容路径用 toolResult.content 组装工具消息并保留 tool_call_id | content 只放一次精简结果。details 仅放允许宿主消费的脱敏结构，不能当秘密存储或假定不会留存 |

## 现有数据说明了什么

复核[90 次任务](research/a2-a4-results.md)中的 A4 组。真实 Qwen usage 共 152,424 Token，其中输入 149,223，缓存读取 121,161。首次输入每任务平均 825.8。实验的实际回执将动作 JSON 与更新后的控件、末尾六段文本一同送入上下文。

按[生成器](research/a2-a4-lab/gen24.cjs)与上一轮 loop.js 还原 90 份正常结果和 3 份纠错回执。读取每份结果对应的下一观察，成功拼接序列化 result、最新快照标记、控件及部分可见文字。错误改用 fault 与刷新快照标记。用 js-tiktoken 1.0.21 的 o200k_base 离线估计，未重跑模型。

| A4 回执构成 | 只计生成一次 | 作为旧历史额外出现 |
| --- | ---: | ---: |
| 动作结果或错误及标记 | 3,243 | 2,772 |
| 控件列表 | 9,234 | 6,465 |
| 末尾可见文字 | 2,310 | 1,872 |
| 合计 | 14,787 | 11,109 |

每份中位 120、P95 为 345，最大 359。按每份回执进入后续所有请求估算，含历史共 25,896。若一项有 N 次模型请求，第 i 次请求产生的结果出现 N−i 次，其中额外历史为 N−i−1 次，i 从 1 起。这里不含首屏、模板和工具定义，不能直接与 Qwen usage 相减。历史成本不等于可节省费用，改写早期消息可能损失前缀缓存。

93 份观察中 30 份超过 12 项。剔除 45 次首动作后，48 次后续动作中有 12 次引用序号大于 12，每轮包括巡检 e14、组合表单 e13、日历 e17 和 e36。直接截前 12 项会使原路径找不到这些目标，不能据此断言任务一定失败。

## 宿主保留事实，模型只看一次

取消固定 next 字段。宿主执行权限和安全限制，Agent 依据证据决定下一步。结构化详情留给宿主，Pi 的模型可见内容仅渲染一次必要事实，不把完整 JSON 和同义文本重复送入上下文。

| 字段 | 含义 |
| --- | --- |
| dispatch | not_sent、sent、unknown。派发事实与任务成败分开，未知时禁止重放 |
| effect | changed、unchanged、pending、unverified。只描述观察到的相关变化，页面变化本身不证明成功 |
| postcondition | met、unmet、not_checked。仅核验本动作的目标，无法核对或仍在加载时保留未核验 |
| evidence | 经过脱敏的状态、结果时次或无法核验的依据 |
| observation | 当前局部观察、新引用及裁剪说明，或不可用原因 |
| error | 仅异常时给 code、message，必要时附可选 hint。提示可解释参数限制，不指定下一步工具 |

### 模型可见示意

- 未派发 · 复选框已勾选，目标已满足。
- 已派发 · 日期已选昨天。查询按钮 e5 可用。结果区仍显示今天。
- 已派发 · 结果区加载中，目标时次尚未核验。
- 派发状态未知 · 连接中断，已暂停操作，提交结果需人工核对。

即使设置日期已满足，Agent 仍需判断查询与对比是否完成。恢复观察失败不能把已派发改写为未派发，暂停和撤权由宿主强制执行。

## 建议的预算与退路

1. 先保留派发事实、未决风险、目标证据、失败原因与许可限制。再放当前弹层、刚操作区域、相关控件及消歧分组。常规回执不用附整张报表、输入原文、固定末尾六段文字或调试堆栈。需要详细内容时沿用 browser_read。
2. 普通回执先以 12 项和 2 KiB 为软预算，500 Token 为监测线。若关键分组会被截断，可扩展至概览的 40 项和 6 KiB。更大时只保留完整条目、分组入口、已省略说明和可用 scope。此限额用于观察正文，关键安全结论不可截断。这是待验证策略，不等同于实测使用的 40 项上限。
3. 每个动作只回传一次有界观察。等待期间由驱动检查相关状态，避免连续把中间帧送给模型。已知未派发且可恢复时给一次新引用。权限失效或派发未知时先停止，不能为了恢复观察继续写入。
4. 第一版只精简新回执，不重写历史。若长任务数据证明旧引用占用明显，才评估用 Pi 原生上下文转换将过时控件行替换为摘要，保留工具调用配对、已验证事实和所有未决风险。不能删除有效证据、改写审计记录或损失当前可用引用。
5. 后续对照固定 A4 与任务，先只改变回执渲染，记录自主成功率、错认完成、重复派发、新增 snapshot 次数、缓存命中、每成功任务 Token 和耗时。加入日期末段、长列表、失败后的新引用和派发未知反例。正确性优先，因裁剪漏目标或重复写入即退回。未验证前不增加历史压缩、Diff 或独立模型摘要。
