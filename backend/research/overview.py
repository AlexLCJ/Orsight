"""Deterministic research overview built from the reports a run already produced.

No extra model call is made. New runs store the derived overview with the run;
historical runs without one are derived on read from their saved decision and
role reports. If the original materials do not contain a section, the overview
says so instead of inventing a conclusion.
"""

from __future__ import annotations

import re

RATING = {"Buy": "买入", "Overweight": "增持", "Hold": "持有", "Underweight": "减持",
          "Sell": "卖出", "REVIEW": "需人工复核"}
RISK_WORDS = re.compile(r"风险|失效|止损|下行|回撤|缺口|不确定|限制|跌破|谨慎|负|脆弱|波动|暴露")
WATCH_WORDS = re.compile(r"关注|观察|触发|跌破|站上|窗口|财报|报告期|解禁|事件|条件|止盈|再评估|调整")
SECTION = re.compile(r"\*\*([^*\n]{1,32})\*\*\s*[:：]?\s*")


def _text(value):
    return value if isinstance(value, str) else ""


def _clean(value):
    text = _text(value)
    text = re.sub(r"`{1,3}", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _sentences(text, limit=40):
    text = _text(text)
    if not text:
        return []
    # Preserve line/section boundaries before collapsing whitespace; otherwise a
    # "Time Horizon" line and the next trader section fuse into one sentence.
    text = re.sub(r"\n+", "。", text)
    text = _clean(text)
    parts = re.split(r"(?<=[。！？!?；;])\s*", text)
    return [part.strip(" -—•") for part in parts if len(part.strip(" -—•")) >= 8][:limit]


def _sections(text):
    """Split the manager/trader markdown into bold-labelled sections."""
    text = _text(text)
    found = list(SECTION.finditer(text))
    out = {}
    for index, match in enumerate(found):
        start = match.end()
        end = found[index + 1].start() if index + 1 < len(found) else len(text)
        key = match.group(1).strip().lower().replace(" ", "_")
        value = _clean(text[start:end])
        if value:
            out[key] = value
    return out


def _first_sentences(text, count=2, limit=260):
    parts = _sentences(text, 12)
    chosen = []
    for part in parts:
        if len(" ".join(chosen + [part])) > limit and chosen:
            break
        chosen.append(part)
        if len(chosen) >= count:
            break
    return " ".join(chosen)[:limit]


def _role_reports(run):
    roles = run.get("roles") if isinstance(run.get("roles"), dict) else {}
    return {role: _text(item.get("report")) for role, item in roles.items()
            if isinstance(item, dict) and item.get("status") == "done" and _text(item.get("report"))}


def _decision_material(run, reports):
    pieces = [_text(run.get("decision"))]
    for role in ("ta-portfolio-manager", "ta-research-manager", "ta-trader"):
        if reports.get(role):
            pieces.append(reports[role])
    return "\n\n".join(piece for piece in pieces if piece)


def _strip_voice(text):
    text = re.sub(r"^(?:Conservative|Aggressive|Neutral)\s+Analyst\s*[:：]\s*", "", text, flags=re.I)
    text = re.sub(r"^[^：:]{1,18}(?:分析师|经理|研究员|交易代理|专家)[:：]\s*", "", text)
    return text.strip()


def _unique(items, limit):
    out = []
    seen = set()
    for item in items:
        key = item[:80]
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
        if len(out) >= limit:
            break
    return out


def _evidence(decision, sections, reports, count=3):
    source = sections.get("investment_thesis") or sections.get("rationale") or reports.get("ta-trader") or decision
    sentences = _sentences(source)
    ranked = []
    for sentence in sentences:
        score = 0
        if re.search(r"\d", sentence):
            score += 2
        if re.search(r"证据|结构|赔率|动能|收入|利润|毛利|现金流|均线|估值|缺口|数据", sentence):
            score += 2
        if len(sentence) < 18:
            score -= 1
        ranked.append((score, sentence))
    ranked.sort(key=lambda item: item[0], reverse=True)
    chosen = [sentence for score, sentence in ranked if score >= 0][:count * 2]
    if len(chosen) < count:
        chosen += [sentence for sentence in sentences if sentence not in chosen][:count]
    return [sentence[:220] + ("…" if len(sentence) > 220 else "") for sentence in chosen[:count]]


def _risks(decision, sections, reports, gaps, count=3):
    source = "\n".join([
        reports.get("ta-risk-conservative", ""),
        reports.get("ta-risk-aggressive", ""),
        reports.get("ta-risk-neutral", ""),
        sections.get("investment_thesis", ""),
        sections.get("rationale", ""),
        decision,
    ])
    sentences = []
    for sentence in _sentences(source):
        sentence = _strip_voice(sentence)
        if not RISK_WORDS.search(sentence) or sentence.startswith(("我", "我们", "你", "首先")):
            continue
        sentences.append(sentence)
    if gaps:
        sentences.insert(0, "本次有 %d 处资料缺口；缺失资料不能解读为“没有风险”或“没有交易”。" % len(gaps))
    ranked = []
    for sentence in sentences:
        score = 1
        if re.search(r"\d", sentence):
            score += 2
        if re.search(r"风险|失效|止损|回撤|缺口|波动|暴露", sentence):
            score += 1
        if len(sentence) > 260:
            score -= 1
        ranked.append((score, sentence))
    ranked.sort(key=lambda item: item[0], reverse=True)
    chosen = _unique([sentence for _score, sentence in ranked], count)
    if not chosen:
        chosen = ["来源没有给出明确的风险段落；请直接查看成员报告中的反方与风险讨论，不把缺少表述当作没有风险。"]
    return [sentence[:200] + ("…" if len(sentence) > 200 else "") for sentence in chosen]


def _watch(decision, sections, reports, count=3):
    source = "\n".join([
        sections.get("time_horizon", ""),
        sections.get("strategic_actions", ""),
        sections.get("price_target", ""),
        reports.get("ta-trader", ""),
        decision,
    ])
    sentences = []
    for sentence in _sentences(source):
        sentence = _strip_voice(sentence)
        if WATCH_WORDS.search(sentence) and "not provided" not in sentence.lower() and not sentence.startswith("但"):
            sentences.append(sentence)
    chosen = _unique(sentences, count)
    if not chosen:
        chosen = ["来源未给出明确的后续观察事项；以成员报告中的价格、财报和事件条件为准。"]
    return [sentence[:200] + ("…" if len(sentence) > 200 else "") for sentence in chosen]


def _gap_summary(gaps):
    reasons = []
    for gap in gaps[:40]:
        if not isinstance(gap, dict):
            continue
        reason = _clean(gap.get("reason"))
        if reason:
            reasons.append(reason)
    return reasons


def build(run):
    """Return a user-facing overview; never fabricates evidence absent from the run."""
    if not isinstance(run, dict):
        return None
    reports = _role_reports(run)
    decision = _text(run.get("decision"))
    sections = _sections(decision)
    rating = run.get("rating")
    gaps = run.get("dataGaps") if isinstance(run.get("dataGaps"), list) else []
    missing = run.get("missingRoles") if isinstance(run.get("missingRoles"), list) else []
    sources = run.get("dataSources") if isinstance(run.get("dataSources"), list) else []
    status = run.get("status")
    if not decision and not reports:
        return None
    executive = sections.get("executive_summary") or sections.get("summary") or sections.get("rationale")
    conclusion = _first_sentences(executive or decision, 2, 300)
    if not conclusion:
        conclusion = _first_sentences(reports.get("ta-portfolio-manager") or reports.get("ta-research-manager"), 2, 300)
    if not conclusion:
        conclusion = "该报告没有留下可读的经理结论文本；请查看下方成员报告。"
    unavailable_mentions = sum(1 for report in reports.values() if "DATA_UNAVAILABLE" in report)
    limited = bool(gaps or missing or unavailable_mentions or status in ("partial", "failed", "cancelled") or not sources)
    if not sources:
        coverage = "本次没有记录到可展示的数据来源；结论可信边界受限。"
    elif limited:
        coverage = ("本次记录到 %d 处资料缺口、%d 个角色未产出，%d 份报告明确提到 DATA_UNAVAILABLE；"
                    "结论主要基于已完成的 %d 份角色报告和 %d 项来源。缺失资料不等于没有风险，"
                    "也不等于没有交易，不能把评级当作全量证据。" % (
                        len(gaps), len(missing), unavailable_mentions, len(reports), len(sources)))
    else:
        coverage = ("本次未识别到资料缺口，已记录 %d 项数据来源；仍受公开数据覆盖、模型判断和未做样本外检验的限制。"
                    % len(sources))
    rating_label = RATING.get(rating, "未给出评级" if not rating else str(rating))
    return {
        "rating": rating,
        "ratingLabel": rating_label,
        "conclusion": conclusion,
        "keyEvidence": _evidence(decision, sections, reports),
        "risks": _risks(decision, sections, reports, gaps),
        "coverage": coverage,
        "limited": limited,
        "dataGaps": len(gaps),
        "missingRoles": list(missing),
        "unavailableMentions": unavailable_mentions,
        "dataSources": list(sources),
        "watch": _watch(decision, sections, reports),
        "derivedFrom": "final_reports" if decision else "stored_role_reports",
        "historicalFallback": True,
        "notice": "由最终经理判断与已保存成员报告提炼；未新增事实或模型调用。",
    }


def ensure(run):
    """Use a stored overview when present, otherwise derive it from saved text."""
    stored = run.get("overview") if isinstance(run, dict) else None
    if isinstance(stored, dict) and _text(stored.get("conclusion")):
        return stored
    return build(run)
