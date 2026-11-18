# 市场与 Agent 编排界面验收

日期：2026-11-18。开发目录 `/Users/changjunli/Documents/Proj/TradingAssistant`，分支 `dev/chandli`。

## 产品行为

- 市场采用横向能力分类、用途入口和三列紧凑卡片；可按全部、Agent、团队筛选。当前实际目录展示 TradingAgents 和投研智能助手，内部成员保留在团队中。
- TradingAgents 详情展示分析师、研究员、交易员、风控四组。点击业务组切换成员卡片，相关连线高亮；成员进入同一份角色定义。
- 角色身份卡包含职责、所属团队和 Prompt / 工具入口。悬停或键盘聚焦显示“使用”；成员通过其登记的执行团队带回对话，保留未发送草稿。
- 编排图使用上下文文件夹、Prompt 文档、员工身份卡、工具插口和报告组件。点击节点联动详情与连线；支持缩放、居中和适应画布，手机画布可横向滚动。
- 工具页显示依赖网络和参数端口映射，区分任务注入和模型生成。Prompt 通过模块目录、变量标记和模板原文查看。

## 数据来源与实现范围

`backend/assistant/blueprints.py` 通过 AST 读取本项目安装的 TradingAgents 角色、工具签名和提示词，以及默认助手的系统规则与资料包装模板。目录列表不附完整模板，角色详情按需读取，不导入或执行上游模型框架。

新闻、基本面与技术分析展示工具调用回路；情绪分析展示资料预取后进入 Prompt；研究员、交易员与风控展示报告和讨论上下文。默认助手的可选 NeoData 依赖标明启用条件。状态输出字段来自当前角色代码。

页面展示编排定义与带占位符的源码模板；运行时数据、实际调用轨迹和付费研究质量不在此次验收范围。

设计参考：[WorkBuddy 专家市场](https://open.workbuddy.cn/docs/expert) 的目录、专家团及使用入口；[LangSmith Studio](https://docs.langchain.com/langsmith/studio) 的节点与图交互；[Flowise Agentflow](https://docs.flowiseai.com/using-flowise/agentflowv2) 的节点语义及数据依赖。页面保留 Orsight 的配色和现有运行入口。

## 验证

- `node --test tests/test_*.js`：142 项通过。
- `python -m unittest tests.test_agent_market tests.test_agent_features tests.test_agent_sessions tests.test_agent_skills tests.test_agent_blueprints`：73 项通过（本机 HTTP 测试清除代理环境变量）。
- `tests/check_agent_market_browser.cjs --market-only`：22 组回归通过，覆盖市场切换、异步响应、筛选、前进后退、草稿恢复和隔离夹具的团队研究流程。无浏览器错误、无外部浏览器请求、无付费调用。
- `tests/check_agent_design_browser.cjs`：1440、1280、390 三种宽度通过；检查悬停使用、业务组切换、节点与连线、参数映射、Prompt 组成、缩放、草稿保留，遍历全部 13 个 Agent 定义。
- `tests/check_agent_design_browser.cjs --live`：通过 `python main.py` 启动的实际 **8765** 服务验收相同页面与定义。实际服务未发起模型研究；截图均来自此入口。
- `git diff --check` 通过。未修改模型配置、会话、凭证和用户已有的 `docs/PRD.md` 改动。

浏览器命令使用已安装 Playwright：`TA_PLAYWRIGHT_MODULE=/Users/changjunli/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright`，`TA_CHROMIUM=/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`。

## 证据

[汇总](../assets/acceptance/agent-market-2026-11-18/verification.json) · [实际服务记录](../assets/acceptance/agent-market-2026-11-18/design-report.json) · [隔离交互记录](../assets/acceptance/agent-market-2026-11-18/interaction-report.json) · [回归记录](../assets/acceptance/agent-market-2026-11-18/regression-report.json)

[市场](../assets/acceptance/agent-market-2026-11-18/market-1440.png) · [团队](../assets/acceptance/agent-market-2026-11-18/team-1440.png) · [编排](../assets/acceptance/agent-market-2026-11-18/flow-1440.png) · [工具映射](../assets/acceptance/agent-market-2026-11-18/tools-1440.png) · [Prompt](../assets/acceptance/agent-market-2026-11-18/prompt-1440.png) · [手机](../assets/acceptance/agent-market-2026-11-18/flow-390.png) · [深色](../assets/acceptance/agent-market-2026-11-18/tools-dark.png)
