# ADR 0002：回测任务、数据快照与 Notebook 产物契约

> 2026-11-05 review 注记：本 ADR 保留现有实现及历史决策。[ADR 0004（提议）](./0004-backtest-workbench-and-run-artifacts.md)讨论工作台直接展示/编辑代码、源代码执行与新增结果账本；尚未实施，不据此改变本 ADR 的当前行为或旧产物。

- 日期：2026-10-27
- 状态：已实施（首个纵向切片），供独立测试会话验收
- 关联：[PRD 7.2.5](../PRD.md)、[AI Solution 第 13 章](../AI%20Solution.md)、[JupyterLab 接入方案](../JupyterLab接入方案.md)

## 背景

回测页此前只有随机数演示：`runQueue()` 用 `Math.random()` 推进进度并克隆 Mock 报告，`backtest.lab.open` 只映射到合成数据 Notebook。本机 macOS 也没有项目 Lab 环境，`python main.py` 静默跳过 Notebook，代码页给不出可执行的一次性准备命令。

P0-C 需要一个**可人工核对**的真实纵向切片，而不是任意代码执行平台。本 ADR 固定首个切片的对象、数据、版本、状态与失败语义，避免后续把 Demo 或模型估计当成回测结果。

## 决定

### 1. 首版只做一个确定性规则

- 标的：一个六位 A 股代码，日线。
- 规则 `ma_cross_v1`：收盘价快线 MA(`fast`，默认 5) 上穿慢线 MA(`slow`，默认 20) → 下一交易日开盘买入；下穿 → 下一交易日开盘卖出。
- 仓位：单标的、全仓、整手（100 股）取整；空仓时现金不计息。
- 费用：佣金 `commissionBps`（默认 3bp，每边最低 5 元）、卖出印花税 `stampDutyBps`（默认 5bp）、双边滑点 `slippageBps`（默认 2bp，买入上浮、卖出下浮）。
- 不建模：涨跌停、停牌、除权除息再投资、多标的轮动、日内与分钟级。上述限制写入结果 `limits`，并在报告页展示。
- 浏览器只能提交结构化参数；服务端用固定 schema 校验，不接受任意 Python、文件路径或 Notebook 内容。

### 2. 数据：前复权日线，失败即失败

**字段合同（v1，闭集）：** 每根日线只有 `date/open/high/low/close/volume`（价格前复权，成交量单位“手”）。策略只能引用这张表里的字段；请求中出现合同外字段返回 `400 UNSUPPORTED_FIELD`，引用未支持的策略返回 `400 UNSUPPORTED_STRATEGY`。合同、可推导指标与“不在范围”清单由 `backtest_engine.data_contract()` 提供，`GET /api/backtest/status` 返回，快照与任务元数据都记录字段列表。`PE/PB/市值/换手率/行业/成交额/分红/停牌/涨跌停/分钟线` 等不在范围内——行情页能看到的实时值没有历史序列，不能拿来回测。

- 复用仓库既有腾讯行情适配器语义（与 `ta_cn_data.py` 相同的 `fqkline/get` 前复权日线端点与字段顺序：日期、开、收、高、低、量）。
- 请求区间为 `start - 400 自然日 ~ end`，多取的前置交易日仅用于均线预热；只有 `start ~ end` 内的日期参与成交与净值。
- 腾讯该端点**每次请求最多返回 640 条**（无论 count 参数），因此按窗口向前翻页（以已取到的最早日期减一天作为下一窗口的结束日）合并去重；窗口上限 12 个（约 30 年）。
- 合并后必须覆盖到 `start`：若来源最早只能回溯到更晚的日期，任务失败 `DATA_INSUFFICIENT` 并在信息里给出实际最早日期，**不能**用截断数据静默回测。报告的“本次运行”同时展示实际数据起始日与截止日。
- 快照记录：代码、复权口径（`qfq`）、请求区间、实际返回区间、抓取时间（`retrievedAt`，UTC）、数据截止日（`asOf`）、来源与来源地址、条数、`hash`。
- `hash` = 规范化 bars 数组的 sha256；`data/daily.json` 创建后不再改写。
- 任何失败（网络、空数据、字段缺失、区间内无交易日、预热不足）都让任务进入 `failed`，错误码 `DATA_UNAVAILABLE` / `DATA_INSUFFICIENT`；**禁止**回退合成数据、随机数或上一次快照。

### 3. Python 后端是任务与结果的唯一权威

- 任务创建、状态推进、数据抓取、计算、落盘、取消都由 Python 服务完成。
- JupyterLab 只是同一 `.ipynb` 的查看/编辑/运行界面；内核里跑出的数值不自动回写后端，也不作为产品结果。
- 前端只渲染后端 `result.json`，不在浏览器重算收益、回撤或交易；轮询只改变展示状态。

### 4. 任务目录与不可变产物

每个任务在 `.cache/backtests/<jobId>/`（Git 忽略）下保存：

| 文件 | 内容 |
|---|---|
| `request.json` | `jobId`、`clientRequestId`、`requestDigest`、参数快照、创建时间 |
| `manifest.json` | 状态机、版本、哈希、Notebook 版本、错误与时间戳 |
| `data/snapshot.json` | 数据来源、口径、区间、`asOf`、`retrievedAt`、条数、hash |
| `data/daily.json` | 原始日线 bars（不可变，hash 即上表） |
| `original/strategy.ipynb` | 创建时生成的原始 Notebook（不可变，绑定本次 result） |
| `strategy.ipynb` | 工作副本，用户在 Lab 中编辑并保存的就是它 |
| `result.json` | 指标、净值、交易、`resultHash`、输入哈希 |
| `equity.csv` / `trades.csv` | 便于人工核对的明细 |
| `run.log` | 逐步日志（创建、取数、计算、失败/取消） |
| `notebook_run.json` | 可选；用户在 Lab 运行 Notebook 后写入的实算哈希 |

`manifest.notebook.originalSha256` 绑定原始 Notebook；`strategy.ipynb` 被编辑后其哈希变化不影响 `result.json` 与原始版本。

### 5. 状态机、幂等与重启

- 状态：`queued → running → succeeded | failed | cancelled`。无“预计剩余时间”，不编造百分比。
- 创建请求先落盘（`request.json` + `manifest.json`，`state=queued`）再启动后台线程，创建响应不等模型/计算。
- 幂等键 `clientRequestId`：同一 ID + 相同 `requestDigest` → 直接返回原任务（`replayed=true`，不重复计算）；同一 ID + 不同摘要 → HTTP 409 `REQUEST_CONFLICT`。
- 取消：置 `cancelRequestedAt`，worker 在下一步检查并落 `cancelled`；已完成的成功结果不被取消覆盖。
- 重启：读取时扫描任务目录，遗留 `queued/running` 明确改为 `failed` + `error.code=INTERRUPTED`（保留已有日志与产物），不自动重新发起计算。

### 6. Notebook 与结果的一致性

- Notebook 由后端按同一 `request.json` 与 `data/daily.json` 生成，metadata 写入 `jobId`、`requestDigest`、`dataHash`、`engineSha256`、`expectedResultHash`。
- Notebook 代码用 `sys.path` 找到仓库并 `import backtest_engine`，调用与后端**完全相同**的确定性函数；不复制一份算法到 Notebook。
- 运行后：计算 `resultHash` 与 `expectedResultHash` 比对，一致则写 `notebook_run.json`（`matches=true`、时间、哈希）；不一致直接抛错。
- 用户编辑后：`strategy.ipynb` 变化，报告页标注“工作副本已修改，未重新运行”；“另存新版本”把当前工作副本复制到 `versions/v<N>/strategy.ipynb` 并记录哈希。原始 Notebook、`manifest` 与 `result.json` 不被覆盖。
- 首版**不**自动执行用户修改后的代码，也不把 Lab 中的运行结果回写产品结果；页面明确说明“另存新版本后，在 Lab 中运行”。

### 7. Lab 运行时与启动

- Lab `root_dir` 固定为 `.cache/backtests`：只暴露任务产物与 `_demo` 演示 Notebook，不暴露 `.cache` 下的模型密钥与会话。
- 真实任务 `launchUrl=/jupyter/lab/tree/<jobId>/strategy.ipynb`；旧 `bt_1~bt_5` 演示保留在 `_demo/bt_N/demo.ipynb` 并始终带 `demo:true`。
- `python main.py` 检测 `.cache/venvs/lab` 可用时自动启动 Lab；缺失时终端与代码页给出**唯一**准备命令 `python setup_env.py lab`，不静默联网安装、不把 Windows/通用锁当作 macOS 已验收。
- macOS arm64 / CPython 3.12 使用 `requirements/lab.macos.lock.txt`（hash lock、wheel only）。

### 8. API 与对象

| 接口 | 语义 |
|---|---|
| `POST /api/backtest/jobs` | 创建任务；校验参数、幂等与冲突；返回 `job` |
| `GET /api/backtest/jobs?limit=` | 任务列表（含演示隔离所需的真实 ID 集合） |
| `GET /api/backtest/jobs/<id>` | 任务元数据与状态 |
| `POST /api/backtest/jobs/<id>/cancel` | 请求取消 |
| `GET /api/backtest/jobs/<id>/result` | 成功任务的指标/净值/交易；未成功返回 409 |
| `GET /api/backtest/jobs/<id>/notebook` | 下载 `.ipynb`（默认原始版本；`?version=current|<n>`） |
| `POST /api/backtest/jobs/<id>/versions` | 把当前工作副本另存为新版本 |
| `GET /api/backtest/lab?backtestId=` | 返回 Lab 入口；未安装 501，未知任务 404 |
| `GET /api/backtest/status` | Lab 可用性与准备提示 |

所有回测接口沿用本机同源校验（`127.0.0.1`/`localhost` + 实际端口 + Origin），不新增对外监听。JupyterLab 页面 HTML 的 `jupyter-config-data` 默认会带 token，代理在转发 `text/html` 前剥离 token 值并清空该字段，由代理为每个上游请求注入认证头；浏览器页面不持有长期 token，Lab 仍可正常加载并调用 API/内核。

## 替代方案与权衡

| 方案 | 好处 | 未采用的原因 |
|---|---|---|
| 浏览器里跑 Python（Pyodide） | 无后端依赖 | 无法保证数据快照、版本与可复跑一致性 |
| 直接把任意 Notebook 交给内核执行 | 灵活 | 首版无沙箱与资源边界，违反“有限 schema” |
| Lab 根目录设为仓库根 | 路径简单 | 会把 `.cache/agent_providers.json` 等密钥暴露给 Lab 文件浏览器 |
| 用户编辑后自动执行并回写 | 体验顺 | 首版无法安全限定代码范围，也会让结果与未审阅代码绑定 |
| 数据失败回退上一次快照 | 演示不中断 | 会把过期数据当成本次结果，破坏可核对性 |

## 后果与验收

- 可交付的纵向切片：一个公司、一段区间、一套固定规则、一份可下载 Notebook、一份可核对的净值/交易/日志。
- 不交付：任意策略代码、10 个策略案例、涨跌停/停牌建模、自动执行用户代码、券商下单。
- 独立测试至少覆盖：缺 Lab 提示、正常启动自动 Lab、数据失败不降级、幂等/冲突、重启读取、job→result→Notebook 同一 ID/hash、前端成功/失败/刷新、代码页打开真实 Notebook、旧 Demo 不混入。
