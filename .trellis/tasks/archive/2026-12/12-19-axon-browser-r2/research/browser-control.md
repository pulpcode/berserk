# 本机 Chrome 控制技术分析 · scripting、CDP 与 Playwright

R2 方案评审稿 · [选型对照](selection.md) · [架构提案](../design.md) · [验证计划](../implement.md) · [同类产品与 Cua 调研](control-products.md)

## 结论与适用条件

已确认的目标是操作用户主动指定、已登录的第三方网页，换网站不要求预置适配器。Axon 是 B/S，Pi 在服务器，用户电脑已有扩展。以无需额外本机进程为优先条件，建议先验证扩展通过 chrome.debugger 发送 CDP 命令。自动化库和发行方式仍待审。本文基于上游资料与 R1 源码，未跑驱动对比、安装升级或企业策略实测。

## 三者解决的问题

| 技术 | 谁在哪里做什么 | 改日期后点击查询 | 仍需解决 |
| --- | --- | --- | --- |
| [chrome.scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting) | 扩展在有访问权的文档内运行代码 | 设置输入属性、触发 DOM 事件、读取表格 | 受控组件可能不更新内部状态。[合成事件](https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted)和浏览器输入有区别 |
| [CDP Input](https://chromedevtools.github.io/devtools-protocol/tot/Input/) | 浏览器接收协议命令。扩展可用 [chrome.debugger](https://developer.chrome.com/docs/extensions/reference/api/debugger) 传输，无需用户开放调试端口 | 观察控件、定位并校验命中位置，然后派发输入 | 协议本身不提供完整的自动等待、引用恢复和业务结果验证，扩展只开放部分 CDP 域 |
| [Playwright](https://playwright.dev/docs/actionability) | 自动化框架提供定位、可操作性检查和等待 | 按角色、标签定位，填写并点击，显式等候目标时次 | 服务器要先连接到用户浏览器。自动等待无法证明查询成功 |

两条可行的本机接入路径如下。

- **扩展内控制**。Pi 发出受限动作，扩展核验授权，经 chrome.debugger 连接目标标签页。R1 正文与划词仍走原路径。自动化层优先评估成熟实现，选 CDP 不等于承诺手写所有定位与等待。
- **配套服务控制**。[Playwright MCP 扩展模式](https://playwright.dev/mcp/configuration/browser-extension)有配套进程和浏览器扩展。若允许部署本机服务，值得重新比较其成熟定位能力与安装、连接、升级成本。[connectOverCDP](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp)需要可达的 Chromium 调试端点，能力也与 Playwright 原生连接有差别。仅部署服务器上的 Playwright 无法自动取得用户本机标签页。

## 决策演变

1. 面向明确测试站时，曾优先考虑沿用 scripting，实现成本低。
2. 确认面向未知第三方站点后，将扩展内 CDP 提升为优先验证项。评价依据是输入通用性和本机可达性，尚无实测成功率。新表格必须核验结果时次，三个方案都不能拿点击成功代替业务成功。
3. 最初考虑拆包隔离权限。当前建议优先评估单扩展，减少用户在阅读和操作间切换的成本。若客户只允许安装无调试权限的扩展，再评估独立只读版。分发未定案。

## chrome.debugger 对用户的影响

| 时机 | Chrome 约束 | Axon 拟采取的措施 |
| --- | --- | --- |
| 首次安装 | [权限列表](https://developer.chrome.com/docs/extensions/reference/permissions-list)列出访问页面调试后端和读取、更改所有网站数据两类警告。[不可选权限](https://developer.chrome.com/docs/extensions/reference/api/permissions)包含 debugger | 单包中只读用户也需接受权限。安装前说明原因。应用内逐次授权仅限制 Axon 行为，不能缩小安装权限 |
| R1 用户升级 | [新增警告权限](https://developer.chrome.com/docs/extensions/develop/concepts/permission-warnings)可能导致扩展暂时停用，等待用户接受 | 用实际分发方式验证升级和拒绝。停用时原有阅读也受影响，不能承诺直接降级 |
| 阅读或划词 | 声明权限本身不触发调试会话提示 | 沿用[当前清单](../../../../../../apps/axon/extension/manifest.json)对应的阅读逻辑，阅读不附加调试器 |
| 执行期间 | [Chrome 调试 API](https://developer.chrome.com/docs/extensions/reference/api/debugger)说明同一配置的所有窗口出现提示。用户取消即断开，下一次附加还会显示 | 明示目标站、会话、停止入口。一次任务内复用连接，结束即断开。无法由侧栏隐藏原生提示 |
| 会话中断 | [onDetach](https://developer.chrome.com/docs/extensions/reference/api/debugger#event-onDetach)列出关闭标签页、对目标页打开 DevTools 等情形 | 取消后续动作，废弃旧引用。已发出的提交如无回执就要求人工核对，不自动重连或补发 |
| 企业内网 | [受管站点限制](https://developer.chrome.com/docs/extensions/reference/api/debugger)可能因目标页或嵌入框架命中策略而阻止附加或断开 | 说明受限原因。如果扩展仍启用且原阅读权限有效，可继续阅读，否则交给用户 |

## 评审前后如何验证

- 分别记录新装、从 R1 更新、拒绝新增权限时的真实提示与可用功能。开发者模式加载无法代替正式升级测试。
- 同一配置开两个窗口，在 A 查询、B 阅读，观察提示范围和时长。确认只对 A 派发动作，取消后不会再次附加。
- 在查询等待及模拟提交后分别触发取消、打开开发者工具和关闭目标页。验证未知结果不重复执行。
- 将企业策略拦截和复杂控件失败分开记录。权限不可接受时先复评分发与接入方式，定位不足时比较自动化库。不要用页面脚本绕过用户取消或管理员限制。
