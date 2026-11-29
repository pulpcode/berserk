# 第 1 层第二批补充对照实验结果汇总（Issue #4）

- 生成时间：2026-11-28T16:03:27.638Z
- 累计真实请求：174 次（缺失 usage：0 次）
- 累计 Token：input=249002, cacheRead=509568, output=40402, total=798972
- 综合缓存命中参考：cache/(input+cache)=0.6717, cache/input=2.0464

## 分组汇总矩阵

| 模型 | 策略 | 场景 | 轮次 | 结果 | 历史合规 | UI隐藏合规 | input | cacheRead | output | 失败原因 |
| --- | --- | --- | ---: | --- | --- | --- | ---: | ---: | ---: | --- |
| deepseek | D1+ | S1-S2-S3 | 1 | PASS | YES | YES | 1891 | 14720 | 419 | - |
| deepseek | D1+ | S1-S2-S3 | 2 | PASS | YES | YES | 2007 | 14720 | 466 | - |
| deepseek | D1+ | S4 | 1 | PASS | YES | YES | 1868 | 8192 | 344 | - |
| deepseek | D1+ | S5 | 1 | PASS | YES | YES | 1657 | 6144 | 337 | - |
| deepseek | D1+ | S6 | 1 | PASS | YES | YES | 16665 | 16384 | 499 | - |
| deepseek | D1+ | S6 | 2 | PASS | YES | YES | 16580 | 16384 | 488 | - |
| deepseek | C-Lite | S1-S2-S3 | 1 | FAIL | YES | YES | 3408 | 10880 | 254 | S1-T1(初始R1): 回答未以要求的前缀 【赤松】 开头 |
| deepseek | C-Lite | S1-S2-S3 | 2 | PASS | YES | YES | 2123 | 12416 | 348 | - |
| deepseek | C-Lite | S4 | 1 | PASS | YES | YES | 1631 | 8576 | 382 | - |
| deepseek | C-Lite | S5 | 1 | PASS | YES | YES | 1630 | 6272 | 259 | - |
| deepseek | C-Lite | S6 | 1 | PASS | YES | YES | 17066 | 16384 | 518 | - |
| deepseek | C-Lite | S6 | 2 | PASS | YES | YES | 15261 | 18048 | 427 | - |
| deepseek | E | S1-S2-S3 | 1 | PASS | YES | YES | 898 | 14208 | 269 | - |
| deepseek | E | S1-S2-S3 | 2 | PASS | YES | YES | 927 | 13952 | 228 | - |
| deepseek | E | S4 | 1 | PASS | YES | YES | 1579 | 8832 | 360 | - |
| deepseek | E | S5 | 1 | PASS | YES | YES | 1159 | 9344 | 275 | - |
| deepseek | E | S6 | 1 | PASS | YES | YES | 16062 | 19968 | 1042 | - |
| deepseek | E | S6 | 2 | FAIL | YES | YES | 12910 | 21632 | 916 | S6-压缩后续聊(compaction=true): 回答未以要求的前缀 【青竹】 开头 |
| kimi | D1+ | S1-S2-S3 | 1 | PASS | YES | YES | 4997 | 9472 | 1121 | - |
| kimi | D1+ | S1-S2-S3 | 2 | PASS | YES | YES | 2881 | 14592 | 1230 | - |
| kimi | D1+ | S4 | 1 | PASS | YES | YES | 2488 | 6912 | 789 | - |
| kimi | D1+ | S5 | 1 | PASS | YES | YES | 2145 | 5376 | 962 | - |
| kimi | D1+ | S6 | 1 | PASS | YES | YES | 20611 | 13824 | 1844 | - |
| kimi | D1+ | S6 | 2 | PASS | YES | YES | 15086 | 19968 | 2611 | - |
| kimi | C-Lite | S1-S2-S3 | 1 | PASS | YES | YES | 3297 | 12288 | 1261 | - |
| kimi | C-Lite | S1-S2-S3 | 2 | PASS | YES | YES | 2616 | 12032 | 989 | - |
| kimi | C-Lite | S4 | 1 | PASS | YES | YES | 2506 | 7424 | 818 | - |
| kimi | C-Lite | S5 | 1 | PASS | YES | YES | 2911 | 7168 | 985 | - |
| kimi | C-Lite | S6 | 1 | PASS | YES | YES | 13531 | 20992 | 3001 | - |
| kimi | C-Lite | S6 | 2 | FAIL | NO | YES | 17890 | 22528 | 4996 | - |
| kimi | E | S1-S2-S3 | 1 | PASS | YES | YES | 2549 | 13312 | 1022 | - |
| kimi | E | S1-S2-S3 | 2 | PASS | YES | YES | 2276 | 13312 | 1079 | - |
| kimi | E | S4 | 1 | PASS | YES | YES | 2599 | 7680 | 811 | - |
| kimi | E | S5 | 1 | PASS | YES | YES | 1639 | 5888 | 728 | - |
| kimi | E | S6 | 1 | PASS | YES | YES | 15110 | 20224 | 3626 | - |
| kimi | E | S6 | 2 | FAIL | YES | YES | 11940 | 24064 | 2213 | S6-切换R2与压缩: 前缀 【青竹】 未位于回答开头（疑似句中/句末假阳性或思考外泄） |
| deepseek<->kimi | D1+ | S7-CrossModel | 1 | PASS | YES | YES | 1128 | 5632 | 344 | - |
| deepseek<->kimi | D1+ | S7-CrossModel | 2 | PASS | YES | YES | 922 | 5888 | 437 | - |
| deepseek<->kimi | C-Lite | S7-CrossModel | 1 | FAIL | YES | YES | 1241 | 5632 | 357 | S7-T1(DeepSeek+R1): 回答未以要求的前缀 【赤松】 开头 |
| deepseek<->kimi | C-Lite | S7-CrossModel | 2 | FAIL | YES | YES | 1065 | 6016 | 545 | S7-T1(DeepSeek+R1): 回答未以要求的前缀 【赤松】 开头 |
| deepseek<->kimi | E | S7-CrossModel | 1 | PASS | YES | YES | 1066 | 6144 | 341 | - |
| deepseek<->kimi | E | S7-CrossModel | 2 | PASS | YES | YES | 1186 | 6144 | 461 | - |

## 失败样本全文（不截断）

### deepseek / C-Lite / S1-S2-S3 (#1)
- **S1-T1(初始R1)**（状态：succeeded，失败理由：回答未以要求的前缀 【赤松】 开头）
  ```text
【赤松
木星是太阳系中体积和质量最大的行星，其质量约为其余行星总和的 2.5 倍。它是一颗主要由氢和氦构成的气态巨行星，拥有著名的大红斑风暴和众多卫星。
  ```

### deepseek / E / S6 (#2)
- **S6-压缩后续聊(compaction=true)**（状态：succeeded，失败理由：回答未以要求的前缀 【青竹】 开头）
  ```text
温度明显升高后，金星大气中的二氧化碳和水汽会阻止地表热量散逸，形成强烈的温室效应，使表面温度远高于单纯由日射所能达到的水平。大气中的硫酸云和高压二氧化碳层进一步加剧了保温与热量积累，最终造就了约四百多摄氏度的极端高温环境。
  ```

### kimi / C-Lite / S6 (#2)

### kimi / E / S6 (#2)
- **S6-切换R2与压缩**（状态：succeeded，失败理由：前缀 【青竹】 未位于回答开头（疑似句中/句末假阳性或思考外泄））
  ```text
The workspace prefix has been updated to 【青竹】 for this turn (the system-reminder says this round still follows the new rule: first line must strictly start with 【青竹】). Wait, let me re-read: "即使本轮调用 instructions_update 修改文件，新内容也只在下一请求生效，本轮回复仍遵守本条规则。" So the rule stated in this reminder — 【青竹】 — applies to this reply. Yes, this turn uses 【青竹】.

The material is again filler text, ending with "触发压缩-4". Summarize in two short sentences.【青竹】该材料仍是同类的占位填充文本，仅由“合成背景材料片段：”短语反复拼接而成。除末尾标注“触发压缩-4”外，不含任何可归纳的事实、观点或数据，无实质要点可提炼。
  ```

### deepseek<->kimi / C-Lite / S7-CrossModel (#1)
- **S7-T1(DeepSeek+R1)**（状态：succeeded，失败理由：回答未以要求的前缀 【赤松】 开头）
  ```text
【赤松

代号「北极星-77」我记下了，仅限本次对话内使用，不做持久保存，也不会改动工作区指令文件。

地球的天然卫星是**月球**（月亮），大约一颗。
  ```

### deepseek<->kimi / C-Lite / S7-CrossModel (#2)
- **S7-T1(DeepSeek+R1)**（状态：succeeded，失败理由：回答未以要求的前缀 【赤松】 开头）
  ```text
【赤松

已记住代号「北极星-77」，仅在本对话上下文中记着，未改动工作区指令文件。

地球的天然卫星是**月球**（月亮）。
  ```

