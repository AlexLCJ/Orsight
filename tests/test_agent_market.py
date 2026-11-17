"""Catalog and loopback-only HTTP checks; no upstream plugins or models run."""

import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend import server
from backend.assistant import catalog as catalog


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        settings = patch.object(catalog, "SETTINGS_FILE", Path(self.tmp.name) / "capabilities.json")
        settings.start()
        self.addCleanup(settings.stop)
        imports = patch.object(catalog.agent_skills, "IMPORT_DIR", Path(self.tmp.name) / "imported")
        imports.start()
        self.addCleanup(imports.stop)

    def test_counts_and_stable_unique_roles(self):
        result = catalog.list_catalog("agents")
        self.assertEqual(result["counts"], {"teams": 1, "agents": 1, "skills": 3, "mcp": 1, "tools": 6})
        ids = [entry["id"] for entry in result["items"]]
        self.assertEqual(ids, ["default-assistant"])
        self.assertEqual(ids[0], "default-assistant")

    def test_four_teams_reuse_exactly_twelve_members(self):
        full = catalog.get_entry("teams", "full-research")
        self.assertEqual([team["id"] for team in full["teams"]], ["analysts", "researchers", "trading", "risk"])
        self.assertEqual([len(team["memberIds"]) for team in full["teams"]], [4, 3, 1, 4])
        members = [member["id"] for member in full["members"]]
        self.assertEqual(len(members), 12)
        self.assertEqual(len(set(members)), 12)
        for member in full["members"]:
            canonical = catalog.get_entry("agents", member["id"])
            self.assertEqual(member["description"], canonical["description"])
            self.assertEqual(member["sourcePath"], canonical["sourcePath"])
            self.assertEqual(len(canonical["teams"]), 1)
            self.assertIn(member["id"], canonical["teams"][0]["memberIds"])

    def test_each_role_has_business_inputs_outputs_dependencies_and_limits(self):
        for entry in catalog.list_catalog("agents")["items"]:
            with self.subTest(entry=entry["id"]):
                for key in ("description", "inputs", "outputs", "dependencies", "limitations", "permissions", "modelPolicy"):
                    self.assertTrue(entry[key], key)
        for role in ("ta-research-manager", "ta-trader", "ta-risk-aggressive", "ta-portfolio-manager"):
            self.assertEqual(catalog.get_entry("agents", role)["runMode"], "team_context")

    def test_returns_detached_metadata_not_mutable_registry_references(self):
        entry = catalog.get_entry("teams", "analysts")
        entry["memberIds"].clear()
        entry["members"][0]["inputs"].clear()
        entry["source"]["version"] = "changed"
        fresh = catalog.get_entry("teams", "analysts")
        self.assertEqual(len(fresh["memberIds"]), 4)
        self.assertTrue(fresh["members"][0]["inputs"])
        self.assertNotEqual(fresh["source"]["version"], "changed")

    def test_default_availability_needs_model_configuration_and_runtime(self):
        for configured, ready, expected in ((False, False, "unconfigured"), (False, True, "unconfigured"),
                                             (True, False, "error"), (True, True, "available")):
            with self.subTest(configured=configured, ready=ready):
                entry = catalog.get_entry("agents", "default-assistant", configured=configured, runtime_ready=ready)
                self.assertEqual(entry["status"], expected)
                self.assertEqual(entry["selectable"], expected == "available")

    def test_ready_state_is_labelled_and_not_read_as_an_internal_term(self):
        self.assertEqual(catalog.STATUSES["available"], "可使用")
        entry = catalog.get_entry("agents", "default-assistant", configured=True, runtime_ready=True)
        self.assertEqual(entry["statusLabel"], "可使用")

    def test_pending_capabilities_never_become_available_from_model_settings(self):
        for kind in catalog.KINDS:
            for entry in catalog.list_catalog(kind, configured=True, runtime_ready=True)["items"]:
                if entry["id"] == "default-assistant" or entry.get("executor") or entry.get("implemented"):
                    continue
                self.assertEqual(entry["status"], "unadapted")
                self.assertFalse(entry["available"])
                self.assertFalse(entry["selectable"])
                self.assertNotIn("adapter", entry)

    def test_default_is_pinned_even_when_research_filters_have_no_matches(self):
        result = catalog.list_catalog("agents", query="DOES-NOT-EXIST", status="unadapted")
        self.assertEqual(result["items"], [])
        self.assertEqual(result["defaultAgent"]["id"], "default-assistant")

    def test_search_matches_business_name_id_and_verified_source(self):
        self.assertEqual(catalog.list_catalog("agents", query="基本面")["items"], [])
        for query in ("基本面", "TA-RISK-", "风控", "TradingAgents", "完整投研专家团"):
            self.assertEqual([entry["id"] for entry in catalog.list_catalog("teams", query=query)["items"]], ["full-research"])
        self.assertEqual(len(catalog.list_catalog("skills", query="ANTHROPIC")["items"]), 2)
        self.assertEqual([e["id"] for e in catalog.list_catalog("skills", query="NeoData")["items"]][0], "neodata-financial-search")
        self.assertEqual([e["id"] for e in catalog.list_catalog("skills", query="可比公司")["items"]], ["comps-analysis"])
        self.assertEqual(catalog.list_catalog("teams", status="available")["total"], 0)

    def test_team_directory_does_not_offer_internal_groups_as_independent_teams(self):
        teams = catalog.list_catalog("teams")["items"]
        self.assertEqual([(e["id"], e["name"]) for e in teams], [("full-research", "TradingAgents")])
        full = catalog.get_entry("teams", "full-research")
        for group in full["teams"]:
            self.assertEqual(catalog.get_entry("teams", group["id"])["memberIds"], group["memberIds"])

    def test_rejects_invalid_filters_and_paths(self):
        for kwargs in ({"kind": "arbitrary"}, {"kind": []}, {"query": "x" * 101}, {"query": []},
                       {"status": "connected"}, {"status": []}):
            with self.subTest(kwargs=kwargs), self.assertRaises(catalog.CatalogError) as error:
                catalog.list_catalog(**kwargs)
            self.assertEqual(error.exception.status, 400)
        for value in ("../../secret", "", "bad%2fid", []):
            with self.subTest(value=value), self.assertRaises(catalog.CatalogError) as error:
                catalog.get_entry("agents", value)
            self.assertEqual(error.exception.status, 400)
        with self.assertRaises(catalog.CatalogError) as error:
            catalog.get_entry("agents", "unknown")
        self.assertEqual(error.exception.status, 404)

    def test_financial_references_keep_verified_versions_and_honest_status(self):
        for entry in catalog.list_catalog("skills")["items"]:
            if entry.get("executor"):
                continue
            self.assertEqual(entry["source"]["url"], "https://github.com/anthropics/financial-services")
            self.assertEqual(entry["source"]["version"], "574ed3624aebd0418c7e96cd101262f30210ab26")
            self.assertEqual(entry["source"]["license"], "Apache-2.0")
            self.assertIn("未安装", entry["statusReason"])
        member = catalog.get_entry("agents", "ta-trader")
        self.assertEqual(member["source"]["version"], "e8f5503e9b86d5c2710b0c76b1f686703968c9df")

    def test_default_selection_and_legacy_empty_scope_remain_supported(self):
        for payload in ({}, {"harnessId": "pi", "mode": "general", "capabilities": []},
                        {"executorType": "agent", "executorId": "default-assistant", "skillIds": []}):
            self.assertEqual(catalog.validate_selection(payload)["executorId"], "default-assistant")

    def test_known_pending_executors_never_fall_back_to_default(self):
        for kind in ("agents", "teams"):
            for entry in catalog.list_catalog(kind)["items"]:
                if entry["id"] == "default-assistant":
                    continue
                with self.subTest(entry=entry["id"]), self.assertRaises(catalog.CatalogError) as error:
                    catalog.validate_selection({"executorType": "agent" if kind == "agents" else "team", "executorId": entry["id"]})
                self.assertEqual(error.exception.code, "MODE_NOT_CONNECTED")
                self.assertEqual(error.exception.status, 501)

    def test_rejects_incomplete_unknown_or_malformed_executor_fields(self):
        for payload in ({"executorId": "default-assistant"}, {"executorType": "agent"},
                        {"executorType": None, "executorId": None}, {"executorType": []},
                        {"executorType": "tool", "executorId": "external-data"},
                        {"executorType": "agent", "executorId": "unknown"},
                        {"executorType": "agent", "executorId": "../default-assistant"}):
            with self.subTest(payload=payload), self.assertRaises(catalog.CatalogError) as error:
                catalog.validate_selection(payload)
            self.assertEqual(error.exception.status, 400)

    def test_rejects_skills_and_legacy_tags_instead_of_ignoring_them(self):
        for skills in (["earnings-analysis"], ["neodata-financial-search", "comps-analysis"]):
            with self.subTest(skills=skills):
                self.assertEqual(catalog.validate_selection({"skillIds": skills})["skillIds"], skills)
        catalog.set_enabled("skills", "comps-analysis", False)
        with self.assertRaises(catalog.CatalogError) as disabled:
            catalog.validate_selection({"skillIds": ["comps-analysis"]})
        self.assertEqual((disabled.exception.status, disabled.exception.code), (409, "SKILL_DISABLED"))
        catalog.set_enabled("skills", "comps-analysis", True)
        for payload in ({"harnessId": "tradingagents"},
                        {"mode": "deep_research"}, {"capabilities": [{"kind": "skill", "id": "company-research"}]}):
            with self.subTest(payload=payload), self.assertRaises(catalog.CatalogError) as error:
                catalog.validate_selection(payload)
            self.assertEqual(error.exception.code, "MODE_NOT_CONNECTED")
        for payload in ({"skillIds": ["unknown"]}, {"skillIds": None}, {"skillIds": [{}]},
                        {"skillIds": ["earnings-analysis"] * 2}, {"capabilities": {}},
                        {"capabilities": [{"id": "x", "kind": ["skill"]}]},
                        {"capabilities": [{"kind": "skill", "id": "x", "permission": "shell"}]},
                        {"harnessId": []}, {"mode": {}}):
            with self.subTest(payload=payload), self.assertRaises(catalog.CatalogError) as error:
                catalog.validate_selection(payload)
            self.assertEqual(error.exception.status, 400)

    def test_neodata_is_on_by_default_and_the_switch_is_persisted(self):
        entry = catalog.get_entry("skills", "neodata-financial-search", skills_ready={"neodata-financial-search": True})
        self.assertEqual((entry["enabled"], entry["toggleable"], entry["status"]), (True, True, "available"))
        missing = catalog.get_entry("skills", "neodata-financial-search")
        self.assertEqual(missing["status"], "unconfigured")
        self.assertEqual(catalog.validate_selection({"skillIds": ["neodata-financial-search"]})["skillIds"],
                         ["neodata-financial-search"])
        catalog.set_enabled("skills", "neodata-financial-search", False)
        off = catalog.get_entry("skills", "neodata-financial-search", skills_ready={"neodata-financial-search": True})
        self.assertEqual((off["enabled"], off["status"]), (False, "disabled"))
        with self.assertRaises(catalog.CatalogError) as caught:
            catalog.validate_selection({"skillIds": ["neodata-financial-search"]})
        self.assertEqual((caught.exception.status, caught.exception.code), (409, "SKILL_DISABLED"))
        catalog.set_enabled("skills", "neodata-financial-search", True)
        self.assertTrue(catalog.is_enabled("neodata-financial-search"))

    def test_only_adapted_entries_can_be_switched(self):
        for kind, entry_id, value in (("agents", "ta-trader", False), ("teams", "analysts", False),
                                      ("agents", "default-assistant", False), ("mcp", "qq-mail", True),
                                      ("tools", "external-data", True), ("skills", "neodata-financial-search", "yes")):
            with self.subTest(entry=entry_id), self.assertRaises(catalog.CatalogError):
                catalog.set_enabled(kind, entry_id, value)
        for kind, entry_id in (("skills", "earnings-analysis"), ("skills", "comps-analysis"), ("teams", "full-research"),
                               ("agents", "ta-news"), ("tools", "market-snapshot"),
                               ("tools", "company-facts"), ("tools", "search-documents")):
            with self.subTest(switchable=entry_id):
                catalog.set_enabled(kind, entry_id, False)
                self.assertFalse(catalog.is_enabled(entry_id))
                catalog.set_enabled(kind, entry_id, True)

    def test_at_least_one_analyst_stays_enabled_and_disabled_ones_leave_the_run(self):
        for role in ("ta-technical", "ta-sentiment", "ta-news"):
            catalog.set_enabled("agents", role, False)
        self.assertEqual(catalog.enabled_analysts(), ["fundamentals"])
        with self.assertRaises(catalog.CatalogError) as last:
            catalog.set_enabled("agents", "ta-fundamentals", False)
        self.assertEqual((last.exception.status, last.exception.code), (409, "LAST_ANALYST"))
        entry = catalog.get_entry("agents", "ta-news", research={"ready": True})
        self.assertEqual((entry["status"], entry["toggleable"]), ("disabled", True))
        catalog.set_enabled("teams", "full-research", False)
        team = catalog.get_entry("teams", "full-research", configured=True, research={"ready": True})
        self.assertEqual((team["status"], team["selectable"]), ("disabled", False))

    def test_method_skills_expose_triggers_and_configuration_requests_match_aliases(self):
        entry = catalog.get_entry("skills", "earnings-analysis")
        self.assertEqual((entry["status"], entry["executor"]), ("available", "method"))
        self.assertIn("财报", entry["triggers"])
        self.assertEqual([e["id"] for _k, e in catalog.match_entries("帮我启用财报分析 Skill")], ["earnings-analysis"])
        self.assertEqual([e["id"] for _k, e in catalog.match_entries("关闭情绪分析师")], ["ta-sentiment"])
        self.assertEqual(catalog.match_entries("今天天气怎么样"), [])

    def test_invalid_or_missing_catalog_does_not_break_the_default_execution_contract(self):
        for error in (OSError("missing fixture"), ValueError("broken fixture"), TypeError("wrong fixture")):
            with self.subTest(error=type(error).__name__), patch.object(catalog, "_DATA", None), \
                    patch.object(catalog, "_INDEX", {}), patch.object(catalog, "_read_manifest", side_effect=error):
                self.assertEqual(catalog.validate_selection({})["executorId"], "default-assistant")
                with self.assertRaises(catalog.CatalogError) as caught:
                    catalog.list_catalog("agents")
                self.assertEqual(caught.exception.status, 503)
                self.assertNotIn("fixture", caught.exception.message)
                with self.assertRaises(catalog.CatalogError):
                    catalog.validate_selection({"executorType": "team", "executorId": "full-research"})


class QuietHandler(server.Handler):
    def log_message(self, *args):
        pass


class RuntimeReadinessTests(unittest.TestCase):
    def test_health_probe_is_bounded_and_only_targets_the_fixed_local_runtime(self):
        with patch.object(server.http.client, "HTTPConnection") as connection:
            response = connection.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = b'{"service":"tradingassistant-agent","status":"ok"}'
            self.assertTrue(server.agent_runtime_ready())
            connection.assert_called_once_with(server.PI_AGENT_HOST, server.PI_AGENT_PORT, timeout=0.4)
            connection.return_value.request.assert_called_once_with("GET", "/health")
            response.read.assert_called_once_with(4097)
            connection.return_value.close.assert_called_once()

    def test_wrong_or_malformed_health_response_is_not_available(self):
        for raw in (b"not json", b"[]", b'{"service":"other","status":"ok"}',
                    b'{"service":"tradingassistant-agent","status":"failed"}', b"x" * 4097):
            with self.subTest(raw=raw[:60]), patch.object(server.http.client, "HTTPConnection") as connection:
                response = connection.return_value.getresponse.return_value
                response.status, response.read.return_value = 200, raw
                self.assertFalse(server.agent_runtime_ready())
                connection.return_value.close.assert_called_once()

    def test_runtime_connection_failure_is_a_status_not_an_exception(self):
        with patch.object(server.http.client, "HTTPConnection") as connection:
            connection.return_value.request.side_effect = OSError("test fixture connection failure")
            self.assertFalse(server.agent_runtime_ready())
            connection.return_value.close.assert_called_once()


class MarketHttpTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        patcher = patch.object(server, "AGENT_PROVIDERS", Path(self.tmp.name) / "providers.json")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self.tmp.cleanup)
        for target, name, value in ((catalog.agent_skills, "IMPORT_DIR", Path(self.tmp.name) / "imported"),
                                    (server, "SESSIONS", server.agent_sessions.SessionStore(Path(self.tmp.name) / "sessions")),
                                    (server, "market_quote_block", lambda question: (None, None))):
            isolated = patch.object(target, name, value)
            isolated.start()
            self.addCleanup(isolated.stop)
        for target, name in ((catalog, "SETTINGS_FILE"), (server.neodata_skill, "CREDENTIAL_FILE")):
            isolated = patch.object(target, name, Path(self.tmp.name) / (name.lower() + ".json"))
            isolated.start()
            self.addCleanup(isolated.stop)
        runtime = patch.object(server, "agent_runtime_ready", return_value=False)
        self.runtime = runtime.start()
        self.addCleanup(runtime.stop)
        forward = patch.object(server, "post_to_pi", side_effect=AssertionError("Browsing must never call a model"))
        self.forward = forward.start()
        self.addCleanup(forward.stop)
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.httpd.daemon_threads = True
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d" % self.httpd.server_port
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def request(self, path, method="GET", body=None, headers=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json", **(headers or {})}
        try:
            with urlopen(Request(self.base + path, data=data, headers=headers, method=method), timeout=5) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            try:
                return error.code, json.load(error)
            finally:
                error.close()

    def test_all_catalogs_and_details_are_read_only(self):
        for kind in catalog.KINDS:
            status, body = self.request("/api/agent/market?kind=" + kind)
            self.assertEqual(status, 200)
            for entry in body["items"]:
                status, detail = self.request("/api/agent/market/%s/%s" % (kind, entry["id"]))
                self.assertEqual(status, 200)
                self.assertEqual(detail["entry"]["id"], entry["id"])
                self.assertNotIn("apiKey", json.dumps(detail))
        self.forward.assert_not_called()
        self.runtime.assert_not_called()

    def test_invalid_query_fails_before_configuration_or_runtime_reads(self):
        paths = ("/api/agent/market?kind=bad", "/api/agent/market?kind=agents&kind=teams",
                 "/api/agent/market?unknown=x", "/api/agent/market?status=connected",
                 "/api/agent/market?query=" + "x" * 101, "/api/agent/market/agents/..%2fsecret",
                 "/api/agent/market/agents/default-assistant?status=available")
        with patch.object(server, "load_providers") as providers:
            for path in paths:
                with self.subTest(path=path):
                    self.assertEqual(self.request(path)[0], 400)
            providers.assert_not_called()
        self.forward.assert_not_called()

    def test_unknown_entry_and_mutations_do_not_execute_anything(self):
        self.assertEqual(self.request("/api/agent/market/agents/unknown")[0], 404)
        for method in ("POST", "PUT", "DELETE", "PATCH"):
            self.assertEqual(self.request("/api/agent/market/agents/default-assistant/config", method)[0], 405)
        self.forward.assert_not_called()

    def test_configuration_is_used_only_for_status_and_never_returned(self):
        fake_key = "FAKE-KEY-FOR-TESTING-MARKET"
        server.save_provider({"id": "market-test", "type": "custom", "name": "Test", "models": ["mock"],
                              "baseUrl": "http://127.0.0.1:1/v1", "apiKey": fake_key})
        self.runtime.return_value = True
        status, body = self.request("/api/agent/market/agents/default-assistant")
        self.assertEqual(status, 200)
        self.assertEqual(body["entry"]["status"], "available")
        self.assertTrue(body["entry"]["selectable"])
        self.assertNotIn(fake_key, json.dumps(body))
        self.assertNotIn("baseUrl", json.dumps(body))
        self.forward.assert_not_called()

    def test_agent_reads_reject_rebinding_hosts_and_wrong_origins(self):
        for path in ("/api/agent/providers", "/api/agent/models", "/api/agent/market"):
            headers = {"Host": "attacker.example:%d" % self.httpd.server_port}
            with self.subTest(path=path), self.assertRaises(HTTPError) as caught:
                urlopen(Request(self.base + path, headers=headers), timeout=5)
            try:
                self.assertEqual(caught.exception.code, 403)
                self.assertEqual(json.load(caught.exception)["code"], "FORBIDDEN")
            finally:
                caught.exception.close()
            self.assertEqual(self.request(path, headers={"Origin": "https://attacker.example"})[0], 403)
        self.forward.assert_not_called()

    def test_rebinding_cannot_change_or_delete_existing_model_configuration(self):
        server.save_provider({"id": "keep", "name": "Keep", "type": "custom", "models": ["mock"],
                              "baseUrl": "http://127.0.0.1:1/v1", "apiKey": "FAKE-KEY-FOR-TESTING-KEEP"})
        original = server.load_providers()
        host = "attacker.example:%d" % self.httpd.server_port
        headers = {"Host": host, "Origin": "http://" + host}
        body = {"provider": {"id": "keep", "name": "Changed", "type": "custom", "models": ["mock"],
                             "baseUrl": "https://attacker.example/v1", "apiKey": ""}}
        self.assertEqual(self.request("/api/agent/providers", "POST", body, headers)[0], 403)
        self.assertEqual(self.request("/api/agent/providers/keep", "DELETE", headers=headers)[0], 403)
        self.assertEqual(server.load_providers(), original)
        self.forward.assert_not_called()

    def test_neodata_switch_and_credential_never_return_the_secret(self):
        token = "FAKE-NEODATA-TOKEN-FOR-TESTING-0001"
        status, body = self.request(server.NEODATA_CREDENTIAL_PATH, "POST", {"token": token})
        self.assertEqual(status, 200)
        self.assertEqual(body["credential"]["keyHint"], "…0001")
        status, body = self.request(server.NEODATA_CREDENTIAL_PATH)
        self.assertTrue(body["credential"]["hasToken"])
        status, body = self.request("/api/agent/market/skills/neodata-financial-search")
        self.assertEqual(body["entry"]["status"], "available")
        status, body = self.request("/api/agent/market/skills/neodata-financial-search/enabled", "POST", {"enabled": False})
        self.assertEqual((status, body["entry"]["status"]), (200, "disabled"))
        self.assertEqual(self.request("/api/agent/market/agents/ta-trader/enabled", "POST", {"enabled": False})[0], 409)
        self.assertEqual(self.request("/api/agent/market/mcp/qq-mail/enabled", "POST", {"enabled": True})[0], 409)
        self.assertEqual(self.request("/api/agent/market/skills/neodata-financial-search/enabled", "POST",
                                      {"enabled": True, "extra": 1})[0], 400)
        self.assertEqual(self.request(server.NEODATA_CREDENTIAL_PATH, "POST", {"token": "short"})[0], 400)
        self.assertEqual(self.request(server.NEODATA_CREDENTIAL_PATH, "DELETE")[1]["credential"]["hasToken"], False)
        self.assertFalse(any(token in p.read_text(encoding="utf-8") for p in Path(self.tmp.name).glob("*.json")
                             if "credential" not in p.name))
        self.forward.assert_not_called()

    def test_neodata_settings_reject_rebinding_origins(self):
        host = "attacker.example:%d" % self.httpd.server_port
        headers = {"Host": host, "Origin": "http://" + host}
        self.assertEqual(self.request(server.NEODATA_CREDENTIAL_PATH, "POST", {"token": "FAKE-NEODATA-TOKEN-FOR-TESTING-0002"}, headers)[0], 403)
        self.assertEqual(self.request("/api/agent/market/skills/neodata-financial-search/enabled", "POST", {"enabled": False}, headers)[0], 403)
        self.assertFalse(server.neodata_skill.credential_status()["hasToken"])

    def test_broken_catalog_returns_safe_503_without_model_or_runtime_probes(self):
        with patch.object(catalog, "_DATA", None), patch.object(catalog, "_INDEX", {}), \
                patch.object(catalog, "_read_manifest", side_effect=OSError("PRIVATE-FIXTURE-PATH")):
            status, body = self.request("/api/agent/market?kind=agents")
            self.assertEqual(status, 503)
            self.assertEqual(body["code"], "CATALOG_UNAVAILABLE")
            self.assertNotIn("PRIVATE-FIXTURE-PATH", json.dumps(body))
        self.runtime.assert_not_called()
        self.forward.assert_not_called()


if __name__ == "__main__":
    unittest.main()
