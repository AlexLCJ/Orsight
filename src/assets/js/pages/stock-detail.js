/* ==========================================================
   stock-detail.js — 真实个股详情行情工作台（/stock/:code）
   替换 market-live.js 中旧的简化个股页；只使用已接入的真实行情字段，
   缺失的数据源显示未接入提示，不用模拟值填充。
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA, P = TA.pages, fmt = TA.fmt;
  var PERIODS = [
    { key: 'trend', label: '分时', title: '分时：真实分时成交价与均价' },
    { key: 'm1', label: '1分', title: '1 分钟 K 线（来源实际频率）', freq: 1 },
    { key: 'm5', label: '5分', title: '5 分钟 K 线（来源实际频率）', freq: 5 },
    { key: 'm15', label: '15分', title: '15 分钟 K 线（来源实际频率）', freq: 15 },
    { key: 'm30', label: '30分', title: '30 分钟 K 线（来源实际频率）', freq: 30 },
    { key: 'm60', label: '60分', title: '60 分钟 K 线（来源实际频率）', freq: 60 },
    { key: 'day', label: '日K', title: '日 K 线（来源复权口径）' },
    { key: 'week', label: '周K', title: '周 K 线（来源复权口径）' },
    { key: 'month', label: '月K', title: '月 K 线（来源复权口径）' }
  ];
  var SUMMARY = [
    ['open', '今开'], ['high', '最高'], ['low', '最低'], ['prev', '昨收'],
    ['volume', '成交量'], ['amount', '成交额'], ['turnover', '换手率'], ['amplitude', '振幅'],
    ['mktcap', '总市值'], ['pe', '市盈率']
  ];
  var MAIN_INDICATORS = [
    { key: 'MA', label: 'MA', hint: '移动平均线（默认）' },
    { key: 'EMA', label: 'EMA', hint: '指数移动平均' },
    { key: 'BOLL', label: 'BOLL', hint: '布林带' },
    { key: 'BBI', label: 'BBI', hint: '多空指标' },
    { key: 'SMA', label: 'SMA', hint: '平滑移动平均' }
  ];
  var SUB_INDICATORS = [
    { key: 'MACD', label: 'MACD' }, { key: 'KDJ', label: 'KDJ' },
    { key: 'RSI', label: 'RSI' }, { key: 'BIAS', label: 'BIAS' },
    { key: 'CCI', label: 'CCI' }, { key: 'WR', label: 'WR' },
    { key: 'OBV', label: 'OBV' }, { key: 'ROC', label: 'ROC' }
  ];
  var EXTRA_METRICS = [
    ['average', '均价', 'price'], ['volumeRatio', '量比', 'num2'],
    ['limitUp', '涨停价', 'price'], ['limitDown', '跌停价', 'price'],
    ['totalShares', '总股本', 'shares'], ['floatShares', '流通股', 'shares'],
    ['bps', '每股净资产', 'price'], ['peDynamic', '市盈率(动)', 'num2'],
    ['peStatic', '市盈率(静)', 'num2'], ['peTTM', '市盈率(TTM)', 'num2'],
    ['pb', '市净率', 'num2'], ['roe', 'ROE', 'pct']
  ];
  var saved = {
    code: null, periodKey: 'day', view: null,
    main: 'MA', ma: [5, 10, 20], ema: [5, 10, 20],
    boll: { period: 20, mult: 2 }, sma: { period: 5, weight: 1 },
    sub: ['MACD'], macd: { fast: 12, slow: 26, signal: 9 }, railOpen: false
  };

  TA.services.configure({ mode: 'http', apiBase: '/api' });
  TA.services.register('market.quote', function (p, context) {
    return context.http('market/quote?code=' + encodeURIComponent(p.code));
  });
  TA.services.register('market.intraday', function (p, context) {
    return context.http('market/intraday?code=' + encodeURIComponent(p.code));
  });

  /* ---------- 小工具 ---------- */
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v) { var n = Number(v); return isFinite(n) && v !== null && v !== '' ? n : null; }
  function price(v) { return isNum(v) ? fmt.num(v, 2) : '—'; }
  function pct(v) { return isNum(v) ? fmt.pct(v) : '—'; }
  function dirOf(v) { return isNum(v) ? fmt.dir(v) : 'flat'; }
  function volume(v) {
    if (!isNum(v)) return '—';
    var a = Math.abs(v);
    if (a >= 1e8) return (v / 1e8).toFixed(2) + '亿手';
    if (a >= 1e4) return (v / 1e4).toFixed(2) + '万手';
    return fmt.num(v, 0) + '手';
  }
  function clockText(value) {
    if (!value) return '—';
    var d = new Date(value);
    if (isNaN(d.getTime())) return String(value);
    var now = new Date();
    var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    var time = d.toLocaleTimeString('zh-CN', { hour12: false });
    return sameDay ? time : TA.fmt.datetime(d);
  }
  function dateTimeText(value) {
    if (!value) return '—';
    var d = new Date(value);
    return isNaN(d.getTime()) ? String(value) : TA.fmt.datetime(d);
  }
  function phase() {
    // 按北京时间粗判交易时段；不接入交易所节假日日历，页脚会注明。
    var d = new Date(Date.now() + 8 * 3600 * 1000);
    var day = d.getUTCDay();
    var minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
    if (day === 0 || day === 6) return { label: '非交易日', cls: 'flat' };
    if (minutes < 9 * 60 + 15) return { label: '未开盘', cls: 'flat' };
    if (minutes < 9 * 60 + 30) return { label: '集合竞价', cls: 'warn' };
    if (minutes <= 11 * 60 + 30) return { label: '交易中', cls: 'up' };
    if (minutes < 13 * 60) return { label: '午间休市', cls: 'warn' };
    if (minutes <= 15 * 60) return { label: '交易中', cls: 'up' };
    return { label: '已收盘', cls: 'flat' };
  }
  function stampOf(bar) {
    if (!bar) return '';
    return bar.t && String(bar.d || '').indexOf(':') < 0 ? bar.d + ' ' + bar.t : (bar.d || bar.t || '');
  }

  /* ---------- 摘要与顶栏 ---------- */
  function summaryValues(stock, quote) {
    var q = quote || {};
    var last = isNum(q.price) ? q.price : stock.price;
    var change = isNum(q.change) ? q.change : stock.change;
    var prev = isNum(q.prev) ? q.prev : (isNum(last) && isNum(change) ? last - change : null);
    return {
      open: isNum(q.open) ? q.open : (isNum(stock.open) ? stock.open : null),
      high: isNum(q.high) ? q.high : (isNum(stock.high) ? stock.high : null),
      low: isNum(q.low) ? q.low : (isNum(stock.low) ? stock.low : null),
      prev: prev,
      volume: isNum(q.volumeHands) ? q.volumeHands : stock.volumeHands,
      amount: isNum(q.amount) ? q.amount : stock.amount,
      turnover: isNum(q.turnover) ? q.turnover : stock.turnover,
      amplitude: isNum(q.amplitude) ? q.amplitude : stock.amplitude,
      mktcap: isNum(q.mktcap) ? q.mktcap : stock.mktcap,
      pe: isNum(q.pe) ? q.pe : stock.pe,
      average: isNum(q.average) ? q.average : null,
      volumeRatio: isNum(q.volumeRatio) ? q.volumeRatio : null,
      limitUp: isNum(q.limitUp) ? q.limitUp : null,
      limitDown: isNum(q.limitDown) ? q.limitDown : null,
      totalShares: isNum(q.totalShares) ? q.totalShares : null,
      floatShares: isNum(q.floatShares) ? q.floatShares : null,
      bps: isNum(q.bps) ? q.bps : null,
      peDynamic: isNum(q.peDynamic) ? q.peDynamic : null,
      peStatic: isNum(q.peStatic) ? q.peStatic : null,
      peTTM: isNum(q.peTTM) ? q.peTTM : null,
      pb: isNum(q.pb) ? q.pb : null,
      roe: isNum(q.roe) ? q.roe : null
    };
  }

  function summaryHtml(values, peLabel) {
    return SUMMARY.map(function (item) {
      var key = item[0], label = key === 'pe' ? (peLabel || '市盈率') : item[1], value = '—';
      if (key === 'open' || key === 'high' || key === 'low' || key === 'prev') value = price(values[key]);
      else if (key === 'volume') value = volume(values.volume);
      else if (key === 'amount') value = isNum(values.amount) ? fmt.money(values.amount) : '—';
      else if (key === 'turnover' || key === 'amplitude') value = isNum(values[key]) ? fmt.num(values[key], 2) + '%' : '—';
      else if (key === 'mktcap') value = isNum(values.mktcap) ? fmt.money(values.mktcap) : '—';
      else if (key === 'pe') value = isNum(values.pe) ? fmt.num(values.pe, 2) : '—';
      var hint = (key === 'open' || key === 'high' || key === 'low') && !isNum(values[key])
        ? 'title="行情快照未提供该字段"' : '';
      return '<div class="sd-sum-item"><span class="k">' + label + '</span>' +
        '<b class="v" data-sd-summary="' + key + '" ' + hint + '>' + value + '</b></div>';
    }).join('');
  }

  function formatExtraValue(kind, value) {
    if (!isNum(value)) return '—';
    if (kind === 'price') return price(value);
    if (kind === 'shares') return (value / 1e8).toFixed(2) + '亿股';
    if (kind === 'pct') return fmt.num(value, 2) + '%';
    return fmt.num(value, 2);
  }
  function extraMetricsHtml(values) {
    var available = EXTRA_METRICS.filter(function (item) { return isNum(values[item[0]]); }).length;
    var html = EXTRA_METRICS.map(function (item) {
      return '<div class="sd-sum-item"><span class="k">' + item[1] + '</span>' +
        '<b class="v' + (isNum(values[item[0]]) ? '' : ' muted') + '" data-sd-extra="' + item[0] + '">' +
        formatExtraValue(item[2], values[item[0]]) + '</b></div>';
    }).join('');
    html += '<p class="sd-extra-note">估值/股本口径来自当前报价源快照（报价时间见顶栏），来源未提供估值基准日。' +
      '当前报价接口不返回的字段：市销率、股息/股息率、换手(实)、自由流通股/市值、每股收益（EPS）；这些口径不推算、不伪造。</p>';
    return { html: html, available: available, total: EXTRA_METRICS.length };
  }

  function headerHtml(stock) {
    var pctValue = stock.pct;
    return '<div class="sd-id">' +
      '<div class="sd-id-top"><h1 class="sd-name">' + TA.esc(stock.name) + '</h1>' +
      '<span class="sd-code">' + TA.esc(stock.code) + ' · ' + TA.esc(stock.exchange) + '</span>' +
      '<span class="sd-phase" id="sdQuoteStatus" title="按北京时间判断交易时段，未接入交易所节假日日历"><i></i>—</span></div>' +
      '<div class="sd-time"><span id="sdQuoteTime">报价时间 —</span><span class="sd-time-sep">·</span>' +
      '<span id="sdTimeSource">数据源 —</span></div>' +
      '</div>' +
      '<div class="sd-price-block">' +
      '<strong class="sd-last ' + dirOf(pctValue) + '" id="sdQuotePrice">' + price(stock.price) + '</strong>' +
      '<span class="sd-delta ' + dirOf(pctValue) + '" id="sdQuoteChange">' + (isNum(stock.change) ? fmt.sign(stock.change) : '—') + ' ' + pct(pctValue) + '</span>' +
      '</div>' +
      '<div class="sd-head-actions">' +
      '<button class="btn btn-primary btn-sm" id="sdAddWatch" type="button">加入自选</button>' +
      '<a class="btn btn-ghost btn-sm" href="#/market/dashboard">← 返回行情</a>' +
      '</div>';
  }

  /* ---------- 周期 ---------- */
  function periodOf(key) {
    return PERIODS.filter(function (p) { return p.key === key; })[0] || PERIODS[6];
  }

  /* ---------- 页面 ---------- */
  P.stock = function (params) {
    var code = params.code;
    var snapshot = TA.marketLive ? TA.marketLive.snapshot() : null;
    if (!snapshot) return stockLoadingPage(code);
    var stock = TA.marketLive.stock(code);
    if (!stock) {
      return {
        html: '<div class="crumbs"><a href="#/market/dashboard">行情看板</a><span class="sep">/</span><span>个股详情</span></div>' +
          '<div class="notice danger"><span class="n-icon">' + TA.icon('alert') + '</span><div><b>行情源中未找到 ' + TA.esc(code) + '</b><br>' +
          '可在行情看板搜索沪深京 A 股；页面不会用模拟行情替代。</div></div>' +
          '<a class="btn btn-default mt16" href="#/market/dashboard">返回行情看板</a>'
      };
    }
    if (saved.code !== code) {
      saved.code = code;
      saved.periodKey = saved.periodKey || 'day';
      saved.view = null;
    }
    var values = summaryValues(stock, null);
    var html = '<div class="sd-page" id="sdTerminal">' +
      '<div class="crumbs"><a href="#/market/dashboard">行情看板</a><span class="sep">/</span><span>个股详情</span></div>' +
      '<header class="sd-head">' + headerHtml(stock) + '</header>' +
      '<div class="sd-summary" id="sdSummary" aria-label="行情摘要">' + summaryHtml(values, '市盈率TTM') + '</div>' +
      '<div class="sd-more-row"><button type="button" class="sd-more-btn" id="sdMoreMetricsBtn" aria-expanded="false" hidden>更多口径</button>' +
      '<span class="sd-more-hint">开高低收/量额之外的真实报价口径</span></div>' +
      '<div class="sd-extra-metrics" id="sdExtraMetrics" hidden></div>' +
      '<div class="sd-warn" id="sdWarn" hidden></div>' +
      '<div class="sd-grid sd-book-off' + (saved.railOpen ? ' sd-rail-open' : '') + '" id="sdGrid">' +
      '<aside class="sd-rail" id="sdRail" aria-label="自选速览"><div class="sd-rail-head"><span>自选速览</span>' +
      '<button class="sd-icon-btn" id="sdRailClose" type="button" aria-label="收起自选速览">×</button></div>' +
      '<div class="sd-rail-list" id="sdRailList"></div>' +
      '<a class="sd-rail-foot" href="#/market/watchlist">管理自选 →</a></aside>' +
      '<section class="sd-terminal" id="sdTerminalCard" aria-label="个股行情图">' +
      '<div class="sd-toolbar">' +
      '<div class="sd-toolbar-row">' +
      '<button class="sd-rail-toggle" id="sdRailToggle" type="button" aria-pressed="' + (saved.railOpen ? 'true' : 'false') + '" title="展开/收起自选速览">自选</button>' +
      '<div class="sd-periods" id="sdPeriods" role="tablist" aria-label="行情周期">' +
      PERIODS.map(function (p) {
        return '<button type="button" role="tab" data-period="' + p.key + '" title="' + TA.esc(p.title) + '"' +
          ' class="' + (p.key === saved.periodKey ? 'active' : '') + '" aria-selected="' + (p.key === saved.periodKey) + '">' + p.label + '</button>';
      }).join('') + '</div>' +
      '<div class="sd-view-tools">' +
      '<button type="button" class="btn btn-default btn-sm" id="sdZoomOut" aria-label="缩小">−</button>' +
      '<button type="button" class="btn btn-default btn-sm" id="sdZoomIn" aria-label="放大">＋</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" id="sdLatest">回到最新</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" id="sdReset">重置</button>' +
      '</div></div>' +
      '<div class="sd-toolbar-row sd-toolbar-inds">' +
      '<div class="sd-ind-menu-wrap">' +
      '<button type="button" class="sd-ind-btn" id="sdMainIndicatorBtn" aria-haspopup="listbox" aria-expanded="false" title="选择主图指标（默认 MA）">主图指标 <b id="sdMainIndicatorName">' + TA.esc(saved.main) + '</b></button>' +
      '<div class="sd-ind-menu" id="sdMainIndicatorMenu" role="listbox" aria-label="主图指标" hidden></div></div>' +
      '<div class="sd-main-params" id="sdMainParams"></div>' +
      '<span class="sd-tool-divider" aria-hidden="true"></span>' +
      '<div class="sd-ind-menu-wrap">' +
      '<button type="button" class="sd-ind-btn" id="sdSubIndicatorBtn" aria-haspopup="listbox" aria-expanded="false" title="选择副图指标，最多 3 个">副图指标 <b id="sdSubIndicatorCount">' + saved.sub.length + '</b></button>' +
      '<div class="sd-ind-menu sd-ind-menu-sub" id="sdSubIndicatorMenu" role="listbox" aria-label="副图指标" hidden></div></div>' +
      '<div class="sd-macd-params" id="sdMacdParams">' +
      '<span class="sd-ind-label">MACD</span>' +
      '<div class="sd-ind-inputs">' +
      '<input type="number" inputmode="numeric" min="2" max="200" step="1" id="sdMacdFast" value="' + saved.macd.fast + '" aria-label="MACD 快线">' +
      '<input type="number" inputmode="numeric" min="3" max="200" step="1" id="sdMacdSlow" value="' + saved.macd.slow + '" aria-label="MACD 慢线">' +
      '<input type="number" inputmode="numeric" min="2" max="100" step="1" id="sdMacdSignal" value="' + saved.macd.signal + '" aria-label="MACD 信号线">' +
      '</div></div>' +
      '<span class="sd-settings-hint" id="sdSettingsHint" role="status"></span>' +
      '</div></div>' +
      '<div class="sd-legend" id="sdLegend">' +
      '<div class="sd-legend-row sd-legend-main">' +
      '<span class="sd-hover-label" id="sdHoverLabel">最新</span>' +
      '<div class="sd-ohlc" id="sdOhlc">' +
      ['open:开', 'high:高', 'low:低', 'close:收'].map(function (item) {
        var parts = item.split(':');
        return '<span class="sd-ohlc-item" data-wrap="' + parts[0] + '">' + parts[1] + ' <b data-sd-field="' + parts[0] + '">—</b></span>';
      }).join('') +
      '<span class="sd-ohlc-item" data-wrap="avg" hidden>均价 <b data-sd-field="avg">—</b></span>' +
      '<span class="sd-ohlc-item">涨幅 <b data-sd-field="change">—</b></span>' +
      '<span class="sd-ohlc-item" data-wrap="volume">量 <b data-sd-field="volume">—</b></span>' +
      '<span class="sd-ohlc-item" data-wrap="amount" hidden>额 <b data-sd-field="amount">—</b></span>' +
      '</div></div>' +
      '<div class="sd-legend-row sd-legend-inds">' +
      '<div class="sd-main-legend" id="sdMainLegend"></div>' +
      '<div class="sd-vol-legend" id="sdVolLegend">' + (['5', '10', '20']).map(function (n, i) {
        return '<span><i class="sd-line-dot vol' + i + '"></i>VOL MA<span data-sd-vol-label>' + n +
          '</span> <b data-sd-vol-val>' + '—' + '</b></span>';
      }).join('') + '</div>' +
      '<div class="sd-sub-legends" id="sdSubLegends"></div>' +
      '</div></div>' +
      '<div class="sd-chart" id="sdChart">' +
      '<div class="sd-chart-loading" id="sdChartLoading">正在读取真实行情…</div>' +
      '<div class="sd-chart-error" id="sdChartError" hidden>' +
      '<div class="sd-chart-error-body"><b>真实行情暂不可用</b><p id="sdChartErrorMsg"></p>' +
      '<div class="sd-chart-error-actions"><button type="button" class="btn btn-default btn-sm" id="sdRetry">重试</button>' +
      '<span class="muted text-xs">不会改用模拟数据</span></div></div></div>' +
      '</div>' +
      '<div class="sd-foot">' +
      '<div class="sd-foot-meta">' +
      '<span id="sdMetaSource">来源 —</span><span class="sd-foot-sep">·</span>' +
      '<span id="sdMetaAdjust">复权 —</span><span class="sd-foot-sep">·</span>' +
      '<span id="sdMetaUnit">成交量单位：—</span><span class="sd-foot-sep">·</span>' +
      '<span id="sdMetaRetrieved">来源时间 —</span><span class="sd-foot-sep">·</span>' +
      '<span id="sdViewInfo">—</span></div>' +
      '<div class="sd-foot-help">顶部为最新报价；图表为来源历史口径，悬停不会覆盖上方最新报价。拖动或双指左右滑动平移 · 滚轮/双指捏合缩放 · 双击重置</div>' +
      '</div>' +
      '</section>' +
      '<aside class="sd-book" id="sdBook" aria-label="五档盘口" hidden>' +
      '<div class="sd-book-head"><span>五档盘口</span><button class="sd-icon-btn" id="sdBookToggle" type="button" aria-expanded="true" aria-label="收起盘口">–</button></div>' +
      '<div class="sd-book-body" id="sdBookBody"></div>' +
      '<div class="sd-book-foot" id="sdBookFoot"></div></aside>' +
      '</div></div>';
    return {
      html: html,
      mount: function (root) {
        mountTerminal(root, code, stock, snapshot);
      }
    };
  };

  function stockLoadingPage(code) {
    var error = TA.marketLive && TA.marketLive.error ? TA.marketLive.error() : '';
    if (error) {
      return {
        html: '<div class="crumbs"><a href="#/market/dashboard">行情看板</a><span class="sep">/</span><span>个股详情</span></div>' +
          '<div class="notice danger"><span class="n-icon">' + TA.icon('alert') + '</span><div><b>真实行情暂不可用</b><br>' +
          TA.esc(error) + '<br>页面不会改用模拟行情。请确认本地服务运行后重试。</div></div>' +
          '<button class="btn btn-default mt16" id="sdMarketRetry" type="button">重试</button>',
        mount: function (root) {
          var button = root.querySelector('#sdMarketRetry');
          if (button) button.onclick = function () {
            button.disabled = true;
            TA.marketLive.ensure(true).then(function () { TA.router.reload(); }, function () { TA.router.reload(); });
          };
        }
      };
    }
    var requested = false;
    return {
      html: '<div class="crumbs"><a href="#/market/dashboard">行情看板</a><span class="sep">/</span><span>个股详情</span></div>' +
        '<div class="page-head"><div class="ph-left"><div class="page-title">' + TA.esc(code) + ' <span class="text-sm muted">个股详情</span></div>' +
        '<div class="page-sub">正在读取沪深京 A 股真实行情…</div></div></div>' +
        '<div class="card"><div class="card-body">请稍候，首次加载需分页核对完整股票列表；不会展示模拟行情。</div></div>',
      mount: function (root) {
        if (requested || TA.marketLive.error()) return;
        requested = true;
        TA.marketLive.ensure().then(function () {
          if (root.isConnected) TA.router.reload();
        }, function () {
          if (root.isConnected) TA.router.reload();
        });
      }
    };
  }

  /* =========================================================
     页面挂载与交互
     ========================================================= */
  function mountTerminal(root, code, stock, snapshot) {
    var query = function (sel) { return root.querySelector(sel); };
    var chartEl = query('#sdChart');
    var chart = new TA.StockChart(chartEl, {
      onHover: function (info) { updateLegend(info); },
      onView: function (info) { updateViewInfo(info); }
    });
    var state = {
      periodKey: saved.periodKey,
      request: 0,
      quoteRequest: 0,
      quote: null,
      quoteError: '',
      dataMeta: null,
      trend: false,
      disposed: false
    };
    var refs = {
      hoverLabel: query('#sdHoverLabel'),
      ohlc: {},
      mainLegend: query('#sdMainLegend'),
      mainVals: [],
      volSpans: [],
      volVals: [],
      subLegends: query('#sdSubLegends'),
      subRefs: [],
      view: query('#sdViewInfo'),
      warn: query('#sdWarn'),
      settingsHint: query('#sdSettingsHint')
    };
    TA.$$('[data-sd-field]', query('#sdOhlc')).forEach(function (node) {
      refs.ohlc[node.getAttribute('data-sd-field')] = node;
    });
    // 只取 VOL 图例的顶层 span；HTML 已带 data-sd-vol-label，重复挂载不能再插一层
    TA.$$('#sdVolLegend > span').forEach(function (node, i) {
      refs.volSpans[i] = node;
      refs.volVals[i] = node.querySelector('[data-sd-vol-val]');
    });
    renderIndicatorMenus();
    buildMainParams();
    applyChartConfig();
    renderRail();
    applyTrendMode(saved.periodKey === 'trend');
    query('#sdChartLoading').hidden = false;

    /* ---------- 数据加载 ---------- */
    function loadPeriod(key, restoreView) {
      key = key || 'day';
      state.periodKey = key;
      saved.periodKey = key;
      var requestId = ++state.request;
      setPeriodActive(key);
      chartEl.classList.remove('has-error');
      chartEl.classList.add('is-loading');
      query('#sdChartLoading').hidden = false;
      query('#sdChartError').hidden = true;
      var def = periodOf(key);
      query('#sdChartLoading').textContent = '正在读取' + def.label.replace('K', ' K 线') + '…';
      var request;
      if (key === 'trend') {
        request = TA.services.call('market.intraday', { code: code });
      } else if (def.freq) {
        request = TA.services.call('market.kline', { code: code, period: 'minute', freq: def.freq });
      } else {
        request = TA.services.call('market.kline', { code: code, period: key });
      }
      request.then(function (result) {
        if (state.disposed || !root.isConnected || requestId !== state.request) return;
        var bars = result && Array.isArray(result.bars) ? result.bars : [];
        if (!bars.length) throw new Error('来源没有返回 ' + def.label + ' 数据');
        if (def.freq && def.freq > 1) {
          var match = /(\d+)\s*分钟/.exec(String(result.frequency || ''));
          if (!match || Number(match[1]) !== def.freq) {
            var returned = result.frequency || '未标注';
            var hint = (returned === '未标注' || returned === '1分钟')
              ? '本地服务返回的是 1 分钟口径，无法确认 ' + def.freq + ' 分钟数据；如果本地服务仍在运行旧版本，请重启服务后重试。'
              : '来源返回 ' + returned + ' 口径，与所选 ' + def.freq + ' 分钟不一致。';
            throw new Error(hint + '页面不使用其他频率冒充。');
          }
        }
        var mode = key === 'trend' ? 'trend' : 'candle';
        var payloadBars = bars.map(function (bar) {
          if (mode === 'trend') {
            var p = isNum(bar.p) ? bar.p : num(bar.c);
            return {
              d: bar.d || ((result.date || '') + ' ' + (bar.t || '')),
              t: bar.t || String(bar.d || '').slice(11, 16),
              o: p, h: p, l: p, c: p,
              avg: isNum(bar.avg) ? bar.avg : null,
              v: isNum(bar.v) ? bar.v : 0,
              amount: isNum(bar.amount) ? bar.amount : null
            };
          }
          return {
            d: bar.d || bar.label || '', o: num(bar.o), h: num(bar.h), l: num(bar.l), c: num(bar.c),
            v: isNum(bar.v) ? bar.v : 0
          };
        }).filter(function (bar) {
          return isNum(bar.c) && isNum(bar.o) && isNum(bar.h) && isNum(bar.l);
        });
        if (!payloadBars.length) throw new Error('来源返回的 ' + def.label + ' 数据无法解析');
        var fallbackPrev = summaryValues(stock, state.quote).prev;
        var defaultCount = mode === 'trend' ? payloadBars.length :
          (key === 'week' || key === 'month' ? 80 : 120);
        state.trend = mode === 'trend';
        applyTrendMode(state.trend);
        var restoreTarget = restoreView && saved.view && saved.periodKey === key ? saved.view : null;
        applyChartConfig();
        chart.setData({
          mode: mode,
          bars: payloadBars,
          prevClose: mode === 'trend' ? (num(result.prevClose) !== null ? num(result.prevClose) : fallbackPrev) : fallbackPrev,
          periodKey: key,
          defaultCount: defaultCount,
          minCount: mode === 'trend' ? Math.min(30, payloadBars.length) : 16
        });
        state.dataMeta = {
          source: result.source || '—',
          adjustment: result.adjustment || '—',
          volumeUnit: result.volumeUnit || '—',
          frequency: result.frequency || (def.freq ? def.freq + '分钟' : (key === 'trend' ? '分时' : def.label)),
          retrievedAt: result.retrievedAt || ''
        };
        chartEl.classList.remove('is-loading', 'has-error');
        query('#sdChartLoading').hidden = true;
        query('#sdChartError').hidden = true;
        renderMeta();
        buildMainLegend();
        buildSubLegends();
        syncPaneClass();
        if (restoreTarget) chart.restoreView(restoreTarget);
        saved.view = chart.getView();
        updateLegend(null);
      }).catch(function (error) {
        if (state.disposed || !root.isConnected || requestId !== state.request) return;
        chartEl.classList.remove('is-loading');
        query('#sdChartLoading').hidden = true;
        chartEl.classList.add('has-error');
        query('#sdChartError').hidden = false;
        query('#sdChartErrorMsg').textContent = (error && error.message ? error.message : '来源请求失败') +
          '。该周期不会用模拟数据代替。';
        query('#sdMetaSource').textContent = '来源 —';
        query('#sdMetaAdjust').textContent = '复权 —';
        query('#sdMetaUnit').textContent = '成交量单位：—';
        query('#sdMetaRetrieved').textContent = '来源时间 —';
      });
    }

    function retry() {
      query('#sdChartError').hidden = true;
      chartEl.classList.remove('has-error');
      loadPeriod(state.periodKey, true);
    }

    function applyTrendMode(isTrend) {
      var panel = query('#sdTerminalCard');
      panel.classList.toggle('sd-trend-mode', !!isTrend);
      refs.settingsHint.textContent = isTrend ? '分时模式不叠加技术指标' : '';
      [query('#sdMainIndicatorBtn'), query('#sdSubIndicatorBtn')].forEach(function (button) {
        if (!button) return;
        button.disabled = !!isTrend;
        button.setAttribute('aria-disabled', isTrend ? 'true' : 'false');
      });
      closeMenus();
      var mainParams = query('#sdMainParams');
      if (mainParams) mainParams.hidden = !!isTrend;
      var macdParams = query('#sdMacdParams');
      if (macdParams) macdParams.hidden = !!isTrend || saved.sub.indexOf('MACD') < 0;
      TA.$$('[data-wrap="open"],[data-wrap="high"],[data-wrap="low"],[data-wrap="amount"]', query('#sdOhlc')).forEach(function (node) {
        node.hidden = isTrend;
      });
      query('[data-wrap="avg"]').hidden = !isTrend;
      query('#sdMainLegend').hidden = isTrend;
      query('#sdVolLegend').hidden = isTrend;
      query('#sdSubLegends').hidden = isTrend;
      syncPaneClass();
    }

    function renderMeta() {
      var meta = state.dataMeta;
      if (!meta) return;
      query('#sdMetaSource').textContent = '来源：' + meta.source + ' · ' + meta.frequency;
      query('#sdMetaAdjust').textContent = '复权：' + meta.adjustment;
      query('#sdMetaUnit').textContent = '成交量单位：' + meta.volumeUnit;
      query('#sdMetaRetrieved').textContent = '来源时间：' + dateTimeText(meta.retrievedAt);
    }

    function updateViewInfo(info) {
      if (!info) { refs.view.textContent = '—'; return; }
      var first = stampOf(info.first), last = stampOf(info.last);
      if (state.trend) {
        var t1 = info.first && (info.first.t || String(info.first.d || '').slice(11, 16));
        var t2 = info.last && (info.last.t || String(info.last.d || '').slice(11, 16));
        refs.view.textContent = '可见 ' + (t1 || '—') + ' — ' + (t2 || '—') + ' · ' + info.count + ' / ' + info.total + ' 点';
      } else {
        refs.view.textContent = '可见 ' + (first || '—') + ' — ' + (last || '—') + ' · ' + info.count + ' / ' + info.total + ' 根';
      }
      saved.view = chart.getView();
    }

    function latestInfo() {
      var bars = chart.bars;
      if (!bars.length) return null;
      var idx = bars.length - 1;
      var ind = chart.indicators;
      return {
        idx: idx, bar: bars[idx], latest: true,
        main: (ind.main || []).map(function (line) {
          return { name: line.name, color: line.color, value: line.values ? line.values[idx] : null };
        }),
        volMa: (ind.volMa || []).map(function (a) { return a ? a[idx] : null; }),
        subs: (ind.subs || []).map(function (sub) {
          return {
            key: sub.key, label: sub.label, format: sub.format,
            lines: sub.lines.map(function (line) { return { name: line.name, color: line.color, value: line.values[idx] }; }),
            hist: sub.hist ? sub.hist[idx] : null
          };
        })
      };
    }

    function formatSubValue(format, value) {
      if (!isNum(value)) return '—';
      if (format === 'macd') return TA.fmt.sign(value, 4);
      if (format === 'pct') return TA.fmt.sign(value, 2) + '%';
      if (format === 'vol') return volume(value);
      return fmt.num(value, 2);
    }

    function updateLegend(info) {
      var current = info || latestInfo();
      if (!current || !current.bar) return;
      var bar = current.bar;
      var hovered = !!info;
      refs.hoverLabel.textContent = (hovered ? '' : '最新 · ') + (stampOf(bar) || '');
      var isTrend = state.trend;
      var ref = (function () {
        if (isTrend) return isNum(chart.prevClose) ? chart.prevClose : bar.c;
        var idx = current.idx;
        if (idx > 0) return chart.bars[idx - 1].c;
        return isNum(chart.prevClose) ? chart.prevClose : bar.o;
      })();
      var chg = ref ? (bar.c / ref - 1) * 100 : null;
      setText(refs.ohlc.open, price(bar.o));
      setText(refs.ohlc.high, price(bar.h));
      setText(refs.ohlc.low, price(bar.l));
      setText(refs.ohlc.close, price(bar.c));
      setText(refs.ohlc.change, isNum(chg) ? fmt.pct(chg) : '—');
      setText(refs.ohlc.volume, volume(bar.v));
      setText(refs.ohlc.avg, price(bar.avg));
      setText(refs.ohlc.amount, isNum(bar.amount) ? fmt.money(bar.amount) : '—');
      query('[data-wrap="amount"]').hidden = isTrend ? !isNum(bar.amount) : true;
      toggleDir(refs.ohlc.close, bar.c - ref);
      toggleDir(refs.ohlc.change, chg);
      refs.mainVals.forEach(function (node, index) {
        var item = current.main && current.main[index];
        setText(node, item ? price(item.value) : '—');
      });
      for (var mi = 0; mi < 3; mi++) {
        setText(refs.volVals[mi], isNum(current.volMa[mi]) ? volume(current.volMa[mi]) : '—');
      }
      refs.subRefs.forEach(function (ref2) {
        var sub = (current.subs || []).filter(function (item) { return item.key === ref2.key; })[0];
        if (!sub) return;
        sub.lines.forEach(function (line, index) { setText(ref2.values[index], formatSubValue(sub.format, line.value)); });
        if (ref2.hist) setText(ref2.hist, formatSubValue(sub.format, sub.hist));
      });
    }

    function buildMainLegend() {
      var wrap = refs.mainLegend;
      if (!wrap) return;
      var lines = chart.indicators.main || [];
      wrap.innerHTML = lines.map(function (line, index) {
        return '<span data-sd-main-line="' + index + '"><i class="sd-line-dot" style="background:' + line.color + '"></i>' +
          TA.esc(line.name) + ' <b>—</b></span>';
      }).join('');
      refs.mainVals = TA.$$('b', wrap);
    }

    function buildSubLegends() {
      var wrap = refs.subLegends;
      if (!wrap) return;
      wrap.innerHTML = '';
      refs.subRefs = (chart.indicators.subs || []).map(function (sub) {
        var div = document.createElement('div');
        div.className = 'sd-sub-legend';
        div.setAttribute('data-indicator', sub.key);
        if (sub.key === 'MACD') { div.id = 'sdMacdLegend'; div.classList.add('sd-macd-legend'); }
        var html = '<span class="sd-sub-title">' + TA.esc(sub.label) + '</span>';
        sub.lines.forEach(function (line) {
          html += '<span><i class="sd-line-dot" style="background:' + line.color + '"></i>' + TA.esc(line.name) + ' <b>—</b></span>';
        });
        if (sub.hist) html += '<span><i class="sd-line-dot" style="background:var(--muted-2)"></i>MACD <b>—</b></span>';
        div.innerHTML = html;
        wrap.appendChild(div);
        var values = TA.$$('b', div);
        return {
          key: sub.key,
          values: values.slice(0, sub.lines.length),
          hist: sub.hist ? values[values.length - 1] : null
        };
      });
    }

    function syncPaneClass() {
      var count = state.trend ? 0 : saved.sub.length;
      chartEl.classList.toggle('sd-panes-2', count === 2);
      chartEl.classList.toggle('sd-panes-3', count >= 3);
    }

    function renderIndicatorMenus() {
      var mainMenu = query('#sdMainIndicatorMenu');
      if (mainMenu) {
        mainMenu.innerHTML = MAIN_INDICATORS.map(function (item) {
          var active = saved.main === item.key;
          return '<button type="button" role="option" data-main-indicator="' + item.key + '" aria-selected="' + active +
            '" class="' + (active ? 'active' : '') + '"><span>' + item.label + '</span><em>' + item.hint +
            '</em><i class="sd-check" aria-hidden="true">✓</i></button>';
        }).join('');
      }
      var subMenu = query('#sdSubIndicatorMenu');
      if (subMenu) {
        subMenu.innerHTML = SUB_INDICATORS.map(function (item) {
          var active = saved.sub.indexOf(item.key) >= 0;
          return '<button type="button" role="option" data-sub-indicator="' + item.key + '" aria-checked="' + active +
            '" class="' + (active ? 'active' : '') + '"><span>' + item.label +
            '</span><i class="sd-check" aria-hidden="true">✓</i></button>';
        }).join('') + '<p class="sd-menu-note">最多同时显示 3 个副图指标</p>';
      }
    }

    function applyChartConfig() {
      chart.setIndicatorConfig({
        main: saved.main, ma: saved.ma, ema: saved.ema, boll: saved.boll,
        bbi: [3, 6, 12, 24], sma: saved.sma, sub: saved.sub, macd: saved.macd
      });
      var nameNode = query('#sdMainIndicatorName');
      if (nameNode) nameNode.textContent = saved.main;
      var countNode = query('#sdSubIndicatorCount');
      if (countNode) countNode.textContent = String(saved.sub.length);
      var macdParams = query('#sdMacdParams');
      if (macdParams) macdParams.hidden = saved.sub.indexOf('MACD') < 0 || state.trend;
      renderIndicatorMenus();
      syncPaneClass();
    }

    function closeMenus(except) {
      [['#sdMainIndicatorBtn', '#sdMainIndicatorMenu'], ['#sdSubIndicatorBtn', '#sdSubIndicatorMenu']].forEach(function (pair) {
        var button = query(pair[0]), menu = query(pair[1]);
        if (!button || !menu || menu === except) return;
        menu.hidden = true;
        button.setAttribute('aria-expanded', 'false');
      });
    }

    function buildMainParams() {
      var wrap = query('#sdMainParams');
      if (!wrap) return;
      if (saved.main === 'MA' || saved.main === 'EMA') {
        var key = saved.main === 'MA' ? 'ma' : 'ema';
        wrap.innerHTML = '<span class="sd-ind-label">' + saved.main + '</span><div class="sd-ind-inputs">' +
          [0, 1, 2].map(function (index) {
            return '<input type="number" inputmode="numeric" min="2" max="250" step="1" data-main-param="' + key + index +
              '" value="' + saved[key][index] + '" aria-label="' + saved.main + ' 周期 ' + (index + 1) + '">';
          }).join('') + '</div>';
      } else if (saved.main === 'BOLL') {
        wrap.innerHTML = '<span class="sd-ind-label">BOLL</span><div class="sd-ind-inputs">' +
          '<input type="number" inputmode="numeric" min="5" max="250" step="1" data-main-param="bollPeriod" value="' +
          saved.boll.period + '" aria-label="BOLL 周期">' +
          '<input type="number" inputmode="decimal" min="0.5" max="5" step="0.1" data-main-param="bollMult" value="' +
          saved.boll.mult + '" aria-label="BOLL 倍数"></div>';
      } else if (saved.main === 'SMA') {
        wrap.innerHTML = '<span class="sd-ind-label">SMA</span><div class="sd-ind-inputs">' +
          '<input type="number" inputmode="numeric" min="2" max="250" step="1" data-main-param="smaPeriod" value="' +
          saved.sma.period + '" aria-label="SMA 周期">' +
          '<input type="number" inputmode="numeric" min="1" max="250" step="1" data-main-param="smaWeight" value="' +
          saved.sma.weight + '" aria-label="SMA 权重"></div>';
      } else {
        wrap.innerHTML = '<span class="sd-ind-label">BBI</span><span class="sd-ind-static">固定 3 / 6 / 12 / 24</span>';
      }
      TA.$$('#sdMainParams input').forEach(function (input) {
        input.addEventListener('change', applyMainParams);
        input.addEventListener('keydown', function (event) {
          if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
        });
      });
    }

    function markInvalid(inputs) {
      inputs.forEach(function (input) { input.setAttribute('aria-invalid', 'true'); });
    }

    function mainParamValue(name) {
      var input = query('[data-main-param="' + name + '"]');
      return input ? Number(String(input.value).trim()) : NaN;
    }

    function applyMainParams() {
      var inputs = TA.$$('#sdMainParams input');
      inputs.forEach(function (input) { input.setAttribute('aria-invalid', 'false'); });
      if (saved.main === 'MA' || saved.main === 'EMA') {
        var key = saved.main === 'MA' ? 'ma' : 'ema';
        var values = [mainParamValue(key + '0'), mainParamValue(key + '1'), mainParamValue(key + '2')];
        var bad = [];
        values.forEach(function (value, index) {
          if (!Number.isInteger(value) || value < 2 || value > 250) bad.push(inputs[index]);
        });
        if (!bad.length && (values[0] === values[1] || values[0] === values[2] || values[1] === values[2])) bad = inputs.slice();
        if (bad.length) {
          markInvalid(bad);
          refs.settingsHint.textContent = '主图指标参数无效：周期需为 2–250 的互不相同整数。';
          return false;
        }
        saved[key] = values;
      } else if (saved.main === 'BOLL') {
        var period = mainParamValue('bollPeriod'), mult = mainParamValue('bollMult');
        var badBoll = [];
        if (!Number.isInteger(period) || period < 5 || period > 250) badBoll.push(inputs[0]);
        if (!isFinite(mult) || mult < 0.5 || mult > 5) badBoll.push(inputs[1]);
        if (badBoll.length) {
          markInvalid(badBoll);
          refs.settingsHint.textContent = 'BOLL 参数无效：周期 5–250 整数，倍数 0.5–5。';
          return false;
        }
        saved.boll = { period: period, mult: Math.round(mult * 10) / 10 };
      } else if (saved.main === 'SMA') {
        var smaPeriod = mainParamValue('smaPeriod'), smaWeight = mainParamValue('smaWeight');
        var badSma = [];
        if (!Number.isInteger(smaPeriod) || smaPeriod < 2 || smaPeriod > 250) badSma.push(inputs[0]);
        if (!Number.isInteger(smaWeight) || smaWeight < 1 || smaWeight > (Number.isInteger(smaPeriod) ? smaPeriod : 250)) badSma.push(inputs[1]);
        if (badSma.length) {
          markInvalid(badSma);
          refs.settingsHint.textContent = 'SMA 参数无效：周期 2–250，权重 1–周期。';
          return false;
        }
        saved.sma = { period: smaPeriod, weight: smaWeight };
      }
      refs.settingsHint.textContent = '';
      applyChartConfig();
      buildMainLegend();
      updateLegend(null);
      return true;
    }

    function applyMacdParams() {
      var inputs = [query('#sdMacdFast'), query('#sdMacdSlow'), query('#sdMacdSignal')];
      inputs.forEach(function (input) { input.setAttribute('aria-invalid', 'false'); });
      var fast = Number(inputs[0].value), slow = Number(inputs[1].value), signal = Number(inputs[2].value);
      var bad = [];
      if (!Number.isInteger(fast) || fast < 2 || fast > 200) bad.push(inputs[0]);
      if (!Number.isInteger(slow) || slow < 3 || slow > 200) bad.push(inputs[1]);
      if (!Number.isInteger(signal) || signal < 2 || signal > 100) bad.push(inputs[2]);
      if (!bad.length && fast >= slow) bad.push(inputs[0], inputs[1]);
      if (bad.length) {
        markInvalid(bad);
        refs.settingsHint.textContent = 'MACD 参数无效：需满足 快线<慢线 且取值范围正确。';
        return false;
      }
      refs.settingsHint.textContent = '';
      saved.macd = { fast: fast, slow: slow, signal: signal };
      applyChartConfig();
      buildSubLegends();
      updateLegend(null);
      return true;
    }

    function renderExtraMetrics(values) {
      var button = query('#sdMoreMetricsBtn'), grid = query('#sdExtraMetrics');
      if (!button || !grid) return;
      var result = extraMetricsHtml(values);
      grid.innerHTML = result.html;
      button.hidden = false;
      button.textContent = '更多口径（' + result.available + '/' + result.total + '）';
      grid.hidden = button.getAttribute('aria-expanded') !== 'true';
    }

    function setText(node, value) { if (node && node.textContent !== value) node.textContent = value; }
    function toggleDir(node, value) {
      if (!node) return;
      var dir = isNum(value) ? fmt.dir(value) : 'flat';
      ['up', 'down', 'flat'].forEach(function (c) { node.classList.toggle(c, c === dir); });
    }

    function setPeriodActive(key) {
      TA.$$('#sdPeriods button').forEach(function (button) {
        var active = button.getAttribute('data-period') === key;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    }

    /* ---------- 顶栏报价 ---------- */
    function renderQuoteHeader(quote) {
      var values = summaryValues(stock, quote);
      var pctValue = isNum(quote.pct) ? quote.pct : stock.pct;
      var change = isNum(quote.change) ? quote.change : stock.change;
      var last = isNum(quote.price) ? quote.price : stock.price;
      var priceNode = query('#sdQuotePrice');
      var changeNode = query('#sdQuoteChange');
      priceNode.textContent = price(last);
      changeNode.textContent = (isNum(change) ? fmt.sign(change) : '—') + ' ' + pct(pctValue);
      priceNode.className = 'sd-last ' + dirOf(pctValue);
      changeNode.className = 'sd-delta ' + dirOf(pctValue);
      query('#sdSummary').innerHTML = summaryHtml(values, '市盈率(动)');
      renderExtraMetrics(values);
      var status = query('#sdQuoteStatus');
      var phaseInfo = phase();
      var statusLabel = quote.quoteStatus || phaseInfo.label;
      var statusCls = statusLabel === '交易中' ? 'up' : (statusLabel === '集合竞价' || statusLabel === '午间休市' ? 'warn' : 'flat');
      status.className = 'sd-phase ' + statusCls;
      status.innerHTML = '<i></i>' + TA.esc(statusLabel);
      status.title = '按北京时间判断交易时段（未接入交易所节假日日历）';
      query('#sdQuoteTime').textContent = '报价时间 ' + (quote.quoteTime ? clockText(quote.quoteTime) : '未提供');
      query('#sdTimeSource').textContent = '数据源 ' + (quote.source || '—') + ' · 抓取 ' + clockText(quote.retrievedAt || new Date().toISOString());
      // 五档盘口：只有拿到真实 orderBook 才展示；没有真实盘口时整块收起，禁占位/模拟内容
      var bookBody = query('#sdBookBody');
      if (quote.orderBook && (quote.orderBook.bids || []).length && (quote.orderBook.asks || []).length) {
        bookBody.innerHTML = renderOrderBook(quote);
        query('#sdBookFoot').textContent = '盘口时间 ' + (quote.orderBook.time || clockText(quote.quoteTime)) +
          ' · 来源 ' + (quote.source || '—') + ' · 状态 ' + statusLabel;
        query('#sdBook').hidden = false;
        query('#sdGrid').classList.remove('sd-book-off');
      } else {
        bookBody.innerHTML = '';
        query('#sdBookFoot').textContent = '';
        query('#sdBook').hidden = true;
        query('#sdGrid').classList.add('sd-book-off');
      }
    }

    function renderOrderBook(quote) {
      var ob = quote.orderBook;
      var prev = isNum(quote.prev) ? quote.prev : null;
      function row(level, priceValue, vol, side) {
        var cls = prev ? (priceValue > prev ? 'up' : (priceValue < prev ? 'down' : 'flat')) : '';
        return '<div class="sd-book-row ' + side + '"><span class="lv">' + level + '</span>' +
          '<span class="px ' + cls + '">' + price(priceValue) + '</span><span class="vol">' + volume(vol) + '</span></div>';
      }
      var html = '<div class="sd-book-cols"><span>档位</span><span>价格</span><span>挂单量</span></div>';
      var asks = (ob.asks || []).slice(0, 5);
      for (var i = asks.length - 1; i >= 0; i--) {
        html += row('卖' + (i + 1), asks[i].price, asks[i].volumeHands, 'ask');
      }
      var bids = (ob.bids || []).slice(0, 5);
      for (var j = 0; j < bids.length; j++) {
        html += row('买' + (j + 1), bids[j].price, bids[j].volumeHands, 'bid');
      }
      return html;
    }

    function loadQuote() {
      var requestId = ++state.quoteRequest;
      TA.services.call('market.quote', { code: code }).then(function (quote) {
        if (state.disposed || !root.isConnected || requestId !== state.quoteRequest) return;
        if (!quote || !isNum(quote.price)) throw new Error('报价数据不完整');
        state.quote = quote;
        state.quoteError = '';
        renderQuoteHeader(quote);
        renderWarn();
        updateLegend(null);
      }).catch(function (error) {
        if (state.disposed || !root.isConnected || requestId !== state.quoteRequest) return;
        state.quoteError = error && error.message ? error.message : '实时报价接口暂不可用';
        state.quote = null;
        renderQuoteFallback();
        renderWarn();
      });
    }

    function renderQuoteFallback() {
      var values = summaryValues(stock, null);
      var pctValue = stock.pct;
      var last = stock.price;
      var priceNode = query('#sdQuotePrice');
      var changeNode = query('#sdQuoteChange');
      priceNode.textContent = price(last);
      changeNode.textContent = (isNum(stock.change) ? fmt.sign(stock.change) : '—') + ' ' + pct(pctValue);
      priceNode.className = 'sd-last ' + dirOf(pctValue);
      changeNode.className = 'sd-delta ' + dirOf(pctValue);
      query('#sdSummary').innerHTML = summaryHtml(values, '市盈率TTM');
      var moreButton = query('#sdMoreMetricsBtn');
      if (moreButton) { moreButton.hidden = true; moreButton.setAttribute('aria-expanded', 'false'); }
      var extraGrid = query('#sdExtraMetrics');
      if (extraGrid) { extraGrid.hidden = true; extraGrid.innerHTML = ''; }
      var phaseInfo = phase();
      var status = query('#sdQuoteStatus');
      status.className = 'sd-phase ' + phaseInfo.cls;
      status.innerHTML = '<i></i>' + phaseInfo.label;
      status.title = '按北京时间判断交易时段（未接入交易所节假日日历）';
      query('#sdQuoteTime').textContent = '报价时间 未提供';
      query('#sdTimeSource').textContent = '数据源：行情快照（' + TA.esc(snapshot.source || '—') + '）';
      query('#sdBookBody').innerHTML = '';
      query('#sdBookFoot').textContent = '';
      query('#sdBook').hidden = true;
      query('#sdGrid').classList.add('sd-book-off');
    }

    function renderWarn() {
      var messages = [];
      if (snapshot && snapshot.stale) {
        messages.push('当前为旧行情快照' + (snapshot.refreshError ? '：' + snapshot.refreshError : '，行情源刷新失败'));
      }
      if (state.quoteError) {
        messages.push('实时报价接口不可用：' + state.quoteError + '；摘要改用行情快照字段（快照不含开高低）。');
      }
      var node = refs.warn;
      if (!messages.length) { node.hidden = true; node.textContent = ''; return; }
      node.hidden = false;
      node.textContent = messages.join(' ');
    }

    /* ---------- 事件绑定 ---------- */
    TA.$$('#sdPeriods button').forEach(function (button) {
      button.onclick = function () {
        var key = button.getAttribute('data-period');
        if (key === state.periodKey && !query('#sdChartError').hidden) { retry(); return; }
        if (key === state.periodKey) return;
        saved.view = null;
        loadPeriod(key, false);
      };
    });
    query('#sdZoomIn').onclick = function () { chart.zoomBy(0.8, 0.5); };
    query('#sdZoomOut').onclick = function () { chart.zoomBy(1.25, 0.5); };
    query('#sdLatest').onclick = function () { chart.goLatest(); };
    query('#sdReset').onclick = function () { chart.resetView(); };
    query('#sdRetry').onclick = retry;
    query('#sdMainIndicatorBtn').onclick = function (event) {
      event.stopPropagation();
      if (state.trend) return;
      var menu = query('#sdMainIndicatorMenu');
      var open = menu.hidden;
      closeMenus(open ? menu : null);
      menu.hidden = !open;
      this.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    query('#sdSubIndicatorBtn').onclick = function (event) {
      event.stopPropagation();
      if (state.trend) return;
      var menu = query('#sdSubIndicatorMenu');
      var open = menu.hidden;
      closeMenus(open ? menu : null);
      menu.hidden = !open;
      this.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    query('#sdMainIndicatorMenu').addEventListener('click', function (event) {
      var button = event.target.closest('[data-main-indicator]');
      if (!button || state.trend) return;
      saved.main = button.getAttribute('data-main-indicator');
      buildMainParams();
      applyChartConfig();
      buildMainLegend();
      updateLegend(null);
      closeMenus();
    });
    query('#sdSubIndicatorMenu').addEventListener('click', function (event) {
      var button = event.target.closest('[data-sub-indicator]');
      if (!button || state.trend) return;
      var key = button.getAttribute('data-sub-indicator');
      var index = saved.sub.indexOf(key);
      if (index >= 0) {
        saved.sub.splice(index, 1);
      } else {
        if (saved.sub.length >= 3) {
          refs.settingsHint.textContent = '副图指标最多选择 3 个，请先取消一个。';
          return;
        }
        saved.sub.push(key);
      }
      refs.settingsHint.textContent = '';
      applyChartConfig();
      buildSubLegends();
      updateLegend(null);
    });
    root.addEventListener('click', function (event) {
      if (!event.target.closest('.sd-ind-menu-wrap')) closeMenus();
    });
    TA.$$('#sdMacdFast, #sdMacdSlow, #sdMacdSignal').forEach(function (input) {
      input.addEventListener('change', applyMacdParams);
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
      });
    });
    var moreButton = query('#sdMoreMetricsBtn');
    if (moreButton) {
      moreButton.onclick = function () {
        var grid = query('#sdExtraMetrics');
        var open = grid.hidden;
        grid.hidden = !open;
        this.setAttribute('aria-expanded', open ? 'true' : 'false');
      };
    }
    query('#sdAddWatch').onclick = function () {
      var added = false;
      TA.store.update('watchlists', function (lists) {
        if (!lists.length) lists.push({ id: 'default', name: '自选', items: [] });
        if (lists[0].items.indexOf(code) < 0) { lists[0].items.push(code); added = true; }
        return lists;
      });
      TA.shell.refreshSidebarBadges();
      renderRail();
      TA.ui.toast({ title: added ? '已加入自选' : '已在自选清单中', type: added ? 'success' : 'info' });
    };
    query('#sdRailToggle').onclick = function () {
      saved.railOpen = !saved.railOpen;
      query('#sdGrid').classList.toggle('sd-rail-open', saved.railOpen);
      this.setAttribute('aria-pressed', saved.railOpen ? 'true' : 'false');
    };
    query('#sdRailClose').onclick = function () {
      saved.railOpen = false;
      query('#sdGrid').classList.remove('sd-rail-open');
      query('#sdRailToggle').setAttribute('aria-pressed', 'false');
    };
    query('#sdBookToggle').onclick = function () {
      var collapsed = query('#sdBook').classList.toggle('sd-book-collapsed');
      this.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      this.textContent = collapsed ? '+' : '–';
      this.setAttribute('aria-label', collapsed ? '展开盘口' : '收起盘口');
    };

    function renderRail() {
      var list = query('#sdRailList');
      if (!list) return;
      var lists = TA.store.watchlists();
      var items = (lists[0] && lists[0].items) || [];
      var stocks = items.map(function (item) { return TA.marketLive.stock(item); }).filter(Boolean);
      if (!stocks.length) {
        list.innerHTML = '<div class="sd-rail-empty">自选暂无有效股票<br><a href="#/market/watchlist">去添加自选</a></div>';
        return;
      }
      list.innerHTML = stocks.map(function (s) {
        return '<a class="sd-rail-item' + (s.code === code ? ' active' : '') + '" href="#/stock/' + TA.esc(s.code) + '" title="' + TA.esc(s.name) + ' ' + s.code + '">' +
          '<span class="n">' + TA.esc(s.name) + '</span>' +
          '<span class="c">' + s.code + '</span>' +
          '<span class="p ' + dirOf(s.pct) + '">' + price(s.price) + '</span>' +
          '<span class="pc ' + dirOf(s.pct) + '">' + pct(s.pct) + '</span></a>';
      }).join('');
    }

    /* ---------- 生命周期 ---------- */
    var quoteTimer = setInterval(function () {
      if (state.disposed || !root.isConnected) return;
      if (!document.hidden) loadQuote();
    }, 30000);
    var healthTimer = setInterval(function () {
      if (root.isConnected) return;
      state.disposed = true;
      clearInterval(quoteTimer);
      clearInterval(healthTimer);
      try { chart.destroy(); } catch (error) { /* ignore */ }
    }, 900);

    // 先用行情快照填充顶部状态与时间，实时报价返回后原地替换（不触发整页重载）。
    var initialPhase = phase();
    var statusNode = query('#sdQuoteStatus');
    statusNode.className = 'sd-phase ' + initialPhase.cls;
    statusNode.innerHTML = '<i></i>' + initialPhase.label;
    statusNode.title = '按北京时间判断交易时段（未接入交易所节假日日历）';
    query('#sdQuoteTime').textContent = '报价时间 读取中…';
    query('#sdTimeSource').textContent = '数据源 ' + (snapshot.source || '行情快照') + ' · 抓取 ' + clockText(snapshot.retrievedAt);
    renderWarn();

    loadPeriod(saved.periodKey, true);
    loadQuote();
  }
})(window);
