# 能力市场与 TradingAgents 团队网络验收

日期：2026-11-17。工作目录 `/Users/changjunli/Documents/Proj/TradingAssistant`，分支 `dev/chandli`。

## 本次交付

- 市场采用左侧分类、右侧搜索和紧凑卡片；窄屏使用横向分类。
- 团队列表只展示 TradingAgents；分析师、研究员、交易员、风控四组及 12 名成员收进团队详情。独立 Agent 列表保留默认助手。
- 搜索内部职责、成员及历史团队名可定位 TradingAgents。内部详情链接、角色定义和执行 ID 保留。
- 网络支持点击业务组、成员和根节点，联动高亮连线与详情。成员配置继续进入原详情；来源与依赖折叠展示。
- 当前状态与使用操作沿用真实目录和会话链路；模型缺失时可进入模型配置。对话和运行卡统一使用 TradingAgents 名称。

## 自动化结果

1. `node --test tests/test_*.js`：140 项通过。
2. `python -m unittest tests.test_agent_market tests.test_agent_features tests.test_agent_sessions tests.test_agent_skills`：68 项通过。测试进程清空 HTTP/HTTPS/ALL_PROXY 及其小写变量，避免本机代理干扰回环 HTTP 测试。
3. `node tests/check_agent_market_browser.cjs --market-only`：22 组检查通过，1440、1280、390 宽度，零浏览器错误。通过 `TA_PLAYWRIGHT_MODULE` 指向现有 Playwright，`TA_CHROMIUM` 指向系统 Chrome。夹具使用临时端口和独立数据，模型调用为本机桩服务，付费调用为 0。

浏览器覆盖：四组、12 成员、鼠标和键盘节点选择、成员配置跳转、状态筛选、默认助手固定展示、未发送草稿恢复、团队选用、分类前进后退、详情返回、异步响应和原外框复用。原断言以条目数量区分类别，现团队与 Agent 均为 1 项；已同时检查卡片所属分类，避免误认上一分类的结果。

## 实际服务

使用当前目录 `python main.py` 重启同一 8765/8766 服务，未启动其他工作树产品实例。实际 `http://127.0.0.1:8765/` 已检查：团队目录仅 1 项，TradingAgents 网络 4 组/12 成员，新闻分析师节点联动正确，390 宽无横向溢出，浅色和深色主题正常。

- [市场目录截图](../assets/acceptance/agent-market-2026-11-17/market-desktop.png)
- [团队网络截图](../assets/acceptance/agent-market-2026-11-17/network-desktop.png)
- [深色主题截图](../assets/acceptance/agent-market-2026-11-17/network-dark.png)
- [移动端截图](../assets/acceptance/agent-market-2026-11-17/network-mobile.png)

本次验证范围为目录、界面和既有交互回归；没有重新运行付费研究，不作为模型回答或研究质量的新验收。用户原有 `docs/PRD.md` 修改不纳入本次提交。
