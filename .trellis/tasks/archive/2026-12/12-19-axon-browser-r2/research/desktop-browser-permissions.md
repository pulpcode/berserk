# 桌面端内置浏览器权限 · Codex 与 Antigravity

补充[开源执行与审批源码对照](approval-sources.md)。依据为官方产品和配置资料，未实机逐版本测试。未公开的操作分类算法、漏拦率和模型调用次数均不作推断。

## Codex 桌面端

- [内置 Browser](https://developers.openai.com/codex/app/browser) 使用自己的浏览器配置和历史。桌面端文档明确 ChatGPT 和 Codex 可操作内置浏览器。Settings → Browser → Agent permissions 设置浏览、下载、上传默认策略和站点例外。敏感操作确认段落以 ChatGPT 为主语，列出提交信息、购买、更改权限和删除数据，不能由此断言每个 Codex 版本对任意网页提交都有硬拦截。该段还列明 ChatGPT 内置浏览器自动上传限制。
- [配置参考](https://learn.chatgpt.com/docs/config-file/config-reference) 中 browser_use 对站点来源和能力分别管理。access_approval_lifetime 支持 turn / thread，非永久站点批准默认 thread。persistent_approval 控制是否允许保存长期批准。auto_review 可对来源禁用，allow 只是允许继续常规检查。访问被拒时，相关上传、下载、完整调试和自动审查也不能放行。
- [完整 CDP 访问](https://developers.openai.com/codex/app/browser) 需单独启用和批准。驱动内部调用限定 CDP 命令与授予模型完整调试能力有不同的权限边界。

## Antigravity App

- [Browser use](https://antigravity.google/docs/browser/) 区分 App v2.30.0+ 逐步推出的内置浏览器与外接 Chrome。内置浏览器使用独立、持续的登录配置。登录验证交给用户，完成后可继续。
- Request Review / Auto 下未批准的站点触发 execute_url 审批，可选本次、当前对话或长期。跨来源重定向逐跳检查，本机指定端口授权彼此隔离。[站点规则](https://antigravity.google/docs/ide/allowlist-denylist/) 区分浏览器操作、下载和直接读取 URL。
- 上传仅限为任务准备的文件，逐次批准。内置浏览器 v2.31.0+ 下载有独立规则。Turbo 放宽一般导航和普通 HTTP(S) 下载，仍保留上传、登录、支付等限制。内置浏览器子代理仅能使用结构化动作，无法任意执行页面脚本。外接 Chrome 的[脚本执行政策](https://antigravity.google/docs/commands/browser/)另行配置。
- 官方文档没有给出所有普通业务表单提交、删除或自动保存是否逐次确认的通用承诺。

## 决策更新

已确认「仅本次 / 当前会话（默认）」和同标签精确 Origin 许可。同源预期跳转复核新文档并重新观察，无需重授。以下原建议中的单次期限及换页重授已由[架构决策](../design.md)取代。

## 调研时的原建议

站点、有效期、动作后果分开判定。保留 R1 会话内阅读许可。R2 沿用本次前台执行与明确文档的控制许可，复用现有审批卡片。查询一次批准后，范围内可核验的常规操作连续执行。切到别的标签不迁移权限，文档变化需重新确认。对外提交单次确认，上传明确文件和目的地，登录与支付交还用户。审批后复核页面、目标和值。先测连续追问的实际打断次数，再决定是否延长低风险授权。暂不增加永久站点信任、独立审批模型或额外建设轮次。
