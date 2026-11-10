# Orsight 观序

<img src="assets/brand/orsight-lockup.png" alt="Orsight 观序 — AI Research. Informed Decisions. 看见规律，判断有据。" width="540">

面向 A 股个人投资者的 AI 投研与策略研究 Web 工作台，将行情、自选、选股、策略和回测放在同一个界面中。

你可以从行情看板发现研究对象，在投研智能助手中提出问题，再在回测工作台查看和修改策略 Python、确认运行并核查输出。Notebook 保留导出和高级研究入口。

正式品牌为 **Orsight 观序**。英文标语：*AI Research. Informed Decisions.*；中文标语：**看见规律，判断有据。**

品牌资产与使用规范见 [品牌与视觉规范](docs/品牌与视觉规范.md)。`TradingAssistant` 继续作为仓库和工程目录名。

> 2026-11-09 最新范围：按负责人要求恢复接库前页面、交互和原五个策略/五条模拟回测，只在后端接 SQLite 保存用户状态与原样例；先前前端数据替换已撤回。此前确认的回测工作台、导航和去限额要求保留。见[存储 ADR](docs/adr/0005-local-real-data-storage.md)与[恢复验收](docs/acceptance/frontend-restore-storage-2026-11-09.md)。

> 2026-11-10：已将确认的回测工作台与保留原页面的 SQLite 存储整合到日常 `dev/chandli` 工作区。用户与助手统一在 `/Users/changjunli/Documents/Proj/TradingAssistant` 执行 `python main.py`，访问 `http://127.0.0.1:8765/`。旧 8897 预览已停用，旧工作树入口仅转发到此项目，不再并行维护另一版本。见[单一入口验收](docs/acceptance/unified-startup-2026-11-10.md)。

## 功能

- **行情看板**：查看指数、市场涨跌分布和沪深京股票报价。
- **个股与自选**：搜索股票、管理自选，查看个股报价及日、周、月和近期分钟 K 线。
- **策略工作台**：浏览选股条件、策略模板、回测报告、模拟账户和因子研究页面。
- **投研智能助手**：提供投研对话、本地历史和独立模型 API 配置；能力市场按专家团、Agent、Skills、MCP、工具浏览职责与实际接入状态。
- **Notebook**：在回测工作台导出运行快照，或通过高级研究入口打开原生 JupyterLab。
- **界面设置**：支持浅色与深色主题。

## 界面预览

### Orsight 品牌界面

![Orsight 观序投研工作台](assets/screenshots/orsight-agent-light.png)

下列旧截图保留为历史功能演示，当前品牌与配色以以上界面为准。

### 行情看板

集中查看指数、市场涨跌分布和沪深京交易所覆盖。

![行情看板](assets/screenshots/market.jpg)

### 投研智能助手

围绕市场、公司和投资想法提问，使用统一的对话与模型入口。

![投研智能助手](assets/screenshots/agent.jpg)

### Jupyter Notebook

下图保留早期 Notebook 合成示例的历史截图。当前回测主流程使用页面内代码编辑器；Notebook 为导出和高级研究入口。

![Jupyter Notebook](assets/screenshots/notebook.jpg)

## 快速开始

需要 Python 3.9 或更高版本，以及 Node.js 22.19.0 或更高版本。无需安装前端构建工具。

```bash
git clone https://github.com/AlexLCJ/TradingAssistant.git
cd TradingAssistant
```

首次使用时安装投研智能助手的运行依赖（以后通常不需要重复，依赖版本更新后再执行）：

```bash
npm --prefix agent ci
```

可选：一次性安装 Notebook（JupyterLab）与 TradingAgents 四团队的隔离 Python 环境。它们装在项目内 `.cache/venvs/`，不改动全局 Python；安装按 `requirements/*.lock.txt` 的精确版本和 sha256 哈希校验，需要 Python 3.11 或更高版本：

```bash
python setup_env.py lab        # Notebook 代码查看
python setup_env.py research   # 完整投研专家团（TradingAgents）
```

官方 PyPI 较慢时可临时使用镜像，文件仍按锁定哈希校验，例如 PowerShell 中先执行 `$env:PIP_INDEX_URL="https://mirrors.aliyun.com/pypi/simple/"`。

**平台限制：** wheel 的 sha256 哈希随平台和解释器版本变化，因此每个平台各有一份锁：`requirements/<name>.lock.txt`（Windows/Python 3.14）与 `requirements/<name>.macos.lock.txt`（macOS arm64/CPython 3.12）。`setup_env.py` 会按当前平台自动选择；缺少对应锁时用 `python setup_env.py <name> --relock` 生成，生成的是当前平台的锁，不会覆盖其他平台。macOS 本地开发不强制 Docker，但换平台或换解释器后要重新生成并审核锁，再验证 Lab、研究 worker 与进程清理；不能只替换成 `python3` 就认定隔离环境安装已经通过。

**以后只需启动一次：**

```bash
python main.py
```

它会自动启动网页服务和投研智能助手服务。浏览器访问 [http://127.0.0.1:8765/](http://127.0.0.1:8765/)，也可用 `python main.py --open-browser` 自动打开页面。macOS/Linux 如使用 `python3`，将命令中的 `python` 换为 `python3`。

退出时按 `Ctrl+C`，或直接关闭该终端窗口：入口会关闭本次启动的网页与助手服务。启动器与助手之间还有一条仅托管模式启用的存活管道：即使启动器被强制结束、来不及执行清理，助手也会收到 EOF 自行退出并释放 8766，不会留下无人管理却占着端口的孤儿进程。`node agent/index.mjs` 单独启动的方式保持不变。

如果相同端口上已有本项目的完整实例在运行，入口不会重复启动，也不会关闭它，而是直接打印可访问的 URL 后退出：

```text
[Ready] http://127.0.0.1:8765/ 已有完整实例在运行；本次启动没有启动新服务，也不会停止已有进程。
```

遇到端口被其他程序（或只剩一半的残留服务）占用时，入口不会强行关闭已有程序，也不会自动换端口掩盖问题；它会明确报错，请先停止占用程序，或更换端口：

```bash
python main.py --port 8080 --agent-port 8081
```

进入智能投研前，在网页的「AI 配置」中添加真实模型提供方、接口地址、模型名称和自己的 API 密钥，再选择对应模型。启动只检查服务和已保存配置，不测试模型连接、不产生模型调用费用；已有测试用 Mock 配置不能代替真实模型。不要把密钥提交到 Git 或发到聊天中。

如果 Node 或助手运行依赖缺失，入口会说明处理办法，并保留看盘页面可用，不自动下载或安装软件。仅需看盘时可显式运行：

```bash
python main.py --web-only
```

装好 `research` 环境后，在「能力市场 → 专家团 → 完整投研专家团」点「在对话中使用」，输入公司名称或股票代码（如 600519），研究日期默认当天，确认费用后即运行 TradingAgents 原生四团队 12 个角色；每个角色的报告可在对话中展开。A 股行情改由腾讯财经日 K 线提供，已启用的 NeoData 用于近期财务与新闻。助手自动回测仍未接入，以页面提示和 [PRD](docs/PRD.md) 为准。

**2026-10-21 新增（已实现并通过离线回归，尚未用真实模型验收）：** 能力市场 Skills 里的「财报业绩解读」「可比公司分析」已接入默认助手（A 股适配版方法，输入区添加菜单中可选，问题含关键词时自动选中）；支持导入 Skill 包（检查后确认启用，脚本不执行）；专家团、分析师、行情工具都有开关；在对话里说“启用/停用 XX”即可修改；AI 配置可测试连接；问答记录保存在本机服务并防止同一消息重复调用模型；专家团可直接输入公司名称，完成后可基于报告追问。

**2026-10-26 回答展示：** 助手支持 Markdown 标题、列表、代码块、表格和安全链接；普通问答随模型生成逐步显示，连接中断时保留未完成文本。历史回答和专家团分项报告同样支持 Markdown。已完成真实 DeepSeek Flash 页面验证及桌面/手机回归，详见[验收记录](docs/acceptance/chat-markdown-streaming-2026-10-26.md)。

研究任务默认最多 60 次逻辑模型调用，请求输出上限 4096 Token/次，30 分钟触发停止，模型 SDK 自动重试关闭；worker 没有输出也受计时保护。限制随本次任务保存，费用金额未知；已发出的请求即使停止仍可能计费。这不是总 Token 或实际账单上限，真实服务支持仍待验收。见[运行控制验收](docs/acceptance/M4-runtime-guards.md)。

**2026-10-26 完成度更新（已用真实付费模型与真实数据源验收）：** 默认助手问答、方法 Skill、能力开关、消息幂等、服务端会话与上下文恢复、完整投研专家团（12 角色真实跑完）、报告追问、取消与任务落盘均已用真实 DeepSeek 与真实腾讯行情跑通，回归 Python 158 / Node 107 / 浏览器 23 组流程 + 12 组布局全部通过。**仍未完成**：NeoData 真实连接（未配置凭证）、策略→Notebook 回测闭环、逐事实引用核验、完整 Token/费用预算与真实账单、所有 Agent/团队启停与版本冻结、MCP/QQ 邮箱。依赖锁按平台分文件，`requirements/research.macos.lock.txt` 供 macOS arm64/CPython 3.12 使用，Windows 继续用 `requirements/research.lock.txt`。详见 [PRD](docs/PRD.md)、[AI Solution](docs/AI%20Solution.md) 和[完成度核对](docs/acceptance/AI-status-audit.md)。

**2026-10-27 全局核对：** 上述真实调用记录证明链路可运行，尚不代表金融事实或首版质量已验收。当前先补研究任务的中断恢复、消息冲突与证据契约，再接通最小真实 Notebook 计算闭环。模块进度、架构缺口及建议安排见[核对报告](docs/acceptance/project-progress-architecture-2026-10-27.md)；输入区已改为简洁样式，能力原地展开，日期默认当天。

**2026-10-27 回测首个真实纵向切片（未独立验收）：** 回测页不再用随机数生成收益。新建回测提交到本机 Python 服务，抓取腾讯财经前复权日线并保存不可变快照，用固定均线规则计算交易/净值/指标，结果与 `.ipynb` 一起写入 `.cache/backtests/<jobId>/`；「代码查看」打开该任务真实 Notebook。旧 `bt_1~bt_5` 曾仅作演示并持续标识；2026-11-03 已从默认列表移除，旧 ID 直达会提示已移除。契约见 [ADR 0002](docs/adr/0002-backtest-notebook-artifact-contract.md)。

**2026-10-29 开发进度：** 上述手工均线真实回测、Notebook/Lab，以及默认问答、服务端会话、市场、两类方法和四团队基础已开发；逐项打勾见 PRD 第 7.2 节“开发完成清单”，与验收清单分开。本包已接通“助手策略草案 → 用户确认 → 既有真实回测 → 原对话结果解释”：在助手里用一句话描述均线回测即可得到可编辑草案，补齐参数并确认后创建真实任务，结果与报告/代码入口回到原对话；刷新后可从服务端恢复草案与任务。实施范围见 [AI Solution 第 9.0 节](docs/AI%20Solution.md#90-下一功能包助手策略草案与真实回测交接)，开发自检与未验收项见[助手策略交接清单](docs/acceptance/strategy-draft-handoff-2026-10-29.md)。独立测试已通过上述主流程，重复草案卡问题已修复复测；范围及限制见[DSH 独立测试记录](docs/acceptance/strategy-draft-handoff-independent-2026-10-29.md)。真实模型解释质量尚未验证。更早的状态说明保留为历史，不再用“待验收”表示“待开发”。

**2026-11-04 动态推荐提问：** 助手欢迎页结合行情看板同一份快照、已保存自选及近期用户对话推荐问题，显示依据并支持“换一组”。点击只填入输入框，已有草稿先确认替换；缺数据或缓存行情会说明，不为推荐调用模型。见[开发记录](docs/acceptance/contextual-questions-2026-11-04.md)。

**2026-11-04 普通对话与选择器：** 输入区只列可直接使用的专家团和独立 Agent，选中后显示专家团名称；内部团队与成员在能力市场/研究详情查看。普通问答现按问题检索已启用的公司财务、近期公告资讯，并在取数前显示进度；已用资料与方法默认折叠。新闻为最近一页标题与链接，未读取全文；失败明确缺口。开发记录见[普通对话与选择器](docs/acceptance/chat-composer-evidence-2026-11-04.md)。

**2026-11-04 专家团总览与 A 股研究数据：** 专家团报告顶部新增默认展开“研究总览”，从最终经理判断和已保存成员报告提炼结论、关键依据、主要风险、资料完整性与后续关注；资料缺口会标为“研究受限”，并保留经理原始判断。历史报告缺少总览时由服务端从已保存正文回退提取并标注。A 股研究财务/三表/公告新闻/股东增减持/中国宏观改为东方财富中国来源；Yahoo/FRED 不再作为 A 股默认链路，接口有运行内缓存和失败冷却。开发自检见[研究总览与数据源记录](docs/acceptance/research-overview-data-sources-2026-11-03.md)。

**2026-11-04 移除独立研究模块：** 按负责人决定删除一级导航「研究」及研报中心、新闻舆情、我的关注页面，旧 `/research` 书签统一回到投研智能助手；个股页原有的“查看全部研报 / 去研报中心”失效入口一并清理，不再保留对应页面或占位入口。投研智能助手、专家团、财务/公告资讯与来源引用等数据能力继续保留。开发自检见[移除记录](docs/acceptance/remove-research-module-2026-11-04.md)。

**2026-11-03 能力菜单与真实回测示例：** 输入区「+」能力菜单改为固定五类一级菜单，点击任一分类后在选中行右侧显示二级浮层，左侧高度不变；切类只换右侧内容，390px 使用同层钻取，外点或 Esc 关闭。默认回测列表移除合成 Demo 区，旧测试任务归档到 `.cache/backtests-archive/`；列表保留 5 个真实历史示例（贵州茅台、五粮液、中国平安、招商银行、宁德时代，2022-07-01～2023-12-29，MA5/20，含沪深300基准）。样例准备命令为 `python -m scripts.prepare_backtest_examples`，只手动运行，不在启动/刷新时自动创建。开发自检见[本轮记录](docs/acceptance/cascading-picker-real-examples-2026-11-03.md)。

**2026-11-01 修改 Notebook 回传：** 回测报告增加“保存 Lab 运行结果”和实验版本切换。用户在 Lab 修改并运行当前任务 Notebook 后，可将本次工作副本与 `notebook_result.json` 导入为 `versions/vN`，原版本与原始结果只读保留；自定义代码可能调整参数，报告会明确提示参数栏仍显示原始任务参数。后端仍不自动执行用户修改的代码。开发自检见[修改 Notebook 实验版本记录](docs/acceptance/notebook-experiment-version-2026-11-01.md)。

**2026-11-01 指数基准：** 新建均线回测和助手策略草案可选择沪深300作为可选指数基准；确认后创建真实任务并保存独立的指数快照。报告同时展示策略、同标的买入持有、沪深300三条曲线，以及“策略相对指数收益差（百分点）”；Notebook 使用同一股票/指数快照复算，结果追问携带该比较数据。旧任务和旧 Notebook 未改写，其他指数与后续策略扩展仍未开发。开发自检见[指数基准记录](docs/acceptance/index-benchmark-2026-11-01.md)，计划见[指数基准计划](docs/plans/2026-10-30-index-benchmark.md)。

**2026-10-30 目录整理：** Python 后端实现已从仓库根目录移入 `backend/` 包（`assistant`、`backtest`、`research`、`data`、`runtime`），环境准备实现移入 `scripts/setup_env.py`；根目录 `main.py`、`setup_env.py` 仍是原命令入口，旧 Notebook 通过根目录 `backtest_engine.py` 兼容转发继续运行。配置、会话、草案、缓存和既有 Notebook/hash 位置未变，计算与业务行为未改。目录映射与命令见[项目目录](./docs/项目目录.md)，方案见[实施计划](./docs/plans/2026-10-30-python-directory-layout.md)和 [ADR 0003](./docs/adr/0003-python-backend-package-layout.md)，开发自检见[目录整理记录](./docs/acceptance/python-directory-layout-2026-10-30.md)。

## 真实回测与 JupyterLab

**一次性准备 Notebook 环境**（macOS arm64 / CPython 3.12 使用 `requirements/lab.macos.lock.txt`）：

```bash
python setup_env.py lab
```

它会按哈希锁把 JupyterLab 装进项目内 `.cache/venvs/lab`，不改全局 Python。之后：

```bash
python main.py
```

检测到该环境时自动启动 Lab，无需额外参数；不想启动时加 `--no-lab`，依赖装在其他 Python 环境时可用 `--lab-demo --lab-python /path/to/python`。缺少环境时，终端与「代码查看」页面会提示唯一的一次性命令，启动过程不会自动联网安装。

**数据范围：** 回测只用日线 `date/open/high/low/close/volume`（价格前复权、成交量单位为手）；PE/PB、市值、换手率、成交额、行业、分红、停牌与涨跌停、分钟线等**没有历史数据**，不在范围内。可选指数基准目前只接通沪深300价格指数（腾讯 `sh000300` 日线）；指数快照单独保存来源、区间、抓取时间与内容 hash，只做同区间收盘归一化比较，不含成分分红、指数基金费用或可交易性。新建回测页会列出可用字段与“不要引用”的清单；请求里出现合同外字段会被直接拒绝（`UNSUPPORTED_FIELD`），不会静默计算。

**跑一次真实回测：** 打开「回测 → 新建回测」，选择已有代码策略或先创建策略，再进入工作台设置股票、区间、资金、费用和可选沪深300基准。代码与参数同页可见，保存不可变代码版本并确认后运行；右侧切换本策略的真实记录，检查总览、净值、持仓/标的收益、成交与日志。缺数据或执行失败明确报错，不回退演示收益；旧固定任务、报告和 Notebook 仍可通过历史入口读取。

长区间会按来源分窗口拉取并合并（腾讯前复权日线每次最多 640 条）；如果合并后仍覆盖不到所选开始日期，任务直接失败并提示实际最早可回溯日期，不会用截断数据算出收益。

**查看代码：** 报告页或列表的「代码查看」在 Lab 中打开该任务的 `strategy.ipynb`。Notebook 读取同一份固定股票快照；选择指数基准时还读取 `data/benchmark.json` 中冻结的指数快照，调用与后端相同的 `backend/backtest/engine.py` 重算三条曲线，运行后自动校验结果和指数快照 hash 并写 `notebook_run.json`。在 Lab 修改并运行后，报告页可点“保存 Lab 运行结果”把本次工作副本和运行结果导入为同任务的独立实验版本（`versions/vN`），原始 Notebook/结果/hash 不被覆盖；报告可切换原始或自定义版本。后端不自动执行用户修改的代码。旧任务生成的 Notebook 仍可通过根目录兼容转发文件 `backtest_engine.py` 运行，计算实现只有一份；旧任务继续显示原来的同标的买入持有基准。

文件都在 `.cache/backtests/<jobId>/`（Git 忽略）；旧 `bt_1~bt_5` 演示 Notebook 在 `.cache/backtests/_demo/`，始终标为演示。

## 项目结构

Python 后端按职责集中在 `backend/` 包，根目录只保留 `main.py`、`setup_env.py` 两个短入口和旧 Notebook 兼容文件：

```text
backend/
├── paths.py              # 统一仓库根目录
├── server.py             # HTTP 服务与业务 API
├── assistant/            # 能力目录、会话、方法 Skill、流式输出
├── backtest/             # 均线引擎、任务产物、策略草案
├── research/             # TradingAgents 任务与隔离 worker
├── data/                 # NeoData 与 A 股数据桥
└── runtime/              # 统一启动、进程树、JupyterLab sidecar
scripts/setup_env.py      # 环境准备实现
src/                      # Web 前端
agent/                    # Node 助手运行时
tests/                    # Python / Node / 浏览器回归
```

完整目录树、旧→新文件映射、启动与测试命令见[项目目录](./docs/项目目录.md)。

## 开发调试

日常开发、提交和推送使用 `dev/chandli` 分支；相关测试完成后再合并到 `main`。本机 `.cache/` 配置、密钥和 `.workbuddy/` 记忆文件不纳入新提交。

日常使用统一运行 `python main.py` 即可。需要单独定位问题时，仍可分两个终端运行：

```bash
python -m backend.server
```

```bash
npm --prefix agent start
```

统一入口运行期间重复启动相同端口不会重复起服务：入口检测到本项目的完整实例后只打印其访问 URL 并退出。其他程序占用端口时仍会明确报错且不会关闭占用进程。`python main.py --help` 可查看全部启动选项；统一入口仅监听本机，不用于公开部署。助手接口校验 `127.0.0.1`/`localhost`、实际端口与同源；不支持直接通过局域网地址或未配置的反向代理访问模型配置。

## 使用说明

- 行情需要联网获取，页面显示来源、抓取时间和数据状态；缓存报价的时间以页面标识为准。
- 基础行情来自腾讯财经、东方财富和新浪的公开网页接口。
- 标为“Demo”“演示”或“待接入”的内容不代表真实执行；目录可浏览不等于模型、工具或外部服务已通过连接与授权验证。
- 自选、策略、保存条件、因子、通知和模拟账户由后台数据库保存；浏览器保留显示偏好与输入恢复。

## 本机用户数据

默认使用 `.cache/workspace/workspace.sqlite3`（Python 自带 sqlite3），可通过 `TA_WORKSPACE_DB` 指定预览/测试库。保留原界面，从服务端读取用户文档。原五个策略、五条模拟回测与配套样例从 `backend/data/workspace_examples.json` 导入一次，存在记录不覆盖；重启不会恢复已删除的样例或覆盖编辑。样例仍是合成数据。

真实回测、源码版本、快照、会话与模型配置保留原 `.cache/` 路径；凭证不写进业务文档。SQLite 一致性备份与未来 PostgreSQL 迁移见 [ADR 0005](docs/adr/0005-local-real-data-storage.md)。
