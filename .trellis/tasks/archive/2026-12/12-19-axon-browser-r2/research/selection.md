# R2 技术选型证据

2026-12-19 · [设计](../design.md) · [前期决策](../../../../12-17-axon-browser/browser-decisions.md) · [本机浏览器控制与调试权限分析](browser-control.md) · [同类产品与 Cua 调研](control-products.md) · [OpenBUA 与 Nanobrowser 源码对照](openbua-vs-nanobrowser.md) · [输入验证结果](input-results.md)

本次查阅公开文档、项目设计约束和工具定义，对照 Axon 分支现状。链接指向上游活动版本，未安装候选项目或测试性能。下表把上游事实与 Axon 的选择分开。若后续复制代码或新增依赖，须先锁定版本、核对许可与打包成本。

后续更新 · 2026-12-20 已完成隔离实验。下表保留初筛历史，最新建议见[框架选型报告](framework-selection.md) · [验证数据](framework-results.md)。

**最终技术选型**　已确认通过 Chrome Extension 的 chrome.debugger 接入 CDP，接受相应安装权限与运行提示。主自动化框架采用 Puppeteer Core + ExtensionTransport。保留 R1 的 scripting 阅读路径，不自研通用 CDP 驱动。 见[架构决策](../design.md)。下方保留初筛历史。

## 谁在用户的 Chrome 里执行

| 路线 | 上游依据 | 放进 Axon 的代价与判断 |
| --- | --- | --- |
| Chrome 扩展内执行标准 DOM 动作 | [scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting) 支持按 documentIds 选定文档，在隔离环境运行扩展函数，需要 scripting 和站点访问权或有效 activeTab。[MDN](https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted) 说明 click() 和合成事件的可信度限制 | R1 已有注入与目标核验。新增有限控件适配和结果验证，无本地服务。受控组件可能忽略合成输入，不能承诺真实键鼠语义。保留阅读用途，不作为通用操作驱动 |
| Nanobrowser 式扩展内 CDP | [项目控制层约定](https://github.com/nanobrowser/nanobrowser/blob/master/AGENTS.md) 指定 chrome.debugger 传输，Puppeteer 管理 frame，元素动作走 CDP。明确派发后不自动重试。该文件是设计约束，不能据此推断全部场景已通过 | 可借鉴引用、执行回执和重试边界。直接移植涉及 frame 生命周期、依赖打包、调试连接中断。通用第三方网站目标下首选验证此路线，不并行维护两个驱动 |
| Puppeteer 扩展模式 | [官方指南](https://pptr.dev/guides/running-puppeteer-in-extensions) 提供实验性扩展传输，每个连接只访问一个页面 | 可用于调试权限方案的局部验证，仍需处理连接和打包。单独引入无法解决 Axon 审批与目标绑定 |
| Playwright MCP + 浏览器扩展 | [连接方式](https://playwright.dev/mcp/configuration/browser-extension) 展示 MCP 服务以 --extension 连接已有浏览器。[快照](https://playwright.dev/mcp/snapshots) 给出元素引用与失效恢复 | 标准本机接入增加服务进程与连接配置。云端 Pi 无法凭服务器上启动的进程直接接管用户本机。借鉴接口，保留为测试对照。若企业已有本机服务分发能力再比较 |
| 云端浏览器 | [Playwright 连接方式](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp) 连接已有 Chromium 端点 | 另起云端浏览器不会继承本机登录与内网。R3 单独处理，R2 不开放用户调试端口 |

**权限影响选型。** Chrome 将 [debugger 列为不可选权限](https://developer.chrome.com/docs/extensions/reference/api/permissions)，[调试 API](https://developer.chrome.com/docs/extensions/reference/api/debugger) 还涉及提示、解除连接和受限目标。不能承诺同一个只读包在需要时才动态申请 debugger。原拆包建议保留为备选，当前优先评估单扩展按需连接。附加时同一 Chrome 配置的各窗口会出现提示，用户取消即断开。本次设计不改清单。即使沿用 scripting，站点访问许可也不能代替用户对操作的同意。

## 哪些设计值得复用

| 问题 | 证据 | 决策 |
| --- | --- | --- |
| 是否必须提供两个读取工具 | [Anthropic Browser Use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool) 区分 get_page_text 与 read_page。[Playwright MCP](https://playwright.dev/mcp/snapshots) 通过带引用的结构快照定位元素 | 保留正文、交互两种输出语义。没有证据要求统一工具数量，先比较一个入口与两个入口 |
| 每个操作是否都带快照 | Playwright MCP 多数操作附带快照。[Chrome DevTools MCP 工具定义](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/docs/tool-reference.md) 的多个动作将 includeSnapshot 默认关闭 | 默认附目标区域、加载状态和下一步可用引用。完整正文按需取，未知时停止，避免为确认一次点击再跑一轮模型 |
| 用户自己改了页面怎么办 | Playwright MCP 明确旧 ref 可失败。[agent-browser](https://agent-browser.dev/diffing) 提供显式比较 | 动作前核对同一节点与业务前提，失败重新观察。无需跨轮 Diff、页面 Hash 或常驻监听。R1 的 URL 校验仍保留 |
| 执行与成功如何区分 | Nanobrowser 控制层将输入派发、页面反应和预期结果分开 | 回执保留三类证据。结果未知交给用户，禁止用重复点击探测是否成功 |

## 为什么仍需少量自己的代码

开源方案可以提供观察与动作语义。Axon 必须自己决定哪条会话获准使用哪个文档、操作是否通过审批，以及用户撤销后如何停止。复用 R1 的文档校验、阅读器和 Pi 审批。用户已确认通用网站目标，撤回优先验证标准 DOM 控件的建议。按[验证计划](../implement.md)先核对现成扩展控制层的可拆分性、许可和构建依赖，优先复用成熟实现。若需要引入整套 Agent 或大量自行维护的定位逻辑，先返回评审。
