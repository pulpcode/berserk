# 对话语音输入 · 实施与验证计划

对应 [prd.md](prd.md) 与 [design.md](design.md)。仅在规划审阅通过并执行 `task.py start` 后开始实施。

---

## 1. 有序实施清单

### 阶段 A：共享契约与后端配置/客户端层
1. **新增语音契约**：创建 `apps/axon/src/contracts/speech.ts`，并在 `apps/axon/src/contracts/index.ts` 导出及扩展 `AppInfo.speech`。
2. **实现配置存储**：创建 `apps/axon/src/server/speech-settings.ts`（`SpeechSettingsStore`），实现 `speech-settings.json`（schema 1，`0600` 原子读写）、乐观锁版本号、字段校验、更改目标/认证方式清空旧密钥与 HTTP 确认重置、清除配置与损坏降级处理。
3. **实现 ASR 客户端与 WAV 工具**：创建 `apps/axon/src/server/speech-client.ts`，实现：
   - `resolveTranscriptionPath`
   - `createSilentWavBuffer`（500ms 16kHz 16-bit mono WAV）
   - `validateWavBuffer`（RIFF/WAVE 魔数与 6 MiB 体积校验）
   - `transcribeAudio` 与 `testSpeechConnection`（复用 `createModelFetch`，`FormData` 发送 `file`/`model`/`language?`/`prompt?`，兼容 JSON 与 `text/plain`，完整错误分类与防密钥回显）。

### 阶段 B：服务端路由、鉴权与会话服务装配
4. **装配 `SessionService`**：在 `apps/axon/src/session/session-service.ts` 打开 `SpeechSettingsStore`，在 `info()` 中暴露 `speech: { enabled, maxDurationSec }`，并暴露读写/清除/测试/转写方法（串行化配置变更）。
5. **注册路由与鉴权放行**：
   - 创建 `apps/axon/src/server/speech-routes.ts`：注册管理员配置路由（`GET/PUT/DELETE /api/settings/speech`、`POST /api/settings/speech/test`）与转写路由（独立作用域注册 `audio/wav` parser 与 6 MiB `bodyLimit`，`POST ${scope.base}/speech/transcribe`，支持客户端断连中止上游请求）。
   - 在 `apps/axon/src/server/app.ts` 挂载 `speechRoutes`。
   - 在 `apps/axon/src/server/auth.ts` 更新 `modelSettingsPath` 与 `personalPath` 放行列表。

### 阶段 C：前端采集器、主对话输入框与管理员配置 UI
6. **前端 WAV 采集与环境探测**：创建 `apps/axon/src/web/speech-recorder.ts`（Secure Context / 设备探测、Web Audio `AudioWorklet` + 回退采集、16kHz 16-bit mono 重采样与 44 字节 WAV 封装、音量电平计算、轨道与上下文释放）。
7. **语音输入状态 Hook 与组件**：创建 `apps/axon/src/web/useVoiceInput.ts` 与 `apps/axon/src/web/VoiceInputControl.tsx`（含麦克风按钮、录音态计时/电平/完成/取消条、转写中状态与取消、光标处文本插入、切会话/切视图自动释放、503 停用回退刷新 `/api/info`）。
8. **集成主对话输入框**：修改 `apps/axon/src/web/main.tsx` 与 `apps/axon/src/web/styles.css`，仅在非 `companion` 且 `chat.info?.speech?.enabled` 时渲染语音输入控件，确保桌面窄面板与分屏下无遮挡。
9. **管理员「语音识别」配置界面**：创建 `apps/axon/src/web/SpeechSettings.tsx` 并在 `apps/axon/src/web/ModelCatalogSettings.tsx` 与 `apps/axon/src/web/model-settings.css` 中接入概览卡片、热启停开关、测试连接及 `ModelSubpage` 编辑子页（联动 `dirty` 离开保护与 `saved` 刷新）。

### 阶段 D：自动化测试、真实本地联调与文档更新
10. **后端单元测试与集成测试**：
    - `apps/axon/tests/speech-settings.test.ts`：持久化、权限 `0600`、乐观锁冲突、免认证/API Key 切换、更换地址清除旧 Key 与 HTTP 确认、清除配置与损坏降级；
    - `apps/axon/tests/speech-routes.test.ts`：管理员鉴权与业务席位隔离、CSRF/ViewID 校验、`/api/info` 脱敏字段、模拟 OpenAI ASR 端点的转写（JSON 与纯文本）、`language`/`prompt` 透传、测试连接静音 WAV 实测与各类失败分类、未配置 503、超限/非法 WAV 拒绝、请求中止与无磁盘落盘验证。
11. **前端组件/逻辑测试**：
    - `apps/axon/tests/speech-recorder.test.ts`：WAV 头与 16kHz 重采样编码正确性、环境探测（非安全上下文/无设备）、权限错误提示映射；
    - UI 交互测试：未配置隐藏麦克风、已启用但非安全上下文点击提示、光标位置插入不自动发送、切会话中止释放、管理员配置表单与热启停。
12. **更新部署与开发文档**：更新 `docs/deployment/operations-and-migrations.md` 与 `apps/axon/README.md`。
13. **真实联调验证**：对接本机 oMLX 运行的 `Qwen3-ASR-1.7B-8bit`，实际测试管理员「配置 → 测试连接 → 启用/停用热显隐 → 浏览器真实麦克风口述转写进输入框」。

---

## 2. 校验命令（均在 `apps/axon/` 下执行）

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

---

## 3. 风险点与回退点

| 风险点 | 缓解措施 | 回退方式 |
| --- | --- | --- |
| `apps/axon/src/server/auth.ts` 路由放行遗漏或过宽 | 严格仅把 `/api/settings/speech*` 加入 `modelSettingsPath`、`/api/speech/transcribe` 加入 `personalPath`，并补充管理员/业务席位/未登录三类权限单测 | 撤销 `auth.ts` 对应行与 `speech-routes.ts` 挂载 |
| `AudioWorklet` 在特殊浏览器策略下加载失败 | 内置回退至 `ScriptProcessorNode` 的降级路径，保证桌面四大浏览器均可产出标准 16kHz WAV | 仅调整 `speech-recorder.ts` 前端采集实现，不影响后端协议 |
| `Fastify` 全局 128 KiB `bodyLimit` 拦截 WAV 上传 | `speech-routes.ts` 在独立 `app.register` 子插件内注册 `audio/wav` parser 与 6 MiB `bodyLimit`，不影响其他 JSON 路由的 128 KiB 保护 | 独立插件隔离，零副作用 |
| `model-settings.json` 零回归风险 | 使用独立 `speech-settings.json`，完全不触碰既有对话模型 schema 9 与 Pi 运行时 | 删除 `speech-settings.json` 或回退代码即可完全恢复 |

---

## 4. 进入 Phase 2 前检查清单

- [ ] `prd.md` 已通过收敛检查（无重复事实、无遗留开放问题、验收标准可观察）
- [ ] `design.md` 与 `implement.md` 已完成
- [ ] 已向用户展示最终规划摘要并获得明确确认，再执行 `task.py start`
