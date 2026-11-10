"""Small auditable technical calculations on an actual provider daily-bar snapshot."""
import hashlib
import json
import math
from backend.data.workspace import WorkspaceError, CODE

DEFINITIONS = [
 {'id':'momentum5','name':'5 日价格动量','description':'最近收盘价 / 5 个交易日前收盘价 − 1','unit':'%','kind':'momentum','window':5},
 {'id':'momentum20','name':'20 日价格动量','description':'最近收盘价 / 20 个交易日前收盘价 − 1','unit':'%','kind':'momentum','window':20},
 {'id':'bias20','name':'20 日均线偏离','description':'最近收盘价 / 最近 20 个交易日收盘价均值 − 1','unit':'%','kind':'bias','window':20},
 {'id':'rsi14','name':'RSI 14','description':'最近 14 个涨跌幅的简单平均涨幅 / 平均涨跌绝对值 × 100（非 Wilder 平滑）','unit':'','kind':'rsi','window':14},
 {'id':'volatility20','name':'20 日收益波动率','description':'最近 20 个日收益率总体标准差 × √252；252 为年化约定','unit':'%','kind':'volatility','window':20},
]


def calculate(payload,code):
    if not isinstance(code,str) or not CODE.fullmatch(code):raise WorkspaceError('股票代码不正确')
    if not isinstance(payload,dict) or payload.get('code')!=code or not payload.get('source'):
        raise WorkspaceError('日线缺少股票或来源信息',502,'SOURCE_MISSING')
    bars=payload.get('bars') or []
    dates=[];closes=[]
    for bar in bars:
        value=bar.get('c');date=bar.get('d')
        if not isinstance(value,(int,float)) or isinstance(value,bool) or not math.isfinite(value) or value<=0 \
                or not isinstance(date,str) or (dates and date<=dates[-1]):
            raise WorkspaceError('日线价格或日期顺序异常',502,'INVALID_BARS')
        dates.append(date);closes.append(float(value))
    results=[]
    for definition in DEFINITIONS:
        window=definition['window'];value=None
        required = window if definition['kind'] == 'bias' else window + 1
        if len(closes) >= required:
            recent=closes[-window:]
            if definition['kind']=='momentum':value=(closes[-1]/closes[-window-1]-1)*100
            elif definition['kind']=='bias':value=(closes[-1]/(sum(recent)/window)-1)*100
            elif definition['kind']=='rsi':
                changes=[closes[i]-closes[i-1] for i in range(len(closes)-window,len(closes))]
                gain=sum(max(x,0) for x in changes);loss=sum(max(-x,0) for x in changes)
                value=100*gain/(gain+loss) if gain+loss else None
            else:
                returns=[closes[i]/closes[i-1]-1 for i in range(len(closes)-window,len(closes))]
                mean=sum(returns)/window
                value=math.sqrt(sum((x-mean)**2 for x in returns)/window)*math.sqrt(252)*100
        results.append(dict(definition,value=round(value,6) if value is not None else None,
                            availability='available' if value is not None else 'insufficient_or_undefined'))
    digest=hashlib.sha256(json.dumps(bars,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()
    return {'code':code,'source':payload['source'],'sourceUrl':payload.get('sourceUrl'),
            'retrievedAt':payload.get('retrievedAt'),'adjustment':payload.get('adjustment'),
            'asOf':dates[-1] if dates else None,'start':dates[0] if dates else None,
            'barCount':len(bars),'snapshotHash':digest,'results':results,
            'performance':None,'note':'单标的技术指标实算；未运行横截面 IC 或策略收益检验'}
