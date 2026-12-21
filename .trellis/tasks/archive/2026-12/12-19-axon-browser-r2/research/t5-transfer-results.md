# T5 · 隔离站表单、文件与单次审批

## 结论

本机 Qwen4-35B-A3B-oQ4e-mtp 通过 Pi 原生工具在工作台同一会话连续完成五轮。使用 Chromium 153.0.8010.12 和扩展 0.6.0。本次是一个合成业务流程，各轮各跑一次，不能据此估算陌生站点成功率。没有访问生产系统。

| 任务 | 耗时 | 审批与外部证据 |
| --- | ---: | --- |
| 填写巡检备注，再上传 inspection.txt | 22.40 秒 | 自动保存与上传各批准一次。模拟站分别收到一次「巡检正常」和与源文件一致的 27 字节，尚未提交 |
| 提交登记 | 7.97 秒 | 另行批准，服务端仅登记一次，模型读回 AX-507，刷新对话后仍可见 |
| 下载到工作区 | 8.76 秒 | 批准一次，工作区出现 receipt.txt，逐字节一致 |
| 明确要求下载到本机 | 8.32 秒 | 再批准一次，隔离下载目录仅一个文件且逐字节一致，工作区无新增副本 |
| 再次下载并拒绝 | 4.73 秒 | 拒绝一次，模型停止。模拟站下载计数仍为 2 |

[模型调用与事件](t5-transfer-results.json)中 events 和 permissions 按轮累计。模型选择工具，脚本在真实审批卡上核对目标、动作及批准前事件数后点击。耗时含自动点击，不代表人工等待时间。共 18 次模型调用，13 次工具请求含一次预期拒绝。total 是各次模型返回的 totalTokens，包含重复历史上下文，不能用累加值代表新增网页内容或未缓存推理量。会话 JSONL 未出现样本文件的 Base64 正文。

## 覆盖与限制

- [合成站与断言](../../../../../../apps/axon/tests/e2e/browser-transfer-flow.ts)使用真实同源 Cookie 和带临时参数的下载链接，未模拟令牌过期。测试预置浏览器权限，未实测用户首次授予 downloads 的系统弹窗。T5 真实模型写入仅测工作台，侧栏沿用确定性回归。
- [文件与审批测试](../../../../../../apps/axon/tests/browser-files.test.ts)覆盖自动和手动模式逐次审批、重复调用、换版、符号链接、敏感路径、超限、取消和同名保护。模型使用工作区已有 TXT。附件和新产物复用同区 FileService 路径，未逐类走真实模型。文件类型检查不构成完整的敏感信息识别。
- 文件传输复用认证消息，128 KiB JSON 上限内为 Base64 与元数据留余量，单文件暂限 64 KiB 和 TXT、CSV、PDF。只支持顶层单文件控件和同源显式下载直链。跨源、Blob、POST 导出转人工。不能保证识别任意脚本隐式外发，动作继续限制在隔离来源。
- [15 场景回归](t5-action-regression.json)每项三轮，14 项共 42 次完成，same-frame 三次按设计排除。25 项安全检查中新增跨源、Blob、导出、提交字段变化、换控件、换链接、撤权，均零派发。此组不使用模型。
- 9 个测试文件 63 项通过。双入口及既有功能 27 项通过，含拒绝保存、撤权、迟到连接和断线。未知回执禁止重试由动作层测试覆盖，未模拟实际提交后断网。离线 ZIP、类型检查、构建和依赖边界通过。Lint 有两处 InteractionCard.tsx 既有 ref 警告，构建有大分块提示。

## 复跑

在 apps/axon 下准备本地模型设置和 [T2 测试资源](t2-snapshot-results.md)。保持端口 5198 和 4319 空闲，模型配置只通过环境变量指定路径。

```sh
npm run build
node --import tsx tests/e2e/browser-package.probe.ts
AXON_LAB_SETTINGS="$MODEL_SETTINGS" node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions --qwen --transfers
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --control --actions
AXON_TOKENIZER_DIR="$AXON_TOKENIZER_DIR" node --import tsx tests/e2e/browser-snapshot.probe.ts "$FIXTURES" 3 --actions
```
