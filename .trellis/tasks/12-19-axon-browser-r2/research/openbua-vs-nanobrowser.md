# OpenBUA 与 Nanobrowser 源码对照 · 放弃 debugger 的实际代价

R2 选型评审资料 · [同类产品调研](control-products.md) · [架构提案](../design.md) · [验证计划](../implement.md) · [输入验证结果](input-results.md)

## 决策摘要

在 Axon 沿用用户本机 Chrome、只装扩展、不增加本机程序的前提下，放弃 debugger 会失去 CDP 提供的浏览器输入、浏览器计算的无障碍树与布局快照、原生 JavaScript 对话框控制等接口。普通网页查询、选项切换、表单编辑、滚动和结果检查仍能做。最容易低估的成本是陌生网站拒绝合成事件、键盘默认行为缺失和复杂编辑器的逐站维护。

建议保留 CDP 作为通用操作首选候选，R1 阅读不附加调试器。采用低权限方案前，先证明它在陌生网页的关键任务上也能稳定完成。若最终不接受调试提示，应明确复杂输入可转人工，避免承诺同等覆盖。暂不并行建设两套驱动。

### 证据范围

- [OpenBUA 9f92d033](https://github.com/AliSharjeell/OpenBUA/tree/9f92d033f85817b943759b2228a4113fce80ac0d) · 2026-12-12 · [清单](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/manifest.json#L1-L18) 版本 1.11.0，无 debugger，声明 scripting、全站和剪贴板等权限。这里的低权限仅指不申请 debugger。
- [Nanobrowser 09ffdf47](https://github.com/nanobrowser/nanobrowser/tree/09ffdf47e53b1f2b35ccc815fbc83c56f266965f) · 2026-12-04 · [扩展权限](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/ui/manifest-permissions.ts#L20)包含 debugger，对照范围为该提交的 [Browser Control 工具目录](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/protocol/catalogue.ts)。底层具备某个工具不代表所有发行版、所有会话都默认开放。
- 只读检查 Git 对象与调用链，未执行第三方代码。以下区分接口能力、两份样本的具体实现和可能的用户体验；没有任务成功率、耗时或可靠性排名。不同操作系统、Chrome 版本、站点和授权策略仍需实测。

## 1. 能力损失清单

| 场景 | 不申请 debugger 时 | 实际影响 |
| --- | --- | --- |
| 正文、标准表格、划词、长页 | 保留 | R1 阅读器照常使用，无需升级权限 |
| 普通链接、按钮、输入框、原生 select | 通常能做 | DOM 点击、赋值并触发回调。必须确认业务结果，控件显示值不够 |
| 自定义日期组件、下拉联想、悬停菜单 | 可靠性可能下降 | 页面可响应合成事件，但单纯派发 mouseover 不能保证浏览器产生真实悬停状态，脚本也无法让任意合成点击变为可信输入 |
| Enter 选中、Tab 切焦、富文本、Canvas 编辑器 | 失去 CDP 级输入，部分任务可替代 | 可直接 focus、改值或走编辑接口。合成按键不保证触发浏览器默认编辑行为。CDP 同样不保证理解画布、复现输入法或满足所有用户激活要求 |
| 滚动、分页、异步等待 | 保留 | 可滚动 DOM 容器并检查结果。依赖滚轮事件的自绘组件需要另测 |
| 元素定位、重绘与旧引用 | 失去浏览器原生 AX 和后端节点标识，校验机制可自建 | 仍可读 DOM、ARIA、可见性与命中关系。需自行管理引用、文档与节点身份 |
| iframe、Shadow DOM | 部分保留 | 获得对应子文档访问权后可分 frame 注入。跨进程坐标、框架重载和遮挡需要额外处理。不能把缺少某项目的实现等同于 Chrome 禁止 |
| 截图 | 保留当前可见区域 | 有相应权限时可捕获活动标签页。失去直接调用 CDP 按目标裁剪、整页捕获的路径；滚动拼接有重排与重复问题 |
| 文件上传 | 保留用户已选择的文件内容上传 | 可用 File 与 DataTransfer。失去 CDP 设置本地路径和接管选择器的路径。服务器工作区路径不能当成用户电脑路径 |
| 页面内弹窗 / 浏览器原生弹窗 | HTML 弹窗仍可操作；原生弹窗需接管 | alert、confirm、prompt 不属于页面 DOM。不能用普通脚本操作已打开的原生对话框。凭据、支付、系统权限仍须用户处理 |
| 审批、取消、动作后观察、结果验证 | 保留 | 这些由执行策略和业务证据决定。CDP 不能替代单次审批、幂等控制或判断提交成功 |

平台依据见 [事件可信度](https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted)、[按 frame 注入](https://developer.chrome.com/docs/extensions/reference/api/scripting)、[扩展访问 Shadow Root](https://developer.chrome.com/docs/extensions/reference/api/dom)、[可见区域截图](https://developer.chrome.com/docs/extensions/reference/api/tabs#method-captureVisibleTab) 和 [调试 API 限制](https://developer.chrome.com/docs/extensions/reference/api/debugger)。

## 2. 逐段追踪一次“查昨天”的调用

### 观察与定位

OpenBUA 的 [page-controls](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/agent/page-controls.ts#L60-L100) 根据标签、ARIA、文本和可交互特征计算候选，把 ref 写入 data-autoform-ref 属性。[点击解析](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/content/content-script.ts#L1070-L1095)优先查内部映射，再查页面属性。优势是普通表单容易接入。属性可能随 DOM 克隆而复制，不能作为授权凭证。Axon 应在扩展内绑定文档和节点，拒绝身份不明的旧引用。

Nanobrowser 由 [Puppeteer 扩展传输](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/host/puppeteer.ts#L23-L42)建立调试连接。[采集层](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/perception/capture.ts#L217-L272)按 frame 取 Accessibility.getFullAXTree，按会话补 DOMSnapshot.captureSnapshot。[引用记录](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/refs.ts#L32-L45)包含会话、frame、loader 和 backendNodeId。[解析层](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/resolve.ts#L154-L193)重验文档与节点。页面上两个同名“查询”按钮、表格行被替换时，这些信息能辅助拒绝旧指令。无 debugger 仍可做身份校验，不能直接取得这一组 CDP 标识。

### 填值

OpenBUA 在[内容脚本](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/content/content-script.ts#L1603-L1640)和[注入路径](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/agent/browser-bridge.ts#L2199-L2305)分别处理输入、可编辑区域及部分特殊编辑器，使用合成键盘事件、InputEvent 和 execCommand 等。可以覆盖很多页面，也显示出复杂编辑器需要差异化处理。

Nanobrowser 对文本使用 [Input.insertText 和按键派发](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/text.ts#L289-L321)。但对原生下拉框仍通过 [DOM 选项与 input/change 事件](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/probe/source.ts#L483-L514)实现，并在[页面稳定后读回](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/text.ts#L409-L454)。因此“写入选项再读回”直接值得复用，没必要为它单独申请调试权限。

### 点击与验证

OpenBUA 的 [click 工具](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/agent/tools.ts#L364-L373) 调用 [clickActiveTabElement](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/agent/browser-bridge.ts#L1924-L1964)，先给内容脚本发消息，未收到成功结果时可改走注入函数。[内容脚本](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/content/content-script.ts#L1182-L1190)调用[合成指针事件与 click](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/content/content-script.ts#L733-L775)。[后续观察](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/agent/tools.ts#L140-L155)有特定业务检查，缺少上下文时可直接沿用派发结果。若首次已执行但响应丢失，回退重发存在重复点击风险。这是静态审查发现的风险，未复现事故。

Nanobrowser 的[可操作性检查](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/actionability.ts)跨框架核验命中，[指针派发](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/pointer.ts#L211-L272)经过浏览器输入通道，记录是否派发以及未知状态。[结果证据](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/evidence.ts#L1-L14)区分页面反应和预期结果。Axon 应借鉴这些判断，无论采用哪种驱动，输入一旦可能派发就不能自动换路径再点。

水情站中日期框显示昨天，只能证明编辑发生。点击后要等结果区域显示昨天的时次，才可重新读表。当昨天和今天水位相同，数值是否变化不能充当成功证据。没有结果时次或其他可靠证据时报告无法确认。

## 3. 容易被误判为必须使用 CDP 的功能

- **iframe 与上传**。OpenBUA [分 frame 找文件输入框](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/agent/file-injection.ts#L444-L460)，再通过 [DataTransfer 设置文件](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/agent/file-injection.ts#L228-L249)。这不能证明普通点击链路已通用覆盖跨域 frame。Nanobrowser [上传实现](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/upload.ts#L1-L9)也支持字节方式，另外提供受权限约束的[本地路径设置](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/upload.ts#L135-L151)。两者都应区分控件收到文件和服务端确认接收。
- **截图与坐标**。OpenBUA [captureVisibleTab](https://github.com/AliSharjeell/OpenBUA/blob/9f92d033f85817b943759b2228a4113fce80ac0d/src/agent/screenshot-capture.ts#L40-L48)对照 Nanobrowser [目标截图](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/observe.ts#L220-L250)。有截图能力不等于拥有浏览器级指针输入，定位图片上的点也不保证能驱动自绘控件。
- **原生对话框**。Nanobrowser 有 [Page.handleJavaScriptDialog](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/dialog.ts#L49-L62)；普通页面模态框仍走 DOM。敏感确认即使技术上能点，也不应自动同意。
- **停止与撤权**。Nanobrowser [拒绝继续连接已由用户断开的标签页](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/controller.ts#L272-L288)。建议保留该语义。不能在用户取消调试后静默改用 scripting 继续执行。

## 4. 对 R2 的建议

1. 复用 OpenBUA 的控件分类和读回思路，不直接沿用页面属性作为唯一引用或无响应后重发。参考 Nanobrowser 的目标重验、派发回执与失效处理。以上均为设计借鉴，未复制代码或选定依赖。
2. 沿用既有验证计划，固定模型、任务、页面和结果判据，仅替换输入路径。分别测试普通表单、受控日期组件、键盘联想、仅悬停展开菜单、异步重绘、已授权子框架与原生确认。子框架与原生确认仅作边界验证，不扩大 R2 实施承诺。
3. 逐步记录目标能否发现、动作是否到达、框架状态是否提交、结果是否核验。记录所需站点补丁、人工接管、调试提示次数与时长。定位失败不能算作输入驱动失败。错页、重复提交和撤权后继续执行一律不接受。
4. 若 scripting 对主任务无需专用补丁且结果相当，选低权限路线。若陌生站点关键输入只有 CDP 稳定完成，再以这些收益评审安装警告与运行提示。两者都无法确认业务结果时，优先交还用户，避免增加一套驱动。
