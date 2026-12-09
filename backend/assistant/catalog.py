"""Controlled capability metadata. Catalog reads never import or run plugins."""

from __future__ import annotations

from copy import deepcopy
import json
import os
import re
import threading

from backend.assistant import skills as agent_skills
from backend.assistant import blueprints
from backend.paths import ROOT


MANIFEST = ROOT / "agent" / "catalog" / "manifest.json"
SETTINGS_FILE = ROOT / ".cache" / "agent_capabilities.json"
EXECUTORS = {"neodata", "method"}
KINDS = ("teams", "agents", "skills", "mcp", "tools")
STATUSES = {
    "unadapted": "待接入", "unconfigured": "未配置", "available": "可使用", "pending_review": "待审核",
    "disabled": "已停用", "incompatible": "不兼容", "error": "服务未连接", "in_team": "随专家团运行",
}
FULL_TEAM = "full-research"
ENTRY_ID = re.compile(r"[a-z][a-z0-9-]{0,63}")
DEFAULT_AGENT = "default-assistant"
# Analyst role -> TradingAgents analyst key. Other roles are fixed steps of the upstream graph.
ANALYSTS = {"ta-technical": "market", "ta-sentiment": "social", "ta-news": "news", "ta-fundamentals": "fundamentals"}
MARKET_TOOL = "market-snapshot"
IMPORTED_SOURCE = {"name": "用户导入的 Skill 包", "url": "", "version": "", "license": "以包内声明为准；仅在本机使用",
                   "note": "经本项目受控检查后保存于 .cache/skills/imported/；只使用 SKILL.md 等文本，脚本不保存、不执行。"}


class CatalogError(ValueError):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _read_manifest():
    data = json.loads(MANIFEST.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("version"), str):
        raise ValueError("Invalid catalog version")
    sources = data.get("sources")
    if not isinstance(sources, dict):
        raise ValueError("Invalid catalog sources")
    for source in sources.values():
        if not isinstance(source, dict) or any(not isinstance(source.get(k), str)
                                               for k in ("name", "url", "version", "license")):
            raise ValueError("Invalid catalog source")
    for kind in KINDS:
        entries = data.get(kind)
        if not isinstance(entries, list):
            raise ValueError("Invalid catalog kind")
        seen = set()
        for entry in entries:
            if not isinstance(entry, dict) or not isinstance(entry.get("id"), str):
                raise ValueError("Invalid catalog entry")
            if not ENTRY_ID.fullmatch(entry["id"]) or entry["id"] in seen \
                    or entry["id"].startswith(agent_skills.IMPORT_PREFIX):
                raise ValueError("Invalid or duplicate catalog ID")
            seen.add(entry["id"])
            if entry.get("sourceId") not in sources:
                raise ValueError("Unknown catalog source")
            for key in ("name", "summary", "description", "icon", "runMode"):
                if not isinstance(entry.get(key), str) or not entry[key]:
                    raise ValueError("Invalid catalog field")
            for key in ("inputs", "outputs", "dependencies", "limitations"):
                if not isinstance(entry.get(key), list) or not all(isinstance(v, str) for v in entry[key]):
                    raise ValueError("Invalid catalog detail")
            if "executor" in entry and (kind != "skills" or entry["executor"] not in EXECUTORS):
                raise ValueError("Unknown catalog executor")
    agents = {entry["id"] for entry in data["agents"]}
    teams = {entry["id"] for entry in data["teams"]}
    if DEFAULT_AGENT not in agents:
        raise ValueError("Missing default agent")
    for team in data["teams"]:
        members, children = team.get("memberIds", []), team.get("teamIds", [])
        if not isinstance(members, list) or not isinstance(children, list) or bool(members) == bool(children):
            raise ValueError("Invalid team composition")
        if any(not isinstance(v, str) or v not in agents for v in members):
            raise ValueError("Unknown team member")
        if any(not isinstance(v, str) or v not in teams or v == team["id"] for v in children):
            raise ValueError("Unknown nested team")
        if len(set(members)) != len(members) or len(set(children)) != len(children):
            raise ValueError("Duplicate team reference")
    # Presets can only reference leaf teams; arbitrary workflow graphs are not supported.
    leaves = {entry["id"] for entry in data["teams"] if entry.get("memberIds")}
    if any(child not in leaves for entry in data["teams"] for child in entry.get("teamIds", [])):
        raise ValueError("Nested team presets are not supported")
    return data


_DATA = None
_INDEX = {}
_LOCK = threading.Lock()


def _ensure_catalog():
    global _DATA, _INDEX
    if _DATA is not None:
        return
    with _LOCK:
        if _DATA is not None:
            return
        try:
            data = _read_manifest()
            index = {kind: {entry["id"]: entry for entry in data[kind]} for kind in KINDS}
        except (OSError, ValueError, TypeError, KeyError) as exc:
            raise CatalogError(503, "CATALOG_UNAVAILABLE", "能力目录暂不可用，基础问答仍可使用") from exc
        _INDEX, _DATA = index, data


def _imported_entry(record):
    approved = record.get("status") == "approved"
    return {
        "id": record["id"], "name": record.get("name") or record["id"], "icon": "upload", "sourceId": "imported",
        "runMode": "method", "executor": "method", "toggle": approved, "imported": True,
        "summary": (record.get("description") or "用户导入的研究方法")[:120],
        "description": record.get("description") or "用户导入的研究方法。",
        "useCases": [], "inputs": ["你的问题", "本次检索资料或你提供的材料"],
        "outputs": ["按该方法组织的分析回答"],
        "dependencies": ["AI 配置中的模型"],
        "limitations": ["只使用 SKILL.md 文本作为方法说明，不执行包内脚本、不联网、不读取凭证",
                        "来源未经本项目官方审核，请自行判断方法质量"],
        "importRecord": {key: record.get(key) for key in ("filename", "sha256", "importedAt", "approvedAt", "version",
                                                          "storedFiles", "skippedScripts", "ignoredFiles", "warnings",
                                                          "triggers", "status", "methodChars")},
    }


def _entries(kind):
    _ensure_catalog()
    entries = list(_DATA[kind])
    if kind == "skills":
        entries += [_imported_entry(record) for record in agent_skills.imported_skills()]
    return entries


def _directory_entries(kind):
    entries = _entries(kind)
    if kind == "teams":
        return [entry for entry in entries if entry.get("teamIds")]
    if kind == "agents":
        return [entry for entry in entries if entry.get("sourceId") != "tradingagents"]
    return entries


def _search_text(kind, entry):
    entries = [entry]
    if kind == "teams":
        entries += [_INDEX["teams"][key] for key in entry.get("teamIds", [])]
        entries += [_INDEX["agents"][key] for group in entries[:]
                    for key in group.get("memberIds", [])]
    return " ".join(value for item in entries for value in (
        [item["id"], item["name"], item["summary"], item["description"]]
        + item.get("aliases", [])
    )).casefold()


def enabled_settings():
    try:
        data = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    values = data.get("enabled") if isinstance(data, dict) else None
    return {k: v for k, v in values.items() if isinstance(k, str) and isinstance(v, bool)} \
        if isinstance(values, dict) else {}


def is_enabled(entry_id):
    """Adapted capabilities are on by default; only an explicit user switch disables them."""
    return enabled_settings().get(entry_id, True)


def enabled_analysts():
    """TradingAgents analyst keys the user has not switched off, in upstream order."""
    settings = enabled_settings()
    return [key for role, key in (("ta-technical", "market"), ("ta-sentiment", "social"), ("ta-news", "news"),
                                  ("ta-fundamentals", "fundamentals")) if settings.get(role, True)]


def set_enabled(kind, entry_id, enabled):
    entry = _entry(kind, entry_id)
    if not entry.get("toggle"):
        if entry.get("imported"):
            raise CatalogError(409, "PENDING_REVIEW", "该 Skill 尚未审核，请先查看检查结果并确认启用")
        raise CatalogError(409, "NOT_TOGGLEABLE", "该能力是流程必需部分或尚未适配，不能单独启用或停用")
    if not isinstance(enabled, bool):
        raise CatalogError(400, "INVALID_INPUT", "启用状态必须是开或关")
    with _LOCK:
        values = enabled_settings()
        if not enabled and entry_id in ANALYSTS and \
                not any(values.get(role, True) for role in ANALYSTS if role != entry_id):
            raise CatalogError(409, "LAST_ANALYST", "至少保留一位分析师，专家团才能运行")
        values[entry_id] = enabled
        _write_settings(values)


def set_enabled_value(entry_id, enabled):
    """Internal: record a switch for an approved import (True) or forget it (None)."""
    with _LOCK:
        values = enabled_settings()
        if enabled is None:
            values.pop(entry_id, None)
        else:
            values[entry_id] = bool(enabled)
        _write_settings(values)


def _write_settings(values):
    SETTINGS_FILE.parent.mkdir(exist_ok=True)
    temp = SETTINGS_FILE.with_suffix(".tmp")
    temp.write_text(json.dumps({"enabled": values}, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temp, SETTINGS_FILE)


def _check_kind(kind):
    if not isinstance(kind, str) or kind not in KINDS:
        raise CatalogError(400, "INVALID_INPUT", "能力分类不正确")


def _entry(kind, entry_id):
    _check_kind(kind)
    if not isinstance(entry_id, str) or not ENTRY_ID.fullmatch(entry_id):
        raise CatalogError(400, "INVALID_INPUT", "能力编号格式不正确")
    _ensure_catalog()
    item = _INDEX[kind].get(entry_id)
    if item is None and kind == "skills" and entry_id.startswith(agent_skills.IMPORT_PREFIX):
        record = next((r for r in agent_skills.imported_skills() if r["id"] == entry_id), None)
        item = _imported_entry(record) if record else None
    if item is None:
        raise CatalogError(404, "ENTRY_NOT_FOUND", "未找到该能力，请返回目录重新选择")
    return item


def _public_entry(kind, entry, configured, runtime_ready, skills_ready=None, research=None):
    item = deepcopy(entry)
    item.pop("adapter", None)
    item["kind"] = kind
    item["version"] = _DATA["version"]
    source_id = item.pop("sourceId")
    item["source"] = deepcopy(IMPORTED_SOURCE if source_id == "imported" else _DATA["sources"][source_id])
    item["modelPolicy"] = "共用 AI 配置中的模型；在对话中选择，不单独保存密钥。"
    item["permissions"] = ["只读研究", "无通用命令或文件权限", "不执行真实交易"]
    status, reason = "unadapted", "执行器或数据适配尚未接入，目前只能查看介绍。"
    enabled = is_enabled(entry["id"])
    if entry.get("toggle"):
        item.update(toggleable=True, enabled=enabled)
    if kind == "agents" and entry["id"] == DEFAULT_AGENT:
        if not configured:
            status, reason = "unconfigured", "请先在 AI 配置中保存模型与密钥。"
        elif not runtime_ready:
            status, reason = "error", "本机问答服务未连接，请通过 main.py 启动。"
        else:
            status, reason = "available", "问答服务已连接；可配合已启用的 Skills 与行情工具使用。模型连接可在 AI 配置中测试。"
    research = research or {}
    if entry.get("sourceId") == "tradingagents":
        if not research.get("ready"):
            reason = "TradingAgents 已随项目内置，研究环境尚未就绪：%s" % (research.get("reason") or "正在检查")
        elif kind == "teams" and entry["id"] == FULL_TEAM:
            if not enabled:
                status, reason = "disabled", "已停用；不能启动新的专家团研究。打开开关即可恢复。"
            elif configured:
                status, reason = "available", "已接入 TradingAgents 原生四团队流程；选用后输入股票代码或公司名称与日期，确认费用后运行。"
            else:
                status, reason = "unconfigured", "研究环境已就绪，请先在 AI 配置中保存模型与密钥。"
        elif entry["id"] in ANALYSTS and not enabled:
            status, reason = "disabled", "已停用；专家团运行时跳过该分析师，后续团队只使用其余分析师的报告。"
        elif entry["id"] in ANALYSTS:
            status, reason = "in_team", "已接入；随“TradingAgents”运行，可单独停用（至少保留一位分析师）。"
        elif kind == "agents":
            status, reason = "in_team", "已接入；这是四团队流程的必需步骤，随“TradingAgents”运行，不能单独停用。"
        else:
            status, reason = "in_team", "已接入；作为 TradingAgents 的组成部分运行。"
    if entry.get("executor") == "neodata":
        item["permissions"] = ["只读查询 NeoData 金融数据", "不执行原包脚本或安装依赖", "不读取其他软件的凭证", "不执行真实交易"]
        if not enabled:
            status, reason = "disabled", "已停用；新问题不会使用它。打开开关即可恢复。"
        elif not (skills_ready or {}).get(entry["id"]):
            status, reason = "unconfigured", "已启用，但还没有有效的 NeoData 凭证；填写后即可在对话中使用。"
        else:
            status, reason = "available", "已启用；发送问题时先查询 NeoData，再交给模型整理。数据仍需核对。"
    elif entry.get("executor") == "method":
        item["permissions"] = ["只作为研究方法说明加入提示词", "不执行脚本、不安装依赖、不联网", "不读写文件或读取凭证", "不执行真实交易"]
        method = agent_skills.builtin_method(entry["id"])
        item["triggers"] = (method or {}).get("triggers") or (entry.get("importRecord") or {}).get("triggers") or []
        if method:
            item["methodVersion"] = method.get("version") or ""
        if entry.get("imported") and not entry.get("toggle"):
            status, reason = "pending_review", "已导入并完成安全检查，尚未启用。请查看检查结果后确认启用。"
        elif not enabled:
            status, reason = "disabled", "已停用；不会出现在输入框上方，也不会被自动选用。"
        else:
            data = (skills_ready or {}).get("neodata-financial-search")
            status, reason = "available", "已启用；可在输入框上方选用，问题含相关关键词时自动选中。" + (
                "NeoData 有效时会先检索资料再按方法分析。" if data else "当前没有可用的 NeoData 凭证，只能基于你提供的材料，资料缺失时不会补造数值。")
    elif kind == "skills":
        reason = "已核查官方来源，方法适配与工具依赖尚未完成；未安装、未启用。"
    elif kind == "mcp":
        reason = "尚未连接；不会读取或发送真实邮件。"
    elif kind == "tools" and entry.get("implemented"):
        disclosure = entry["id"] in ("company-facts", "search-documents")
        item["permissions"] = ["只读东方财富公司公开财务/公告资讯" if disclosure else "只读本机行情缓存（腾讯财经公开行情）",
                               "不下单、不访问账户", "不读取凭证或其他文件"]
        reason = "已启用；普通问答涉及相关 A 股公司时自动检索，返回来源、时间及资料缺口。" if disclosure else "已启用；默认助手回答涉及 A 股个股的问题时自动附上行情快照。"
        status, reason = ("available", reason) if enabled else ("disabled", "已停用；新问题不会使用该数据工具。")
    item.update(status=status, statusLabel=STATUSES[status], statusReason=reason,
                available=status == "available", selectable=status == "available")
    if kind == "agents":
        item["teamIds"] = [team["id"] for team in _DATA["teams"] if entry["id"] in team.get("memberIds", [])]
        if source_id == "tradingagents":
            item["executorTeamId"] = FULL_TEAM
    if kind == "teams":
        item["memberIds"] = list(entry.get("memberIds", [
            member for team_id in entry.get("teamIds", []) for member in _INDEX["teams"][team_id]["memberIds"]
        ]))
    return item


def list_catalog(kind="teams", query="", status="", *, configured=False, runtime_ready=False, skills_ready=None,
                 research=None):
    _check_kind(kind)
    if not isinstance(query, str) or len(query) > 100:
        raise CatalogError(400, "INVALID_INPUT", "搜索内容最多 100 个字符")
    if not isinstance(status, str) or (status and status not in STATUSES):
        raise CatalogError(400, "INVALID_INPUT", "能力状态不正确")
    _ensure_catalog()
    needle = query.strip().casefold()
    entries = [_public_entry(kind, entry, configured, runtime_ready, skills_ready, research) for entry in _directory_entries(kind)]
    filtered = [entry for entry in entries if (not status or entry["status"] == status)
                and (not needle or needle in _search_text(kind, entry)
                     or needle in entry["source"]["name"].casefold())]
    counts = {key: len(_directory_entries(key)) for key in KINDS}
    result = {"version": _DATA["version"], "kind": kind, "items": filtered, "total": len(filtered), "counts": counts}
    if kind == "teams":
        standalone = [_public_entry("agents", item, configured, runtime_ready, skills_ready, research)
                      for item in _directory_entries("agents")]
        result["standaloneAgents"] = [item for item in standalone
            if (not status or item["status"] == status) and (not needle or needle in _search_text("agents", item)
                                                           or needle in item["source"]["name"].casefold())]
    if kind == "agents":
        result["defaultAgent"] = _public_entry("agents", _INDEX["agents"][DEFAULT_AGENT], configured, runtime_ready,
                                               skills_ready, research)
    return result


def get_entry(kind, entry_id, *, configured=False, runtime_ready=False, skills_ready=None, research=None):
    entry = _entry(kind, entry_id)
    item = _public_entry(kind, entry, configured, runtime_ready, skills_ready, research)
    item["members"] = [_public_entry("agents", _INDEX["agents"][member], configured, runtime_ready, research=research)
                       for member in item.get("memberIds", [])]
    item["teams"] = [_public_entry("teams", _INDEX["teams"][team], configured, runtime_ready, research=research)
                     for team in item.get("teamIds", [])]
    if kind == "agents":
        item["blueprint"] = blueprints.build(entry, _DATA["teams"], _DATA["tools"], _DATA["skills"])
    return item


def match_entries(text):
    """Catalog entries (skills/tools/teams/agents with switches) whose name appears in a configuration request."""
    _ensure_catalog()
    needle = re.sub(r"\s+", "", text).casefold()
    found = []
    for kind in ("skills", "tools", "teams", "agents"):
        for entry in _entries(kind):
            names = {entry["name"], entry["id"]} | set(entry.get("aliases") or [])
            if any(re.sub(r"\s+", "", name).casefold() in needle for name in names if len(name) >= 2):
                found.append((kind, entry))
    return found


def validate_selection(payload):
    """Reject unimplemented/unknown execution scopes before any model call."""
    kind, entry_id = payload.get("executorType"), payload.get("executorId")
    if "executorType" not in payload and "executorId" not in payload:
        kind, entry_id = "agent", DEFAULT_AGENT
    if not isinstance(kind, str) or kind not in ("agent", "team") or not isinstance(entry_id, str):
        raise CatalogError(400, "INVALID_REQUEST", "请同时指定有效的执行者类型和编号")
    # Optional catalog metadata must not take the built-in no-tools assistant down.
    is_default = kind == "agent" and entry_id == DEFAULT_AGENT
    if not is_default:
        try:
            _entry("agents" if kind == "agent" else "teams", entry_id)
        except CatalogError as exc:
            if exc.status == 503:
                raise
            raise CatalogError(400, "INVALID_EXECUTOR", "所选执行者未登记，请返回能力市场重新选择") from exc
    harness, mode = payload.get("harnessId", "pi"), payload.get("mode", "general")
    if not isinstance(harness, str) or harness not in ("pi", "tradingagents"):
        raise CatalogError(400, "INVALID_REQUEST", "研究流程不正确")
    if not isinstance(mode, str) or mode not in ("general", "deep_research"):
        raise CatalogError(400, "INVALID_REQUEST", "研究模式不正确")
    skills, legacy = payload.get("skillIds", []), payload.get("capabilities", [])
    if not isinstance(skills, list) or len(skills) > 16 or not all(isinstance(v, str) for v in skills):
        raise CatalogError(400, "INVALID_REQUEST", "技能选择格式不正确")
    if len(set(skills)) != len(skills):
        raise CatalogError(400, "INVALID_REQUEST", "技能选择不能重复")
    if not isinstance(legacy, list) or len(legacy) > 16:
        raise CatalogError(400, "INVALID_REQUEST", "能力选择格式不正确")
    for capability in legacy:
        if (not isinstance(capability, dict) or set(capability) != {"kind", "id"}
                or capability.get("kind") not in ("skill", "tool", "plugin")
                or not isinstance(capability.get("id"), str)):
            raise CatalogError(400, "INVALID_REQUEST", "能力选择格式不正确")
    pending = False
    for skill_id in skills:
        try:
            entry = _entry("skills", skill_id)
        except CatalogError as exc:
            if exc.status == 503:
                raise
            raise CatalogError(400, "INVALID_CAPABILITY", "所选技能未登记，请返回能力市场重新选择") from exc
        if not entry.get("executor"):
            pending = True
        elif entry.get("imported") and not entry.get("toggle"):
            raise CatalogError(409, "SKILL_PENDING_REVIEW", "所选 Skill 尚未审核启用；未调用模型")
        elif not is_enabled(skill_id):
            raise CatalogError(409, "SKILL_DISABLED", "所选 Skill 已在能力市场停用；未调用模型")
    if not is_default or harness != "pi" or mode != "general" or pending or legacy:
        raise CatalogError(501, "MODE_NOT_CONNECTED",
                           "所选成员、团队或研究能力不能通过普通问答运行；专家团请使用研究任务。未调用模型，也未改用基础问答")
    return {"executorType": kind, "executorId": entry_id, "skillIds": list(skills)}


def skill_executor(skill_id):
    try:
        return _entry("skills", skill_id).get("executor")
    except CatalogError:
        return None
