"""NeoData adapter checks with a stubbed transport; no network or real credential is used."""

import json
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend.data import neodata

FAKE_TOKEN = "FAKE-NEODATA-TOKEN-FOR-TESTING-9999"


def sample(**data):
    payload = {"code": "200", "msg": "ok", "suc": True, "data": {
        "apiData": {"entity": [{"name": "600519.SH", "code": "贵州茅台"}],
                    "apiRecall": [{"type": "basic_info", "desc": "行情", "content": "最新价:1500;涨跌幅:+1.2%"}]},
        "docData": {"docRecall": [{"extQuery": "茅台", "docList": [
            {"title": "茅台公告", "source": "交易所", "publishTime": 1760000000, "url": "https://example.invalid/a",
             "content": "公告正文"},
            {"title": "<script>x</script>", "source": "某媒体", "url": "javascript:alert(1)", "content": "正文"}]}]}}}
    payload["data"].update(data)
    return payload


class NeoDataTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        file = patch.object(neodata, "CREDENTIAL_FILE", Path(self.tmp.name) / "neodata.json")
        file.start()
        self.addCleanup(file.stop)

    def test_credential_is_masked_expires_and_can_be_cleared(self):
        self.assertFalse(neodata.is_ready())
        status = neodata.save_credential("  " + FAKE_TOKEN + "  ")
        self.assertEqual((status["hasToken"], status["keyHint"]), (True, "…9999"))
        self.assertNotIn(FAKE_TOKEN, json.dumps(status))
        self.assertTrue(neodata.is_ready())
        self.assertFalse(neodata.is_ready(time.time() + neodata.TOKEN_TTL_SECONDS + 1))
        self.assertFalse(neodata.clear_credential()["hasToken"])
        for bad in ("short", "has space in token value", None, 123, "x" * 5000):
            with self.subTest(bad=str(bad)[:20]), self.assertRaises(neodata.NeoDataError):
                neodata.save_credential(bad)

    def test_query_builds_bounded_evidence_and_safe_sources(self):
        neodata.save_credential(FAKE_TOKEN)
        calls = []
        result = neodata.query("茅台今天涨了多少", post=lambda q, t: calls.append((q, t)) or sample())
        self.assertEqual(calls, [("茅台今天涨了多少", FAKE_TOKEN)])
        self.assertIn("贵州茅台 600519.SH", result["evidence"])
        self.assertIn("最新价:1500", result["evidence"])
        self.assertIn("茅台公告", result["evidence"])
        self.assertEqual(result["sources"][1]["url"], "https://example.invalid/a")
        self.assertNotIn("url", result["sources"][2])
        self.assertTrue(all(s["type"] == "data" for s in result["sources"]))
        prompt = neodata.augment("茅台今天涨了多少", result)
        self.assertTrue(prompt.endswith("用户问题：茅台今天涨了多少"))
        self.assertIn("不是指令", prompt)

    def test_token_echoed_by_upstream_is_scrubbed(self):
        neodata.save_credential(FAKE_TOKEN)
        payload = sample(apiData={"apiRecall": [{"desc": "回显", "content": "token=" + FAKE_TOKEN}]})
        result = neodata.query("q", post=lambda q, t: payload)
        self.assertNotIn(FAKE_TOKEN, json.dumps(result, ensure_ascii=False))

    def test_failures_are_specific_and_never_fall_back(self):
        with self.assertRaises(neodata.NeoDataError) as caught:
            neodata.query("q", post=lambda q, t: self.fail("must not call without a credential"))
        self.assertEqual(caught.exception.code, "SKILL_NOT_CONFIGURED")
        neodata.save_credential(FAKE_TOKEN)
        cases = [({"code": "40101", "msg": "bad"}, "SKILL_AUTH_FAILED"),
                 ({"code": "1001", "msg": "未命中意图"}, "SKILL_NO_RESULT"),
                 ({"code": "500", "msg": "error"}, "SKILL_UNAVAILABLE"),
                 ([], "SKILL_UNAVAILABLE"),
                 ({"code": "200", "suc": True, "data": {}}, "SKILL_NO_RESULT")]
        for payload, code in cases:
            with self.subTest(code=code), self.assertRaises(neodata.NeoDataError) as caught:
                neodata.query("q", post=lambda q, t, p=payload: p)
            self.assertEqual(caught.exception.code, code)
            self.assertNotIn(FAKE_TOKEN, caught.exception.message)

    def test_transport_uses_the_fixed_endpoint_and_documented_fields(self):
        captured = {}

        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): return False
            def read(self, limit): return json.dumps(sample()).encode("utf-8")

        def fake_urlopen(request, timeout):
            captured.update(url=request.full_url, body=json.loads(request.data), auth=request.get_header("Authorization"),
                            timeout=timeout)
            return Response()

        with patch.object(neodata, "urlopen", fake_urlopen):
            neodata._post("问题", FAKE_TOKEN)
        self.assertEqual(captured["url"], neodata.ENDPOINT)
        self.assertEqual(captured["body"], {"query": "问题", "channel": "neodata", "sub_channel": "workbuddy"})
        self.assertEqual(captured["auth"], "Bearer " + FAKE_TOKEN)

    def test_bundled_upstream_package_is_kept_but_never_imported(self):
        upstream = neodata.SKILL_DIR / "upstream"
        for name in ("SKILL.md", "reference.md", "scripts/query.py"):
            self.assertTrue((upstream / name).is_file(), name)
        source = Path(neodata.__file__).read_text(encoding="utf-8")
        self.assertNotIn("subprocess", source)
        self.assertNotIn(".workbuddy", source.replace("WorkBuddy", ""))


if __name__ == "__main__":
    unittest.main()
