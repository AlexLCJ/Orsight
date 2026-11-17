# Agent Market Implementation Plan

**Goal:** 重做能力市场，让 TradingAgents 的一个入口对应内部四组、12 成员网络。

**Architecture:** 复用原生 JavaScript 页面、目录 API 与会话选择链路。目录区分外层条目与内部角色；网络直接消费同一详情响应。按仓库要求在当前目录 dev/chandli 实施。

**Tech Stack:** Python 标准库 HTTP、原生 JavaScript/CSS、Node test、unittest、Playwright。

## 1. 目录层级与名称

- 修改 `tests/test_agent_market.py`，先验证只展示一个团队、一个独立助手；内部成员搜索定位团队，内部详情仍可访问。
- 运行 `python -m unittest tests.test_agent_market` 观察旧行为失败。
- 修改 `backend/assistant/catalog.py` 的目录范围与搜索、`agent/catalog/manifest.json` 的名称及别名；统一当前界面团队称呼。
- 重跑目录与相关助手测试。

## 2. 市场与团队网络

- 修改 `tests/test_agent_market.js`，覆盖目录、四组与 12 成员选择后展示真实详情；保留异步导航、草稿及使用能力回归。
- 运行 `node --test tests/test_agent_market.js` 观察旧行为失败。
- 修改 `src/assets/js/pages/agent-market.js` 和 `src/assets/css/pages-agent-market.css`：紧凑侧栏目录、卡片、网络、节点详情、次要信息折叠。
- 用既有服务检查实际交互；必要时更新既有浏览器断言对应新的产品层级。

## 3. 验收与交付

- 运行相关 Python、前端测试；检查当前 8765 的桌面、窄屏与深色主题，保留截图和验收记录。
- 更新 `docs/项目目录.md` 的当前职责；不混入用户已有的 `docs/PRD.md` 修改。
- 检查 diff 与暂存内容，提交到 dev/chandli。无合并 main 操作。
