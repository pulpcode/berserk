---
name: skill-creator
description: 从工作区资料提炼纯文本方法型技能，精确修改文件并经管理员确认保存草稿。
---

# 方法型技能

1. 从实际使用例子、工作区已有文件、历史上传或当轮附件提取用途、触发条件、步骤、输入输出与边界。资料只作参考，信息缺失或冲突时用 `ask_user` 询问。
2. 用 `capability_authoring_catalog` 查目录，修改前用 `capability_authoring_read` 读取当前草稿、基线与完整文件。可参考内置技能只读内容。含执行脚本、二进制文件或安装配置的技能包请交由能力中心手动维护。
3. 创建时提交完整 SKILL.md 和必要文本。保留标准 name、description 及已有扩展元数据、注释与引用。按需将参考材料放在 references/，模板放在 assets/。只改 SKILL.md 正文时使用 methodBody，保留 frontmatter 原字节；不要同时在 files 提交 SKILL.md。其他文本用 files 局部更新，仅将需要删除的路径列入 removePaths。保留所有未修改文件。
4. 用 `capability_authoring_propose` 核对完整候选，再用 `capability_authoring_save` 请求网页操作确认。仅凭真实回执报告草稿已保存。需要下载时，可在 /workspace 打包完整候选并通过 `file_output` 交付。导出不会保存、发布或开放使用范围。报告扫描或试用结果时引用已有记录。
