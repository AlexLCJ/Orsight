# 可比公司分析（comps-analysis）

- `SKILL.md`：本项目使用的 A 股适配版方法（版本 1.0.0-ta），由 `agent_skills.py` 读取正文，作为研究方法说明加入默认助手的提示词。
- `upstream/SKILL.md`、`upstream/LICENSE`：Anthropic financial-services 仓库固定提交 `574ed3624aebd0418c7e96cd101262f30210ab26` 的原文与 Apache-2.0 许可证。

改动说明（Apache-2.0 第 4 条）：面向 A 股及港股同行；输出改为对话中的中文表格与解读，不生成 Excel；不访问 S&P、FactSet 等机构数据源；有效数据少于 3 家时不下相对估值结论。不执行任何脚本，不安装依赖。
