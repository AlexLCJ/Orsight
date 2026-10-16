# TradingAssistant

<img src="assets/brand/tradingassistant-logo.png" alt="TradingAssistant 产品 Logo" width="160">

面向 A 股个人投资者的 AI 投研与策略研究 Web 工作台，将行情、自选、选股、策略和回测放在同一个界面中。

你可以从行情看板发现研究对象，在投研智能助手中提出问题，再通过 Notebook 查看策略的 Python 代码和运行输出。回测既能直接运行，也能打开代码逐步检查和修改。

## 功能

- **行情看板**：查看指数、市场涨跌分布和沪深京股票报价。
- **个股与自选**：搜索股票、管理自选，查看个股报价及日、周、月和近期分钟 K 线。
- **策略工作台**：浏览选股条件、策略模板、回测报告、模拟账户和因子研究页面。
- **投研智能助手**：集中提供投研对话、历史会话、模型配置和插件入口。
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

投研智能助手服务可运行不代表真实证据研究、TradingAgents 深度插件和助手自动回测已经接入；未完成能力仍以页面提示和 [PRD](docs/PRD.md) 为准。

## 使用 JupyterLab

在所用 Python 环境中安装依赖并启动 Notebook 示例：

```bash
python -m pip install jupyterlab ipykernel
python main.py --lab-demo
```

如果依赖安装在另一个 Python 环境中，指定其可执行文件：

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

不要在统一入口运行期间重复启动相同端口的服务。`python main.py --help` 可查看全部启动选项；统一入口仅监听本机，不用于公开部署。

## 使用说明

- 行情需要联网获取，页面显示来源、抓取时间和数据状态；缓存报价的时间以页面标识为准。
- 基础行情来自腾讯财经、东方财富和新浪的公开网页接口。
- 标为“Demo”或“演示”的页面内容用于体验交互；AI 配置和插件入口的可用性以页面提示为准。
- 自选及部分界面设置保存在浏览器本地，清除网站数据会重置这些内容。
