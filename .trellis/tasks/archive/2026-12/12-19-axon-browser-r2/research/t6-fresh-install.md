# T6 · 0.7.4 全新安装与刷新恢复

2026-12-21，macOS，Chrome for Testing 153.0.8010.12。用户在水情页首次打开侧栏时无法勾选网页读取。此项修复仅调整扩展授权入口，未新增权限，未修改模型或审批协议。

## 复现与归因

每次启动独立空白配置，加载按 HTTPS 部署构建的解压扩展。通过 CDP Extensions.triggerAction 触发真实工具栏动作，检查原生 Side Panel 的页面信息及按钮。没有替换扩展 API 或预授 tabs 和 localhost。旧版读取回归会为隔离测试预授这些权限，因此未发现此问题。

| 版本或对照 | 首次打开 localhost:4511 | 保持侧栏打开并刷新 |
| --- | --- | --- |
| 0.7.3 自动打开侧栏 | 地址不可见，勾选框禁用 | 仍禁用 |
| 只改 action.onClicked | 可识别水情页 | 地址可见，勾选框仍禁用 |
| 0.7.4 | 默认选中，显示站点及接收对话，授权按钮可用 | 重新识别并恢复可选，主动取消后再刷新仍不选中 |

工具栏点击事件触发 activeTab 后同步打开侧栏。页面加载时清除旧目标，加载结束后重查绑定标签页。以检查序号丢弃过期的异步结果。恢复候选不创建新授权。用户仍需明确确认才能绑定。

## 验证范围

- 真实工具栏入口和两次刷新通过。新安装的 localhost 场景点击授权后进入 Chrome 站点许可等待阶段。120 秒内未观察到页面绑定，测试超时。此项尚未通过，需人工确认原生许可后复验。
- 同一正式包，全新配置，独立 HTTPS 测试页 127.0.0.1:4512。该主机已在清单的工作台站点权限范围内，端口不同。首次确认后实际产生 page 绑定，刷新后旧绑定被移除。此项不覆盖首次原生站点许可弹窗。
- 在 apps/axon 执行 `node --import tsx tests/e2e/browser-companion.probe.ts --https --read`，21 条 PASS，覆盖首次选择、撤权、刷新、跨标签隔离、划词、读取及工作台切换。该套使用测试权限及模拟模型。
- 本地工作台下载 ZIP 的 manifest.json、background.js、entry.js 与 0.7.4 测试构建逐字节相同。未测试生产环境。

## 复跑

在本地 T6 体验环境启动 HTTPS 工作台 4510、体验席 t6 和 HTTP 水情站 4511。从 apps/axon 执行以下命令。AXON_TEST_TLS_DIR 指向含 local.pem 的目录，AXON_TEST_PASSWORD_FILE 指向体验席密码文件。仅在临时测试环境使用。首次站点许可需手动确认。

```sh
node --import tsx scripts/build-companion.ts https://127.0.0.1:4510 "$OUT"
node ../../.trellis/tasks/12-19-axon-browser-r2/research/t6-fresh-install.mjs "$OUT"
```
