# 实施与验证计划 · 已审阅

前置条件为旧任务实现可用、用户审阅本稿。预估 5–8 人日，取决于消息标识验证及文件预览复用情况。

|阶段|交付与退出条件|验收|
|---|---|---|
|1 来源验证与定位器|用实际 Pi 流式输出、最终快照、重启后历史比较用户与助手标识。覆盖排队、多段回复。建立 DOM 文本与 Range 往返单测。无法唯一确认的来源先定义降级，不扩大查询范围。|A1、A7|
|2 草稿与交互|在 QuoteReferences、ChatMessage、ChatPresentation 和 useComposerSelections 接入位置及生命周期。保留 B+ 与胶囊，增加标记、原位编辑、取消、删除和键盘返回。|A1–A4|
|3 宿主与回放|扩展请求、回执和历史投影。覆盖 messages 和 submissions、重试冲突、有无定位字段的记录重启回放、压缩、伪造定位和原文篡改。验证模型输入逐字相同。|A4、A5、A8|
|4 历史和文件|接入 QuoteHistory 只读回溯、返回位置、Files 预览及授权失败回退。确认切换会话时不会迟到跳转。|A5–A7|
|5 集成验收|运行下列回归，留存三栏截图及失败回退证据。通过后再考虑提交。|A1–A8|

## 验证矩阵

- 单元与契约。重复 40%、同段重叠、换行、空白、emoji、Markdown 粗体、代码、表格、整条引用，来源缺失、过期或越界。扩展 tests/web/composer-selections.test.ts、tests/pi/composer-input.test.ts、tests/chat-submissions.test.ts 和 tests/pi/compaction.test.ts。
- 浏览器。扩展 tests/e2e/quote-references.spec.ts，联跑 files、message-queue 和聊天流式用例。覆盖 1024、1280、1440 桌面窗口、三栏、缩放、长回复、连续点击、弹窗、输入法和纯键盘。检查标记不进入选文、发送控件稳定、原位编辑不抢焦点、返回位置正确。
- 持久化。至少一次真实 Pi 会话配合可控提供方，捕获请求、JSONL 和公开投影，重启后用空浏览器存储打开历史，验证定位不依赖原标签页。草稿仅承诺当前标签页刷新。测试无锚点快照、同文多处、文件改名与权限失效。
- 质量门。apps/axon 下执行 npm run typecheck、npm run lint、npm test、npm run build 及上述 Playwright，记录范围和遗留风险。错误定位、跨会话跳转、历史正文变化及权限绕过均阻断交付。
