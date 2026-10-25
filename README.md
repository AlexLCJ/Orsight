# TradingAssistant

<img src="assets/brand/tradingassistant-logo.png" alt="TradingAssistant 产品 Logo" width="160">

面向 A 股个人投资者的 AI 投研与策略研究 Web 工作台，将行情、自选、选股、策略和回测放在同一个界面中。

你可以从行情看板发现研究对象，在投研智能助手中提出问题，再通过 Notebook 查看策略的 Python 代码和运行输出。回测既能直接运行，也能打开代码逐步检查和修改。

## 功能

- **行情看板**：查看指数、市场涨跌分布和沪深京股票报价。
- **个股与自选**：搜索股票、管理自选，查看个股报价及日、周、月和近期分钟 K 线。
- **策略工作台**：浏览选股条件、策略模板、回测报告、模拟账户和因子研究页面。
- **投研智能助手**：提供投研对话、本地历史和独立模型 API 配置；能力市场按专家团、Agent、Skills、MCP、工具浏览职责与实际接入状态。
- **Notebook**：从回测列表进入原生 JupyterLab，查看、编辑、运行和保存 Python 单元格。
- **界面设置**：支持浅色与深色主题。

## 界面预览

### 行情看板

集中查看指数、市场涨跌分布和沪深京交易所覆盖。

![行情看板](assets/screenshots/market.jpg)

### 投研智能助手

围绕市场、公司和投资想法提问，使用统一的对话与模型入口。

![投研智能助手](assets/screenshots/agent.jpg)

### Jupyter Notebook

在回测界面查看 Python 单元格和输出，编辑后重新运行。下图使用合成数据示例。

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

**平台限制：** 当前两个锁由 Windows/Python 3.14 解析，含平台 wheel 的哈希，尚不是 macOS/Linux 通用锁。macOS 本地开发不强制 Docker，但迁移前要生成并审核对应架构/解释器的锁，再验证 Lab、研究 worker 与进程清理；不能只替换成 `python3` 就认定隔离环境安装已经通过。

**以后只需启动一次：**

```bash
python main.py
```

它会自动启动网页服务和投研智能助手服务。浏览器访问 [http://127.0.0.1:8765/](http://127.0.0.1:8765/)，也可用 `python main.py --open-browser` 自动打开页面。macOS/Linux 如使用 `python3`，将命令中的 `python` 换为 `python3`。

保持启动终端打开；退出时按 `Ctrl+C`，入口会关闭本次启动的后台服务。遇到端口占用时不会强行关闭已有程序，请先在旧终端停止服务，或更换端口：

```bash
python main.py --port 8080 --agent-port 8081
```

进入智能投研前，在网页的「AI 配置」中添加真实模型提供方、接口地址、模型名称和自己的 API 密钥，再选择对应模型。启动只检查服务和已保存配置，不测试模型连接、不产生模型调用费用；已有测试用 Mock 配置不能代替真实模型。不要把密钥提交到 Git 或发到聊天中。

如果 Node 或助手运行依赖缺失，入口会说明处理办法，并保留看盘页面可用，不自动下载或安装软件。仅需看盘时可显式运行：

```bash
python main.py --web-only
```

装好 `research` 环境后，在「能力市场 → 专家团 → 完整投研专家团」点「在对话中使用」，输入股票代码（如 600519）和截止日期，确认费用后即运行 TradingAgents 原生四团队 12 个角色；每个角色的报告可在对话中展开。A 股行情改由腾讯财经日 K 线提供，已启用的 NeoData 用于近期财务与新闻。助手自动回测仍未接入，以页面提示和 [PRD](docs/PRD.md) 为准。

**2026-10-21 新增（已实现并通过离线回归，尚未用真实模型验收）：** 能力市场 Skills 里的「财报业绩解读」「可比公司分析」已接入默认助手（A 股适配版方法，输入框上方可选，问题含关键词时自动选中）；支持导入 Skill 包（检查后确认启用，脚本不执行）；专家团、分析师、行情工具都有开关；在对话里说“启用/停用 XX”即可修改；AI 配置可测试连接；问答记录保存在本机服务并防止同一消息重复调用模型；专家团可直接输入公司名称，完成后可基于报告追问。

研究任务默认最多 60 次逻辑模型调用，请求输出上限 4096 Token/次，30 分钟触发停止，模型 SDK 自动重试关闭；worker 没有输出也受计时保护。限制随本次任务保存，费用金额未知；已发出的请求即使停止仍可能计费。这不是总 Token 或实际账单上限，真实服务支持仍待验收。见[运行控制验收](docs/acceptance/M4-runtime-guards.md)。

**2026-10-20 完成度核对：** 模型配置/校验、五类市场、草稿导航、NeoData 受控检索、原生四团队及研究时限/请求限制均有实现及本机回归，已勾对应工程项。**智能问答首版仍未完成**：真实模型/NeoData、持久上下文、消息幂等、完整 Token/费用预算、逐事实证据、两类金融分析方法和固定题集尚未验收；当前只有 NeoData 有持久开关，不能说所有 Agent/团队已能启停。详见 [PRD](docs/PRD.md)、[AI Solution](docs/AI%20Solution.md) 和[本次完成度核对](docs/acceptance/AI-status-audit.md)。

## 使用 JupyterLab

运行一次 `python setup_env.py lab` 后，`python main.py` 会自动启动 Notebook 示例，无需 Docker 或额外参数；不想启动时加 `--no-lab`。

如果依赖装在其他 Python 环境中，指定其可执行文件：

```bash
python main.py --lab-demo --lab-python /path/to/python
```

打开网站后，进入“回测”，点击列表中的“代码查看”。在 Notebook 中选择单元格，按 `Shift + Enter` 运行，按 `Ctrl + S`（macOS 为 `⌘ + S`）保存。

Notebook 文件保存在 `.cache/lab-demo/`，重启后保留修改。示例使用合成价格数据，其输出与回测列表中的示例收益分别展示。

## 开发调试

日常使用统一运行 `python main.py` 即可。需要单独定位问题时，仍可分两个终端运行：

```bash
python server.py
```

```bash
npm --prefix agent start
```

不要在统一入口运行期间重复启动相同端口的服务。`python main.py --help` 可查看全部启动选项；统一入口仅监听本机，不用于公开部署。助手接口校验 `127.0.0.1`/`localhost`、实际端口与同源；不支持直接通过局域网地址或未配置的反向代理访问模型配置。

## 使用说明

- 行情需要联网获取，页面显示来源、抓取时间和数据状态；缓存报价的时间以页面标识为准。
- 基础行情来自腾讯财经、东方财富和新浪的公开网页接口。
- 标为“Demo”“演示”或“待接入”的内容不代表真实执行；目录可浏览不等于模型、工具或外部服务已通过连接与授权验证。
- 自选及部分界面设置保存在浏览器本地，清除网站数据会重置这些内容。
