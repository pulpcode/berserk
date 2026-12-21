# T6 · 0.7.5 原生 Side Panel 操作许可回归

2026-12-21 · macOS · Chrome for Testing 153.0.8010.12（有界面） · Pi + 本地 Qwen4-35B-A3B-oQ4e-mtp

## 缺陷和修复

0.7.4 真实侧栏读取已成功，随后 browser_snapshot 在约 0.7 秒内失败。复现时 browser-control 端口的 sender 有扩展 ID、来源和带 tab 参数的地址，缺少 documentId，导致 arm 阶段就断开。Chrome 的 runtime.getContexts 中存在同地址的 SIDE_PANEL 文档。独立标签页加载侧栏模板的旧探针没有覆盖这个差别。

0.7.5 在 background.js 建立端口时校验扩展 ID。已有文档标识沿用。仅当无发送标签页、扩展来源一致且路径精确匹配 sidepanel.html?tab=正整数时，向 Chrome 查询同地址非隐身原生侧栏。只接受唯一且带文档标识的结果。端口在查询期间断开则放弃。工作台、会话与标签页绑定、目标业务文档、操作许可和审批检查均保留。无新增清单权限。

## 实测

每次独立临时配置。通过 Extensions.triggerAction 点击工具栏入口，连接真实侧栏及其工作台 iframe。刷新前后检查读取勾选状态，再创建新对话。输入「请把日期切换到 2026-12-17 并点击查询，确认结果时次后告诉我南桥站水位。」脚本只选择操作许可，业务控件由模型调用工具操作。弹窗出现时校验站点、默认当前会话、网页事件为空。

| 安装来源及选择 | 页面证据 | 结果 |
| --- | --- | --- |
| 构建目录，允许当前会话 | 设置日期一次，查询一次，12 月 17 日 08:00，6.31 米 | 通过 |
| 工作台下载 ZIP，拒绝 | 无操作事件，仍为 12 月 18 日 08:00，6.42 米，无 control 许可 | 通过 |
| 工作台下载 ZIP，允许当前会话 | set 2026-12-17、query 2026-12-17 各一次，页面和最终回答均为 12 月 17 日 08:00，6.31 米 | 通过 |

允许时两次均按 browser_snapshot → browser_set → browser_click → browser_read 执行。拒绝后 Qwen 使用已有读取许可读取正文并再次尝试观察，被已关闭的通道拒绝。模型仍可能把拒绝表述为超时，未更改回执协议。

- 既有 browser-companion.probe.ts --https --read --actions 输出 21 条 PASS，涵盖工作台、撤权、导航、隔离和侧栏切换。
- 临时隔离函数检查 10 条通过，覆盖缺失、重复、无标识上下文，错误扩展、来源、地址、额外参数、带标签页的缺失身份请求，以及正常匹配和已有身份。
- 使用同一水情页面夹具，工作台 https://127.0.0.1:4510，业务页 https://127.0.0.1:4512。不同端口构成不同来源，但清单已含该主机。因此验证了 Axon 操作许可，未重复验证 localhost 的 Chrome 首次站点弹窗。未连接生产业务系统。

## 复跑

[真实侧栏脚本](t6-native-control.mjs) 在 apps/axon 运行，需 T6 本地工作台、t6 体验席和 Qwen。AXON_TEST_TLS_DIR 指向本地测试证书 local.pem 和 key.pem 所在目录，AXON_TEST_PASSWORD_FILE 指向体验席密码文件，OUT 为本地工作台分发的解压目录。使用合成数据与隔离账户，会创建测试对话。脚本核对分发包中的清单和入口文件。

```sh
D=../../.trellis/tasks/12-19-axon-browser-r2
node "$D/research/t6-native-control.mjs" "$OUT" --deny
node "$D/research/t6-native-control.mjs" "$OUT"
node --import tsx tests/e2e/browser-companion.probe.ts --https --read --actions
```
