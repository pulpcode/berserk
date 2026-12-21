# Chrome 操作提示条与同类产品调研

R2 评审资料 · [技术基础](browser-control.md) · [候选路线](selection.md) · [设计](../design.md) · [OpenBUA 与 Nanobrowser 源码对照](openbua-vs-nanobrowser.md)

## 决策摘要

保留扩展内 CDP 作为优先验证项。增加 OpenBUA 作为无调试权限的对照，借鉴 Cua Driver 的状态表示与授权语义。暂不引入本机守护进程、第二套 Agent 或两个生产驱动。水情站只能验证流程，选择驱动要看陌生页面上的实际收益与用户承担的权限成本。

本轮核对官方文档、上游代码与清单，未安装扩展或接管用户浏览器。分支链接会变化，表中提示行为依据 Chrome 规则推断，不能据此确定各产品的附加时机、平台差异或提示持续时间。

## 提示来自哪里

[Chrome 调试 API](https://developer.chrome.com/docs/extensions/reference/api/debugger)规定，扩展附加调试目标期间，同一配置的各浏览器窗口会出现提示。用户点击取消会终止连接。仅声明权限不会触发运行提示。安装警告、运行提示、Axon 的会话审批是三件事。仅缩短连接时间不能消除安装权限，频繁断开重连还会反复提示。

| 样本与证据 | 已核实的控制方式 | 对 Axon 的意义 |
| --- | --- | --- |
| [Claude in Chrome 官方权限说明](https://support.claude.com/en/articles/12012173-get-started-with-claude-in-chrome) · [审批模式](https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide) | 官方将点击、输入、截图与 debugger 权限关联。产品另有操作审批 | 使用扩展调试连接时适用 Chrome 规则。公开文档无法确认每次阅读是否附加，不能推断提示一直存在 |
| [Nanobrowser 控制层](https://github.com/nanobrowser/nanobrowser) · [项目约束](https://github.com/nanobrowser/nanobrowser/blob/master/AGENTS.md) | chrome.debugger 承担 CDP 连接，Puppeteer 管理框架，元素操作使用 CDP | 框架封装不改变 Chrome 提示规则。借鉴断连后废弃引用、输入已派发后不重试 |
| [Playwright 扩展清单](https://github.com/microsoft/playwright/blob/main/packages/extension/manifest.json) · [连接说明](https://github.com/microsoft/playwright/blob/main/packages/extension/README.md) · [连接竞态记录](https://github.com/microsoft/playwright/issues/43005) | MCP 扩展模式声明 debugger，有调试连接和受限框架导致的断开记录 | 换自动化框架不会消除扩展附加提示。验收增加取消发生在附加完成前的情况。问题记录只作为测试线索 |
| [OpenBUA](https://github.com/AliSharjeell/OpenBUA) · [清单](https://github.com/AliSharjeell/OpenBUA/blob/main/manifest.json) · [执行代码](https://github.com/AliSharjeell/OpenBUA/blob/main/src/agent/browser-bridge.ts) | 所查清单 1.11.0 使用 scripting，无 debugger。使用 Pi、脚本注入、DOM 点击和合成事件，也声明全站及剪贴板权限 | 有可核对的无调试提示实现。仅借鉴其控件观察和表单动作，不能由 README 推断输入效果或照搬权限。合成事件存在[可信度区别](https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted) |
| [Browser Hand](https://github.com/verygoodplugins/browser-hand) · [构建配置](https://github.com/verygoodplugins/browser-hand/blob/main/extension/wxt.config.ts) | README 描述默认无调试连接，所查非 Safari 构建仍声明 debugger | 默认不附加和安装时不申请是不同承诺，发版前应核对实际产物 |
| [WebMCP](https://developer.chrome.com/docs/ai/webmcp) | 网站主动声明可调用工具 | 适合有配合的网站，无法独立覆盖未知第三方网站 |

## trycua/cua 值得看哪部分

[仓库](https://github.com/trycua/cua)包含本机驱动、沙箱、评测和模型。优先看 [Cua Driver](https://github.com/trycua/cua/tree/main/libs/cua-driver) 及其[浏览器指南](https://cua.ai/docs/cua-driver/guides/browsers)。它可以独立运行，不强制使用云端或虚拟机。底层为本机程序，不能直接塞进扩展。

### 从浏览器绑定到结果验证

1. [设计说明](https://github.com/trycua/cua/blob/main/blog/extension-free-browser-use.md)通过进程、原生窗口和浏览器目标核对身份，返回会话范围的标识。Axon 已有标签页与文档绑定，复用现有校验，不引入原生窗口枚举。
2. get_browser_state 的 semantic_v2 输出包含可见内容大纲、只读 content_refs、标有动作类型的 refs 和续读位置。Axon 可在同一套观察数据中区分“可以读”和“可以操作”。有 ref 只代表控件支持某动作，业务授权仍独立校验。工具是否拆分仍按原对照决定。
3. 点击或输入后再次观察以确认结果。Cua 文档示例显式重新获取状态。Axon 可由执行层自动附轻量结果，避免重复输入。不能验证命中或输入能力时拒绝，避免静默改用 DOM 点击。
4. [平台支持](https://cua.ai/docs/cua-driver/concepts/platform-support)存在差异。后台标签页操作、原生文件选择器和跨应用控制超出当前 R2 范围。Cua Bench 可参考任务与成功条件分离的做法，沿用现有评测设施。

### 无扩展的代价

Driver 用 CDP 控制 Chromium，可启动隔离配置，也可以在额外授权后连接已登录配置。隔离配置不直接继承用户登录。已有配置可能需要开启浏览器远程调试，驱动会话结束和浏览器远程调试关闭是不同事件。不能把本机回环端点等同于身份认证。对 Axon 而言还需要处理本机程序分发、升级、权限与端云通信。

[Chrome 官方已有会话连接示例](https://developer.chrome.com/blog/chrome-devtools-mcp-debug-your-browser-session)展示了连接确认与自动化控制提示。因此不能从“免扩展”推断“无提示”。该示例不能证明 Cua 在所有平台出现完全相同的提示。若企业明确允许本机程序或需要跨桌面应用，再单独比较部署与安全成本。

## 评审后的最小验证

沿用[现有验证计划](../implement.md)，不增加建设轮次。固定模型、工具、任务和测试页面，只改变输入方式。以脚本注入和扩展内 CDP 对照普通表单、受控输入、自定义日期组件、异步重绘。用最终查询时次、保存字段及实际回执判定成功。分别记录成功率、人工接管、站点补丁、提示出现次数与时长、连接结束后的残留。取消连接后不得自动换通道继续。

若脚本路径稳定覆盖目标且无需站点补丁，优先降低权限。若 CDP 在关键输入上有稳定收益，再评审提示条与部署代价。若两者都失败，先区分定位、派发和结果核验问题，不默认新增驱动。
