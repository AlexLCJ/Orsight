"""Server-side conversation history and clientMessageId idempotency."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from backend.assistant import sessions as agent_sessions


def reply(text):
    return {"status": "complete", "report": {"detail": text, "sources": [{"title": "s", "type": "model"}]}}


class SessionStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = agent_sessions.SessionStore(Path(self.tmp.name) / "sessions")

    def test_same_message_id_runs_once_then_replays_the_stored_reply(self):
        self.assertEqual(self.store.begin("s1", "msg-00000001"), ("new", None))
        with self.assertRaises(agent_sessions.SessionError) as busy:
            self.store.begin("s1", "msg-00000001")
        self.assertEqual((busy.exception.status, busy.exception.code), (409, "DUPLICATE_IN_PROGRESS"))
        self.store.finish("s1", "msg-00000001", "问题一", reply("回答一"), {"model": "p:m", "skills": ["earnings-analysis"]})
        state, stored = self.store.begin("s1", "msg-00000001")
        self.assertEqual(state, "replay")
        self.assertTrue(stored["replayed"])
        self.assertEqual(stored["report"]["detail"], "回答一")
        state, stored = self.store.begin("other", "msg-00000001")
        self.assertEqual(state, "replay")
        self.assertEqual(stored["report"]["detail"], "回答一")
        self.assertEqual(stored["sessionId"], "s1",
                         "a message id identifies the work, whatever session it arrives in")

    def test_retry_without_a_session_id_replays_instead_of_running_again(self):
        # The browser only learns its session id once an answer arrives, so a retry
        # after a failed first request arrives with no session at all.
        self.store.finish("s1", "msg-00000010", "问题", reply("已保存的回答"))
        state, stored = self.store.begin("sess-elsewhere", "msg-00000010")
        self.assertEqual(state, "replay")
        self.assertEqual(stored["report"]["detail"], "已保存的回答")
        self.assertEqual(stored["sessionId"], "s1", "the reply names the conversation that owns it")

    def test_the_message_index_survives_a_restart_and_is_cleaned_up_on_delete(self):
        self.store.finish("s1", "msg-00000011", "问题", reply("回答"))
        reopened = agent_sessions.SessionStore(Path(self.tmp.name) / "sessions")
        state, stored = reopened.begin("sess-elsewhere", "msg-00000011")
        self.assertEqual(state, "replay")
        self.assertEqual(stored["sessionId"], "s1")
        reopened.delete("s1")
        self.assertEqual(reopened.begin("sess-elsewhere", "msg-00000011"), ("new", None),
                         "a deleted conversation no longer claims its message ids")

    def test_a_failed_attempt_release_the_id_for_a_real_retry(self):
        self.store.begin("s1", "msg-00000002")
        self.store.release("s1", "msg-00000002")
        self.assertEqual(self.store.begin("s1", "msg-00000002"), ("new", None))

    def test_requests_without_an_id_are_not_deduplicated_and_bad_ids_are_rejected(self):
        self.assertEqual(self.store.begin("s1", None), ("new", None))
        for value in ("short", "has space 123", 123, "x" * 65):
            with self.subTest(value=value), self.assertRaises(agent_sessions.SessionError):
                self.store.begin("s1", value)
        for value in ("../x", "", "a" * 65):
            with self.subTest(session=value), self.assertRaises(agent_sessions.SessionError):
                self.store.get(value)

    def test_history_keeps_recent_turns_within_budget_and_starts_with_a_user_turn(self):
        for index in range(15):
            self.store.finish("s1", "msg-%08d" % index, "问题%d" % index, reply("回答%d" % index))
        history = self.store.history("s1", max_turns=3)
        self.assertEqual([item["text"] for item in history], ["问题12", "回答12", "问题13", "回答13", "问题14", "回答14"])
        self.assertEqual(self.store.history("s1", max_chars=8), [{"role": "user", "text": "问题14"},
                                                                  {"role": "assistant", "text": "回答14"}])
        self.assertEqual(self.store.history("s1", max_chars=7), [], "a lone answer is never replayed without its question")
        self.assertEqual(self.store.history("missing"), [])

    def test_list_get_delete_and_no_secret_fields(self):
        self.store.finish("s1", "msg-00000003", "茅台怎么样", reply("回答"), {"model": "p:m"})
        listed = self.store.list()
        self.assertEqual([(item["sessionId"], item["title"], item["messageCount"]) for item in listed], [("s1", "茅台怎么样", 2)])
        session = self.store.get("s1")
        self.assertNotIn("replies", session)
        self.assertEqual([m["role"] for m in session["messages"]], ["user", "assistant"])
        raw = (Path(self.tmp.name) / "sessions" / "s1.json").read_text(encoding="utf-8")
        self.assertNotIn("apiKey", raw)
        self.assertEqual(self.store.delete("s1")["status"], "deleted")
        with self.assertRaises(agent_sessions.SessionError) as missing:
            self.store.delete("s1")
        self.assertEqual(missing.exception.status, 404)

    def test_corrupt_files_are_skipped(self):
        directory = Path(self.tmp.name) / "sessions"
        directory.mkdir(parents=True)
        (directory / "bad.json").write_text("{not json", encoding="utf-8")
        (directory / "other.json").write_text(json.dumps({"sessionId": "different"}), encoding="utf-8")
        self.assertEqual(self.store.list(), [])
        self.assertEqual(self.store.history("bad"), [])


if __name__ == "__main__":
    unittest.main()
