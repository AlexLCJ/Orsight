"""Bounded read-only disclosure retrieval for ordinary chat, without a research worker."""
from __future__ import annotations

import concurrent.futures
import datetime as dt
import re

from backend.data import cn_research

FINANCIAL = re.compile(r"财报|财务|基本面|年报|季报|半年报|业绩|营收|净利润|现金流|资产负债|利润表|financial|fundamental", re.I)
NEWS = re.compile(r"公告|新闻|资讯|最新消息|news|announcement", re.I)
BEIJING = dt.timezone(dt.timedelta(hours=8))


def wants_disclosures(question):
    return bool(FINANCIAL.search(question) or NEWS.search(question))


def wants_market(question, known_stocks=()):
    if re.search(r"\d{6}|股|行情|大盘|上证|深成指|创业板|板块|盘面|财报|财务|公告|新闻|业绩|营收|现金流|资产负债", question):
        return True
    return any(len(s.get("name", "")) >= 2 and s["name"] in question for s in known_stocks)


def collect(question, stocks, enabled, today=None):
    """Return prompt blocks, source records and tool outcomes. Never fake missing evidence.

    At most two named companies, four financial calls per company and one
    announcement/news page per source. Calls run concurrently, use the shared
    adapter's 15s request limit/cache/cooldown, and never start a model.
    """
    today = today or dt.datetime.now(BEIJING).date()
    dates = re.findall(r"(?<!\d)(\d{4}-\d{2}-\d{2})(?!\d)", question)
    try:
        as_of = min(today, dt.date.fromisoformat(dates[-1])) if dates else today
    except ValueError:
        as_of = today
    start = (as_of - dt.timedelta(days=14)).isoformat()
    if len(dates) >= 2:
        try:
            start = min(dt.date.fromisoformat(dates[0]), as_of).isoformat()
        except ValueError:
            pass
    at = dt.datetime.now(BEIJING).isoformat(timespec="seconds")
    financial = bool(FINANCIAL.search(question)) and enabled("company-facts")
    news = bool(NEWS.search(question)) and enabled("search-documents")
    tasks, groups = [], {}
    for tool_id, label, wanted in (("company-facts", "公司与财务", financial), ("search-documents", "公告与资讯", news)):
        if not wanted:
            continue
        groups[tool_id] = {"id": tool_id, "name": label, "status": "ok", "retrievedAt": at,
                           "stocks": [{"code": s["code"], "name": s.get("name", s["code"])} for s in stocks[:2]]}
        for stock in stocks[:2]:
            code = stock["code"]
            if not re.fullmatch(r"(?:00|30|60|68)\d{4}", code):
                continue
            symbol = code + (".SS" if code.startswith(("60", "68")) else ".SZ")
            name = stock.get("name") or code
            if tool_id == "company-facts":
                tasks.append((tool_id, name, cn_research.get_fundamentals, (symbol, as_of.isoformat()), {}))
                freq = "annual" if "年报" in question or "年度" in question else "quarterly"
                if re.search(r"财报|财务|现金流|业绩质量", question):
                    tasks.append((tool_id, name, cn_research.get_cashflow, (symbol, freq, as_of.isoformat()), {}))
                if "资产负债" in question:
                    tasks.append((tool_id, name, cn_research.get_balance_sheet, (symbol, freq, as_of.isoformat()), {}))
                if "利润表" in question:
                    tasks.append((tool_id, name, cn_research.get_income_statement, (symbol, freq, as_of.isoformat()), {}))
            else:
                tasks.append((tool_id, name, cn_research.get_news, (symbol, start, as_of.isoformat()), {"max_pages": 1}))
    if not groups:
        return [], [], []
    blocks, sources, outcomes = [], [], {key: [] for key in groups}
    if tasks:
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            futures = [(task, pool.submit(task[2], *task[3], **task[4])) for task in tasks]
            for (tool_id, name, _fn, _args, _kwargs), future in futures:
                try:
                    text = future.result()
                    if not isinstance(text, str) or not text.strip():
                        raise ValueError("Empty evidence")
                    state = "no_data" if re.search(r"NO_DATA_AVAILABLE|NO_DISCLOSURE_IN_SOURCE", text) else "ok"
                except cn_research.DisclosureNoData:
                    text, state = "该来源没有返回所需的已披露记录，不代表公司没有相关数据或事件。", "no_data"
                except Exception as exc:
                    if type(exc).__name__ == "NoMarketDataError":
                        text, state = "该来源没有返回所需的已披露记录，不代表公司没有相关数据或事件。", "no_data"
                    else:
                        text, state = ("财务数据暂时未能取得" if tool_id == "company-facts" else "公告与资讯暂时未能取得") + "（来源连接失败或暂时不可用）；不能据此推断公司没有相关披露。", "unavailable"
                outcomes[tool_id].append(state)
                blocks.append({"label": name + " · " + groups[tool_id]["name"], "retrievedAt": at,
                               "text": text + "\n仅使用以上返回资料；本次查询不覆盖所请求的全部历史或公告全文。用户指定报告期时须核对，未命中的报告期明确说明缺口，不能用最近一期替代。"})
    for tool_id, record in groups.items():
        states = outcomes[tool_id]
        record["status"] = ("ok" if states and all(s == "ok" for s in states) else
                            "partial" if "ok" in states else "no_data" if "no_data" in states else "unavailable")
        if not stocks:
            record.update(status="no_data", reason="未识别到具体 A 股公司，请提供公司全名或代码")
            blocks.append({"label": record["name"] + " · 查询范围", "retrievedAt": at, "text": record["reason"]})
        elif not states:
            record.update(status="no_data", reason="本工具目前只覆盖沪深 A 股，该市场尚未接入")
            blocks.append({"label": record["name"] + " · 查询范围", "retrievedAt": at, "text": record["reason"]})
        elif record["status"] != "ok":
            record["reason"] = {"partial": "部分资料未取得", "no_data": "该来源未返回所需披露", "unavailable": "数据源暂不可用"}[record["status"]]
        if len(stocks) > 2:
            record["reason"] = "本次只查询前两家公司，其余公司未查询"
            record["status"] = "partial"
            blocks.append({"label": record["name"] + " · 查询范围", "retrievedAt": at, "text": record["reason"]})
        if "ok" in states:
            sources.append({"title": "东方财富 · %s（截至 %s，检索于 %s）" % (record["name"], as_of, at),
                            "type": "data", "url": "https://data.eastmoney.com/"})
    return blocks, sources, list(groups.values())
