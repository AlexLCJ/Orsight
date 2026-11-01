"""A-share strategy drafts that can be confirmed into an existing real backtest.

The assistant proposes a structured draft (never a free-text claim that a backtest
already ran). A draft is persisted under ``.cache/strategy_drafts`` together with its
version, the parameters it was built from, the session that owns it and the backtest
job created by a confirmed version. Only the closed ``ma_cross_v1`` schema is
accepted; every parameter is validated by ``backtest_engine.normalize_params()``
before a job may be created.

Design rules
------------
* A draft is data, not code: no Python execution and no second task system. The
  confirmed version calls the same ``backtest_jobs.Store`` as the manual backtest page.
* A version is identified by its parameter digest. Changing any parameter bumps the
  version and invalidates an earlier confirmation; confirming again creates a new job.
* A rule the data contract does not support (PE, MACD, stop profit, multi-symbol...)
  is reported as unsupported. It is never silently replaced by default MA periods.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import secrets
import threading
from pathlib import Path

from backend.backtest import engine as backtest_engine
from backend.data import benchmarks

SCHEMA_VERSION = 1
DRAFT_ID = re.compile(r"^sd_[0-9a-f]{12}$")
CONFIRMATION_ID = re.compile(r"^cf_[0-9a-f]{12}$")
SESSION_ID = re.compile(r"^[\w-]{1,64}$")
MAX_MESSAGE = 1000
MAX_DRAFTS_PER_SESSION = 50
MAX_DRAFTS_LISTED = 100

SUPPORTED_SCOPE = ("单只 A 股、日线、均线交叉（ma_cross_v1）：收盘确认 MA 快/慢线交叉，"
                   "下一交易日开盘成交，整手全仓，不做空")

REQUIRED_FIELDS = ("code", "start", "end", "fast", "slow")
FIELD_LABELS = {
    "code": "股票代码", "start": "开始日期", "end": "结束日期",
    "fast": "快线周期", "slow": "慢线周期", "capital": "初始资金",
    "commissionBps": "佣金", "stampDutyBps": "印花税", "slippageBps": "滑点",
    "benchmark": "指数基准",
}
DEFAULT_PARAMS = {"capital": 1000000, "commissionBps": 3, "stampDutyBps": 5, "slippageBps": 2}
DEFAULT_LABELS = {key: FIELD_LABELS[key] for key in DEFAULT_PARAMS}
PARAM_KEYS = tuple(key for key in backtest_engine.ALLOWED_PARAMS
                   if key not in ("clientRequestId", "strategy"))
SOURCE_KEYS = {"kind", "strategyId", "strategyVersion", "strategyName", "sessionId"}

# Rules that exist in the Demo strategy pages but are outside the v1 data contract.
# Matching text is reported instead of being dropped, so the user is not shown a
# backtest of a different rule under the original name.
UNSUPPORTED_RULES = (
    (re.compile(r"MACD", re.I), "MACD 指标"),
    (re.compile(r"RSI", re.I), "RSI 指标"),
    (re.compile(r"KDJ", re.I), "KDJ 指标"),
    (re.compile(r"BOLL|布林", re.I), "布林带指标"),
    (re.compile(r"(?<![A-Za-z])(?:PE|PB|ROE|EPS)(?![A-Za-z])", re.I), "估值/财务指标（PE/PB/ROE/EPS）"),
    (re.compile(r"市盈率|市净率|净资产收益率|每股收益|净利润|营收"), "估值/财务指标"),
    (re.compile(r"市值|流通股本|换手率|成交额"), "市值/换手率等字段"),
    (re.compile(r"成交量|放量|缩量|量比|均量"), "成交量条件"),
    (re.compile(r"止盈|止损|移动止盈|回撤止盈"), "止盈止损规则"),
    (re.compile(r"仓位|加仓|减仓|分批|网格|定投"), "仓位/网格规则"),
    (re.compile(r"北向|融资融券|龙虎榜|主力资金|资金流"), "资金面数据"),
    (re.compile(r"选股|轮动|多只|股票池|全市场|行业成分|板块"), "选股/多标的规则"),
    (re.compile(r"ETF|港股|美股|期货|可转债|基金"), "其他市场或标的"),
    (re.compile(r"中证500|中证1000|上证指数|创业板指|上证50|科创50"), "其他指数基准（当前仅沪深300）"),
    (re.compile(r"分钟|日内|盘口|逐笔|涨停|跌停|停牌|T\+0", re.I), "更高频数据或成交约束"),
    (re.compile(r"分红|除权除息"), "分红除权事件"),
)

_STRATEGY_REQUEST = re.compile(r"回测|均线|\bMA\s*\d|策略|验证|跑(?:一下|个)|试(?:一下|试)", re.I)
_STRATEGY_ACTION = re.compile(r"回测|验证|跑(?:一下|个)|试(?:一下|试)?|测试", re.I)
_DEFINITION_QUESTION = re.compile(r"是什么|什么意思|有什么区别|怎么理解|如何理解|为什么叫|原理|怎么用")
_RESULT_QUESTION = re.compile(r"这次|这笔|该次|刚才|上面|这只|回测结果|为什么.*(?:亏|赚|收益|回撤|赔)|"
                              r"(?:亏|赚|收益|回撤|赔).*为什么|解释.*(?:结果|亏损|收益)|结果.*(?:解释|原因)")
_DATE = re.compile(r"(?<!\d)(?:(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})|(\d{4})年(\d{1,2})月(\d{1,2})日)(?!\d)")
_YEAR_RANGE = re.compile(r"(?<!\d)(\d{4})\s*(?:年)?\s*(?:到|至|~|～|—|-)\s*(\d{4})(?!\d)")
_CODE = re.compile(r"(?<!\d)(?:SH|SZ|BJ)?\s*(\d{6})(?!\d)", re.I)
_PERIOD_PATTERNS = (
    re.compile(r"MA\s*(\d{1,3})\s*[/、,和]\s*(?:MA)?\s*(\d{1,3})", re.I),
    re.compile(r"(\d{1,3})\s*日(?:均线)?\s*[/、,和]\s*(\d{1,3})\s*日(?:均线)?"),
    re.compile(r"(\d{1,3})\s*日均线[^。；;]{0,24}?(\d{1,3})\s*日均线"),
    re.compile(r"快线\s*(\d{1,3})[^。；;]{0,12}?慢线\s*(\d{1,3})"),
    re.compile(r"慢线\s*(\d{1,3})[^。；;]{0,12}?快线\s*(\d{1,3})"),
)


class DraftError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def now_iso():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def parse_message(message):
    """Extract the supported parameters and unsupported rule names from one message."""
    text = str(message or "")[:MAX_MESSAGE]
    params, unsupported = {}, []
    code = _CODE.search(text)
    if code:
        params["code"] = code.group(1)
    dates = []
    for match in _DATE.finditer(text):
        parts = [part for part in match.groups() if part]
        try:
            dates.append(dt.date(int(parts[0]), int(parts[1]), int(parts[2])).isoformat())
        except (TypeError, ValueError):
            continue
    if len(dates) < 2:
        years = _YEAR_RANGE.search(text)
        if years and not dates:
            dates = ["%s-01-01" % years.group(1), "%s-12-31" % years.group(2)]
    if dates:
        params["start"] = dates[0]
        if len(dates) > 1:
            params["end"] = dates[1]
    periods = None
    for pattern in _PERIOD_PATTERNS:
        match = pattern.search(text)
        if match:
            periods = (int(match.group(1)), int(match.group(2)))
            break
    if periods:
        params["fast"], params["slow"] = periods
    if re.search(r"沪深\s*300|CSI\s*300", text, re.I):
        params["benchmark"] = "csi300"
    for pattern, label in UNSUPPORTED_RULES:
        if pattern.search(text):
            unsupported.append(label)
    return {"params": params, "unsupported": unsupported}


def is_strategy_request(message):
    """True when a chat message asks to backtest a rule (not a definition/result question)."""
    text = str(message or "")[:MAX_MESSAGE]
    if not text or not _STRATEGY_REQUEST.search(text) or not _STRATEGY_ACTION.search(text):
        return False
    if _DEFINITION_QUESTION.search(text) and not re.search(r"回测.*(?:一下|帮我|用)|我的.*回测", text):
        return False
    if is_result_question(text) and not re.search(r"改成|换成|改为|用.*(?:MA|均线)|MA\s*\d|\d+\s*日", text, re.I):
        return False
    return True


def is_result_question(message):
    """True for follow-up questions that likely refer to the last backtest result."""
    return bool(_RESULT_QUESTION.search(str(message or "")[:MAX_MESSAGE]))


def _clean_partial(raw):
    """Accept form values from the browser; unknown fields still fail closed."""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise DraftError(400, "INVALID_INPUT", "参数需为对象")
    cleaned = {}
    for key, value in raw.items():
        if key not in PARAM_KEYS:
            raise DraftError(400, "UNSUPPORTED_FIELD",
                             "策略草案不支持字段「%s」；可修改 %s" % (key, "、".join(FIELD_LABELS.values())))
        if value is None or value == "":
            # An empty benchmark explicitly means "no index", so it must clear a
            # previous selection instead of being ignored during a merge.
            if key == "benchmark":
                cleaned[key] = ""
            continue
        if key in ("start", "end", "code", "benchmark"):
            cleaned[key] = str(value).strip()[:40]
        else:
            try:
                number = float(value)
            except (TypeError, ValueError):
                raise DraftError(400, "INVALID_INPUT", "%s 必须是数字" % FIELD_LABELS[key]) from None
            cleaned[key] = int(number) if number == int(number) else number
    return cleaned


def _clean_source(raw):
    if raw is None:
        return {"kind": "chat"}
    if not isinstance(raw, dict):
        raise DraftError(400, "INVALID_INPUT", "草案来源格式不正确")
    unknown = sorted(set(raw) - SOURCE_KEYS)
    if unknown:
        raise DraftError(400, "UNSUPPORTED_FIELD", "草案来源包含不支持的字段：%s" % "、".join(unknown))
    source = {"kind": str(raw.get("kind") or "chat")[:20]}
    for key in ("strategyId", "strategyVersion", "strategyName", "sessionId"):
        value = raw.get(key)
        if isinstance(value, str) and value.strip():
            source[key] = value.strip()[:120]
    if source["kind"] not in ("chat", "strategy"):
        raise DraftError(400, "INVALID_INPUT", "草案来源不正确")
    return source


def _signature(params):
    return backtest_engine.digest({key: params[key] for key in sorted(params)})


def _benchmark_name(params):
    benchmark_id = params.get("benchmark")
    if not benchmark_id:
        return ""
    try:
        return benchmarks.get(benchmark_id)["name"]
    except benchmarks.BenchmarkError:
        return str(benchmark_id)


def _benchmark_public(params):
    benchmark_id = params.get("benchmark")
    if not benchmark_id:
        return None
    try:
        option = benchmarks.get(benchmark_id)
    except benchmarks.BenchmarkError:
        return None
    return {"id": option["id"], "name": option["name"], "adjustment": option["adjustment"],
            "note": option["note"]}


def _summary_text(params, status, missing, unsupported, issues, defaults):
    if unsupported:
        return ("当前真实回测只支持%s。你的描述里有 %s 不在这个范围；我没有把它改成默认均线，"
                "也没有创建回测。可以改用单个 MA 快/慢线的交叉规则再试。") % (
            SUPPORTED_SCOPE, "、".join(unsupported))
    labels = "、".join(FIELD_LABELS[field] for field in missing)
    parts = []
    if params.get("code"):
        parts.append("标的 %s" % params["code"])
    if params.get("start") or params.get("end"):
        parts.append("区间 %s ~ %s" % (params.get("start") or "待补", params.get("end") or "待补"))
    if params.get("fast") and params.get("slow"):
        parts.append("MA%s/%s 交叉" % (params["fast"], params["slow"]))
    if params.get("benchmark"):
        parts.append("对比基准 %s" % _benchmark_name(params))
    head = "，".join(parts)
    if status == "unsupported":
        return "当前真实回测不支持这条规则；没有创建任务。"
    if status == "invalid":
        return ("草案参数还需要调整：%s。修改前不会创建回测任务。") % "；".join(issues)
    if status == "collecting":
        return ("我先整理出可编辑的策略草案%s。还缺：%s。可以直接在卡片里填写，或继续用一句话补充；"
                "补齐后我再创建真实回测。") % (("（" + head + "）") if head else "", labels)
    if status == "confirmed":
        return "已确认这一版本，并用既有真实回测服务创建任务%s。任务进度与结果会回到这张卡。" % head
    note = ""
    if defaults:
        note = "未指定的%s已用可修改的默认值。" % "、".join(DEFAULT_LABELS[key] for key in defaults if key in DEFAULT_LABELS)
    return ("已生成可编辑策略草案：%s。确认后才会创建真实回测任务；参数或费用改动后需要重新确认。%s") % (head, note)


def public_draft(draft):
    """Browser-facing shape; no credentials and no internal filesystem paths."""
    status = draft.get("status") or "collecting"
    return {
        "draftId": draft["draftId"], "sessionId": draft.get("sessionId"),
        "schemaVersion": SCHEMA_VERSION, "status": status,
        "version": draft.get("version", 1),
        "params": dict(draft.get("params") or {}),
        "paramsDigest": draft.get("paramsDigest"),
        "missing": list(draft.get("missing") or []),
        "missingLabels": [FIELD_LABELS.get(field, field) for field in (draft.get("missing") or [])],
        "unsupported": list(draft.get("unsupported") or []),
        "issues": list(draft.get("issues") or []),
        "defaults": [key for key in (draft.get("defaults") or []) if key in DEFAULT_LABELS],
        "defaultLabels": [DEFAULT_LABELS[key] for key in (draft.get("defaults") or []) if key in DEFAULT_LABELS],
        "rule": {"id": backtest_engine.ENGINE, "name": backtest_engine.STRATEGY_CONTRACT["name"],
                 "scope": SUPPORTED_SCOPE},
        "benchmark": _benchmark_public(draft.get("params") or {}),
        "benchmarkOptions": benchmarks.options(),
        "question": draft.get("question") or "",
        "source": dict(draft.get("source") or {"kind": "chat"}),
        "jobId": draft.get("jobId"),
        "jobVersion": draft.get("jobVersion"),
        "confirmation": draft.get("confirmation"),
        "createdAt": draft.get("createdAt"), "updatedAt": draft.get("updatedAt"),
        "canConfirm": status == "ready",
        "message": draft.get("message") or "",
    }


class DraftStore:
    """Filesystem store under .cache/strategy_drafts/<draftId>.json."""

    def __init__(self, root, now=now_iso):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.now = now
        self._lock = threading.Lock()

    # -- storage --------------------------------------------------------------------------
    def _path(self, draft_id):
        if not isinstance(draft_id, str) or not DRAFT_ID.fullmatch(draft_id):
            raise DraftError(400, "INVALID_INPUT", "策略草案编号不正确")
        return self.root / (draft_id + ".json")

    def _load(self, draft_id):
        try:
            data = json.loads(self._path(draft_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(data, dict) or data.get("draftId") != draft_id:
            return None
        return data

    def _save(self, draft):
        draft["updatedAt"] = self.now()
        path = self._path(draft["draftId"])
        temp = path.with_name(path.name + ".tmp")
        temp.write_text(json.dumps(draft, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
        os.replace(temp, path)

    def get(self, draft_id):
        draft = self._load(draft_id)
        if draft is None:
            raise DraftError(404, "DRAFT_NOT_FOUND", "没有这个策略草案")
        return public_draft(draft)

    def list(self, session_id):
        if not isinstance(session_id, str) or not SESSION_ID.fullmatch(session_id):
            raise DraftError(400, "INVALID_INPUT", "会话编号不正确")
        items = []
        for path in sorted(self.root.glob("sd_*.json"), reverse=True):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(data, dict) or data.get("sessionId") != session_id:
                continue
            if not DRAFT_ID.fullmatch(str(data.get("draftId") or "")):
                continue
            items.append(data)
        items.sort(key=lambda item: item.get("updatedAt") or "", reverse=True)
        return [public_draft(item) for item in items[:MAX_DRAFTS_PER_SESSION]]

    def latest_for_session(self, session_id):
        if not isinstance(session_id, str) or not SESSION_ID.fullmatch(session_id):
            return None
        drafts = self.list(session_id)
        return drafts[0] if drafts else None

    # -- derivation -----------------------------------------------------------------------
    def _refresh(self, draft):
        params = dict(draft.get("params") or {})
        missing = [field for field in REQUIRED_FIELDS
                   if params.get(field) in (None, "")]
        unsupported = list(draft.get("unsupported") or [])
        issues = []
        normalized = None
        if missing:
            status = "collecting"
        elif unsupported:
            status = "unsupported"
        else:
            candidate = dict(params)
            for key, value in DEFAULT_PARAMS.items():
                candidate.setdefault(key, value)
            try:
                normalized = backtest_engine.normalize_params(candidate)
            except backtest_engine.BacktestInputError as exc:
                status, issues = "invalid", [exc.message]
            else:
                status = "ready"
                params = {key: normalized[key] for key in PARAM_KEYS if key in normalized}
        if unsupported:
            status = "unsupported"
        draft["params"] = params
        draft["missing"] = missing
        draft["unsupported"] = unsupported
        draft["issues"] = issues
        draft["status"] = status
        draft["defaults"] = [key for key in DEFAULT_PARAMS
                             if key not in (draft.get("explicit") or []) and key in params]
        draft["message"] = _summary_text(params, status, missing, unsupported, issues, draft["defaults"])
        confirmation = draft.get("confirmation")
        if confirmation and (confirmation.get("version") != draft.get("version")
                             or confirmation.get("paramsDigest") != draft.get("paramsDigest")
                             or not confirmation.get("jobId")):
            # A parameter change invalidates the old confirmation; the job it produced
            # is kept so the user can still open that earlier result.
            draft["confirmation"] = None
        elif confirmation:
            draft["status"] = "confirmed"
            draft["message"] = _summary_text(params, "confirmed", [], [], [], [])
        return draft

    def _bump_version(self, draft):
        signature = _signature(draft.get("params") or {})
        if draft.get("version") and draft.get("paramsDigest") == signature:
            return False
        draft["version"] = int(draft.get("version") or 0) + 1
        draft["paramsDigest"] = signature
        return True

    # -- create / update ------------------------------------------------------------------
    def create(self, session_id, payload):
        payload = payload or {}
        if not isinstance(payload, dict):
            raise DraftError(400, "INVALID_INPUT", "策略草案请求需为对象")
        if session_id is not None and (not isinstance(session_id, str) or not SESSION_ID.fullmatch(session_id)):
            raise DraftError(400, "INVALID_INPUT", "会话编号不正确")
        raw_message = payload.get("message")
        if raw_message is not None and not isinstance(raw_message, str):
            raise DraftError(400, "INVALID_INPUT", "问题内容需为文本")
        message = str(raw_message or "").strip()[:MAX_MESSAGE]
        explicit = _clean_partial(payload.get("params"))
        source = _clean_source(payload.get("source"))
        draft_id = payload.get("draftId")
        parsed = parse_message(message) if message else {"params": {}, "unsupported": []}

        with self._lock:
            base = None
            if draft_id:
                base = self._load(draft_id)
                if base is None:
                    raise DraftError(404, "DRAFT_NOT_FOUND", "没有这个策略草案")
                owner = base.get("sessionId")
                if owner and session_id and owner != session_id:
                    raise DraftError(409, "DRAFT_SESSION_MISMATCH", "该策略草案属于另一个对话")
                if not owner and session_id:
                    base["sessionId"] = session_id
                if source.get("kind") == "strategy" and not base.get("source"):
                    base["source"] = source
            elif session_id:
                latest = self.latest_for_session(session_id)
                # Reuse the session's open draft only when this message carries new
                # strategy information; unrelated questions keep the normal Q&A path.
                if latest and (parsed["params"] or parsed["unsupported"]):
                    base = self._load(latest["draftId"])
            fresh = base is None
            if fresh:
                created = self.now()
                base = {
                    "schemaVersion": SCHEMA_VERSION,
                    "draftId": "sd_" + secrets.token_hex(6),
                    "sessionId": session_id,
                    "source": source,
                    "question": message[:120],
                    "createdAt": created,
                    "version": 0,
                    "params": {},
                    "explicit": [],
                    "unsupported": [],
                    "confirmations": [],
                    "confirmation": None,
                    "jobId": None,
                    "jobVersion": None,
                }
            if source.get("kind") == "strategy":
                base["source"] = source
            if message and not base.get("question"):
                base["question"] = message[:120]

            params = dict(base.get("params") or {})
            params.update(parsed["params"])
            params.update(explicit)
            explicit_keys = set(base.get("explicit") or [])
            explicit_keys.update(parsed["params"].keys())
            explicit_keys.update(explicit.keys())
            base["params"] = params
            base["explicit"] = sorted(explicit_keys)
            if fresh:
                base["unsupported"] = list(parsed["unsupported"])
            elif parsed["unsupported"]:
                base["unsupported"] = list(parsed["unsupported"])
            elif re.search(r"只用|仅用|只要|不要|去掉|忽略|改为|换成", message):
                base["unsupported"] = []
            if payload.get("reopen") is True:
                base["confirmation"] = None
            self._refresh(base)
            self._bump_version(base)
            self._refresh(base)
            self._save(base)
            return public_draft(base)

    # -- confirmation ---------------------------------------------------------------------
    def confirm(self, draft_id, body, create_job):
        if not isinstance(body, dict):
            raise DraftError(400, "INVALID_INPUT", "确认请求需为对象")
        if body.get("confirmed") is not True:
            raise DraftError(400, "CONFIRMATION_REQUIRED", "请先核对草案并明确确认，确认前不会创建回测任务")
        version = body.get("version")
        if isinstance(version, bool) or not isinstance(version, int):
            raise DraftError(400, "INVALID_INPUT", "缺少草案版本")
        explicit = _clean_partial(body.get("params")) if body.get("params") is not None else None
        with self._lock:
            draft = self._load(draft_id)
            if draft is None:
                raise DraftError(404, "DRAFT_NOT_FOUND", "没有这个策略草案")
            if version != draft.get("version"):
                raise DraftError(409, "DRAFT_VERSION_CONFLICT",
                                 "草案已在别处更新；请刷新卡片核对最新版本后再确认")
            if explicit is not None:
                params = dict(draft.get("params") or {})
                params.update(explicit)
                draft["params"] = params
                draft["explicit"] = sorted(set(draft.get("explicit") or []) | set(explicit))
            current = draft.get("confirmation")
            draft["confirmation"] = None
            self._refresh(draft)
            if draft["status"] != "ready":
                # An invalid edit is kept for correction but must not consume a version:
                # otherwise the card's next confirmation would conflict with itself.
                self._save(draft)
                if draft["status"] == "unsupported":
                    raise DraftError(400, "DRAFT_UNSUPPORTED", draft["message"])
                if draft["status"] == "invalid":
                    raise DraftError(400, "DRAFT_INVALID", draft["message"])
                raise DraftError(400, "DRAFT_INCOMPLETE", draft["message"])
            self._bump_version(draft)
            self._refresh(draft)
            digest = draft["paramsDigest"]
            if not (current and current.get("version") == draft["version"]
                    and current.get("paramsDigest") == digest and current.get("jobId")):
                for entry in reversed(draft.get("confirmations") or []):
                    if (entry.get("version") == draft["version"]
                            and entry.get("paramsDigest") == digest and entry.get("jobId")):
                        current = entry
                        break
            if (current and current.get("version") == draft["version"]
                    and current.get("paramsDigest") == digest and current.get("jobId")):
                draft["confirmation"] = current
                self._refresh(draft)
                self._save(draft)
                return {"draft": public_draft(draft), "confirmation": current,
                        "jobId": current["jobId"], "reused": True}
            confirmation = {
                "confirmationId": "cf_" + secrets.token_hex(6),
                "version": draft["version"],
                "paramsDigest": digest,
                "confirmedAt": self.now(),
                "jobId": None,
                "draftId": draft["draftId"],
                "sessionId": draft.get("sessionId"),
                "source": dict(draft.get("source") or {"kind": "chat"}),
            }
            client_request_id = "draft-" + draft["draftId"][3:] + "-v" + str(draft["version"])
            self._save(draft)
            job = create_job(dict(draft["params"]), client_request_id, confirmation)
            confirmation["jobId"] = job.get("jobId") if isinstance(job, dict) else None
            if not confirmation["jobId"]:
                raise DraftError(500, "BACKTEST_FAILED", "回测任务创建失败")
            confirmations = list(draft.get("confirmations") or [])
            confirmations.append(confirmation)
            draft["confirmations"] = confirmations[-20:]
            draft["confirmation"] = confirmation
            draft["jobId"] = confirmation["jobId"]
            draft["jobVersion"] = confirmation["version"]
            draft["status"] = "confirmed"
            draft["message"] = _summary_text(draft["params"], "confirmed", [], [], [], [])
            self._save(draft)
            return {"draft": public_draft(draft), "confirmation": confirmation,
                    "jobId": confirmation["jobId"], "job": job, "reused": False}


def backtest_context(job, result, log_text=""):
    """Prompt block for explaining one finished real backtest.

    All numbers come from ``result.json`` written by the job store; the block tells the
    model not to rewrite them or invent missing series.
    """
    params = job.get("params") or {}
    metrics = (result or {}).get("metrics") or {}
    data = job.get("data") or {}
    lines = [
        "以下是本机真实回测任务 %s 的计算结果（由 backtest_engine.py 确定性计算，不是模型估计）。" % job.get("jobId"),
        "标的：%s；区间：%s ~ %s；规则：%s，MA%s/%s 交叉，收盘确认、下一交易日开盘成交、整手全仓、不做空。" % (
            job.get("code"), (job.get("range") or {}).get("start"), (job.get("range") or {}).get("end"),
            params.get("strategy") or backtest_engine.ENGINE, params.get("fast"), params.get("slow")),
        "资金与费用：初始资金 %s 元；佣金 %s bp（每边最低 5 元）、印花税 %s bp（仅卖出）、滑点 %s bp。" % (
            params.get("capital"), params.get("commissionBps"), params.get("stampDutyBps"), params.get("slippageBps")),
        "数据：%s，前复权，快照截止 %s，抓取 %s，数据 hash %s。" % (
            data.get("source") or "腾讯财经前复权日线", data.get("asOf") or "未知",
            data.get("retrievedAt") or "未知", str(data.get("hash") or "")[:16]),
        "指标：总收益 %s，年化 %s，最大回撤 %s，同标的买入持有 %s，交易 %s 笔，胜率 %s，持仓天数 %s，期末权益 %s 元。" % (
            _percent(metrics.get("totalReturn")), _percent(metrics.get("annualizedReturn")),
            _percent(metrics.get("maxDrawdown")), _percent(metrics.get("benchmarkReturn")),
            metrics.get("tradeCount"), _percent(metrics.get("winRate")), metrics.get("exposureDays"),
            metrics.get("finalEquity")),
    ]
    index = (result or {}).get("index") or {}
    if index:
        comparison = (result or {}).get("comparison") or {}
        lines.extend([
            "指数基准：%s（%s，%s），来源 %s，指数数据截止 %s，指数快照 hash %s。" % (
                index.get("name"), index.get("symbol"), index.get("adjustment"),
                index.get("source"), index.get("asOf"), str(index.get("hash") or "")[:16]),
            "同区间比较（%s ~ %s）：策略累计收益 %s，%s累计收益 %s，策略相对指数收益差 %s 个百分点。"
            "收益差只是累计收益之差，不是风险调整后的 alpha；指数为价格指数，不含分红与费用。" % (
                comparison.get("start"), comparison.get("end"),
                _percent(metrics.get("totalReturn")), index.get("name"),
                _percent(metrics.get("indexReturn")),
                _format_points(metrics.get("returnDifferencePct"))),
        ])
    trades = (result or {}).get("trades") or []
    if trades:
        lines.append("交易明细（最多展示 20 笔，收益率为单笔含费用的比例）：")
        for trade in trades[:20]:
            lines.append("  %s 买入 %.2f → %s 卖出 %.2f，%s 股，持有 %s 天，盈亏 %.2f 元（%s）" % (
                trade.get("entryDate"), float(trade.get("entryPrice") or 0),
                trade.get("exitDate"), float(trade.get("exitPrice") or 0), trade.get("shares"),
                trade.get("holdDays"), float(trade.get("pnl") or 0), _percent(trade.get("returnPct"))))
    else:
        lines.append("区间内没有完成一笔交易；不要编造交易记录。")
    position = (result or {}).get("openPosition")
    if position:
        lines.append("期末仍持仓：%s 买入，价格 %.2f，%s 股，市值 %.2f 元。" % (
            position.get("entryDate"), float(position.get("entryPrice") or 0), position.get("shares"),
            float(position.get("marketValue") or 0)))
    if (result or {}).get("notes"):
        lines.append("程序提示：" + "；".join(str(note) for note in result["notes"][:5]))
    if log_text:
        lines.append("运行日志末尾（供核对任务过程，不含模型思维链）：\n" + str(log_text)[-1800:])
    lines.append("回答要求：只解释以上真实数值、交易与日志，不得改写程序计算的指标，不得编造未提供的"
                 "基准、财务指标或未来收益；数据不足以解释时明确说明局限。回测是历史模拟，不构成投资建议。")
    return "\n".join(lines)


def _percent(value):
    try:
        return "%.2f%%" % (float(value) * 100)
    except (TypeError, ValueError):
        return "未知"


def _format_points(value):
    try:
        return "%+.2f" % float(value)
    except (TypeError, ValueError):
        return "未知"
