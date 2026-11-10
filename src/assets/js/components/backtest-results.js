/* ==========================================================
   backtest-results.js — 回测工作台「四类结果」可复用组件
   ----------------------------------------------------------
   纯原生 JS + 内联 SVG，无外部依赖。配合
   src/assets/css/pages-backtest-results.css 使用。

   API：
     TA.backtestResults.render(container, options) -> instance
       options = {
         result,        // /api/backtest/jobs/:id/result 的 result（新结果含 result.ledger）
         job,           // 任务 manifest / public job
         strategy,      // 可选，策略对象或字符串 {name, version, sourceVersionId}
         availability,  // 可选，服务端可用性对象；缺省用 result.availability
         technicalLog,  // 可选，技术/生命周期日志：字符串或 [{time,stage,level,message,location}]
         legacy,        // 可选，显式按旧结果渲染（availability.ledger===false 时自动启用）
         csvUrl,        // 可选，字符串或 function(kind)->url；缺省用 jobId 拼 /export?kind=fills
         names,         // 可选，{code: name} 名称补充
         chartHeight,   // 可选，净值曲线像素高度
         onLookupFill   // 可选，点击曲线买卖标记 / 关联成交时回调 (fillId, fill)
       }
     TA.backtestResults.destroy(container)

   DOM 契约（关键钩子，供外层页面与验收脚本使用）：
     [data-bt-results]                        根节点
     [data-bt-anchor=equity|holdings|fills|logs]  锚点小菜单
     [data-bt-section=...]                    四个分区（按顺序）
     [data-bt-legacy-banner]                  旧结果未记录横幅
     [data-bt-chart] / [data-bt-chart-tip] / [data-bt-chart-legend]
     [data-bt-chart-mode=normalized|equity|return] / [data-bt-chart-markers]
     [data-bt-chart-reset] / [data-bt-chart-range]
     [data-bt-marker][data-fill-id]           曲线买卖标记
     [data-bt-hold-metrics] / [data-bt-hold-date] / [data-bt-hold-account]
     [data-bt-hold-positions] / [data-bt-sym-region]
     [data-bt-fills-region] / [data-bt-fills-csv] / [data-bt-fills-readout]
     [data-bt-fill-row][data-fill-id] / [data-bt-roundtrips]
     [data-bt-log-tab] / [data-bt-log-filters] / [data-bt-log-region]
     [data-bt-decision-fill]
     [data-bt-not-recorded=ledger|equity|positions|fills|decisions|symbolSummary|technical]
   ========================================================== */
(function (global) {
  'use strict';

  var TA = global.TA = global.TA || {};
  var BTRE = TA.backtestResults = TA.backtestResults || {};
  BTRE.version = '2026-11-05.1';

  /* =========================================================
     0. 基础工具
     ========================================================= */
  function localEsc(s) {
    if (s === null || s === undefined) return '';
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function esc(s) { return (TA.esc || localEsc)(s); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v === 'string') {
      var n = Number(v.replace(/,/g, ''));
      return isFinite(n) ? n : null;
    }
    return null;
  }
  function firstNum() {
    for (var i = 0; i < arguments.length; i++) {
      var n = num(arguments[i]);
      if (n !== null) return n;
    }
    return null;
  }
  function clampInt(v, a, b) { v = Math.round(Number(v) || 0); return Math.min(b, Math.max(a, v)); }
  function fmtNum(v, d) {
    if (!isNum(v)) return '—';
    var digits = (d === undefined) ? 2 : d;
    try {
      return Number(v).toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    } catch (e) {
      return Number(v).toFixed(digits);
    }
  }
  function fmtInt(v) {
    if (!isNum(v)) return '—';
    try { return Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 0 }); } catch (e) { return String(Math.round(v)); }
  }
  function fmtPrice(v) { return isNum(v) ? fmtNum(v, 2) : '—'; }
  function fmtShares(v) { return isNum(v) ? fmtInt(v) : '—'; }
  function fmtWan(v) {
    if (!isNum(v)) return '—';
    var abs = Math.abs(v);
    if (abs >= 1e8) return fmtNum(v / 1e8, 2) + '亿';
    if (abs >= 1e4) return fmtNum(v / 1e4, 2) + '万';
    return fmtNum(v, 2);
  }
  function fmtMoney(v) {
    if (!isNum(v)) return '—';
    return '¥' + fmtNum(v, 2);
  }
  function fmtMoneyShort(v) {
    if (!isNum(v)) return '—';
    var abs = Math.abs(v);
    if (abs >= 1e8) return '¥' + fmtNum(v / 1e8, 2) + '亿';
    if (abs >= 1e4) return '¥' + fmtNum(v / 1e4, 2) + '万';
    return '¥' + fmtNum(v, 2);
  }
  function fmtSignedMoney(v) {
    if (!isNum(v)) return '—';
    return (v > 0 ? '+' : '') + fmtMoney(v);
  }
  function dirClass(v) { return Number(v) > 0 ? 'up' : (Number(v) < 0 ? 'down' : 'flat'); }
  function fmtSignedPctRatio(v, d) {
    if (!isNum(v)) return '—';
    var digits = (d === undefined) ? 2 : d;
    return (v > 0 ? '+' : '') + (Number(v) * 100).toFixed(digits) + '%';
  }
  function fmtPctValue(v, d) {
    if (!isNum(v)) return '—';
    var digits = (d === undefined) ? 2 : d;
    return (v > 0 ? '+' : '') + Number(v).toFixed(digits) + '%';
  }
  function fmtReturnRatio(v) {
    if (!isNum(v)) return '—';
    /* 旧结果 returnPct 为小数（0.0623），新账本沿用同一约定；超过 ±300% 视为已是百分数。 */
    if (Math.abs(v) > 3) return fmtPctValue(v, 2);
    return fmtSignedPctRatio(v, 2);
  }
  function fmtWeight(v) {
    if (!isNum(v)) return '—';
    return Number(v * 100).toFixed(2) + '%';
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function dateKey(v) {
    if (!v) return '';
    var s = String(v);
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[1] + '-' + m[2] + '-' + m[3];
    var d = new Date(s);
    if (!isNaN(d.getTime())) return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    return s;
  }
  function shortDate(dk) {
    if (!dk || dk.length < 10) return dk || '';
    return dk.slice(5);
  }
  function fmtDateTime(v) {
    if (!v) return '—';
    var s = String(v).replace('T', ' ');
    return s.length > 19 ? s.slice(0, 19) : s;
  }
  function icon(name, size) { return (TA.icon ? TA.icon(name, size) : ''); }
  function svgIcon(name) { return (TA.svg ? TA.svg(name) : ''); }
  function checkBoxSvg() { return svgIcon('check') || '✓'; }
  function qs(root, sel) { return root ? root.querySelector(sel) : null; }
  function qsa(root, sel) {
    if (!root) return [];
    return Array.prototype.slice.call(root.querySelectorAll(sel));
  }
  function extend(target) {
    for (var i = 1; i < arguments.length; i++) {
      var src = arguments[i];
      if (!src) continue;
      for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) target[k] = src[k];
    }
    return target;
  }
  function unique(arr) {
    var out = [], seen = {};
    (arr || []).forEach(function (v) {
      if (v === null || v === undefined || v === '') return;
      var k = String(v);
      if (seen[k]) return;
      seen[k] = 1;
      out.push(v);
    });
    return out;
  }
  function debounce(fn, wait) {
    if (TA.debounce) return TA.debounce(fn, wait || 200);
    var t = null;
    return function () {
      var args = arguments, ctx = this;
      if (t) clearTimeout(t);
      t = setTimeout(function () { fn.apply(ctx, args); }, wait || 200);
    };
  }
  function toast(title, desc, type) {
    if (TA.ui && typeof TA.ui.toast === 'function') {
      TA.ui.toast({ title: title, desc: desc || '', type: type || 'info' });
    }
  }
  function tag(text, cls) { return '<span class="tag ' + (cls || 'gray') + '">' + esc(text) + '</span>'; }
  function pickFlag(value, fallback) {
    if (typeof value === 'boolean') return value;
    if (value && typeof value === 'object' && typeof value.available === 'boolean') return value.available;
    if (typeof value === 'string') {
      var s = value.toLowerCase();
      if (s === 'available' || s === 'recorded' || s === 'ok' || s === 'true') return true;
      if (s === 'not_recorded' || s === 'not_supported' || s === 'unavailable' || s === 'missing' || s === 'false') return false;
    }
    return fallback;
  }
  function hasData(v) { return Array.isArray(v) && v.length > 0; }
  function inList(arr, v) { return arr.indexOf(v) >= 0; }

  /* =========================================================
     1. 结果模型归一化（新账本 / 旧结果）
     ========================================================= */
  function normSide(v) {
    var s = String(v === null || v === undefined ? '' : v).toLowerCase();
    if (s === 'buy' || s === 'b' || s === '买' || s === '买入' || s.indexOf('buy') >= 0) return 'buy';
    if (s === 'sell' || s === 's' || s === '卖' || s === '卖出' || s.indexOf('sell') >= 0) return 'sell';
    return s || '';
  }
  function sideLabel(side) { return side === 'buy' ? '买入' : (side === 'sell' ? '卖出' : (side || '—')); }
  function sideTag(side) {
    if (side === 'buy') return '<span class="tag red">买入</span>';
    if (side === 'sell') return '<span class="tag green">卖出</span>';
    return '<span class="tag gray">' + esc(sideLabel(side)) + '</span>';
  }
  function levelLabel(level) {
    var s = String(level || '').toUpperCase();
    if (s === 'INFO' || s === 'INFORMATION') return '信息';
    if (s === 'WARN' || s === 'WARNING') return '警告';
    if (s === 'ERROR' || s === 'ERR' || s === 'FATAL') return '错误';
    if (s === 'DEBUG' || s === 'TRACE') return '调试';
    return level ? String(level) : '信息';
  }
  function levelTag(level) {
    var s = String(level || '').toUpperCase();
    var cls = 'gray';
    if (s === 'WARN' || s === 'WARNING') cls = 'warn';
    else if (s === 'ERROR' || s === 'ERR' || s === 'FATAL') cls = 'red';
    else if (s === 'INFO' || s === 'INFORMATION') cls = 'gray';
    return tag(levelLabel(level) + (level && levelLabel(level) !== String(level) ? ' · ' + String(level).toUpperCase() : ''), cls);
  }
  function actionLabel(action) {
    var s = String(action || '').toLowerCase();
    if (s === 'buy' || s.indexOf('买') >= 0) return '买入';
    if (s === 'sell' || s.indexOf('卖') >= 0) return '卖出';
    if (s === 'skip' || s.indexOf('跳过') >= 0) return '跳过';
    if (s === 'hold' || s.indexOf('持有') >= 0) return '持有';
    return action ? String(action) : '—';
  }
  function actionTag(action) {
    var label = actionLabel(action);
    var cls = 'gray';
    if (label === '买入') cls = 'red';
    else if (label === '卖出') cls = 'green';
    else if (label === '跳过') cls = 'warn';
    return '<span class="tag ' + cls + '">' + esc(label) + '</span>';
  }
  function precisionLabel(v) {
    if (!v) return '日线';
    var s = String(v).toLowerCase();
    if (s.indexOf('minute') >= 0 || s.indexOf('分钟') >= 0) return '分钟级';
    if (s.indexOf('second') >= 0 || s.indexOf('秒') >= 0) return '秒级';
    if (s.indexOf('open') >= 0) return '次日开盘';
    if (s.indexOf('close') >= 0) return '当日收盘';
    if (s.indexOf('day') >= 0 || s.indexOf('daily') >= 0) return '日线';
    return String(v);
  }

  function normalizeEquityPoint(p) {
    if (!p || typeof p !== 'object') return null;
    var date = dateKey(p.date || p.d || p.day);
    var equity = firstNum(p.equity, p.value, p.netValue);
    if (!date || equity === null) return null;
    return {
      date: date,
      equity: equity,
      cash: firstNum(p.cash),
      positionValue: firstNum(p.positionValue, p.position, p.marketValue),
      benchmarkEquity: firstNum(p.benchmarkEquity, p.benchmark),
      indexEquity: firstNum(p.indexEquity, p.index),
      benchmarkClose: firstNum(p.benchmarkClose),
      indexClose: firstNum(p.indexClose),
      raw: p
    };
  }
  function normalizeEquity(primary, fallback) {
    var src = hasData(primary) ? primary : (hasData(fallback) ? fallback : []);
    var out = [];
    for (var i = 0; i < src.length; i++) {
      var p = normalizeEquityPoint(src[i]);
      if (p) out.push(p);
    }
    return out;
  }
  function normalizeFill(f, i) {
    var shares = firstNum(f.shares, f.quantity, f.qty);
    var gross = firstNum(f.grossAmount, f.amount, f.turnover);
    var price = firstNum(f.price, f.fillPrice, f.tradePrice);
    if (price === null && gross !== null && shares) price = gross / shares;
    return {
      fillId: String(f.fillId || f.id || f.fill_id || ('fill_' + (i + 1))),
      decisionDate: dateKey(f.decisionDate || f.signalDate),
      date: dateKey(f.date || f.fillDate || f.tradeDate || f.decisionDate),
      code: String(f.code || f.symbol || ''),
      side: normSide(f.side || f.direction),
      shares: shares,
      price: price,
      grossAmount: gross,
      commission: firstNum(f.commission, f.commissionFee),
      stampDuty: firstNum(f.stampDuty, f.stampTax),
      slippageAmount: firstNum(f.slippageAmount, f.slippage),
      feeTotal: firstNum(f.feeTotal, f.fees),
      netCashFlow: firstNum(f.netCashFlow),
      cashAfter: firstNum(f.cashAfter),
      sharesAfter: firstNum(f.sharesAfter),
      reason: String(f.reason || f.trigger || ''),
      decisionId: String(f.decisionId || f.signalId || ''),
      timePrecision: f.timePrecision || f.precision || '',
      raw: f
    };
  }
  function normalizePosition(p) {
    if (!p || typeof p !== 'object') return null;
    var date = dateKey(p.date || p.day);
    var code = String(p.code || p.symbol || '');
    if (!date || !code) return null;
    return {
      date: date,
      code: code,
      name: String(p.name || ''),
      shares: firstNum(p.shares, p.quantity),
      avgCost: firstNum(p.avgCost, p.costPrice, p.cost),
      close: firstNum(p.close, p.price, p.valuationPrice),
      marketValue: firstNum(p.marketValue, p.value),
      weight: firstNum(p.weight, p.positionWeight),
      unrealizedPnl: firstNum(p.unrealizedPnl),
      realizedPnl: firstNum(p.realizedPnl),
      cash: firstNum(p.cash),
      equity: firstNum(p.equity),
      raw: p
    };
  }
  function normalizeSymbol(s) {
    if (!s || typeof s !== 'object') return null;
    var code = String(s.code || s.symbol || '');
    if (!code) return null;
    return {
      code: code,
      name: String(s.name || ''),
      buyFills: firstNum(s.buyFills, s.buyCount, s.buys),
      sellFills: firstNum(s.sellFills, s.sellCount, s.sells),
      sharesOpen: firstNum(s.sharesOpen, s.openShares),
      realizedPnl: firstNum(s.realizedPnl),
      unrealizedPnl: firstNum(s.unrealizedPnl),
      fees: firstNum(s.fees, s.feeTotal),
      totalPnl: firstNum(s.totalPnl),
      finalMarketValue: firstNum(s.finalMarketValue, s.marketValue),
      raw: s
    };
  }
  function normalizeDecision(d, i) {
    if (!d || typeof d !== 'object') return null;
    return {
      decisionId: String(d.decisionId || d.id || ('decision_' + (i + 1))),
      date: dateKey(d.date || d.day || d.time),
      time: d.time && String(d.time).length > 10 ? fmtDateTime(d.time) : '',
      code: String(d.code || d.symbol || ''),
      signal: String(d.signal || d.signalName || ''),
      action: d.action || d.decision || '',
      reason: String(d.reason || d.skipReason || d.note || ''),
      level: String(d.level || 'INFO').toUpperCase(),
      fillId: d.fillId ? String(d.fillId) : '',
      detail: d.detail ? String(d.detail) : '',
      raw: d
    };
  }
  function normalizeRoundTrip(t, i) {
    if (!t || typeof t !== 'object') return null;
    return {
      entryDate: dateKey(firstNumRaw(t.entryDate, t.buyDate, t.openDate)),
      entryPrice: firstNum(t.entryPrice, t.buyPrice, t.openPrice),
      exitDate: dateKey(firstNumRaw(t.exitDate, t.sellDate, t.closeDate)),
      exitPrice: firstNum(t.exitPrice, t.sellPrice, t.closePrice),
      shares: firstNum(t.shares, t.quantity),
      holdDays: firstNum(t.holdDays, t.holdingDays),
      pnl: firstNum(t.pnl, t.profit),
      returnPct: firstNum(t.returnPct, t.pnlPct, t.returnRatio),
      raw: t
    };
  }
  function firstNumRaw() {
    for (var i = 0; i < arguments.length; i++) {
      if (arguments[i] !== null && arguments[i] !== undefined && arguments[i] !== '') return arguments[i];
    }
    return null;
  }
  function normalizeTechLog(src) {
    var out = [];
    if (!src) return out;
    if (Array.isArray(src)) {
      src.forEach(function (item) {
        if (item === null || item === undefined) return;
        if (typeof item === 'string') {
          var level = guessLevel(item);
          out.push({ time: '', stage: '', level: level, text: item, location: '' });
          return;
        }
        var text = item.message || item.text || item.output || item.error || item.line || '';
        var loc = item.location || '';
        if (!loc && (item.line !== undefined || item.column !== undefined)) {
          loc = '行 ' + (item.line !== undefined ? item.line : '?') + (item.column !== undefined ? ':' + item.column : '');
        }
        out.push({
          time: item.time || item.timestamp || item.at || '',
          stage: item.stage || item.phase || item.step || '',
          level: String(item.level || guessLevel(text)).toUpperCase(),
          text: String(text),
          location: String(loc)
        });
      });
      return out;
    }
    if (typeof src === 'string') {
      src.split(/\r?\n/).forEach(function (line) {
        if (!line.trim()) return;
        /* 纯文本日志常见前缀：2026-05-06 09:30:02 或 2026-05-06T09:30:02；能识别则拆出时间列。 */
        var m = line.match(/^\s*(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\s+|$)(.*)$/);
        if (m) {
          var rest = m[3] || '';
          out.push({ time: m[1] + ' ' + m[2], stage: '', level: guessLevel(rest || line), text: rest || line, location: '' });
        } else {
          out.push({ time: '', stage: '', level: guessLevel(line), text: line, location: '' });
        }
      });
    }
    return out;
  }
  function guessLevel(text) {
    var s = String(text || '');
    if (/error|错误|失败|exception|traceback|timeout|超时/i.test(s)) return 'ERROR';
    if (/warn|警告|注意/i.test(s)) return 'WARN';
    return 'INFO';
  }

  function buildModel(options) {
    options = options || {};
    var result = options.result || {};
    var job = options.job || {};
    var ledger = result.ledger && typeof result.ledger === 'object' ? result.ledger : null;
    var av = {};
    if (options.availability && typeof options.availability === 'object') av = options.availability;
    else if (result.availability && typeof result.availability === 'object') av = result.availability;
    else if (ledger && ledger.availability && typeof ledger.availability === 'object') av = ledger.availability;

    var ledgerFlag = pickFlag(av.ledger, null);
    var legacy = options.legacy === true || ledgerFlag === false || !ledger;

    var model = {
      options: options,
      result: result,
      job: job,
      ledger: ledger,
      legacy: !!legacy,
      availability: av,
      equity: normalizeEquity(ledger ? ledger.equity : null, result.equity),
      fills: [],
      positions: [],
      symbols: [],
      decisions: [],
      roundTrips: [],
      technical: [],
      names: {},
      metrics: result.metrics || {},
      account: null,
      fees: null,
      indexMeta: result.index || null,
      indexName: '',
      code: '',
      name: '',
      jobId: String(job.jobId || job.id || result.jobId || ''),
      strategyName: '',
      strategyVersion: '',
      rangeStart: '',
      rangeEnd: '',
      openPosition: result.openPosition || null,
      reconciliation: ledger && ledger.reconciliation ? ledger.reconciliation : null,
      notes: Array.isArray(result.notes) ? result.notes : [],
      limits: Array.isArray(result.limits) ? result.limits : [],
      limitsExplicit: Array.isArray(result.limits),
      feesFromFills: false
    };

    if (!legacy && ledger) {
      model.fills = (Array.isArray(ledger.fills) ? ledger.fills : []).map(normalizeFill).filter(Boolean);
      model.positions = (Array.isArray(ledger.positions) ? ledger.positions : []).map(normalizePosition).filter(Boolean);
      model.symbols = (Array.isArray(ledger.symbolSummary) ? ledger.symbolSummary : []).map(normalizeSymbol).filter(Boolean);
      model.decisions = (Array.isArray(ledger.decisions) ? ledger.decisions : []).map(normalizeDecision).filter(Boolean);
      model.account = ledger.account && typeof ledger.account === 'object' ? ledger.account : null;
    }
    model.roundTrips = (hasData(ledger && ledger.completedTrades) ? ledger.completedTrades : result.trades || [])
      .map(normalizeRoundTrip).filter(Boolean);

    /* 记录状态：区分「缺字段」和「真实空数组」，空数组不会被伪装成未记录 */
    var arrFlags = {};
    if (!legacy && ledger) {
      arrFlags.positions = Array.isArray(ledger.positions) ? true : pickFlag(av.positions, false);
      arrFlags.fills = Array.isArray(ledger.fills) ? true : pickFlag(av.fills, false);
      arrFlags.decisions = Array.isArray(ledger.decisions) ? true : pickFlag(av.decisions, false);
      arrFlags.symbolSummary = Array.isArray(ledger.symbolSummary) ? true : pickFlag(av.symbolSummary, false);
    } else {
      arrFlags.positions = false;
      arrFlags.fills = false;
      arrFlags.decisions = false;
      arrFlags.symbolSummary = false;
    }
    model.recorded = {
      ledger: !legacy,
      equity: model.equity.length > 0 || pickFlag(av.equity, false),
      positions: !!arrFlags.positions,
      fills: !!arrFlags.fills,
      decisions: !!arrFlags.decisions,
      symbolSummary: !!arrFlags.symbolSummary
    };

    /* 名称表 */
    if (options.names && typeof options.names === 'object') extend(model.names, options.names);
    if (result.symbolNames && typeof result.symbolNames === 'object') extend(model.names, result.symbolNames);
    var codeCandidates = [];
    if (job.code) { codeCandidates.push(String(job.code)); if (job.name) model.names[String(job.code)] = String(job.name); }
    model.positions.concat(model.fills, model.symbols, model.decisions).forEach(function (row) {
      if (row.code) {
        codeCandidates.push(row.code);
        if (row.name) model.names[row.code] = row.name;
      }
    });
    if (hasData(model.symbols)) codeCandidates.push(model.symbols[0].code);
    model.code = unique(codeCandidates)[0] || '';
    model.name = model.names[model.code] || job.name || '';

    /* 区间 / 策略信息 */
    var range = job.range && typeof job.range === 'object' ? job.range : null;
    model.rangeStart = (range && range.start) || (model.equity.length ? model.equity[0].date : '');
    model.rangeEnd = (range && range.end) || (model.equity.length ? model.equity[model.equity.length - 1].date : '');
    var strategy = options.strategy || job.strategy || null;
    if (typeof strategy === 'string') strategy = { name: strategy };
    if (strategy) {
      model.strategyName = String(strategy.name || strategy.title || '');
      model.strategyVersion = String(strategy.version || strategy.versionLabel || '');
    }
    if (!model.strategyName && job.strategyName) model.strategyName = String(job.strategyName);
    if (!model.strategyVersion && job.strategyVersion) model.strategyVersion = String(job.strategyVersion);

    /* 现金 / 权益 / 盈亏 / 费用汇总 */
    var lastEq = model.equity.length ? model.equity[model.equity.length - 1] : null;
    var firstEq = model.equity.length ? model.equity[0] : null;
    var lastPositions = [];
    if (model.positions.length) {
      var lastPosDate = model.positions[model.positions.length - 1].date;
      for (var i = model.positions.length - 1; i >= 0; i--) {
        if (model.positions[i].date !== lastPosDate) break;
        lastPositions.unshift(model.positions[i]);
      }
    }
    var lastPositionValue = null;
    lastPositions.forEach(function (p) {
      if (isNum(p.marketValue)) lastPositionValue = (lastPositionValue || 0) + p.marketValue;
    });
    var account = model.account || {};
    model.initialCash = firstNum(account.initialCash, job.params && job.params.capital, model.metrics.startEquity);
    model.finalEquity = firstNum(account.finalEquity, lastEq && lastEq.equity, model.metrics.finalEquity);
    model.finalCash = firstNum(account.finalCash, lastEq && lastEq.cash);
    model.finalPositionValue = firstNum(account.finalPositionValue, lastEq && lastEq.positionValue, lastPositionValue);
    model.realizedPnl = firstNum(account.realizedPnl);
    model.unrealizedPnl = firstNum(account.unrealizedPnl);
    if (model.realizedPnl === null && model.symbols.length) {
      var sumR = 0, hasR = false;
      model.symbols.forEach(function (s) { if (isNum(s.realizedPnl)) { sumR += s.realizedPnl; hasR = true; } });
      if (hasR) model.realizedPnl = sumR;
    }
    if (model.unrealizedPnl === null && model.symbols.length) {
      var sumU = 0, hasU = false;
      model.symbols.forEach(function (s) { if (isNum(s.unrealizedPnl)) { sumU += s.unrealizedPnl; hasU = true; } });
      if (hasU) model.unrealizedPnl = sumU;
    }

    /* 费用：优先账本账户汇总；否则退回逐笔成交累加 */
    var feeSrc = account.fees && typeof account.fees === 'object' ? account.fees : null;
    if (feeSrc) {
      var fCom = num(feeSrc.commission), fSd = num(feeSrc.stampDuty), fSl = num(feeSrc.slippage), fTotal = num(feeSrc.total);
      if (fTotal === null && (fCom !== null || fSd !== null || fSl !== null)) {
        fTotal = (fCom || 0) + (fSd || 0) + (fSl || 0);
      }
      model.fees = { commission: fCom, stampDuty: fSd, slippage: fSl, total: fTotal };
    } else if (model.fills.length) {
      var c = 0, sd = 0, sl = 0, ft = 0, anyC = false, anySd = false, anySl = false, anyFt = false;
      model.fills.forEach(function (f) {
        if (isNum(f.commission)) { c += f.commission; anyC = true; }
        if (isNum(f.stampDuty)) { sd += f.stampDuty; anySd = true; }
        if (isNum(f.slippageAmount)) { sl += f.slippageAmount; anySl = true; }
        if (isNum(f.feeTotal)) { ft += f.feeTotal; anyFt = true; }
      });
      if (anyC || anySd || anySl || anyFt) {
        model.fees = {
          commission: anyC ? c : null,
          stampDuty: anySd ? sd : null,
          slippage: anySl ? sl : null,
          total: anyFt ? ft : firstNum(anyC ? c : null, 0) + firstNum(anySd ? sd : null, 0) + firstNum(anySl ? sl : null, 0)
        };
        model.feesFromFills = true;
      }
    }

    /* 指数名称 */
    if (model.indexMeta && model.indexMeta.name) model.indexName = String(model.indexMeta.name);
    if (!model.indexName && job.benchmark) {
      if (typeof job.benchmark === 'string') model.indexName = job.benchmark;
      else if (job.benchmark.name) model.indexName = String(job.benchmark.name);
    }
    if (!model.indexName && job.params && job.params.benchmark) model.indexName = String(job.params.benchmark);
    if (!model.indexName) model.indexName = '指数基准';

    /* 技术日志来源 */
    var techCandidates = [options.technicalLog, result.technicalLog, result.log];
    if (job.log && typeof job.log === 'string' && (job.log.indexOf('\n') >= 0 || job.log.length > 400)) techCandidates.push(job.log);
    var techRaw = null;
    for (var t = 0; t < techCandidates.length; t++) {
      if (techCandidates[t] !== null && techCandidates[t] !== undefined && techCandidates[t] !== '') {
        techRaw = techCandidates[t];
        break;
      }
    }
    model.technical = normalizeTechLog(techRaw);
    model.technicalPresent = techRaw !== null;

    /* 交易标记（新结果逐笔成交；旧结果用完成交易/期末持仓推导，并明确标注） */
    model.markers = buildMarkers(model);
    return model;
  }

  function buildMarkers(model) {
    var markers = [];
    var seen = {};
    function push(m) {
      var key = m.fillId || (m.date + '|' + m.side + '|' + m.shares);
      if (seen[key]) return;
      seen[key] = 1;
      markers.push(m);
    }
    if (model.fills.length) {
      model.fills.forEach(function (f) {
        push({
          fillId: f.fillId, date: f.date, side: f.side, shares: f.shares, price: f.price,
          reason: f.reason, derived: false, decisionId: f.decisionId
        });
      });
    } else if (model.roundTrips.length) {
      model.roundTrips.forEach(function (rt) {
        if (rt.entryDate) push({ fillId: '', date: rt.entryDate, side: 'buy', shares: rt.shares, price: rt.entryPrice, derived: true, reason: '旧口径完成交易买入' });
        if (rt.exitDate) push({ fillId: '', date: rt.exitDate, side: 'sell', shares: rt.shares, price: rt.exitPrice, derived: true, reason: '旧口径完成交易卖出' });
      });
      if (model.openPosition && model.openPosition.entryDate) {
        push({
          fillId: '', date: dateKey(model.openPosition.entryDate), side: 'buy',
          shares: firstNum(model.openPosition.shares), price: firstNum(model.openPosition.entryPrice), derived: true, reason: '旧结果期末未平仓买入'
        });
      }
    }
    return markers;
  }

  /* =========================================================
     2. 净值曲线序列
     ========================================================= */
  function commonWindow(eq, getters) {
    var start = 0, end = eq.length - 1;
    for (var g = 0; g < getters.length; g++) {
      var get = getters[g], first = -1, last = -1;
      for (var i = 0; i < eq.length; i++) {
        if (get(eq[i]) !== null) {
          if (first < 0) first = i;
          last = i;
        }
      }
      if (first < 0) return { ok: false, start: 0, end: 0 };
      if (first > start) start = first;
      if (last < end) end = last;
    }
    return { ok: start < end, start: start, end: end };
  }

  function computeSeries(model) {
    var eq = model.equity || [];
    var series = {
      ok: false,
      reasonTitle: '',
      reasonText: '',
      length: eq.length,
      dates: eq.map(function (p) { return p.date; }),
      points: eq,
      normalized: { strategy: [], benchmark: [], index: [] },
      returns: { strategy: [], benchmark: [], index: [] },
      equityAmounts: { strategy: [], benchmark: [], index: [] },
      drawdowns: [],
      bounds: { start: 0, end: 0 },
      base: { strategy: null, benchmark: null, index: null },
      includeBenchmark: false,
      includeIndex: false,
      droppedBenchmark: false,
      droppedIndex: false,
      indexName: model.indexName || '指数基准'
    };
    if (!eq.length) {
      series.reasonTitle = '没有可用的净值曲线';
      series.reasonText = model.legacy ? '此历史版本未记录权益序列。' : '本次运行没有返回权益序列。';
      return series;
    }
    if (eq.length < 2) {
      series.reasonTitle = '数据点不足';
      series.reasonText = '权益序列只有 1 个交易日，至少需要 2 个交易日才能绘制曲线。';
      return series;
    }
    var hasBenchClose = false, hasBenchEquity = false, hasIndexClose = false, hasIndexEquity = false;
    eq.forEach(function (p) {
      if (p.benchmarkClose !== null) hasBenchClose = true;
      if (p.benchmarkEquity !== null) hasBenchEquity = true;
      if (p.indexClose !== null) hasIndexClose = true;
      if (p.indexEquity !== null) hasIndexEquity = true;
    });
    function benchVal(p) { return hasBenchClose ? p.benchmarkClose : p.benchmarkEquity; }
    function indexVal(p) { return hasIndexClose ? p.indexClose : p.indexEquity; }
    var includeBenchmark = hasBenchClose || hasBenchEquity;
    var includeIndex = hasIndexClose || hasIndexEquity;
    var droppedBenchmark = false, droppedIndex = false;
    var win = null, guard = 0;
    while (guard++ < 4) {
      var getters = [];
      if (includeBenchmark) getters.push(benchVal);
      if (includeIndex) getters.push(indexVal);
      win = commonWindow(eq, getters);
      if (win.ok) break;
      if (includeIndex) { includeIndex = false; droppedIndex = true; continue; }
      if (includeBenchmark) { includeBenchmark = false; droppedBenchmark = true; continue; }
      break;
    }
    if (!win || !win.ok) {
      win = { ok: true, start: 0, end: eq.length - 1 };
    }
    series.includeBenchmark = includeBenchmark;
    series.includeIndex = includeIndex;
    series.hasBenchmarkData = hasBenchClose || hasBenchEquity;
    series.hasIndexData = hasIndexClose || hasIndexEquity;
    series.bounds = { start: win.start, end: win.end };
    series.ok = win.end - win.start >= 1;
    if (!series.ok) {
      series.reasonTitle = '缺少共同交易日';
      series.reasonText = '策略与基准在回测区间内没有足够的共同交易日，无法按同区间对比（不补造缺失数据）。';
      return series;
    }
    series.base.strategy = eq[win.start].equity;
    series.base.benchmark = includeBenchmark ? benchVal(eq[win.start]) : null;
    series.base.index = includeIndex ? indexVal(eq[win.start]) : null;
    if (!series.base.strategy) {
      for (var si = win.start + 1; si <= win.end; si++) {
        if (eq[si].equity) { series.base.strategy = eq[si].equity; break; }
      }
    }
    var peak = null;
    for (var i = 0; i < eq.length; i++) {
      var p = eq[i];
      var baseStrategy = series.base.strategy;
      var stratNorm = baseStrategy ? p.equity / baseStrategy : null;
      var bv = includeBenchmark ? benchVal(p) : null;
      var benchNorm = (series.base.benchmark && bv !== null) ? bv / series.base.benchmark : null;
      var iv = includeIndex ? indexVal(p) : null;
      var indexNorm = (series.base.index && iv !== null) ? iv / series.base.index : null;
      series.normalized.strategy.push(stratNorm);
      series.normalized.benchmark.push(benchNorm);
      series.normalized.index.push(indexNorm);
      series.returns.strategy.push(stratNorm !== null ? (stratNorm - 1) * 100 : null);
      series.returns.benchmark.push(benchNorm !== null ? (benchNorm - 1) * 100 : null);
      series.returns.index.push(indexNorm !== null ? (indexNorm - 1) * 100 : null);
      series.equityAmounts.strategy.push(p.equity);
      series.equityAmounts.benchmark.push(p.benchmarkEquity);
      series.equityAmounts.index.push(p.indexEquity);
      if (peak === null || p.equity > peak) peak = p.equity;
      series.drawdowns.push(peak ? p.equity / peak - 1 : null);
    }
    series.droppedBenchmark = droppedBenchmark;
    series.droppedIndex = droppedIndex;
    return series;
  }

  /* =========================================================
     3. 通用 DOM / 提示片段
     ========================================================= */
  function notRecordedBlock(marker, title, desc) {
    return '<div class="bt-res-not-recorded" data-bt-not-recorded="' + marker + '">' +
      '<span class="bt-res-nr-icon">' + icon('info', 'sm') + '</span>' +
      '<div><b>' + esc(title) + '</b><p>' + esc(desc) + '</p></div>' +
      '</div>';
  }
  function emptyInline(text) {
    return '<div class="bt-res-empty-inline">' + esc(text) + '</div>';
  }
  function inlineNotice(text, cls) {
    return '<div class="bt-res-inline-notice ' + (cls || '') + '">' + text + '</div>';
  }
  function metricTile(label, value, cls, hint, title) {
    return '<div class="bt-res-metric">' +
      '<span class="bt-res-metric-label">' + esc(label) + '</span>' +
      '<b class="bt-res-metric-value ' + (cls || '') + '"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + value + '</b>' +
      '</div>';
  }
  function pagerHtml(total, page, pageSize, kind) {
    var pages = Math.max(1, Math.ceil(total / pageSize));
    if (page > pages) page = pages;
    if (!total) return '';
    var btns = [];
    var from = Math.max(1, page - 2), to = Math.min(pages, from + 4);
    from = Math.max(1, to - 4);
    if (from > 1) {
      btns.push('<button class="pg-btn" data-bt-page="1" data-bt-page-kind="' + kind + '">1</button>');
      if (from > 2) btns.push('<span class="muted-2">…</span>');
    }
    for (var i = from; i <= to; i++) {
      btns.push('<button class="pg-btn' + (i === page ? ' active' : '') + '" data-bt-page="' + i + '" data-bt-page-kind="' + kind + '"' + (i === page ? ' aria-current="page"' : '') + '>' + i + '</button>');
    }
    if (to < pages) {
      if (to < pages - 1) btns.push('<span class="muted-2">…</span>');
      btns.push('<button class="pg-btn" data-bt-page="' + pages + '" data-bt-page-kind="' + kind + '">' + pages + '</button>');
    }
    return '<div class="pager bt-res-pager">' +
      '<span class="pg-info">共 ' + total + ' 条 · 第 ' + page + '/' + pages + ' 页</span>' +
      '<div class="pg-btns">' +
      '<button class="pg-btn" data-bt-page="prev" data-bt-page-kind="' + kind + '"' + (page <= 1 ? ' disabled' : '') + ' aria-label="上一页">' + svgIcon('chevronLeft') + '</button>' +
      btns.join('') +
      '<button class="pg-btn" data-bt-page="next" data-bt-page-kind="' + kind + '"' + (page >= pages ? ' disabled' : '') + ' aria-label="下一页">' + svgIcon('chevronRight') + '</button>' +
      '</div></div>';
  }
  function sortHeader(label, key, state, extraClass) {
    var active = state.sortKey === key;
    return '<th class="sortable bt-res-th-sort ' + (active ? 'sorted ' : '') + (extraClass || '') + '" data-bt-sym-sort="' + key + '" scope="col" tabindex="0" role="button" aria-sort="' + (active ? (state.sortDir === 'asc' ? 'ascending' : 'descending') : 'none') + '">' +
      esc(label) + '<span class="sort-ind">' + (active && state.sortDir === 'desc' ? '↓' : '↑') + '</span></th>';
  }
  function nameCell(model, code) {
    var nm = model.names[code] || (model.code === code ? model.name : '') || '';
    return '<span class="bt-res-code">' + esc(code) + '</span>' + (nm ? '<span class="bt-res-name">' + esc(nm) + '</span>' : '');
  }

  /* =========================================================
     4. 骨架 / 分区静态结构
     ========================================================= */
  var instanceSeq = 0;

  function sectionId(state, key) { return state.uid + '-' + key; }

  function anchorBtn(state, key, label, no) {
    return '<button type="button" class="bt-res-anchor" data-bt-anchor="' + key + '" aria-controls="' + sectionId(state, key) + '">' +
      '<span class="bt-res-anchor-no">' + no + '</span>' + esc(label) + '</button>';
  }

  function toolbarHtml(state) {
    var m = state.model;
    var parts = [];
    if (m.strategyName) parts.push(esc(m.strategyName) + (m.strategyVersion ? ' <span class="bt-res-meta-tag">V' + esc(m.strategyVersion) + '</span>' : ''));
    if (m.code) parts.push('<span class="mono">' + esc(m.code) + '</span>' + (m.name ? ' ' + esc(m.name) : ''));
    if (m.rangeStart || m.rangeEnd) parts.push(esc(m.rangeStart || '') + ' ~ ' + esc(m.rangeEnd || ''));
    if (m.indexName && m.indexName !== '指数基准') parts.push('基准 ' + esc(m.indexName));
    if (m.jobId) parts.push('<span class="bt-res-meta-id mono" title="任务编号">' + esc(m.jobId) + '</span>');
    return '<div class="bt-res-toolbar">' +
      '<nav class="bt-res-nav" aria-label="回测结果分区">' +
      anchorBtn(state, 'equity', '净值曲线', '1') +
      anchorBtn(state, 'holdings', '持仓与标的收益', '2') +
      anchorBtn(state, 'fills', '交易时间线', '3') +
      anchorBtn(state, 'logs', '策略日志', '4') +
      '</nav>' +
      (parts.length ? '<div class="bt-res-meta">' + parts.join('<span class="bt-res-meta-sep">·</span>') + '</div>' : '') +
      '</div>';
  }

  function bannerHtml(state) {
    var m = state.model;
    var html = '';
    if (m.reconciliation && m.reconciliation.ok === false) {
      var failed = (m.reconciliation.checks || []).filter(function (c) { return c && c.pass === false; });
      var detail = failed.map(function (c) { return (c.id || '') + (c.note ? '：' + c.note : ''); }).slice(0, 3).join('；');
      html += '<div class="notice danger bt-res-banner" data-bt-reconciliation-banner role="alert">' +
        '<span class="n-icon">' + icon('alert') + '</span>' +
        '<div><b>账本对账未通过。</b>' + (detail ? ' ' + esc(detail) : '') + ' 请勿使用本页指标作为结论。</div></div>';
    }
    if (m.legacy) {
      html += '<div class="notice warn bt-res-banner" data-bt-legacy-banner role="status">' +
        '<span class="n-icon">' + icon('alert') + '</span>' +
        '<div><b>此历史版本未记录持仓快照 / 逐笔成交 / 策略日志。</b>' +
        '<p>以下仅展示旧结果中已有的净值曲线、完成交易（买入→卖出的往返口径）与旧日志；标为“未记录”的区块表示该数据当时没有保存，<b>空表不代表零成交</b>。如需完整账本，请按原配置重新运行，产生新的运行记录。</p></div></div>';
    } else {
      var missing = [];
      if (!m.recorded.equity) missing.push('权益曲线');
      if (!m.recorded.positions) missing.push('持仓快照');
      if (!m.recorded.fills) missing.push('逐笔成交');
      if (!m.recorded.decisions) missing.push('策略决策日志');
      if (!m.recorded.symbolSummary) missing.push('标的盈亏汇总');
      if (missing.length) {
        html += '<div class="notice warn bt-res-banner" data-bt-partial-banner role="status">' +
          '<span class="n-icon">' + icon('info') + '</span>' +
          '<div><b>本次运行缺少部分账本数据：' + esc(missing.join('、')) + '。</b>对应区块会标注“未记录”，其余已返回的数据仍可正常查看。</div></div>';
      }
    }
    return html;
  }

  function equitySectionHtml(state) {
    var m = state.model;
    var s = state.chart.series;
    return '<section class="bt-res-sec" id="' + sectionId(state, 'equity') + '" data-bt-section="equity" aria-labelledby="' + sectionId(state, 'equity') + '-title">' +
      '<header class="bt-res-sec-head">' +
      '<span class="bt-res-no" aria-hidden="true">01</span>' +
      '<div class="bt-res-sec-title"><h3 id="' + sectionId(state, 'equity') + '-title">净值曲线</h3>' +
      '<details class="bt-res-explainer"><summary aria-label="查看口径说明">ⓘ</summary><div>同区间共同交易日 · 策略 / 同标的买入持有 / 可选指数（不补造缺失基准）</div></details></div>' +
      '<div class="bt-res-sec-tools"><span class="bt-res-range" data-bt-chart-range></span></div>' +
      '</header>' +
      '<div class="bt-res-sec-body">' +
      '<div class="bt-res-chart-controls">' +
      '<div class="segmented bt-res-modes" role="group" aria-label="净值曲线指标">' +
      '<button type="button" data-bt-chart-mode="normalized" class="active" aria-pressed="true">净值</button>' +
      '<button type="button" data-bt-chart-mode="equity" aria-pressed="false">权益</button>' +
      '<button type="button" data-bt-chart-mode="return" aria-pressed="false">收益率</button>' +
      '</div>' +
      '<label class="check bt-res-marker-toggle" title="开关曲线上的买卖成交标记">' +
      '<input type="checkbox" data-bt-chart-markers' + (state.chart.markers ? ' checked' : '') + '>' +
      '<span class="box">' + checkBoxSvg() + '</span><span class="bt-res-marker-label">买卖标记</span>' +
      '</label>' +
      '<div class="bt-nav-zoom-tools"><button type="button" class="btn btn-ghost btn-sm" data-bt-chart-zoom="out" title="缩小" aria-label="缩小净值图">−</button><button type="button" class="btn btn-ghost btn-sm" data-bt-chart-zoom="in" title="放大" aria-label="放大净值图">＋</button>' +
      '<button type="button" class="btn btn-ghost btn-sm bt-res-reset" data-bt-chart-reset title="重置缩放（也可双击图表）">重置</button><button type="button" class="btn btn-ghost btn-sm" data-bt-chart-expand aria-label="展开净值图" title="展开净值图" aria-pressed="false">⛶</button></div>' +
      (m.recorded.fills ? '<button type="button" class="btn btn-default btn-sm bt-res-trade-open" data-bt-trade-chart="' + esc(m.code) + '">标的买卖 ↗</button>' : '') +
      '</div>' +
      '<div class="bt-res-chart-shell">' +
      '<div class="bt-res-chart" data-bt-chart tabindex="0" role="img"></div>' +
      '<div class="bt-res-chart-tip" data-bt-chart-tip role="status" aria-live="polite" hidden></div>' +
      '</div>' +
      '<div class="bt-res-chart-legend" data-bt-chart-legend></div>' +
      '<details class="bt-res-note"><summary>口径说明</summary><p>口径：归一化净值以同区间首个共同交易日为 1.000；账户权益单位元；累计收益为同区间累计收益率。数据来自结果账本/旧结果，不补造基准或盘中时间。' +
      (m.legacy ? '' : ' 买入/卖出标记可点击，联动下方交易时间线。') + '</p></details>' +
      '</div></section>';
  }

  function holdingsSectionHtml(state) {
    var m = state.model;
    var dateControl = '';
    if (m.equity.length && m.recorded.positions) {
      var min = m.equity[0].date, max = m.equity[m.equity.length - 1].date;
      dateControl = '<label class="bt-res-inline-field"><span>持仓截止日</span>' +
        '<input class="input sm bt-res-date" type="date" data-bt-hold-date min="' + esc(min) + '" max="' + esc(max) + '" value="' + esc(state.holdings.date || max) + '"></label>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-bt-hold-latest>最后一天</button>';
    }
    var symControls = m.recorded.symbolSummary
      ? '<div class="bt-res-controls bt-res-sym-controls">' +
        '<div class="bt-res-search"><span class="bt-res-search-icon">' + icon('search', 'sm') + '</span>' +
        '<input class="input sm" type="search" data-bt-sym-search placeholder="搜索代码 / 名称" value="' + esc(state.sym.kw) + '" aria-label="搜索标的"></div>' +
        '</div>'
      : '';
    return '<section class="bt-res-sec" id="' + sectionId(state, 'holdings') + '" data-bt-section="holdings" aria-labelledby="' + sectionId(state, 'holdings') + '-title">' +
      '<header class="bt-res-sec-head">' +
      '<span class="bt-res-no" aria-hidden="true">02</span>' +
      '<div class="bt-res-sec-title"><h3 id="' + sectionId(state, 'holdings') + '-title">持仓与标的收益</h3>' +
      '<details class="bt-res-explainer"><summary aria-label="查看口径说明">ⓘ</summary><div>金额单位元 · 数量单位股 · 价格前复权 · 标的盈亏 ≠ 账户最终权益</div></details></div>' +
      '<div class="bt-res-sec-tools">' + dateControl + '</div>' +
      '</header>' +
      '<div class="bt-res-sec-body">' +
      '<div class="bt-res-metrics" data-bt-hold-metrics></div>' +
      '<div class="bt-res-hold-account" data-bt-hold-account></div>' +
      '<div class="bt-res-subhead"><span>截至所选交易日的持仓</span></div>' +
      '<div data-bt-hold-positions></div>' +
      '<div class="bt-res-subhead"><span>标的盈亏汇总</span></div>' +
      symControls +
      '<div data-bt-sym-region></div>' +
      '<details class="bt-res-note"><summary>口径说明</summary><p>「已实现/未实现/费用/合计」为单只标的账面口径，不是账户最终权益；账户最终权益见上方指标。费用金额为账本返回的佣金、印花税与滑点口径（滑点已体现在成交价中，不重复扣费）。</p></details>' +
      '</div></section>';
  }

  function fillsSectionHtml(state) {
    var m = state.model;
    var codes = unique(m.fills.map(function (f) { return f.code; }));
    if (m.symbols.length) codes = unique(codes.concat(m.symbols.map(function (s) { return s.code; })));
    var codeOptions = '<option value="">全部标的</option>' + codes.map(function (code) {
      return '<option value="' + esc(code) + '">' + esc(code + (m.names[code] ? ' ' + m.names[code] : '')) + '</option>';
    }).join('');
    var csvBtn = m.recorded.fills
      ? '<button type="button" class="btn btn-default btn-sm" data-bt-fills-csv title="下载全部逐笔成交 CSV（不受当前筛选影响）">' + icon('download', 'sm') + ' 导出 CSV</button>'
      : '';
    var fillControls = m.recorded.fills
      ? '<div class="bt-res-controls bt-res-fill-controls">' +
        '<label class="bt-res-inline-field"><span>标的</span><select class="select sm bt-res-select" data-bt-fills-code aria-label="按标的筛选">' + codeOptions + '</select></label>' +
        '<label class="bt-res-inline-field"><span>方向</span><select class="select sm bt-res-select" data-bt-fills-side aria-label="按方向筛选">' +
        '<option value="">全部方向</option><option value="buy">买入</option><option value="sell">卖出</option></select></label>' +
        '<div class="bt-res-search"><span class="bt-res-search-icon">' + icon('search', 'sm') + '</span>' +
        '<input class="input sm" type="search" data-bt-fills-search placeholder="搜索代码 / 原因 / 成交编号" value="' + esc(state.fills.kw) + '" aria-label="搜索成交"></div>' +
        '</div>'
      : '';
    return '<section class="bt-res-sec" id="' + sectionId(state, 'fills') + '" data-bt-section="fills" aria-labelledby="' + sectionId(state, 'fills') + '-title">' +
      '<header class="bt-res-sec-head">' +
      '<span class="bt-res-no" aria-hidden="true">03</span>' +
      '<div class="bt-res-sec-title"><h3 id="' + sectionId(state, 'fills') + '-title">交易时间线</h3>' +
      '<details class="bt-res-explainer"><summary aria-label="查看口径说明">ⓘ</summary><div>一行一笔实际成交 · 含期末未平仓买入 · 与「完成往返交易」分开统计</div></details></div>' +
      '<div class="bt-res-sec-tools"><span class="bt-res-fill-readout" data-bt-fills-readout></span>' + csvBtn + '</div>' +
      '</header>' +
      '<div class="bt-res-sec-body">' +
      fillControls +
      '<div data-bt-fills-region></div>' +
      '<div data-bt-roundtrips class="bt-res-roundtrips"></div>' +
      '<details class="bt-res-note"><summary>口径说明</summary><p>口径：<b>逐笔实际成交</b>是每次买入/卖出事件；<b>完成往返交易</b>是买入到卖出的一轮统计，两者不可互相替代。日线首版为「信号日收盘确认、下一交易日开盘成交」，不虚构秒级时间。点击成交行会高亮曲线上的对应标记。</p></details>' +
      '</div></section>';
  }

  function logsSectionHtml(state) {
    var m = state.model;
    return '<section class="bt-res-sec" id="' + sectionId(state, 'logs') + '" data-bt-section="logs" aria-labelledby="' + sectionId(state, 'logs') + '-title">' +
      '<header class="bt-res-sec-head">' +
      '<span class="bt-res-no" aria-hidden="true">04</span>' +
      '<div class="bt-res-sec-title"><h3 id="' + sectionId(state, 'logs') + '-title">策略日志</h3>' +
      '<details class="bt-res-explainer"><summary aria-label="查看口径说明">ⓘ</summary><div>策略决策与运行技术日志分开；缺失的旧日志明确标注未记录</div></details></div>' +
      '</header>' +
      '<div class="bt-res-sec-body">' +
      '<div class="tabs bt-res-log-tabs" role="tablist">' +
      '<button type="button" class="tab active" role="tab" data-bt-log-tab="decisions" aria-selected="true">策略决策 <span class="cnt" data-bt-log-count="decisions"></span></button>' +
      '<button type="button" class="tab" role="tab" data-bt-log-tab="technical" aria-selected="false">技术日志 <span class="cnt" data-bt-log-count="technical"></span></button>' +
      '</div>' +
      '<div data-bt-log-filters></div>' +
      '<div data-bt-log-region></div>' +
      '</div></section>';
  }

  function footerHtml(state) {
    var m = state.model;
    var blocks = [];
    if (m.notes.length) {
      blocks.push('<div class="bt-res-foot-block"><b>提示</b><ul>' + m.notes.map(function (n) {
        return '<li>' + esc(n) + '</li>';
      }).join('') + '</ul></div>');
    }
    if (m.limits.length) {
      blocks.push('<div class="bt-res-foot-block"><b>已知限制</b><ul>' + m.limits.map(function (n) {
        return '<li>' + esc(n) + '</li>';
      }).join('') + '</ul></div>');
    }
    var data = m.job && m.job.data ? m.job.data : null;
    var dataLine = '';
    if (data && typeof data === 'object') {
      var bits = [];
      if (data.source) bits.push('数据：' + data.source);
      if (data.adjustment) bits.push(data.adjustment);
      if (data.asOf) bits.push('截止 ' + data.asOf);
      if (data.hash) bits.push('数据 hash ' + String(data.hash).slice(0, 16));
      if (m.indexMeta && m.indexMeta.adjustment) bits.push('指数：' + m.indexName + '（' + m.indexMeta.adjustment + '，价格指数，不含成分分红与费用）');
      if (bits.length) dataLine = '<p class="bt-res-foot-data">' + esc(bits.join(' · ')) + '</p>';
    }
    if (m.reconciliation && m.reconciliation.ok === true) {
      var checks = Array.isArray(m.reconciliation.checks) ? m.reconciliation.checks.length : 0;
      dataLine += '<p class="bt-res-foot-data bt-res-reconcile-ok">' + icon('check', 'sm') + ' 账本对账通过' + (checks ? '（' + checks + ' 项检查）' : '') + '</p>';
    }
    if (!blocks.length && !dataLine) return '';
    return '<div class="bt-res-foot bt-res-sec">' +
      (blocks.length ? '<div class="bt-res-foot-grid">' + blocks.join('') + '</div>' : '') +
      dataLine +
      '</div>';
  }

  function skeletonHtml(state) {
    return toolbarHtml(state) + bannerHtml(state) +
      equitySectionHtml(state) + holdingsSectionHtml(state) +
      fillsSectionHtml(state) + logsSectionHtml(state) + footerHtml(state);
  }

  /* =========================================================
     5. 分区内容渲染（动态区域）
     ========================================================= */
  function defaultHoldDate(model) {
    if (model.equity.length) return model.equity[model.equity.length - 1].date;
    if (model.positions.length) return model.positions[model.positions.length - 1].date;
    return '';
  }
  function equityDates(model) {
    return model.equity.map(function (p) { return p.date; });
  }
  function resolveTradeDate(model, wanted) {
    var dates = equityDates(model);
    if (!dates.length) return wanted || '';
    if (!wanted) return dates[dates.length - 1];
    if (inList(dates, wanted)) return wanted;
    /* 选择非交易日/无快照日期时，回退到不晚于该日期的最近交易日 */
    var best = '';
    for (var i = 0; i < dates.length; i++) {
      if (dates[i] <= wanted) best = dates[i];
      else break;
    }
    return best || dates[0];
  }
  function equityAt(model, date) {
    for (var i = 0; i < model.equity.length; i++) if (model.equity[i].date === date) return model.equity[i];
    return null;
  }
  function positionsAt(model, date) {
    return model.positions.filter(function (p) { return p.date === date; });
  }
  function renderHoldMetrics(state) {
    var el = qs(state.root, '[data-bt-hold-metrics]');
    if (!el) return;
    var m = state.model;
    var fees = m.fees;
    var feeHint = '—';
    if (fees) {
      var bits = [];
      if (isNum(fees.commission)) bits.push('佣金 ¥' + fmtNum(fees.commission, 2));
      if (isNum(fees.stampDuty)) bits.push('印花税 ¥' + fmtNum(fees.stampDuty, 2));
      if (isNum(fees.slippage)) bits.push('滑点 ¥' + fmtNum(fees.slippage, 2));
      feeHint = bits.length ? bits.join(' · ') : '账本费用明细';
      if (m.feesFromFills) feeHint += '（按逐笔成交累加）';
    } else {
      feeHint = m.legacy ? '旧结果未记录费用明细' : '账本未返回费用明细';
    }
    var feeValue = fees && isNum(fees.total) ? fmtMoneyShort(fees.total) : '未记录';
    var realValue = isNum(m.realizedPnl) ? fmtSignedMoney(m.realizedPnl) : '未记录';
    var unrealValue = isNum(m.unrealizedPnl) ? fmtSignedMoney(m.unrealizedPnl) : '未记录';
    el.innerHTML =
      metricTile('期末权益', isNum(m.finalEquity) ? fmtMoneyShort(m.finalEquity) : '未记录',
        'bt-res-metric-strong', '账户级：期末现金 + 期末持仓市值',
        isNum(m.finalEquity) ? fmtMoney(m.finalEquity) : '') +
      metricTile('费用合计', feeValue, '', feeHint,
        fees ? '费用口径：佣金 + 印花税 + 滑点（滑点已体现在成交价，不重复扣费）' : '') +
      metricTile('已实现盈亏', realValue, isNum(m.realizedPnl) ? dirClass(m.realizedPnl) : '',
        m.legacy ? '旧结果仅记录完成交易盈亏' : '已卖出部分累计（含卖出费用）') +
      metricTile('未实现盈亏', unrealValue, isNum(m.unrealizedPnl) ? dirClass(m.unrealizedPnl) : '',
        m.legacy ? '旧结果未记录期末持仓明细' : '期末持仓按最后交易日估值');
  }

  function renderHoldAccount(state) {
    var el = qs(state.root, '[data-bt-hold-account]');
    if (!el) return;
    var m = state.model;
    var date = state.holdings.date;
    var eq = equityAt(m, date);
    var parts = [];
    if (!m.recorded.positions) {
      var legacyBits = '';
      if (eq) legacyBits = '旧结果仅记录账户权益：<b>' + esc(fmtMoney(eq.equity)) + '</b>（无现金/持仓拆分）';
      else legacyBits = '旧结果未记录该日账户现金与持仓。';
      el.innerHTML = inlineNotice(legacyBits, 'bt-res-inline-notice-muted');
      return;
    }
    var posRows = positionsAt(m, date);
    var fromPositionRow = false;
    if (!eq && posRows.length) {
      /* 权益序列缺失但持仓快照自带 cash/equity 时，用快照行兜底并明确标注。 */
      var firstRow = posRows[0];
      if (isNum(firstRow.cash) || isNum(firstRow.equity)) {
        var mvSum = 0, hasMv = false;
        posRows.forEach(function (row) {
          var mv = firstNum(row.marketValue);
          if (mv !== null) { mvSum += mv; hasMv = true; }
        });
        eq = {
          cash: firstRow.cash,
          positionValue: hasMv ? mvSum : null,
          equity: firstNum(firstRow.equity, (isNum(firstRow.cash) && hasMv) ? firstRow.cash + mvSum : null)
        };
        fromPositionRow = true;
      }
    }
    if (!eq) {
      el.innerHTML = inlineNotice(m.recorded.equity
        ? '所选交易日没有账户权益记录。'
        : '该交易日没有账户权益记录（本次运行未记录权益序列）；下方仅显示已记录的持仓行。', 'bt-res-inline-notice-muted');
      return;
    }
    if (eq && isNum(eq.cash)) parts.push('现金 <b>¥' + esc(fmtNum(eq.cash, 2)) + '</b>');
    if (eq && isNum(eq.positionValue)) parts.push('持仓市值 <b>¥' + esc(fmtNum(eq.positionValue, 2)) + '</b>');
    if (eq && isNum(eq.equity)) parts.push('账户权益 <b>¥' + esc(fmtNum(eq.equity, 2)) + '</b>');
    if (eq && isNum(eq.positionValue) && isNum(eq.equity) && eq.equity) {
      parts.push('仓位 <b>' + esc(fmtWeight(eq.positionValue / eq.equity)) + '</b>');
    }
    el.innerHTML = '<div class="bt-res-hold-summary">' +
      '<span class="bt-res-hold-date">截至 <b>' + esc(date || '—') + '</b></span>' +
      (parts.length ? '<span class="bt-res-hold-figures">' + parts.join('<span class="bt-res-sep">·</span>') + '</span>' : '') +
      (fromPositionRow ? '<span class="bt-res-hold-from-row">现金/权益取自当日持仓快照</span>' : '') +
      '</div>';
  }

  function renderHoldPositions(state) {
    var el = qs(state.root, '[data-bt-hold-positions]');
    if (!el) return;
    var m = state.model;
    if (!m.recorded.positions) {
      el.innerHTML = notRecordedBlock('positions', '此历史版本未记录持仓快照',
        '旧结果只有账户权益曲线与期末未平仓摘要，没有逐日现金/持仓/估值记录，无法重建所选交易日的持仓表。');
      if (m.openPosition) {
        el.innerHTML += '<div class="bt-res-legacy-open">旧结果期末未平仓摘要：' +
          esc(dateKey(m.openPosition.entryDate) || '—') + ' 买入 ' +
          esc(fmtPrice(firstNum(m.openPosition.entryPrice))) + ' 元 × ' +
          esc(fmtShares(firstNum(m.openPosition.shares))) + ' 股' +
          (isNum(firstNum(m.openPosition.marketValue)) ? '，市值 ¥' + esc(fmtNum(firstNum(m.openPosition.marketValue), 2)) : '') +
          '。这是旧结果的期末汇总，不是逐日持仓快照。</div>';
      }
      return;
    }
    var date = state.holdings.date;
    var rows = positionsAt(m, date);
    if (!rows.length) {
      el.innerHTML = emptyInline('截至 ' + date + ' 无持仓（当日为空仓）。现金与账户权益见上方。');
      return;
    }
    var totalMv = 0, totalWeight = 0, totalUnreal = 0;
    var body = rows.map(function (p) {
      var mv = firstNum(p.marketValue, (p.shares !== null && p.close !== null) ? p.shares * p.close : null);
      var weight = p.weight;
      if (weight === null && mv !== null) {
        var eqRow = equityAt(m, date);
        if (eqRow && isNum(eqRow.equity) && eqRow.equity) weight = mv / eqRow.equity;
        else if (isNum(m.finalEquity) && m.finalEquity) weight = mv / m.finalEquity;
      }
      var unreal = firstNum(p.unrealizedPnl, (p.shares !== null && p.close !== null && p.avgCost !== null) ? (p.close - p.avgCost) * p.shares : null);
      if (isNum(mv)) totalMv += mv;
      if (isNum(weight)) totalWeight += weight;
      if (isNum(unreal)) totalUnreal += unreal;
      return '<tr>' +
        '<td>' + nameCell(m, p.code) + '</td>' +
        '<td class="num">' + esc(fmtShares(p.shares)) + '</td>' +
        '<td class="num">' + esc(fmtPrice(p.avgCost)) + '</td>' +
        '<td class="num">' + esc(fmtPrice(p.close)) + '</td>' +
        '<td class="num">' + esc(isNum(mv) ? fmtNum(mv, 2) : '—') + '</td>' +
        '<td class="num">' + esc(isNum(weight) ? fmtWeight(weight) : '—') + '</td>' +
        '<td class="num ' + (isNum(unreal) ? dirClass(unreal) : '') + '">' + esc(isNum(unreal) ? fmtSignedMoney(unreal) : '—') + '</td>' +
        '</tr>';
    }).join('');
    el.innerHTML = '<div class="bt-res-table-wrap">' +
      '<table class="tbl bt-res-holdings-tbl"><thead><tr>' +
      '<th scope="col">代码 / 名称</th><th scope="col" class="num">数量(股)</th><th scope="col" class="num">成本价(元)</th>' +
      '<th scope="col" class="num">估值价(元)</th><th scope="col" class="num">市值(元)</th><th scope="col" class="num">仓位</th>' +
      '<th scope="col" class="num">未实现盈亏(元)</th></tr></thead><tbody>' + body + '</tbody>' +
      '<tfoot><tr><td>合计</td><td class="num">—</td><td class="num">—</td><td class="num">—</td>' +
      '<td class="num">' + esc(fmtNum(totalMv, 2)) + '</td><td class="num">' + esc(fmtWeight(totalWeight)) + '</td>' +
      '<td class="num ' + dirClass(totalUnreal) + '">' + esc(fmtSignedMoney(totalUnreal)) + '</td></tr></tfoot></table></div>';
  }

  function symFilteredSorted(state) {
    var m = state.model;
    var kw = String(state.sym.kw || '').trim().toLowerCase();
    var rows = m.symbols.filter(function (s) {
      if (!kw) return true;
      var hay = (s.code + ' ' + (m.names[s.code] || s.name || '')).toLowerCase();
      return hay.indexOf(kw) >= 0;
    });
    var key = state.sym.sortKey, dir = state.sym.sortDir === 'asc' ? 1 : -1;
    rows = rows.slice().sort(function (a, b) {
      var va = a[key], vb = b[key];
      var ma = va === null || va === undefined, mb = vb === null || vb === undefined;
      if (ma || mb) return ma === mb ? 0 : (ma ? 1 : -1);
      if (typeof va === 'string' || typeof vb === 'string') {
        return String(va).localeCompare(String(vb)) * dir;
      }
      return (va - vb) * dir;
    });
    return rows;
  }

  function renderSymbols(state) {
    var el = qs(state.root, '[data-bt-sym-region]');
    if (!el) return;
    var m = state.model;
    if (!m.recorded.symbolSummary) {
      el.innerHTML = notRecordedBlock('symbolSummary', '此历史版本未记录标的盈亏汇总',
        '旧结果没有逐笔成交与持仓账本，无法按标的汇总买卖笔数、已实现/未实现盈亏和分摊费用。');
      return;
    }
    var rows = symFilteredSorted(state);
    if (!rows.length) {
      if (!m.symbols.length) {
        el.innerHTML = emptyInline(m.fills.length === 0 && m.recorded.fills
          ? '区间内没有成交，因此没有标的盈亏汇总行。'
          : '没有符合搜索条件的标的。');
      } else {
        el.innerHTML = emptyInline('没有符合搜索条件的标的。');
      }
      return;
    }
    var pageSize = state.sym.pageSize;
    var pages = Math.max(1, Math.ceil(rows.length / pageSize));
    if (state.sym.page > pages) state.sym.page = pages;
    var start = (state.sym.page - 1) * pageSize;
    var slice = rows.slice(start, start + pageSize);
    var body = slice.map(function (s) {
      return '<tr>' +
        '<td><button type="button" class="bt-res-symbol-link" data-bt-trade-chart="' + esc(s.code) + '" title="查看K线与买卖点">' + nameCell(m, s.code) + '<span>↗</span></button></td>' +
        '<td class="num">' + esc(isNum(s.buyFills) ? fmtInt(s.buyFills) : '—') + '</td>' +
        '<td class="num">' + esc(isNum(s.sellFills) ? fmtInt(s.sellFills) : '—') + '</td>' +
        '<td class="num ' + (isNum(s.realizedPnl) ? dirClass(s.realizedPnl) : '') + '">' + esc(isNum(s.realizedPnl) ? fmtSignedMoney(s.realizedPnl) : '—') + '</td>' +
        '<td class="num ' + (isNum(s.unrealizedPnl) ? dirClass(s.unrealizedPnl) : '') + '">' + esc(isNum(s.unrealizedPnl) ? fmtSignedMoney(s.unrealizedPnl) : '—') + '</td>' +
        '<td class="num">' + esc(isNum(s.fees) ? fmtNum(s.fees, 2) : '—') + '</td>' +
        '<td class="num ' + (isNum(s.totalPnl) ? dirClass(s.totalPnl) : '') + '"><b>' + esc(isNum(s.totalPnl) ? fmtSignedMoney(s.totalPnl) : '—') + '</b></td>' +
        '<td class="num">' + esc(isNum(s.finalMarketValue) ? fmtNum(s.finalMarketValue, 2) : '—') + '</td>' +
        '</tr>';
    }).join('');
    el.innerHTML = '<div class="bt-res-table-wrap">' +
      '<table class="tbl bt-res-sym-tbl"><thead><tr>' +
      sortHeader('标的', 'code', state.sym) +
      sortHeader('买入笔数', 'buyFills', state.sym, 'num') +
      sortHeader('卖出笔数', 'sellFills', state.sym, 'num') +
      sortHeader('已实现盈亏(元)', 'realizedPnl', state.sym, 'num') +
      sortHeader('未实现盈亏(元)', 'unrealizedPnl', state.sym, 'num') +
      sortHeader('费用(元)', 'fees', state.sym, 'num') +
      sortHeader('合计盈亏(元)', 'totalPnl', state.sym, 'num') +
      sortHeader('期末市值(元)', 'finalMarketValue', state.sym, 'num') +
      '</tr></thead><tbody>' + body + '</tbody></table></div>' + pagerHtml(rows.length, state.sym.page, pageSize, 'sym');
  }

  function resolveHoldDateInput(state) {
    var input = qs(state.root, '[data-bt-hold-date]');
    if (!input) return;
    var resolved = resolveTradeDate(state.model, input.value || state.holdings.date);
    state.holdings.date = resolved;
    if (input.value !== resolved) input.value = resolved;
  }

  /* -------- 交易时间线 -------- */
  function filteredFills(state) {
    var m = state.model;
    var kw = String(state.fills.kw || '').trim().toLowerCase();
    var code = state.fills.code || '';
    var side = state.fills.side || '';
    return m.fills.filter(function (f) {
      if (code && f.code !== code) return false;
      if (side && f.side !== side) return false;
      if (!kw) return true;
      var hay = (f.code + ' ' + (m.names[f.code] || '') + ' ' + f.reason + ' ' + f.fillId + ' ' + f.decisionId).toLowerCase();
      return hay.indexOf(kw) >= 0;
    });
  }
  function openFillHint(m) {
    if (!m.recorded.fills) return '';
    var last = m.fills.length ? m.fills[m.fills.length - 1] : null;
    if (last && isNum(last.sharesAfter) && last.sharesAfter > 0) {
      return '期末仍持仓 ' + fmtShares(last.sharesAfter) + ' 股（最后一笔为 ' + dateKey(last.date) + ' ' + sideLabel(last.side) +
        ' ' + fmtShares(last.shares) + ' 股，已在上方逐笔记录中）。';
    }
    if (m.openPosition && m.openPosition.entryDate) {
      return '旧结果期末未平仓买入：' + dateKey(m.openPosition.entryDate) + ' · ' +
        fmtPrice(firstNum(m.openPosition.entryPrice)) + ' 元 × ' + fmtShares(firstNum(m.openPosition.shares)) + ' 股。';
    }
    return '';
  }
  function renderFillsRegion(state) {
    var el = qs(state.root, '[data-bt-fills-region]');
    if (!el) return;
    var m = state.model;
    if (!m.recorded.fills) {
      el.innerHTML = notRecordedBlock('fills', '此历史版本未记录逐笔成交',
        '旧结果只保存了买入→卖出的完成交易（往返口径），没有逐笔买卖成交、费用拆分与信号引用，不能把它当成逐笔时间线，更不能据此认定零成交。');
      return;
    }
    var all = m.fills;
    var buyCnt = all.filter(function (f) { return f.side === 'buy'; }).length;
    var sellCnt = all.filter(function (f) { return f.side === 'sell'; }).length;
    var countLine = '<div class="bt-res-fill-count">共 <b>' + all.length + '</b> 笔成交 · 买入 ' + buyCnt + ' / 卖出 ' + sellCnt +
      (m.fills.length === 0 ? ' · <b>区间内无成交</b>' : '') + '</div>';
    if (!all.length) {
      el.innerHTML = countLine + emptyInline('区间内无成交：回测期间策略没有触发任何买入或卖出成交。这不是缺少数据，而是本次运行的真实成交数为 0。');
      return;
    }
    var rows = filteredFills(state);
    var pageSize = state.fills.pageSize;
    var pages = Math.max(1, Math.ceil(rows.length / pageSize));
    if (state.fills.page > pages) state.fills.page = pages;
    var start = (state.fills.page - 1) * pageSize;
    var slice = rows.slice(start, start + pageSize);
    if (!slice.length) {
      el.innerHTML = countLine + emptyInline('没有符合筛选条件的成交。');
      return;
    }
    var body = slice.map(function (f) {
      var selected = state.selectedFillId && String(state.selectedFillId) === f.fillId;
      var titleBits = [];
      if (f.decisionDate) titleBits.push('信号日 ' + f.decisionDate);
      if (isNum(f.netCashFlow)) titleBits.push('净现金流 ' + fmtMoney(f.netCashFlow));
      if (isNum(f.cashAfter)) titleBits.push('成交后现金 ' + fmtMoney(f.cashAfter));
      if (isNum(f.sharesAfter)) titleBits.push('成交后持仓 ' + fmtShares(f.sharesAfter) + ' 股');
      if (isNum(f.slippageAmount)) titleBits.push('其中滑点 ' + fmtMoney(f.slippageAmount) + '（已体现在成交价中）');
      titleBits.push('成交编号 ' + f.fillId);
      return '<tr data-bt-fill-row data-fill-id="' + esc(f.fillId) + '" class="' + (selected ? 'selected' : '') + '" title="' + esc(titleBits.join('；')) + '">' +
        '<td class="bt-res-nowrap">' + esc(f.date || '—') + '</td>' +
        '<td class="bt-res-nowrap bt-res-muted">' + esc(precisionLabel(f.timePrecision)) + '</td>' +
        '<td>' + nameCell(m, f.code) + '</td>' +
        '<td>' + sideTag(f.side) + '</td>' +
        '<td class="num">' + esc(fmtShares(f.shares)) + '</td>' +
        '<td class="num">' + esc(fmtPrice(f.price)) + '</td>' +
        '<td class="num">' + esc(isNum(f.grossAmount) ? fmtNum(f.grossAmount, 2) : '—') + '</td>' +
        '<td class="num">' + esc(isNum(f.commission) ? fmtNum(f.commission, 2) : '—') + '</td>' +
        '<td class="num">' + esc(isNum(f.stampDuty) ? fmtNum(f.stampDuty, 2) : '—') + '</td>' +
        '<td class="num">' + esc(isNum(f.feeTotal) ? fmtNum(f.feeTotal, 2) : '—') + '</td>' +
        '<td class="bt-res-reason">' + (f.reason ? esc(f.reason) : '<span class="bt-res-muted">—</span>') +
        (f.decisionId ? '<span class="bt-res-sub">决策 ' + esc(f.decisionId) + '</span>' : '') + '</td>' +
        '</tr>';
    }).join('');
    var hint = openFillHint(m);
    el.innerHTML = countLine +
      (hint ? '<div class="bt-res-open-hint">' + icon('info', 'sm') + ' ' + esc(hint) + '</div>' : '') +
      '<div class="bt-res-table-wrap">' +
      '<table class="tbl bt-res-fills-tbl"><thead><tr>' +
      '<th scope="col">成交日</th><th scope="col">时间精度</th><th scope="col">标的</th><th scope="col">方向</th>' +
      '<th scope="col" class="num">数量(股)</th><th scope="col" class="num">成交价(元)</th><th scope="col" class="num">成交金额(元)</th>' +
      '<th scope="col" class="num">佣金(元)</th><th scope="col" class="num">印花税(元)</th><th scope="col" class="num">费用合计(元)</th>' +
      '<th scope="col">触发原因 / 信号</th></tr></thead><tbody>' + body + '</tbody></table></div>' +
      pagerHtml(rows.length, state.fills.page, pageSize, 'fills');
  }

  function roundTripTable(rows, showHint) {
    return '<div class="bt-res-table-wrap">' +
      '<table class="tbl bt-res-roundtrip-tbl"><thead><tr>' +
      '<th scope="col">买入日</th><th scope="col" class="num">买入价(元)</th><th scope="col">卖出日</th><th scope="col" class="num">卖出价(元)</th>' +
      '<th scope="col" class="num">数量(股)</th><th scope="col" class="num">持有天数</th><th scope="col" class="num">盈亏(元)</th><th scope="col" class="num">收益率</th>' +
      '</tr></thead><tbody>' + rows.map(function (rt) {
        return '<tr>' +
          '<td>' + esc(rt.entryDate || '—') + '</td><td class="num">' + esc(fmtPrice(rt.entryPrice)) + '</td>' +
          '<td>' + esc(rt.exitDate || '—') + '</td><td class="num">' + esc(fmtPrice(rt.exitPrice)) + '</td>' +
          '<td class="num">' + esc(fmtShares(rt.shares)) + '</td><td class="num">' + esc(isNum(rt.holdDays) ? fmtInt(rt.holdDays) : '—') + '</td>' +
          '<td class="num ' + (isNum(rt.pnl) ? dirClass(rt.pnl) : '') + '">' + esc(isNum(rt.pnl) ? fmtSignedMoney(rt.pnl) : '—') + '</td>' +
          '<td class="num ' + (isNum(rt.returnPct) ? dirClass(rt.returnPct) : '') + '">' + esc(fmtReturnRatio(rt.returnPct)) + '</td>' +
          '</tr>';
      }).join('') + '</tbody></table></div>' +
      (showHint ? '<details class="bt-res-note"><summary>口径说明</summary><p>完成往返交易是「买入→卖出」的一轮统计，与逐笔成交不可互相替代；旧结果只有这一口径。</p></details>' : '');
  }
  function renderRoundTrips(state) {
    var el = qs(state.root, '[data-bt-roundtrips]');
    if (!el) return;
    var m = state.model;
    if (m.legacy) {
      if (!m.roundTrips.length) {
        el.innerHTML = inlineNotice('旧结果没有完成往返交易记录。', 'bt-res-inline-notice-muted');
        return;
      }
      el.innerHTML = '<div class="bt-res-subhead"><span>旧口径：完成往返交易 ' + m.roundTrips.length + ' 笔</span>' +
        '</div>' + roundTripTable(m.roundTrips, true);
      return;
    }
    if (!m.roundTrips.length) {
      el.innerHTML = '<details class="bt-res-note"><summary>口径说明</summary><p>没有完成往返交易（区间内可能只有期末未平仓买入或零成交）。</p></details>';
      return;
    }
    el.innerHTML = '<details class="bt-res-details"><summary>完成往返交易 ' + m.roundTrips.length + ' 笔（与逐笔成交分开统计）</summary>' +
      roundTripTable(m.roundTrips, true) + '</details>';
  }
  function renderFillsReadout(state) {
    var el = qs(state.root, '[data-bt-fills-readout]');
    if (!el) return;
    var m = state.model;
    if (!state.selectedFillId) { el.innerHTML = ''; return; }
    var fill = null;
    for (var i = 0; i < m.fills.length; i++) if (m.fills[i].fillId === state.selectedFillId) { fill = m.fills[i]; break; }
    if (!fill) { el.innerHTML = ''; return; }
    el.innerHTML = '已选成交：<b>' + esc(fill.date) + '</b> ' + esc(sideLabel(fill.side)) + ' ' +
      esc(fmtShares(fill.shares)) + ' 股 @ ' + esc(fmtPrice(fill.price)) + ' 元';
  }
  function renderFillsAll(state) {
    renderFillsRegion(state);
    renderRoundTrips(state);
    renderFillsReadout(state);
  }

  /* -------- 策略日志 -------- */
  function decisionFiltered(state) {
    var m = state.model;
    var f = state.logs.dec;
    var kw = String(f.kw || '').trim().toLowerCase();
    return m.decisions.filter(function (d) {
      if (f.level && d.level !== f.level) return false;
      if (f.code && d.code !== f.code) return false;
      if (!kw) return true;
      var hay = (d.code + ' ' + (m.names[d.code] || '') + ' ' + d.signal + ' ' + d.action + ' ' + d.reason + ' ' + d.decisionId + ' ' + d.fillId).toLowerCase();
      return hay.indexOf(kw) >= 0;
    });
  }
  function techFiltered(state) {
    var f = state.logs.tech;
    var kw = String(f.kw || '').trim().toLowerCase();
    return state.model.technical.filter(function (e) {
      if (f.level && e.level !== f.level) return false;
      if (!kw) return true;
      var hay = (e.time + ' ' + e.stage + ' ' + e.level + ' ' + e.text + ' ' + e.location).toLowerCase();
      return hay.indexOf(kw) >= 0;
    });
  }
  function updateLogTabCounts(state) {
    var m = state.model;
    var decEl = qs(state.root, '[data-bt-log-count="decisions"]');
    var techEl = qs(state.root, '[data-bt-log-count="technical"]');
    var tabs = qsa(state.root, '[data-bt-log-tab]');
    tabs.forEach(function (tab) {
      var active = tab.getAttribute('data-bt-log-tab') === state.logs.tab;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    if (decEl) decEl.textContent = m.recorded.decisions ? String(m.decisions.length) : '未记录';
    if (techEl) techEl.textContent = m.technicalPresent ? String(m.technical.length) : '未记录';
  }
  function renderLogFilters(state) {
    var el = qs(state.root, '[data-bt-log-filters]');
    if (!el) return;
    var m = state.model;
    if (state.logs.tab === 'decisions') {
      if (!m.recorded.decisions) { el.innerHTML = ''; return; }
      var levels = unique(m.decisions.map(function (d) { return d.level; }));
      var codes = unique(m.decisions.map(function (d) { return d.code; }));
      el.innerHTML = '<div class="bt-res-controls">' +
        '<label class="bt-res-inline-field"><span>级别</span><select class="select sm bt-res-select" data-bt-log-level aria-label="按级别筛选决策">' +
        '<option value="">全部级别</option>' + levels.map(function (lv) {
          return '<option value="' + esc(lv) + '"' + (state.logs.dec.level === lv ? ' selected' : '') + '>' + esc(levelLabel(lv) + ' · ' + lv) + '</option>';
        }).join('') + '</select></label>' +
        '<label class="bt-res-inline-field"><span>标的</span><select class="select sm bt-res-select" data-bt-log-code aria-label="按标的筛选决策">' +
        '<option value="">全部标的</option>' + codes.map(function (code) {
          return '<option value="' + esc(code) + '"' + (state.logs.dec.code === code ? ' selected' : '') + '>' + esc(code + (m.names[code] ? ' ' + m.names[code] : '')) + '</option>';
        }).join('') + '</select></label>' +
        '<div class="bt-res-search"><span class="bt-res-search-icon">' + icon('search', 'sm') + '</span>' +
        '<input class="input sm" type="search" data-bt-log-search placeholder="搜索信号 / 动作 / 原因 / 决策编号" value="' + esc(state.logs.dec.kw) + '" aria-label="搜索策略决策"></div>' +
        '</div><p class="bt-res-note bt-res-log-note">策略决策记录：何时出现信号、动作或跳过原因、级别与关联成交。它由运行记录产生，不是技术日志，也不是模型事后编写。</p>';
      return;
    }
    if (!m.technicalPresent) { el.innerHTML = ''; return; }
    var techLevels = unique(m.technical.map(function (e) { return e.level; }));
    el.innerHTML = '<div class="bt-res-controls">' +
      '<label class="bt-res-inline-field"><span>级别</span><select class="select sm bt-res-select" data-bt-tech-level aria-label="按级别筛选技术日志">' +
      '<option value="">全部级别</option>' + techLevels.map(function (lv) {
        return '<option value="' + esc(lv) + '"' + (state.logs.tech.level === lv ? ' selected' : '') + '>' + esc(levelLabel(lv) + ' · ' + lv) + '</option>';
      }).join('') + '</select></label>' +
      '<div class="bt-res-search"><span class="bt-res-search-icon">' + icon('search', 'sm') + '</span>' +
      '<input class="input sm" type="search" data-bt-tech-search placeholder="搜索阶段 / 输出 / 错误位置" value="' + esc(state.logs.tech.kw) + '" aria-label="搜索技术日志"></div>' +
      '</div><p class="bt-res-note bt-res-log-note">技术日志来自运行生命周期（创建 / 取数 / 校验 / 执行 / 失败 / 取消），与策略决策分开；不把生命周期日志改名为决策日志。</p>';
  }
  function renderLogRegion(state) {
    var el = qs(state.root, '[data-bt-log-region]');
    if (!el) return;
    var m = state.model;
    if (state.logs.tab === 'decisions') {
      if (!m.recorded.decisions) {
        el.innerHTML = notRecordedBlock('decisions', '此历史版本未记录策略决策日志',
          '旧结果没有结构化决策事件，运行日志不能改名冒充决策日志。已实现的净值、完成交易与旧技术日志仍可查看。');
        return;
      }
      var rows = decisionFiltered(state);
      if (!m.decisions.length) { el.innerHTML = emptyInline('本次运行没有记录策略决策事件。'); return; }
      if (!rows.length) { el.innerHTML = emptyInline('没有符合筛选条件的策略决策。'); return; }
      var f = state.logs.dec;
      var pageSize = f.pageSize;
      var pages = Math.max(1, Math.ceil(rows.length / pageSize));
      if (f.page > pages) f.page = pages;
      var start = (f.page - 1) * pageSize;
      var slice = rows.slice(start, start + pageSize);
      var body = slice.map(function (d) {
        return '<tr' + (d.detail ? ' title="' + esc(d.detail) + '"' : '') + '>' +
          '<td class="bt-res-nowrap">' + esc(d.date || '—') + '</td>' +
          '<td>' + (d.code ? nameCell(m, d.code) : '<span class="bt-res-muted">—</span>') + '</td>' +
          '<td>' + (d.signal ? esc(d.signal) : '<span class="bt-res-muted">—</span>') + '</td>' +
          '<td>' + actionTag(d.action) + '</td>' +
          '<td class="bt-res-reason">' + (d.reason ? esc(d.reason) : '<span class="bt-res-muted">—</span>') + '</td>' +
          '<td>' + levelTag(d.level) + '</td>' +
          '<td>' + (d.fillId
            ? '<button type="button" class="bt-res-linkbtn" data-bt-decision-fill="' + esc(d.fillId) + '">查看成交</button>'
            : '<span class="bt-res-muted">—</span>') + '</td>' +
          '</tr>';
      }).join('');
      el.innerHTML = '<div class="bt-res-table-wrap"><table class="tbl bt-res-log-tbl"><thead><tr>' +
        '<th scope="col">日期</th><th scope="col">标的</th><th scope="col">信号</th><th scope="col">动作</th>' +
        '<th scope="col">原因 / 跳过原因</th><th scope="col">级别</th><th scope="col">关联成交</th>' +
        '</tr></thead><tbody>' + body + '</tbody></table></div>' + pagerHtml(rows.length, f.page, pageSize, 'dec');
      return;
    }
    if (!m.technicalPresent) {
      el.innerHTML = notRecordedBlock('technical', m.legacy ? '此历史版本未记录技术日志' : '没有可用的技术日志',
        m.legacy ? '旧结果未保存本次运行的技术日志，页面也没有另行提供。' : '本次运行结果与传入参数中都没有技术日志内容。');
      return;
    }
    var techRows = techFiltered(state);
    if (!techRows.length) { el.innerHTML = emptyInline('没有符合筛选条件的技术日志。'); return; }
    var tf = state.logs.tech;
    var tPageSize = tf.pageSize;
    var tPages = Math.max(1, Math.ceil(techRows.length / tPageSize));
    if (tf.page > tPages) tf.page = tPages;
    var tStart = (tf.page - 1) * tPageSize;
    var tSlice = techRows.slice(tStart, tStart + tPageSize);
    var offset = tStart;
    var tbody = tSlice.map(function (e, i) {
      return '<tr>' +
        '<td class="num bt-res-muted">' + (offset + i + 1) + '</td>' +
        '<td class="bt-res-nowrap">' + esc(e.time ? fmtDateTime(e.time) : '—') + '</td>' +
        '<td class="bt-res-nowrap">' + esc(e.stage || '—') + '</td>' +
        '<td>' + levelTag(e.level) + '</td>' +
        '<td class="bt-res-tech-text">' + esc(e.text) + '</td>' +
        '<td class="bt-res-nowrap bt-res-muted">' + esc(e.location || '—') + '</td>' +
        '</tr>';
    }).join('');
    el.innerHTML = '<div class="bt-res-table-wrap"><table class="tbl bt-res-tech-tbl"><thead><tr>' +
      '<th scope="col" class="num">#</th><th scope="col">时间</th><th scope="col">阶段</th><th scope="col">级别</th>' +
      '<th scope="col">输出 / 错误</th><th scope="col">位置</th>' +
      '</tr></thead><tbody>' + tbody + '</tbody></table></div>' + pagerHtml(techRows.length, tf.page, tPageSize, 'tech');
  }
  function renderLogs(state) {
    updateLogTabCounts(state);
    renderLogFilters(state);
    renderLogRegion(state);
  }

  /* =========================================================
     6. 净值曲线绘制与交互
     ========================================================= */
  function chartLines(state) {
    var s = state.chart.series;
    if (!s || !s.ok) return [];
    var mode = state.chart.mode;
    function values(key) {
      if (mode === 'equity') return s.equityAmounts[key];
      if (mode === 'return') return s.returns[key];
      return s.normalized[key];
    }
    var lines = [{ key: 'strategy', name: '策略', color: 'var(--text)', dash: '', width: 2, values: values('strategy') }];
    if (s.includeBenchmark) {
      lines.push({ key: 'benchmark', name: '同标的买入持有', color: '#8A919C', dash: '', width: 1.6, values: values('benchmark') });
    }
    if (s.includeIndex) {
      lines.push({ key: 'index', name: s.indexName || '指数基准', color: 'var(--brand)', dash: '4 4', width: 1.5, values: values('index') });
    }
    return lines.filter(function (line) {
      var arr = line.values;
      if (!Array.isArray(arr)) return false;
      for (var i = s.bounds.start; i <= s.bounds.end; i++) {
        if (isNum(arr[i])) return true;
      }
      return false;
    });
  }
  function modeDisplayName(line, mode, state) {
    if (mode === 'equity') {
      if (line.key === 'strategy') return '账户权益（元）';
      if (line.key === 'benchmark') return '买入持有（折算金额）';
      return (state.chart.series.indexName || '指数') + '（按初始资金折算）';
    }
    if (mode === 'return') {
      if (line.key === 'strategy') return '策略累计收益';
      if (line.key === 'benchmark') return '买入持有累计收益';
      return (state.chart.series.indexName || '指数') + '累计收益';
    }
    if (line.key === 'strategy') return '策略净值';
    if (line.key === 'benchmark') return '同标的买入持有';
    return state.chart.series.indexName || '指数基准';
  }
  function fmtAxisValue(v, mode) {
    if (!isNum(v)) return '';
    if (mode === 'return') return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
    if (mode === 'equity') return fmtWan(v);
    return v.toFixed(3);
  }
  function fmtLegendValue(v, mode) {
    if (!isNum(v)) return '—';
    if (mode === 'return') return fmtPctValue(v, 2);
    if (mode === 'equity') return fmtMoneyShort(v);
    return v.toFixed(3);
  }
  function fmtAxisDate(dk, multiYear) {
    if (!dk) return '';
    if (multiYear && dk.length >= 10) return dk.slice(2, 7);
    return dk.length >= 10 ? dk.slice(5) : dk;
  }
  function lastNonNull(arr, from, to) {
    for (var i = to; i >= from; i--) {
      if (isNum(arr[i])) return arr[i];
    }
    return null;
  }
  function renderChartLegend(state) {
    var el = qs(state.root, '[data-bt-chart-legend]');
    if (!el) return;
    var s = state.chart.series;
    if (!s || !s.ok) { el.innerHTML = ''; return; }
    var mode = state.chart.mode;
    var lines = chartLines(state);
    var html = lines.map(function (line) {
      var last = lastNonNull(line.values, state.chart.i0, state.chart.i1);
      return '<span class="bt-res-legend-item">' +
        '<i class="bt-res-legend-swatch" style="background:' + line.color + (line.dash ? ';opacity:.75' : '') + '"></i>' +
        '<span class="bt-res-legend-name">' + esc(modeDisplayName(line, mode, state)) + '</span>' +
        '<b class="bt-res-legend-value">' + esc(fmtLegendValue(last, mode)) + '</b>' +
        '</span>';
    }).join('');
    var notes = [];
    if (s.droppedIndex) notes.push('指数区间未覆盖回测共同区间，已不显示指数线（不补造数据）');
    if (s.droppedBenchmark) notes.push('买入持有缺少共同交易日，已不显示该线');
    if (mode === 'equity' && s.includeBenchmark) {
      var hasBenchAmount = false;
      for (var i = s.bounds.start; i <= s.bounds.end; i++) if (isNum(s.equityAmounts.benchmark[i])) { hasBenchAmount = true; break; }
      if (!hasBenchAmount) notes.push('买入持有只有价格序列，无法折算为元；切换到归一化/累计收益查看');
    }
    if (mode === 'equity' && s.includeIndex) {
      var hasIndexAmount = false;
      for (var j = s.bounds.start; j <= s.bounds.end; j++) if (isNum(s.equityAmounts.index[j])) { hasIndexAmount = true; break; }
      if (!hasIndexAmount) notes.push('指数为价格指数，没有金额口径；切换到归一化/累计收益查看');
    }
    if (!s.hasBenchmarkData) notes.push('本次结果没有提供同标的买入持有序列');
    if (!s.hasIndexData && state.model.indexMeta && (state.model.indexMeta.name || state.model.indexName !== '指数基准')) {
      notes.push('结果声明了指数基准「' + (state.model.indexMeta.name || state.model.indexName) + '」，但没有指数序列，已不显示该线（不补造）');
    }
    if (notes.length) html += '<span class="bt-res-legend-note">' + notes.map(esc).join('；') + '</span>';
    el.innerHTML = html;
  }
  function renderChartRange(state) {
    var el = qs(state.root, '[data-bt-chart-range]');
    if (!el) return;
    var s = state.chart.series;
    if (!s || !s.ok) { el.textContent = ''; return; }
    var from = s.dates[state.chart.i0], to = s.dates[state.chart.i1];
    var count = state.chart.i1 - state.chart.i0 + 1;
    el.textContent = from + ' ~ ' + to + ' · ' + count + ' 个交易日';
  }
  function syncChartModeButtons(state) {
    qsa(state.root, '[data-bt-chart-mode]').forEach(function (btn) {
      var active = btn.getAttribute('data-bt-chart-mode') === state.chart.mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }
  function resetChartZoom(state) {
    var s = state.chart.series;
    if (!s || !s.ok) return;
    if (state.chart.engine) { state.chart.engine.resetView(); hideHover(state); return; }
    state.chart.i0 = s.bounds.start; state.chart.i1 = s.bounds.end; renderChart(state);
  }
  function renderChart(state) {
    var wrap = qs(state.root, '[data-bt-chart]');
    if (!wrap) return;
    var s = state.chart.series;
    if (!s || !s.ok) {
      if (state.chart.engine) { state.chart.engine.destroy(); state.chart.engine = null; }
      wrap.innerHTML = '<div class="bt-res-chart-empty"><b>' + esc(s ? s.reasonTitle : '没有可用净值') + '</b><p>' + esc(s ? s.reasonText : '') + '</p></div>';
      renderChartLegend(state); renderChartRange(state); return;
    }
    var width = wrap.clientWidth;
    var height = num(state.options.chartHeight) || (width < 520 ? 250 : 360);
    var view = wrap.closest('#wbRunView');
    if (view && global.innerWidth > 1000 && !state.options.chartHeight) {
      var offset = wrap.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop;
      height = Math.max(240, Math.min(height, view.clientHeight - offset - 64));
    }
    var section = wrap.closest('[data-bt-section]');
    if (section && document.fullscreenElement === section) height = Math.max(300, innerHeight - 190);
    wrap.style.height = height + 'px';
    if (!state.chart.engine) {
      state.chart.engine = new TA.NavChart(wrap, {
        onHover: function (info) { showCanvasHover(state, info); },
        onView: function (info) {
          state.chart.i0 = info.i0; state.chart.i1 = info.i1;
          var key = info.i0 + ':' + info.i1;
          if (state.chart.viewKey !== key) {
            state.chart.viewKey = key;
            renderChartRange(state); renderChartLegend(state);
            wrap.setAttribute('aria-label', '净值曲线，区间 ' + s.dates[info.i0] + ' 至 ' + s.dates[info.i1] + '，共 ' + (info.i1 - info.i0 + 1) + ' 个交易日。滚轮缩放，拖动或双指横滑平移，加减号缩放，Home 重置。');
          }
        }
      });
    }
    var indices = {};
    s.dates.forEach(function (date, index) { indices[date] = index; });
    var markers = state.model.markers.filter(function (marker) { return indices[marker.date] !== undefined; }).map(function (marker) {
      return { index: indices[marker.date], date: marker.date, fillId: marker.fillId, side: marker.side,
        label: marker.date + ' ' + sideLabel(marker.side) + ' ' + fmtShares(marker.shares) + '股 @ ' + fmtPrice(marker.price) };
    });
    state.chart.engine.configure({ dates: s.dates, start: s.bounds.start, end: s.bounds.end,
      i0: state.chart.i0, i1: state.chart.i1, lines: chartLines(state), mode: state.chart.mode,
      markers: markers, showMarkers: state.chart.markers, selected: state.selectedFillId,
      formatValue: function (value) { return fmtAxisValue(value, state.chart.mode); }
    });
    state.chart.engine.resize();
    renderChartRange(state); renderChartLegend(state);
  }
  function hideHover(state) {
    var tip = qs(state.root, '[data-bt-chart-tip]');
    if (tip) tip.hidden = true;
  }
  function showCanvasHover(state, info) {
    if (!info) { hideHover(state); return; }
    var wrap = qs(state.root, '[data-bt-chart]'), tip = qs(state.root, '[data-bt-chart-tip]');
    if (!wrap || !tip) return;
    tip.innerHTML = tooltipHtml(state, info.idx); tip.hidden = false;
    var left = info.x + 16, width = tip.offsetWidth || 190;
    if (left + width > wrap.clientWidth - 8) left = Math.max(8, info.x - width - 16);
    tip.style.left = left + 'px'; tip.style.top = '18px';
  }
  function tooltipHtml(state, idx) {
    var s = state.chart.series;
    var m = state.model;
    var mode = state.chart.mode;
    var p = s.points[idx];
    var html = '<div class="bt-res-tip-date">' + esc(s.dates[idx]) + '</div>';
    var strategyEquity = p.equity;
    var base = s.base.strategy;
    var retRatio = (base && isNum(strategyEquity)) ? strategyEquity / base - 1 : null;
    var dd = s.drawdowns[idx];
    html += '<div class="bt-res-tip-row"><span>账户权益</span><b>' + esc(fmtMoney(strategyEquity)) + '</b></div>';
    html += '<div class="bt-res-tip-row"><span>累计收益</span><b class="' + dirClass(retRatio) + '">' + esc(fmtSignedPctRatio(retRatio, 2)) + '</b></div>';
    html += '<div class="bt-res-tip-row"><span>回撤</span><b class="' + dirClass(dd) + '">' + esc(isNum(dd) ? (Number(dd) * 100).toFixed(2) + '%' : '—') + '</b></div>';
    if (mode === 'normalized' && isNum(s.normalized.strategy[idx])) {
      html += '<div class="bt-res-tip-row bt-res-tip-sub"><span>归一化净值</span><b>' + esc(Number(s.normalized.strategy[idx]).toFixed(3)) + '</b></div>';
    }
    var lines = chartLines(state);
    lines.forEach(function (line) {
      if (line.key === 'strategy') return;
      var v = line.values[idx];
      var text;
      if (mode === 'equity') text = fmtMoney(v);
      else if (mode === 'return') text = fmtPctValue(v, 2);
      else text = isNum(v) ? Number(v).toFixed(3) : '—';
      html += '<div class="bt-res-tip-row bt-res-tip-sub"><span>' + esc(modeDisplayName(line, mode, state)) + '</span><b>' + esc(text) + '</b></div>';
    });
    var dayMarkers = m.markers.filter(function (mk) { return mk.date === s.dates[idx]; });
    if (dayMarkers.length) {
      var txt = dayMarkers.slice(0, 3).map(function (mk) {
        return (mk.side === 'buy' ? '买' : mk.side === 'sell' ? '卖' : '成交') +
          (isNum(mk.shares) ? ' ' + fmtShares(mk.shares) + ' 股' : '') +
          (isNum(mk.price) ? ' @ ' + fmtPrice(mk.price) : '') + (mk.derived ? '（旧口径推导）' : '');
      }).join('；');
      if (dayMarkers.length > 3) txt += ' 等 ' + dayMarkers.length + ' 笔';
      html += '<div class="bt-res-tip-row bt-res-tip-fill"><span>当日成交</span><b>' + esc(txt) + '</b></div>';
    }
    return html;
  }
  function bindChartEvents(state) {
    var fullChange = function () {
      var section = qs(state.root, '[data-bt-section="equity"]');
      var button = qs(state.root, '[data-bt-chart-expand]');
      if (button) { button.setAttribute('aria-pressed', String(document.fullscreenElement === section)); button.textContent = document.fullscreenElement === section ? '收起' : '⛶'; }
      if (state.root && state.root.isConnected) renderChart(state);
    };
    document.addEventListener('fullscreenchange', fullChange);
    state.fullscreenHandler = fullChange;
  }

  /* =========================================================
     7. 事件绑定
     ========================================================= */
  function pageState(state, kind) {
    if (kind === 'sym') return state.sym;
    if (kind === 'fills') return state.fills;
    if (kind === 'dec') return state.logs.dec;
    return state.logs.tech;
  }
  function renderRegionFor(state, kind) {
    if (kind === 'sym') renderSymbols(state);
    else if (kind === 'fills') renderFillsAll(state);
    else renderLogRegion(state);
  }
  function selectFill(state, fillId, opts) {
    if (!fillId) return;
    state.selectedFillId = String(fillId);
    var s = state.chart.series;
    if (s && s.ok) {
      var targetIdx = -1;
      for (var i = 0; i < state.model.markers.length; i++) {
        if (state.model.markers[i].fillId && String(state.model.markers[i].fillId) === state.selectedFillId) {
          var d = state.model.markers[i].date;
          for (var j = 0; j < s.dates.length; j++) if (s.dates[j] === d) { targetIdx = j; break; }
          break;
        }
      }
      if (targetIdx >= 0 && (targetIdx < state.chart.i0 || targetIdx > state.chart.i1)) {
        state.chart.i0 = s.bounds.start;
        state.chart.i1 = s.bounds.end;
      }
    }
    renderChart(state);
    renderFillsRegion(state);
    renderFillsReadout(state);
    if (opts && opts.scroll) {
      var chart = qs(state.root, '[data-bt-chart]');
      if (chart && chart.scrollIntoView) chart.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }
  function findFill(state, fillId) {
    for (var i = 0; i < state.model.fills.length; i++) {
      if (state.model.fills[i].fillId === String(fillId)) return state.model.fills[i];
    }
    return null;
  }
  function callLookup(state, fillId) {
    if (typeof state.options.onLookupFill !== 'function') return;
    try { state.options.onLookupFill(String(fillId), findFill(state, fillId)); }
    catch (err) { if (global.console && console.error) console.error('backtestResults.onLookupFill 失败', err); }
  }
  function resolveCsvUrl(state, kind) {
    var opts = state.options || {};
    var url = null;
    if (typeof opts.csvUrl === 'function') {
      try { url = opts.csvUrl(kind); } catch (err) { url = null; }
    } else if (typeof opts.csvUrl === 'string') {
      url = opts.csvUrl;
    }
    if (!url && typeof opts.exportUrl === 'function') {
      try { url = opts.exportUrl(kind); } catch (err2) { url = null; }
    }
    if (!url && state.model.jobId) {
      url = '/api/backtest/jobs/' + encodeURIComponent(state.model.jobId) + '/export?kind=' + encodeURIComponent(kind);
    }
    return url || '';
  }
  function csvCell(v) {
    return '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
  }
  function exportFillsCsv(state) {
    var m = state.model;
    if (!m.recorded.fills) return;
    if (!m.fills.length) {
      toast('没有可导出的成交', '本次运行区间内无成交。', 'info');
      return;
    }
    var url = resolveCsvUrl(state, 'fills');
    if (url) {
      var a = document.createElement('a');
      a.href = url;
      a.setAttribute('download', 'fills-' + (m.jobId || 'backtest') + '.csv');
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        if (a.parentNode) a.parentNode.removeChild(a);
      }, 100);
      return;
    }
    var header = ['成交日', '时间精度', '标的代码', '标的名称', '方向', '数量(股)', '成交价(元)', '成交金额(元)', '佣金(元)', '印花税(元)', '滑点(元)', '费用合计(元)', '触发原因', '决策编号', '成交编号'];
    var lines = [header.map(csvCell).join(',')];
    m.fills.forEach(function (f) {
      lines.push([
        f.date, precisionLabel(f.timePrecision), f.code, m.names[f.code] || '', sideLabel(f.side), f.shares,
        f.price, f.grossAmount, f.commission, f.stampDuty, f.slippageAmount, f.feeTotal, f.reason, f.decisionId, f.fillId
      ].map(csvCell).join(','));
    });
    var blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var href = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = href;
    link.download = 'fills-' + (m.jobId || 'backtest') + '.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(href); }, 1500);
    toast('已导出全部逐笔成交', '服务端导出接口不可用，本次在前端生成 CSV（不受筛选影响）。', 'info');
  }
  function scrollToSection(state, key) {
    var sec = qs(state.root, '[data-bt-section="' + key + '"]');
    if (!sec) return;
    if (sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    qsa(state.root, '[data-bt-anchor]').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-bt-anchor') === key);
    });
  }
  function setupScrollSpy(state) {
    var sections = qsa(state.root, '[data-bt-section]');
    if (!sections.length || !global.IntersectionObserver) return;
    try {
      var io = new global.IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          var key = entry.target.getAttribute('data-bt-section');
          qsa(state.root, '[data-bt-anchor]').forEach(function (btn) {
            btn.classList.toggle('active', btn.getAttribute('data-bt-anchor') === key);
          });
        });
      }, { root: null, rootMargin: '-72px 0px -62% 0px', threshold: 0 });
      sections.forEach(function (sec) { io.observe(sec); });
      state.observers.push(io);
    } catch (err) { /* ignore */ }
  }
  function setupResize(state) {
    var wrap = qs(state.root, '[data-bt-chart]');
    var handler = debounce(function () { renderChart(state); }, 120);
    if (global.ResizeObserver && wrap) {
      try {
        var ro = new global.ResizeObserver(handler);
        ro.observe(wrap);
        state.observers.push(ro);
      } catch (err) { /* ignore */ }
    }
    if (global.addEventListener) global.addEventListener('resize', handler);
    state.resizeHandler = handler;
  }
  function bindEvents(state) {
    var root = state.root;
    var on = function (evt, sel, fn) {
      root.addEventListener(evt, function (e) {
        var t = e.target && e.target.closest ? e.target.closest(sel) : null;
        if (t && root.contains(t)) fn.call(t, e, t);
      });
    };
    /* 锚点 */
    on('click', '[data-bt-anchor]', function (e, t) {
      e.preventDefault();
      scrollToSection(state, t.getAttribute('data-bt-anchor'));
    });
    /* 净值曲线 */
    on('click', '[data-bt-chart-mode]', function (e, t) {
      var mode = t.getAttribute('data-bt-chart-mode');
      if (!mode || mode === state.chart.mode) return;
      state.chart.mode = mode;
      syncChartModeButtons(state);
      renderChart(state);
    });
    on('click', '[data-bt-chart-reset]', function () { resetChartZoom(state); });
    on('click', '[data-bt-chart-zoom]', function (e, button) { if (state.chart.engine) state.chart.engine.zoomBy(button.getAttribute('data-bt-chart-zoom') === 'in' ? .8 : 1.25); });
    on('click', '[data-bt-chart-expand]', function () {
      var section = qs(state.root, '[data-bt-section="equity"]');
      var action = document.fullscreenElement ? document.exitFullscreen() : section.requestFullscreen && section.requestFullscreen();
      if (action && action.catch) action.catch(function () { toast('无法展开图表', '可拖动工作台分隔线调整宽度'); });
    });
    on('change', '[data-bt-chart-markers]', function (e, t) {
      state.chart.markers = !!t.checked;
      renderChart(state);
    });
    on('click', '[data-bt-marker]', function (e, t) {
      e.stopPropagation();
      var fillId = t.getAttribute('data-fill-id');
      if (!fillId) return;
      selectFill(state, fillId, { scroll: false });
      callLookup(state, fillId);
    });
    on('keydown', '[data-bt-marker]', function (e, t) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        var fillId = t.getAttribute('data-fill-id');
        if (!fillId) return;
        selectFill(state, fillId, { scroll: false });
        callLookup(state, fillId);
      }
    });
    /* 持仓 */
    on('change', '[data-bt-hold-date]', function () {
      resolveHoldDateInput(state);
      renderHoldAccount(state);
      renderHoldPositions(state);
    });
    on('click', '[data-bt-hold-latest]', function () {
      var m = state.model;
      if (!m.recorded.positions) return;
      state.holdings.date = defaultHoldDate(m);
      var input = qs(state.root, '[data-bt-hold-date]');
      if (input) input.value = state.holdings.date;
      renderHoldAccount(state);
      renderHoldPositions(state);
    });
    /* 标的汇总与真实行情成交复盘 */
    on('click', '[data-bt-trade-chart]', function (e, t) {
      if (TA.components.backtestTradeChart) TA.components.backtestTradeChart.open({
        jobId: state.model.jobId, code: t.getAttribute('data-bt-trade-chart'),
        name: state.model.names[t.getAttribute('data-bt-trade-chart')] || '',
        fills: state.model.fills, selectedFillId: state.selectedFillId
      });
    });
    on('input', '[data-bt-sym-search]', debounce(function (e, t) {
      state.sym.kw = t.value || '';
      state.sym.page = 1;
      renderSymbols(state);
    }, 200));
    on('click', '[data-bt-sym-sort]', function (e, t) {
      var key = t.getAttribute('data-bt-sym-sort');
      if (!key) return;
      if (state.sym.sortKey === key) state.sym.sortDir = state.sym.sortDir === 'asc' ? 'desc' : 'asc';
      else { state.sym.sortKey = key; state.sym.sortDir = 'asc'; }
      state.sym.page = 1;
      renderSymbols(state);
    });
    on('keydown', '[data-bt-sym-sort]', function (e, t) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t.click(); }
    });
    /* 交易时间线 */
    on('input', '[data-bt-fills-search]', debounce(function (e, t) {
      state.fills.kw = t.value || '';
      state.fills.page = 1;
      renderFillsRegion(state);
    }, 200));
    on('change', '[data-bt-fills-code]', function (e, t) {
      state.fills.code = t.value || '';
      state.fills.page = 1;
      renderFillsRegion(state);
    });
    on('change', '[data-bt-fills-side]', function (e, t) {
      state.fills.side = t.value || '';
      state.fills.page = 1;
      renderFillsRegion(state);
    });
    on('click', '[data-bt-fills-csv]', function () { exportFillsCsv(state); });
    on('click', '[data-bt-fill-row]', function (e, t) {
      if (e.target && e.target.closest && (e.target.closest('a') || e.target.closest('button'))) return;
      if (state.chart.suppressClick) return;
      var fillId = t.getAttribute('data-fill-id');
      if (fillId) selectFill(state, fillId, { scroll: true });
    });
    /* 日志 */
    on('click', '[data-bt-log-tab]', function (e, t) {
      var tab = t.getAttribute('data-bt-log-tab');
      if (!tab || tab === state.logs.tab) return;
      state.logs.tab = tab;
      updateLogTabCounts(state);
      renderLogFilters(state);
      renderLogRegion(state);
    });
    on('change', '[data-bt-log-level]', function (e, t) {
      state.logs.dec.level = t.value || '';
      state.logs.dec.page = 1;
      renderLogRegion(state);
    });
    on('change', '[data-bt-log-code]', function (e, t) {
      state.logs.dec.code = t.value || '';
      state.logs.dec.page = 1;
      renderLogRegion(state);
    });
    on('input', '[data-bt-log-search]', debounce(function (e, t) {
      state.logs.dec.kw = t.value || '';
      state.logs.dec.page = 1;
      renderLogRegion(state);
    }, 200));
    on('change', '[data-bt-tech-level]', function (e, t) {
      state.logs.tech.level = t.value || '';
      state.logs.tech.page = 1;
      renderLogRegion(state);
    });
    on('input', '[data-bt-tech-search]', debounce(function (e, t) {
      state.logs.tech.kw = t.value || '';
      state.logs.tech.page = 1;
      renderLogRegion(state);
    }, 200));
    on('click', '[data-bt-decision-fill]', function (e, t) {
      var fillId = t.getAttribute('data-bt-decision-fill');
      if (!fillId) return;
      selectFill(state, fillId, { scroll: true });
      callLookup(state, fillId);
    });
    /* 通用分页 */
    on('click', '[data-bt-page]', function (e, t) {
      var kind = t.getAttribute('data-bt-page-kind');
      var action = t.getAttribute('data-bt-page');
      if (!kind || t.disabled) return;
      var st = pageState(state, kind);
      var total = 0;
      if (kind === 'sym') total = symFilteredSorted(state).length;
      else if (kind === 'fills') total = filteredFills(state).length;
      else if (kind === 'dec') total = decisionFiltered(state).length;
      else total = techFiltered(state).length;
      var pages = Math.max(1, Math.ceil(total / st.pageSize));
      if (action === 'prev') st.page = Math.max(1, st.page - 1);
      else if (action === 'next') st.page = Math.min(pages, st.page + 1);
      else st.page = clampInt(action, 1, pages);
      renderRegionFor(state, kind);
    });
  }

  /* =========================================================
     8. 实例生命周期
     ========================================================= */
  function resolveContainer(container) {
    if (!container) return null;
    if (typeof container === 'string') {
      try { return document.querySelector(container); } catch (e) { return null; }
    }
    return container;
  }
  function createState(container, options) {
    var model = buildModel(options);
    var state = {
      uid: 'btres' + (++instanceSeq),
      container: container,
      options: options || {},
      model: model,
      root: null,
      chart: { mode: 'normalized', markers: true, i0: 0, i1: 0, series: null, geo: null, suppressClick: false },
      holdings: { date: defaultHoldDate(model) },
      sym: { kw: '', sortKey: 'code', sortDir: 'asc', page: 1, pageSize: 10 },
      fills: { kw: '', code: '', side: '', page: 1, pageSize: 15 },
      logs: {
        tab: 'decisions',
        dec: { kw: '', level: '', code: '', page: 1, pageSize: 20 },
        tech: { kw: '', level: '', page: 1, pageSize: 30 }
      },
      selectedFillId: null,
      observers: [],
      resizeHandler: null
    };
    state.chart.series = computeSeries(model);
    state.chart.i0 = state.chart.series.bounds.start;
    state.chart.i1 = state.chart.series.bounds.end;
    if (model.fills.length || model.equity.length) {
      /* 默认持仓日 = 最后交易日；若已有成交，选中第一笔用于演示联动 */
      state.holdings.date = defaultHoldDate(model);
    }
    return state;
  }
  function mountState(state) {
    var container = state.container;
    var root = document.createElement('div');
    root.className = 'bt-res';
    root.setAttribute('data-bt-results', '');
    root.innerHTML = skeletonHtml(state);
    container.appendChild(root);
    state.root = root;
    bindEvents(state);
    bindChartEvents(state);
    /* 动态区域首次渲染 */
    renderHoldMetrics(state);
    renderHoldAccount(state);
    renderHoldPositions(state);
    renderSymbols(state);
    renderFillsAll(state);
    renderLogs(state);
    renderChart(state);
    syncChartModeButtons(state);
    setupScrollSpy(state);
    setupResize(state);
    var api = {
      el: root,
      destroy: function () { destroyState(state); },
      selectFill: function (fillId, opts) { selectFill(state, fillId, opts || {}); },
      setTechnicalLog: function (src) {
        state.model.technical = normalizeTechLog(src);
        state.model.technicalPresent = src !== null && src !== undefined && src !== '';
        renderLogs(state);
      },
      refresh: function () {
        renderHoldMetrics(state);
        renderHoldAccount(state);
        renderHoldPositions(state);
        renderSymbols(state);
        renderFillsAll(state);
        renderLogs(state);
        renderChart(state);
      },
      state: state
    };
    container.__btBacktestResults = api;
    return api;
  }
  function destroyState(state) {
    try {
      onRootCleanup(state);
      if (state.root && state.root.parentNode) state.root.parentNode.removeChild(state.root);
      if (state.container && state.container.__btBacktestResults) {
        state.container.__btBacktestResults = null;
        try { delete state.container.__btBacktestResults; } catch (err) { /* ignore */ }
      }
    } catch (err) { if (global.console && console.error) console.error('backtestResults.destroy 失败', err); }
  }
  function onRootCleanup(state) {
    if (state.chart.engine) { state.chart.engine.destroy(); state.chart.engine = null; }
    if (state.fullscreenHandler) document.removeEventListener('fullscreenchange', state.fullscreenHandler);
    (state.observers || []).forEach(function (ob) {
      try { if (ob && ob.disconnect) ob.disconnect(); } catch (err) { /* ignore */ }
    });
    state.observers = [];
    if (state.resizeHandler && global.removeEventListener) {
      global.removeEventListener('resize', state.resizeHandler);
      state.resizeHandler = null;
    }
  }

  BTRE.render = function (container, options) {
    var c = resolveContainer(container);
    if (!c) {
      if (global.console && console.warn) console.warn('TA.backtestResults.render: 容器不存在', container);
      return null;
    }
    if (c.__btBacktestResults && c.__btBacktestResults.destroy) c.__btBacktestResults.destroy();
    var state = createState(c, options || {});
    return mountState(state);
  };
  BTRE.destroy = function (container) {
    var c = resolveContainer(container);
    if (c && c.__btBacktestResults && c.__btBacktestResults.destroy) c.__btBacktestResults.destroy();
  };
  BTRE.normalize = buildModel;
  BTRE.computeSeries = computeSeries;

})(window);
