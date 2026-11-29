# 技术设计：全平台统一 D1+ 上下文组装收敛

## 模块边界与数据流

```
ResourceSnapshot (request start) + SessionManager branch (berserk.request-resources.v1)
  │
  ├─► agentsFilesOverride ──► Pi DefaultResourceLoader ──► Context.systemPrompt (<project_context>)
  │
  └─► src/pi/instruction-reminder.ts (纯函数，零新增持久状态)
        ├─ resolveInstructionChangeReminder(snapshot, branch, workspaceId, active.id)
        │    • 首轮 / 未变更 => ''（零尾注，保 KV Cache）
        │    • 工作区清空   => <system-reminder>[工作区规则变更声明：已清空]...</system-reminder>
        │    • 指令更新     => <system-reminder>[工作区规则变更声明：已更新]...</system-reminder>
        ├─ sameTurnInstructionLockReminder(snapshot)
        │    • 仅当 active.changes.length > 0（本轮刚调用 instructions_update）时触发同轮续轮锁定
        └─ applyTransientInstructionReminder(context, reminder)
             • 仅 purpose === 'reply' 生效；purpose === 'compaction' 跳过
             • 浅拷贝 context.messages，追加独立 TextContent 块至最新原生 UserMessage
             • 协议无关：OpenAI Completions 与 Anthropic Messages 均由 Pi 原生适配器编码
             • 绝不原地修改消息、不落盘 JSONL、不挂到 toolResult
  │
  ▼
controlledStream (纯传输/并发/空闲超时/用量控制层)
  └─ onPayload: payload => providerPayload(config, payload)  // 不再碰 messages 数组
```

## 兼容与回退

- **零数据迁移**：不新增任何会话或模型配置 schema 字段，直接复用既有 `berserk.request-resources.v1`。
- **`providerPayload` 兼容保护**：旧版默认 DeepSeek（`isVerifiedDeepSeekModel(config) && provider === 'deepseek'` 且未声明 thinking 能力）仍保留 `thinking: { type: 'disabled' }`；非白名单第三方兼容端点不再被别名误伤。
- **回退方式**：独立特性分支 `feat/context-assembly-d1plus`，未合入 `main` 前或回退只需还原该分支的 4 个源码文件即可零副作用回滚。
