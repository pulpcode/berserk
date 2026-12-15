# 实施计划 · 审阅通过后执行

## 启动前

- [x] 确认审阅结论、main 基线和当前分支差异。记录管理员模型管理的添加、编辑、详情和发现页面桌面截图以便同尺寸比对。确认当前锁定的 Pi 版本及公开请求选项。
- [x] 对照现有模型目录版本、环境加载、凭证存储、导入和管理 API，列出所有 configured、apiKey、streamSimple、completeSimple 判断及调用点。核对边界检查脚本。备份用于兼容性验证的脱敏样本。

## 实施顺序

1. [ ] R1–R4 先补失败用例，覆盖旧版读取、缺 Key、免认证、切换认证、换址重填、HTTP 确认及冲突版本。更新类型、配置读写和管理接口，保留默认模型及能力校验。
2. [ ] R1、R4、R5 解除模型目录的 MCP 请求依赖，统一测试与发现请求，分别验证地址策略、错误分类、空 Key 解析和手动添加。用模拟解析器测试特殊目标与解析变化，不请求真实元数据服务。
3. [ ] R3、R4 保持 Pi 原生模型调用，接入现有请求扩展点。用本地模拟服务捕获 OpenAI Completions 和 Anthropic Messages 的目录、流式及辅助请求，验证密钥仅发往配置目标、免认证无认证头、重定向未跟随、TLS 错误未忽略。回归中止、超时、后台任务和 MCP。
4. [ ] R2、R3、R5、R6 按设计对照表调整表单、详情、按钮条件和反馈。明确保存 HTTP 必须确认，未确认平台禁止出网。补桌面端 Playwright 测试，覆盖切换模式、保存重开、并发编辑、目录缺失、手动添加和普通用户无新增提示。
5. [ ] R6 对比相同尺寸截图，检查按钮顺序、图标、间距、键盘焦点、窄面板、缩放及长错误文案。更新部署说明、相关规范及回退说明。审阅配置差异时不输出真实密钥。

## 验证命令

在 apps/axon 下、完成仓库依赖准备后执行。

```sh
npm run typecheck
npm run lint
npm test -- tests/model-config.test.ts tests/model-discovery.test.ts tests/pi/model-platforms.test.ts tests/pi/model-settings.test.ts tests/pi/model-thinking.test.ts
npm test
npm run test:e2e -- tests/e2e/model-selection.spec.ts
npm run test:e2e -- tests/e2e/connectors.spec.ts --workers=1
npm run build
```

重点回退点为 model-settings.ts 的持久化格式和凭证清除、model-runtime.ts 及各 Pi 调用入口的认证边界。旧配置往返、真实收包断言和管理页回归均须通过。执行时记录失败、跳过项及原因。

## 2026-12-15 验证记录

- Node 24.22.3，Pi 0.85.1。使用与 Node 24 原生 fetch 兼容的 undici 7.30.2 创建模型专用 dispatcher。npm ci 离线 dry-run 成功。
- 类型检查、依赖边界、构建、git diff --check 通过。ESLint 有两项既有 InteractionCard.tsx 引用警告，Vite 有大包体积警告。
- 全量 Vitest 2497 项通过，7 项跳过。模型管理和选模 Playwright 12 项通过，MCP 8 项串行通过。两条 MCP 流式用例并行时占用同一 4310 端口，验证命令已改为单 worker。
- 1440 × 960 详情和发现页前后截图相同。新增和编辑表单沿用原操作栏，追加验证 1016 × 780、115% 缩放下的布局、键盘焦点及宽度。
- 本机模拟服务验证两个协议、两种认证方式的请求头、目录、推理、压缩及辅助调用，验证自签名证书拒绝。内网及 Docker 名称通过地址分类和模拟解析验证。未连接真实厂商或实际 Docker 模型集群。
