"""Offline, isolated real-data-page gate. All numeric fixtures are labelled test-only."""
import datetime as dt
import json
import os
from pathlib import Path

# Must be set before importing backend.server: never read a user's market snapshot.
root = Path(os.environ['TA_BROWSER_FIXTURE_DIR'])
os.environ['TA_MARKET_CACHE_DIR'] = str(root / 'market')
os.environ['TA_WORKSPACE_DB'] = str(root / 'workspace.sqlite3')
# The server's import-time default Store must not scan a user's backtest directory.
from backend.backtest import jobs as backtest_jobs
real_store = backtest_jobs.Store
class IsolatedImportStore(real_store):
    def __init__(self, _root, *args, **kwargs):
        super().__init__(root / 'import-backtests', *args, **kwargs)
backtest_jobs.Store = IsolatedImportStore
try:
    from backend import server
finally:
    backtest_jobs.Store = real_store
from backend.backtest.paper_account import PaperAccount
from tests import workbench_browser_fixture as fixture

CST=dt.timezone(dt.timedelta(hours=8))
NOW=dt.datetime(2026,11,9,10,0,tzinfo=CST)

def quote(code):
    if code not in ('600519','601318'):raise server.DataUnavailable('测试夹具未覆盖此代码')
    return {'code':code,'name':'贵州茅台' if code=='600519' else '中国平安','price':10 if code=='600519' else 50,
            'quoteTime':'2026-11-09 10:00:00','quoteStatus':'交易中',
            'source':'OFFLINE TEST FIXTURE ONLY','retrievedAt':NOW.isoformat()}

original=fixture.fixture_market_snapshot

def snapshot():
    value=original()
    value['source']='OFFLINE TEST FIXTURE ONLY'
    value['retrievedAt']=NOW.isoformat()
    first=dict(value['stocks'][0],price=10,pct=2,pb=1.1)
    second=dict(first,code='601318',name='中国平安',price=50,pct=-1,pb=None)
    third=dict(first,code='000001',name='平安银行',price=None,pct=None,pb=None)
    value['stocks']=[first,second,third]
    value['reportedEntries']=value['recognizedStocks']=3
    value['quotedStocks']=2;value['unquotedStocks']=1
    return value

class FixedClockPaper(PaperAccount):
    def __init__(self,store,fetch_quote):super().__init__(store,fetch_quote,now=lambda:NOW)

server.PaperAccount=FixedClockPaper
server.CACHE.get_quote=quote
server.CACHE.get_kline=lambda code,period,freq=None: {
    'code':code,'source':'OFFLINE TEST FIXTURE ONLY','retrievedAt':NOW.isoformat(),'adjustment':'qfq',
    'bars':[dict(d=bar['date'],c=bar['close'],o=bar['open'],h=bar['high'],l=bar['low'],v=bar['volume'])
            for bar in fixture.fixture_canonical_bars()]}
fixture.fixture_market_snapshot=snapshot
fixture.main()
