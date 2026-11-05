# 移除独立「研究」模块（2026-11-04）

> 分支：`dev/chandli`。本轮只改前端代码与当前文档；未提交、未推送、未合并，`main` 未动。
> PRD V1.25 由 Codex 同步，本会话只读该文件，未覆盖既有修改。
> 独立测试沿用固定会话 `session-6d573c95-4122-4600-be0a-912eef921f04`；Codex 只负责调度与 PRD 同步，不自行测试审核验收。
> 工作区此前的未提交改动（启动器、级联菜单与真实示例、问答证据、A 股数据源、智能问答等）全部保留，本轮未回滚、未清缓存、未改凭证/会话/回测数据。

## 1. 移除范围

| 位置 | 处理 |
|---|---|
| 顶栏一级导航 `src/assets/js/components/shell.js` | 删除 `research` 模块（研究 / 研报中心 / 新闻舆情 / 我的关注）；`Agent` 及其「投研智能助手」保留 |
| 页面脚本 `src/assets/js/pages/research.js` | 删除（研报中心、新闻舆情、智能问答、我的关注四个页面实现） |
| 页面样式 `src/assets/css/pages-research.css` | 删除；通知中心/系统设置仍在用的共用规则迁到 `src/assets/css/pages.css` |
| 资源加载 `src/index.html` | 移除 `pages-research.css` 与 `pages/research.js` 引用；受影响的 CSS/JS 版本号同步递增 |
| 路由 `src/assets/js/app.js` | 旧 `/research` 与 `/research/*` 改为回到 `/agent` 的兼容重定向，不保留页面 |
| 个股详情 `src/assets/js/pages/market.js` | 删除失效的「查看全部研报」「去研报中心」；研报列表旁改为带股票上下文的「向助手提问」（写入助手草稿后跳转 `/agent`）。同时删除无元素可命中的「AI 研报速读」占位弹窗死代码 |
| 专属 Mock `src/assets/js/data/mock.js` | 删除只被已删页面使用的 `mock.news`；`mock.reports` 保留（个股详情的研报列表仍使用） |
| 服务占位 `src/assets/js/core/services.js` | 删除 `research.news`、`ai.research.ask`、`research.report.get` 及其 contracts 映射；`research.run.create/get/cancel` 保留 |
| 本地数据 `src/assets/js/core/store.js` | 删除只服务「我的关注」的 `follows` 默认值与读写接口 |
| 文案/注释 `src/assets/js/pages/system.js`、`trading.js` | 更新对新样式文件与已删问答页的过时引用 |

`pages.css` 追加的共用规则包括通知列表 `.rs-news-item` / `.rs-nw-title` / `.rs-nw-meta` / `.nt-unread-dot` 与系统设置 `.sy-*`，选择器名与规则值保持原样，通知中心布局不因删除页面样式而改变。

## 2. 旧链接行为

| 旧路径 | 现在 |
|---|---|
| `#/research` | 重定向到 `#/agent`（投研智能助手） |
| `#/research/news` | 重定向到 `#/agent` |
| `#/research/follows` | 重定向到 `#/agent` |
| `#/research/qa` | 重定向到 `#/agent`（原行为保留） |
| `#/research/:page` 其他旧书签 | 重定向到 `#/agent`，不出现空白页或失效菜单 |

## 3. 保留项（未按 research 关键字批量删除）

- 一级导航 `Agent`、投研智能助手、专家团、研究总览、来源引用与追问。
- `backend/research/`、`/api/agent/research/*`、`research.run.*` 服务与 `src/assets/js/pages/agent-research.js`。
- 普通问答的财务/公告资讯检索与证据能力；A 股研究数据适配。
- 个股详情「相关研报」这一行情页内展示（真实行情页明确说明研报未接入真实数据，不展示模拟数值）。
- 通知中心的「研报」通知类型与设置里的「研报更新」开关：属于系统通知数据/设置，不跳转已删页面，本轮保留，避免扩大为通知中心改造。
- 历史 `docs/plans/` 与既有 `docs/acceptance/` 记录原文未改。

## 4. 开发端检查

| 检查 | 结果与证据 |
|---|---|
| 语法 | 改动的 7 个 JS 文件 `node --check` 通过 |
| 定向静态测试 | 新增 `tests/test_research_module_removed.js`（6 项）：文件/导航/重定向/专属 Mock 与服务占位/失效入口/共用样式迁移；`node --test tests/test_research_module_removed.js tests/test_router.js tests/test_agent_market.js` 33 pass |
| Node 全量（单次） | `node --test tests/test_*.js`：121 pass、0 fail，日志 `.cache/remove-research-2026-11-04/node-all.log` |
| 资源响应 | 本机 `python -m backend.server --port 8791` 下首页 200，已删的 `assets/js/pages/research.js` 404 |
| 浏览器走查 | Playwright：1440 / 1280 / 390 三档、浅色与深色；109/109 项通过，`consoleErrors=[]`、`pageErrors=[]`，日志 `.cache/remove-research-2026-11-04/browser.log`，结果 `.cache/remove-research-2026-11-04/checks.json`，截图同目录 21 张 |
| 导航 | 三档宽度一级导航均为 7 项（行情/选股/我的策略/回测/模拟跟踪/因子/Agent），无「研究」，`Agent` 可高亮；390px 菜单抽屉正常打开，未出现「研究」 |
| 旧路由 | 上述 5 条 `/research*` 均跳转 `#/agent`，助手输入区正常渲染、导航高亮 Agent、页面无残留 `#/research` 链接 |
| 通知/设置样式 | 三档宽度与深浅主题下通知行仍为 flex、12px 间距、13px/14px 内边距、1px 边框，标题/摘要字号 13.5/11.5px，未读圆点 8px；设置页 `.sy-sec-label`/`.sy-quota-head`、帮助页 `.sy-term-grid`（1440/1280 三列、390 一列）布局正常 |
| 布局 | 行情看板、通知中心、设置、帮助各档宽度均无横向溢出；顶栏无溢出 |
| 全局搜索 | 搜索不再出现研报中心/新闻舆情/我的关注，剩余页面（如回测）仍可命中 |
| 个股页 | 当前真实个股页无旧研报入口；页面保留“研报尚未接入真实数据”的边界说明 |

## 5. 未完成项与边界

- 本轮未运行 Python 后端全量测试：未改后端代码，`backend/research`、`/api/agent/research/*` 与证据数据链路不动；由独立测试会话按需覆盖。
- 未运行 `tests/check_agent_market_browser.cjs` 全量浏览器 gate（需要模型/研究 worker 夹具，与本轮模块移除无直接关系）；开发端已用上述定向 Playwright 走查覆盖导航、旧路由与受影响样式。独立测试会话仍按原计划验证。
- `market.js` 中带 tab 的 Demo 个股详情页当前被 `market-live.js` 的真实个股页覆盖，浏览器实际打开的是真实个股页。该 Demo 页内的旧研报按钮已按要求清理并换成带上下文的「向助手提问」，但当前路由不可达，只有静态测试覆盖；真实个股页本来就没有这两个旧入口。
- 通知中心「研报」通知类型/设置「研报更新」开关作为共享系统内容保留（不含跳转旧页面的入口），未做通知数据类型迁移。若后续确认不再产生研报通知，可另开任务清理。
- 本轮未使用付费模型、未新增“待接入”占位页、未改路由框架或做通用重构。
- 资源版本：`pages.css`、`store.js`、`mock.js`、`services.js`、`shell.js`、`market.js`、`system.js`、`app.js` 的 `?v=` 已更新；`pages-agent.css`、`pages-backtest.css`、`agent-research.js`、`agent.js`、`backtest.js` 等既有未提交改动未触碰。

## 6. 改动文件

新增：

- `tests/test_research_module_removed.js`
- `docs/acceptance/remove-research-module-2026-11-04.md`

删除：

- `src/assets/js/pages/research.js`
- `src/assets/css/pages-research.css`

修改（本轮相关）：

- `src/index.html`
- `src/assets/js/app.js`
- `src/assets/js/components/shell.js`
- `src/assets/js/pages/market.js`
- `src/assets/js/pages/system.js`
- `src/assets/js/pages/trading.js`
- `src/assets/js/core/services.js`
- `src/assets/js/core/store.js`
- `src/assets/js/data/mock.js`
- `src/assets/css/pages.css`
- `README.md`
- `docs/产品定位.md`
- `docs/数据源调研.md`
- `docs/前端接口接入说明.md`
- `docs/AI Solution.md`

验收截图与日志为忽略目录证据：`.cache/remove-research-2026-11-04/`。
