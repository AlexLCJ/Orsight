"""Server-side conversation history and message idempotency for the default assistant.

Every successful turn is stored under .cache/agent/sessions (ignored by Git, no
credentials). A request carries a clientMessageId: the same ID is never executed twice;
a finished one is replayed from disk and an unfinished one is rejected as busy. The
stored turns are also used to restore context when the Pi runtime had to rebuild a
session (service restart, eviction, model or key change).

Idempotency is keyed on clientMessageId alone, not on (session, message). The browser
does not learn its session id until the first answer arrives, so a retry after a failed
first request would otherwise land in a different session and run the model twice.
"""

from __future__ import annotations

import datetime as dt
import json
import os
from pathlib import Path
import re
import threading


ROOT = Path(__file__).resolve().parent
SESSIONS_DIR = ROOT / ".cache" / "agent" / "sessions"
SESSION_ID = re.compile(r"[\w-]{1,64}")
DRAFT_ID = re.compile(r"^sd_[0-9a-f]{12}$")
MESSAGE_ID = re.compile(r"[\w-]{8,64}")
MAX_MESSAGES = 400
MAX_REPLAYS = 60
MAX_SESSIONS_LISTED = 200
# clientMessageId -> session id, so a retry finds the conversation that owns it.
MAX_INDEX_ENTRIES = 5000


class SessionError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


class SessionStore:
    def __init__(self, directory=None):
        self.directory = Path(directory or SESSIONS_DIR)
        self.lock = threading.Lock()
        self.inflight = set()
        self.index_path = self.directory.parent / "message-index.json"
        self.index = self._read_index()

    # -- storage ----------------------------------------------------------------------------
    def _path(self, session_id):
        if not isinstance(session_id, str) or not SESSION_ID.fullmatch(session_id):
            raise SessionError(400, "INVALID_INPUT", "会话编号不正确")
        return self.directory / (session_id + ".json")

    def _load(self, session_id):
        try:
            data = json.loads(self._path(session_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return data if isinstance(data, dict) and data.get("sessionId") == session_id else None

    def _save(self, data):
        path = self._path(data["sessionId"])
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(temp, path)

    # -- global message index ------------------------------------------------------------------
    def _read_index(self):
        try:
            data = json.loads(self.index_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        entries = data.get("messages") if isinstance(data, dict) else None
        if not isinstance(entries, dict):
            return {}
        return {key: value for key, value in entries.items()
                if isinstance(key, str) and MESSAGE_ID.fullmatch(key)
                and isinstance(value, str) and SESSION_ID.fullmatch(value)}

    def _write_index(self):
        payload = {"messages": dict(list(self.index.items())[-MAX_INDEX_ENTRIES:])}
        self.index_path.parent.mkdir(parents=True, exist_ok=True)
        temp = self.index_path.with_suffix(".tmp")
        temp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(temp, self.index_path)

    def _remember(self, client_id, session_id):
        """Point the message id at its conversation.

        A failure here only costs the cross-session retry path: the stored reply
        still answers a retry that carries the right session id.
        """
        if self.index.get(client_id) == session_id:
            return
        self.index[client_id] = session_id
        try:
            self._write_index()
        except OSError:
            self.index.pop(client_id, None)

    def _forget_session(self, session_id):
        stale = [key for key, value in self.index.items() if value == session_id]
        if not stale:
            return
        for key in stale:
            self.index.pop(key, None)
        self._write_index()

    # -- idempotency ------------------------------------------------------------------------
    def begin(self, session_id, client_id):
        """Return ("replay", reply) for a finished ID, raise 409 if running, else reserve it.

        The message id alone identifies the work. A retry that arrives without the
        session id still finds the conversation that owns it.
        """
        if client_id is None:
            return "new", None
        if not isinstance(client_id, str) or not MESSAGE_ID.fullmatch(client_id):
            raise SessionError(400, "INVALID_REQUEST", "消息编号格式不正确")
        with self.lock:
            if client_id in self.inflight:
                raise SessionError(409, "DUPLICATE_IN_PROGRESS", "这条消息正在处理中，请等待结果，不会重复调用模型")
            data = self._load(session_id)
            replay = (data or {}).get("replies", {}).get(client_id)
            if isinstance(replay, dict):
                return "replay", dict(replay, replayed=True)
            owner = self.index.get(client_id)
            if owner and owner != session_id:
                # The browser retries without a session id when the first answer never
                # arrived, so look the message up in the conversation that owns it.
                owned = self._load(owner)
                replay = (owned or {}).get("replies", {}).get(client_id)
                if isinstance(replay, dict):
                    return "replay", dict(replay, replayed=True, sessionId=owner)
                self.index.pop(client_id, None)
                self._write_index()
            self.inflight.add(client_id)
        return "new", None

    def release(self, session_id, client_id):
        with self.lock:
            self.inflight.discard(client_id)

    def finish(self, session_id, client_id, question, reply, meta=None):
        meta = meta or {}
        at = _now()
        draft_id = meta.get("draftId")
        if not isinstance(draft_id, str) or not DRAFT_ID.fullmatch(draft_id):
            draft_id = None
        with self.lock:
            self.inflight.discard(client_id)
            data = self._load(session_id) or {"sessionId": session_id, "createdAt": at, "title": question[:60],
                                              "messages": [], "replies": {}}
            data["updatedAt"] = at
            data["model"] = meta.get("model") or data.get("model")
            report = reply.get("report") or {}
            data["messages"].append({"role": "user", "text": question, "at": at, "clientMessageId": client_id,
                                     "skills": meta.get("skills") or [], "contextRunId": meta.get("contextRunId")})
            assistant = {"role": "assistant", "text": report.get("detail") or report.get("summary") or "",
                         "at": at, "model": meta.get("model"), "sources": report.get("sources") or [],
                         "skillsUsed": reply.get("skillsUsed") or [], "toolsUsed": reply.get("toolsUsed") or []}
            if draft_id:
                assistant["draftId"] = draft_id
            data["messages"].append(assistant)
            if draft_id:
                drafts = [item for item in (data.get("strategyDrafts") or []) if isinstance(item, str)]
                data["strategyDrafts"] = ([draft_id] + [item for item in drafts if item != draft_id])[:MAX_REPLAYS]
            data["messages"] = data["messages"][-MAX_MESSAGES:]
            if client_id:
                replies = data.get("replies") if isinstance(data.get("replies"), dict) else {}
                replies[client_id] = reply
                data["replies"] = dict(list(replies.items())[-MAX_REPLAYS:])
            self._save(data)
            if client_id:
                self._remember(client_id, session_id)

    # -- context and listing ----------------------------------------------------------------
    def history(self, session_id, max_turns=10, max_chars=14000):
        """Recent turns as [{"role", "text"}], newest kept when trimming to the size budget."""
        data = self._load(session_id)
        if not data:
            return []
        items, total = [], 0
        for message in reversed(data.get("messages") or []):
            text = str(message.get("text") or "")[:4000]
            if not text or message.get("role") not in ("user", "assistant"):
                continue
            if total + len(text) > max_chars or len(items) >= max_turns * 2:
                break
            items.append({"role": message["role"], "text": text})
            total += len(text)
        items.reverse()
        while items and items[0]["role"] != "user":
            items.pop(0)
        return items

    def list(self):
        if not self.directory.is_dir():
            return []
        out = []
        for path in self.directory.glob("*.json"):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(data, dict) or data.get("sessionId") != path.stem \
                    or not SESSION_ID.fullmatch(path.stem):
                continue
            messages = data.get("messages") or []
            out.append({"sessionId": data["sessionId"], "title": str(data.get("title") or "")[:60],
                        "createdAt": data.get("createdAt"), "updatedAt": data.get("updatedAt"),
                        "model": data.get("model"), "messageCount": len(messages)})
        out.sort(key=lambda item: item.get("updatedAt") or "", reverse=True)
        return out[:MAX_SESSIONS_LISTED]

    def get(self, session_id):
        data = self._load(session_id)
        if data is None:
            raise SessionError(404, "SESSION_NOT_FOUND", "未找到该对话记录")
        return {key: data.get(key) for key in ("sessionId", "title", "createdAt", "updatedAt", "model",
                                               "messages", "strategyDrafts")}

    def delete(self, session_id):
        path = self._path(session_id)
        with self.lock:
            try:
                path.unlink()
            except FileNotFoundError:
                raise SessionError(404, "SESSION_NOT_FOUND", "未找到该对话记录") from None
            self._forget_session(session_id)
        return {"sessionId": session_id, "status": "deleted"}
