# Chrome 桌面版兼容性与划词提问 · R1.1 讨论稿

[返回设计](../design.md) · [已有测试结果](read-validation.md)

## 版本边界

依据 [Chrome Side Panel API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel)，以下为 API 能力，未逐版本实测。

| Chrome | 对 Axon 的影响 |
| --- | --- |
| 114–115 | 支持基础侧栏，缺少 open()。低于现有扩展安装下限 |
| 116–139 | 可在用户点击扩展菜单时打开侧栏。保留 116 安装下限，工作台按 tabId 禁用侧栏需实测 |
| 140 | getLayout() 可查询左右位置，无须依赖 |
| 141 | close() 和 onOpened 可用，按窗口关闭全局面板 |
| 142–144 | 增加 onClosed。关闭通知不能代替草稿交接 |
| 145+ | 仅存在全局面板时，按 tabId 关闭会失败。不要依赖旧版自动回退 |

本机 Chrome 应用版本为 159.0.8154.110。此前 Chrome for Testing 153 验证了激活及扩展入口页交互。未验证原生侧栏跨标签切换、关闭和还原。最低安装版本不等于支持承诺。

## 交互与权限建议

- 展开到工作台前保留原业务标签页。确认目标会话和草稿已接收、进行中的读取已完成或交接后再关闭。若只要求工作台内隐藏，先验证 setOptions({tabId, enabled:false})。切回恢复和真正关闭是不同体验。禁用范围限精确工作台来源，导航离开后恢复。避免给所有标签重复设置相同 path，独立实例可能导致状态分裂。
- 划词入口使用 [contextMenus](https://developer.chrome.com/docs/extensions/reference/api/contextMenus) 的 selectionText。限制为普通网页非编辑区。只在明确点击后暂存文本，预览并发送。无选区、超限或身份切换时中止，不回退整页。工作台和模型不接收候选标签页列表。
- [activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) 会因扩展菜单操作而临时授予页面访问，同源导航可能保留。选择文本不产生 Axon 整页授权。即使已授权整页，选区回合默认不注册整页读取工具。历史仍在上下文中，敏感隔离需新会话。
- 整页关联由用户显式确认，绑定身份、会话、文档与范围。使用 [scripting.documentIds](https://developer.chrome.com/docs/extensions/reference/api/scripting) 限定目标。切换会话、撤销、导航时复核失效条件。

## 验证清单

隔离环境覆盖 116、140、141、142、145 与试点部署版本。分别验证全局与按标签面板、两个窗口、切回业务页、同标签导航、进行中读取、草稿交接、权限拒绝。用选区外唯一标记检查请求与工具轨迹。旧版仅作兼容性测试，不用于真实业务数据。
