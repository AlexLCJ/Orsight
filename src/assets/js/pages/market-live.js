/* Real A-share market pages. The rest of the product stays in Demo mode. */
(function (global) {
  'use strict';
  var TA = global.TA, P = TA.pages, fmt = TA.fmt;
  var state = { snapshot: null, error: '', promise: null, pollPromise: null, loadedAt: 0 };
  var ranks = { kind: 'up', expanded: false };
  var dashboardView = { query: '', tableState: null };
  var stockChartView = null;
  var AUTO_CHECK_MS = 60000;

  TA.services.configure({ mode: 'http', apiBase: '/api' });
  TA.services.register('market.snapshot', function (p, context) {
    return context.http('market/snapshot', { timeout: 60000 });
  });
  TA.services.register('market.kline', function (p, context) {
    return context.http('market/kline?code=' + encodeURIComponent(p.code) + '&period=' + encodeURIComponent(p.period));
  });

  function ensure(force) {
    if (state.promise) return state.promise;
    if (!force && state.snapshot && Date.now() - state.loadedAt < 180000) return Promise.resolve(state.snapshot);
    state.promise = TA.services.call('market.snapshot').then(function (snapshot) {
      if (!snapshot || !Array.isArray(snapshot.stocks) || !snapshot.stocks.length) throw new Error('股票列表不完整');
      state.snapshot = snapshot;
      state.loadedAt = Date.now();
      state.error = '';
      return snapshot;
    }).catch(function (error) {
      state.error = error.message || '行情接口暂不可用';
      throw error;
    }).finally(function () { state.promise = null; });
    return state.promise;
  }

  function snapshotVersion(snapshot) {
    return [snapshot.retrievedAt, snapshot.source, !!snapshot.stale, snapshot.refreshError || ''].join('|');
  }

  function marketRoute() {
    var route = TA.router.routePath();
    return route === '/market/dashboard' || route === '/market/watchlist' ||
      route === '/market/heatmap' || /^\/stock\/\d{6}$/.test(route);
  }

  function reloadMarketView() {
    var route = TA.router.routePath();
    var main = TA.$('#main');
    var scroll = main ? main.scrollTop : 0;
    if (route === '/market/dashboard' && main) {
      var searchInput = main.querySelector('#liveSearch');
      var table = main.querySelector('#liveUniverse');
      if (searchInput) dashboardView.query = searchInput.value;
      if (table && table.__t) dashboardView.tableState = table.__t;
    }
    TA.router.reload();
    setTimeout(function () {
      if (main && TA.router.routePath() === route) main.scrollTop = scroll;
    }, 100);
  }

  function pollMarket(force) {
    if (!force && (document.hidden || !marketRoute() || !state.snapshot)) return Promise.resolve();
    if (state.pollPromise || state.promise) return state.pollPromise || state.promise;
    var previous = state.snapshot && snapshotVersion(state.snapshot);
    state.pollPromise = TA.services.call('market.snapshot').then(function (snapshot) {
      if (!snapshot || !Array.isArray(snapshot.stocks) || !snapshot.stocks.length) throw new Error('股票列表不完整');
      state.snapshot = snapshot;
      state.loadedAt = Date.now();
      state.error = '';
      if (force || snapshotVersion(snapshot) !== previous) reloadMarketView();
      return snapshot;
    }).catch(function (error) {
      if (state.snapshot) {
        var changed = !state.snapshot.stale;
        state.snapshot = Object.assign({}, state.snapshot, {
          stale: true, refreshError: error.message || '自动刷新失败'
        });
        if (force || changed) reloadMarketView();
        return state.snapshot;
      }
      state.error = error.message || '行情接口暂不可用';
      if (force) reloadMarketView();
      throw error;
    }).finally(function () { state.pollPromise = null; });
    return state.pollPromise;
  }

  global.setInterval(function () { pollMarket(false); }, AUTO_CHECK_MS);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) pollMarket(false);
  });

  function rerenderWhenReady(root, route) {
    ensure().then(function () {
      if (root.isConnected && TA.router.routePath() === route) TA.router.reload();
    }).catch(function () {
      if (root.isConnected && TA.router.routePath() === route) TA.router.reload();
    });
  }

  function timeLabel(snapshot) {
    if (!snapshot) return '';
    var date = new Date(snapshot.retrievedAt);
    var time = isNaN(date.getTime()) ? '未知' : date.toLocaleString('zh-CN', { hour12: false });
    return '来源：' + TA.esc(snapshot.source) + ' · 抓取：' + time +
      (snapshot.stale ? ' · 旧快照，刷新失败' : '') + ' · 行情源未提供逐条交易时间，延迟未知';
  }

  function loadingPage(title, route) {
    return {
      html: '<div class="page-head"><div class="ph-left"><div class="page-title">' + title + '</div>' +
        '<div class="page-sub">正在读取沪深京 A 股行情…</div></div></div>' +
        '<div class="card"><div class="card-body">请稍候，首次加载需分页核对完整股票列表。</div></div>',
      mount: function (root) { rerenderWhenReady(root, route); }
    };
  }

  function unavailablePage(title) {
    return {
      html: '<div class="page-head"><div class="ph-left"><div class="page-title">' + title + '</div></div></div>' +
        '<div class="notice danger"><span class="n-icon">' + TA.icon('alert') + '</span><div><b>真实行情暂不可用</b><br>' +
        TA.esc(state.error || '无法连接本地行情服务。请运行 python main.py（或 python3 -m backend.server）后打开 http://127.0.0.1:8765/') +
        '<br>页面不会改用模拟行情。</div></div>' +
        '<button class="btn btn-default mt16" id="retryMarket">重试</button>',
      mount: function (root) {
        root.querySelector('#retryMarket').onclick = function () {
          state.error = '';
          ensure(true).then(function () { TA.router.reload(); }).catch(function () { TA.router.reload(); });
        };
      }
    };
  }

  function row(s, i) {
    return '<a class="live-market-row" href="#/stock/' + TA.esc(s.code) + '" data-code="' + TA.esc(s.code) + '">' +
      '<span class="live-row-index">' + String(i + 1).padStart(2, '0') + '</span>' +
      '<span class="live-row-security"><strong>' + TA.esc(s.name) + '</strong><small>' + TA.esc(s.code) + ' · ' + TA.esc(s.exchange) + '</small></span>' +
      '<span class="live-row-price">' + price(s.price) + '</span>' +
      '<span class="live-row-change ' + (s.pct === null ? '' : fmt.dir(s.pct)) + '">' + percent(s.pct) + '</span></a>';
  }

  function price(value) { return value === null || value === undefined ? '—' : fmt.num(value); }
  function percent(value) { return value === null || value === undefined ? '—' : fmt.pct(value); }
  function money(value) { return value === null || value === undefined ? '—' : fmt.money(value); }
  function priced(snapshot) { return snapshot.stocks.filter(function (s) { return s.price !== null; }); }
  function stockOf(code) {
    return state.snapshot && state.snapshot.stocks.find(function (s) { return s.code === code; });
  }
  function search(keyword, limit) {
    if (!state.snapshot) return [];
    var q = String(keyword || '').trim().toLowerCase();
    if (!q) return [];
    var exact = [], other = [];
    state.snapshot.stocks.forEach(function (s) {
      if (s.code === q) exact.push(s);
      else if (s.code.indexOf(q) === 0 || s.name.toLowerCase().indexOf(q) >= 0) other.push(s);
    });
    return exact.concat(other).slice(0, limit || 20);
  }

  function stockColumns() {
    return [
      { key: 'code', title: '代码', html: function (s) { return TA.esc(s.code); } },
      { key: 'name', title: '名称', html: function (s) { return TA.esc(s.name); } },
      { key: 'exchange', title: '交易所' },
      { key: 'price', title: '最新价', align: 'right', format: function (s) { return price(s.price); } },
      { key: 'pct', title: '涨跌幅', align: 'right', html: function (s) { return '<span class="' + (s.pct === null ? '' : fmt.dir(s.pct)) + '">' + percent(s.pct) + '</span>'; } },
      { key: 'amount', title: '成交额', align: 'right', format: function (s) { return money(s.amount); } },
      { key: 'quoteStatus', title: '状态' }
    ];
  }

  function bindStockRows(root) {
    TA.on(root, 'click', '[data-code]', function (e, target) {
      e.preventDefault();
      TA.router.go('/stock/' + target.getAttribute('data-code'));
    });
  }

  function renderRank(root, snapshot) {
    var stocks = priced(snapshot).slice();
    var key = ranks.kind;
    stocks.sort(function (a, b) {
      return key === 'amount' ? (b.amount || 0) - (a.amount || 0)
        : key === 'down' ? (a.pct || 0) - (b.pct || 0) : (b.pct || 0) - (a.pct || 0);
    });
    root.querySelector('#liveRank').innerHTML = stocks.slice(0, ranks.expanded ? 10 : 5).map(row).join('');
    root.querySelector('#liveRankCount').textContent = ranks.expanded ? '前十' : '前五';
    root.querySelector('#liveRankMore').textContent = ranks.expanded ? '收起榜单 ↑' : '查看前十 ↓';
  }

  P.dashboard = function () {
    var snapshot = state.snapshot;
    if (!snapshot) return state.error ? unavailablePage('行情看板') : loadingPage('行情看板', TA.router.routePath());
    var summary = snapshot.summary;
    var watch = (TA.store.watchlists()[0] || { items: [] }).items.map(stockOf).filter(Boolean);
    var exchanges = ['上海', '深圳', '北京'].map(function (name) {
      var list = snapshot.stocks.filter(function (s) { return s.exchange === name; });
      return { name: name, total: list.length, priced: list.filter(function (s) { return s.price !== null; }).length };
    });
    var cards = snapshot.indices.map(function (item) {
      return TA.table.stat(item.name, price(item.value), percent(item.pct), fmt.dir(item.pct), '成交额 ' + money(item.amount));
    }).join('');
    while ((cards.match(/class="stat-card"/g) || []).length < 3) {
      cards += TA.table.stat('指数暂缺', '—', '', '', '行情源没有返回指数报价');
    }
    cards += TA.table.stat('A 股涨跌家数', '<span class="up">' + summary.up + '</span> / <span class="down">' + summary.down + '</span>',
      '平盘 ' + summary.flat, '', '有报价 ' + snapshot.quotedStocks + ' / 来源代码 ' + snapshot.recognizedStocks);
    var html = '<div class="page-head"><div class="ph-left"><div class="page-title">行情看板</div>' +
      '<div class="page-sub">沪深京 A 股 · ' + timeLabel(snapshot) + '</div></div>' +
      '<div class="page-actions"><span class="live-auto-indicator' + (snapshot.stale ? ' stale' : '') + '" title="页面可见时每 60 秒检查；后端行情缓存 180 秒，数据源失败时显示旧快照">' +
      '<i aria-hidden="true"></i>自动更新</span><button class="btn btn-default" id="refreshLive">立即检查</button></div></div>' +
      '<div class="notice mb16"><span class="n-icon">' + TA.icon('info') + '</span><div>' +
      '本次来源返回 ' + snapshot.reportedEntries + ' 条记录，识别出 ' + snapshot.recognizedStocks + ' 个沪深京 A 股代码；' +
      snapshot.quotedStocks + ' 只有效报价，' + snapshot.unquotedStocks + ' 只暂无报价。' +
      (snapshot.missingEntries ? '<b> 行情源按价格排序，抓取过程中有 ' + snapshot.missingEntries +
        ' 条记录因排序变动未取到，本页不包含这些股票。</b>' : '') +
      '这是行情源记录数，尚未与交易所上市名录逐项核验。' +
      (snapshot.stale ? '<b> 当前显示旧快照。</b>' : '') + '</div></div>' +
      '<div class="stat-grid live-index-grid">' + cards + '</div>' +
      '<div class="live-overview-grid mt16">' +
      '<section class="live-panel live-breadth-panel" aria-labelledby="liveBreadthTitle">' +
      '<div class="live-panel-heading"><div><span class="live-eyebrow">MARKET / 01</span><h2 id="liveBreadthTitle">市场温度</h2></div>' +
      '<span class="live-panel-caption">有报价股票的涨跌分布</span></div>' +
      '<div class="live-breadth-stats"><div><span>上涨</span><strong class="up">' + summary.up + '</strong></div>' +
      '<div><span>平盘</span><strong>' + summary.flat + '</strong></div>' +
      '<div><span>下跌</span><strong class="down">' + summary.down + '</strong></div></div>' +
      '<div class="live-breadth-track" role="img" aria-label="上涨 ' + summary.up + '，平盘 ' + summary.flat + '，下跌 ' + summary.down + '">' +
      '<i class="live-up" style="width:' + (summary.up / snapshot.quotedStocks * 100 || 0) + '%"></i>' +
      '<i class="live-flat" style="width:' + (summary.flat / snapshot.quotedStocks * 100 || 0) + '%"></i>' +
      '<i class="live-down" style="width:' + (summary.down / snapshot.quotedStocks * 100 || 0) + '%"></i></div>' +
      '<div class="live-breadth-foot"><span>上涨</span><span>平盘</span><span>下跌</span></div></section>' +
      '<section class="live-panel live-exchange-panel" aria-labelledby="liveExchangeTitle">' +
      '<div class="live-panel-heading"><div><span class="live-eyebrow">COVERAGE / 02</span><h2 id="liveExchangeTitle">交易所覆盖</h2></div>' +
      '<span class="live-panel-caption">沪 · 深 · 京</span></div><div class="live-exchange-grid">' +
      exchanges.map(function (x, i) { return '<div class="live-exchange-item"><span class="live-exchange-mark">' + ['SH', 'SZ', 'BJ'][i] + '</span>' +
        '<strong>' + x.total + '</strong><span>' + x.name + ' · 报价 ' + x.priced + '</span></div>'; }).join('') +
      '</div></section></div>' +
      '<div class="live-lists-grid mt16">' +
      '<section class="live-panel live-list-panel" aria-labelledby="liveWatchTitle"><div class="live-panel-heading">' +
      '<div><span class="live-eyebrow">WATCHLIST / 03</span><h2 id="liveWatchTitle">我的自选</h2></div>' +
      '<a class="live-panel-link" href="#/market/watchlist">管理自选 <span aria-hidden="true">↗</span></a></div>' +
      '<div class="live-list-head"><span>股票</span><span>最新价</span><span>涨跌幅</span></div>' +
      '<div class="live-market-list">' + (watch.length ? watch.slice(0, 5).map(row).join('') : '<div class="tbl-empty">自选暂无有效股票</div>') + '</div>' +
      '<a class="live-list-foot" href="#/market/watchlist">查看完整自选清单 <span aria-hidden="true">→</span></a></section>' +
      '<section class="live-panel live-list-panel" aria-labelledby="liveRankTitle"><div class="live-panel-heading">' +
      '<div><span class="live-eyebrow">MOVERS / 04</span><h2 id="liveRankTitle">市场榜单 <small id="liveRankCount">前五</small></h2></div>' +
      '<div class="live-rank-tabs" id="liveRankTabs">' +
      [['up', '涨幅'], ['down', '跌幅'], ['amount', '成交额']].map(function (x) { return '<button data-kind="' + x[0] + '" class="' + (ranks.kind === x[0] ? 'active' : '') + '" aria-pressed="' + (ranks.kind === x[0]) + '">' + x[1] + '</button>'; }).join('') +
      '</div></div><div class="live-list-head"><span>股票</span><span>最新价</span><span>涨跌幅</span></div>' +
      '<div class="live-market-list" id="liveRank"></div><button class="live-list-foot" id="liveRankMore" type="button"></button></section></div>' +
      '<section class="table-wrap mt16 live-universe-panel"><div class="table-bar"><div class="tb-left"><b>沪深京 A 股完整来源列表</b></div>' +
      '<div class="tb-right"><input class="input" id="liveSearch" placeholder="搜索代码或名称" aria-label="搜索 A 股"></div></div>' +
      '<div id="liveUniverse"></div></section>';
    return { html: html, mount: function (root) {
      bindStockRows(root);
      renderRank(root, snapshot);
      root.querySelector('#liveSearch').value = dashboardView.query;
      if (dashboardView.tableState) root.querySelector('#liveUniverse').__t = dashboardView.tableState;
      root.querySelectorAll('#liveRankTabs button').forEach(function (button) {
        button.onclick = function () {
          ranks.kind = button.getAttribute('data-kind');
          root.querySelectorAll('#liveRankTabs button').forEach(function (b) {
            b.classList.toggle('active', b === button);
            b.setAttribute('aria-pressed', b === button ? 'true' : 'false');
          });
          renderRank(root, snapshot);
        };
      });
      root.querySelector('#liveRankMore').onclick = function () {
        ranks.expanded = !ranks.expanded;
        renderRank(root, snapshot);
      };
      var universe = root.querySelector('#liveUniverse');
      function syncUniverseSort() { dashboardView.tableState = universe.__t; }
      function drawUniverse() {
        var keyword = root.querySelector('#liveSearch').value.trim().toLowerCase();
        var rows = keyword ? snapshot.stocks.filter(function (s) {
          return s.code.indexOf(keyword) >= 0 || s.name.toLowerCase().indexOf(keyword) >= 0;
        }) : snapshot.stocks;
        var widths = Array(7).fill((100 / 7) + '%');
        var columns = stockColumns().map(function (col, index) {
          col.width = widths[index];
          col.sortable = ['price', 'pct', 'amount'].indexOf(col.key) >= 0;
          return col;
        });
        TA.table.render(root.querySelector('#liveUniverse'), { rows: rows, rowKey: 'code', pageSize: 50, sortArrows: true,
          columns: columns, onSort: syncUniverseSort, onRowClick: function (s) { TA.router.go('/stock/' + s.code); } });
        syncUniverseSort();
      }
      root.querySelector('#liveSearch').oninput = function () {
        dashboardView.query = this.value;
        if (universe.__t) universe.__t.page = 1;
        drawUniverse();
      };
      root.querySelector('#refreshLive').onclick = function () {
        pollMarket(true);
      };
      drawUniverse();
    } };
  };

  P.watchlist = function () {
    var snapshot = state.snapshot;
    if (!snapshot) return state.error ? unavailablePage('自选清单') : loadingPage('自选清单', '/market/watchlist');
    var lists = TA.store.watchlists();
    var activeId = P.watchlist.activeId || (lists[0] && lists[0].id);
    var active = lists.find(function (l) { return l.id === activeId; }) || lists[0];
    if (!active) active = { id: '', name: '自选', items: [] };
    var html = '<div class="page-head"><div class="ph-left"><div class="page-title">自选清单</div><div class="page-sub">' + timeLabel(snapshot) + '</div></div></div>' +
      '<div class="wl-tabs mb12" id="liveWatchTabs">' + lists.map(function (list) {
        return '<button class="wl-tab ' + (list.id === active.id ? 'active' : '') + '" data-list="' + TA.esc(list.id) + '">' + TA.esc(list.name) + '<span class="cnt">' + list.items.length + '</span></button>';
      }).join('') + '</div>' +
      '<div class="card mb16"><div class="card-body"><div class="row gap8"><input class="input" id="addLiveInput" placeholder="搜索沪深京 A 股代码或名称" style="max-width:380px"><button class="btn btn-primary" id="addLiveStock">加入当前清单</button></div>' +
      '<div class="text-xs muted mt8" id="liveSearchHint">请输入完整代码或名称；仅可添加行情源识别到的股票。</div></div></div>' +
      '<div class="table-wrap"><div id="liveWatchTable"></div></div>';
    return { html: html, mount: function (root) {
      var table = root.querySelector('#liveWatchTable');
      function draw() {
        var list = TA.store.watchlists().find(function (l) { return l.id === active.id; }) || active;
        var rows = list.items.map(function (code) { return stockOf(code); }).filter(Boolean);
        TA.table.render(table, { rows: rows, rowKey: 'code', pageSize: 50,
          columns: stockColumns().concat([{ key: 'action', title: '', sortable: false, html: function (s) {
            return '<button class="btn btn-ghost btn-sm" data-remove="' + s.code + '">移出</button>';
          } }]), onRowClick: function (s) { TA.router.go('/stock/' + s.code); } });
      }
      root.querySelectorAll('[data-list]').forEach(function (button) {
        button.onclick = function () { P.watchlist.activeId = button.getAttribute('data-list'); TA.router.reload(); };
      });
      root.querySelector('#addLiveInput').oninput = function () {
        var found = search(this.value, 1)[0];
        root.querySelector('#liveSearchHint').textContent = found ? found.code + ' · ' + found.name + ' · ' + found.exchange : '未找到匹配的股票';
      };
      root.querySelector('#addLiveStock').onclick = function () {
        var found = search(root.querySelector('#addLiveInput').value, 1)[0];
        if (!found) { TA.ui.toast({ title: '请先输入有效 A 股代码或名称', type: 'error' }); return; }
        TA.store.update('watchlists', function (all) {
          all.forEach(function (list) { if (list.id === active.id && list.items.indexOf(found.code) < 0) list.items.push(found.code); });
          return all;
        });
        TA.shell.refreshSidebarBadges();
        TA.router.reload();
      };
      TA.on(root, 'click', '[data-remove]', function (e, button) {
        var code = button.getAttribute('data-remove');
        TA.store.update('watchlists', function (all) {
          all.forEach(function (list) { if (list.id === active.id) list.items = list.items.filter(function (item) { return item !== code; }); });
          return all;
        });
        TA.shell.refreshSidebarBadges(); draw();
      });
      draw();
    } };
  };

  P.stock = function (params) {
    var code = params.code;
    var savedChart = stockChartView && stockChartView.code === code ? stockChartView : null;
    var snapshot = state.snapshot;
    if (!snapshot) return state.error ? unavailablePage('个股详情') : loadingPage('个股详情', '/stock/' + code);
    var stock = stockOf(code);
    if (!stock) return { html: '<div class="notice danger">行情源中未找到 ' + TA.esc(code) + '。可在行情看板搜索沪深京 A 股。</div>' };
    var pct = stock.pct;
    var html = '<div class="crumbs"><a href="#/market/dashboard">行情</a><span class="sep">/</span>' + TA.esc(stock.name) + '</div>' +
      '<div class="page-head"><div class="ph-left"><div class="page-title">' + TA.esc(stock.name) + ' <span class="text-sm muted">' + stock.code + ' · ' + stock.exchange + '</span></div>' +
      '<div class="page-sub">' + timeLabel(snapshot) + '</div></div><div class="page-actions"><button class="btn btn-default" id="liveAddWatch">加入自选</button></div></div>' +
      '<div class="row gap16 mb16"><span class="' + (pct === null ? '' : fmt.dir(pct)) + '" style="font-size:34px;font-weight:700">' + price(stock.price) + '</span>' +
      '<span class="' + (pct === null ? '' : fmt.dir(pct)) + '">' + percent(pct) + ' · ' + price(stock.change) + '</span>' +
      '<span class="muted">' + stock.quoteStatus + '</span></div>' +
      '<div class="quote-grid mb16">' + [
        ['今开', price(stock.open)], ['最高', price(stock.high)], ['最低', price(stock.low)],
        ['昨收', price(stock.prev)], ['成交额', money(stock.amount)], ['成交量', stock.volumeHands === null ? '—' : fmt.num(stock.volumeHands) + ' 手'],
        ['换手率', stock.turnover === null ? '—' : stock.turnover + '%'], ['总市值', money(stock.mktcap)],
        ['动态 PE / PB', price(stock.pe) + ' / ' + price(stock.pb)]
      ].map(function (x) { return '<div class="q"><div class="k">' + x[0] + '</div><div class="v">' + x[1] + '</div></div>'; }).join('') + '</div>' +
      '<div class="card"><div class="card-head"><div class="chart-toolbar" style="margin:0"><div class="segmented" id="livePeriods">' +
      [['day', '日'], ['week', '周'], ['month', '月'], ['minute', '分钟']].map(function (x) {
        return '<button data-period="' + x[0] + '" class="' + (x[0] === (savedChart ? savedChart.period : 'day') ? 'active' : '') + '">' + x[1] + '</button>';
      }).join('') + '</div><span class="spacer"></span>' +
      '<button class="btn btn-default btn-sm" id="liveZoomOut" aria-label="缩小 K 线">−</button>' +
      '<button class="btn btn-default btn-sm" id="liveZoomIn" aria-label="放大 K 线">+</button>' +
      '<button class="btn btn-ghost btn-sm" id="liveKReset">重置</button></div></div>' +
      '<div class="card-body"><div class="text-xs muted mb8" id="liveKMeta">正在读取真实 K 线…</div>' +
      '<div id="liveKBox" style="height:360px"></div><div class="text-xs muted mt8">拖动看历史；滚轮或按钮缩放。分钟线由来源提供近期数据。</div></div></div>' +
      '<div class="notice mt16"><span class="n-icon">' + TA.icon('info') + '</span><div>本页只展示已接入的行情字段。资金流、财报、公告和研报尚未接入真实数据，不展示模拟数值。</div></div>';
    return { html: html, mount: function (root) {
      var chart = { period: savedChart ? savedChart.period : 'day', bars: [], size: 120, end: 0, request: 0, meta: null };
      root.querySelector('#liveAddWatch').onclick = function () {
        TA.store.update('watchlists', function (lists) {
          if (lists[0] && lists[0].items.indexOf(code) < 0) lists[0].items.push(code);
          return lists;
        });
        TA.shell.refreshSidebarBadges(); TA.ui.toast({ title: '已加入自选', type: 'success' });
      };
      function draw() {
        if (!chart.bars.length) return;
        var start = chart.end - chart.size;
        var visible = chart.bars.slice(start, chart.end);
        root.querySelector('#liveKMeta').textContent = chart.meta.source + ' · ' + chart.meta.adjustment + ' · ' +
          visible[0].d + ' — ' + visible[visible.length - 1].d + ' · ' + visible.length + ' 根 · 成交量单位：手';
        TA.charts.kline(root.querySelector('#liveKBox'), { data: visible, height: 360, volume: true,
          previousClose: start ? chart.bars[start - 1].c : null,
          onPan: function (bars) {
            var end = TA.clamp(chart.end + bars, chart.size, chart.bars.length);
            if (end !== chart.end) { chart.end = end; draw(); }
          },
          onZoom: function (direction, fraction) {
            var size = TA.clamp(Math.round(chart.size * (direction > 0 ? 0.8 : 1.25)), 16, chart.bars.length);
            if (size === chart.size) return;
            fraction = fraction === undefined ? 0.5 : fraction;
            var anchor = chart.end - chart.size + chart.size * fraction;
            chart.size = size;
            chart.end = TA.clamp(Math.round(anchor + size * (1 - fraction)), size, chart.bars.length);
            draw();
          } });
        stockChartView = { code: code, period: chart.period, size: chart.size,
          tail: chart.bars.length - chart.end };
      }
      function load(period, restore) {
        chart.period = period; chart.bars = []; chart.request++;
        var requestId = chart.request;
        root.querySelector('#liveKMeta').textContent = '正在读取 ' + ({ day: '日', week: '周', month: '月', minute: '分钟' }[period]) + ' K 线…';
        root.querySelector('#liveKBox').innerHTML = '';
        root.querySelectorAll('#livePeriods button').forEach(function (button) {
          button.classList.toggle('active', button.getAttribute('data-period') === period);
        });
        TA.services.call('market.kline', { code: code, period: period }).then(function (result) {
          if (!root.isConnected || requestId !== chart.request) return;
          chart.meta = result; chart.bars = result.bars; chart.end = chart.bars.length;
          chart.size = Math.min(period === 'day' ? 120 : period === 'minute' ? 100 : 80, chart.end);
          if (restore && restore.period === period) {
            chart.size = TA.clamp(restore.size, 1, chart.bars.length);
            chart.end = TA.clamp(chart.bars.length - restore.tail, chart.size, chart.bars.length);
          }
          draw();
        }).catch(function (error) {
          if (!root.isConnected || requestId !== chart.request) return;
          root.querySelector('#liveKMeta').textContent = '真实 K 线不可用：' + (error.message || '来源失败');
          root.querySelector('#liveKBox').innerHTML = '<div class="tbl-empty">没有可显示的真实 K 线</div>';
        });
      }
      root.querySelectorAll('#livePeriods button').forEach(function (button) {
        button.onclick = function () { load(button.getAttribute('data-period')); };
      });
      root.querySelector('#liveZoomIn').onclick = function () { if (chart.bars.length) {
        var callback = root.querySelector('#liveKBox').__klineOptions.onZoom; callback(1, 1);
      } };
      root.querySelector('#liveZoomOut').onclick = function () { if (chart.bars.length) {
        var callback = root.querySelector('#liveKBox').__klineOptions.onZoom; callback(-1, 1);
      } };
      root.querySelector('#liveKReset').onclick = function () {
        if (!chart.bars.length) return;
        chart.end = chart.bars.length;
        chart.size = Math.min(chart.period === 'day' ? 120 : chart.period === 'minute' ? 100 : 80, chart.end);
        draw();
      };
      load(chart.period, savedChart);
    } };
  };

  P.heatmap = function () {
    var snapshot = state.snapshot;
    if (!snapshot) return state.error ? unavailablePage('市场分布') : loadingPage('市场分布', '/market/heatmap');
    var html = '<div class="page-head"><div class="ph-left"><div class="page-title">市场分布</div><div class="page-sub">按交易所分组的真实行情 · 行业分类源尚未接入 · ' + timeLabel(snapshot) + '</div></div></div>' +
      '<div class="stat-grid g3">' + ['上海', '深圳', '北京'].map(function (name) {
        var list = snapshot.stocks.filter(function (s) { return s.exchange === name; });
        var available = list.filter(function (s) { return s.price !== null; });
        return TA.table.stat(name, list.length + ' 只', '有报价 ' + available.length + ' 只', '', '上涨 ' + available.filter(function (s) { return s.pct > 0; }).length + ' 只');
      }).join('') + '</div><div class="notice mt16"><span class="n-icon">' + TA.icon('info') + '</span><div>行业板块热力图需要真实行业成分数据；当前不使用模拟行业涨跌。</div></div>';
    return { html: html };
  };

  TA.marketLive = { ensure: ensure, snapshot: function () { return state.snapshot; }, stock: stockOf, search: search };
})(window);
