import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.request import Request, ProxyHandler, build_opener

from backend import server
from backend.assistant import sessions as agent_sessions

SECRET = 'FAKE-STREAM-SECRET-123456789'
TEXT = '# 实时回答\n\n' + '在结束前显示。' * 30 + SECRET + '\n尾段'


class PiStream(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        self.rfile.read(int(self.headers['Content-Length']))
        self.server.calls += 1
        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson')
        self.end_headers()

        def send(event):
            self.wfile.write((json.dumps(event, ensure_ascii=False) + '\n').encode())
            self.wfile.flush()

        send({'type': 'delta', 'text': TEXT[:-10]})
        if not self.server.finish.wait(8):
            return
        send({'type': 'delta', 'text': TEXT[-10:]})
        if self.server.fail:
            send({'type': 'error', 'status': 502, 'data': {'code': 'PROVIDER_UNAVAILABLE', 'message': SECRET}})
        else:
            send({'type': 'result', 'data': {'status': 'complete', 'type': 'report', 'sessionId': 'sess-stream',
                  'report': {'detail': TEXT, 'summary': '测试', 'sources': []}}})


class StreamingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.pi = ThreadingHTTPServer(('127.0.0.1', 0), PiStream)
        self.pi.calls, self.pi.fail, self.pi.finish = 0, False, threading.Event()
        self.addCleanup(self.pi.server_close)
        self.addCleanup(self.pi.shutdown)
        threading.Thread(target=self.pi.serve_forever, daemon=True).start()
        self.addCleanup(self.pi.finish.set)
        for name, value in {'PI_AGENT_PORT': self.pi.server_port, 'AGENT_PROVIDERS': Path(self.tmp.name) / 'providers.json',
                            'SESSIONS': agent_sessions.SessionStore(Path(self.tmp.name) / 'sessions')}.items():
            patcher = patch.object(server, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        for name, value in [('market_quote_block', (None, None))]:
            patcher = patch.object(server, name, return_value=value)
            patcher.start()
            self.addCleanup(patcher.stop)
        server.save_provider({'id': 'test', 'type': 'custom', 'name': 'Mock', 'baseUrl': 'http://127.0.0.1:9/v1',
                              'models': ['mock'], 'apiKey': SECRET})
        self.web = ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        self.addCleanup(self.web.server_close)
        self.addCleanup(self.web.shutdown)
        threading.Thread(target=self.web.serve_forever, daemon=True).start()
        self.url = 'http://127.0.0.1:%d/api/agent/message' % self.web.server_port
        self.opener = build_opener(ProxyHandler({}))

    def ask(self):
        return self.opener.open(Request(self.url, data=json.dumps({'message': '测试', 'modelId': 'test:mock',
            'sessionId': 'sess-stream', 'clientMessageId': 'stream-msg-0001', 'skillIds': []}).encode(),
            headers={'Content-Type': 'application/json', 'Accept': 'application/x-ndjson'}), timeout=10)

    def test_deltas_arrive_before_completion_are_scrubbed_and_final_answer_is_persisted_once(self):
        with self.ask() as response:
            self.assertIn('ndjson', response.headers.get('Content-Type'))
            event = json.loads(response.readline())
            while event['type'] in ('start', 'status'):
                event = json.loads(response.readline())
            self.assertEqual(event['type'], 'delta')
            self.assertIn('结束前显示', event['text'])
            self.assertFalse(self.pi.finish.is_set())
            self.pi.finish.set()
            rest = [json.loads(line) for line in response if line.strip()]
        self.assertNotIn(SECRET, json.dumps([event] + rest))
        self.assertEqual(rest[-1]['type'], 'result')
        self.assertTrue(rest[-1]['data']['persisted'])
        self.assertIn('尾段', rest[-1]['data']['report']['detail'])
        with self.ask() as replay:
            payload = json.load(replay)
        self.assertTrue(payload['replayed'])
        self.assertEqual(self.pi.calls, 1)

    def test_retrieval_progress_is_sent_before_slow_data_lookup_finishes(self):
        entered, release = threading.Event(), threading.Event()

        def retrieve(_question):
            entered.set()
            release.wait(5)
            return None, None

        self.pi.finish.set()
        with patch.object(server, "market_quote_block", side_effect=retrieve):
            response = self.ask()
            try:
                self.assertEqual(json.loads(response.readline())["type"], "start")
                self.assertTrue(entered.wait(2))
                self.assertFalse(release.is_set())
            finally:
                release.set()
            events = [json.loads(line) for line in response if line.strip()]
            response.close()
        self.assertTrue(any(e["type"] == "status" for e in events))
        self.assertEqual(events[-1]["type"], "result")

    def test_upstream_failure_stays_an_error_after_partial_deltas(self):
        self.pi.fail = True
        self.pi.finish.set()
        with self.ask() as response:
            events = [json.loads(line) for line in response if line.strip()]
        self.assertEqual(events[-1]['type'], 'error')
        self.assertEqual(events[-1]['data']['code'], 'PROVIDER_UNAVAILABLE')
        self.assertNotIn(SECRET, json.dumps(events))
        self.assertEqual(server.SESSIONS.list(), [])

    def test_client_disconnect_does_not_discard_the_finished_answer_or_repeat_the_model_call(self):
        response = self.ask()
        while json.loads(response.readline())['type'] != 'delta':
            pass
        response.close()
        self.pi.finish.set()
        deadline = time.monotonic() + 4
        while not server.SESSIONS.list() and time.monotonic() < deadline:
            time.sleep(.02)
        self.assertTrue(server.SESSIONS.list())
        with self.ask() as replay:
            self.assertTrue(json.load(replay)['replayed'])
        self.assertEqual(self.pi.calls, 1)
