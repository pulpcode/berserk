# R2.5 技术设计

## 合并依据

本地 main 73aa15a6（含 7f4526ca 引用草稿栏）与 codex/axon-browser 8ed50420 分别有 30、3 个独有提交。浏览器分支另有未提交的 R2 工作。合并前重新核对。双方均改动 apps/axon/src 下的 web/main.tsx、web/useChat.ts、web/Settings.tsx、server/app.ts、server/turn-routes.ts、session/session-service.ts，重叠不代表必然冲突。

## 引用

当前 web/useChat.ts 通过 webQuote.prefix 拼接正文。保留 WebSelection 的扩展选区接收和用户主动引用入口，接入 main 的 useComposerSelections、QuoteReferences、quoteLimitError 与提交接纳流程。移除重复正文拼接。先核查既有来源和快照协议，必要时补最小网页来源字段。来源只展示域名等必要信息，不持久化标签 ID、授权句柄和完整 URL。网页选文与持续网页授权分开，单独选文不触发整页读取。跨界面统一展示和发送规则，不自动复制未发送草稿。

## 操作许可

保留 extension/background.js 的原生侧栏文档检查和 control.js 的校验、撤权、生命周期。方案 B 的确认控件由扩展可信界面承载，与对话视觉衔接，业务页与模型不能自行确认。先验证嵌入位置、焦点、端口断开及窄栏布局，再移除侧栏路径的独立窗口。只在实际需要本机下载时申请对应权限。执行期间停止与接管始终直接可达，避免新增常驻栏。对话关闭、目标变化、超时、迟到的确认均按 R2 边界处理。

按发起操作的可信连接选择展示位置，同一请求只展示一次。工作台保留 control.html 和 control-prompt.js 的独立控制窗，共用许可范围、默认值和撤权逻辑。根据可用屏幕限制初始窗口尺寸，内容区限制最大宽度，按钮紧随正文。确认后精简为站点、运行状态、停止、接管与撤权。保留焦点切换保护，验证先激活控制窗再接管仍生效。
