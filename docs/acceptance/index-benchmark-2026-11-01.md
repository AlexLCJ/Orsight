# 沪深300指数基准开发自检与验收清单（2026-11-01）

> 执行：固定 DSH 开发会话 `3964691a-db8a-4b0f-8a0a-e700292c6984`。基线 `dev/chandli` / `d5b9283`；目录整理与本轮改动均保留在工作区，未提交、未推送、未合并。独立验证由固定测试会话 `6d573c95-4122-4600-be0a-912eef921f04` 执行。

## 1. 范围与数据源

本轮只接通一个可选指数：**沪深300价格指数**。

- 产品基准 ID：`csi300`；提供方符号：腾讯 `sh000300`；取数端点：既有 `web.ifzq.gtimg.cn/appstock/app/fqkline/get` 的 `day` 序列（指数无前复权，收盘为价格指数点位）。
- 2026-11-01 实取核对：请求 `2022-07-01 ~ 2023-12-29`，返回 633 条，首个交易日 `2021-05-27`（含预热/分页覆盖），区间末 `2023-12-29` 收盘 `3431.11`；与同区间东方财富 `1.000300` 日线收盘逐日一致。样本与元数据保存在隔离 `.cache/index-benchmark-2026-11-01/fetch-sample.json`（Git 忽略）。
- 指数只用于同区间收盘归一化比较；不含成分股分红、指数基金费用或可交易性。它不是可买入组合，也不推导 alpha 或策略有效性评分。
- 其他指数（中证500、上证指数等）未接入；草案聊天中提及会明确报告“其他指数基准（当前仅沪深300）”，不会静默替换。

## 2. 实现内容

- `backend/data/benchmarks.py`：基准登记、固定 ID→提供方符号映射、复用 `jobs._fetch_window` 的分窗取数、覆盖不足失败、独立指数快照（`date/close` + 来源/区间/抓取时间/内容 hash）。
- `backend/backtest/engine.py`：`normalize_params()` 接受可选 `benchmark`；`run(..., benchmark=snapshot)` 在共同交易日追加 `equity[].index`、`index` 元数据、`comparison`、`metrics.indexReturn` 与 `metrics.returnDifferencePct`。无指数时保持原结构/语义/resultHash。
- `backend/backtest/jobs.py`：取股票快照后按需取指数快照，写 `data/benchmark.json`，任务/manifest 记录 `benchmark` 元数据与 hash；Notebook 读取该快照并以同一引擎复算；equity CSV 有指数时增加 `index` 列。
- `backend/backtest/drafts.py`：草案参数/版本/确认摘要包含 `benchmark`；聊天识别“沪深300”；卡片返回 `benchmarkOptions`；结果追问上下文包含指数名称、来源、实际比较区间、收益差与局限。
- `backend/server.py`：`GET /api/backtest/status` 返回 `benchmarks` 选项。
- 前端：`pages/backtest.js` 新建页可选指数、报告三曲线/指数指标/收益差/来源；`pages/strategy-draft.js` 草案卡可选指数；`pages/agent.js` 确认弹窗与结果卡显示指数；`index.html` 资源版本更新。
- 旧任务、旧 Notebook、旧 request/manifest/result/hash 未重写；无指数参数的 result 结构和新引擎 hash 回归固定为 `b10f3329…`。

## 3. 开发自检结果

| 检查 | 命令/方式 | 结果 |
|---|---|---|
| 基准适配与快照 | `python3 -m unittest tests.test_benchmarks -v` | 6 项通过 |
| 引擎回归（旧 hash、指数比较、缺共同交易日、非法基准） | `python3 -m unittest tests.test_backtest_engine -v` | 15 项通过 |
| 任务/快照/Notebook/HTTP 回归 | `python3 -m unittest tests.test_backtest_jobs -v` | 23 项通过 |
| 草案/确认/追问参数回归 | `python3 -m unittest tests.test_strategy_drafts -v` | 26 项通过 |
| 相关后端合计 | `python3 -m unittest tests.test_benchmarks tests.test_backtest_engine tests.test_backtest_jobs tests.test_strategy_drafts` | **70 tests, OK** |
| 相关前端/助手 | `node --test tests/test_agent_chat.js tests/test_strategy_handoff.js tests/test_router.js tests/test_agent_picker.js` | **71 pass, 0 fail** |
| 真实数据端到端（隔离 `.cache`） | 600519 / MA5/20 / 2022-07-01～2023-12-29 / 沪深300，`Store` 真实取数并执行任务 | 任务 `succeeded`；11 笔；策略 -7.00%，同标的买入持有 -12.92%，沪深300 -23.185%，策略相对指数 **+16.18 个百分点**；最后日策略 929,999.59、指数归一化 768,149.78 |
| Notebook 同快照复算 | 在隔离任务目录执行生成 Notebook 的 setup+verify 单元格 | `matches=true`；resultHash/股票数据 hash/指数快照 hash 均一致 |
| 旧 Notebook/旧结果 | 引擎旧 hash 固定断言；旧模板兼容用例 | 无指数参数 resultHash 仍为 `b10f3329…`；旧模板通过根目录兼容转发运行，结果 JSON 字节未变 |
| 真实数据样本 | `backend.data.benchmarks.fetch_daily("csi300", ...)` | 633 条；首/末与东方财富同区间一致；样本仅保存在 `.cache/` |
| Python 全量（共享后端改动后） | `python3 -m unittest discover -s tests -t tests` | **Ran 238 tests, OK**（63.3s） |
| Node 全量（共享前端改动后） | `node --test tests/test_*.js` | **101 pass, 0 fail** |

未调用付费模型。真实样本任务、指数快照和 Notebook 位于 `.cache/index-benchmark-2026-11-01/`，Git 忽略；未清理既有用户任务。

## 4. 交独立测试

以下不在本记录勾选，需要固定测试会话继续：

- [ ] 浏览器 1440/1280 与 390px：新建回测选择沪深300、确认、报告三曲线/指标/收益差、刷新恢复。
- [ ] 助手草案卡选择/修改/清除沪深300，版本递增、旧确认失效、重复确认复用。
- [ ] 真实 Lab 打开、Run All、保存、重开；Notebook 三曲线图表显示。
- [ ] 结果追问携带指数名称、来源、实际区间、收益差；假模型/受控模型数据块核对（本轮未做真实模型质量验收）。
- [ ] 至少一个策略正收益而指数更高、一个负收益区间的真实样例核对，按实际数据选择。
- [ ] 旧任务副本重算并确认原用户产物字节不变。
- [ ] 既有浏览器 gate；开发本轮未重复执行。

## 5. 已知边界

- 仅沪深300一个价格指数；不做多供应商、指数成分、权重、全收益指数或其他指数。
- 指数与个股交易日不一致时直接失败并说明缺失共同交易日，不缩短区间或以未来值补缺。
- `benchmarkReturn` 仍是同标的买入持有；指数收益单独写在 `indexReturn`，收益差单位为百分点，不称 alpha。
- 旧任务/旧 Notebook/旧 hash 不重写；本轮不改停牌、涨跌停、分红或其他策略规则，也不执行用户修改后的 Notebook。
