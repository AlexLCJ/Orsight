# 市场与 Agent 编排界面

在 `dev/chandli` 当前目录落地已确认的设计，复用实际 8765 服务。

1. 市场采用横向分类、场景入口和三列紧凑卡片。团队与独立 Agent 在一个目录内筛选；只展示已登记产品，不填充示例员工。
2. TradingAgents 内展示四个业务组卡片，点击展开成员卡片，成员详情复用同一角色定义。
3. Agent 详情分为编排、Prompt、工具与依赖。角色身份卡、文档、上下文文件夹、工具插口使用不同造型；悬停操作、选中状态、连线和详情联动。
4. 从当前 Python 源码读取提示词模板、工具签名及注入参数。展示定义而非虚构执行记录；情绪分析的预取与 tool-calling 回路分别呈现。
5. 补充有意义的数据及交互测试，验证搜索/异步切页、选择执行者保留草稿、移动端、全部 13 个角色，并在实际 8765 入口留存截图与验收记录。

参考：[WorkBuddy 专家市场](https://open.workbuddy.cn/docs/expert) 的目录与使用入口；[LangSmith Studio](https://docs.langchain.com/langsmith/studio) 的图与节点详情联动；[Flowise Agentflow](https://docs.flowiseai.com/using-flowise/agentflowv2) 的节点语义、工具依赖与输入映射。
