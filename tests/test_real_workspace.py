"""Real-data workspace and paper-account invariants; fixtures are never production data."""
import datetime as dt
import tempfile
import threading
import unittest
from pathlib import Path

from backend.data.workspace import Workspace, WorkspaceError
from backend.backtest.paper_account import PaperAccount

CST = dt.timezone(dt.timedelta(hours=8))
NOW = dt.datetime(2026, 11, 9, 10, 0, tzinfo=CST)

def quote(code):
    return {'code': code, 'name': '测试股票', 'price': 10, 'quoteTime': '2026-11-09 10:00:00',
            'quoteStatus': '交易中', 'source': 'test-only-fixture', 'retrievedAt': NOW.isoformat()}

class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'workspace.sqlite3'
        self.store = Workspace(self.path)
    def tearDown(self):
        self.temp.cleanup()
    def test_fresh_workspace_has_no_seeded_performance_or_positions(self):
        state = self.store.snapshot()['documents']
        self.assertEqual(state['watchlists']['value'][0]['items'], [])
        for key in ('alerts', 'notifications', 'myFactors', 'savedScreens'):
            self.assertEqual(state[key]['value'], [])
        self.assertIsNone(PaperAccount(self.store, quote).read()['account'])
    def test_persistence_and_compare_and_swap_do_not_lose_another_tabs_write(self):
        doc = self.store.put('watchlists', [{'id': 'own', 'name': '我的自选', 'items': ['600519']}], 0)
        self.assertEqual(doc['revision'], 1)
        self.assertEqual(Workspace(self.path).snapshot()['documents']['watchlists']['value'][0]['items'], ['600519'])
        with self.assertRaises(WorkspaceError) as err:
            self.store.put('watchlists', [{'id':'other','name':'另一清单','items':[]}], 0)
        self.assertEqual(err.exception.status, 409)
    def test_reject_unknown_resource_invalid_code_and_non_finite_json(self):
        for key, value in [('providers', []), ('watchlists', [{'id':'x','name':'x','items':['no-code']}]),
                           ('myFactors', [{'value': float('nan')}])]:
            with self.assertRaises(WorkspaceError):
                self.store.put(key, value, 0)
    def test_online_backup_reopens_and_preserves_documents(self):
        self.store.put('savedScreens', [{'id':'screen-1','name':'价格','conditions':[]}], 0)
        target = Path(self.temp.name) / 'backup.sqlite3'
        self.store.backup(target)
        self.assertEqual(Workspace(target).snapshot()['documents']['savedScreens']['revision'], 1)

    def test_original_five_strategies_and_backtests_are_imported_once(self):
        self.store.seed_examples()
        docs = self.store.snapshot()['documents']
        self.assertEqual([s['id'] for s in docs['strategies']['value']], ['st_1','st_2','st_3','st_4','st_5'])
        self.assertEqual([b['id'] for b in docs['backtests']['value']], ['bt_1','bt_2','bt_3','bt_4','bt_5'])
        self.assertEqual(docs['strategies']['value'][0]['name'], '回踩均线买入法')
        self.assertEqual(docs['strategies']['value'][0]['ret'], 23.6)
        self.store.put('strategies', [], docs['strategies']['revision'])
        self.store.seed_examples()
        self.assertEqual(Workspace(self.path).snapshot()['documents']['strategies']['value'], [])

    def test_example_import_keeps_existing_user_records_and_account_edits_persist(self):
        own = [{'id':'user-strategy', 'name':'已有策略'}]
        self.store.put('strategies', own, 0)
        self.store.seed_examples()
        docs = self.store.snapshot()['documents']
        self.assertEqual(docs['strategies']['value'], own)
        account = docs['account']['value']
        account['cash'] = 12345.67
        self.store.put('account', account, docs['account']['revision'])
        reopened = Workspace(self.path)
        reopened.seed_examples()
        self.assertEqual(reopened.snapshot()['documents']['account']['value']['cash'], 12345.67)

    def test_original_watchlist_delete_protection_round_trips_and_migrates(self):
        self.store.seed_examples()
        doc = self.store.snapshot()['documents']['watchlists']
        self.assertIs(doc['value'][0]['removable'], False)
        doc['value'][1]['items'].append('600000')
        result = self.store.import_legacy({'watchlists': {'value': doc['value'], 'revision': doc['revision']}})
        self.assertEqual(result['imported'], ['watchlists'])
        current = result['documents']['watchlists']
        self.store.put('watchlists', current['value'], current['revision'])
        self.assertIs(self.store.snapshot()['documents']['watchlists']['value'][0]['removable'], False)
        current['value'][0]['removable'] = 'false'
        with self.assertRaises(WorkspaceError):
            self.store.put('watchlists', current['value'], current['revision'] + 1)

    def test_legacy_import_preserves_custom_records_once_and_never_overwrites_sqlite_edits(self):
        self.store.seed_examples()
        docs = self.store.snapshot()['documents']
        legacy = [{'id': 'legacy-own', 'name': '浏览器中的自定义策略'}]
        result = self.store.import_legacy({'strategies': {'value': legacy, 'revision': docs['strategies']['revision']}})
        self.assertEqual(result['imported'], ['strategies'])
        self.assertEqual(result['documents']['strategies']['value'], legacy)
        newer = [{'id': 'server-own', 'name': '数据库中的后续编辑'}]
        self.store.put('strategies', newer, result['documents']['strategies']['revision'])
        replay = self.store.import_legacy({'strategies': {'value': [], 'revision': 1}})
        self.assertEqual(replay['imported'], [])
        self.assertEqual(replay['documents']['strategies']['value'], newer)

    def test_legacy_import_checks_revision_and_isolates_invalid_items(self):
        self.store.seed_examples()
        self.store.put('strategies', [{'id': 'kept', 'name': '服务端策略'}], 1)
        result = self.store.import_legacy({'strategies': {'value': [], 'revision': 1}})
        self.assertEqual(result['imported'], [])
        self.assertEqual(result['documents']['strategies']['value'][0]['id'], 'kept')
        partial = self.store.import_legacy({'savedScreens': {'value': [{'id': 'valid'}], 'revision': 1},
                                            'watchlists': {'value': [{'id': 'bad', 'name': 'bad', 'items': ['bad']}], 'revision': 1}})
        self.assertEqual(partial['imported'], ['savedScreens'])
        self.assertIn('watchlists', partial['rejected'])
        self.assertEqual(self.store.snapshot()['documents']['savedScreens']['value'], [{'id': 'valid'}])
        self.assertEqual(len(partial['documents']['watchlists']['value']), 3)
        with self.assertRaises(WorkspaceError):
            self.store.import_legacy({'providers': {'value': [], 'revision': 0}})
        self.store.seed_examples(reset=True)
        reset = self.store.import_legacy({'strategies': {'value': [], 'revision': 3}})
        self.assertEqual(len(reset['documents']['strategies']['value']), 5)
        self.assertEqual(reset['imported'], [])

    def test_explicit_reset_restores_examples_without_touching_the_paper_ledger(self):
        self.store.seed_examples()
        self.store.put('strategies', [], 1)
        PaperAccount(self.store, quote, now=lambda:NOW).create({'capital':10000})
        self.store.seed_examples(reset=True)
        self.assertEqual(len(self.store.snapshot()['documents']['strategies']['value']), 5)
        self.assertEqual(PaperAccount(self.store, quote).read()['account']['initialCash'], 10000)

class PaperTests(unittest.TestCase):
    setUp = WorkspaceTests.setUp
    tearDown = WorkspaceTests.tearDown
    def paper(self, fetch=quote, now=NOW):
        return PaperAccount(self.store, fetch, now=lambda:now)
    def create(self, cash=10000):
        return self.paper().create({'capital':cash})
    def order(self, client='test-buy-0001', side='buy', qty=100, **other):
        return self.paper().order(dict(clientRequestId=client,code='600519',side=side,qty=qty,**other))
    def test_initial_capital_is_user_entered_and_uninitialised_account_is_not_created_on_read(self):
        self.assertIsNone(self.paper().read()['account'])
        value=self.create()['account']
        self.assertEqual(value['initialCash'], 10000)
        self.assertEqual(value['positions'], [])
        self.assertEqual(value['orders'], [])
        with self.assertRaises(WorkspaceError): self.create()
    def test_price_is_server_owned_and_duplicate_request_is_idempotent(self):
        self.create()
        with self.assertRaises(WorkspaceError): self.order(price=0.01)
        first=self.order();second=self.order()
        self.assertEqual(first['order']['id'],second['order']['id'])
        account=self.paper().read()['account']
        self.assertEqual(len(account['orders']),1)
        self.assertEqual(account['positions'][0]['shares'],100)
        self.assertEqual(account['cash'],8995)
        with self.assertRaises(WorkspaceError): self.order(qty=200)
    def test_insufficient_cash_and_t_plus_one_roll_back_all_ledger_changes(self):
        self.create(1000)
        with self.assertRaises(WorkspaceError): self.order()
        self.assertEqual(self.paper().read()['account']['orders'],[])
    def test_t_plus_one_and_sell_costs(self):
        self.create();self.order()
        with self.assertRaises(WorkspaceError): self.order('test-sell-0001','sell')
        tomorrow=NOW+dt.timedelta(days=1)
        def next_quote(code):
            return dict(quote(code),quoteTime='2026-11-10 10:00:00',price=11)
        response=self.paper(next_quote,tomorrow).order({'clientRequestId':'test-sell-0002','code':'600519','side':'sell','qty':100})
        self.assertEqual(response['order']['price'],11)
        self.assertEqual(self.paper(next_quote,tomorrow).read()['account']['positions'],[])
        self.assertEqual(self.paper(next_quote,tomorrow).read()['account']['realizedPnl'],89.45)
    def test_stale_missing_quote_or_closed_session_never_creates_a_fill(self):
        self.create()
        for patch in ({'quoteTime':None},{'quoteTime':'2026-11-06 15:00:00'},{'quoteStatus':'已收盘'},{'price':None},{'source':None}):
            with self.assertRaises(WorkspaceError):
                self.paper(lambda code:dict(quote(code),**patch)).order({'clientRequestId':'test-reject-0001','code':'600519','side':'buy','qty':100})
        self.assertEqual(self.paper().read()['account']['orders'],[])
    def test_star_market_cannot_buy_only_one_hundred_shares(self):
        self.create()
        with self.assertRaises(WorkspaceError):
            self.paper().order({'clientRequestId':'test-star-minimum','code':'688981','side':'buy','qty':100})
        self.assertEqual(self.paper().read()['account']['orders'],[])
    def test_missing_valuation_is_not_zero_and_cash_is_still_visible(self):
        self.create();self.order()
        value=self.paper(lambda code: (_ for _ in ()).throw(OSError('offline'))).read()['account']
        self.assertIsNone(value['equity']);self.assertEqual(value['cash'],8995)
        self.assertIsNone(value['positions'][0]['marketValue'])
    def test_concurrent_buys_cannot_overspend(self):
        self.create(1500);errors=[]
        def buy(i):
            try:self.order('concurrent-buy-%04d'%i)
            except WorkspaceError as exc:errors.append(exc)
        threads=[threading.Thread(target=buy,args=(i,)) for i in range(2)]
        for thread in threads:thread.start()
        for thread in threads:thread.join()
        account=self.paper().read()['account']
        self.assertEqual(len(errors),1);self.assertEqual(len(account['orders']),1)
        self.assertEqual(account['cash'],495)

if __name__=='__main__':unittest.main()
