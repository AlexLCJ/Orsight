"""Isolated real-backend fixture for the backtest-workbench browser gate.

The fixture starts the real ``backend.server`` request handler on a random
127.0.0.1 port, with its own temporary cache directory, and replaces only the
network data adapters with deterministic offline daily bars. Everything else is
the product code path:

* workbench runs execute ``backend/backtest/program_runner.py`` in a real child
  process (``backend/runtime/execution.py``), not mocked API responses;
* strategy versions, confirmation digests, ledgers, CSV/Notebook exports are the
  real filesystem artifacts under the fixture cache;
* a legacy ``kind="fixed"`` ``ma_cross_v1`` job is created and awaited before
  READY so the page can exercise old-result compatibility.

No user cache, session, credential or service (8765/8766/64518) is touched and
no external network request is made: ``Store.fetcher`` / benchmark fetcher /
market snapshot are replaced with deterministic fixtures, and agent-provider /
session / draft paths are redirected into the fixture directory.

Run from the repository root::

    TA_BROWSER_FIXTURE_DIR=<repo>/.cache/<gate>/fixture-XXX \\
        python -m tests.workbench_browser_fixture

Prints exactly one parseable readiness line::

    READY port=<n> start=<yyyy-mm-dd> end=<yyyy-mm-dd> legacy=<bt_...>
"""

from __future__ import annotations

import datetime as dt
import json
import math
import os
import shutil
import signal
import sys
import time
from http.server import ThreadingHTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

DATA_START = "2022-01-04"
DATA_END = "2023-12-29"
FIXTURE_STOCK_CODE = "600519"
FIXTURE_STOCK_NAME = "贵州茅台"
WORKBENCH_TIMEOUT_SECONDS = 25
LEGACY_READY_TIMEOUT_SECONDS = 60


# ---------------------------------------------------------------------------
# Deterministic offline daily bars (2022-01-04 .. 2023-12-29, 519 weekdays)
#
# close = 100 + 14*sin(2*pi*i/51) + 9*sin(2*pi*i/17 + 0.7) + 0.01*i
# The two incommensurate waves produce many MA(5)/MA(20) crossings, so the
# default workbench template trades repeatedly; changing the MA parameters in
# the source changes the number of crossings and therefore the fills/results.
# Every value is a pure function of the trading-day index (no clock, no random).
# ---------------------------------------------------------------------------

def fixture_trading_days():
    days, day = [], dt.date.fromisoformat(DATA_START)
    end = dt.date.fromisoformat(DATA_END)
    while day <= end:
        if day.weekday() < 5:
            days.append(day)
        day += dt.timedelta(days=1)
    return days


_TRADING_DAYS = fixture_trading_days()


def fixture_canonical_bars():
    """All deterministic daily bars; a fresh list of dicts on every call."""
    bars, previous = [], None
    for index, day in enumerate(_TRADING_DAYS):
        close = round(100.0 + 14.0 * math.sin(2.0 * math.pi * index / 51.0)
                      + 9.0 * math.sin(2.0 * math.pi * index / 17.0 + 0.7)
                      + 0.01 * index, 2)
        base = close if previous is None else previous
        open_ = round(base * (1.0 + 0.004 * math.sin(index * 1.7)), 2)
        high = round(max(open_, close) + 0.30 + (index * 7 % 5) * 0.10, 2)
        low = round(min(open_, close) - 0.30 - (index * 3 % 4) * 0.10, 2)
        bars.append({
            "date": day.isoformat(),
            "open": open_,
            "close": close,
            "high": high,
            "low": low,
            "volume": float(8000 + (index * 37) % 4000),
        })
        previous = close
    return bars


def fixture_daily_bars(code, start, end):
    """``Store.fetcher`` replacement: offline bars with pre-range warmup.

    The product fetcher returns a snapshot that includes warm-up bars before the
    requested start (so moving averages can be computed); the job then narrows
    the execution range from its frozen params. This keeps the same contract.
    """
    code = str(code or "")
    if len(code) != 6 or not code.isdigit():
        raise ValueError("fixture fetcher expects a six digit stock code")
    end = str(end or DATA_END)
    return [dict(bar) for bar in fixture_canonical_bars() if bar["date"] <= end]


def fixture_index_bars(benchmark_id, start, end):
    """Deterministic index bars for optional benchmark runs (offline)."""
    end = str(end or DATA_END)
    bars = []
    for index, day in enumerate(_TRADING_DAYS):
        if day.isoformat() > end:
            continue
        close = round(3800.0 + 120.0 * math.sin(index / 37.0) + 0.2 * index, 2)
        bars.append({"date": day.isoformat(), "close": close})
    return bars


def fixture_market_snapshot():
    """Offline market snapshot so the assistant shell never probes the network."""
    return {
        "source": {"kind": "fixture", "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(
            timespec="seconds")},
        "stocks": [{"code": FIXTURE_STOCK_CODE, "name": FIXTURE_STOCK_NAME,
                    "exchange": "上海", "price": 100.0, "pct": 0.0, "change": 0.0,
                    "open": 100.0, "high": 101.0, "low": 99.0, "prev": 100.0,
                    "volumeHands": 1000.0, "amount": 100000.0, "turnover": 0.4,
                    "amplitude": 2.0, "pe": 20.0, "pb": 3.0, "mktcap": 1e12,
                    "quoteStatus": "fixture", "quoteTime": DATA_END + " 15:00:00"}],
        "indices": [{"name": "上证指数", "pct": 0.0, "price": 3000.0, "change": 0.0}],
        "summary": {"up": 1, "down": 0, "flat": 0},
        "stale": False,
    }


# ---------------------------------------------------------------------------
# Server bootstrap
# ---------------------------------------------------------------------------

class FixtureHandler:
    """Placeholder replaced after ``backend.server`` import (see ``main``)."""


def _wait_terminal(store, job_id, timeout=LEGACY_READY_TIMEOUT_SECONDS):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = store.get(job_id)
        if job.get("state") in ("succeeded", "failed", "cancelled"):
            return job
        time.sleep(0.1)
    raise RuntimeError("fixture legacy job did not finish in %ss" % timeout)


def _create_legacy_fixed_job(store):
    """One real ``kind="fixed"`` ma_cross_v1 run for old-result compatibility."""
    job = store.create({
        "clientRequestId": "browser-fixture-legacy-fixed-1",
        "strategy": "ma_cross_v1",
        "code": FIXTURE_STOCK_CODE,
        "start": DATA_START,
        "end": DATA_END,
        "fast": 5,
        "slow": 20,
        "capital": 1000000,
        "commissionBps": 3,
        "stampDutyBps": 5,
        "slippageBps": 2,
    })
    finished = _wait_terminal(store, job["jobId"])
    if finished.get("state") != "succeeded":
        raise RuntimeError("fixture legacy fixed job failed: %s" % json.dumps(
            finished.get("error"), ensure_ascii=False))
    if finished.get("kind") != "fixed":
        raise RuntimeError("fixture legacy job was not created as kind=fixed")
    return finished


def main():
    directory = Path(os.environ.get("TA_BROWSER_FIXTURE_DIR", "")).resolve()
    if not os.environ.get("TA_BROWSER_FIXTURE_DIR") or not directory.is_dir():
        raise SystemExit("TA_BROWSER_FIXTURE_DIR must point to an existing fixture directory")
    if not directory.is_relative_to((REPO / ".cache").resolve()):
        raise SystemExit("fixture cache directory must live under <repo>/.cache")

    # Import the product modules. ``backend.server`` builds a default job Store at
    # import time; redirect that constructor into the fixture cache first so the
    # process never scans or rewrites the shared worktree cache.
    import backend.backtest.jobs as backtest_jobs

    real_store = backtest_jobs.Store

    class _IsolatedImportStore(real_store):
        def __init__(self, root, *args, **kwargs):  # noqa: ARG002 - root intentionally ignored
            super().__init__(directory / "backtests", *args, **kwargs)

    backtest_jobs.Store = _IsolatedImportStore
    try:
        from backend import server
    finally:
        backtest_jobs.Store = real_store

    from backend.assistant import catalog as agent_catalog
    from backend.assistant import sessions as agent_sessions
    from backend.backtest import drafts as strategy_drafts
    from backend.data import neodata as neodata_skill
    from backend.research import runs as research_runs

    store = real_store(
        directory / "backtests",
        fetcher=fixture_daily_bars,
        benchmark_fetcher=fixture_index_bars,
        workbench_timeout=WORKBENCH_TIMEOUT_SECONDS,
    )
    os.environ['TA_WORKSPACE_DB'] = str(directory / 'workspace.sqlite3')
    server.BACKTESTS = store
    server.LAB_DEMO = None

    # Keep every user-owned cache (providers / sessions / drafts / credentials)
    # out of the fixture: read paths point at the isolated directory only.
    server.AGENT_PROVIDERS = directory / "agent_providers.json"
    server.SESSIONS = agent_sessions.SessionStore(directory / "sessions")
    server.DRAFTS = strategy_drafts.DraftStore(directory / "strategy_drafts")
    agent_catalog.SETTINGS_FILE = directory / "agent_capabilities.json"
    neodata_skill.CREDENTIAL_FILE = directory / "neodata_credential.json"
    research_runs.readiness = lambda wait=False: {"ready": False, "reason": "browser fixture"}
    server.CACHE.get_snapshot = fixture_market_snapshot
    server.market_quote_block = lambda question: (None, None)
    server.chat_evidence.collect = lambda *args, **kwargs: ([], [], [])
    server.agent_runtime_ready = lambda: True

    legacy = _create_legacy_fixed_job(store)

    handler = type("FixtureHandler", (server.Handler,), {"log_message": lambda self, *args: None})

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    httpd.daemon_threads = True
    port = httpd.server_port

    def _stop(signum, frame):  # noqa: ARG001 - signal handler signature
        raise SystemExit(0)

    for name in ("SIGTERM", "SIGINT", "SIGHUP"):
        sig = getattr(signal, name, None)
        if sig is not None:
            try:
                signal.signal(sig, _stop)
            except (OSError, ValueError):
                pass

    print("READY port=%d start=%s end=%s legacy=%s" % (
        port, DATA_START, DATA_END, legacy["jobId"]), flush=True)
    try:
        httpd.serve_forever()
    except (KeyboardInterrupt, SystemExit):
        pass
    finally:
        try:
            httpd.server_close()
        except OSError:
            pass
        if os.environ.get('TA_KEEP_BROWSER_FIXTURE') != '1':
            shutil.rmtree(directory, ignore_errors=True)


if __name__ == "__main__":
    main()
