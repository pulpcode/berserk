# R1 侧栏前端与 Chrome 权限调研

文档核对，未运行浏览器原型。产品模式 B（工作台选页）和 C（侧栏对话）均保留。以下称技术方案为「本地打包」和「远程嵌入」，避免与产品模式的字母混淆。

## 已核实的边界

- [Side Panel](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) 要求入口 HTML 为扩展包内资源。可在此挂载共享 React 组件，或在本地入口里用 iframe 承载专门的 Axon Web 路由。
- [商店 MV3 政策](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements) 对与扩展 API 隔离的 iframe 上下文有远程代码例外。仍需可审查、遵守用户数据政策。不能借桥接执行任意远程脚本或通用指令。不能据此保证上架。
- 工作台可用[外部消息](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)请求扩展在本地展示候选项。需要已知扩展 ID 和获准的网页来源。私有化地址不固定时可验证受信站点内容脚本桥接。远程侧栏与外层可用 [postMessage](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage)，限定目标来源，核对发送窗口、来源和请求结构。只暴露受限业务动作。
- [tabs](https://developer.chrome.com/docs/extensions/reference/api/tabs) 权限可读取标签标题与 URL 等元数据。建议在扩展本地完成选择，只返回已确认的单页引用，不把候选清单交给工作台或远程 iframe。读取 DOM 另需 [scripting 与目标站点权限](https://developer.chrome.com/docs/extensions/reference/api/scripting) 或已有获准内容脚本。[activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) 不会因在工作台选中另一页而转移。[动态权限申请](https://developer.chrome.com/docs/extensions/reference/api/permissions) 需要用户手势，不能假设异步消息会保留手势。
- [Chrome Cookie 规则](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies) 对有主机权限的扩展请求存在例外。不能只凭 SameSite=Strict 判断嵌入成功或失败。Axon 的 src/server/app.ts 另有限定来源，src/server/auth.ts 校验 CSRF。关闭工作台不必等于新建认证体系。

## 隐私与权限验证依据

- [Chrome Web Store 数据使用政策](https://developer.chrome.com/docs/webstore/program-policies/limited-use) 限制浏览活动数据的收集与使用。即使允许指定来源向扩展发消息，也应限制返回内容。Chrome 的站点访问许可不会替 Axon 判断目标会话。
- [扩展安全建议](https://developer.chrome.com/docs/extensions/develop/security-privacy/stay-secure) 提醒开发者谨慎处理网页与内容脚本输入。验证受信来源发出的越权请求、未经确认的远程页面请求和撤权后的迟到结果。

## 选型前验证建议

1. 两条路线都需验证工作台首次选页、授权、只读返回与撤权。模拟同名页、导航、未授权来源和过期返回。站点授权与会话内文档授权分开核对。
2. 远程嵌入先测部署网关嵌入响应头、登录重定向、刷新、登出、CSRF、消息流与停止。关闭所有工作台页后再次唤起。扩展保留授权确认权，远程内容不得自行授予读取能力。
3. 本地打包对照验证共享 UI 的构建依赖及扩展来源的受限访问路径。不要放宽全局来源校验。以端到端可用性、私有部署升级与授权边界决定选型，未定案。
