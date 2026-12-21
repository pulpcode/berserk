# R2 扩展内浏览器自动化框架选型

2026-12-20 · 已确认主框架，尚未正式实施 · [技术验证与逐项结果](framework-results.md) · [上轮输入对照](input-results.md) · [原架构](../design.md)

## 推荐

以 Puppeteer Core + ExtensionTransport 作为本机单标签页操作的首选框架，playwright-crx 作为同等功能候选。借鉴 Nanobrowser 的短期引用、操作前复核和结果回执。暂不整体移植其控制层，不自研通用 CDP 执行器，不同时维护两套驱动。

这次解答的是「谁来实现定位、等待和输入」。三种实现都通过 chrome.debugger 接触本机标签页。选择任何一种都需要接受[调试权限和浏览器提示](https://developer.chrome.com/docs/extensions/reference/api/debugger)。不要求用户启动另外的 MCP 服务。已接受该权限与提示的技术代价，分发和授权体验仍待评审。

| 标准 | playwright-crx | Puppeteer Core | Nanobrowser 控制层 |
| --- | --- | --- | --- |
| 封装层次 | 第三方将 Playwright 适配到扩展 | 官方提供扩展传输，标记实验性 | 建在 Puppeteer 与 CDP 上的 Agent 工具层 |
| 本机既有 Tab | 通过 | 通过 | 通过 |
| 本轮固定任务 | 75/75 | 75/75 | 65/75，目标暴露不足 |
| 快照与定位 | ariaSnapshot、角色、Locator、句柄 | Accessibility snapshot、ARIA、Locator、句柄 | 带 ref 的节点树、文本与动作回执 |
| Agent 侧尚需适配 | 目标引用、审批绑定、结果与动作范围 | 同左 | 重点是现有协议、授权、风险分类、标签页策略与 Pi 的衔接 |
| 主要长期成本 | 独立适配层与内嵌 Playwright 的版本跟进 | 扩展传输仍实验性，浏览器构建路径需锁版 | 跟随上游源码变化及内部依赖，需识别可复用边界 |

## 三条调用链

### playwright-crx 0.15.0

[发布版本](https://github.com/ruifigueira/playwright-crx/releases/tag/v0.15.0) · [传输适配](https://github.com/ruifigueira/playwright-crx/blob/aafff2cf3d9bf96cb55ed605e2b2a0c44711e6ac/src/server/transport/crxTransport.ts) · [实测适配器](framework-lab/lab.cjs)

扩展后台调用 crx.start → app.attach(tabId) → Playwright Page / FrameLocator → detach / close。程序用 locator.fill、click、press、selectOption、hover。目标缺失不新开页面。多匹配情况下严格定位拒绝操作，适合避免误点。应用层仍需确认对象身份。

npm 包内的 Playwright 核心版本为 1.53.0，与运行测试环境的 Playwright 1.63.0 相互独立。本次验证没有把服务器上的 Playwright 连接到本机。esbuild 对包内两个未使用的运行时 require 路径解析失败，实验将 ../playwright 和 ./bidiOverCdp 标为 external。只确认本轮用到的路径能运行。后续若选择此路线，需验证扩展产物不依赖运行时动态加载、升级路径和 Chromium 新版本兼容性。它仍然是有效候选，若团队特别依赖 Playwright 的定位生态，可以重新排序。

### Puppeteer Core 25.16.0

[官方扩展指南](https://pptr.dev/guides/running-puppeteer-in-extensions) · [传输实现](https://github.com/puppeteer/puppeteer/blob/a207faf527ce4305b33a6c0f9706b090c21c115e/packages/puppeteer-core/src/cdp/ExtensionTransport.ts)

ExtensionTransport.connectTab 先附加到指定 tab。传输层适配扩展环境缺失的部分 CDP 命令与目标事件。connect 后通过 browser.pages 获取绑定页，用 Locator、Frame、ElementHandle 执行动作，最后 disconnect。使用的是可运行于浏览器的入口，未引入服务器浏览器进程。没有手写鼠标、键盘 CDP 指令。

在本轮相同的完成率下，优先选择它的理由是依赖链少一层第三方 Playwright 移植、实验包体较小、可逐步接入现有 Pi。风险是官方仍标为[实验性](https://pptr.dev/api/puppeteer.extensiontransport)，实验也用了 internal 浏览器入口并隔离 Node 专用的 node:path 与 @puppeteer/browsers 路径。锁版、打包与升级回归不可省略。选择 25.16.0 是为了与 Nanobrowser 共享基础版本，没有比较全部新版本。

### Nanobrowser 09ffdf47

[模块入口](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/index.ts) · [控制器](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/controller.ts) · [目标解析](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/resolve.ts#L124-L148) · [观察复用](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/tools/observe.ts#L67-L78)

直接从固定提交导出 src/browser-control。无需启动 Nanobrowser 自身 Agent 和界面，就能构建独立 MV3 后台。使用 createChromeController → createSession → share → snapshot → session.call → closeSession。依赖 Puppeteer Core、Zod、上游构建别名及 webNavigation。实验确认可拆分，但没有验证生产级兼容、授权和发行集成。

Puppeteer 负责连接与框架关系。可操作节点由无障碍树和布局生成，工具层校验可操作性、风险和证据。目标 schema 中出现 selector 不代表已可用，当前解析代码主动拒绝选择器与坐标目标。角色查询也只匹配有引用的节点。这说明移植整个模块会同时继承其目标筛选和交互策略。最值得借鉴的是[短期引用](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/refs.ts)与[动作证据](https://github.com/nanobrowser/nanobrowser/blob/09ffdf47e53b1f2b35ccc815fbc83c56f266965f/src/browser-control/core/interaction/evidence.ts)，结合现有审批实现。正式复制代码前核查 Apache-2.0 许可和归属。

## Axon 的最小职责

1. R1 读取不变，用户同意操作后由扩展建立单标签页连接。Pi 负责唯一决策循环，工具只允许受控动作，业务网页不提供可执行指令。
2. 框架负责定位、滚动、可操作性检查和输入。模型只看到已授权的短期引用。不能直接把实验中的预设 CSS、任意求值或 CDP 通道开放给模型。
3. 审批确认时绑定会话、文档、具体控件和参数。派发前复查原节点及业务对象，旧节点失效时重新观察。仅保存名称或 Locator 会在同名节点替换后重新命中。节点未替换也可能被虚拟列表复用，仍需验证行标识与关键值。
4. 区分已派发、页面响应、业务证据。结果未知时不重发。用户取消后停止并释放连接，不能静默切换驱动。

## 尚未解决的边界

本次未验证跨域框架、弹出页与多标签页生命周期、Chrome 受管策略、原生文件交互、真实业务网站上的模型定位、升级安装与提示条体验，也未测试服务端领取或审批。正式立项前优先确认真实有界面 Chrome 下的授权与取消体验，以及框架快照能否让模型在未知页面选对控件。以上保留在 R2 内，不新增轮次。
