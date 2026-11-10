"""Saved strategy source versions for the backtest workbench.

A strategy is a small aggregate file under
``.cache/backtests/workbench/strategies/<strategyId>.json`` owning an append-only
``versions[]`` list. A version is immutable once written: there is deliberately no
API that updates or deletes it. ``sourceVersionId`` is derived from the strategy id,
the code hash and the version number, so the same saved source always keeps the same
id and an identical source save is replayed instead of duplicated.

``validate_source`` is static, line/column-reporting validation (compile + AST). It
is the same check the workbench save/validate APIs use. It is *not* a sandbox: the
execution boundary lives in ``backend/runtime/execution.py`` and
``backend/backtest/program_runner.py``, which state their real limits honestly.

The default template is a single-symbol daily MA-cross strategy that only uses the
documented ``ctx`` API. ``STRATEGY_PARAMS`` is a plain literal so the parameter form
can stay in two-way sync while the source remains the authority.
"""

from __future__ import annotations

import ast
import datetime as dt
import hashlib
import json
import os
import re
import secrets
import threading
from pathlib import Path

SCHEMA_VERSION = 1
MAX_SOURCE_BYTES = 100 * 1024
MAX_NAME = 120
MAX_DESCRIPTION = 500
MAX_NOTE = 200
MAX_VERSIONS = 200
STRATEGY_ID = re.compile(r"^st_[0-9a-f]{12}$")
SOURCE_VERSION_ID = re.compile(r"^sv_[0-9a-f]{12}$")
STRATEGY_PARAM_KEYS = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,39}$")

#: Standard-library modules a saved strategy may import. Everything else (os, sys,
#: subprocess, socket, pathlib, shutil, importlib, ...) is rejected by validation.
ALLOWED_IMPORTS = frozenset({
    "math", "statistics", "datetime", "json", "decimal", "itertools", "functools",
    "collections", "typing",
})

#: Names that must not be called or referenced by user source. File/network/process
#: and dynamic-execution primitives are all here; the execution child also runs with
#: a reduced ``__builtins__`` mapping as defence in depth.
BANNED_CALLS = frozenset({
    "open", "exec", "eval", "compile", "__import__", "input", "breakpoint",
    "getattr", "setattr", "delattr", "globals", "locals", "vars", "dir", "help",
    "memoryview", "exit", "quit", "reload",
})

#: Dangerous method names when used as a call target (``something.open(...)``).
BANNED_CALL_ATTRIBUTES = frozenset({
    "open", "exec", "eval", "compile", "system", "popen", "spawn", "spawnl", "spawnv",
    "fork", "forkpty", "kill", "killpg", "chdir", "remove", "unlink", "rmdir",
    "mkdir", "makedirs", "listdir", "getenv", "putenv", "environ", "import_module",
    "load_module", "exec_module", "read_text", "read_bytes", "write_text", "write_bytes",
    "connect", "connect_ex", "recv", "send", "sendall", "urlopen", "request",
})


class StrategyError(Exception):
    """API-facing strategy store error with an HTTP status and stable code."""

    def __init__(self, status, code, message, errors=None):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message
        self.errors = list(errors or [])


def now_iso():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def digest(payload):
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def code_sha256(source):
    return hashlib.sha256(source.encode("utf-8")).hexdigest()


DEFAULT_TEMPLATE = '''"""单标的日线均线交叉策略（回测工作台默认模板）。

规则：收盘后用 MA(fast) 与 MA(slow) 的交叉产生信号，委托在下一交易日开盘成交；
整手全仓、不做空、不加杠杆。佣金/印花税/滑点由回测引擎按执行参数计算。

- 只使用 ctx 提供的只读行情与下单接口，不读写文件、网络或进程。
- STRATEGY_PARAMS 是结构化参数区，可在工作台参数表单里双向同步；
  自由修改代码后以源码为准，校验通过不代表策略一定能盈利。
"""

STRATEGY_PARAMS = {"fast": 5, "slow": 20}


def on_bar(ctx):
    fast = int(ctx.params.get("fast", STRATEGY_PARAMS["fast"]))
    slow = int(ctx.params.get("slow", STRATEGY_PARAMS["slow"]))
    if fast < 1 or slow <= fast:
        ctx.log("参数不合法：fast=%s slow=%s，本次收盘不产生信号" % (fast, slow), "warning")
        return
    fast_now, slow_now = ctx.ma(fast), ctx.ma(slow)
    fast_prev, slow_prev = ctx.ma(fast, offset=1), ctx.ma(slow, offset=1)
    if fast_now is None or slow_now is None or fast_prev is None or slow_prev is None:
        return
    golden = fast_prev <= slow_prev and fast_now > slow_now
    death = fast_prev >= slow_prev and fast_now < slow_now
    if golden and ctx.position.shares == 0:
        ctx.order_buy(reason="MA%d 上穿 MA%d，收盘确认买入" % (fast, slow))
    elif death and ctx.position.shares > 0:
        ctx.order_sell(reason="MA%d 下穿 MA%d，收盘确认卖出" % (fast, slow))
'''

DEFAULT_PARAMS = {"fast": 5, "slow": 20}
DEFAULT_STRATEGY_NAME = "均线交叉示例策略"
DEFAULT_STRATEGY_DESCRIPTION = (
    "工作台默认模板：单只 A 股日线，MA 快/慢线交叉，收盘确认、下一交易日开盘成交，"
    "整手全仓、不做空。"
)


# ---------------------------------------------------------------------------
# Static source validation
# ---------------------------------------------------------------------------

def _error(code, message, line=None, column=None):
    item = {"code": code, "message": message}
    if line is not None:
        item["line"] = line
    if column is not None:
        item["column"] = column
    return item


def _warning(code, message, line=None):
    item = {"code": code, "message": message}
    if line is not None:
        item["line"] = line
    return item


def _clean_params(raw):
    """Keep only JSON-primitive literal params; anything else makes the form read-only."""
    if not isinstance(raw, dict):
        return None
    cleaned = {}
    for key, value in raw.items():
        if not isinstance(key, str) or not STRATEGY_PARAM_KEYS.fullmatch(key):
            return None
        if isinstance(value, bool) or value is None or isinstance(value, str):
            cleaned[key] = value
        elif isinstance(value, int):
            cleaned[key] = value
        elif isinstance(value, float):
            if value != value or value in (float("inf"), float("-inf")):
                return None
            cleaned[key] = value
        else:
            return None
        if isinstance(cleaned[key], str) and len(cleaned[key]) > 200:
            return None
    if len(cleaned) > 32:
        return None
    return cleaned


def _parse_strategy_params(tree):
    """Extract a literal module-level ``STRATEGY_PARAMS = {...}`` assignment."""
    for node in tree.body:
        target = None
        if isinstance(node, ast.Assign) and len(node.targets) == 1:
            target = node.targets[0]
        elif isinstance(node, ast.AnnAssign):
            target = node.target
        if isinstance(target, ast.Name) and target.id == "STRATEGY_PARAMS":
            try:
                value = ast.literal_eval(node.value)
            except (ValueError, TypeError, SyntaxError, MemoryError, RecursionError):
                return None, False
            cleaned = _clean_params(value)
            return (cleaned, True) if cleaned is not None else (None, False)
    return None, False


def _callable_name(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return node.attr
    return ""


def _on_bar_parameter_count(node):
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        args = node.args
        return len(args.args), args.vararg is not None
    return None


def validate_source(source):
    """Compile and statically validate one strategy source.

    Returns ``{ok, errors, warnings, imports, interface, codeSha256, bytes,
    paramsDefaults, paramsDefaultsParseable}``. ``ok`` only means the syntax/interface
    checks pass; it does not promise that a run will succeed or be profitable.
    """
    errors, warnings, imports = [], [], []
    interface = {"on_bar": False, "functions": [], "paramsSync": False}
    if not isinstance(source, str):
        return _validation_result(
            False, [_error("SOURCE_INVALID", "源代码必须是文本")], warnings, imports,
            interface, "", 0, None, False)
    raw = source.encode("utf-8", "replace")
    if len(raw) > MAX_SOURCE_BYTES:
        return _validation_result(
            False,
            [_error("SOURCE_TOO_LARGE",
                    "源代码 %d 字节，超过上限 %d 字节" % (len(raw), MAX_SOURCE_BYTES))],
            warnings, imports, interface, code_sha256(source), len(raw), None, False)
    try:
        tree = ast.parse(source, filename="strategy.py", mode="exec")
        compile(tree, "strategy.py", "exec")
    except SyntaxError as exc:
        return _validation_result(
            False,
            [_error("SYNTAX_ERROR", "Python 语法错误：%s" % (exc.msg or "无法解析"),
                    exc.lineno, exc.offset)],
            warnings, imports, interface, code_sha256(source), len(raw), None, False)
    except ValueError as exc:  # e.g. source with null bytes
        return _validation_result(
            False, [_error("SYNTAX_ERROR", "无法解析源代码：%s" % exc)],
            warnings, imports, interface, code_sha256(source), len(raw), None, False)

    seen_params = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root not in imports:
                    imports.append(root)
                if root not in ALLOWED_IMPORTS:
                    errors.append(_error(
                        "BANNED_IMPORT",
                        "不允许导入 %s；可用依赖：%s" % (alias.name, "、".join(sorted(ALLOWED_IMPORTS))),
                        node.lineno, node.col_offset + 1))
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                errors.append(_error("BANNED_IMPORT", "不支持相对导入", node.lineno, node.col_offset + 1))
                continue
            root = (node.module or "").split(".")[0]
            if root and root not in imports:
                imports.append(root)
            if root not in ALLOWED_IMPORTS:
                errors.append(_error(
                    "BANNED_IMPORT",
                    "不允许从 %s 导入；可用依赖：%s" % (node.module, "、".join(sorted(ALLOWED_IMPORTS))),
                    node.lineno, node.col_offset + 1))
            if any(alias.name == "*" for alias in node.names):
                errors.append(_error("BANNED_IMPORT", "不支持 import *，请按名称导入",
                                     node.lineno, node.col_offset + 1))
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("__") and node.attr.endswith("__"):
                errors.append(_error(
                    "DUNDER_ATTRIBUTE",
                    "不允许访问双下划线属性 %s" % node.attr, node.lineno, node.col_offset + 1))
        elif isinstance(node, ast.Name):
            if node.id.startswith("__") and node.id.endswith("__"):
                errors.append(_error(
                    "BANNED_NAME", "不允许访问双下划线名称 %s" % node.id,
                    node.lineno, node.col_offset + 1))
            elif node.id in BANNED_CALLS:
                key = (node.lineno, node.col_offset, node.id)
                if key not in seen_params:
                    seen_params.add(key)
                    errors.append(_error(
                        "BANNED_NAME",
                        "不允许使用 %s：策略代码不能读写文件、访问网络、创建进程或动态执行代码"
                        % node.id, node.lineno, node.col_offset + 1))
        elif isinstance(node, ast.Call):
            name = _callable_name(node.func)
            if name in BANNED_CALLS:
                errors.append(_error(
                    "BANNED_CALL",
                    "不允许调用 %s：策略代码不能读写文件、访问网络、创建进程或动态执行代码"
                    % name, node.lineno, node.col_offset + 1))
            elif isinstance(node.func, ast.Attribute) and node.func.attr in BANNED_CALL_ATTRIBUTES:
                errors.append(_error(
                    "BANNED_CALL",
                    "不允许调用方法 %s：策略代码不能读写文件、访问网络、创建进程或动态执行代码"
                    % node.func.attr, node.lineno, node.col_offset + 1))

    functions = [node.name for node in tree.body
                 if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))]
    interface["functions"] = functions[:50]
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == "on_bar":
            if isinstance(node, ast.AsyncFunctionDef):
                errors.append(_error("INVALID_STRATEGY_INTERFACE",
                                     "on_bar 不能是 async 函数，回测按同步函数调用",
                                     node.lineno, node.col_offset + 1))
                break
            count, has_vararg = _on_bar_parameter_count(node)
            if count != 1 or has_vararg:
                errors.append(_error(
                    "INVALID_STRATEGY_INTERFACE",
                    "on_bar 必须只接受一个参数 ctx（当前接受 %d 个）" % count,
                    node.lineno, node.col_offset + 1))
            else:
                interface["on_bar"] = True
            break
    else:
        for node in tree.body:
            if isinstance(node, ast.Assign) and len(node.targets) == 1:
                target = node.targets[0]
                if isinstance(target, ast.Name) and target.id == "on_bar":
                    value = node.value
                    if isinstance(value, ast.Lambda) and len(value.args.args) == 1:
                        interface["on_bar"] = True
                    break

    if not interface["on_bar"] and not any(
            item["code"] == "INVALID_STRATEGY_INTERFACE" for item in errors):
        errors.append(_error("INVALID_STRATEGY_INTERFACE",
                             "必须定义 on_bar(ctx) 函数，回测引擎会逐交易日调用它"))

    params, parseable = _parse_strategy_params(tree)
    if params is None and parseable is False:
        for node in tree.body:
            target = None
            if isinstance(node, ast.Assign) and len(node.targets) == 1:
                target = node.targets[0]
            elif isinstance(node, ast.AnnAssign):
                target = node.target
            if isinstance(target, ast.Name) and target.id == "STRATEGY_PARAMS":
                warnings.append(_warning(
                    "PARAMS_NOT_STATIC",
                    "STRATEGY_PARAMS 不是可静态解析的字面量 dict，参数表单不会与代码双向同步（以源码为准）",
                    node.lineno))
                break
    interface["paramsSync"] = params is not None
    if imports:
        imports = sorted(set(imports))
    return _validation_result(
        not errors, errors[:20], warnings, imports, interface, code_sha256(source),
        len(raw), params, params is not None)


def _validation_result(ok, errors, warnings, imports, interface, sha, size, params, parseable):
    return {
        "ok": bool(ok),
        "errors": errors,
        "warnings": warnings,
        "imports": list(imports),
        "interface": dict(interface, on_bar=bool(interface.get("on_bar"))),
        "codeSha256": sha,
        "bytes": size,
        "maxSourceBytes": MAX_SOURCE_BYTES,
        "paramsDefaults": params,
        "paramsDefaultsParseable": bool(parseable),
    }


# ---------------------------------------------------------------------------
# Storage
# ---------------------------------------------------------------------------

def _read_json(path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True),
                    encoding="utf-8")
    os.replace(temp, path)


def _clean_text(value, limit, label, required=False):
    if value is None:
        if required:
            raise StrategyError(400, "INVALID_INPUT", "请填写%s" % label)
        return ""
    if not isinstance(value, str):
        raise StrategyError(400, "INVALID_INPUT", "%s需为文本" % label)
    text = value.strip()
    if required and not text:
        raise StrategyError(400, "INVALID_INPUT", "请填写%s" % label)
    if len(text) > limit:
        raise StrategyError(400, "INVALID_INPUT", "%s不能超过 %d 个字符" % (label, limit))
    return text


def public_version(version, include_code=True):
    item = {
        "version": int(version["version"]),
        "sourceVersionId": version["sourceVersionId"],
        "codeSha256": version["codeSha256"],
        "createdAt": version["createdAt"],
        "note": version.get("note") or "",
        "codeBytes": len(version.get("code") or ""),
        "paramsDefaults": version.get("paramsDefaults"),
        "paramsDefaultsParseable": bool(version.get("paramsDefaultsParseable")),
    }
    if include_code:
        item["code"] = version.get("code") or ""
    return item


def public_strategy(strategy, include_code=False):
    versions = strategy.get("versions") or []
    latest = versions[-1] if versions else None
    item = {
        "strategyId": strategy["strategyId"],
        "schemaVersion": strategy.get("schemaVersion", SCHEMA_VERSION),
        "name": strategy.get("name") or "",
        "description": strategy.get("description") or "",
        "createdAt": strategy.get("createdAt"),
        "updatedAt": strategy.get("updatedAt"),
        "versionCount": len(versions),
        "latestVersion": public_version(latest, include_code) if latest else None,
        "versions": [public_version(version, include_code) for version in versions],
    }
    return item


class StrategyStore:
    """Filesystem store under ``.cache/backtests/workbench/strategies/``."""

    def __init__(self, root, now=now_iso):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.now = now
        self._lock = threading.RLock()

    # -- storage ------------------------------------------------------------------
    def _path(self, strategy_id):
        if not isinstance(strategy_id, str) or not STRATEGY_ID.fullmatch(strategy_id):
            raise StrategyError(400, "INVALID_INPUT", "策略编号格式不正确")
        return self.root / (strategy_id + ".json")

    def _load(self, strategy_id):
        path = self._path(strategy_id)
        data = _read_json(path)
        if not isinstance(data, dict) or data.get("strategyId") != strategy_id:
            raise StrategyError(404, "STRATEGY_NOT_FOUND", "没有这个策略")
        return data

    def _save(self, strategy):
        strategy["updatedAt"] = self.now()
        _write_json(self._path(strategy["strategyId"]), strategy)

    # -- read ---------------------------------------------------------------------
    def list(self):
        items = []
        for path in sorted(self.root.glob("st_*.json")):
            strategy = _read_json(path)
            if not isinstance(strategy, dict) or not STRATEGY_ID.fullmatch(
                    str(strategy.get("strategyId") or "")):
                continue
            items.append(public_strategy(strategy))
        items.sort(key=lambda item: item.get("updatedAt") or "", reverse=True)
        return items

    def get(self, strategy_id):
        return public_strategy(self._load(strategy_id), include_code=True)

    def get_version(self, strategy_id, source_version_id):
        if not isinstance(source_version_id, str) or not SOURCE_VERSION_ID.fullmatch(source_version_id):
            raise StrategyError(400, "INVALID_INPUT", "源代码版本编号格式不正确")
        strategy = self._load(strategy_id)
        version = _find_version(strategy, source_version_id)
        if version is None:
            raise StrategyError(404, "SOURCE_VERSION_NOT_FOUND", "没有这个源代码版本")
        return public_version(version, include_code=True)

    def get_run_source(self, strategy_id, source_version_id):
        """Frozen version used by a run; raises 404 for unknown ids."""
        if not isinstance(source_version_id, str) or not SOURCE_VERSION_ID.fullmatch(source_version_id):
            raise StrategyError(400, "INVALID_INPUT", "源代码版本编号格式不正确")
        strategy = self._load(strategy_id)
        version = _find_version(strategy, source_version_id)
        if version is None:
            raise StrategyError(404, "SOURCE_VERSION_NOT_FOUND", "没有这个源代码版本")
        return {
            "strategyId": strategy["strategyId"],
            "name": strategy.get("name") or "",
            "version": int(version["version"]),
            "sourceVersionId": version["sourceVersionId"],
            "codeSha256": version["codeSha256"],
            "code": version["code"],
            "paramsDefaults": version.get("paramsDefaults"),
            "createdAt": version["createdAt"],
            "note": version.get("note") or "",
        }

    # -- write --------------------------------------------------------------------
    def create(self, payload):
        if not isinstance(payload, dict):
            raise StrategyError(400, "INVALID_INPUT", "请求内容需为对象")
        name = _clean_text(payload.get("name"), MAX_NAME, "策略名称", required=True)
        description = _clean_text(payload.get("description"), MAX_DESCRIPTION, "策略说明")
        note = _clean_text(payload.get("note"), MAX_NOTE, "版本说明")
        code = payload.get("code")
        if code is None or code == "":
            code = DEFAULT_TEMPLATE
        validation = validate_source(code)
        if not validation["ok"]:
            raise StrategyError(400, "INVALID_STRATEGY_SOURCE",
                                "策略源代码未通过校验：%s" % validation["errors"][0]["message"],
                                errors=validation["errors"])
        created = self.now()
        strategy_id = "st_" + secrets.token_hex(6)
        version = _make_version(strategy_id, code, validation, 1, note, created)
        strategy = {
            "schemaVersion": SCHEMA_VERSION,
            "strategyId": strategy_id,
            "name": name,
            "description": description,
            "createdAt": created,
            "updatedAt": created,
            "versions": [version],
        }
        with self._lock:
            if (self.root / (strategy_id + ".json")).exists():
                raise StrategyError(409, "STRATEGY_CONFLICT", "策略编号冲突，请重试")
            self._save(strategy)
        return public_strategy(strategy, include_code=True)

    def add_version(self, strategy_id, payload):
        if not isinstance(payload, dict):
            raise StrategyError(400, "INVALID_INPUT", "请求内容需为对象")
        code = payload.get("code")
        if not isinstance(code, str) or not code.strip():
            raise StrategyError(400, "INVALID_INPUT", "缺少策略源代码")
        note = _clean_text(payload.get("note"), MAX_NOTE, "版本说明")
        validation = validate_source(code)
        if not validation["ok"]:
            raise StrategyError(400, "INVALID_STRATEGY_SOURCE",
                                "策略源代码未通过校验：%s" % validation["errors"][0]["message"],
                                errors=validation["errors"])
        with self._lock:
            strategy = self._load(strategy_id)
            versions = strategy.get("versions") or []
            sha = validation["codeSha256"]
            for existing in versions:
                if existing.get("codeSha256") == sha:
                    # Identical source is the same immutable version, not a new one.
                    return {"strategy": public_strategy(strategy, include_code=True),
                            "version": public_version(existing, include_code=True),
                            "reused": True}
            if len(versions) >= MAX_VERSIONS:
                raise StrategyError(409, "TOO_MANY_VERSIONS",
                                    "该策略版本数已达上限 %d，请另建策略" % MAX_VERSIONS)
            created = self.now()
            version = _make_version(strategy_id, code, validation, len(versions) + 1, note, created)
            versions.append(version)
            strategy["versions"] = versions
            self._save(strategy)
        return {"strategy": public_strategy(strategy, include_code=True),
                "version": public_version(version, include_code=True),
                "reused": False}

    def ensure_default(self):
        """Lazily create the default template strategy once and return its summary."""
        with self._lock:
            index = _read_json(self.root / "index.json", {}) or {}
            strategy_id = index.get("defaultStrategyId")
            if isinstance(strategy_id, str) and STRATEGY_ID.fullmatch(strategy_id):
                try:
                    return public_strategy(self._load(strategy_id), include_code=True)
                except StrategyError:
                    pass
            strategy = self.create({"name": DEFAULT_STRATEGY_NAME,
                                    "description": DEFAULT_STRATEGY_DESCRIPTION,
                                    "code": DEFAULT_TEMPLATE,
                                    "note": "系统默认模板"})
            index["defaultStrategyId"] = strategy["strategyId"]
            _write_json(self.root / "index.json", index)
            return strategy


def _find_version(strategy, source_version_id):
    for version in strategy.get("versions") or []:
        if version.get("sourceVersionId") == source_version_id:
            return version
    return None


def _source_version_id(strategy_id, sha, version_number):
    raw = "%s:%s:%d" % (strategy_id, sha, int(version_number))
    return "sv_" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]


def _make_version(strategy_id, code, validation, version_number, note, created):
    return {
        "version": int(version_number),
        "sourceVersionId": _source_version_id(strategy_id, validation["codeSha256"], version_number),
        "code": code,
        "codeSha256": validation["codeSha256"],
        "createdAt": created,
        "note": note,
        "paramsDefaults": validation["paramsDefaults"],
        "paramsDefaultsParseable": validation["paramsDefaultsParseable"],
        "imports": validation["imports"],
        "interface": validation["interface"],
    }


def run_params_digest(code_sha, strategy_params, execution_params):
    """Digest the frozen confirmation material: saved code + strategy + execution params.

    The workbench job API normalizes execution params and computes this value itself
    (clients are not required to reproduce the canonicalization); an optional client
    ``paramsDigest`` is accepted only when it matches.
    """
    return digest({
        "codeSha256": code_sha,
        "strategyParams": strategy_params or {},
        "executionParams": execution_params or {},
    })
