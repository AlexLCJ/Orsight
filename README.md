<div align="center">

<img src="assets/brand/orsight-lockup.png" alt="Orsight 观序" width="360">

### 看见规律，判断有据。

**本地优先的 A 股 AI 投研与策略验证工作台**

行情 · 个股 · 选股 · 因子 · 策略 · 回测 · 模拟账户 · 投研智能助手

[![Python](https://img.shields.io/badge/Python-3.9%2B-3776AB?logo=python&logoColor=white)](#环境要求)
[![Node.js](https://img.shields.io/badge/Node.js-22.19%2B-339933?logo=node.js&logoColor=white)](#环境要求)
[![SQLite](https://img.shields.io/badge/Storage-SQLite-003B57?logo=sqlite&logoColor=white)](#本机数据)
[![Local-first](https://img.shields.io/badge/Architecture-local--first-6B7280)](#本地优先)
[![Status](https://img.shields.io/badge/Status-active%20development-AD542F)](#当前状态)

[快速开始](#快速开始) · [界面](#界面) · [架构](#架构) · [数据与边界](#数据模拟与边界) · [文档](#文档) · [测试](#测试)

</div>

---

## 简介

Orsight 观序是一个本地运行的 A 股投研工作台。它把“看盘、提问、整理规则、写策略代码、跑真实历史回测、逐笔核对结果”放在同一个工作区里，而不是把研究、代码和结果拆成几个互不关联的页面。

它适合这样的工作流：

- 从行情和自选里发现研究对象；
- 在投研助手里查资料、梳理逻辑、暴露信息缺口；
- 把想法写成可编辑的 Python 策略，保存为不可变版本；
- 确认代码、参数和数据范围后，在受控子进程里运行真实历史回测；
- 从净值曲线一路核查到持仓、逐笔成交和策略决策，而不是只看一个收益数字。

> **重要边界：** 本项目是本地单用户研究工具，不是公开交易系统，也不构成投资建议。行情来自公开网页接口，回测执行是本地受控子进程而非安全沙箱；模拟账户和样例外数据均为模拟语义。详见[数据、模拟与边界](#数据模拟与边界)。

## 核心能力

| 模块 | 你能做什么 |
| :--- | :--- |
| **行情与个股** | 查看指数、市场涨跌分布和沪深京股票报价；进入个股页查看分时、日/周/月/分钟 K 线、成交量、指标与五档报价。行情请求显示来源、更新时间和失败状态，不用演示数据替代真实失败。 |
| **自选、选股与因子** | 维护自选清单，使用选股条件和模板，管理因子定义与计算。用户状态由本机 SQLite 保存，刷新页面或重启服务后保留；内置样例明确标为模拟数据。 |
| **策略** | 从模板或自定义规则开始，编辑策略参数和 Python 代码，保存不可变策略版本；历史版本、差异和来源可查看。 |
| **回测工作台** | 代码和参数同页可见；运行前二次确认冻结版本与执行参数；运行后查看总览、净值曲线、持仓与标的收益、交易时间线和策略日志。 |
| **投研智能助手** | 连接你配置的模型提供方，支持普通问答、Markdown/流式输出、会话历史和结果追问；方法 Skills 与专家团能力按实际接入状态展示，不把未接入能力伪装成已执行。 |
| **模拟账户与高级研究** | 用最新报价做纸面账本记录，保留“模拟”语义；Notebook 导出和 JupyterLab 作为可选高级研究入口，不在主流程里强制打开。 |

## 界面

### 回测工作台

左侧是策略参数与 Python 代码，右侧是本次运行的历史与四类结果。策略版本、冻结代码、数据快照和结果账本绑定在同一次运行上；修改草稿不会改写历史结果。

![回测工作台](assets/screenshots/orsight-workbench.png)

### 买卖复盘

净值曲线之外，还可以打开本次运行的标的 K 线，在真实成交日期对应的蜡烛上查看买入/卖出标记，并与下方逐笔成交联动。

![买卖复盘](assets/screenshots/orsight-symbol-trades.png)

<table>
<tr>
<td width="50%">

**投研智能助手**

从行情上下文开始提问；问题、来源和后续验证都在同一个对话里。

<img src="assets/screenshots/orsight-agent.png" alt="投研智能助手">

</td>
<td width="50%">

**行情看板**

指数、市场温度、交易所覆盖、自选和榜单放在一屏；来源与更新时间直接可见。

<img src="assets/screenshots/orsight-market.png" alt="行情看板">

</td>
</tr>
<tr>
<td width="50%">

**策略与模拟跟踪**

策略卡片、参数规则、评分和回测入口保持在同一工作流中，避免“研究完还要重新找入口”。

<img src="assets/screenshots/orsight-strategies.png" alt="我的策略">

</td>
<td width="50%">

**本地数据**

自选、策略、因子、通知和模拟账户保存在本机 SQLite，真实回测产物保存在 `.cache/backtests/`；两者都不会提交到 Git。

</td>
</tr>
</table>

## 快速开始

### 环境要求

| 依赖 | 版本 | 用途 |
| :--- | :--- | :--- |
| Python | 3.9+ | Web 服务、业务 API、回测与数据适配 |
| Node.js | 22.19+ | 投研智能助手运行时 / Pi agent |
| SQLite | Python 内置 `sqlite3` | 本机用户状态 |
| Playwright | 可选 | 浏览器验收 gate（普通使用不需要） |

前端是原生 HTML/CSS/JS，**不需要前端构建工具**。没有 Docker 依赖。

### 1. 获取代码

```bash
git clone https://github.com/AlexLCJ/TradingAssistant.git
cd TradingAssistant
```

### 2. 安装助手运行时

首次使用需要安装 Node 依赖；以后通常只需在依赖版本变化后重新安装：

```bash
npm --prefix agent ci
```

### 3. 启动

```bash
python main.py
```

打开 **<http://127.0.0.1:8765/>**。也可以使用：

```bash
python main.py --open-browser   # 自动打开浏览器
python main.py --web-only       # 仅看盘，不启动助手
```

常用选项：

```text
--port 8080 --agent-port 8081   # 更换端口
--no-lab                        # 不启动 JupyterLab
--help                          # 查看全部启动选项
```

如果 8765/8766 上已有本项目的完整实例，入口会复用现有实例并打印 URL，不会启动第二套服务；如果端口被其他程序占用，会明确报错，不会强杀占用进程。

### 4. 配置模型

进入页面右上角 **AI 配置**，添加真实的模型提供方、接口地址、模型名称和 API Key，然后在投研助手里选择对应模型。

- 启动过程只检查服务和已保存配置，不测试模型连接、不产生模型调用费用。
- API Key 保存在被 Git 忽略的本机 `.cache/` 配置中；**不要把密钥提交到仓库、日志或聊天中**。
- 没有模型配置时，行情、自选、策略和回测工作台仍可正常使用。

### 5. 可选环境：Notebook / 专家团

这些环境只在需要高级研究或原生四团队时安装。它们装在项目内 `.cache/venvs/`，不改全局 Python，按 `requirements/*.lock.txt` 的哈希锁校验：

```bash
python setup_env.py lab        # Notebook / JupyterLab
python setup_env.py research   # TradingAgents 专家团
```

macOS arm64 / CPython 3.12 的锁文件已经提供；其他平台或解释器需要按 `setup_env.py --relock` 生成并重新审核锁文件。缺少 Lab 环境不会阻断回测工作台，Notebook 导出也不要求先打开 Lab。

## 工作流

```mermaid
flowchart LR
    A[行情 / 自选发现对象] --> B[投研助手查资料]
    B --> C[整理策略规则]
    C --> D[编辑 Python / 参数]
    D --> E[保存不可变策略版本]
    E --> F[确认代码、参数、数据范围]
    F --> G[受控子进程运行真实回测]
    G --> H[净值 / 持仓 / 成交 / 决策日志]
    H --> I[复盘、追问、模拟跟踪]
    I --> C
```

关键原则：

- **保存版本不等于执行**：保存只产生新的策略版本；执行会再次明确确认冻结版本和参数。
- **编辑草稿不覆盖历史**：切换回测历史时，结果、实际参数和运行代码绑定到所选运行。
- **数据失败即失败**：数据覆盖不足、快照 hash 不一致或账本对账失败时，不发布“看起来成功”的收益。
- **模拟与真实分开**：内置策略和回测样例是模拟数据；模拟账户不冒充券商成交。

## 架构

```text
Browser / vanilla JS  ── loopback HTTP ──┐
                                        ▼
                              backend/server.py
                    ┌───────────────┼────────────────┐
                    │               │                │
              assistant/        backtest/          data/
              (会话/Skill)    (引擎/任务/账本)   (行情/基准/工作区)
                    │               │                │
                    └───────────────┼────────────────┘
                                    ▼
                             runtime/
                     (启动器/进程/受控执行/Lab)
                                    │
                    ┌───────────────┴───────────────┐
                    ▼                               ▼
             agent/ (Node Pi)                 .cache/
          投研助手运行时，8766            SQLite / 回测产物 / 配置
```

- Web、助手和业务服务只监听本机回环地址；助手接口校验同源、实际端口和 Host。
- 回测执行在 Web 进程之外启动 `program_runner`，使用独立进程组、环境白名单、超时/取消和资源限制。
- **执行边界是本地单用户实用约束，不是敌对代码安全沙箱**；没有 OS 级文件/网络隔离。不要把来源不可信的代码交给它运行。
- 策略源代码、数据快照、基准快照和结果账本均写入任务目录；旧 fixed 任务、原始 Notebook 和 hash 不被新流程重写。

### 项目结构

```text
TradingAssistant/
├── main.py                  # 一键启动入口
├── setup_env.py             # 可选 Python 环境准备
├── backend/
│   ├── server.py            # HTTP 服务与 API
│   ├── assistant/           # 会话、能力目录、Skills、流式输出
│   ├── backtest/            # 引擎、任务、源码版本、运行器、账本
│   ├── data/                # A 股行情、基准、工作区 SQLite、因子
│   ├── research/            # TradingAgents 任务与隔离 worker
│   └── runtime/             # 启动器、进程树、受控执行、JupyterLab
├── src/                     # 原生 Web 前端
├── agent/                   # Node 助手运行时
├── tests/                   # Python / Node / 浏览器回归
├── docs/                    # PRD、架构、ADR、验收记录
└── assets/                  # 品牌与 README 截图
```

完整目录职责、历史迁移和启动/测试命令见[项目目录](docs/项目目录.md)。

## 数据、模拟与边界

| 类别 | 说明 |
| :--- | :--- |
| **真实行情** | A 股基础行情来自腾讯财经、东方财富和新浪的公开网页接口；页面显示来源、抓取时间、快照/缓存状态。接口不可用会明确失败，不回退到随机或演示数据。 |
| **历史回测** | 首版为单只 A 股日线；使用前复权 `date/open/high/low/close/volume`。可选沪深300价格指数作为同区间比较基准，指数快照独立保存并校验 hash。 |
| **不在数据范围** | PE/PB、市值、换手率、行业/板块、指数成分与权重、分红送转、停牌与涨跌停、分钟线/逐笔/盘口、港股美股等没有完整历史序列，不能静默用于回测。 |
| **模拟内容** | 内置策略、模拟回测、纸面账户和相关样例均为模拟记录，不代表真实成交或未来收益。 |
| **执行边界** | 用户可以编辑 Python，在受控子进程中运行；隔离并不防止恶意代码的所有行为，只适合本地可信用户的研究代码。 |
| **启动与网络** | 默认只监听 `127.0.0.1`，不用于公网部署；局域网或反向代理访问需要额外的安全设计，当前不承诺支持。 |

## 当前状态

- 活动开发分支：`dev/chandli`；稳定集成目标：`main`。
- 近期已完成：回测工作台与结果账本、本机 SQLite 用户状态、原页面恢复、单一 8765/8766 启动入口、全站常驻解释性文案清理。
- 正在完善：更多策略/数据能力、跨平台环境锁、Windows/Linux 的受控执行边界与独立验收。
- 本 README 描述的是当前工作树能力；具体开发与验收记录以链接文档为准，不以 roadmap 代替交付。

## 测试

在仓库根目录执行：

```bash
# Python 业务、任务、账本、工作区与行情回归
python3 -m unittest discover -s tests -t tests

# Node 助手协议、工作台竞态、迁移与存储回归
node --test tests/test_*.js
```

浏览器 gate 需要本机可用的 Playwright（测试脚本会自动使用仓库约定的模块路径）；它们使用隔离端口、临时数据和真实请求处理器：

```bash
node tests/check_backtest_workbench_browser.cjs   # 工作台真实子进程与四类结果
node tests/check_workspace_storage_browser.cjs    # 原页面 + SQLite 存储兼容
node tests/check_unified_startup_browser.cjs      # 实际 8765 启动入口
node tests/check_product_copy_browser.cjs         # 清理后的页面文案
node tests/check_running_product_copy.cjs         # 运行中的 8765
```

本地当前验证结果（2026-11-10）：

| 套件 | 结果 |
| :--- | :--- |
| Python 全量 | **385 通过** |
| Node/JS | **137 通过** |
| 回测工作台浏览器 gate | **49/49 通过**（真实子进程、0 页面异常、0 外部请求） |
| 原页面 + SQLite 存储 gate | **13/13 通过** |
| 实际 8765 启动入口 | **7/7 通过** |
| 运行中页面文案 gate | **32/32 通过** |

> 浏览器 gate 的“通过”表示在隔离夹具中验证了当前行为，不等于对所有网络、模型提供方或生产环境的持续可用性承诺。涉及付费模型或真实券商的操作仍需单独确认。

## 文档

| 文档 | 内容 |
| :--- | :--- |
| [PRD](docs/PRD.md) | 产品目标、关键功能与验收范围 |
| [AI Solution](docs/AI%20Solution.md) | 助手、回测工作台与运行边界的实现方案 |
| [项目目录](docs/项目目录.md) | 目录职责、迁移映射、启动与测试命令 |
| [前端接口接入说明](docs/前端接口接入说明.md) | 页面依赖的接口、字段和可用性约定 |
| [回溯测试 ADR 0002](docs/adr/0002-backtest-notebook-artifact-contract.md) | 固定均线任务与 Notebook 产物合同 |
| [回测工作台 ADR 0004](docs/adr/0004-backtest-workbench-and-run-artifacts.md) | 策略版本、受控执行与账本 |
| [本地存储 ADR 0005](docs/adr/0005-local-real-data-storage.md) | SQLite 工作区与样例导入 |
| [回测工作台设计](docs/plans/2026-11-05-backtest-workbench-design.md) | 布局、四类结果和交付边界 |
| [验收记录](docs/acceptance/) | 各功能开发自检与独立验收记录 |

## 开发

- 日常开发在 `dev/chandli` 分支进行，提交和推送到开发分支；功能完成且通过相关测试后，再按负责人的合并任务集成到 `main`。
- 提交前至少运行与改动相关的 Python / Node / 浏览器测试，并把验收记录放在 `docs/acceptance/`。
- `.cache/`、`.workbuddy/`、`node_modules/`、运行产物、API 密钥、模型配置、会话和用户数据都不应提交。
- 不要在 README、Issue 或 PR 中粘贴真实 API Key、账户信息或本地用户数据；复现问题请使用最小化、脱敏的样本。

## License

本仓库目前**没有附带 LICENSE 文件**。除非维护者另行提供明确授权，仓库内容默认保留所有权利，不构成再分发或商用许可。第三方依赖、行情接口和品牌资源各自遵循其原始许可与使用条款。

## 免责声明

本项目仅用于研究、学习和策略验证，不提供投资建议、收益承诺或代客交易。历史回测和模拟结果不代表未来表现；公开行情接口的可用性、完整性和使用范围由数据提供方决定。使用本项目进行任何投资决策前，请独立核实数据、模型输出和交易规则，并自行承担风险。

<div align="center">

**Orsight 观序** · AI Research. Informed Decisions.

</div>
