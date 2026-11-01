import json
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend import server

FAKE_KEY = "sk-FAKE-KEY-FOR-TESTING-1234"


def provider(**overrides):
    data = {"id": "p1", "type": "deepseek", "name": "DeepSeek", "baseUrl": "https://api.deepseek.com/v1",
            "models": [" deepseek-chat", "deepseek-reasoner", "deepseek-chat", ""], "apiKey": FAKE_KEY}
    data.update(overrides)
    return data


class ProviderStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.patch = patch.object(server, "AGENT_PROVIDERS", Path(self.tmp.name) / "agent_providers.json")
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        self.tmp.cleanup()

    def test_key_is_stored_locally_but_never_returned(self):
        saved = server.save_provider(provider())
        self.assertNotIn("apiKey", saved)
        self.assertTrue(saved["hasKey"])
        self.assertEqual(saved["keyHint"], "…1234")
        self.assertEqual(saved["models"], ["deepseek-chat", "deepseek-reasoner"])
        self.assertEqual(server.load_providers()[0]["apiKey"], FAKE_KEY)
        self.assertNotIn(FAKE_KEY, json.dumps(server.list_models()))

    def test_blank_key_on_edit_keeps_existing_and_clear_removes_it(self):
        server.save_provider(provider())
        server.save_provider(provider(name="DeepSeek 主账号", apiKey=""))
        self.assertEqual(server.load_providers()[0]["apiKey"], FAKE_KEY)
        self.assertEqual(server.load_providers()[0]["name"], "DeepSeek 主账号")
        self.assertFalse(server.save_provider(provider(apiKey="", clearKey=True))["hasKey"])

    def test_rejects_invalid_input(self):
        for bad in ({"baseUrl": "ftp://x"}, {"models": []}, {"models": ["a b"]}, {"name": ""},
                    {"id": "../x"}, {"apiKey": "has space"}):
            with self.assertRaises(server.InvalidInput):
                server.save_provider(provider(**bad))
        self.assertEqual(server.load_providers(), [])

    def test_http_rejects_cross_site_writes(self):
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        base = "http://127.0.0.1:%d" % httpd.server_port

        def post(origin):
            headers = {"Content-Type": "application/json"}
            if origin:
                headers["Origin"] = origin
            body = json.dumps({"provider": provider()}).encode()
            try:
                with urlopen(Request(base + "/api/agent/providers", data=body, headers=headers)) as res:
                    return res.status, json.load(res)
            except HTTPError as err:
                return err.code, json.load(err)
        try:
            self.assertEqual(post("https://evil.example")[0], 403)
            self.assertEqual(server.load_providers(), [])
            status, data = post(base)
            self.assertEqual(status, 200)
            self.assertNotIn(FAKE_KEY, json.dumps(data))
            with urlopen(base + "/api/agent/providers") as res:
                self.assertNotIn(FAKE_KEY, res.read().decode())
        finally:
            httpd.shutdown()
            httpd.server_close()


if __name__ == "__main__":
    unittest.main()
