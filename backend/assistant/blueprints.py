"""Read the installed Agent definitions for the visual inspector; never import or execute them."""

from __future__ import annotations

import ast
from copy import deepcopy
from functools import lru_cache
import re

from backend.paths import ROOT

VENDOR = "vendor/TradingAgents/"
TOOL_NAMES = {
    "get_news": "公司新闻", "get_global_news": "全球与宏观新闻", "get_macro_indicators": "宏观指标",
    "get_prediction_markets": "预测市场", "get_fundamentals": "公司基本面", "get_balance_sheet": "资产负债表",
    "get_cashflow": "现金流量表", "get_income_statement": "利润表", "get_insider_transactions": "内部人士交易",
    "get_stock_data": "价格与成交量", "get_indicators": "技术指标", "get_verified_market_snapshot": "行情核验快照",
    "fetch_stocktwits_messages": "StockTwits 讨论", "fetch_reddit_posts": "Reddit 讨论",
}
REPORT_KEYS = {"ta-news": "news_report", "ta-fundamentals": "fundamentals_report",
               "ta-technical": "market_report", "ta-sentiment": "sentiment_report"}


@lru_cache(maxsize=32)
def _tree(path):
    return ast.parse((ROOT / path).read_text(encoding="utf-8"))


def _template(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return "".join(_template(part) if isinstance(part, ast.Constant) else "{" + ast.unparse(part.value) + "}"
                       for part in node.values)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        return _template(node.left) + _template(node.right)
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "get_language_instruction":
        return ""
    if isinstance(node, ast.Name) and node.id == "NO_EXTERNAL_TOOLS":
        tree = _tree(VENDOR + "tradingagents/agents/structured.py")
        value = next(n.value for n in tree.body if isinstance(n, ast.Assign)
                     and any(isinstance(t, ast.Name) and t.id == node.id for t in n.targets))
        return ast.literal_eval(value)
    return "{" + ast.unparse(node) + "}"


def _block(key, name, kind, summary, text, source):
    return {"id": key, "name": name, "kind": kind, "summary": summary, "text": text,
            "variables": list(dict.fromkeys(re.findall(r"\{([^{}]+)\}", text))), "source": source}


def _function(path, name):
    return next(n for n in _tree(path).body if isinstance(n, ast.FunctionDef) and n.name == name)


def _tool(path, name):
    node = _function(path, name)
    parameters = []
    for arg in node.args.args + node.args.kwonlyargs:
        annotation = ast.unparse(arg.annotation) if arg.annotation else "Any"
        injected = re.search(r"InjectedState\(['\"]([^'\"]+)", annotation)
        parameters.append({"name": arg.arg, "injected": bool(injected),
                           "from": injected.group(1) if injected else "",
                           "type": annotation.removeprefix("Annotated[").split(",")[0]})
    return {"id": name, "name": TOOL_NAMES.get(name, name), "description": ast.get_docstring(node) or "",
            "parameters": parameters, "source": path + ":" + str(node.lineno)}


def _language():
    path = VENDOR + "tradingagents/agents/context.py"
    node = _function(path, "get_language_instruction")
    value = next(n.value for n in ast.walk(node) if isinstance(n, ast.Return) and isinstance(n.value, ast.JoinedStr))
    return _block("language", "输出语言", "FORMAT", "研究任务使用中文，结构化标记保持英文",
                  _template(value).replace("{lang}", "Chinese"), path + ":" + str(node.lineno))


def _default(tools, skills):
    path = "backend/server.py"
    system = next(n for n in _tree(path).body if isinstance(n, ast.Assign)
                  and any(isinstance(t, ast.Name) and t.id == "AGENT_SYSTEM_PROMPT" for t in n.targets))
    blocks = [_block("system", "系统角色", "SYSTEM", "投研助手职责与回答规则", ast.literal_eval(system.value),
                     path + ":" + str(system.lineno))]
    path = "backend/assistant/skills.py"
    build = _function(path, "build_prompt")
    templates = [n.left.value for n in ast.walk(build) if isinstance(n, ast.BinOp)
                 and isinstance(n.op, ast.Mod) and isinstance(n.left, ast.Constant)]
    for key, name, kind, token, variables in (
        ("methods", "研究方法", "SKILL", "METHOD_BEGIN", ["name", "version", "origin", "body"]),
        ("data", "检索资料", "DATA", "DATA_BEGIN", ["label", "retrievedAt", "text"]),
        ("question", "用户问题", "USER", "用户问题", ["question"]),
    ):
        raw = next(t for t in templates if token in t)
        for variable in variables:
            raw = raw.replace("%s", "{" + variable + "}", 1)
        blocks.append(_block(key, name, kind, "按本轮选择与检索结果组装", raw, path + ":" + str(build.lineno)))
    blocks.insert(2, _block("context", "附加研究材料", "CONTEXT", "会话附带的报告或回测上下文（可选）",
                            "{context_block}", path + ":" + str(build.lineno)))
    dependencies = [{"id": t["id"], "name": t["name"], "description": t["summary"],
                     "parameters": [], "condition": "已启用且问题涉及对应数据", "source": "agent/catalog/manifest.json"}
                    for t in tools if t.get("implemented")]
    for skill in skills:
        if skill.get("executor") == "neodata":
            dependencies.append({"id": skill["id"], "name": "NeoData 金融搜索", "description": skill["summary"],
                "condition": "已启用且已配置凭证，本轮未取消", "source": "backend/data/neodata.py",
                "parameters": [{"name": "question", "type": "str", "injected": True, "from": "question"}]})
    return {"group": "default", "mode": "prefetch", "reportKey": "Markdown 回答", "source": "backend/assistant/skills.py",
            "blocks": blocks, "tools": dependencies}


def build(entry, teams, tools, skills):
    """Only attach full prompt templates to a canonical Agent detail response."""
    if entry["id"] == "default-assistant":
        return _default(tools, skills)
    path = VENDOR + entry["sourcePath"]
    tree = _tree(path)
    source = path
    assignments = {target.id: node.value for node in ast.walk(tree) if isinstance(node, ast.Assign)
                   for target in node.targets if isinstance(target, ast.Name) and target.id in ("system_message", "prompt")}
    declaration = next((n.value for n in tree.body if isinstance(n, ast.Assign)
                        and any(isinstance(t, ast.Name) and t.id == "TOOLS" for t in n.targets)), None)
    tool_path = VENDOR + "tradingagents/agents/tools.py"
    tool_defs = [_tool(tool_path, n.id) for n in declaration.elts] if declaration else []
    blocks = []
    if "system_message" in assignments:
        system = next(n for n in ast.walk(tree) if isinstance(n, ast.Tuple) and len(n.elts) == 2
                      and isinstance(n.elts[0], ast.Constant) and n.elts[0].value == "system")
        raw = _template(system.elts[1])
        boundary = raw.find(" You have access")
        if boundary < 0:
            boundary = raw.index(" Today's date")
        task = assignments["system_message"]
        if isinstance(task, ast.Call):
            helper = _function(path, "_build_system_message")
            task = next(n.value for n in ast.walk(helper) if isinstance(n, ast.Return))
        blocks = [
            _block("identity", "角色与协作", "SYSTEM", "当前分析师的职责与协作约定", raw[:boundary], source),
            _block("context", "日期与研究上下文" if entry["id"] == "ta-sentiment" else "工具与上下文", "CONTEXT",
                   "运行时注入的研究日期、证券身份与可用接口", raw[boundary:].replace("\n{system_message}", ""), source),
            _block("task", "研究任务", "TASK", "证据要求、分析步骤与报告格式", _template(task), source),
            _language(),
            _block("history", "对话与工具结果", "MESSAGES", "本轮消息上下文", "{messages}", source),
        ]
    elif "prompt" in assignments:
        blocks = [_block("task", "角色与研究任务", "PROMPT", entry["summary"], _template(assignments["prompt"]), source), _language()]
    else:
        for node in ast.walk(tree):
            if not isinstance(node, ast.Dict):
                continue
            fields = {k.value: v for k, v in zip(node.keys, node.values) if isinstance(k, ast.Constant)}
            role = fields.get("role")
            if isinstance(role, ast.Constant) and role.value in ("system", "user") and "content" in fields:
                blocks.append(_block(role.value, "系统角色" if role.value == "system" else "研究上下文与输出",
                                     role.value.upper(), entry["summary"], _template(fields["content"]), source))
        blocks.append(_language())
    if entry["id"] == "ta-sentiment":
        tool_defs = [_tool(tool_path, "get_news")]
        for name, vendor in (("fetch_stocktwits_messages", "stocktwits"), ("fetch_reddit_posts", "reddit")):
            tool_defs.append(_tool(VENDOR + "tradingagents/dataflows/vendors/" + vendor + ".py", name))
        # These functions are called by the node, with arguments prepared by the workflow, not the LLM.
        for tool in tool_defs:
            for parameter in tool["parameters"]:
                parameter.update(injected=True, **{"from": parameter["from"] or "prefetch"})
    # Read the actual state writes instead of displaying the catalog's prose as a state key.
    writes = [key.value for node in ast.walk(tree) if isinstance(node, ast.Return) and isinstance(node.value, ast.Dict)
              for key in node.value.keys if isinstance(key, ast.Constant) and isinstance(key.value, str)]
    report = next((key for key in ("final_trade_decision", "trader_investment_plan", "investment_plan",
                                   "investment_debate_state", "risk_debate_state") if key in writes), "")
    return deepcopy({"group": next(t["id"] for t in teams if entry["id"] in t.get("memberIds", [])),
                     "mode": "prefetch" if entry["id"] == "ta-sentiment" else "tool-loop" if tool_defs else "report",
                     "reportKey": REPORT_KEYS.get(entry["id"], report), "source": source,
                     "blocks": blocks, "tools": tool_defs})
