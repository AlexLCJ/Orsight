"""China-market research data for A-share symbols.

TradingAgents' default vendors are US-centric (SEC EDGAR, Yahoo Finance, FRED).
For Shanghai/Shenzhen listings this module serves fundamentals, company
statements, announcements/news, shareholder changes and China macro data from
Eastmoney's public data endpoints. Research workers register these vendors for
A-share symbols; ordinary chat reuses the read-only functions directly without
TradingAgents dependencies. Successful responses use a short in-memory cache; a failing host enters a short cooldown so a six-step
tool loop does not hammer the same endpoint through every analyst.
"""

from __future__ import annotations

import datetime as dt
import json
import re
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from backend.data import cn_market

# Ordinary chat reuses these read-only adapters without installing TradingAgents.
class DisclosureNoData(Exception):
    pass


class DisclosureUnavailable(Exception):
    pass

EASTMONEY = "东方财富"
QUOTE_URL = "https://push2.eastmoney.com/api/qt/stock/get"
DATA_URL = "https://datacenter-web.eastmoney.com/api/data/v1/get"
ANNOUNCE_URL = "https://np-anotice-stock.eastmoney.com/api/security/ann"
STOCK_NEWS_URL = "https://np-listapi.eastmoney.com/comm/web/getListInfo"
INDEX_NEWS_URL = STOCK_NEWS_URL
CACHE_TTL = 300
COOLDOWN_SECONDS = 120
_TIMEOUT = 15
_LOCK = threading.Lock()
_CACHE = {}
_COOLDOWN = {}

STATEMENTS = {
    "get_balance_sheet": ("RPT_DMSK_FN_BALANCE", "资产负债表", (
        ("TOTAL_ASSETS", "资产总计"), ("TOTAL_LIABILITIES", "负债合计"), ("MONETARYFUNDS", "货币资金"),
        ("ACCOUNTS_RECE", "应收账款"), ("INVENTORY", "存货"), ("TOTAL_EQUITY", "所有者权益合计"))),
    "get_cashflow": ("RPT_DMSK_FN_CASHFLOW", "现金流量表", (
        ("NETCASH_OPERATE", "经营活动现金流净额"), ("NETCASH_INVEST", "投资活动现金流净额"),
        ("NETCASH_FINANCE", "筹资活动现金流净额"), ("SALES_SERVICES", "销售商品、提供劳务收到的现金"))),
    "get_income_statement": ("RPT_DMSK_FN_INCOME", "利润表", (
        ("TOTAL_OPERATE_INCOME", "营业总收入"), ("PARENT_NETPROFIT", "归母净利润"),
        ("OPERATE_COST", "营业成本"), ("SALE_EXPENSE", "销售费用"), ("MANAGE_EXPENSE", "管理费用"))),
}

MACRO = {
    "cpi": {"report": "RPT_ECONOMY_CPI", "label": "居民消费价格指数（CPI）", "frequency": "月度",
            "unit": "同比/环比 %；上年同月=100", "definition": "全国居民消费价格指数，国家统计局口径",
            "fields": (("NATIONAL_SAME", "全国同比"), ("NATIONAL_SEQUENTIAL", "全国环比"),
                       ("NATIONAL_BASE", "全国定基指数（上年同月=100）"))},
    "ppi": {"report": "RPT_ECONOMY_PPI", "label": "工业生产者出厂价格指数（PPI）", "frequency": "月度",
            "unit": "同比 %；上年同月=100", "definition": "工业生产者出厂价格指数，国家统计局口径",
            "fields": (("BASE_SAME", "同比"), ("BASE", "定基指数（上年同月=100）"))},
    "gdp": {"report": "RPT_ECONOMY_GDP", "label": "国内生产总值（GDP）", "frequency": "季度",
            "unit": "亿元；同比 %", "definition": "国内生产总值，国家统计局口径",
            "fields": (("DOMESTICL_PRODUCT_BASE", "GDP（亿元）"), ("SUM_SAME", "累计同比"))},
    "pmi": {"report": "RPT_ECONOMY_PMI", "label": "制造业采购经理指数（PMI）", "frequency": "月度",
            "unit": "指数点", "definition": "制造业采购经理指数，国家统计局/物流与采购联合会口径",
            "fields": (("MAKE_INDEX", "制造业 PMI"), ("NMAKE_INDEX", "非制造业商务活动指数"))},
}

US_MACRO = re.compile(r"^(core_pce|fed_funds|fed_funds_rate|10y|10y_treasury|yield_curve|real_gdp|unemployment|"
                      r"cpiaucsl|pcepi|unrate|dgs10|dff)$", re.I)


def _date(value):
    try:
        return dt.date.fromisoformat(str(value or "")[:10])
    except ValueError:
        return None


def _as_of(value):
    return _date(value) or dt.date.today()


def _record(source):
    label = "%s · %s" % (EASTMONEY, source)
    if label not in cn_market.SOURCES:
        cn_market.SOURCES.append(label)


def _request(url, source):
    now = time.monotonic()
    with _LOCK:
        until = _COOLDOWN.get(source)
    if until and now < until:
        raise _unavailable("%s 刚刚返回失败，正在短期冷却，避免重复请求；未使用其他供应商冒充。" % source)
    if url in _CACHE and _CACHE[url][0] > now:
        return _CACHE[url][1]
    try:
        request = Request(url, headers={
            "User-Agent": "Mozilla/5.0 TradingAssistant research",
            "Referer": "https://data.eastmoney.com/",
        })
        with urlopen(request, timeout=_TIMEOUT) as response:
            raw = response.read(12 * 1024 * 1024)
        data = json.loads(raw.decode("utf-8", "replace"))
    except HTTPError as exc:
        _cool(source, now)
        raise _unavailable("%s 接口返回 HTTP %s；本次不重试。" % (source, exc.code)) from None
    except (URLError, TimeoutError, OSError):
        _cool(source, now)
        raise _unavailable("%s 接口无法连接或超时；本次不重试。" % source) from None
    except (UnicodeDecodeError, ValueError):
        _cool(source, now)
        raise _unavailable("%s 接口返回内容无法解析；本次不重试。" % source) from None
    if not isinstance(data, dict):
        raise _unavailable("%s 接口返回结构异常。" % source)
    with _LOCK:
        _CACHE[url] = (now + CACHE_TTL, data)
    return data


def _cool(source, now):
    with _LOCK:
        _COOLDOWN[source] = now + COOLDOWN_SECONDS


def _unavailable(message):
    try:
        from tradingagents.dataflows.errors import VendorUnavailableError
    except ImportError:
        return DisclosureUnavailable(message)
    return VendorUnavailableError(message)


def _no_data(message, symbol="", detail=""):
    try:
        from tradingagents.dataflows.errors import NoMarketDataError
    except ImportError:
        return DisclosureNoData(detail or message)
    return NoMarketDataError(symbol or "A-share", symbol or None, detail or message)


def _datacenter(report, code=None, page_size=30, sort=None):
    # Eastmoney report tables do not share one date-column name.
    sort = sort or ("REPORTDATE" if report == "RPT_LICO_FN_CPD" else
                    ("NOTICE_DATE" if report == "RPT_SHARE_HOLDER_INCREASE" else "REPORT_DATE"))
    params = {"reportName": report, "columns": "ALL", "pageNumber": 1, "pageSize": page_size,
              "sortTypes": -1, "sortColumns": sort}
    if code:
        params["filter"] = '(SECURITY_CODE="%s")' % code
    url = DATA_URL + "?" + urlencode(params)
    return _request(url, "数据中心")


def _rows(report, code, as_of, page_size=30):
    data = _datacenter(report, code, page_size)
    result = data.get("result") if isinstance(data, dict) else None
    rows = result.get("data") if isinstance(result, dict) else None
    if not isinstance(rows, list):
        return []
    out = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        period = _date(row.get("REPORT_DATE") or row.get("REPORTDATE") or row.get("NOTICE_DATE"))
        notice = _date(row.get("NOTICE_DATE")) or period
        if period and period <= as_of and notice and notice <= as_of:
            out.append(row)
    return out


def _quote(code):
    secid = ("1." if code.startswith(("60", "68")) else "0.") + code
    fields = "f43,f57,f58,f116,f162,f167,f168,f169,f170,f173,f174,f175"
    url = QUOTE_URL + "?" + urlencode({"secid": secid, "fields": fields})
    data = _request(url, "行情")
    node = data.get("data") if isinstance(data, dict) else None
    return node if isinstance(node, dict) else {}


def _num(value, digits=2):
    if isinstance(value, bool) or value is None:
        return "—"
    if isinstance(value, (int, float)) and value == value:
        return ("%." + str(digits) + "f") % value
    return str(value)


def _period(row):
    return str(row.get("REPORT_DATE") or row.get("REPORTDATE") or "")[:10]


def get_fundamentals(ticker, as_of_date=None):
    code = cn_market.a_share(ticker)
    if not code:
        raise _no_data("该工具只处理 A 股代码。", str(ticker))
    as_of = _as_of(as_of_date)
    code = code[2:]
    # A current quote has no point-in-time vintage; do not even request it for
    # a historical run.
    quote_error = ""
    try:
        quote = _quote(code) if as_of == dt.date.today() else {}
    except Exception:
        # Quote snapshots are supplementary; keep the announced financial data
        # usable and state the missing valuation window explicitly.
        quote, quote_error = {}, "本次未能取得行情/估值快照（来源暂不可用）；以下只保留已公告财务数据。"
    rows = _rows("RPT_LICO_FN_CPD", code, as_of, 12)
    name = quote.get("f58") or (rows[0].get("SECURITY_NAME_ABBR") if rows else code)
    lines = [
        "# A 股公司基本面 · %s（%s）" % (name, code),
        "- 数据源：%s 行情与业绩数据表（公司公告口径）" % EASTMONEY,
        "- 截至日：%s；仅使用该日之前已公告的数据。" % as_of.isoformat(),
        "- 说明：估值随行情变化；财务指标以最近一期已披露定期报告为准，未披露即留空。",
        "",
    ]
    if quote_error:
        lines.append("- " + quote_error)
        lines.append("")
    if quote and as_of == dt.date.today():
        lines += [
            "## 行情与估值（抓取时点数据）",
            "- 最新价：%s 元" % _num((quote.get("f43") or 0) / 100 if isinstance(quote.get("f43"), (int, float)) else None),
            "- 总市值：%s 亿元" % _num((quote.get("f116") or 0) / 100000000 if isinstance(quote.get("f116"), (int, float)) else None, 2),
            "- 市盈率（动态）：%s；市净率：%s；ROE：%s%%" % (_num((quote.get("f162") or 0) / 100 if isinstance(quote.get("f162"), (int, float)) else None),
                                                       _num((quote.get("f167") or 0) / 100 if isinstance(quote.get("f167"), (int, float)) else None),
                                                       _num(quote.get("f173"))),
            "",
        ]
        _record("个股行情与估值")
    elif quote:
        lines.append("说明：历史截至日不使用当前行情/市值快照，避免未来数据泄露。")
        lines.append("")
    if not rows:
        lines.append("NO_DATA_AVAILABLE: 截至 %s 未找到该公司已披露的业绩数据；不代表公司没有经营数据。" % as_of.isoformat())
        return "\n".join(lines)
    row = rows[0]
    lines += [
        "## 最近一期业绩（报告期 %s，公告日 %s）" % (_period(row), str(row.get("NOTICE_DATE") or "")[:10]),
        "- 营业总收入：%s 元；同比 %s%%" % (_num(row.get("TOTAL_OPERATE_INCOME")), _num(row.get("YSTZ"))),
        "- 归母净利润：%s 元；同比 %s%%" % (_num(row.get("PARENT_NETPROFIT")), _num(row.get("SJLTZ"))),
        "- 基本每股收益：%s 元；每股净资产：%s 元" % (_num(row.get("BASIC_EPS")), _num(row.get("BPS"))),
        "- 加权 ROE：%s%%；毛利率：%s%%" % (_num(row.get("WEIGHTAVG_ROE")), _num(row.get("XSMLL"))),
        "- 行业：%s" % (row.get("PUBLISHNAME") or "未标注"),
    ]
    _record("公司业绩数据")
    return "\n".join(lines)


def _statement(ticker, freq, as_of_date, method):
    code = cn_market.a_share(ticker)
    if not code:
        raise _no_data("该工具只处理 A 股代码。", str(ticker))
    as_of = _as_of(as_of_date)
    code = code[2:]
    report, title, fields = STATEMENTS[method]
    frequency = str(freq or "quarterly").lower()
    if frequency not in ("annual", "quarterly"):
        raise _no_data("报表频率只支持 annual 或 quarterly。", str(ticker))
    rows = _rows(report, code, as_of, 40)
    if frequency == "annual":
        rows = [row for row in rows if (_date(row.get("REPORT_DATE")) or dt.date.min).month == 12]
    if not rows:
        raise _no_data("%s 截至 %s 未找到已公告的%s；这表示没有可读取的披露记录，不等于报表不存在。"
                       % (code, as_of.isoformat(), "年度" if frequency == "annual" else "季度"), str(ticker),
                       "东方财富财务报表中无符合条件的已公告记录")
    rows = rows[:6]
    lines = [
        "# A 股%s · %s（%s）" % (title, code, "年度" if frequency == "annual" else "季度"),
        "- 数据源：%s 数据中心（公司公告口径）" % EASTMONEY,
        "- 截至日：%s；仅使用公告日不晚于截至日的数据。" % as_of.isoformat(),
        "- 单位：人民币元；空白项表示来源未返回该科目。",
        "",
    ]
    for row in rows:
        lines.append("## 报告期 %s（公告日 %s）" % (_period(row), str(row.get("NOTICE_DATE") or "")[:10]))
        for key, label in fields:
            if key in row and row.get(key) is not None:
                lines.append("- %s：%s 元" % (label, _num(row.get(key))))
        lines.append("")
    _record("公司财务报表")
    return "\n".join(lines).strip()


def get_balance_sheet(ticker, freq="quarterly", as_of_date=None):
    return _statement(ticker, freq, as_of_date, "get_balance_sheet")


def get_cashflow(ticker, freq="quarterly", as_of_date=None):
    return _statement(ticker, freq, as_of_date, "get_cashflow")


def get_income_statement(ticker, freq="quarterly", as_of_date=None):
    return _statement(ticker, freq, as_of_date, "get_income_statement")


def get_insider_transactions(ticker, as_of_date=None):
    code = cn_market.a_share(ticker)
    if not code:
        raise _no_data("该工具只处理 A 股代码。", str(ticker))
    as_of = _as_of(as_of_date)
    code = code[2:]
    rows = _rows("RPT_SHARE_HOLDER_INCREASE", code, as_of, 30)
    lines = [
        "# A 股股东增减持 · %s" % code,
        "- 数据源：%s 数据中心（股东持股变动公告汇总）" % EASTMONEY,
        "- 截至日：%s；仅使用公告日不晚于截至日的数据。" % as_of.isoformat(),
    ]
    if not rows:
        lines.append("NO_DISCLOSURE_IN_SOURCE: 该来源在截至日没有返回已披露的股东增减持记录；"
                     "这不等于公司没有内部人交易，也可能只是尚未披露或来源未覆盖。")
        _record("股东增减持（无已披露记录）")
        return "\n".join(lines)
    for row in rows[:12]:
        lines.append("- %s：%s，变动 %s 股（%s%%），变动后持股比例 %s%%，公告日 %s" % (
            row.get("HOLDER_NAME") or "股东", "增持" if (row.get("CHANGE_NUM") or 0) > 0 else "减持",
            _num(row.get("CHANGE_NUM")), _num(row.get("CHANGE_RATE")), _num(row.get("AFTER_CHANGE_RATE")),
            str(row.get("NOTICE_DATE") or "")[:10]))
    lines.append("说明：中国 A 股使用股东增减持公告口径，不等同于美国 SEC 的内部人交易（Form 4）。")
    _record("股东增减持公告")
    return "\n".join(lines)


def _news_pages(url, source, start_day, max_pages=5, page_key="pageIndex"):
    items = []
    for page in range(1, max_pages + 1):
        payload = _request(url + "&" + page_key + "=" + str(page), source)
        rows = ((payload.get("data") or {}).get("list") if isinstance(payload.get("data"), dict) else []) or []
        for row in rows:
            when = _date(str(row.get("Art_ShowTime") or row.get("Art_Time") or row.get("notice_date") or
                             row.get("display_time") or "")[:10])
            if when:
                items.append((when, row))
        dates = [_date(str(row.get("Art_ShowTime") or row.get("Art_Time") or row.get("notice_date") or
                           row.get("display_time") or "")[:10]) for row in rows]
        dates = [day for day in dates if day]
        if not dates or min(dates) < start_day or len(rows) < 50:
            break
    return items


def _news_rows(code, start, end, max_pages=None):
    start_day, end_day = _date(start), _date(end)
    if not start_day or not end_day:
        raise _no_data("新闻日期窗口应为 YYYY-MM-DD。", code)
    # Company announcements are the most reliable company-specific material.
    ann_url = ANNOUNCE_URL + "?" + urlencode({"sr": -1, "page_size": 50, "ann_type": "A",
                                              "client_source": "web", "stock_list": code})
    items = []
    for when, row in _news_pages(ann_url, "公司公告", start_day, max_pages or 3, "page_index"):
        if start_day <= when <= end_day:
            items.append((when, row.get("title") or "", row.get("display_time") or "",
                          "https://data.eastmoney.com/notices/detail/%s.html" % (row.get("art_code") or "")))
    news_url = STOCK_NEWS_URL + "?" + urlencode({"cfh": 1, "client": "web", "mTypeAndCode": "1." + code,
                                                 "type": 1, "pageSize": 50})
    for when, row in _news_pages(news_url, "个股新闻", start_day, max_pages or 5):
        if start_day <= when <= end_day:
            items.append((when, row.get("Art_Title") or "", row.get("Art_ShowTime") or "",
                          row.get("Art_Url") or row.get("Art_OriginUrl") or ""))
    return sorted(items, key=lambda item: (item[0], item[2]), reverse=True)


def _sample(items, limit=20, per_day=3):
    """Keep recent items but spread the sample across the requested window."""
    grouped = {}
    for item in items:
        grouped.setdefault(item[0], []).append(item)
    out = []
    for day in sorted(grouped, reverse=True):
        out.extend(grouped[day][:per_day])
        if len(out) >= limit:
            break
    return out[:limit]


def get_news(ticker, start_date, end_date, max_pages=None):
    code = cn_market.a_share(ticker)
    if not code:
        raise _no_data("该工具只处理 A 股代码。", str(ticker))
    code = code[2:]
    items = _news_rows(code, start_date, end_date, max_pages)
    lines = [
        "# A 股公司新闻与公告 · %s" % code,
        "- 数据源：%s 公司公告与个股新闻（中国市场）" % EASTMONEY,
        "- 窗口：%s ~ %s；只保留发布时间在窗口内的条目。" % (start_date, end_date),
    ]
    if max_pages:
        lines.append("- 本次为快速检索：每个来源仅取最近一页，可能未覆盖整个日期窗口；条目为标题与链接，未读取公告全文。")
    if not items:
        lines.append("NO_DISCLOSURE_IN_SOURCE: 该来源在窗口内没有返回公司公告或个股新闻；"
                     "这表示本次来源无记录，不等于公司没有发生事件。")
        _record("公司新闻与公告（窗口内无记录）")
        return "\n".join(lines)
    days = sorted(set(item[0] for item in items), reverse=True)
    lines.append("- 窗口内返回 %d 条，日期覆盖：%s" % (len(items), "、".join(day.isoformat() for day in days[:10])))
    for when, title, raw_time, url in _sample(items, 24, 3):
        lines.append("- %s：%s（%s）" % (when.isoformat(), title, url or "来源未提供链接"))
    _record("公司新闻与公告")
    return "\n".join(lines)


def get_global_news(as_of_date=None, look_back_days=None, limit=None):
    as_of = _as_of(as_of_date)
    days = 7 if look_back_days is None else max(1, int(look_back_days))
    count = max(1, min(int(limit or 20), 50))
    start = as_of - dt.timedelta(days=days)
    url = INDEX_NEWS_URL + "?" + urlencode({"cfh": 1, "client": "web", "mTypeAndCode": "1.000001",
                                            "type": 1, "pageSize": 50})
    items = []
    for when, row in _news_pages(url, "财经新闻", start, 5):
        if start <= when <= as_of:
            items.append((when, row.get("Art_Title") or "", row.get("Art_Url") or row.get("Art_OriginUrl") or ""))
    items.sort(key=lambda item: item[0], reverse=True)
    lines = [
        "# A 股市场与财经新闻（中国市场视角）",
        "- 数据源：%s 财经新闻列表" % EASTMONEY,
        "- 截至日：%s；窗口：%s ~ %s；条数上限：%d。" % (as_of.isoformat(), start.isoformat(), as_of.isoformat(), count),
        "- 说明：这是中文财经媒体的市场新闻列表，不是全球全量新闻；来源未覆盖的事件不会出现在此。",
    ]
    if not items:
        lines.append("NO_DATA_AVAILABLE: 该来源在窗口内没有返回财经新闻；这不代表市场没有事件。")
    else:
        days = sorted(set(item[0] for item in items), reverse=True)
        lines.append("- 窗口内返回 %d 条，日期覆盖：%s" % (len(items), "、".join(day.isoformat() for day in days[:10])))
        for when, title, url in _sample(items, count, max(1, count // 4)):
            lines.append("- %s：%s%s" % (when.isoformat(), title, ("（" + url + "）") if url else ""))
        _record("A股市场财经新闻")
    return "\n".join(lines)


def get_macro_indicators(indicator, as_of_date=None, look_back_days=None):
    alias = str(indicator or "").strip().lower()
    if US_MACRO.match(alias):
        raise _no_data("A 股研究未将 %s 路由到 FRED/美国序列；本工具只提供中国口径 CPI/PPI/GDP/PMI，"
                       "不能把美国 CPI 或其他美国序列当作中国宏观数据。" % indicator, "A-share")
    if alias not in MACRO:
        raise _no_data("A 股研究暂不支持宏观指标 %s；支持的指标为 cpi、ppi、gdp、pmi。"
                       "未调用 FRED，也未用美国数据替代中国数据。" % indicator, "A-share")
    spec = MACRO[alias]
    as_of = _as_of(as_of_date)
    rows = _rows(spec["report"], None, as_of, 40)
    if not rows:
        raise _no_data("截至 %s 未找到%s已发布的数据；来源为中国宏观数据表。" % (as_of.isoformat(), spec["label"]),
                       "A-share", "东方财富经济数据中心无符合截至日的数据")
    days = 365 if look_back_days is None else max(1, int(look_back_days))
    since = as_of - dt.timedelta(days=days)
    observed = [row for row in rows if (_date(row.get("REPORT_DATE")) or dt.date.min) >= since]
    if not observed:
        observed = rows[:6]
    lines = [
        "# 中国宏观 · %s" % spec["label"],
        "- 国家/地区：中国；口径/定义：%s" % spec["definition"],
        "- 数据源：%s 经济数据中心（%s）；频率：%s；单位：%s" % (EASTMONEY, "国家统计局口径", spec["frequency"], spec["unit"]),
        "- 截至日：%s；发布日期：来源接口未返回（仅能确认报告期；不使用编造日期）。" % as_of.isoformat(),
        "- 说明：美国 CPI 等 FRED 序列不会被当作中国宏观指标。",
        "",
    ]
    for row in observed[:12]:
        lines.append("## %s（数据期 %s）" % (str(row.get("TIME") or ""), _period(row)))
        for key, label in spec["fields"]:
            if key in row and row.get(key) is not None:
                lines.append("- %s：%s" % (label, _num(row.get(key))))
    _record("中国宏观 · " + spec["label"])
    return "\n".join(lines)


def install():
    """Register the China vendors and return the categories to configure for A-shares."""
    from tradingagents.dataflows import router
    methods = {
        "get_fundamentals": get_fundamentals,
        "get_balance_sheet": get_balance_sheet,
        "get_cashflow": get_cashflow,
        "get_income_statement": get_income_statement,
        "get_news": get_news,
        "get_global_news": get_global_news,
        "get_insider_transactions": get_insider_transactions,
        "get_macro_indicators": get_macro_indicators,
    }
    for method, function in methods.items():
        router.VENDOR_METHODS.setdefault(method, {})["cn_eastmoney"] = function
    return ["fundamental_data", "news_data", "macro_data"]
