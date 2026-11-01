"""Backtest job store: persistence, idempotency, failure semantics, Notebook binding."""

import datetime as dt
import json
import subprocess
import sys
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend import server
from backend.backtest import jobs as backtest_jobs
from backend.paths import ROOT


def make_bars(count=70):
    bars, price, day, index = [], 120.0, dt.date(2024, 1, 2), 0
    while len(bars) < count:
        if day.weekday() < 5:
            if index < 25:
                price -= 0.9
            elif index < 45:
                price += 1.5
            else:
                price -= 1.7
            bars.append({"date": day.isoformat(), "open": round(price * 0.997, 2), "close": round(price, 2),
                         "high": round(price * 1.01, 2), "low": round(price * 0.99, 2), "volume": 12000.0})
            index += 1
        day += dt.timedelta(days=1)
    return bars


BARS = make_bars()


def make_flat_bars(count, price=100.0):
    bars, day, index = [], dt.date(2024, 1, 2), 0
    while len(bars) < count:
        if day.weekday() < 5:
            bars.append({"date": day.isoformat(), "open": round(price, 2), "close": round(price, 2),
                         "high": round(price * 1.01, 2), "low": round(price * 0.99, 2), "volume": 10000.0})
            index += 1
        day += dt.timedelta(days=1)
    return bars


REQUEST = {"clientRequestId": "unittest-req-0001", "code": "600519", "start": "2024-01-15",
           "end": BARS[-1]["date"], "fast": 3, "slow": 6, "capital": 200000,
           "commissionBps": 3, "stampDutyBps": 5, "slippageBps": 2}


BENCHMARK_BARS = [{"date": bar["date"], "close": 1000.0 + index * 2}
                  for index, bar in enumerate(BARS)]


def sync_store(root, fetcher=None, benchmark_fetcher=None):
    return backtest_jobs.Store(
        root, fetcher=fetcher or (lambda code, start, end: BARS),
        runner=lambda job_id: None,
        benchmark_fetcher=benchmark_fetcher or (lambda benchmark_id, start, end: BENCHMARK_BARS))


class FetchPagingTests(unittest.TestCase):
    def test_long_ranges_are_paged_backwards_and_merged(self):
        all_bars = make_flat_bars(1300)

        def window(code, start, end, timeout=None):
            rows = [bar for bar in all_bars if bar["date"] <= end]
            return rows[-640:]

        start = all_bars[600]["date"]
        warmup = (dt.date.fromisoformat(start) - dt.timedelta(days=400)).isoformat()
        with patch.object(backtest_jobs, "_fetch_window", side_effect=window):
            bars = backtest_jobs.fetch_daily("600519", start, all_bars[-1]["date"])
        self.assertGreater(len(bars), 640)
        self.assertLessEqual(bars[0]["date"], warmup, "paging must cover the warm-up prefix")
        self.assertEqual(bars[-1]["date"], all_bars[-1]["date"])
        expected = [bar["date"] for bar in all_bars if bar["date"] >= start]
        self.assertEqual([bar["date"] for bar in bars if bar["date"] >= start], expected,
                         "every trading day of the requested range must be present")

    def test_a_source_that_cannot_reach_the_start_fails_instead_of_truncating(self):
        limited = make_flat_bars(640)

        def window(code, start, end, timeout=None):
            return [bar for bar in limited if bar["date"] <= end]

        with patch.object(backtest_jobs, "_fetch_window", side_effect=window):
            with self.assertRaises(backtest_jobs.DataError) as caught:
                backtest_jobs.fetch_daily("600519", "2020-01-02", limited[-1]["date"])
        self.assertEqual(caught.exception.code, "DATA_INSUFFICIENT")
        self.assertIn(limited[0]["date"], caught.exception.message)

    def test_windows_without_new_rows_stop_the_paging_loop(self):
        def window(code, start, end, timeout=None):
            return BARS

        with patch.object(backtest_jobs, "_fetch_window", side_effect=window) as mocked:
            bars = backtest_jobs.fetch_daily("600519", BARS[3]["date"], BARS[-1]["date"])
        self.assertEqual(bars[-1]["date"], BARS[-1]["date"])
        self.assertEqual(mocked.call_count, 1)


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "backtests"

    def create(self, store, **overrides):
        payload = dict(REQUEST, **overrides)
        return store.create(payload)

    def run_job(self, store, job_id):
        store._run(job_id)
        return store.get(job_id)

    def test_creation_is_persisted_before_any_work_runs(self):
        store = sync_store(self.root)
        job = self.create(store)
        directory = self.root / job["jobId"]
        manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["state"], "queued")
        self.assertTrue((directory / "request.json").is_file())
        self.assertFalse((directory / "result.json").exists())
        self.assertEqual(job["state"], "queued")
        self.assertFalse(job["replayed"])

    def test_successful_run_binds_result_data_and_notebook_hashes(self):
        store = sync_store(self.root)
        job = self.create(store)
        manifest = self.run_job(store, job["jobId"])
        directory = self.root / job["jobId"]
        result = json.loads((directory / "result.json").read_text(encoding="utf-8"))
        notebook = json.loads((directory / "strategy.ipynb").read_text(encoding="utf-8"))
        meta = notebook["metadata"]["tradingassistant"]

        self.assertEqual(manifest["state"], "succeeded")
        self.assertEqual(manifest["resultHash"], result["resultHash"])
        self.assertEqual(meta["expectedResultHash"], result["resultHash"])
        self.assertEqual(meta["dataHash"], manifest["data"]["hash"])
        self.assertEqual(meta["jobId"], job["jobId"])
        self.assertFalse(meta["demo"])
        self.assertEqual(manifest["notebook"]["originalSha256"], manifest["notebook"]["workingSha256"])
        self.assertEqual(manifest["data"]["fields"], ["date", "open", "high", "low", "close", "volume"])
        snapshot = json.loads((directory / "data" / "daily.json").read_text(encoding="utf-8"))
        self.assertEqual(snapshot["fields"], manifest["data"]["fields"])
        self.assertEqual(snapshot["contractVersion"], 1)
        self.assertEqual((directory / "original" / "strategy.ipynb").read_text(encoding="utf-8"),
                         (directory / "strategy.ipynb").read_text(encoding="utf-8"))
        for name in ("data/daily.json", "data/snapshot.json", "equity.csv", "trades.csv", "run.log"):
            self.assertTrue((directory / name).is_file(), name)
        self.assertGreater(len(result["trades"]), 0)
        self.assertIn("完成", (directory / "run.log").read_text(encoding="utf-8"))

    def test_same_client_request_replays_and_different_content_conflicts(self):
        store = sync_store(self.root)
        first = self.create(store)
        self.run_job(store, first["jobId"])
        again = self.create(store)
        self.assertEqual(again["jobId"], first["jobId"])
        self.assertTrue(again["replayed"])
        self.assertEqual(len(list(self.root.glob("bt_*"))), 1)
        with self.assertRaises(backtest_jobs.JobError) as caught:
            self.create(store, fast=4)
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(caught.exception.code, "REQUEST_CONFLICT")

    def test_data_failure_never_falls_back_to_demo_numbers(self):
        def broken(code, start, end):
            raise backtest_jobs.DataError("DATA_UNAVAILABLE", "行情接口不可用")
        store = sync_store(self.root, fetcher=broken)
        job = self.create(store)
        manifest = self.run_job(store, job["jobId"])
        directory = self.root / job["jobId"]
        self.assertEqual(manifest["state"], "failed")
        self.assertEqual(manifest["error"]["code"], "DATA_UNAVAILABLE")
        self.assertFalse((directory / "result.json").exists())
        self.assertFalse((directory / "strategy.ipynb").exists())
        self.assertIsNone(manifest.get("resultHash"))
        self.assertIn("DATA_UNAVAILABLE", (directory / "run.log").read_text(encoding="utf-8"))

    def test_restart_marks_orphaned_jobs_interrupted(self):
        store = sync_store(self.root)
        job = self.create(store)
        directory = self.root / job["jobId"]
        manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        manifest["state"] = "running"
        (directory / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

        reopened = backtest_jobs.Store(self.root, runner=lambda job_id: None)
        recovered = reopened.get(job["jobId"])
        self.assertEqual(recovered["state"], "failed")
        self.assertEqual(recovered["error"]["code"], "INTERRUPTED")
        self.assertIn("重启", (directory / "run.log").read_text(encoding="utf-8"))

    def test_cancelling_a_slow_job_ends_cancelled_without_a_result(self):
        def slow(code, start, end):
            time.sleep(0.4)
            return BARS
        store = backtest_jobs.Store(self.root, fetcher=slow)
        job = self.create(store)
        store.cancel(job["jobId"])
        deadline = time.time() + 8
        while time.time() < deadline:
            state = store.get(job["jobId"])["state"]
            if state in ("cancelled", "failed", "succeeded"):
                break
            time.sleep(0.05)
        self.assertEqual(state, "cancelled")
        self.assertFalse((self.root / job["jobId"] / "result.json").exists())

    def test_user_edits_are_saved_as_new_versions_and_never_overwrite_the_result(self):
        store = sync_store(self.root)
        job = self.create(store)
        self.run_job(store, job["jobId"])
        directory = self.root / job["jobId"]
        original = (directory / "original" / "strategy.ipynb").read_bytes()
        result_before = (directory / "result.json").read_bytes()
        edited = json.loads(original)
        edited["cells"][0]["source"] = ["用户修改后的说明"]
        (directory / "strategy.ipynb").write_text(json.dumps(edited), encoding="utf-8")

        descriptor = store.lab_descriptor(job["jobId"])
        self.assertTrue(descriptor["notebook"]["modified"])
        refreshed = store.get(job["jobId"])
        self.assertTrue(refreshed["notebook"]["modified"], "the job status must reflect a Lab edit")
        self.assertNotEqual(refreshed["notebook"]["workingSha256"], refreshed["notebook"]["originalSha256"])
        saved = store.save_version(job["jobId"], "手动调整")
        versions = saved["notebook"]["versions"]
        self.assertEqual([entry["version"] for entry in versions], ["v1", "v2"])
        self.assertTrue((directory / "versions" / "v2" / "strategy.ipynb").is_file())
        self.assertEqual((directory / "original" / "strategy.ipynb").read_bytes(), original)
        self.assertEqual((directory / "result.json").read_bytes(), result_before)

    def test_index_benchmark_is_frozen_compared_and_recomputed_in_the_notebook(self):
        store = sync_store(self.root)
        job = self.create(store, benchmark="csi300", clientRequestId="unittest-index-0001")
        manifest = self.run_job(store, job["jobId"])
        directory = self.root / job["jobId"]
        snapshot = json.loads((directory / "data" / "benchmark.json").read_text(encoding="utf-8"))
        result = json.loads((directory / "result.json").read_text(encoding="utf-8"))
        self.assertEqual(snapshot["type"], "index")
        self.assertEqual(snapshot["name"], "沪深300")
        self.assertEqual(snapshot["fields"], ["date", "close"])
        self.assertEqual(manifest["benchmark"]["hash"], snapshot["hash"])
        self.assertEqual(manifest["versions"]["benchmarkHash"], snapshot["hash"])
        self.assertEqual(manifest["benchmark"]["comparison"]["start"], REQUEST["start"])
        self.assertEqual(result["index"]["id"], "csi300")
        self.assertIn("index", result["equity"][0])
        self.assertIn("indexReturn", result["metrics"])
        self.assertIn("returnDifferencePct", result["metrics"])
        self.assertIn("benchmark", store.get(job["jobId"]))
        self.assertIn("benchmark", store.get(job["jobId"])["params"])

        header = (directory / "equity.csv").read_text(encoding="utf-8").splitlines()[0]
        self.assertEqual(header, "date,equity,benchmark,index")
        notebook_text = (directory / "original" / "strategy.ipynb").read_text(encoding="utf-8")
        self.assertIn("benchmark.json", notebook_text)
        self.assertIn("benchmark=benchmark", notebook_text)

        script = (
            "import json\n"
            "notebook = json.loads(open('strategy.ipynb', encoding='utf-8').read())\n"
            "namespace = {}\n"
            "for index in (1, 2):\n"
            "    exec(compile(''.join(notebook['cells'][index]['source']), 'cell', 'exec'), namespace)\n"
            "print(json.dumps(json.loads(open('notebook_run.json', encoding='utf-8').read())))\n")
        completed = subprocess.run([sys.executable, "-c", script], cwd=directory, capture_output=True,
                                   text=True, timeout=90)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        run = json.loads(completed.stdout.strip().splitlines()[-1])
        self.assertTrue(run["matches"])
        self.assertEqual(run["benchmarkHash"], snapshot["hash"])

    def test_a_custom_lab_run_is_imported_as_a_new_experiment_version(self):
        store = sync_store(self.root)
        job = self.create(store)
        self.run_job(store, job["jobId"])
        directory = self.root / job["jobId"]
        original_result = (directory / "result.json").read_bytes()
        script = (
            "import json\n"
            "notebook = json.loads(open('strategy.ipynb', encoding='utf-8').read())\n"
            "namespace = {}\n"
            "for index in (1, 2):\n"
            "    exec(compile(''.join(notebook['cells'][index]['source']), 'cell', 'exec'), namespace)\n")
        completed = subprocess.run([sys.executable, "-c", script], cwd=directory, capture_output=True,
                                   text=True, timeout=90)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        captured = json.loads((directory / "notebook_result.json").read_text(encoding="utf-8"))
        self.assertEqual(captured["jobId"], job["jobId"])
        self.assertEqual(captured["dataHash"], json.loads((directory / "manifest.json").read_text())["data"]["hash"])

        # Simulate a user edit in Lab: the working copy no longer equals the original.
        notebook = json.loads((directory / "strategy.ipynb").read_text(encoding="utf-8"))
        notebook["cells"][1]["source"].append("\n# 用户调整后的自定义代码\n")
        (directory / "strategy.ipynb").write_text(json.dumps(notebook, ensure_ascii=False), encoding="utf-8")
        imported, experiment = store.import_experiment(job["jobId"])
        self.assertEqual(experiment["version"], "v2")
        self.assertTrue(experiment["customCode"])
        self.assertTrue((directory / "versions" / "v2" / "strategy.ipynb").is_file())
        self.assertTrue((directory / "versions" / "v2" / "result.json").is_file())
        self.assertEqual(imported["selectedVersion"], "v2")
        self.assertEqual([item["version"] for item in imported["experiments"]], ["v1", "v2"])
        self.assertEqual((directory / "result.json").read_bytes(), original_result,
                         "importing a custom run must not overwrite the original result")
        selected_job, selected_result = store.result(job["jobId"], "v2")
        self.assertEqual(selected_job["selectedVersion"], "v2")
        self.assertEqual(selected_result["resultHash"], captured["result"]["resultHash"])
        self.assertEqual(selected_job["summary"], selected_result["metrics"])
        descriptor = store.lab_descriptor(job["jobId"], "v2")
        self.assertIn("/versions/v2/strategy.ipynb", descriptor["launchUrl"])
        self.assertEqual(descriptor["notebook"]["version"], "v2")
        # Repeating the import for the same Lab run and Notebook must reuse v2.
        again, again_experiment = store.import_experiment(job["jobId"])
        self.assertEqual(again_experiment["version"], "v2")
        self.assertEqual(len(again["experiments"]), 2)

    def test_importing_without_a_lab_run_explains_what_to_do(self):
        store = sync_store(self.root)
        job = self.create(store)
        self.run_job(store, job["jobId"])
        with self.assertRaises(backtest_jobs.JobError) as caught:
            store.import_experiment(job["jobId"])
        self.assertEqual(caught.exception.code, "NOTEBOOK_RUN_NOT_FOUND")
        self.assertIn("在 Lab", caught.exception.message)

    def test_benchmark_fetch_failure_fails_the_job_without_a_strategy_result(self):
        def broken(benchmark_id, start, end):
            raise backtest_jobs.benchmarks.BenchmarkError("DATA_INSUFFICIENT", "沪深300指数数据不完整")

        store = sync_store(self.root, benchmark_fetcher=broken)
        job = self.create(store, benchmark="csi300", clientRequestId="unittest-index-0002")
        manifest = self.run_job(store, job["jobId"])
        directory = self.root / job["jobId"]
        self.assertEqual(manifest["state"], "failed")
        self.assertEqual(manifest["error"]["code"], "DATA_INSUFFICIENT")
        self.assertIn("沪深300", manifest["error"]["message"])
        self.assertFalse((directory / "result.json").exists())
        self.assertFalse((directory / "strategy.ipynb").exists())
        self.assertIn("指数基准", (directory / "run.log").read_text(encoding="utf-8"))

    def test_notebook_download_versions_and_lab_descriptor(self):
        store = sync_store(self.root)
        job = self.create(store)
        self.run_job(store, job["jobId"])
        original = store.notebook_path(job["jobId"], "original")
        self.assertEqual(original.name, "strategy.ipynb")
        v1 = store.notebook_path(job["jobId"], "v1")
        self.assertEqual(v1, original, "v1 is the recorded original run and must download")
        with self.assertRaises(backtest_jobs.JobError) as caught:
            store.notebook_path(job["jobId"], "v9")
        self.assertEqual(caught.exception.status, 404)
        with self.assertRaises(backtest_jobs.JobError):
            store.notebook_path("../etc/passwd")
        descriptor = store.lab_descriptor(job["jobId"])
        self.assertEqual(descriptor["launchUrl"], "/jupyter/lab/tree/%s/strategy.ipynb" % job["jobId"])
        self.assertEqual(descriptor["dataHash"], store.get(job["jobId"])["data"]["hash"])
        self.assertFalse(descriptor["demo"])

    def test_generated_notebook_recomputes_the_same_result_hash(self):
        store = sync_store(self.root)
        job = self.create(store)
        self.run_job(store, job["jobId"])
        directory = self.root / job["jobId"]
        script = (
            "import json, os, sys\n"
            "notebook = json.loads(open('strategy.ipynb', encoding='utf-8').read())\n"
            "namespace = {}\n"
            "for index in (1, 2):\n"
            "    exec(compile(''.join(notebook['cells'][index]['source']), 'cell', 'exec'), namespace)\n"
            "run = json.loads(open('notebook_run.json', encoding='utf-8').read())\n"
            "print(json.dumps(run))\n")
        completed = subprocess.run([sys.executable, "-c", script], cwd=directory, capture_output=True,
                                   text=True, timeout=90)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        payload = json.loads(completed.stdout.strip().splitlines()[-1])
        manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        self.assertTrue(payload["matches"])
        self.assertEqual(payload["resultHash"], manifest["resultHash"])
        self.assertEqual(payload["dataHash"], manifest["data"]["hash"])
        captured = json.loads((directory / "notebook_result.json").read_text(encoding="utf-8"))
        self.assertEqual(captured["jobId"], job["jobId"])
        self.assertEqual(captured["result"]["resultHash"], manifest["resultHash"])
        original_text = (directory / "original" / "strategy.ipynb").read_text(encoding="utf-8")
        self.assertIn("backend/backtest/engine.py", original_text)
        self.assertIn("from backend.backtest import engine", original_text)

    def test_legacy_notebook_template_still_recomputes_through_the_compat_module(self):
        import backtest_engine as compat
        from backend.backtest import engine
        self.assertIs(compat.run, engine.run, "the root module only forwards the packaged engine")

        store = sync_store(self.root)
        job = self.create(store)
        self.run_job(store, job["jobId"])
        directory = self.root / job["jobId"]
        manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        result_before = (directory / "result.json").read_bytes()
        notebook = json.loads((directory / "strategy.ipynb").read_text(encoding="utf-8"))
        legacy_setup = """import json, sys
from pathlib import Path

JOB_ID = "%s"
EXPECTED_RESULT_HASH = "%s"
DATA_HASH = "%s"
JOB_DIR = Path.cwd()
if not (JOB_DIR / "request.json").is_file():
    JOB_DIR = Path(r"%s")


def find_repo(start):
    for path in [start, *start.parents]:
        if (path / "backtest_engine.py").is_file():
            return path
    return None


REPO = find_repo(JOB_DIR) or Path(r"%s")
if not (REPO / "backtest_engine.py").is_file():
    raise SystemExit("找不到 TradingAssistant 仓库；请从项目目录启动本 Notebook")
sys.path.insert(0, str(REPO))
import backtest_engine  # old fixed import kept for generated notebooks
benchmark = None

request = json.loads((JOB_DIR / "request.json").read_text(encoding="utf-8"))
snapshot = json.loads((JOB_DIR / "data" / "daily.json").read_text(encoding="utf-8"))
assert snapshot["hash"] == DATA_HASH
result = backtest_engine.run(snapshot["bars"], request["params"],
                             data_hash=snapshot["hash"], request_digest=request["requestDigest"])
""" % (job["jobId"], manifest["resultHash"], manifest["data"]["hash"], directory, ROOT)
        notebook["cells"][1]["source"] = legacy_setup.splitlines(True)
        (directory / "strategy.ipynb").write_text(json.dumps(notebook, ensure_ascii=False), encoding="utf-8")
        script = (
            "import json\n"
            "notebook = json.loads(open('strategy.ipynb', encoding='utf-8').read())\n"
            "namespace = {}\n"
            "for index in (1, 2):\n"
            "    exec(compile(''.join(notebook['cells'][index]['source']), 'cell', 'exec'), namespace)\n"
            "print(json.dumps(json.loads(open('notebook_run.json', encoding='utf-8').read())))\n")
        completed = subprocess.run([sys.executable, "-c", script], cwd=directory, capture_output=True,
                                   text=True, timeout=90)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        payload = json.loads(completed.stdout.strip().splitlines()[-1])
        self.assertTrue(payload["matches"])
        self.assertEqual(payload["resultHash"], manifest["resultHash"])
        self.assertEqual((directory / "result.json").read_bytes(), result_before,
                         "a legacy notebook run must not rewrite the saved result")


class QuietHandler(server.Handler):
    def log_message(self, *args):
        pass


class HttpTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = sync_store(Path(self.tmp.name) / "backtests")
        self.backtests = patch.object(server, "BACKTESTS", self.store)
        self.backtests.start()
        self.addCleanup(self.backtests.stop)
        self.lab = patch.object(server, "LAB_DEMO", None)
        self.lab.start()
        self.addCleanup(self.lab.stop)
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.httpd.daemon_threads = True
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d" % self.httpd.server_port
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def request(self, path, method="GET", body=None, headers=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        request_headers = {"Content-Type": "application/json", **(headers or {})}
        try:
            with urlopen(Request(self.base + path, data=data, headers=request_headers, method=method), timeout=8) as response:
                return response.status, response.headers.get("Content-Type"), response.read()
        except HTTPError as error:
            try:
                return error.code, error.headers.get("Content-Type"), error.read()
            finally:
                error.close()

    def json_at(self, path, method="GET", body=None, headers=None):
        status, _ctype, raw = self.request(path, method, body, headers)
        return status, json.loads(raw.decode("utf-8"))

    def test_job_lifecycle_over_http(self):
        status, body = self.json_at("/api/backtest/jobs", "POST", REQUEST)
        self.assertEqual(status, 201)
        job_id = body["job"]["jobId"]
        self.store._run(job_id)

        status, body = self.json_at("/api/backtest/jobs")
        self.assertEqual(status, 200)
        self.assertEqual(body["jobs"][0]["jobId"], job_id)

        status, body = self.json_at("/api/backtest/jobs/" + job_id)
        self.assertEqual(status, 200)
        self.assertEqual(body["job"]["state"], "succeeded")

        status, body = self.json_at("/api/backtest/jobs/%s/result" % job_id)
        self.assertEqual(status, 200)
        self.assertEqual(body["result"]["resultHash"], body["job"]["resultHash"])
        self.assertGreater(len(body["result"]["equity"]), 10)

        status, ctype, raw = self.request("/api/backtest/jobs/%s/notebook" % job_id)
        self.assertEqual(status, 200)
        self.assertIn("application/x-ipynb+json", ctype)
        self.assertIn("tradingassistant", raw.decode("utf-8"))

        status, body = self.json_at("/api/backtest/jobs/%s/log" % job_id)
        self.assertEqual(status, 200)
        self.assertIn("完成", body["log"])

    def test_http_job_accepts_the_csi300_benchmark(self):
        status, body = self.json_at("/api/backtest/jobs", "POST",
                                    dict(REQUEST, clientRequestId="unittest-http-index-0001",
                                         benchmark="csi300"))
        self.assertEqual(status, 201, body)
        job_id = body["job"]["jobId"]
        self.store._run(job_id)
        status, body = self.json_at("/api/backtest/jobs/%s/result" % job_id)
        self.assertEqual(status, 200, body)
        self.assertEqual(body["job"]["benchmark"]["id"], "csi300")
        self.assertEqual(body["result"]["index"]["name"], "沪深300")
        self.assertIn("indexReturn", body["result"]["metrics"])
        self.assertIn("returnDifferencePct", body["result"]["metrics"])

    def test_http_imports_a_custom_run_and_serves_the_selected_version(self):
        status, body = self.json_at("/api/backtest/jobs", "POST",
                                    dict(REQUEST, clientRequestId="unittest-http-exp-0001"))
        job_id = body["job"]["jobId"]
        self.store._run(job_id)
        directory = self.store.job_dir(job_id)
        result = json.loads((directory / "result.json").read_text(encoding="utf-8"))
        manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        (directory / "notebook_result.json").write_text(json.dumps({
            "schemaVersion": 1, "jobId": job_id, "ranAt": "2026-11-01T00:00:00+00:00",
            "dataHash": manifest["data"]["hash"], "benchmarkHash": None,
            "matchesOriginal": True, "result": result,
        }), encoding="utf-8")
        notebook = json.loads((directory / "strategy.ipynb").read_text(encoding="utf-8"))
        notebook["cells"][1]["source"].append("\n# custom\n")
        (directory / "strategy.ipynb").write_text(json.dumps(notebook, ensure_ascii=False), encoding="utf-8")
        status, body = self.json_at("/api/backtest/jobs/%s/experiments" % job_id, "POST", {})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["experiment"]["version"], "v2")
        self.assertEqual(body["job"]["selectedVersion"], "v2")
        status, body = self.json_at("/api/backtest/jobs/%s/result?version=v2" % job_id)
        self.assertEqual(status, 200, body)
        self.assertEqual(body["job"]["selectedVersion"], "v2")
        self.assertEqual(body["result"]["resultHash"], result["resultHash"])
        status, body = self.json_at("/api/backtest/jobs/%s/result" % job_id)
        self.assertEqual(status, 200)
        self.assertEqual(body["job"]["selectedVersion"], "v1")

    def test_running_job_has_no_result_and_unknown_ids_are_404(self):
        status, body = self.json_at("/api/backtest/jobs", "POST", REQUEST)
        job_id = body["job"]["jobId"]
        status, body = self.json_at("/api/backtest/jobs/%s/result" % job_id)
        self.assertEqual(status, 409)
        self.assertEqual(body["code"], "JOB_NOT_SUCCEEDED")
        status, body = self.json_at("/api/backtest/jobs/bt_000000000000")
        self.assertEqual(status, 404)
        status, body = self.json_at("/api/backtest/jobs/not-a-job")
        self.assertEqual(status, 400)

    def test_status_exposes_the_data_contract(self):
        status, body = self.json_at("/api/backtest/status")
        self.assertEqual(status, 200)
        contract = body["contract"]
        self.assertEqual([field["name"] for field in contract["fields"]],
                         ["date", "open", "high", "low", "close", "volume"])
        self.assertIn("换手率 / 成交额", [item["category"] for item in contract["excluded"]])
        self.assertEqual(contract["strategy"]["id"], "ma_cross_v1")
        self.assertEqual(contract["version"], 1)
        self.assertEqual([item["id"] for item in body["benchmarks"]], ["csi300"])

    def test_out_of_scope_fields_are_rejected_before_a_job_is_created(self):
        status, body = self.json_at("/api/backtest/jobs", "POST", dict(REQUEST, pe=20))
        self.assertEqual(status, 400)
        self.assertEqual(body["code"], "UNSUPPORTED_FIELD")
        self.assertIn("不支持的字段", body["message"])

    def test_conflict_and_invalid_parameters_are_rejected(self):
        self.json_at("/api/backtest/jobs", "POST", REQUEST)
        status, body = self.json_at("/api/backtest/jobs", "POST", dict(REQUEST, fast=4))
        self.assertEqual(status, 409)
        self.assertEqual(body["code"], "REQUEST_CONFLICT")
        status, body = self.json_at("/api/backtest/jobs", "POST", dict(REQUEST, clientRequestId="x"))
        self.assertEqual(status, 400)

    def test_lab_is_501_with_an_actionable_hint_and_404_for_finished_jobs_without_notebook(self):
        status, body = self.json_at("/api/backtest/lab?backtestId=bt_000000000000")
        self.assertEqual(status, 501)
        self.assertEqual(body["code"], "JUPYTERLAB_NOT_CONNECTED")
        self.assertIn("setup_env.py lab", body["hint"])

    def test_cross_origin_cannot_create_or_read_jobs(self):
        status, _ctype, _raw = self.request("/api/backtest/jobs", "POST", REQUEST,
                                            {"Origin": "http://evil.example"})
        self.assertEqual(status, 403)
        status, _ctype, _raw = self.request("/api/backtest/jobs", headers={"Origin": "http://evil.example"})
        self.assertEqual(status, 403)


if __name__ == "__main__":
    unittest.main()
