"""Durable workspace behind the existing UI; examples are explicit synthetic records."""
from contextlib import contextmanager
import datetime as dt
import json
import re
import sqlite3
from pathlib import Path

from backend.paths import CACHE, ROOT

DEFAULTS = {
    'watchlists': [{'id': 'wl_personal', 'name': '我的自选', 'items': []}],
    'savedScreens': [], 'myFactors': [], 'alerts': [], 'notifications': [],
    'strategies': [], 'backtests': [], 'account': None,
}
CODE = re.compile(r'^(?:00|30|43|60|68|83|87|92)\d{4}$')

class WorkspaceError(ValueError):
    def __init__(self, message, status=400, code='INVALID_INPUT'):
        super().__init__(message)
        self.status, self.code = status, code


def now_iso():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def encode(value):
    try:
        text = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
    except (ValueError, TypeError) as exc:
        raise WorkspaceError('数据包含不可保存的值') from exc
    if len(text.encode('utf-8')) > 512_000:
        raise WorkspaceError('单项工作区数据超过大小限制')
    return text


class Workspace:
    def __init__(self, path=None):
        self.path = Path(path or CACHE / 'workspace' / 'workspace.sqlite3')
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connection() as db:
            version = db.execute('PRAGMA user_version').fetchone()[0]
            if version > 1:
                raise WorkspaceError('工作区数据库版本高于本程序，请使用对应版本打开', 409, 'SCHEMA_TOO_NEW')
            db.executescript('''
                CREATE TABLE IF NOT EXISTS documents (
                    owner TEXT NOT NULL DEFAULT 'local', key TEXT NOT NULL,
                    value_json TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
                    PRIMARY KEY(owner, key));
                CREATE TABLE IF NOT EXISTS workspace_seed_versions (
                    name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS paper_accounts (
                    id INTEGER PRIMARY KEY CHECK(id=1), initial_cash INTEGER NOT NULL,
                    cash INTEGER NOT NULL CHECK(cash>=0), created_at TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS paper_orders (
                    id TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES paper_accounts(id),
                    client_id TEXT NOT NULL UNIQUE, digest TEXT NOT NULL, code TEXT NOT NULL,
                    name TEXT NOT NULL, side TEXT NOT NULL CHECK(side IN ('buy','sell')),
                    qty INTEGER NOT NULL CHECK(qty>0), price INTEGER NOT NULL CHECK(price>0),
                    commission INTEGER NOT NULL, tax INTEGER NOT NULL,
                    realized_pnl INTEGER NOT NULL, quote_json TEXT NOT NULL, created_at TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS paper_orders_code_date ON paper_orders(code,created_at);
                CREATE TABLE IF NOT EXISTS paper_positions (
                    code TEXT PRIMARY KEY, shares INTEGER NOT NULL CHECK(shares>0),
                    cost INTEGER NOT NULL CHECK(cost>=0));
                PRAGMA user_version=1;
            ''')

    def seed_examples(self, reset=False):
        """Import the user-requested original examples once, without replacing user edits."""
        examples = json.loads((ROOT / 'backend' / 'data' / 'workspace_examples.json').read_text(encoding='utf-8'))['documents']
        stamp = now_iso()
        with self.connection(write=True) as db:
            if not reset and db.execute("SELECT 1 FROM workspace_seed_versions WHERE name='original-ui-examples-v1'").fetchone():
                return
            for key, value in examples.items():
                if key not in DEFAULTS:
                    raise WorkspaceError('示例资源不正确')
                if reset:
                    db.execute("INSERT INTO documents(owner,key,value_json,revision,updated_at) VALUES('local',?,?,1,?) "
                               "ON CONFLICT(owner,key) DO UPDATE SET value_json=excluded.value_json,revision=documents.revision+1,updated_at=excluded.updated_at",
                               (key, encode(value), stamp))
                else:
                    db.execute("INSERT OR IGNORE INTO documents(owner,key,value_json,revision,updated_at) VALUES('local',?,?,1,?)",
                               (key, encode(value), stamp))
            if reset:
                # Explicit reset must not resurrect an old browser's pre-reset records.
                for key in DEFAULTS:
                    db.execute('INSERT OR IGNORE INTO workspace_seed_versions VALUES(?,?)',
                               ('legacy-localstorage-v1:' + key, stamp))
            db.execute("INSERT OR REPLACE INTO workspace_seed_versions VALUES('original-ui-examples-v1',?)", (stamp,))

    @contextmanager
    def connection(self, write=False):
        # Keep the default rollback journal on the OS bundled SQLite (3.43.2).
        # Do not turn on WAL without validating the runtime's WAL-reset fix.
        db = sqlite3.connect(str(self.path), timeout=10, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        db.execute('PRAGMA synchronous=FULL')
        try:
            if write:
                db.execute('BEGIN IMMEDIATE')
            yield db
            if write:
                db.commit()
        except Exception:
            if write:
                db.rollback()
            raise
        finally:
            db.close()

    def snapshot(self):
        docs = {key: {'value': json.loads(encode(value)), 'revision': 0, 'updatedAt': None}
                for key, value in DEFAULTS.items()}
        with self.connection() as db:
            for row in db.execute("SELECT * FROM documents WHERE owner='local'"):
                if row['key'] in DEFAULTS:
                    docs[row['key']] = {'value': json.loads(row['value_json']),
                                        'revision': row['revision'], 'updatedAt': row['updated_at']}
        return {'documents': docs, 'storage': 'sqlite', 'schemaVersion': 1}

    @staticmethod
    def _document_payload(key, value, revision):
        if key not in DEFAULTS:
            raise WorkspaceError('工作区资源或内容不正确')
        if key == 'account':
            if not isinstance(value, dict):
                raise WorkspaceError('模拟账户内容不正确')
        elif not isinstance(value, list) or len(value) > 2000:
            raise WorkspaceError('工作区资源或内容不正确')
        if not isinstance(revision, int) or isinstance(revision, bool) or revision < 0:
            raise WorkspaceError('必须提供已读取的数据版本')
        payload = encode(value)
        if key == 'watchlists':
            if not value or len(value) > 30:
                raise WorkspaceError('至少保留一个自选清单，最多 30 个')
            ids = set()
            for item in value:
                if not isinstance(item, dict) or set(item) - {'id','name','items','removable'}:
                    raise WorkspaceError('自选清单字段不正确')
                if 'removable' in item and not isinstance(item['removable'], bool):
                    raise WorkspaceError('自选清单删除权限必须为布尔值')
                ident, name, codes = item.get('id'), item.get('name'), item.get('items')
                if not isinstance(ident,str) or not re.fullmatch(r'[\w-]{1,80}',ident) or ident in ids:
                    raise WorkspaceError('自选清单编号不正确或重复')
                if not isinstance(name,str) or not name.strip() or len(name)>80:
                    raise WorkspaceError('自选清单名称不正确')
                if not isinstance(codes,list) or len(codes)>6000 \
                        or any(not isinstance(code,str) or not CODE.fullmatch(code) for code in codes) \
                        or len(set(codes))!=len(codes):
                    raise WorkspaceError('自选股票代码不正确或重复')
                ids.add(ident)
        elif key != 'account' and any(not isinstance(item,dict) for item in value):
            raise WorkspaceError('工作区列表必须由记录对象组成')
        return payload

    def put(self, key, value, revision):
        payload = self._document_payload(key, value, revision)
        stamp=now_iso()
        with self.connection(write=True) as db:
            current=db.execute("SELECT revision FROM documents WHERE owner='local' AND key=?",(key,)).fetchone()
            actual=current['revision'] if current else 0
            if actual != revision:
                raise WorkspaceError('此数据已在其他页面修改，请刷新后再保存；当前输入仍保留',409,'REVISION_CONFLICT')
            db.execute("INSERT INTO documents(owner,key,value_json,revision,updated_at) VALUES('local',?,?,?,?) "
                       "ON CONFLICT(owner,key) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision,updated_at=excluded.updated_at",
                       (key,payload,revision+1,stamp))
        return {'value':value,'revision':revision+1,'updatedAt':stamp}

    def import_legacy(self, documents):
        """One-time CAS import of this browser's old business state; never replace SQLite edits."""
        if not isinstance(documents, dict) or not set(documents) <= set(DEFAULTS):
            raise WorkspaceError('旧工作区资源不正确')
        payloads, rejected = {}, {}
        for key, document in documents.items():
            try:
                if not isinstance(document, dict) or set(document) != {'value', 'revision'}:
                    raise WorkspaceError('旧工作区请求字段不正确')
                payloads[key] = self._document_payload(key, document['value'], document['revision'])
            except WorkspaceError as exc:
                # A damaged legacy entry must not block unrelated valid user records.
                rejected[key] = str(exc)
        examples = json.loads((ROOT / 'backend/data/workspace_examples.json').read_text(encoding='utf-8'))['documents']
        stamp, imported, skipped = now_iso(), [], []
        with self.connection(write=True) as db:
            for key, payload in payloads.items():
                marker = 'legacy-localstorage-v1:' + key
                row = db.execute("SELECT value_json,revision FROM documents WHERE owner='local' AND key=?", (key,)).fetchone()
                revision = row['revision'] if row else 0
                pristine = row is None or (revision == 1 and json.loads(row['value_json']) == examples[key])
                consumed = db.execute('SELECT 1 FROM workspace_seed_versions WHERE name=?', (marker,)).fetchone()
                if not consumed and pristine and revision == documents[key]['revision']:
                    db.execute("INSERT INTO documents(owner,key,value_json,revision,updated_at) VALUES('local',?,?,?,?) "
                               "ON CONFLICT(owner,key) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision,updated_at=excluded.updated_at",
                               (key, payload, revision + 1, stamp))
                    imported.append(key)
                else:
                    skipped.append(key)
                db.execute('INSERT OR IGNORE INTO workspace_seed_versions VALUES(?,?)', (marker, stamp))
        return dict(self.snapshot(), imported=imported, skipped=skipped, rejected=rejected)

    def backup(self, target):
        target=Path(target)
        if target.resolve()==self.path.resolve():
            raise WorkspaceError('备份目标不能覆盖当前数据库')
        target.parent.mkdir(parents=True,exist_ok=True)
        with self.connection() as source, sqlite3.connect(str(target)) as destination:
            source.backup(destination)
        return target
