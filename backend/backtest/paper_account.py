"""Paper bookkeeping against fresh real quotes; never a broker/exchange fill engine."""
import datetime as dt
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import hashlib
import json
import re
import uuid

from backend.data.workspace import WorkspaceError, CODE, encode

CST=dt.timezone(dt.timedelta(hours=8))

def cents(value):
    try:
        number=Decimal(str(value))
        if not number.is_finite():raise ValueError()
        return int((number*100).quantize(Decimal('1'),rounding=ROUND_HALF_UP))
    except (ValueError,InvalidOperation,TypeError) as exc:
        raise WorkspaceError('金额不正确') from exc


def timestamp(value):
    try:
        value=dt.datetime.fromisoformat(str(value).replace('Z','+00:00'))
        return value.replace(tzinfo=CST) if value.tzinfo is None else value.astimezone(CST)
    except (ValueError,TypeError):
        raise WorkspaceError('行情缺少有效交易时间，无法记账',409,'QUOTE_TIME_MISSING')


class PaperAccount:
    def __init__(self,store,fetch_quote,now=None):
        self.store,self.fetch_quote=store,fetch_quote
        self.now=now or (lambda:dt.datetime.now(CST))

    def create(self,body):
        if not isinstance(body,dict) or set(body)!={'capital'} or isinstance(body['capital'],bool):
            raise WorkspaceError('请输入初始虚拟资金')
        cash=cents(body['capital'])
        if not 100_000<=cash<=100_000_000_000:
            raise WorkspaceError('初始资金应在 1,000 元至 10 亿元之间')
        with self.store.connection(write=True) as db:
            if db.execute('SELECT 1 FROM paper_accounts').fetchone():
                raise WorkspaceError('账户已建立，不能覆盖已有账本',409,'ACCOUNT_EXISTS')
            db.execute('INSERT INTO paper_accounts VALUES(1,?,?,?)',(cash,cash,self.now().isoformat()))
        return self.read()

    def order(self,body):
        if not isinstance(body,dict) or set(body)!={'clientRequestId','code','side','qty'}:
            raise WorkspaceError('下单只接受请求编号、股票、方向和数量；价格由服务端读取')
        client,code,side,qty=(body[k] for k in ('clientRequestId','code','side','qty'))
        if not isinstance(client,str) or not re.fullmatch(r'[\w-]{8,100}',client):
            raise WorkspaceError('请求编号不正确')
        if not isinstance(code,str) or not CODE.fullmatch(code) or side not in ('buy','sell'):
            raise WorkspaceError('仅支持 A 股股票买入或卖出')
        if not isinstance(qty,int) or isinstance(qty,bool) or qty<=0 or qty>1_000_000_000 or qty%100:
            raise WorkspaceError('当前纸面账户只支持 100 股整数倍')
        if code.startswith('68') and side == 'buy' and qty < 200:
            raise WorkspaceError('科创板买入至少 200 股；当前纸面账户只支持 100 股整数倍')
        digest=hashlib.sha256(encode(body).encode()).hexdigest()
        with self.store.connection() as db:
            old=db.execute('SELECT * FROM paper_orders WHERE client_id=?',(client,)).fetchone()
        if old:
            if old['digest']!=digest:raise WorkspaceError('同一请求编号不能修改下单内容',409,'IDEMPOTENCY_CONFLICT')
            return {'order':self.public_order(old),'replayed':True}
        now=self.now().astimezone(CST)
        # No fill is created without a dated, fresh exchange quote. A cached closing
        # price can value positions but is never silently used for an immediate order.
        quote=self.fetch_quote(code)
        if not isinstance(quote,dict) or quote.get('code')!=code or not quote.get('source'):
            raise WorkspaceError('未取得有来源的该股票报价',409,'QUOTE_UNAVAILABLE')
        moment=timestamp(quote.get('quoteTime'))
        clock=now.time().replace(tzinfo=None)
        session=dt.time(9,30)<=clock<=dt.time(11,30) or dt.time(13)<=clock<dt.time(15)
        if now.weekday()>4 or not session or quote.get('quoteStatus')!='交易中':
            raise WorkspaceError('当前不在有效连续交易时段，未生成纸面成交',409,'MARKET_CLOSED')
        if not -5<=(now-moment).total_seconds()<=120:
            raise WorkspaceError('报价超过 120 秒或时间异常，请刷新报价后重试',409,'STALE_QUOTE')
        price=cents(quote.get('price'))
        if price<=0:raise WorkspaceError('报价无效，未生成成交',409,'QUOTE_UNAVAILABLE')
        amount=price*qty
        commission=max(500,int((Decimal(amount)*Decimal('0.0003')).quantize(Decimal('1'),rounding=ROUND_HALF_UP)))
        tax=int((Decimal(amount)*Decimal('0.0005')).quantize(Decimal('1'),rounding=ROUND_HALF_UP)) if side=='sell' else 0
        stamp=now.isoformat();ident='po_'+uuid.uuid4().hex[:20];realized=0
        with self.store.connection(write=True) as db:
            old=db.execute('SELECT * FROM paper_orders WHERE client_id=?',(client,)).fetchone()
            if old:
                if old['digest']!=digest:raise WorkspaceError('同一请求编号内容冲突',409,'IDEMPOTENCY_CONFLICT')
                return {'order':self.public_order(old),'replayed':True}
            account=db.execute('SELECT * FROM paper_accounts WHERE id=1').fetchone()
            if not account:raise WorkspaceError('请先建立虚拟资金账户',409,'ACCOUNT_REQUIRED')
            position=db.execute('SELECT * FROM paper_positions WHERE code=?',(code,)).fetchone()
            shares=position['shares'] if position else 0;cost=position['cost'] if position else 0
            if side=='buy':
                debit=amount+commission
                if account['cash']<debit:raise WorkspaceError('可用资金不足（含佣金）',409,'INSUFFICIENT_CASH')
                db.execute('UPDATE paper_accounts SET cash=cash-? WHERE id=1',(debit,))
                db.execute('INSERT INTO paper_positions VALUES(?,?,?) ON CONFLICT(code) DO UPDATE SET shares=excluded.shares,cost=excluded.cost',
                           (code,shares+qty,cost+debit))
            else:
                if code.startswith('68') and qty < 200 and qty != shares:
                    raise WorkspaceError('科创板小于 200 股的余量需一次性卖出')
                buys_today=sum(row['qty'] for row in db.execute("SELECT qty,created_at FROM paper_orders WHERE code=? AND side='buy'",(code,))
                               if timestamp(row['created_at']).date()==now.date())
                if qty>shares-buys_today:raise WorkspaceError('可卖持仓不足，A 股当日买入不可当日卖出',409,'INSUFFICIENT_SELLABLE')
                allocated=cost if qty==shares else int((Decimal(cost)*qty/shares).quantize(Decimal('1'),rounding=ROUND_HALF_UP))
                realized=amount-commission-tax-allocated
                db.execute('UPDATE paper_accounts SET cash=cash+? WHERE id=1',(amount-commission-tax,))
                if qty==shares:db.execute('DELETE FROM paper_positions WHERE code=?',(code,))
                else:db.execute('UPDATE paper_positions SET shares=shares-?,cost=cost-? WHERE code=?',(qty,allocated,code))
            db.execute('INSERT INTO paper_orders VALUES(?,1,?,?,?,?,?,?,?,?,?,?,?,?)',
                       (ident,client,digest,code,str(quote.get('name') or code),side,qty,price,commission,tax,realized,encode(quote),stamp))
            row=db.execute('SELECT * FROM paper_orders WHERE id=?',(ident,)).fetchone()
        return {'order':self.public_order(row),'replayed':False}

    @staticmethod
    def public_order(row):
        return {'id':row['id'],'code':row['code'],'name':row['name'],'side':row['side'],'qty':row['qty'],
                'price':row['price']/100,'commission':row['commission']/100,'tax':row['tax']/100,
                'realizedPnl':row['realized_pnl']/100,'createdAt':row['created_at'],
                'quote':json.loads(row['quote_json']),'execution':'paper_quote_reference'}

    def read(self):
        with self.store.connection() as db:
            account=db.execute('SELECT * FROM paper_accounts WHERE id=1').fetchone()
            if not account:return {'account':None,'execution':'paper_quote_reference'}
            positions=[dict(row) for row in db.execute('SELECT * FROM paper_positions ORDER BY code')]
            orders=[self.public_order(row) for row in db.execute('SELECT * FROM paper_orders ORDER BY created_at DESC,id DESC')]
        total=0;available=True
        for position in positions:
            try:
                quote=self.fetch_quote(position['code'])
                if not quote.get('source') or quote.get('code')!=position['code']:raise ValueError()
                price=cents(quote.get('price'))
                if price<=0:raise ValueError()
                value=price*position['shares'];total+=value
                position.update(name=quote.get('name') or position['code'],price=price/100,marketValue=value/100,
                                unrealizedPnl=(value-position['cost'])/100,quoteTime=quote.get('quoteTime'),source=quote['source'])
            except Exception:
                available=False;position.update(price=None,marketValue=None,unrealizedPnl=None,quoteTime=None,source=None)
            position['cost']/=100
        equity=(account['cash']+total)/100 if available else None
        return {'account':{'initialCash':account['initial_cash']/100,'cash':account['cash']/100,
                           'createdAt':account['created_at'],'positions':positions,'orders':orders,
                           'equity':equity,'marketValue':total/100 if available else None,
                           'pnl':(account['cash']+total-account['initial_cash'])/100 if available else None,
                           'realizedPnl':round(sum(order['realizedPnl'] for order in orders),2),
                           'valuationAvailable':available},'execution':'paper_quote_reference',
                'rules':{'commissionBps':3,'minimumCommission':5,'sellTaxBps':5,'slippageBps':0,
                         'note':'纸面按新鲜最新报价记账，非交易所撮合；不模拟队列、冲击成本、涨跌停成交概率或券商成交'}}
