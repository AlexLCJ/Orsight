"""Realtime detail quotes for one A-share: intraday trend, minute K-lines, snapshot quote.

Only public web endpoints are used; nothing here invents prices. The endpoint payloads
were measured against live responses on 2026-11-05 (Beijing time) and the units below
are what the providers actually return:

* Tencent intraday ``minute/query`` rows are ``"HHMM price cumulativeVolume cumulativeAmount"``
  where ``price`` is CNY, ``cumulativeVolume`` is lots (手 = 100 shares) and
  ``cumulativeAmount`` is CNY. A minute's volume is the difference of two cumulative
  values; its average price is ``cumulativeAmount / (cumulativeVolume * 100)`` (checked:
  ``58012670.40 / (401 * 100) = 1446.70``). Beijing-listed names can return only three
  fields (no amount), then ``avg`` stays ``null`` and ``hasAverage`` is false.
* Tencent ``mkline`` rows are ``[YYYYMMDDHHMM, open, close, high, low, volume(手), {}, ...]``,
  the same layout the daily K-line adapter in ``server.py`` already uses. Beijing names
  can answer with an empty array, so East Money ``kline/get`` klt=1/5/15/30/60 is the
  fallback (verified against the same Tencent bars; volume is in lots).
* East Money ``stock/get`` with ``fltt=2`` answers in human units. Measured 2026-11-05
  for 600519: f43 price 1452.00 CNY, f46 open 1446.70, f47 46712 手, f48 6752970915 CNY,
  f49 outer volume 25014 手, f50 volume ratio 0.72, f51/f52 limit up/down 1591.08/1301.80
  CNY, f60 prev close 1446.44, f71 average 1445.65 CNY, f84/f85 total/float shares in
  shares (1250081601; price*shares equals f116 exactly), f92 BPS 216.9496 CNY, f116/f117
  market caps CNY, f162/f163/f164 PE dynamic/static/TTM 21.12/22.05/22.09, f167 PB 6.69,
  f168 turnover 0.37 %, f169 change 5.56, f170 pct 0.38 %, f171 amplitude 2.49 %,
  f173 ROE 24.47 %. In the raw (no ``fltt``) fallback the price/ratio fields are cents
  while f47/f48/f49/f84/f85/f92/f116/f117/f173 already stay in human units, which is why
  ``_price_divisor`` is only applied to the price/ratio group. The provider does **not**
  expose PS, dividend/yield, real turnover, free-float shares/cap or EPS on this
  endpoint - those stay absent instead of being derived.
  It does **not** serve the five-level book on ``stock/get``
  (f11-f40 are silently dropped), so the book comes from Tencent ``qt.gtimg.cn`` (GBK).
  That row was verified against both the East Money snapshot and the intraday series:
  index 4 previous close, 9-18 bid1..bid5 price/volume(手), 19-28 ask1..ask5, index 30
  quote time. Five-level values are real exchange data or left out.

Every adapter raises :class:`DataUnavailable` for a provider failure instead of falling
back to demo numbers. ``quote_status`` is only a display label derived from the
provider's session windows (East Money f80) plus the local clock; it never changes a
real value.
"""

from __future__ import annotations

import datetime as dt
import json
import math
import re
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

TENCENT_INTRADAY_URL = "https://ifzq.gtimg.cn/appstock/app/minute/query"
TENCENT_MINUTE_KLINE_URL = "https://ifzq.gtimg.cn/appstock/app/kline/mkline"
TENCENT_QUOTE_URL = "https://qt.gtimg.cn/q="
EASTMONEY_QUOTE_URL = "https://push2.eastmoney.com/api/qt/stock/get"
EASTMONEY_HISTORY_URL = "https://push2his.eastmoney.com/api/qt/stock/kline/get"
EASTMONEY_UT = "7eea3edcaed734bea9cbfc24409ed989"
MINUTE_FREQUENCIES = (1, 5, 15, 30, 60)
STOCK_CODE = re.compile(r"^(?:00|30|43|60|68|83|87|92)\d{4}$")
SOURCE_TENCENT = "腾讯财经公开网页行情"
SOURCE_EASTMONEY = "东方财富公开网页行情"
BEIJING = dt.timezone(dt.timedelta(hours=8))
INTRADAY_ADJUSTMENT = "实时分时成交价（不复权）"
QUOTE_FIELDS = ("f43,f44,f45,f46,f47,f48,f49,f50,f51,f52,f57,f58,f59,f60,f71,f80,f84,f85,f86,"
                "f92,f116,f117,f162,f163,f164,f167,f168,f169,f170,f171,f173")
# Rows outside the continuous sessions are the provider repeating the closing
# snapshot (e.g. 1506-1530); they are dropped so the trend chart has a real x axis.
SESSIONS = ((930, 1130), (1300, 1500))
MAX_MINUTE_BARS = 320


class DataUnavailable(Exception):
    pass


def number(value):
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def positive(value):
    """Provider "not available" often shows up as 0; a non-positive price/share is void."""
    return value if value is not None and value > 0 else None


def non_negative(value):
    return value if value is not None and value >= 0 else None


def meaningful_ratio(value):
    """East Money uses 0 for "not provided" on PE/ROE; negative PE/ROE is real (loss)."""
    return value if value is not None and value != 0 else None


def request_json(url, params, attempts=2):
    """Provider JSON request; exact copy of the retry behaviour used by server.py."""
    address = url + "?" + urlencode(params)
    referer = "https://gu.qq.com/" if "qq.com" in url or "gtimg.cn" in url else "https://quote.eastmoney.com/"
    last_error = None
    for attempt in range(attempts):
        request = Request(address, headers={
            "User-Agent": "Mozilla/5.0",
            "Referer": referer,
            "Accept": "application/json,text/plain,*/*",
        })
        try:
            with urlopen(request, timeout=12) as response:
                payload = json.load(response)
            if not isinstance(payload, dict):
                raise DataUnavailable("行情接口返回格式异常")
            return payload
        except (HTTPError, URLError, OSError, ValueError, DataUnavailable) as exc:
            last_error = exc
            if attempt + 1 < attempts:
                time.sleep(0.4 * (attempt + 1))
    raise DataUnavailable("行情接口暂不可用：" + str(last_error))


def request_text(url, encoding="gbk", attempts=2):
    """Plain-text provider request (Tencent ``qt.gtimg.cn`` answers GBK, not JSON)."""
    last_error = None
    for attempt in range(attempts):
        request = Request(url, headers={"User-Agent": "Mozilla/5.0", "Referer": "https://gu.qq.com/"})
        try:
            with urlopen(request, timeout=12) as response:
                return response.read().decode(encoding, "replace")
        except (HTTPError, URLError, OSError) as exc:
            last_error = exc
            if attempt + 1 < attempts:
                time.sleep(0.4 * (attempt + 1))
    raise DataUnavailable("行情接口暂不可用：" + str(last_error))


def code_of(code):
    text = str(code or "").strip()
    if not STOCK_CODE.fullmatch(text):
        raise ValueError("仅支持六位沪深京 A 股代码")
    return text


def full_code(code):
    """Exchange-prefixed Tencent symbol: sh600519 / sz000001 / bj920992."""
    return ("sh" if code.startswith(("60", "68"))
            else ("bj" if code.startswith(("43", "83", "87", "92")) else "sz")) + code


def eastmoney_secid(code):
    return ("1." if code.startswith(("60", "68")) else "0.") + code


def now_iso():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def beijing_now():
    return dt.datetime.now(BEIJING)


def _stamp_text(value):
    """Format a provider time value as ``YYYY-MM-DD HH:MM`` / ``HH:MM`` texts."""
    text = str(value)
    if len(text) == 12 and text.isdigit():
        return "%s-%s-%s %s:%s" % (text[:4], text[4:6], text[6:8], text[8:10], text[10:12])
    if len(text) == 14 and text.isdigit():
        return "%s-%s-%s %s:%s:%s" % (text[:4], text[4:6], text[6:8],
                                      text[8:10], text[10:12], text[12:14])
    return None


def _in_session(stamp):
    if len(stamp) != 4 or not stamp.isdigit():
        return False
    minute = int(stamp)
    return any(start <= minute <= end for start, end in SESSIONS)


def fetch_intraday(code):
    """Real intraday trend: traded prices, minute volume and the true average price."""
    code = code_of(code)
    symbol = full_code(code)
    payload = request_json(TENCENT_INTRADAY_URL, {"code": symbol})
    node = (payload.get("data") or {}).get(symbol) or {}
    inner = node.get("data") or {}
    day = str(inner.get("date") or "")
    if len(day) != 8 or not day.isdigit():
        raise DataUnavailable("该股票暂无分时数据")
    date = day[:4] + "-" + day[4:6] + "-" + day[6:8]
    quote_row = (node.get("qt") or {}).get(symbol) or []
    prev_close = number(quote_row[4]) if isinstance(quote_row, list) and len(quote_row) > 4 else None
    bars = []
    last_volume = 0.0
    has_average = False
    for line in inner.get("data") or []:
        parts = str(line).split()
        if len(parts) < 3 or not _in_session(parts[0]):
            continue
        price = number(parts[1])
        cumulative_volume = number(parts[2])
        if price is None or price <= 0 or cumulative_volume is None:
            continue
        cumulative_amount = number(parts[3]) if len(parts) > 3 else None
        volume = max(0.0, cumulative_volume - last_volume)
        last_volume = cumulative_volume
        average = None
        if cumulative_amount is not None and cumulative_volume > 0:
            average = round(cumulative_amount / (cumulative_volume * 100.0), 4)
            has_average = True
        clock = parts[0][:2] + ":" + parts[0][2:]
        bars.append({"t": clock, "d": date + " " + clock, "p": price,
                     "avg": average, "v": volume})
    if not bars:
        raise DataUnavailable("该股票暂无分时数据")
    return {"code": code, "date": date, "prevClose": prev_close,
            "source": SOURCE_TENCENT, "sourceUrl": "https://gu.qq.com/",
            "retrievedAt": now_iso(), "adjustment": INTRADAY_ADJUSTMENT,
            "volumeUnit": "手", "frequency": "分时",
            "hasAverage": has_average, "bars": bars}


def _minute_payload(code, frequency, source, source_url, bars):
    return {"code": code, "period": "minute", "frequency": "%d分钟" % frequency,
            "adjustment": "不复权", "volumeUnit": "手", "source": source,
            "sourceUrl": source_url, "retrievedAt": now_iso(), "bars": bars}


def _tencent_minute_kline(code, symbol, frequency):
    key = "m%d" % frequency
    payload = request_json(TENCENT_MINUTE_KLINE_URL, {"param": "%s,%s,,%d" % (symbol, key, MAX_MINUTE_BARS)})
    node = (payload.get("data") or {}).get(symbol) or {}
    bars = []
    for item in node.get(key) or []:
        if not isinstance(item, (list, tuple)) or len(item) < 6:
            continue
        values = [number(item[index]) for index in (1, 3, 4, 2, 5)]  # o, h, l, c, v(手)
        if any(value is None for value in values):
            continue
        stamp = _stamp_text(item[0])
        if stamp is None:
            continue
        bars.append({"d": stamp, "label": stamp[5:16], "o": values[0], "h": values[1],
                     "l": values[2], "c": values[3], "v": values[4]})
    if not bars:
        raise DataUnavailable("腾讯暂无该股票 %d 分钟 K 线" % frequency)
    return _minute_payload(code, frequency, SOURCE_TENCENT, "https://gu.qq.com/", bars)


def _eastmoney_minute_kline(code, frequency):
    payload = request_json(EASTMONEY_HISTORY_URL, {
        "fields1": "f1,f2,f3,f4,f5,f6",
        "fields2": "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61",
        "ut": EASTMONEY_UT, "klt": frequency, "fqt": 0,
        "secid": eastmoney_secid(code), "beg": "0", "end": "20500101",
        "lmt": MAX_MINUTE_BARS,
    })
    raw = (payload.get("data") or {}).get("klines") or []
    bars = []
    for line in raw:
        parts = str(line).split(",")
        if len(parts) < 6:
            continue
        values = [number(parts[index]) for index in (1, 3, 4, 2, 5)]  # o, h, l, c, v(手)
        if any(value is None for value in values) or not parts[0]:
            continue
        stamp = parts[0]
        bars.append({"d": stamp, "label": stamp[5:16], "o": values[0], "h": values[1],
                     "l": values[2], "c": values[3], "v": values[4]})
    if not bars:
        raise DataUnavailable("东方财富暂无该股票 %d 分钟 K 线" % frequency)
    return _minute_payload(code, frequency, SOURCE_EASTMONEY, "https://quote.eastmoney.com/",
                           bars[-MAX_MINUTE_BARS:])


def fetch_minute_kline(code, frequency=1):
    """Minute K-lines at 1/5/15/30/60 minutes (Tencent first, East Money fallback)."""
    code = code_of(code)
    try:
        frequency = int(frequency)
    except (TypeError, ValueError):
        raise ValueError("分钟频率仅支持 1/5/15/30/60") from None
    if frequency not in MINUTE_FREQUENCIES:
        raise ValueError("分钟频率仅支持 1/5/15/30/60")
    symbol = full_code(code)
    try:
        return _tencent_minute_kline(code, symbol, frequency)
    except DataUnavailable as primary_error:
        try:
            return _eastmoney_minute_kline(code, frequency)
        except DataUnavailable as fallback_error:
            raise DataUnavailable("腾讯、东方财富分钟 K 线均暂不可用：%s；%s"
                                  % (primary_error, fallback_error)) from fallback_error


def _price_divisor(row):
    """East Money answers in cents unless fltt=2 is honoured; detect that fallback.

    In the raw (no ``fltt``) mode every price/ratio field is scaled by 10**f59 while
    volume and turnover amounts stay absolute, so a single divisor covers f43/f44/f45/
    f46/f60/f169/f162/f167/f168/f170/f171.
    """
    decimals = number(row.get("f59"))
    if decimals is not None and isinstance(row.get("f43"), int) and 0 <= decimals <= 6:
        return 10.0 ** int(decimals)
    return 1.0


def _parse_quote_moment(text):
    try:
        return dt.datetime.strptime(str(text), "%Y-%m-%d %H:%M:%S").replace(tzinfo=BEIJING)
    except (TypeError, ValueError):
        return None


def _compact_moment(value):
    """Compact East Money session stamp ``YYYYMMDDHHMM`` -> Beijing datetime."""
    return dt.datetime(value // 100000000, value // 1000000 % 100, value // 10000 % 100,
                       value // 100 % 100, value % 100, tzinfo=BEIJING)


def _session_windows(raw, day):
    """Parse East Money f80 (session windows of the quote day) into aware datetimes."""
    try:
        rows = json.loads(raw) if isinstance(raw, str) else (raw or [])
    except (TypeError, ValueError):
        return []
    expected = day.year * 10000 + day.month * 100 + day.day
    windows = []
    for item in rows if isinstance(rows, list) else []:
        try:
            begin, end = int(item["b"]), int(item["e"])
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
        if begin // 10000 != expected or end // 10000 != expected or end <= begin:
            continue
        windows.append((_compact_moment(begin), _compact_moment(end)))
    windows.sort()
    return windows


def quote_status(sessions_raw, quote_time, now=None):
    """Display label from the provider's session windows (f80) and the local clock.

    This is a phase label only: prices/times are never derived from the clock.
    """
    moment = now if isinstance(now, dt.datetime) else beijing_now()
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=BEIJING)
    quote_moment = _parse_quote_moment(quote_time)
    if quote_moment is None:
        return "未知"
    windows = _session_windows(sessions_raw, moment.date())
    if quote_moment.date() != moment.date():
        if windows and moment < windows[0][0]:
            return "未开盘"
        return "休市"
    if windows:
        for start, end in windows:
            if start <= moment <= end:
                return "交易中"
        if moment < windows[0][0]:
            return "集合竞价" if dt.time(9, 15) <= moment.time() < dt.time(9, 25) else "未开盘"
        if moment > windows[-1][1]:
            return "已收盘"
        return "午间休市"
    clock = moment.time()
    if clock < dt.time(9, 15):
        return "未开盘"
    if clock < dt.time(9, 30):
        return "集合竞价"
    if clock <= dt.time(11, 30):
        return "交易中"
    if clock < dt.time(13, 0):
        return "午间休市"
    if clock <= dt.time(15, 0):
        return "交易中"
    return "已收盘"


def _tencent_quote_row(text, symbol):
    match = re.search(r'v_%s="([^"]*)"' % re.escape(symbol), str(text or ""))
    if not match:
        return None
    row = match.group(1).split("~")
    return row if len(row) >= 31 else None


def _book_levels(row, start):
    levels = []
    for index in range(5):
        price = number(row[start + index * 2])
        volume = number(row[start + index * 2 + 1])
        if price is None or volume is None or price <= 0 or volume < 0:
            return None
        levels.append({"price": price, "volumeHands": volume})
    return levels


def _order_book(code):
    """Real five-level book from Tencent qt.gtimg.cn; (None, note) when unavailable."""
    symbol = full_code(code)
    try:
        text = request_text(TENCENT_QUOTE_URL + symbol)
    except DataUnavailable as exc:
        return None, "五档来源（%s）暂不可用：%s" % (SOURCE_TENCENT, exc)
    row = _tencent_quote_row(text, symbol)
    if row is None:
        return None, "五档来源（%s）返回格式异常" % SOURCE_TENCENT
    bids = _book_levels(row, 9)
    asks = _book_levels(row, 19)
    if (bids is None or asks is None
            or any(bids[index]["price"] < bids[index + 1]["price"] for index in range(4))
            or any(asks[index]["price"] > asks[index + 1]["price"] for index in range(4))
            or bids[0]["price"] > asks[0]["price"]):
        return None, "五档行情暂无有效买卖盘（可能停牌或已收市无挂单）"
    return {"time": _stamp_text(row[30]), "bids": bids, "asks": asks}, None


def fetch_quote(code):
    """Single-stock real quote (East Money snapshot + real five-level book)."""
    code = code_of(code)
    payload = request_json(EASTMONEY_QUOTE_URL, {
        "fltt": 2, "invt": 2, "secid": eastmoney_secid(code), "fields": QUOTE_FIELDS,
    })
    row = payload.get("data")
    if not isinstance(row, dict):
        raise DataUnavailable("东方财富未返回该股票报价（代码无效或停牌）")
    divisor = _price_divisor(row)

    def scaled(key):
        value = number(row.get(key))
        if value is None:
            return None
        return value if divisor == 1.0 else value / divisor

    latest = scaled("f43")
    if latest is None or latest <= 0:
        raise DataUnavailable("该股票暂无实时报价（可能停牌）")
    quote_time = None
    timestamp = number(row.get("f86"))
    if timestamp is not None and timestamp > 0:
        quote_time = dt.datetime.fromtimestamp(timestamp, BEIJING).strftime("%Y-%m-%d %H:%M:%S")
    quote = {
        "code": code, "name": str(row.get("f58") or code),
        "price": latest, "change": scaled("f169"), "pct": scaled("f170"),
        "open": scaled("f46"), "high": scaled("f44"), "low": scaled("f45"), "prev": scaled("f60"),
        "volumeHands": number(row.get("f47")), "amount": number(row.get("f48")),
        "turnover": scaled("f168"), "amplitude": scaled("f171"),
        "pe": scaled("f162"), "pb": scaled("f167"),
        "mktcap": number(row.get("f116")), "floatMktcap": number(row.get("f117")),
        # "More metrics" panel: raw provider fields only, no derivation, missing -> None.
        "average": positive(scaled("f71")),           # 均价, 元
        "volumeRatio": scaled("f50"),                 # 量比, 倍
        "limitUp": positive(scaled("f51")),           # 涨停价, 元
        "limitDown": positive(scaled("f52")),         # 跌停价, 元
        "totalShares": positive(number(row.get("f84"))),   # 总股本, 股
        "floatShares": positive(number(row.get("f85"))),   # 流通股本, 股
        "bps": meaningful_ratio(number(row.get("f92"))),   # 每股净资产, 元
        "peDynamic": meaningful_ratio(scaled("f162")),     # 市盈率(动), 倍
        "peStatic": meaningful_ratio(scaled("f163")),      # 市盈率(静), 倍
        "peTTM": meaningful_ratio(scaled("f164")),         # 市盈率(TTM), 倍
        "roe": meaningful_ratio(number(row.get("f173"))),  # ROE, 百分数
        "outerVolume": non_negative(number(row.get("f49"))),  # 外盘, 手
        "quoteStatus": quote_status(row.get("f80"), quote_time),
        "quoteTime": quote_time, "source": SOURCE_EASTMONEY,
        "sourceUrl": "https://quote.eastmoney.com/", "retrievedAt": now_iso(),
    }
    order_book, note = _order_book(code)
    quote["orderBook"] = order_book
    if order_book is None and note:
        quote["orderBookNote"] = note
    if order_book is not None:
        quote["source"] = SOURCE_EASTMONEY + "；五档：" + SOURCE_TENCENT
    return quote
