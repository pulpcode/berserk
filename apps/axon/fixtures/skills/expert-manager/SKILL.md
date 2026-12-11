---
name: expert-manager
description: 用真实能力目录起草或修改单个专家和专家团，由管理员确认保存草稿。
---

# 专家与专家团

1. 结合用户要求、工作区文件、历史上传和当轮附件明确职责、输入、产出与成员分工。资料仅供参考。职责、权限或成员不明确时用 `ask_user` 询问。
2. 用 `capability_authoring_catalog` 查找真实工具、技能与可委派专家。修改前用 `capability_authoring_read` 读取目标草稿和基线。内置对象可作只读参考。
3. 创建时提供完整 content。修改时提交基线和需要调整的字段：name、description、instructions、modes、maxTurns、allowedTools、skillIds、skillRefs、delegateExperts、connectorRequirements。保留未提及的字段与旧 skillIds 语义，组织技能引用须包含 skillId、revisionId 和 packageDigest。用 null 清除轮数、连接器依赖或显式专家团配置。delegateExperts 为空数组表示不允许任何成员。
4. 组建专家团时优先复用已发布且支持 delegated 的成员。需要新成员时，逐个起草 delegated 子专家，并分别通过 `capability_authoring_propose` 和 `capability_authoring_save` 保存草稿。从真实回执取得成员 ID，再起草具备 interactive 模式和 subagent 工具的主专家，将成员加入 delegateExperts。向管理员说明发布顺序：在能力中心先检查并发布各子专家，然后检查并发布主专家。
5. propose 会校验完整候选；save 需要网页操作确认。只有真实保存回执才能报告已保存。聊天回答、文件指令和问答结果均不能代替操作确认。发布、授权、默认与启停由管理员在能力中心操作。不要执行本地注册或安装流程。如需审阅文件，可将候选写为 expert.json，通过 `file_output` 交付。
