# 财报业绩解读（earnings-analysis）

- `SKILL.md`：本项目使用的 A 股适配版方法（版本 1.0.0-ta），由 `agent_skills.py` 读取正文，作为研究方法说明加入默认助手的提示词。
- `upstream/SKILL.md`、`upstream/LICENSE`：Anthropic financial-services 仓库固定提交 `574ed3624aebd0418c7e96cd101262f30210ab26` 的原文与 Apache-2.0 许可证。

改动说明（Apache-2.0 第 4 条）：面向 A 股定期报告与业绩预告；输出改为对话中的中文结构化解读，不生成 Word/图表；只使用本次检索资料与用户材料，不访问机构数据库或网页搜索；增加无资料时的缺口说明。不执行任何脚本，不安装依赖。
