# TradingAssistant AI Solution：AI 功能与技术架构

> 文档版本：V0.3
> 日期：2026-10-16
> 状态：方案推进中：真实 A 股行情与模型配置已上线；第 10 章为 Pi 投研服务（B1/B2）实施设计，待实现；真实回测计算尚未接入。

## 版本记录

| 文档版本 | 日期 | 摘要 |
|---|---|---|
| V0.1 | 2026-09-19 | 首版 AI 方案：说明四个 Agent Demo 页面、可收起的对话历史、AI 配置入口与模型选择、Pi SDK 改造方案、TradingAgents 启发的研究流程、模型与数据接口、策略验证、Notebook 式回测和实施边界。 |
| V0.2 | 2026-10-08 | 将 Pi AI 与大屏行情看板列为最高 P0；统一外部 API、本地及微调模型接入；确定回测页用 Jupyter Notebook 形式展示 Agent 代码和输出，用户或 Agent 可运行，专业用户可审阅和编辑。 |
| V0.3 | 2026-10-16 | 新增第 10 章 Pi 投研服务实施设计：定稿 B1/B2 交付范围、进程拓扑、Pi SDK 映射（按上游固定 commit 核实）、模型配置复用、会话存储、业务工具与证据契约、输出协议、接口字段与安全边界。 |

后续修改时保留已有记录，在表中新增版本和变化摘要。产品功能及验收以 [PRD](./PRD.md) 为准；本文说明 AI 能力怎样设计和接入。开发顺序见[项目学习路线](./项目学习路线.md)与[实施路线](./plans/2026-09-19-resume-project-roadmap.md)。

## 1. 产品中的 AI 是什么

TradingAssistant 是完整的投资 Web 工作台。当前最高 P0 是**大屏行情看板**与**基于 Pi 的 AI Agent**：用户先从市场变化发现问题，再用自然语言让系统找证据、分析不同观点，并按需把想法交给 Notebook 式回测界面。Agent Demo 已调整为“投研智能助手、Agent 插件、决策流水、表现追踪”四个入口；其他模块继续保留现有 Demo 使用路径，按 P1/P2 迭代。本方案描述后续逐步接入的真实能力。

AI 的职责是理解问题、安排研究步骤、调用受限工具、整理证据和解释结果。行情数值来自数据接口，回测数值来自确定规则的 Python 程序。模型输出的观点必须与可核查事实分开展示。首版研究与模拟，不连接券商账户或执行真实下单。

### AI 功能版图

| 功能 | 用户看到什么 | AI 在其中做什么 | 规划阶段 |
|---|---|---|---|
| 大屏行情到 AI 研究 | 从指数、板块或个股异动进入提问 | 带入市场对象和时间，识别意图、选择工具、整合报告 | **P0** |
| 自然语言投研 Agent | 提问、研究步骤、证据、支持/反对观点、风险和追问 | 基于自定义 Pi 识别意图、选择工具、整合报告 | **P0** |
| 说话选股 | 输入中文条件并看到可修改的筛选字段 | 将描述转成结构化条件，缺少阈值时追问 | Agent 研究稳定后接入现有选股页 |
| 策略草案与 Jupyter 验证 | 可编辑规则、Agent 生成的代码、确认操作、回测结果解释 | 把投资想法整理成规则与 Notebook；调用已确认的回测任务并解释结果 | **P0 AI 闭环** |
| Agent 模板与运行记录 | 研究模板、配置、历史步骤和决策流水 | 复用研究步骤，保存模型、工具、来源、成本与错误 | 与 Agent 主线逐步建设 |
| 研报速读与资讯问答 | 摘要、原文依据、时间、引用和不同观点 | 摘要与检索已获授权的内容 | 数据来源与引用核查通过后扩展 |
| 已有策略观察 | 已保存策略的模拟表现、变化与提醒 | 读取授权记录，说明规则表现和风险 | 真实回测与模拟跟踪贯通后扩展 |
| AI 帮我挖信号 | 候选选股信号、来源、实验与失败原因 | 从想法或材料提出候选；信号仍需独立计算验证 | **后续探索**，不作为首版验收 |
| AI 用量与费用 | 任务预估、进行中状态、已用额度和失败说明 | 汇总模型与工具消耗，支持取消和用量上限 | 随真实 AI 调用逐步建设 |
| 自训小模型 | 通过本地模型入口选择模型或专用解析工具，查看对照结果 | 尝试改进意图识别、规则解析等窄任务 | **个人学习实验**，不阻塞产品 |

已有 `ai.screener.parse`、`ai.factor.generate`、`ai.agent.create`、`ai.research.ask` 等名称只是 Web Demo 的服务边界，不能据此认定真实模型已经运行。实际状态见[前端接口接入说明](./前端接口接入说明.md)。

## 2. Agent 能把问题送往哪里

Pi 收到问题后，先识别任务类型、市场/股票、日期、策略参数和缺失信息。对象或阈值不明确时先追问；用户也能直接使用原有模块。

| 路由 | 用户说法示例 | 读取或调用 | 输出及去向 |
|---|---|---|---|
| 市场与板块调研 | “今天半导体为什么跌？” | 行情、板块、同期公告与新闻 | 事实、可能解释、反例、风险和来源 |
| 公司研究 | “这家公司值得关注吗？” | 股票识别、财务、公告、行情、同行资料 | 基本面、事件、价格表现、观点与缺口 |
| 研报/资讯问答 | “这篇研报的逻辑可靠吗？” | 已授权原文、检索片段、发布时间 | 原文依据、支持与反对证据、可跳转引用 |
| 选股条件与策略构建 | “找低估值高 ROE 的股票” | 条件解析、指标说明、策略草案 | 用户可修改的筛选条件或策略规则 |
| 策略验证 | “这个方法过去有效吗？” | 已确认规则、历史数据、Python 回测任务 | 转到**现有回测页**的 Notebook 式实验区 |
| 已有策略观察 | “上次的策略最近怎样？” | 用户授权的策略版本、模拟跟踪记录 | 模拟表现、风险与下一步建议 |
| 无法判断或不支持 | “这个一定能赚钱吗？” | 澄清与能力检查 | 明确缺少什么、可研究的替代问题；不编造结论 |

路由是一次用户任务的选择，不要求每条路径都起一个独立 Agent。研究可以止于报告；只有用户要验证方法时才进入规则与回测。

## 3. Pi 怎样改造成投研 Agent

**Pi 是运行底座，harness 是我们围绕它定的运行规则。** 在这里，harness 包括：能用哪些模型和工具、如何分流问题、如何保存会话、何时请用户确认、如何记录成本与错误。Pi 原本是编码 Agent；面向网页投资者的实例须关闭内置编程工具，只开放明确列出的投研业务工具。[Pi SDK](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md)

### 已确认的改造方式：先用 SDK 扩展，再按需修改 fork

你可以 fork Pi，维护自己的投研 Agent 版本。首版先把自定义逻辑放在项目的 Pi 应用服务中，利用 SDK 已提供的入口实现；只有碰到扩展点确实做不到的具体需求，才在 fork 中局部修改 Pi 内核，并为该改动记录原因和回归检查。这样仍是**基于 Pi 自行改造 harness**，而不是直接把编码 Agent 的默认配置给 Web 用户。

| 层次 | 具体做法 | 解决什么问题 |
|---|---|---|
| 系统提示词 | 用 `DefaultResourceLoader` 的 `systemPromptOverride` 写投资研究角色、任务边界、研究顺序和回答格式 | 引导模型先明确对象与时间，引用工具证据，区分事实和推断，给出反对观点与未知项；不承诺收益 |
| 可用工具 | 创建 Web 会话时设置 `noTools: "builtin"`，再用 `customTools` 注册经过审核的业务工具，并核对最终工具名单 | 关掉 Pi 内置的文件读取、文件修改和命令执行能力，让模型只调用数据查询、草案生成等受限工具 |
| 应用服务与工具 | 在模型调用前后执行路由、输入检查、身份权限、来源与时间核验、用户确认、状态记录、超时和失败处理 | 把必须保证的约束落实为程序检查；提示词不能代替权限控制或数据核验 |
| Python 回测服务 | 接收已确认的结构化策略和参数，在本地或云端 Jupyter 内核运行 | 用户点击 Run，或由 Agent 发起运行；程序把代码、数据版本、日志和结果送回现有回测页 |

Pi SDK 文档明确提供上述系统提示词覆盖、`noTools: "builtin"` 和 `customTools` 配置。`noTools: "builtin"` 只关闭**内置**工具；扩展或自定义工具仍可能启用，所以 Web 会话还要检查实际注册的工具，并限制扩展来源。未来若使用 MCP 数据服务，也先通过项目的数据适配层转换成受控业务工具，不把外部工具全集直接交给网页会话。[Pi SDK：System Prompt、Tools、Custom Tools](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md)

系统提示词需要写清：这是投研与策略验证助手；先识别市场、标的、日期和用户意图；缺信息时追问；关键事实必须来自工具返回的可核查材料；输出事实、解释、反对证据、风险和缺口；策略只生成草案，未经用户确认不能提交回测。**这些是模型行为要求，不是安全保证。** 服务端仍要验证标的、数据时间、引用对应关系、确认状态和工具权限，失败时返回明确状态。

从 [TradingAgents](https://github.com/TauricResearch/TradingAgents) 借鉴基本面、新闻/情绪、技术分析、看多与看空讨论、风险复核的**研究顺序**。V0.1 先由一个 Pi 会话分步骤执行：

```text
用户问题
  → 识别意图与缺失信息；必要时追问
  → 制定这次要查的事实和来源
  → 调用数据工具并保存证据
  → 整理支持观点、反对观点与风险
  → 输出有来源的报告与可选下一步
  → 用户要求验证时：规则草案 → 用户确认 → Python 回测任务
```

这不是复制 TradingAgents 的 Python 多角色代码。若固定测试显示单会话漏掉重要反对证据，再评估将分析视角拆成专门角色；拆分前要比较质量、耗时和模型费用。

### Pi harness 的组成

| 组件 | 要做的事 | 首版边界 |
|---|---|---|
| 提示词配置 | 覆盖 Pi 默认编码助手的系统提示词，定义投研角色和报告格式 | 只引导模型；不能替代工具权限、证据核验和用户确认 |
| 意图路由器 | 判断研究、选股、策略或追问，提取对象和日期 | 先保证市场、公司、策略三类核心问题正确分流 |
| 研究编排器 | 把任务拆成可显示的步骤，管理成功、部分失败、取消 | 每步能对应工具与结果，不展示模型不可核查的内部推理 |
| 业务工具注册表 | 只开放查行情、公司事实、文档、策略草案等工具 | 工具再次校验输入、用户身份与权限；真实回测服务验收后才开放调用 |
| 证据与报告器 | 保存来源、时间、原文入口；区分事实、推断和缺口 | 引用必须能点回对应材料，不用模型生成的句子充当证据 |
| 确认闸门 | 把草案交给用户修改和确认，记录确认的规则版本 | 模型不能凭模糊描述自动提交策略或运行代码 |
| 会话与运行记录 | 保存问题、步骤、工具、模型版本、错误、耗时和成本 | 支持追问、重试、取消和检查历史结果 |
| 模型提供方网关 | 从同一配置接外部 API、本地、AutoDL 或微调模型 | 优先兼容 OpenAI 风格接口，其他协议走适配器；密钥只在服务端；每次运行记录实际模型和版本 |

候选业务工具包括 `get_market_snapshot`、`resolve_security`、`get_company_facts`、`search_documents`、`create_strategy_draft`。这些是**方案中的工具名**，还不是现有代码接口。工具返回的最小证据字段建议为 `source`、`source_url`、`published_at`、`retrieved_at`、`as_of`、`data_version`；实施时统一实际命名。[数据源历史调研](./数据源调研.md)只能用来筛选候选，正式接入前还需重新核查可用性、质量和使用条件。

TradingAgents 官方版已列出沪深 A 股的 `.SS` / `.SZ` 代码入口，默认通过 Yahoo Finance 等供应商取数；Yahoo 可作为个人使用的个股 K 线候选及行情对照，已有少量沪深样例返回 OHLCV，但本项目尚未接入。大屏行情应由独立数据适配层供给，不依赖 Pi Agent 完成研究任务；Pi 也不会自动继承 TradingAgents 的数据工具。分钟历史、盘中刷新、A 股公告、中文研报和真实回测所需数据分别核验，详见[数据源调研](./数据源调研.md)与[TradingAgents 市场说明](https://github.com/TauricResearch/TradingAgents/blob/main/README.md#markets-and-tickers)。

当前数据覆盖审计的结论是：现有 Demo 仍以 Mock 为主，候选来源尚不能支持 PRD 的全部真实场景。数据接入应先满足小范围可追溯投研，再扩展到可重复的历史回测、全市场选股和盘中展示；各阶段缺少的字段与使用条件见[数据源调研的覆盖矩阵](./数据源调研.md)。

## 4. 整体架构与职责

```text
TradingAssistant Web（P0 大屏看板/Pi AI/Jupyter 回测；其余模块按 P1/P2）
  ├─ 大屏行情看板：市场、板块、个股、异动、数据时间与状态
  ├─ 现有 Agent 页面：问题、步骤、证据、报告、草案确认
  ├─ 现有回测页面：按 Notebook 单元格展示代码、参数、输出和图表
  └─ TA.services：沿用前端服务入口，Mock 与真实结果明确分开
          │
          ▼
Pi 应用服务（Node.js / TypeScript）
  ├─ Pi SDK：系统提示词覆盖、会话、内置工具关闭、业务工具注册
  ├─ 应用规则：意图路由 → 研究步骤 → 权限/时间/来源检查 → 报告
  ├─ 模型提供方网关：外部 API / 本地模型 / AutoDL / 微调模型
  ├─ 数据适配：行情 / 财务 / 公告 / 新闻 / 已授权研报
  ├─ 策略草案与用户确认记录
  └─ 任务与证据存储：会话、步骤、模型、来源、时间、错误、成本
          │ 已确认的结构化策略
          ▼
Jupyter/Python 回测任务服务（本地开发或云端环境）
  ├─ Agent 创建或更新 .ipynb，专业用户可审阅、编辑、逐单元格运行
  ├─ 固定版本的历史数据与确定性计算
  ├─ 排队、运行、取消、超时、失败
  └─ 保存原始/修改后的代码、参数、环境、日志、交易明细、图表和 .ipynb
```

**边界清楚：** Pi 组织研究，不直接制造市场数字；数据适配器返回带时间和来源的事实；Python 服务计算交易与收益；Web 展示状态和结果；小模型训练是独立实验。现有策略/回测/模拟页的使用路径继续保留。Web Demo 的 Mock 只标为演示，真实任务完成后才可标为真实计算。

### 前后端接口草案

| 接口组 | 用户动作 | 最少返回信息 |
|---|---|---|
| `agent.session.*` / `agent.message.send` | 创建会话、提问或补充信息 | 会话/消息 ID、意图、缺失信息或任务 ID |
| `agent.provider.*` / `agent.models.list` | 配置和测试外部 API 或本地模型 | 提供方类型、地址、模型 ID、能力、连接状态、凭证是否已设置 |
| `agent.run.*` / `research.report.get` | 查看步骤、取消任务、读取报告 | 状态、步骤、错误、事实与推断、证据引用 |
| `strategy.draft.*` | 查看、修改并确认策略草案 | 结构化规则、缺失字段、确认版本与时间 |
| `backtest.job.*` | 提交、查看、取消真实 Python 回测 | 任务状态、规则/数据/代码版本、错误 |
| `backtest.notebook.*` | 创建、读取或保存 Notebook，运行单元格、停止内核、导出 | Notebook 版本、实际代码、执行状态、日志、图表、交易明细、`.ipynb` |

接口名称和字段尚是草案，具体请求与现有 `TA.services` 对应关系见[前端接口接入说明](./前端接口接入说明.md)。模型 API、数据 API 和前端 API 各自可替换；浏览器不持有模型或数据服务密钥。

## 5. 研究结果怎样才可信

一份回答至少分清五件事：**可核查事实、可能解释、反对证据、风险与缺口、下一步**。例如“今天某板块为什么跌”，跌幅与数据时间由行情工具返回；把新闻与跌幅联系起来只是推断，必须标明仍可能有其他原因。原文没找到时明确写“缺少原文”，不能补造引用。

研究过去某一天，只使用当时已经发布的资料。数据适配器应统一标的、时间、单位、来源和数据版本；来源失败时把影响范围与最后可用时间传给前端。模型 API 超时、数据源部分失败或任务中断时保留已完成步骤，报告标明不完整，不显示成一次完整成功研究。

## 6. 策略验证与 Notebook 式实验区

用户原话先变成可编辑的中文规则表，后台用固定字段保存股票池、买卖条件、调仓、仓位和费用。这里的 **DSL** 只是“项目规定的一套规则写法”，首版可用 JSON；用户不用学语法。缺少“高 ROE 是多少”“多久调仓”等关键值时先追问。规则通过字段校验并经用户确认后，才允许提交 Python 回测。

回测服务先在本地用手工可核对的小数据验证，再接有版本的历史日线数据。它记录信号可见日、实际交易日、手续费、滑点、停牌/涨跌停、基准和样本内外区间；同一规则、参数、数据版本和代码版本应得到同一交易记录。Agent 可以解释这些记录，不能改写程序算出的数值。

实验区加在**现有回测页**，按 Jupyter Notebook 的单元格形式展示过程。Agent 根据已确认策略生成包含说明、参数、数据读取、回测、指标和图表的 `.ipynb`；前端展示 Markdown 单元格、Python 单元格及其输出，使收益和交易结果可以追溯到实际代码。普通用户可以点击 Run，也可让 Agent 自动运行；专业用户可以 review、修改、逐单元格运行或全部重跑。2026-10-08 选型确定：回测列表通过「代码查看」进入原生完整 JupyterLab，保持官方界面与交互；后续采用独立 fork 和扩展开发。产品只提供启动入口及状态页，具体契约见 [JupyterLab 接入方案](./JupyterLab接入方案.md)。[Jupyter 许可证](https://github.com/jupyter/notebook/blob/main/LICENSE)、[Notebook 格式](https://nbformat.readthedocs.io/en/latest/)、[nbclient](https://nbclient.readthedocs.io/en/latest/)

Agent 原始版本和用户修改版本分别保存，运行结果记录 Notebook、数据和环境版本。任务状态至少有排队、运行、完成、失败、取消；失败时保留日志。不能把 Demo 的 Mock 报告、尚未执行的代码或模型估计的收益当成真实回测。

## 7. 模型接入与个人训练实验

Pi 从第一版就通过统一的模型提供方网关取模型。配置项包括 `providerType`（外部 API、本地、AutoDL）、协议或适配器、服务地址、模型 ID、凭证引用、超时、上下文长度、工具调用能力和费用口径。外部 API 与本地模型在 Agent 页面共用模型列表；本地服务可使用 OpenAI 兼容接口，也可通过项目适配器转换。切换模型后仍要测试工具选择、结构化输出、上下文长度、长任务稳定性和成本。[Pi 模型配置说明](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md)

助手界面采用连续问答：左侧按时间展示历史对话，可搜索、重开并继续追问；桌面端可收起历史栏，窄屏时历史区改为可展开侧栏。页面每次打开默认浅色，允许用户临时切换深色。当前 Demo 的历史只存于本浏览器，正式接入时应由服务端按登录用户返回会话列表与完整消息，并校验访问权限。用户可在输入框“＋”选择研究 Skill 或受限插件，在发送前选择模型和思考强度。当前 Demo 只保存这些选择并随 `agent.message.send` 传给服务端接口占位；页面展示的 Qwen3、MiniCPM 5 2B 是待配置示例，并不表示模型已上线。助手页右上角的 AI 配置入口演示提供方类型、接口地址、模型 ID 和密钥字段，但不接收密钥，也不执行保存或测试。正式接入时，用户可配置外部模型 API 或本地模型地址，由服务端保存配置、测试连接并返回可选模型列表；Pi 在服务端按模型能力、用户授权和工具规则再次校验请求。语音入口目前也只是待接入提示。

服务端在任务开始前估计调用范围和费用；用户可取消长任务，实际用量按模型服务返回或可核算的调用记录展示。额度不足、模型不可用或成本超出预设上限时进入明确的失败/待确认状态，保留已完成的步骤。模型提供方具体计费和额度口径要在接入时核对，V0.2 不预设价格。

MiniCPM5-2B、Qwen3 等小模型的后训练只选**一个可测量的窄任务**，例如意图识别或“自然语言 → 策略规则”。先在同一测试集测原版，再做数据集、LoRA/QLoRA 训练与对照；记录数据、模型和训练版本。若效果足够好，通过本地模型入口注册为 Pi 的可选模型或专用解析工具；不把小模型训练当成 Agent 可用的前置条件，也不拿策略收益衡量模型解析能力。实验步骤见[项目学习路线](./项目学习路线.md)。

## 8. 运行质量、评测与验收

| 维度 | 怎样检查 |
|---|---|
| 路由与追问 | 固定问题集测意图选择、标的识别、缺参追问；先覆盖市场、公司、策略三类核心意图 |
| Pi 改造边界 | 检查 Web 会话实际可调用的工具名单；内置编程工具不可用；缺证据或未确认规则时不能靠提示词绕过服务端检查 |
| 证据质量 | 人工抽查关键事实是否能追溯到来源、发布时间与原文；统计错误引用和未来数据混入 |
| 研究质量 | 检查支持/反对观点是否有依据，缺口和不确定性是否被清楚写出 |
| 工具与运行 | 记录调用成功率、超时、部分失败、取消、重试、耗时和模型费用 |
| 策略规则 | 检查草案与用户原话是否一致、缺失参数是否追问、确认版本是否可复查 |
| 真实回测 | 用小数据核对交易，再复跑相同输入；检查代码、数据、日志、交易和报告能否对应 |
| Jupyter 专业模式 | 检查 Agent 代码可见、用户修改产生新版本、用户或 Agent 均能运行、相同环境可复跑 |
| 模型实验 | 原版与微调版用隔离测试集对比意图/规则解析，不与回测收益混算 |

首阶段验收重点是：从现有 Agent 页提出真实问题，看到工具调用和有来源的回答；信息不足时能追问，数据失败时能说明缺口。后续再验收“草案确认 → Python 任务 → 现有回测页实验记录”。

## 9. 实施顺序与关键取舍

1. **完成 P0 大屏与 Pi 入口：** 大屏看板提供可带入 Agent 的市场对象和时间；Pi 用一个演示工具跑通会话，核对最终工具名单与实际模型。
2. **打通外部 API 与本地模型配置：** 至少各有一个可连接的提供方，模型列表、连接测试和运行记录一致。
3. **做小范围真实投研：** 优先 A 股市场/公司问题，接少量经核验的行情与公告/新闻，完成证据报告。
4. **完成 Jupyter 回测闭环：** Agent 生成 Notebook，用户确认策略后可点击 Run 或让 Agent 自动运行；专业模式可 review/修改并保存版本。
5. **扩展其他 AI 入口：** 依据真实测试结果接说话选股、研报问答、模拟观察；AI 挖信号后置。
6. **并行做小模型实验：** 与产品主流程独立评测，通过本地模型入口接入候选模型。

| 方案决定 | 选择与原因 | 代价、替代方案或触发条件 |
|---|---|---|
| 用 Pi SDK 扩展投研 harness，按需改 fork 内核 | 已有提示词、工具与会话扩展入口，先把投研逻辑放在应用服务 | SDK 若无法满足可复现的需求，再局部修改 fork 并核对升级兼容性 |
| 一个 Pi 会话先完成多角度研究 | 更容易查清工具、证据与路由是否有效 | 可能漏掉视角；固定评测显示不足时再试 TradingAgents 式多角色讨论 |
| 现有回测页使用 Notebook 式透明界面 | 让普通用户看到代码与输出并直接运行，专业用户核查和修改 | 可复用 Jupyter 组件或 `.ipynb` 格式；必须保存 Agent 原始版本、用户修改版本、运行日志和结果对应关系 |
| API 模型先跑通，训练模型后评估 | 先验证产品流程，训练有明确目标 | API 有费用；训练模型若接管 Pi 必须额外测试长流程稳定性 |
| 事实、推断与程序计算分工 | 让来源和回测可复查 | 需要保存数据版本、引用、代码和错误记录 |

以上是 **V0.1 设计决定，不表示功能已实现**。未来取舍变化应记录原因、替代方案和对已有功能的影响。历史的“个人 CLI 研究台”设想已归档，不覆盖本 Web 产品方案。

## 10. Pi 投研服务实施设计（B1 会话与模型 / B2 可核查快速问答）

> 2026-10-16 定稿。API 名称已按 Pi `441f5767c4fe4eebbec6ebe9bb4a57f430871eba` 的 sdk.md、extensions.md、models.md 核实；交付顺序对应 [PRD](./PRD.md) 8.1.1 的 B1→B2。本章细化第 3、4 章的高层设计并定稿接口字段；与第 3/4 章不一致处，以本章为准。

### 10.1 范围与不做的事

**B1 交付：** 独立 Pi 服务进程、复用现有模型配置、会话创建与历史、`agent.message.send` 返回真实回答（同步）、`agent.provider.test` 连接测试、刷新恢复会话。
**B2 交付：** 投研系统提示词与工具白名单、行情/个股/K 线等只读业务工具、统一证据字段、程序化澄清预检、运行记录与用量、报告存储、前端切服务端历史。
**本轮不做：** TradingAgents 深度投研（B3/B4 独立验收）、策略草案与确认交接（P1）、异步任务队列与 SSE 流式（B2 之后的增强）、登录与多用户、任意插件安装。

`harnessId=tradingagents`（`mode=deep_research`）在 B1/B2 返回 `MODE_NOT_CONNECTED` 明确状态，不静默降级为基础回答（PRD 7.2.4.D）。

### 10.2 服务拓扑与进程边界

```text
浏览器（现有 ES5 前端，不新增构建步骤）
   │  同源请求 /api/agent/*
   ▼
server.py（Python 标准库；唯一对外入口 127.0.0.1:8765）
   ├─ 行情接口（已上线）        ├─ 模型配置 CRUD（已上线，.cache/agent_providers.json）
   └─ /api/agent/* 反向代理 ──── HTTP(仅 127.0.0.1:8766) ────▶ agent/（Node.js ≥ 20）
                                                                 ├─ Pi AgentSession 池（Pi SDK 内嵌）
                                                                 ├─ 业务工具（HTTP 回调 server.py 数据接口）
                                                                 └─ 会话/运行记录 → .cache/agent_store.json
```

| 决策 | 理由 |
|---|---|
| Pi 进程只绑定 `127.0.0.1:8766`，前端不直连 | 保持同源与 same-origin 写保护；Pi 崩溃不影响行情与静态页 |
| server.py 继续持有模型密钥；Pi 经仅回环可达的 `GET /internal/agent/providers/full` 读取明文配置 | 密钥不跨文件双写；前端仍只见遮罩版本（现有 `public_provider` 不变） |
| 代理探测不到 Pi 服务时返回 `503 AGENT_NOT_CONNECTED` | 与前端现有 `catch → status=disconnected` 分支兼容；Pi 服务是可选增强，离线 Demo 行为不变 |
| 代理用标准库 `http.client` 转发 | 延续 server.py 零第三方依赖原则 |

### 10.3 需求 → Pi SDK 映射（按 commit 441f5767 核实）

| 产品需求 | SDK 能力 |
|---|---|
| 一次提问完成“理解→工具→回答” | `createAgentSession()` + `await session.prompt(text)`；`session.subscribe()` 订阅 `message_update`/`message_end`/`agent_end`（步骤流式展示留作增强） |
| 关闭编码 Agent 内置工具 | 会话工厂 `noTools`/`excludeTools` 参数；启动后用 `session.getActiveToolNames()` 断言最终名单 ⊆ 业务白名单（落实 PRD“核对最终工具名单”） |
| 只开放审核过的投研工具 | `customTools` 注册：name、模型可见 description、TypeBox 参数 schema、`execute()`；返回模型可见 `content` + 结构化 `details` |
| 投研系统提示词 | SDK 示例 03 的系统提示词替换/追加；或扩展 `before_agent_start` 事件返回 `systemPrompt` |
| 历史会话与连续追问 | `SessionManager.inMemory()` + 产品存储为事实源；官方支持“用包含既有条目的 SessionManager 构造会话恢复外部历史” |
| 切换模型与思考强度 | 工厂参数 `model`、`thinkingLevel`；会话内变更自动记录进 transcript |
| 用量与费用 | 事件流与工具结果聚合 `usage`（嵌套调用已计入）；按 run 持久化 |
| OpenAI 兼容模型 | `models.json` 的 `providers { baseUrl, api: "openai-completions", apiKey, models[] }`；SDK 侧等价经工厂 `modelRuntime`/`model` 注入 |

对第 3 章的两处勘误（按上游实际 API）：V0.1 写的 `noTools: "builtin"`，实际参数为 `noTools`/`excludeTools`/`customTools`（取值为工具名单，不是类别枚举）；`systemPromptOverride` 对应 SDK 示例 03 的提示词替换，实现时以包导出的 TypeScript 声明为准。

### 10.4 模型接入：现有配置直接映射为 Pi 模型

- `.cache/agent_providers.json` 的每个提供方均为 OpenAI 兼容协议（前端 `PROVIDER_PRESETS`：DeepSeek、通义、Kimi、GLM、自定义），逐一映射为 Pi provider 条目：`{ baseUrl, api: "openai-completions", apiKey, models: [{ id }] }`；本地 Ollama/vLLM 用同一写法（`baseUrl` 指向本地服务）。
- `agent.models.list`（已有）继续由 server.py 返回，Pi 不另设模型目录，避免两份来源。
- `agent.provider.test`（B1 新增，Pi 服务实现）：对 `baseUrl` 请求 `/models` 列表 + 一次最小补全，并探测工具调用能力（携带 tool 定义发起请求），返回 `{ ok, latencyMs, models, supportsTools, error }`；不回传密钥。

### 10.5 会话与存储

- 存储：`.cache/agent_store.json`（会话、消息、运行记录、用量），写时全量落盘 + 原子替换；结构稳定后迁 SQLite，不影响接口（PRD 7.3.1 将数据库细节留给技术设计）。
- 记录字段（对齐 PRD 7.2.4.C）：session `{ sessionId, title, createdAt, updatedAt, messages[] }`；run `{ runId, sessionId, mode, providerId, modelId, reasoningEffort, capabilities, status(submitted/clarification/complete/partial/failed/cancelled), steps[{ toolName, status, durationMs }], usage{ requests, tokens, costKnown }, report, error, createdAt, finishedAt }`。
- 生命周期：每条产品会话一个内存 `AgentSession`，LRU 上限 20、闲置 30 分钟 `dispose()`；服务重启后**延迟恢复**（追问到达时才从存储重建），避免启动即载全量。
- 幂等：`agent.message.send` 携带 `localRunId`，服务端以 `(sessionId, localRunId)` 去重——重试返回同一 run，不重复调用模型（PRD 7.2.4.B）。

### 10.6 业务工具与证据契约

B2 工具白名单（全部只读，HTTP 回调 server.py 复用其 CACHE 与来源标注；无文件/命令/任意网页工具）：

| 工具 | 输入 | 数据来源 |
|---|---|---|
| `resolve_security` | 名称或代码 | `/api/market/snapshot` 股票列表匹配；多命中返回候选（供澄清） |
| `get_market_snapshot` | 无 | `/api/market/snapshot`（指数、涨跌分布、来源与抓取时间） |
| `get_stock_quote` | code | snapshot 内个股行 |
| `get_kline` | code, period | `/api/market/kline`（day/week/month/minute） |
| `search_documents` | query, scope, dateRange? | B2 新增最小公告/新闻检索；来源未核验前不上线该工具 |

工具结果统一携带最小证据字段：`source`、`sourceUrl`、`retrievedAt`、`asOf`（数据时点）、`dataVersion`；`details` 保留结构化原文供报告引用。数值只来自工具返回，提示词不得改写程序结果（PRD 7.2.4.C）。`search_documents` 的来源核验是 B2 唯一外部依赖：不可用时上线其余 4 个工具并如实标注“公告/资讯待接入”，KR4 只对已上线工具范围验收。

### 10.7 输出协议与澄清

双层澄清，程序优先、模型兜底：
1. **发送前服务端预检**：识别证券代码与已知公司名；意图需要标的而缺失时直接返回 `{ clarification }`，不调用模型——KR3 的确定性案例 100% 稳定触发，且省模型费用。
2. **模型澄清**：系统提示词要求信息不足先追问；最终回答按约定 JSON 输出，由服务端解析：

```json
{ "type": "report", "summary": "...", "facts": [], "inferences": [], "risks": [], "gaps": [],
  "sources": [{ "title": "", "url": "", "publishedAt": "", "asOf": "" }] }
{ "type": "clarification", "question": "..." }
```

服务端校验：`sources` 非空且 URL 合法才判定为 `report`（与前端现有“带非空 sources 的 report”判定一致）；解析失败降级为纯文本回答并标 `unstructured: true`。B1 最小协议仅 `report{summary, sources}`；facts/inferences/risks/gaps 分层在 B2 扩全并同步前端渲染。

### 10.8 接口契约定稿（对应 TA.services 已预留契约）

**不变：** `agent.provider.list/save/delete`、`agent.models.list`（server.py）。
**B1 新增实现（经代理，前端零改动即可用）：**
- `POST /api/agent/message`：body `{ message, localRunId, sessionId?, modelId, providerId?, reasoningEffort, capabilities[], harnessId, mode, context? }`；同步返回 `{ sessionId, status: "complete"|"clarification"|"failed", report?, clarification?, error? }`。代理与前端 fetch 超时同步调大（建议 180s）。
- `GET /api/agent/session/list?query=&cursor=`、`GET /api/agent/session/:id`：服务端历史；B1 先落库，前端从本地 store 切换放 B2 收尾（避免 B1 同时动两处）。
- `POST /api/agent/providers/test`：见 10.4。
**B2 新增：** `GET /api/agent/run/:runId`、`POST /api/agent/run/:runId/cancel`、`GET /api/agent/report/:runId`（异步化，默认轮询；SSE 步骤流为可选增强）。
**维持 notConnected：** `strategy.draft.*`、`backtest.job.*`、`agent.config.*`。
**统一错误码：** `AGENT_NOT_CONNECTED`(503)、`PROVIDER_UNAVAILABLE`、`CLARIFICATION_REQUIRED`、`MODE_NOT_CONNECTED`、`RUN_NOT_FOUND`、`CANCELLED`；文案不直接透出后端原始错误。

### 10.9 安全与确认边界

- 密钥只存 server.py（`.cache`，Git 忽略）；Pi 经 127.0.0.1 内部端点读取；日志与运行记录不含密钥。
- same-origin 写校验扩展到全部 `/api/agent/*` POST（沿用现有 providers 实现）。
- 会话启动断言 `getActiveToolNames()` ⊆ 白名单；`noTools`/`excludeTools` 关闭内置读取/写入/执行；`resourceLoader` 用受控 `DefaultResourceLoader` 且 `additionalExtensionPaths` 为空，不加载项目级扩展——落实“扩展运行不是权限隔离，Web 实例只开放登记的业务工具”（PRD 7.2.4.D）。
- 研究输出不生成有效确认或订单；深度投研显式请求返回 `MODE_NOT_CONNECTED`。

### 10.10 分阶段任务与验收映射

**B1（约 2～3 个工作日）**
1. `agent/` 脚手架 + `createAgentSession` 冒烟（一个 OpenAI 兼容 provider 跑通 `prompt()`）。
2. providers → Pi 模型注册映射 + `provider.test`。
3. HTTP 服务 + server.py 代理 + `agent.message.send` 同步真实回答（前端零改动）。
4. `agent_store` 持久化 + `session.list/get`。
**B2（约 3～5 个工作日）**
5. 系统提示词 + 工具白名单 + 名单断言。
6. 4 个行情工具 + 预检澄清。
7. 输出协议 + 证据校验 + 运行/用量记录。
8. 前端切服务端历史与步骤展示；视来源核验上线 `search_documents`。

验收映射：B1 → PRD 8.1.1 B1 检查（一个外部 API + 一个本地服务同入口验证、刷新恢复会话、错误反馈明确）；B2 → KR3（40 条意图正确率 ≥90%，歧义/缺参案例全触发澄清）、KR4（20 个研究任务来源覆盖 100%、引用正确率 ≥95%）及五类异常检查。

### 10.11 测试计划

- Node（node:test）：输出协议解析、幂等重试、工具名单断言、providers 映射快照、Mock 模型的 prompt 循环。
- Python（unittest，扩展 `tests/test_market_server.py`）：代理转发、503 降级、same-origin 拒绝、内部配置端点仅回环可达。
- 端到端冒烟：DeepSeek 真实配置 × 3 条固定问题 + 本地 Ollama × 1 条；逐条核对来源、澄清与失败路径。
- 前端竞态：沿用 `tests/test_backtest_lab_race.js` 模式为 Agent 页补连接/断开态测试（B2）。

### 10.12 未决项

- `search_documents` 公告/新闻来源选型与核验——阻塞 KR4 全量验收，不阻塞其余 B2 交付。
- SQLite 迁移时机、并发会话上限、是否引入 SSE：B2 结束后按实际工时决定。
- Pi SDK 锁定当前 commit 对应包版本；升级前必须重跑 10.11 全部测试与工具名单断言。
