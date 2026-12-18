# 交互与技术设计

## 管理员界面

保留「模型管理 → 添加平台 → 选择预设或自定义 → 保存连接」和编辑入口。继续使用当前的列表、详情区、表单和底部操作栏。以下路径均相对 apps/axon。

| 现有位置 | 局部调整 | 保持一致的细节 |
| --- | --- | --- |
| src/web/PlatformSettings.tsx:145–180 | 自定义说明改为兼容 HTTP / HTTPS，仍由预设填入地址和协议 | 保留 platform-preset-card、协议标签和「更换预设」 |
| 同文件 181–244 | 自定义平台先展示名称、地址、服务商标识与协议，再选认证方式。预设沿用当前高级设置，HTTP 风险提示始终可见 | 使用 settings-field、settings-field-grid 和现有协议下拉样式。API Key 输入保留原密码框与占位提示 |
| 地址与认证字段附近 | 仅在回环地址展示部署提示。仅 HTTP 展示行内风险提醒和确认框 | 沿用 resource-help、model-form-callout、model-field-callout、model-check。错误用 resource-error，避免新增弹窗、卡片或独立安全页面 |
| 同文件 245–254 | 沿用未保存提醒、冲突后查看最新配置和保存中状态 | 保留 settings-form-footer、model-pane-actions，取消用 text-action，保存连接用 primary-action，顺序不变 |
| src/web/ModelCatalogSettings.tsx:492–573 | 详情按认证方式显示「API Key 已保存／未配置」或「无需认证」。免认证平台不显示「缺 Key」 | 保留状态圆点、按钮位置和图标。「测试连接」沿用 Activity 和 text-action，「获取模型」沿用 Download 和 primary-action，均保留 model-inline-btn |
| src/web/PlatformModelDiscovery.tsx、ModelSettings.tsx | 同步修正导入、空状态、保存后立即获取、冲突摘要和禁用原因 | 沿用内置选择、手动添加和现有测试结果区域，新状态不增加一套操作入口 |

### 示例文案

- 本机提示「localhost 指向 Axon 服务所在的环境。若 Axon 在容器内，同一 Docker 网络可填模型服务名。访问宿主机请使用容器可达的宿主机地址。」仅在部署支持时举例 host.docker.internal。
- HTTP 提示「与模型服务之间的连接未加密，对话内容和工具结果可能被读取或篡改。」Key 模式补充「API Key 也会通过此连接发送。」复选框「我已了解并接受此 HTTP 连接风险」。
- 测试成功「模型目录可访问，发现 6 个模型。」沿用现有路径和耗时展示。404/405 在候选路径耗尽后提示「服务已响应，未找到模型目录。可调整目录路径或手动添加模型。」认证失败只说明目录访问受限。

## 配置契约与兼容性

1. src/server/config.ts:64、135、199 和共享校验仅放开 http/https。继续禁止 URL 内嵌凭证、查询及片段，保留目录同源限制。DeepSeek 官方能力识别继续严格匹配原 HTTPS 地址。
2. src/server/model-settings.ts:83–100、175–183、207–224、273–282。平台增加 authMode（apiKey / none），旧记录缺省 apiKey。configured 表示认证条件已满足，启用、容量、使用确认等门槛独立保留。同步更新序列化、严格字段校验、管理接口、运行时快照和导入。无密钥不等于 none。兼容读取旧版，写入扩展格式时显式版本化并覆盖重启测试。
3. Key 模式同目标留空沿用已存 Key。已有 Key 时更换 provider、规范化 baseUrl 或 api 必须重填。只改名称或同源目录路径不触发。选择 none 时告知保存会移除已存 Key，保存成功才清除凭证及草稿残留，禁止从环境或旧缓存回填。取消编辑保留原配置。无 Key 的未配置平台仍可按现有流程保存，不能请求。
4. 管理员保存 HTTP 连接时完成确认并随配置保存，避免另建审批记录。未确认的 HTTP 编辑内容保留在表单，不允许保存或发起请求。后端按当前版本校验，绑定 provider、规范化 baseUrl、api、authMode。变化即失效，冲突重读后重新核对，切回 HTTPS 清除确认。测试和发现只使用已保存版本。直接调用管理 API 同样校验。
5. 部署配置建议将显式指定 HTTP 的 LLM_BASE_URL 视为部署者信任该目标，启动时给出脱敏警告。仍执行特殊地址和传输保护。缺少 LLM_API_KEY 继续表示未配置，免认证通过管理页明确选择。环境信任不传递给后续更改的目标。保持旧版 HTTPS 配置免迁移操作。

## 请求路径与边界

- src/server/model-discovery.ts:93–140 的测试和发现移除 createPinnedMcpFetch 依赖。共享模型目录请求构造、认证和错误分类，保留 10 秒超时、512 KiB 限额及同源路径回退。空 Key 时跳过按密钥过滤模型名的逻辑，避免误滤全部结果。解析失败、策略拒绝和网络错误分别反馈，日志及 UI 不返回原始凭证或响应体。
- src/connectors/network.ts:82–110 仅作现状参考。可复用通用地址分类能力，模型不读取 MCP approvedTargets。放行普通回环及私网。拒绝云元数据、链路本地、未指定及组播等特殊目标，覆盖 IPv4、IPv6 和映射地址。连接时校验真实解析结果，连接只使用已校验的地址，防止二次解析改变目标。保留正常 TLS 主机名和证书验证。拒绝自动重定向，限制实际请求与配置同源，不改变全局网络设置。
- src/pi/model-runtime.ts:25–41、controlled-stream.ts:54–60。保留 Pi 注册、协议实现、流式处理和超时监测。通过公开 fetch 选项把相同目标和认证规则应用到流式、非流式入口，包括 prompt-suggestion、work-activity 等辅助调用。沿用单次请求范围，避免影响 MCP 或全局 fetch。按模型协议设置 Key，none 不发送 Authorization、x-api-key 等认证信息。
- 前期 Pi 0.85.1 模拟验证发现，完全省略 Key 会触发 Provider is not configured。实施时先核对锁定版本。仅在 SDK 确实要求时使用运行时非秘密占位值，发包前移除认证头，禁止落盘或回显。用实际接收端记录验证两个协议和辅助调用，避免仅凭配置推断。
- 管理员决定目标，普通用户只引用已有模型。允许内网扩大管理员可访问范围，HTTP 确认无法提供加密。保留管理员权限校验，建议敏感部署使用 HTTPS 和既有出口隔离。目录与推理使用不同接口，目录权限不足或缺失不应使模型自动停用。

## 回退

变更前备份平台目录和凭证配置，沿用现有敏感文件保护。旧版严格校验字段，不保证读取新格式。回退应用时同步恢复兼容备份，核对期间的密钥轮换和删除，禁止自动恢复已撤销密钥。旧版无法使用 HTTP 或免认证平台。
