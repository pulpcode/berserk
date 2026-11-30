# 任务方案：模型思考能力三态化配置与协议参数分层优化

> 分支：`feat/model-thinking-config-ux`（基于 `main` `f1a3f0c`）  
> 目标范围：仅重构前端表单交互、样式与测试；**零改动后端持久化 schema（维持 schema 8）与 Pi 运行时协议**。

---

## 1. 背景与痛点

当前模型编辑页（`ModelSettings.tsx`）的「模型能力与兼容参数」折叠区直接暴露了底层数据结构：
1. 无论模型是否支持思考，都并列展示 7 个档位复选框（`off / minimal / low / medium / high / xhigh / max`）、`默认思考档位`、`思考档位映射（JSON）` 和 `模型兼容参数覆盖（JSON）`。
2. 对“始终思考”的模型，界面依赖一段文字提示要求管理员：**不勾选 `off`，同时在下方手动编写 `"off": null` JSON**，极易遗漏或写错语法。
3. 对接 OpenAI 兼容平台（如 DeepSeek、通义千问、OpenRouter、vLLM 等）时，如需指定 `compat.thinkingFormat`，必须背诵字段名手敲 JSON。

---

## 2. 设计原则（对齐 Pi 原生机制与 `cc-switch` 极简心智）

1. **日常零打扰**：新建或导入未知自定义模型时，默认「跟随服务端默认」，不展开任何思考档位控件，也不盲猜思考字段，避免触发上游 HTTP 400。
2. **不造新协议层**：完全复用后端既有字段（`thinkingLevels`、`defaultThinkingLevel`、`thinkingLevelMap`、`compat`）和 Pi SDK 原生 `thinkingFormat`，不维护额外私有代理白名单，不发试探请求。
3. **结构化防呆 + 逃生舱分离**：高频能力通过三态单选与常用格式下拉完成，自动维护底层字段一致性；原始 JSON 下沉至次级折叠区，保留全部高级能力。

---

## 3. 详细交互方案

### 3.1 思考能力三态单选（替代“手勾 `off` + 手敲 `"off": null`”）

在「模型能力与兼容参数」内，将思考配置收拢为三态分段选择：

| 状态 | 界面展示 | 自动维护的底层字段 |
| --- | --- | --- |
| **跟随服务端默认**（`default`） | 隐藏下方档位、默认档位与思考格式控件 | `thinkingLevels = []`，清理 `thinkingLevelMap.off === null`，`defaultThinkingLevel = null`（不传思考档位声明；兼容既有 DeepSeek 遗留模型行为） |
| **支持思考（可关闭）**（`toggle`） | 展示 6 个强度胶囊（`minimal` / `low` / `medium` / `high` / `xhigh` / `max`）+ `默认思考档位`（含 `off` 与已选强度）+（OpenAI 平台）`思考参数格式` | 自动包含 `off`；清理 `thinkingLevelMap.off === null`；首次从默认切换时预勾 `high` |
| **始终思考（不可关闭）**（`always`） | 展示 6 个强度胶囊（`minimal`～`max`）+ `默认思考档位`（仅已选强度）+（OpenAI 平台）`思考参数格式` | 自动移除 `off`；自动在 `thinkingLevelMap` 写入 `"off": null`；若主表单 `推理模式` 或 `默认思考档位` 为 `off`，自动重置为默认；首次从默认切换时预勾 `high` |

### 3.2 协议感知的「思考参数格式」下拉（仅 OpenAI 平台显示）

- 当模型所属平台协议为 **`anthropic-messages`** 时：**不显示**该字段（Anthropic 协议字段名统一，由 Pi 原生发出）。
- 当模型所属平台协议为 **`openai-completions`** 且思考能力为 `toggle` 或 `always` 时：展示「思考参数格式」下拉，直接双向同步 `compat.thinkingFormat`：
  - `自动（平台/SDK 默认）`（移除 `compat.thinkingFormat`）
  - `OpenAI（reasoning_effort）` → `"openai"`
  - `DeepSeek（thinking.type）` → `"deepseek"`
  - `通义千问（enable_thinking）` → `"qwen"`
  - `OpenRouter（reasoning）` → `"openrouter"`
  - `智谱 Z.ai（thinking）` → `"zai"`
  - `开源推理引擎（chat_template_kwargs）` → `"chat-template"`
  - 若已有配置使用了 Pi 其他合法枚举值（如 `together` / `baseten` / `qwen-chat-template` / `string-thinking` / `ant-ling`），保留为当前已选项，绝不静默丢弃。
- 切换所属平台从 `openai-completions` 改为 `anthropic-messages` 时，自动清理 `compat` 中不被 Anthropic 接受的 `thinkingFormat`，避免保存触发后端 `validateModelCompat` 校验报错。

### 3.3 深层原始 JSON 逃生舱

- 将 `思考档位映射（JSON）` 与 `模型兼容参数覆盖（JSON）` 收进次级折叠项 `<details>自定义协议参数（JSON）</details>`（默认折叠）。
- 结构化控件与底层 JSON 保持双向同步；高级用户展开后仍可直接编辑任意合法 JSON 字段。

---

## 4. 实施清单与验收标准

1. 新增纯状态转换模块 [model-thinking-form.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/web/model-thinking-form.ts)，封装三态推导、状态切换、档位勾选、`thinkingFormat` 读写与跨协议清理逻辑。
2. 重构 [ModelSettings.tsx](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/web/ModelSettings.tsx) 与 [model-settings.css](file:///Users/lau/workspace/berserk/experiments/harness-lab/src/web/model-settings.css)，落地三态分段控件、OpenAI 思考格式下拉与次级 JSON 折叠区。
3. 新增单元测试 [model-thinking-form.test.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/tests/model-thinking-form.test.ts)，覆盖三态推导、自动写入/清除 `"off": null`、默认档位联动清理、OpenAI `thinkingFormat` 双向读写、其他自定义 JSON 键保留及切换 Anthropic 平台自动清理。
4. 扩展桌面端 E2E 测试 [model-selection.spec.ts](file:///Users/lau/workspace/berserk/experiments/harness-lab/tests/e2e/model-selection.spec.ts)，验证：
   - 预设 Kimi Code 自动识别为「支持思考（可关闭）」，不展示 OpenAI 专属「思考参数格式」；
   - 切换为「始终思考」无需手写 JSON 即自动保存 `thinkingLevelMap: { off: null }`；
   - OpenAI 平台支持通过下拉选择 `DeepSeek（thinking.type）` 并持久化 `compat.thinkingFormat: 'deepseek'`；
   - 「自定义协议参数（JSON）」默认折叠且展开后仍可编辑。
5. 同步更新 [.trellis/spec/frontend/harness-lab.md](file:///Users/lau/workspace/berserk/.trellis/spec/frontend/harness-lab.md)，通过 `typecheck`、`lint`（含边界检查）、`build`、Vitest 全量与 4 套桌面端 Playwright E2E，并核验截图。
