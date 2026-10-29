# 助手策略交接开发自检与验收清单（2026-10-29）

> 范围：`dev/chandli` 工作区未提交本包。开发项已在 PRD 第 7.2 节“开发完成清单”和 AI Solution 第 9.0 节打勾；本文件记录开发自检证据、未执行的人工/独立测试与剩余项，**不勾选** PRD 第 7.2.1～7.2.9 的产品验收清单。

## 1. 用户流程

1. 用户在投研智能助手中说“用 600519 的 MA5/20 回测 2022-07-01 到 2023-12-29”。
2. 服务端解析出结构化参数（代码、区间、MA 快/慢线），保存草案 v1；资金与费用使用明确标注的可修改默认值。此步不调用模型、不启动回测。
3. 缺少参数时在同一会话追问，用户用一句话补充后合并到同一草案并递增版本；也可直接编辑卡片后“保存修改”。
4. 用户核对标红/缺失项后点“确认并创建真实回测”。确认绑定草案 ID、版本与参数摘要；重复确认或重试复用同一 `clientRequestId` 对应的既有回测任务。
5. 卡片轮询既有 `backtest.job.get`，显示排队/运行/完成/失败/取消；成功后展示真实指标，并提供报告、代码查看与“基于这次结果追问”。
6. 结果追问把该 job 的参数、指标、交易与日志作为数据块交给现有问答服务；模型只解释程序计算的数值，不重写收益。
7. 刷新后从 `GET /api/agent/sessions/:id` 恢复草案卡及任务；“我的策略 → 送回测”仅对纯均线交叉规则建立带策略 ID/版本的草案，其他 Demo 规则明确提示未支持。

## 2. 开发自检结果

| 检查 | 命令/方式 | 结果 |
|---|---|---|
| 草案解析、版本、确认幂等、会话归属、未支持规则 | `python3 -m unittest tests.test_strategy_drafts -v` | 23 项通过 |
| 既有回测引擎/任务与新增 `source` 元数据 | `python3 -m unittest tests.test_backtest_engine tests.test_backtest_jobs -q` | 通过（并入下方 100 项） |
| 相关 Python 回归（回测、草案、会话、网关、功能） | `python3 -m unittest tests.test_backtest_engine tests.test_backtest_jobs tests.test_strategy_drafts tests.test_agent_sessions tests.test_agent_gateway tests.test_agent_features` | `Ran 100 tests ... OK` |
| 助手草案卡、确认、进度/结果、刷新恢复、策略送回测、同草案更新 | `node --test tests/test_agent_chat.js tests/test_strategy_handoff.js` | 63 项通过（61 + 2） |
| 路由与既有前端回归 | `node --test tests/test_router.js tests/test_agent_picker.js` | 通过 |
| Python/JS 语法 | `python3 -m py_compile strategy_drafts.py server.py backtest_jobs.py agent_sessions.py`；`node -e "new Function(...)"` | 通过 |
| 真实数据手动冒烟（开发自检，不作为产品验收） | 启动 `python3 server.py --port 8799`，经草案 API 创建并确认 600519 / MA5/20 / 2022-07-01～2023-12-29 | 任务 `succeeded`：总收益 -7.00%、最大回撤 18.47%、11 笔交易、年末权益约 929,999.59 元；结果 hash 前 12 位 `6546e1349b73`；job `source` 含 `draftId/draftVersion/confirmationId/sessionId`。确认重复点击复用同一 job。 |
| 真实会话路径（开发自检） | 本机已配置模型下 `POST /api/agent/message` 发送策略句，再读取 `/api/agent/sessions/:id` | 返回结构化草案与 `draftId`，会话恢复包含该草案；响应模型标注“本机策略草案”，未调用模型 |
| 同源保护 | 跨站确认草案返回 403；草案接口只允许本站页面写入 | 通过（`tests.test_strategy_drafts`） |
| 草案不调用模型 | HTTP 回归断言 `forward_agent_message` 未被调用 | 通过 |

冒烟任务写入 `.cache/backtests/` 与 `.cache/strategy_drafts/`，两者均被 `.gitignore` 忽略；自检结束后已删除本次产生的草案、会话和任务产物，避免污染本机历史记录。本机未启动 Lab 时 `/api/backtest/lab` 返回 501 及准备命令，符合既有语义；冒烟未打开原生 JupyterLab 页面。

### 2.1 I1 修复（独立测试发现，2026-10-29）

问题：新对话“帮我回测 600519”得到 v1 待补参卡；同会话补充“2022-07-01 到 2023-12-29，MA5/20”后，服务端正确返回同一 `draftId` 的 v2，但页面保留 v1 可编辑卡并新增 v2 卡，出现同屏两份表单；旧卡保存虽不会回退数据，但状态矛盾、易误操作。独立记录见 `strategy-draft-handoff-independent-2026-10-29.md`（原结论未改动）。

修复（仅前端渲染与轮询去重，不改后端、计算或任务系统）：

- `pages/agent.js` 按 `draftId` 找出该草案在对话中的最后一条消息，只有最后一条渲染可操作卡片；更早的同 ID 卡片改为只读说明“这份草案已更新，已由下方草案 vN 取代”，不再渲染输入框、保存与确认按钮。
- 新版本仍作为正常助手回复追加在补充消息之后，历史回复文字保持原顺序；不同 `draftId` 不互相替换。
- `pollDrafts` 按 `draftId` 只轮询当前卡片，避免同一任务被历史消息重复拉取。
- 刷新恢复（服务端会话与本地记录）复用同一渲染规则，因此刷新前后都只保留一份当前可操作卡。
- `pages-agent.css` 增加旧卡只读说明样式；`index.html` 同步 `pages-agent.css` / `pages/agent.js` 资源版本至 `20261029.2`。

修复后自检：

- `node --test tests/test_agent_chat.js`：61 项通过，其中新增 4 项覆盖“同 draftId 补充更新只保留一张可操作卡、确认绑定 v2”“不同 draftId 保留各自卡片”“服务端会话刷新恢复”“本地旧记录恢复”。新增用例直接通过页面 `send`/`feed` 复现旧问题，不只测内部函数。
- `node --test tests/test_agent_chat.js tests/test_strategy_handoff.js tests/test_router.js tests/test_agent_picker.js`：70 项通过。
- `node --test tests/test_*.js`：100 项通过；Python 相关 100 项通过（未改后端）。
- 开发自检未执行真实浏览器定向复测；独立测试会话（session-6d573c95-4122-4600-be0a-912eef921f04）已于 2026-10-29 16:43 完成真实浏览器定向复测并关闭 I1：1440/390 补充后仅一张可操作卡、旧卡只读、改参确认绑定 v3、刷新一致、不同 draftId 不合并；独立复核 61/70/100 项通过（证据见 `strategy-draft-handoff-independent-2026-10-29.md` 的“I1 复测”）。

## 3. 本包明确不勾选的验收项

以下仍需独立测试会话/人工按 PRD 第 7.2.5 节执行，不能因自动化通过而勾选：

- [ ] 浏览器中完整人工走查：桌面 1280/1440 与窄屏输入、草案卡编辑、确认弹窗、任务轮询、刷新恢复、结果追问。
- [ ] 真实模型对结果追问的回答质量（是否引用正确数值、是否说明局限、是否编造指标）。
- [ ] 固定 10 个策略案例（缺参、参数修改、拒绝、重复确认、复跑一致率）。
- [ ] Lab 中打开由草案确认创建的 Notebook、Run All、另存版本与结果 hash 一致。
- [ ] 用户修改 Notebook 后的受控执行与新结果回传（不在本包范围）。
- [ ] 更多策略规则、指数基准、停牌/涨跌停、历史财务/估值数据（不在本包范围）。

## 4. 修改文件

新增：

- `strategy_drafts.py`：草案解析、持久化、版本/确认、未支持范围、结果追问上下文。
- `src/assets/js/pages/strategy-draft.js`：草案/进度/结果卡渲染。
- `tests/test_strategy_drafts.py`、`tests/test_strategy_handoff.js`。

修改：

- `server.py`：草案 API、助手消息草案分支、`draftId`/`contextBacktestId`、会话草案恢复、结果数据块。
- `backtest_jobs.py`：任务可选 `source` 元数据（不影响确定性计算与结果 hash）。
- `agent_sessions.py`：保存助手消息的 `draftId` 与会话草案列表。
- `src/assets/js/core/services.js`、`agent-context.js`、`pages/agent.js`、`pages/strategies.js`、`pages/backtest.js`、`data/mock.js`、`index.html`、`pages-agent.css`：草案服务映射、卡片交互、会话恢复、结果追问、策略送回测与样式。
- `tests/test_agent_chat.js`：草案卡与刷新恢复回归。
- `docs/PRD.md`、`docs/AI Solution.md`、`docs/JupyterLab接入方案.md`、`docs/前端接口接入说明.md`、`README.md`：开发状态与勾选。

## 5. 已知边界

- 仅支持 `ma_cross_v1` 单标的日线；草案参数中未识别字段直接拒绝，估值/财务/成交量/止盈止损/多标的等明确列为未支持，不会退回默认 MA。
- 草案确认只创建既有回测任务，不新增第二套任务系统；相同草案版本重复确认复用同一 `clientRequestId`，修改参数后旧确认失效并创建新任务，旧结果保留。
- 结果追问只在任务成功后注入真实指标/交易/日志；任务未完成、失败或取消时返回明确错误，不让模型猜测。
