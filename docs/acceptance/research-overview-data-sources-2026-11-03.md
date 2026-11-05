# 专家团研究总览与 A 股研究数据源：开发自检（2026-11-03/04）

> 执行：固定 DSH 开发会话 `3964691a-db8a-4b0f-8a0a-e700292c6984`，分支 `dev/chandli`。本轮不提交、不推送、不合并 `main`；独立复测仍交 `6d573c95-4122-4600-be0a-912eef921f04`。保留此前目录整理、指数基准、实验版本、能力菜单、5 个回测示例和启动器改动。

## 1. 根因

### 1.1 为什么没有研究总览

截图中的运行 `run-668ec545f90160ba`（宇树科技-W，`688836.SS`）实际保存了 12 份角色报告、最终 `decision`、14 处 `dataGaps` 和轨迹，但没有独立的“总览”字段，也不存在生成/汇总步骤：

- `backend/research/worker.py` 的 `final` 事件只发送 `rating`、`missingRoles`、`dataSources`、`decision`、`settings`。
- `backend/research/runs.py` 只保存角色报告、评级和经理原文，没有 `overview`。
- `src/assets/js/pages/agent-research.js` 只按团队/角色渲染“已完成”状态、评级标签、来源、缺口和轨迹；经理原文在成员报告的折叠详情中，缺一个面向用户的首屏总结。
- 因此不是前端 CSS 隐藏，也不是模型没有产出，而是**数据/前端链路从未定义总览**。

### 1.2 为什么 A 股研究访问 Yahoo/FRED

`backend/data/cn_market.py` 原只处理 A 股价格，并把可选的 NeoData 前置到 `fundamental_data` / `news_data`；未使用 NeoData 时，TradingAgents 的默认链仍是：

- 财务/三表 → `sec_edgar,yfinance`
- 新闻/内部人 → `yfinance`
- 宏观 → `fred`

本机 NeoData 未配置凭证；同时 Yahoo 被限流，默认 vendor 每个工具/角色各自重试，导致截图中 `get_fundamentals/get_news/...` 反复 3 次后 `DATA_UNAVAILABLE`；`get_macro_indicators('cpi')` 直接请求 FRED 且没有 `FRED_API_KEY`。这是**市场与工具未按地区选择供应商**，不是标的“没有数据”。

## 2. 改动

### 2.1 研究总览

新增 [backend/research/overview.py](../backend/research/overview.py)：

- 从最终经理 `decision` 中解析 `Executive Summary`、`Investment Thesis`、`Time Horizon` 等段落；从已保存的经理/风险/交易成员报告提取关键依据、风险与后续观察。
- 不额外调用模型；不把 `Buy/Underweight` 翻译成一句话来代替总结。
- 计算 `limited`、资料缺口数、缺失角色、报告中 `DATA_UNAVAILABLE` 提及数、来源和可信边界。
- 新 run 在 `runs._handle(final)` 时生成并保存 `overview`；历史 run 在 `public_run()` 读取时从已保存正文回退生成，标记 `historicalFallback=true`，不修改原报告文件。
- 流式协议不新增事件类型；最终 `final` 事件已包含经理原文，随后同一 run 的轮询响应携带 `overview`，因此首屏无需额外模型调用或重复研究。
- 前端 [agent-research.js](../src/assets/js/pages/agent-research.js) 在成员团队之前默认展示总览，含评级、结论、关键依据、主要风险、完整性与边界、后续关注；有缺口时顶部显示“研究受限”。经理原文保留在“查看经理原始判断（未改写）”折叠区及成员详情中。
- 前端 [agent.js](../src/assets/js/pages/agent.js) 对本地历史 run 自动调用一次 `research.run.get` 补取总览，之后保存到本地记录。
- 样式 [pages-agent.css](../src/assets/css/pages-agent.css)：沿用 Orsight 中性白灰/炭灰、铜橙强调色；桌面双栏、390px 单栏。

### 2.2 A 股研究数据

新增 [backend/data/cn_research.py](../backend/data/cn_research.py)，仅在 worker 发现 `A_SHARE` 符号时安装 `cn_eastmoney`，配置：

| 类别 | A 股 vendor 链 |
|---|---|
| `fundamental_data` | `cn_eastmoney`（若 NeoData 已配置则为 `neodata,cn_eastmoney`） |
| `news_data` | `cn_eastmoney`（同上） |
| `macro_data` | `cn_eastmoney` |

非 A 股保持原链。`worker.py` 把 `cn_research` 安装在 `cn_market.install()` 之后，避免 A 股继续落到 SEC/Yahoo/FRED。

## 3. 每个工具的真实来源与本次样本

数据实际请求为 2026-11-04；研究截至日按用户给的 2026-11-03（因此历史截至日不返回当前行情快照）。原始结果摘要保存在 Git 忽略的 `.cache/research-data-2026-11-04/smoke.json`。

| 工具 | 来源/覆盖 | 本次 688836 实测 | 600519 对照 |
|---|---|---|---|
| `get_fundamentals` | 东方财富个股行情/估值 + 业绩表（公司公告口径） | 最近报告期 2026-09-30，营收 1,817,290,048.48 元、归母净利 386,691,923.61 元；历史截至日不使用当前市值 | 贵州茅台最新报告期成功 |
| `get_balance_sheet` quarterly/annual | 东方财富 `RPT_DMSK_FN_BALANCE` | Q3 与 2022–2025 年度均返回；公告日不晚于截至日 | 成功 |
| `get_cashflow` quarterly/annual | 东方财富 `RPT_DMSK_FN_CASHFLOW` | 成功，含经营/投资/筹资净额 | 成功 |
| `get_income_statement` quarterly/annual | 东方财富 `RPT_DMSK_FN_INCOME` | 成功，含营收、归母净利、费用 | 成功 |
| `get_news` | 东方财富公司公告 + 个股新闻 | 2026-10-20~11-03 返回 255 条，日期覆盖 10-21~11-03；标明“中国市场”来源和日期窗口 | 223 条 |
| `get_global_news` | 东方财富财经新闻列表（中国市场视角） | 7 天窗口返回 250 条，注明不是全球全量 | 成功 |
| `get_insider_transactions` | 东方财富股东增减持公告表 | 688836 **无已披露记录**，返回 `NO_DISCLOSURE_IN_SOURCE`，明确“不等于没有内部人交易/风险” | 600519 返回历史增减持；中国口径不等于美国 Form 4 |
| `get_macro_indicators('cpi')` | 东方财富经济数据中心（国家统计局口径） | 最新为 2026-09，同比 0.9%、环比 0.2%；国家=中国、月度、单位、定义均标明 | 同源 |
| `get_macro_indicators('fed_funds_rate')` | A 股适配明确拒绝 | `NO_DATA_AVAILABLE`，说明不调用 FRED、不用美国序列冒充中国宏观 | 同 |

**688836 真实可得性：** 腾讯报价返回名称“宇树科技-W”、代码 688836、市场科创板；本地前复权日线 **49 条，2026-08-19 至 2026-11-03**（2026-08-19 上市）。研究日 2026-11-03 在该区间内，故价格可用、财务/新闻可用度按上述来源返回；内部人交易无已披露记录，不能推断“没有交易”。

**缓存/冷却/日期：**

- 成功响应在同一 worker 内缓存 300 秒；同一 `source` 失败后冷却 120 秒，冷却期内明确提示，不重复请求，不把错误缓存为成功。
- 财务报告按 `REPORT_DATE` + `NOTICE_DATE` 过滤到截至日；新闻/公告按发布日期过滤；宏观按报告期过滤；历史截至日不读取当前行情。
- 宏观接口没有返回实际发布日期，输出明确写“发布日期：来源接口未返回（仅能确认报告期；不使用编造日期）”。这是剩余缺口，未用报告期冒充发布日。

## 4. 历史报告与边界

- 用现有真实 run `run-668ec545f90160ba` 验证：服务端 `public_run()` 在缺少 `overview` 时从保存的 `decision`/roles/dataGaps 生成；前端历史卡自动补取，显示“历史报告缺少结构化总览，已从保存正文提炼；未新增事实或数据”。
- 新 run 的 `overview` 会随 `run.json` 保存，`historicalFallback=false`。
- 原始 `decision`、角色报告、`dataGaps`、轨迹和原 run 文件没有被改写；总览只是新增字段和视图。
- 总览只提炼原文，不补造数据；数据缺口多时显示“研究受限”，不会把“减持”包装成证据充分的确定结论。

## 5. 自检

| 检查 | 命令/方式 | 结果 |
|---|---|---|
| 数据适配单测 | `python3 -m unittest tests.test_cn_research -v` | 7 项通过（截至日、来源、无披露、FRED 拒绝、冷却） |
| 总览单测 | `python3 -m unittest tests.test_research_overview -v` | 5 项通过（新 run 持久化、历史回退、缺口/无缺口） |
| 研究后端相关 | `python3 -m unittest tests.test_research_runs tests.test_research_overview tests.test_cn_research` | 41 项通过 |
| Python 全量 | `python3 -m unittest discover -s tests -t tests` | **Ran 263 tests, OK**（67.9s） |
| Node 全量 | `node --test tests/test_*.js` | **105 pass, 0 fail** |
| 助手前端 | `node --test tests/test_agent_chat.js` | 65 项通过，含总览默认展开/历史补取/无缺口状态 |
| 真实数据路由 | 研究 venv + `router.route_to_vendor`（`cn_eastmoney` 链） | 21 组真实工具调用；年/季报、新闻、CPI 成功；FRED 指标返回明确 NO_DATA |
| 真实浏览器 | 本地 8777 服务 + 现有 run，1440/390 | `.ar-overview` 可见、`limited`、“经理原文”与成员报告均在；0 页面错误；截图见下 |
| 浏览器全量 gate | `TA_PLAYWRIGHT_MODULE=…/playwright TA_TEST_PYTHON=python3 node tests/check_agent_market_browser.cjs` | **33 组流程 + 12 组布局通过**；`errors=[]`、`externalRequests=[]`、`paidModelCalls=0` |
| 付费模型 | — | **本轮未调用模型**；只做真实数据请求和离线/本地页面验证 |

截图：

- `.cache/visual-check/research-overview-1440.png`
- `.cache/visual-check/research-overview-390.png`

**离线/真实区分：** 单测和前端测试是离线/本地；第 3 节真实网络调用与第 5 节浏览器验证是真实数据/本地服务，不冒充完整模型研究。本轮没有运行新的 12 角色付费模型研究，避免再烧 60 次调用；总览的新 run 持久化由 `RunManager._handle(final)` 单测覆盖，历史真实 run 由实际保存材料验证。

## 6. 未完成 / 交独立测试

- [ ] 用默认 DeepSeek 跑一次真实 12 角色研究（可先选单一分析师降低调用），确认新 run 的 `overview` 从实际最终材料生成、流式轮询完成后保存、刷新恢复。
- [ ] 在有/无数据缺口的成功研究上检查总览默认展开与“研究受限”；桌面和 390px 滚动、折叠、历史补取。
- [ ] 官方中国宏观发布日：当前来源不返回发布日期，需接官方发布日历或人工核验；不能把报告期写成发布日。
- [ ] 非 A 股的 Yahoo/FRED 链路仍未改；本轮只修 A 股目标市场。
- [ ] 中国新闻来源是中文财经媒体的市场视角，不代表全球全量；新闻正文/链接的展示许可按来源条款另行确认。
- [ ] 688836 无股东增减持记录，只能说明该来源无已披露记录，不能写成“没有内部人交易”；需用户/独立测试确认措辞。
- [ ] 真实 Lab/Notebook 与本轮无关，未重跑；既有回测/启动器改动保持原样。

## 7. 未提交

工作区改动（含本轮与既有未提交项）全部保留；未提交、未推送、未合并。测试数据均在 `.cache/`，未污染默认 5 个回测示例或用户会话/凭证。
