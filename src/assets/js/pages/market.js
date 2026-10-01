/* ==========================================================
   pages/market.js — 行情看板 / 自选清单 / 个股详情 / 板块热力图 / 行情预警
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA, fmt = TA.fmt;
  var P = TA.pages = TA.pages || {};

  /* ---------------- 公共小工具 ---------------- */
  function head(title, sub, actions) {
    return '<div class="page-head"><div class="ph-left">' +
      '<div class="page-title">' + title + '</div>' +
      '<div class="page-sub">' + sub + '</div>' +
      '</div><div class="page-actions">' + (actions || '') + '</div></div>';
  }
  function delayChip() {
    return '<span class="delay-chip"><i class="live-dot"></i>数据延迟约 3 秒</span>';
  }
  function stockLink(code, name) {
    return '<a href="#/stock/' + code + '" class="bold">' + TA.esc(name) + '</a>';
  }
  function sparkOf(code, up) {
    var vals = TA.mock.series(TA.hash('sp' + code), 20, { start: 100, drift: up ? .004 : -.004, vol: .02 });
    return TA.charts.spark(vals, up ? 'var(--up)' : 'var(--down)', 64, 20);
  }
  function pctCell(v) {
    return '<span class="' + fmt.dir(v) + '">' + fmt.pct(v) + '</span>';
  }

  /* ---------------- 指标计算 ---------------- */
  function MA(data, n) {
    return data.map(function (_, i) {
      if (i < n - 1) return null;
      var s = 0; for (var j = 0; j < n; j++) s += data[i - j].c;
      return +(s / n).toFixed(3);
    });
  }
  function EMA(arr, n) {
    var k = 2 / (n + 1), out = [], prev = arr[0];
    arr.forEach(function (v, i) { prev = i === 0 ? v : v * k + prev * (1 - k); out.push(prev); });
    return out;
  }
  function MACD(data) {
    var closes = data.map(function (d) { return d.c; });
    var e12 = EMA(closes, 12), e26 = EMA(closes, 26);
    var dif = e12.map(function (v, i) { return v - e26[i]; });
    var dea = EMA(dif, 9);
    var macd = dif.map(function (v, i) { return (v - dea[i]) * 2; });
    return { dif: dif, dea: dea, macd: macd };
  }
  function RSI(data, n) {
    n = n || 14;
    var out = [null], up = 0, dn = 0;
    for (var i = 1; i < data.length; i++) {
      var ch = data[i].c - data[i - 1].c;
      var g = Math.max(ch, 0), l = Math.max(-ch, 0);
      if (i <= n) { up = (up * (i - 1) + g) / i; dn = (dn * (i - 1) + l) / i; }
      else { up = (up * (n - 1) + g) / n; dn = (dn * (n - 1) + l) / n; }
      out.push(dn === 0 ? 100 : +(100 - 100 / (1 + up / dn)).toFixed(2));
    }
    return out;
  }
  function KDJ(data, n) {
    n = n || 9;
    var k = 50, d = 50, out = [];
    data.forEach(function (x, i) {
      if (i < n - 1) { out.push(null); return; }
      var hh = -Infinity, ll = Infinity;
      for (var j = 0; j < n; j++) { hh = Math.max(hh, data[i - j].h); ll = Math.min(ll, data[i - j].l); }
      var rsv = (hh === ll) ? 50 : (x.c - ll) / (hh - ll) * 100;
      k = (2 * k + rsv) / 3; d = (2 * d + k) / 3;
      out.push({ k: +k.toFixed(2), d: +d.toFixed(2), j: +(3 * k - 2 * d).toFixed(2) });
    });
    return out;
  }
  function BOLL(data, n, m) {
    n = n || 20; m = m || 2;
    var mid = MA(data, n), up = [], low = [];
    data.forEach(function (_, i) {
      if (i < n - 1) { up.push(null); low.push(null); return; }
      var s = 0; for (var j = 0; j < n; j++) s += data[i - j].c;
      var mean = s / n, v = 0;
      for (var q = 0; q < n; q++) v += Math.pow(data[i - q].c - mean, 2);
      var sd = Math.sqrt(v / n);
      up.push(+(mean + m * sd).toFixed(3)); low.push(+(mean - m * sd).toFixed(3));
    });
    return { mid: mid, up: up, low: low };
  }

  /* ==========================================================
     1. 行情看板
     ========================================================== */
  var boardState = { market: 'A', rank: 'up' };

  P.dashboard = function () {
    var m = boardState.market;
    var idx = TA.mock.indices(m);
    var sum = TA.mock.marketSummary(m);
    var sectors = TA.mock.sectors();
    var wl = TA.store.watchlists()[0].items.map(function (c) { return TA.mock.stock(c); });
    var hot = TA.mock.stocks().slice().sort(function (a, b) { return b.amount - a.amount; }).slice(0, 10);
    var ups = TA.mock.stocks().slice().sort(function (a, b) { return b.pct - a.pct; }).slice(0, 10);
    var downs = TA.mock.stocks().slice().sort(function (a, b) { return a.pct - b.pct; }).slice(0, 10);

    var mLabel = m === 'A' ? 'A股' : (m === 'HK' ? '港股' : '美股');

    var html = head(
      '行情看板',
      '<span class="market-switch" id="mktSwitch">' +
        ['A', 'HK', 'US'].map(function (k) {
          return '<button data-m="' + k + '" class="' + (m === k ? 'active' : '') + '">' +
            ({ A: 'A股', HK: '港股', US: '美股' }[k]) + '</button>';
        }).join('') +
      '</span>' + delayChip() + '<span>今日 ' + fmt.date(new Date()) + '</span>',
      '<button class="btn btn-default" id="goScreener">' + TA.icon('filter') + '去选股</button>' +
      '<button class="btn btn-primary" id="goBacktest">' + TA.icon('barChart') + '新建回测</button>'
    );

    html += '<div class="stat-grid">' +
      idx.slice(0, 3).map(function (it) {
        return TA.table.stat(it.name, fmt.num(it.value), (it.pct >= 0 ? '▲ ' : '▼ ') + fmt.pct(it.pct) + '　' + fmt.sign(it.change),
          fmt.dir(it.pct), '成交额 ' + fmt.money(it.amount));
      }).join('') +
      TA.table.stat('涨跌家数',
        '<span class="up">' + sum.up + '</span> / <span class="down">' + sum.down + '</span>',
        '涨停 ' + sum.limitUp + ' · 跌停 ' + sum.limitDown, '', '两市成交额 ' + fmt.money(sum.amount)) +
      '</div>';

    html += '<div class="board-grid mt16">' +
      // 左：涨跌分布 + 板块排行
      '<div class="col gap12-1" style="gap:16px">' +
        '<div class="card">' +
          '<div class="card-head"><span class="ct">市场温度</span><span class="ch-hint">上涨 / 平盘 / 下跌家数</span></div>' +
          '<div class="card-body">' +
            '<div class="breadth-bar">' +
              '<i class="up" style="width:' + (sum.up / (sum.up + sum.down + sum.flat) * 100) + '%"></i>' +
              '<i class="flat" style="width:' + (sum.flat / (sum.up + sum.down + sum.flat) * 100) + '%"></i>' +
              '<i class="down" style="width:' + (sum.down / (sum.up + sum.down + sum.flat) * 100) + '%"></i>' +
            '</div>' +
            '<div class="row between text-xs muted"><span class="up">上涨 ' + sum.up + '</span>' +
              '<span class="flat">平盘 ' + sum.flat + '</span><span class="down">下跌 ' + sum.down + '</span></div>' +
            '<div class="mt16" id="idxChart" style="height:180px"></div>' +
          '</div>' +
        '</div>' +

        '<div class="card">' +
          '<div class="card-head"><span class="ct">板块涨跌排行</span>' +
            '<span class="spacer"></span><a class="btn btn-ghost btn-sm" href="#/market/heatmap">查看热力图' + TA.icon('chevronRight') + '</a></div>' +
          '<div class="card-body flush">' +
            '<div class="mini-list">' +
              sectors.slice(0, 8).map(function (s, i) {
                return '<div class="mini-row" data-sec="' + TA.esc(s.name) + '">' +
                  '<span class="rk ' + (i < 3 ? 'top' : '') + '">' + (i + 1) + '</span>' +
                  '<span><span class="nm">' + TA.esc(s.name) + '</span>' +
                    '<span class="cd">' + TA.esc(s.leader.name) + ' ' + fmt.pct(s.leader.pct) + '</span></span>' +
                  '<span class="pv">' + sparkOf(s.name, s.pct >= 0) + '</span>' +
                  '<span class="pc ' + fmt.dir(s.pct) + '">' + fmt.pct(s.pct) + '</span></div>';
              }).join('') +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +

      // 右：自选 + 榜单
      '<div class="col" style="gap:16px">' +
        '<div class="card">' +
          '<div class="card-head"><span class="ct">我的自选</span>' +
            '<span class="spacer"></span><a class="btn btn-ghost btn-sm" href="#/market/watchlist">管理</a></div>' +
          '<div class="card-body flush"><div class="mini-list">' +
            wl.slice(0, 6).map(function (s) {
              return '<div class="mini-row" data-code="' + s.code + '">' +
                '<span class="rk"></span>' +
                '<span><span class="nm">' + TA.esc(s.name) + '</span><span class="cd">' + s.code + '</span></span>' +
                '<span class="pv ' + fmt.dir(s.pct) + '">' + fmt.num(s.price) + '</span>' +
                '<span class="pc ' + fmt.dir(s.pct) + '">' + fmt.pct(s.pct) + '</span></div>';
            }).join('') +
          '</div></div>' +
        '</div>' +

        '<div class="card">' +
          '<div class="card-head">' +
            '<div class="rank-tabs" id="rankTabs">' +
              '<button data-r="up" class="' + (boardState.rank === 'up' ? 'active' : '') + '">涨幅榜</button>' +
              '<button data-r="down" class="' + (boardState.rank === 'down' ? 'active' : '') + '">跌幅榜</button>' +
              '<button data-r="amount" class="' + (boardState.rank === 'amount' ? 'active' : '') + '">成交额</button>' +
            '</div>' +
          '</div>' +
          '<div class="card-body flush"><div class="mini-list" id="rankList">' +
            rankList(boardState.rank, ups, downs, hot) +
          '</div></div>' +
        '</div>' +
      '</div>' +
    '</div>';

    html += '<div class="notice mt16"><span class="n-icon">' + TA.icon('info') + '</span>' +
      '<div>本产品所有数据来自免费公开行情源，<b>仅用于演示</b>，界面标注的延迟为真实情况；所有内容<b>不构成投资建议</b>。</div></div>';

    return {
      html: html,
      mount: function (root) {
        // 市场切换
        TA.on(root, 'click', '#mktSwitch button', function (e, t) {
          boardState.market = t.getAttribute('data-m');
          TA.router.reload();
        });
        TA.on(root, 'click', '#rankTabs button', function (e, t) {
          boardState.rank = t.getAttribute('data-r');
          root.querySelectorAll('#rankTabs button').forEach(function (b) {
            b.classList.toggle('active', b === t);
          });
          var ups = TA.mock.stocks().slice().sort(function (a, b) { return b.pct - a.pct; }).slice(0, 10);
          var downs = TA.mock.stocks().slice().sort(function (a, b) { return a.pct - b.pct; }).slice(0, 10);
          var hot = TA.mock.stocks().slice().sort(function (a, b) { return b.amount - a.amount; }).slice(0, 10);
          root.querySelector('#rankList').innerHTML = rankList(boardState.rank, ups, downs, hot);
        });
        TA.on(root, 'click', '.mini-row[data-code]', function (e, t) { TA.router.go('/stock/' + t.getAttribute('data-code')); });
        TA.on(root, 'click', '.mini-row[data-sec]', function (e, t) { TA.router.go('/market/heatmap?s=' + encodeURIComponent(t.getAttribute('data-sec'))); });
        var gs = TA.$('#goScreener'); if (gs) gs.onclick = function () { TA.router.go('/screener'); };
        var gb = TA.$('#goBacktest'); if (gb) gb.onclick = function () { TA.router.go('/backtest/new'); };

        var labels = TA.mock.labels(90);
        TA.charts.line(root.querySelector('#idxChart'), {
          series: [
            { name: idx[0].name, data: TA.mock.series(11, 90, { start: idx[0].value * .92, drift: .0008, vol: .008 }), color: 'var(--up)', area: true },
            { name: '沪深300', data: TA.mock.series(12, 90, { start: idx[0].value * .92, drift: .0004, vol: .007 }), color: 'var(--brand)', dash: true }
          ],
          labels: labels, height: 180, formatY: function (v) { return v.toFixed(0); }
        });
      }
    };
  };

  function rankList(kind, ups, downs, hot) {
    var list = kind === 'up' ? ups : (kind === 'down' ? downs : hot);
    return list.map(function (s, i) {
      return '<div class="mini-row" data-code="' + s.code + '">' +
        '<span class="rk ' + (i < 3 ? 'top' : '') + '">' + (i + 1) + '</span>' +
        '<span><span class="nm">' + TA.esc(s.name) + '</span><span class="cd">' + s.code + '</span></span>' +
        '<span class="pv muted">' + (kind === 'amount' ? fmt.money(s.amount) : fmt.num(s.price)) + '</span>' +
        '<span class="pc ' + fmt.dir(s.pct) + '">' + (kind === 'amount' ? fmt.money(s.amount, 'yuan') : fmt.pct(s.pct)) + '</span></div>';
    }).join('');
  }

  /* ==========================================================
     2. 自选清单
     ========================================================== */
  var wlState = { active: null };

  P.watchlist = function () {
    var lists = TA.store.watchlists();
    if (!wlState.active) wlState.active = lists[0].id;
    var cur = lists.filter(function (l) { return l.id === wlState.active; })[0] || lists[0];
    var rows = cur.items.map(function (c) { return TA.mock.stock(c); });

    var html = head('自选清单',
      '共 ' + lists.length + ' 个清单 · 当前「' + TA.esc(cur.name) + '」' + (cur.items.length ? ' · ' + cur.items.length + ' 只' : ''),
      '<button class="btn btn-default" id="batchImport">' + TA.icon('upload') + '批量导入</button>' +
      '<button class="btn btn-primary" id="addStock">' + TA.icon('plus') + '添加股票</button>');

    html += '<div class="wl-tabs mb12" id="wlTabs">' +
      lists.map(function (l) {
        return '<div class="wl-tab ' + (l.id === wlState.active ? 'active' : '') + '" data-wl="' + l.id + '">' +
          TA.esc(l.name) + '<span class="cnt">' + l.items.length + '</span></div>';
      }).join('') +
      '<div class="wl-tab add" id="newList">' + TA.icon('plus') + '新建清单</div>' +
      (cur.removable ? '<div class="wl-tab" id="delList" style="margin-left:auto;color:var(--up)">' + TA.icon('trash') + '删除</div>' : '<div class="wl-tab" style="margin-left:auto;opacity:.5;cursor:not-allowed">默认清单不可删除</div>') +
      '</div>';

    html += '<div class="table-wrap"><div class="table-bar">' +
      '<div class="tb-left"><span class="text-sm muted">拖拽行可调整顺序 · 点击行进入个股详情</span></div>' +
      '<div class="tb-right"><button class="btn btn-default btn-sm" id="exportWl">' + TA.icon('download') + '导出</button></div>' +
      '</div><div id="wlTable"></div></div>';

    return {
      html: html,
      mount: function (root) {
        function renderTable() {
          var list = TA.store.watchlists().filter(function (l) { return l.id === wlState.active; })[0];
          var rs = list.items.map(function (c) { return TA.mock.stock(c); });
          TA.table.render(root.querySelector('#wlTable'), {
            rowKey: 'code', rows: rs, pageSize: 20,
            columns: [
              { key: 'name', title: '', width: '30px', html: function () { return '<span class="drag-handle">' + TA.icon('drag', 'sm') + '</span>'; } },
              {
                key: 'name', title: '名称 / 代码', html: function (r) {
                  return '<div class="cell-name"><span class="nm">' + TA.esc(r.name) + '</span><span class="cd">' + r.code + '</span></div>';
                }
              },
              { key: 'price', title: '最新价', align: 'right', format: function (r) { return fmt.num(r.price); }, tdClass: function (r) { return fmt.dir(r.pct); } },
              { key: 'pct', title: '涨跌幅', align: 'right', html: function (r) { return pctCell(r.pct); } },
              { key: 'amount', title: '成交额', align: 'right', format: function (r) { return fmt.money(r.amount); } },
              { key: 'turnover', title: '换手率', align: 'right', format: function (r) { return r.turnover + '%'; } },
              {
                key: 'score', title: '走势', html: function (r) { return sparkOf(r.code, r.pct >= 0); }
              },
              {
                key: 'act', title: '', align: 'right', html: function (r) {
                  return '<div class="row-actions">' +
                    '<button class="btn btn-ghost btn-sm btn-icon" data-act="alert" data-code="' + r.code + '" title="设置预警">' + TA.svg('bell') + '</button>' +
                    '<button class="btn btn-ghost btn-sm btn-icon" data-act="del" data-code="' + r.code + '" title="移出">' + TA.svg('x') + '</button></div>';
                }
              }
            ],
            onRowClick: function (r) { TA.router.go('/stock/' + r.code); },
            empty: { title: '这个清单还是空的', desc: '用右上角「添加股票」把关注的标的加进来，支持批量粘贴代码。', action: '' }
          });
          enableDrag();
        }

        function enableDrag() {
          var tb = root.querySelector('#wlTable tbody');
          if (!tb) return;
          var src = null;
          tb.querySelectorAll('tr').forEach(function (tr) {
            tr.draggable = true;
            tr.classList.add('drag-row');
            tr.addEventListener('dragstart', function () { src = tr; tr.classList.add('dragging'); });
            tr.addEventListener('dragend', function () { tr.classList.remove('dragging'); });
            tr.addEventListener('dragover', function (e) { e.preventDefault(); });
            tr.addEventListener('drop', function (e) {
              e.preventDefault();
              if (!src || src === tr) return;
              var list = TA.store.watchlists().filter(function (l) { return l.id === wlState.active; })[0];
              var from = list.items[src.rowIndex - 1], to = list.items[tr.rowIndex - 1];
              var fi = list.items.indexOf(from);
              list.items.splice(fi, 1);
              list.items.splice(list.items.indexOf(to), 0, from);
              TA.store.saveWatchlists(TA.store.watchlists().map(function (l) { return l.id === list.id ? list : l; }));
              renderTable();
            });
          });
        }

        TA.on(root, 'click', '#wlTabs .wl-tab[data-wl]', function (e, t) {
          wlState.active = t.getAttribute('data-wl');
          TA.router.reload();
        });

        TA.on(root, 'click', '#newList', function () {
          TA.ui.prompt({ title: '新建清单', label: '清单名称', placeholder: '例如：打新观察' }).then(function (name) {
            if (!name) return;
            var lists = TA.store.watchlists();
            lists.push({ id: TA.uid('wl'), name: name, items: [], removable: true });
            TA.store.saveWatchlists(lists);
            wlState.active = lists[lists.length - 1].id;
            TA.shell.refreshSidebarBadges();
            TA.router.reload();
            TA.ui.toast({ title: '已创建清单「' + name + '」', type: 'success' });
          });
        });

        TA.on(root, 'click', '#delList', function () {
          TA.ui.confirm({ title: '删除清单', danger: true, okText: '删除', message: '确定删除「' + TA.esc(cur.name) + '」？清单内的标的会一并移除。' })
            .then(function (ok) {
              if (!ok) return;
              TA.store.saveWatchlists(TA.store.watchlists().filter(function (l) { return l.id !== cur.id; }));
              wlState.active = null;
              TA.shell.refreshSidebarBadges();
              TA.router.reload();
            });
        });

        TA.on(root, 'click', '#addStock', function () { addStockModal(wlState.active, renderTable); });
        TA.on(root, 'click', '#batchImport', function () { batchImportModal(wlState.active, renderTable); });
        TA.on(root, 'click', '#exportWl', function () {
          var list = TA.store.watchlists().filter(function (l) { return l.id === wlState.active; })[0];
          var rs = list.items.map(function (c) { return TA.mock.stock(c); });
          TA.table.exportCsv(rs, [
            { title: '代码', key: 'code' }, { title: '名称', key: 'name' }, { title: '最新价', key: 'price' },
            { title: '涨跌幅', csv: function (r) { return r.pct + '%'; } }, { title: '成交额', csv: function (r) { return fmt.money(r.amount); } }
          ], '自选-' + list.name);
        });
        TA.on(root, 'click', '[data-act]', function (e, t) {
          var code = t.getAttribute('data-code'), act = t.getAttribute('data-act');
          if (act === 'del') {
            TA.store.update('watchlists', function (lists) {
              lists.forEach(function (l) { if (l.id === wlState.active) l.items = l.items.filter(function (c) { return c !== code; }); });
              return lists;
            });
            TA.shell.refreshSidebarBadges();
            renderTable();
            TA.ui.toast({ title: '已移出清单', type: 'success' });
          } else if (act === 'alert') {
            alertModal(code);
          }
        });

        renderTable();
      }
    };
  };

  function addStockModal(listId, cb) {
    TA.ui.modal({
      title: '添加股票到自选', size: 'sm',
      body:
        '<div class="field"><div class="field-label">搜索</div>' +
          '<input class="input" id="asInput" placeholder="输入代码 / 名称，例如 600519 或 茅台"></div>' +
        '<div id="asResult" class="col" style="gap:6px;max-height:260px;overflow:auto"></div>',
      foot: '<button class="btn btn-default" onclick="TA.ui.close()">取消</button>',
      onMount: function (node, close) {
        var input = node.querySelector('#asInput'), box = node.querySelector('#asResult');
        function render() {
          var kw = input.value.trim();
          var list = TA.mock.search(kw).slice(0, 8);
          box.innerHTML = list.length ? list.map(function (s) {
            return '<div class="check-row" data-code="' + s.code + '">' +
              '<span><b>' + TA.esc(s.name) + '</b> <span class="muted-2">' + s.code + '</span></span>' +
              '<span class="spacer"></span>' +
              '<button class="btn btn-soft btn-sm" data-add="' + s.code + '">添加</button></div>';
          }).join('') : (kw ? '<div class="tbl-empty">没有找到「' + TA.esc(kw) + '」</div>' : '<div class="tbl-empty text-xs">输入关键词开始搜索</div>');
        }
        input.addEventListener('input', render);
        box.addEventListener('click', function (e) {
          var b = e.target.closest('[data-add]');
          if (!b) return;
          var code = b.getAttribute('data-add');
          TA.store.update('watchlists', function (lists) {
            lists.forEach(function (l) {
              if (l.id === listId && l.items.indexOf(code) < 0) l.items.push(code);
            });
            return lists;
          });
          TA.shell.refreshSidebarBadges();
          var s = TA.mock.stock(code);
          TA.ui.toast({ title: '已添加 ' + s.name, type: 'success' });
          close(); if (cb) cb();
        });
        setTimeout(function () { input.focus(); }, 20);
      }
    });
  }

  function batchImportModal(listId, cb) {
    TA.ui.modal({
      title: '批量导入', size: 'sm',
      body: '<div class="field"><div class="field-label">粘贴股票代码</div>' +
        '<textarea class="textarea" id="biText" placeholder="支持逗号、空格、换行分隔，例如：&#10;600519, 300750 000858&#10;601318"></textarea>' +
        '<div class="field-hint">系统会自动识别代码；已存在的会自动去重。</div></div>' +
        '<div id="biPreview" class="text-xs muted"></div>',
      foot: '<button class="btn btn-default" onclick="TA.ui.close()">取消</button>' +
        '<button class="btn btn-primary" id="biOk">导入</button>',
      onMount: function (node, close) {
        var ta = node.querySelector('#biText'), pv = node.querySelector('#biPreview');
        function parse() {
          var codes = (ta.value.match(/\d{5,6}|[A-Z]{1,5}/g) || []);
          return codes.filter(function (v, i, a) { return a.indexOf(v) === i; });
        }
        ta.addEventListener('input', function () { pv.textContent = '识别到 ' + parse().length + ' 个代码'; });
        node.querySelector('#biOk').addEventListener('click', function () {
          var codes = parse();
          if (!codes.length) { TA.ui.toast({ title: '没有识别到有效代码', type: 'error' }); return; }
          TA.store.update('watchlists', function (lists) {
            lists.forEach(function (l) {
              if (l.id === listId) codes.forEach(function (c) { if (l.items.indexOf(c) < 0) l.items.push(c); });
            });
            return lists;
          });
          TA.shell.refreshSidebarBadges();
          TA.ui.toast({ title: '已导入 ' + codes.length + ' 只股票', type: 'success' });
          close(); if (cb) cb();
        });
      }
    });
  }

  /* ==========================================================
     3. 个股详情
     ========================================================== */
  var chartState = { period: '日', inds: { ma: true, boll: false, vol: true, macd: false, rsi: false, kdj: false } };

  P.stock = function (params) {
    var code = params.code;
    var s = TA.mock.stock(code);
    var inWl = TA.store.watchlists().some(function (l) { return l.items.indexOf(code) >= 0; });
    var fin = TA.mock.financials(code);
    var ff = TA.mock.fundFlow(code);
    var cons = TA.mock.consensus(code);
    var anns = TA.mock.announcements(code);
    var rps = TA.mock.stockReports(code).slice(0, 5);

    var dir = fmt.dir(s.pct);
    var html =
      '<div class="crumbs"><a href="#/market/dashboard">行情</a><span class="sep">/</span>' +
        '<a href="#/market/watchlist">自选</a><span class="sep">/</span><span>' + TA.esc(s.name) + '</span></div>' +
      '<div class="stock-head">' +
        '<div>' +
          '<div class="row gap8"><span class="h1">' + TA.esc(s.name) + '</span>' +
            '<span class="muted mono">' + s.code + '</span>' +
            '<span class="tag gray">' + TA.esc(s.industry) + '</span>' +
            (s.market !== 'A' ? '<span class="tag outline">' + (s.market === 'HK' ? '港股' : '美股') + '</span>' : '') +
          '</div>' +
          '<div class="stock-price mt8">' +
            '<span class="p ' + dir + '">' + fmt.num(s.price) + '</span>' +
            '<span class="c ' + dir + '">' + fmt.sign(s.change) + '</span>' +
            '<span class="pc ' + dir + '">' + fmt.pct(s.pct) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="spacer"></div>' +
        '<div class="row gap8" style="align-self:flex-end">' +
          '<button class="btn ' + (inWl ? 'btn-soft' : 'btn-default') + '" id="wlBtn">' + TA.icon(inWl ? 'check' : 'star') + (inWl ? '已自选' : '加自选') + '</button>' +
          '<button class="btn btn-default" id="alertBtn">' + TA.icon('bell') + '设预警</button>' +
          '<button class="btn btn-primary" id="btBtn">' + TA.icon('barChart') + '用策略回测</button>' +
        '</div>' +
      '</div>';

    html += '<div class="quote-grid mb16">' +
      [['今开', fmt.num(s.open)], ['最高', fmt.num(s.high)], ['最低', fmt.num(s.low)],
       ['换手率', s.turnover + '%'], ['市值', fmt.money(s.mktcap)], ['PE / PB', s.pe + ' / ' + s.pb]]
      .map(function (q) { return '<div class="q"><div class="k">' + q[0] + '</div><div class="v">' + q[1] + '</div></div>'; }).join('') +
      '</div>';

    // K 线
    html += '<div class="card mb16">' +
      '<div class="card-head">' +
        '<div class="chart-toolbar" style="margin:0">' +
          '<div class="segmented" id="periodSeg">' +
            ['日', '周', '月', '分钟'].map(function (p) {
              return '<button class="' + (chartState.period === p ? 'active' : '') + '" data-p="' + p + '">' + p + '</button>';
            }).join('') + '</div>' +
          '<span class="sep"></span>' +
          '<div class="ind-toggles" id="indToggles">' +
            [['ma', 'MA'], ['boll', '布林'], ['vol', '成交量'], ['macd', 'MACD'], ['rsi', 'RSI'], ['kdj', 'KDJ']].map(function (i) {
              return '<button class="chip ' + (chartState.inds[i[0]] ? 'active' : '') + '" data-ind="' + i[0] + '">' + i[1] + '</button>';
            }).join('') +
          '</div>' +
          '<span class="spacer"></span>' +
          '<button class="btn btn-default btn-sm" id="klineZoomOut" type="button" aria-label="缩小K线" title="缩小">−</button>' +
          '<button class="btn btn-default btn-sm" id="klineZoomIn" type="button" aria-label="放大K线" title="放大">+</button>' +
          '<button class="btn btn-ghost btn-sm" id="klineReset" type="button" title="回到最新日期并恢复默认缩放">重置</button>' +
        '</div>' +
      '</div>' +
      '<div class="card-body">' +
        '<div class="text-xs muted mb8" id="klineRange" aria-live="polite"></div>' +
        '<div id="klineBox" style="height:340px"></div>' +
        '<div class="text-xs muted mt8">按住图表左右拖动查看历史；滚轮或右上角按钮缩放</div>' +
        '<div id="indBox" style="display:none;margin-top:8px"></div>' +
      '</div></div>';

    // 标签页：资金流 / 财务 / 研报 / 公告
    html += '<div class="card">' +
      '<div class="tabs" id="stockTabs" style="margin:0;padding:0 14px;border-bottom:1px solid var(--border)">' +
        '<div class="tab active" data-t="flow">资金流</div>' +
        '<div class="tab" data-t="fin">财务速览</div>' +
        '<div class="tab" data-t="cons">一致预期</div>' +
        '<div class="tab" data-t="report">相关研报</div>' +
        '<div class="tab" data-t="news">新闻公告</div>' +
      '</div>' +
      '<div class="card-body" id="stockTabBody"></div>' +
      '</div>';

    var panes = {
      flow:
        '<div class="split split-2-1">' +
          '<div>' +
            '<div class="text-sm bold mb8">今日资金流向（元）</div>' +
            [['主力净流入', ff.main], ['超大单', ff.superLarge], ['大单', ff.large], ['中单', ff.medium], ['小单', ff.small]]
              .map(function (r) {
                var v = r[1], pos = v >= 0;
                var w = Math.min(50, Math.abs(v) / 8e8 * 50);
                return '<div class="flow-row"><span class="muted">' + r[0] + '</span>' +
                  '<span class="flow-bar"><i style="' + (pos ? 'left:50%' : 'right:50%') + ';width:' + w + '%;background:' + (pos ? 'var(--up)' : 'var(--down)') + '"></i></span>' +
                  '<span class="right ' + (pos ? 'up' : 'down') + '">' + fmt.money(v, 'yuan') + '</span></div>';
              }).join('') +
            '<div class="mt12 text-xs muted">北向资金：' + fmt.money(ff.north, 'yuan') + '</div>' +
          '</div>' +
          '<div><div class="text-sm bold mb8">近 20 日主力净额走势</div>' +
            '<div id="flowChart" style="height:170px"></div></div>' +
        '</div>',
      fin:
        '<div class="text-sm bold mb8">营收与净利润（近 6 期）</div>' +
        '<div class="fin-bars mb16">' +
          [['营业收入', fin.revenue], ['净利润', fin.profit]].map(function (g) {
            var mx = Math.max.apply(null, g[1]);
            return '<div class="fin-bar"><div class="fb-label">' + g[0] + '</div><div class="fb-track">' +
              g[1].map(function (v) { return '<i style="height:' + (v / mx * 100) + '%" title="' + fmt.money(v) + '"></i>'; }).join('') +
              '</div><div class="text-xs muted mt8">' + fmt.money(g[1][g[1].length - 1]) + '</div></div>';
          }).join('') +
        '</div>' +
        '<div class="split split-2-1">' +
          '<div><div class="text-sm bold mb8">ROE / 毛利率 趋势</div><div id="roeChart" style="height:160px"></div></div>' +
          '<div class="kv-list">' +
            '<div class="kv"><span class="k">ROE</span><span class="v bold">' + fin.roe[fin.roe.length - 1] + '%</span></div>' +
            '<div class="kv"><span class="k">毛利率</span><span class="v bold">' + fin.gross[fin.gross.length - 1] + '%</span></div>' +
            '<div class="kv"><span class="k">PE</span><span class="v bold">' + fin.pe + '</span></div>' +
            '<div class="kv"><span class="k">PB</span><span class="v bold">' + fin.pb + '</span></div>' +
            '<div class="kv"><span class="k">股息率</span><span class="v bold">' + fin.dividend + '%</span></div>' +
            '<div class="kv"><span class="k">总市值</span><span class="v bold">' + fmt.money(fin.mktcap) + '</span></div>' +
          '</div>' +
        '</div>',
      cons:
        '<div class="split split-1-2">' +
          '<div><div class="text-sm bold mb8">评级分布</div><div id="rateChart" style="height:180px"></div></div>' +
          '<div>' +
            '<div class="metric-inline mb16">' +
              '<div class="mi"><div class="k">覆盖机构</div><div class="v">' + cons.cover + ' 家</div></div>' +
              '<div class="mi"><div class="k">平均目标价</div><div class="v">' + fmt.num(cons.target) + '</div></div>' +
              '<div class="mi"><div class="k">较现价</div><div class="v ' + fmt.dir(cons.target / s.price - 1) + '">' + fmt.pct((cons.target / s.price - 1) * 100) + '</div></div>' +
            '</div>' +
            '<div class="text-sm bold mb8">EPS 预测</div>' +
            '<div class="row gap16">' + cons.years.map(function (y, i) {
              return '<div class="mi"><div class="k">' + y + '</div><div class="v">' + cons.eps[i] + '</div></div>';
            }).join('') + '</div>' +
            '<div class="notice mt16"><span class="n-icon">' + TA.icon('info') + '</span><div>一致预期来自卖方研报口径，仅代表机构观点，<b>不构成投资建议</b>。</div></div>' +
          '</div>' +
        '</div>',
      report:
        rps.map(function (r) {
          return '<div class="row between" style="padding:12px 0;border-bottom:1px solid var(--border)">' +
            '<div style="flex:1;min-width:0">' +
              '<div class="bold text-sm ellipsis">' + TA.esc(r.title) + '</div>' +
              '<div class="text-xs muted mt4">' + r.org + ' · ' + r.author + ' · ' + r.date + ' · ' + r.pages + ' 页</div>' +
            '</div>' +
            '<div class="row gap8" style="margin-left:12px">' +
              '<span class="tag ' + (r.rating === '买入' ? 'red' : (r.rating === '增持' ? 'warn' : 'gray')) + '">' + r.rating + '</span>' +
            '</div></div>';
        }).join('') +
        '<div class="mt12"><a class="btn btn-ghost btn-sm" href="#/research">查看全部研报' + TA.icon('chevronRight') + '</a></div>',
      news:
        '<div class="tl-news">' + anns.map(function (a) {
          return '<div class="n ' + (a.type === 'important' ? 'important' : '') + '">' +
            '<span class="dot"></span><div style="flex:1"><div class="t">' + TA.esc(a.title) + '</div>' +
            '<div class="m">' + a.date + (a.type === 'important' ? ' · 重要' : '') + '</div></div></div>';
        }).join('') + '</div>'
    };

    return {
      html: html,
      mount: function (root) {
        TA.store.pushRecent({ id: s.code, name: s.name });
        var defaultBars = { '日': 120, '周': 80, '月': 36, '分钟': 80 };
        var views = {}, fullData = {};

        function seriesFor(period) {
          if (!fullData[period]) fullData[period] = TA.mock.kline(code, 10000, period);
          return fullData[period];
        }
        function viewFor(period) {
          if (!views[period]) {
            var total = seriesFor(period).length;
            views[period] = { size: Math.min(defaultBars[period], total), end: total };
          }
          return views[period];
        }
        function panK(bars) {
          var period = chartState.period, view = viewFor(period), total = seriesFor(period).length;
          var end = TA.clamp(view.end + bars, view.size, total);
          if (end !== view.end) { view.end = end; drawK(); }
        }
        function zoomK(direction, fraction) {
          var period = chartState.period, view = viewFor(period), total = seriesFor(period).length;
          var size = TA.clamp(Math.round(view.size * (direction > 0 ? .8 : 1.25)), 16, total);
          if (size === view.size) return;
          fraction = fraction === undefined ? .5 : fraction;
          var anchor = view.end - view.size + view.size * fraction;
          view.size = size;
          view.end = TA.clamp(Math.round(anchor + size * (1 - fraction)), size, total);
          drawK();
        }

        function drawK() {
          var all = seriesFor(chartState.period), view = viewFor(chartState.period);
          var start = view.end - view.size;
          var data = all.slice(start, view.end);
          root.querySelector('#klineRange').textContent = '演示数据 · ' + data[0].d + ' — ' + data[data.length - 1].d + ' · ' + data.length + ' 根' +
            (chartState.period === '分钟' ? '分钟' : chartState.period) + '线';
          var overlays = [];
          if (chartState.inds.ma) {
            overlays.push({ values: MA(all, 5).slice(start, view.end), color: '#F2B137' });
            overlays.push({ values: MA(all, 10).slice(start, view.end), color: '#3978EB' });
            overlays.push({ values: MA(all, 20).slice(start, view.end), color: '#7B61FF' });
          }
          if (chartState.inds.boll) {
            var boll = BOLL(all, 20, 2);
            overlays.push({ values: boll.up.slice(start, view.end), color: '#D96BB0', dash: true });
            overlays.push({ values: boll.mid.slice(start, view.end), color: '#00A6A7' });
            overlays.push({ values: boll.low.slice(start, view.end), color: '#D96BB0', dash: true });
          }
          TA.charts.kline(root.querySelector('#klineBox'), {
            data: data, height: 340, volume: chartState.inds.vol, overlays: overlays,
            previousClose: start ? all[start - 1].c : null, onPan: panK, onZoom: zoomK
          });

          var indBox = root.querySelector('#indBox');
          indBox.innerHTML = '';
          var indCount = (chartState.inds.macd ? 1 : 0) + (chartState.inds.rsi ? 1 : 0) + (chartState.inds.kdj ? 1 : 0);
          indBox.style.display = indCount ? 'block' : 'none';
          if (chartState.inds.macd) {
            var mc = MACD(all);
            indBox.innerHTML += '<div class="text-xs muted mb4">MACD（12,26,9）</div><div class="ib-macd" style="height:96px;margin-bottom:16px"></div>';
            TA.charts.line(indBox.querySelector('.ib-macd'), {
              height: 96,
              series: [
                { name: 'DIF', data: mc.dif.slice(start, view.end), color: '#3978EB' },
                { name: 'DEA', data: mc.dea.slice(start, view.end), color: '#F2B137' },
                { name: 'MACD', data: mc.macd.slice(start, view.end), color: 'var(--up)' }
              ],
              labels: data.map(function (d) { return d.label || d.d; }), yZero: true
            });
          }
          if (chartState.inds.rsi) {
            var rs = RSI(all, 14);
            indBox.innerHTML += '<div class="text-xs muted mb4">RSI（14）</div><div class="ib-rsi" style="height:96px;margin-bottom:16px"></div>';
            TA.charts.line(indBox.querySelector('.ib-rsi'), {
              height: 96, series: [{ name: 'RSI', data: rs.slice(start, view.end), color: '#7B61FF' }],
              labels: data.map(function (d) { return d.label || d.d; }),
              baseline: 70
            });
          }
          if (chartState.inds.kdj) {
            var kd = KDJ(all, 9).slice(start, view.end);
            indBox.innerHTML += '<div class="text-xs muted mb4">KDJ（9,3,3）</div><div class="ib-kdj" style="height:96px"></div>';
            TA.charts.line(indBox.querySelector('.ib-kdj'), {
              height: 96,
              series: [
                { name: 'K', data: kd.map(function (x) { return x && x.k; }), color: '#3978EB' },
                { name: 'D', data: kd.map(function (x) { return x && x.d; }), color: '#F2B137' },
                { name: 'J', data: kd.map(function (x) { return x && x.j; }), color: '#D96BB0' }
              ],
              labels: data.map(function (d) { return d.label || d.d; })
            });
          }
        }

        function drawTab(key) {
          var body = root.querySelector('#stockTabBody');
          body.innerHTML = panes[key] || '';
          if (key === 'flow') {
            TA.charts.bars(root.querySelector('#flowChart'), {
              values: ff.series5.map(function (v) { return +(v / 1e6).toFixed(1); }),
              labels: TA.mock.labels(20).filter(function (_, i) { return i % 4 === 0; }),
              height: 170,
              colors: ff.series5.map(function (v) { return v >= 0 ? 'var(--up)' : 'var(--down)'; }),
              formatY: function (v) { return v.toFixed(0) + 'M'; }
            });
          }
          if (key === 'fin') {
            TA.charts.line(root.querySelector('#roeChart'), {
              height: 160,
              series: [
                { name: 'ROE', data: fin.roe, color: 'var(--brand)' },
                { name: '毛利率', data: fin.gross, color: '#F2B137' }
              ],
              labels: fin.periods, formatY: function (v) { return v.toFixed(0) + '%'; }
            });
          }
          if (key === 'cons') {
            TA.charts.donut(root.querySelector('#rateChart'), {
              height: 180,
              items: cons.ratings.map(function (r, i) {
                return { name: r.name, value: r.n, color: ['#E34D59', '#F2B137', '#8A919C', '#2BA471'][i] };
              }),
              center: { value: cons.cover, label: '家机构覆盖' }
            });
          }
          if (key === 'report') {
            TA.on(body, 'click', '[data-sum]', function (e, t) {
              var id = t.getAttribute('data-sum');
              var r = TA.mock.stockReports(code).filter(function (x) { return x.id === id; })[0];
              if (!r) return;
              TA.ui.modal({
                title: 'AI 研报速读', size: 'lg',
                sub: r.org + ' · ' + r.date + ' · ' + TA.esc(r.title),
                body: TA.ui.pending({
                  title: 'AI 摘要能力待接入',
                  desc: '接入后将自动给出：核心观点 / 目标价 / 评级 / 关键假设 / 风险提示。当前版本保留入口与展示框架。',
                  action: '<div class="mt16">' +
                    '<div class="notice info" style="text-align:left"><span class="n-icon">' + TA.icon('fileText') + '</span>' +
                    '<div><b>研报原文摘要（静态示例）</b><br>' + TA.esc(r.summary) +
                    '<br>关键假设：' + r.assumptions.map(TA.esc).join('；') +
                    '<br>风险提示：' + r.risks.map(TA.esc).join('；') + '</div></div></div>'
                }),
                foot: '<button class="btn btn-default" onclick="TA.ui.close()">关闭</button>' +
                  '<a class="btn btn-primary" href="#/research">去研报中心</a>'
              });
            });
          }
        }

        drawK();
        drawTab('flow');

        TA.on(root, 'click', '#periodSeg button', function (e, t) {
          chartState.period = t.getAttribute('data-p');
          root.querySelectorAll('#periodSeg button').forEach(function (b) { b.classList.toggle('active', b === t); });
          drawK();
        });
        root.querySelector('#klineZoomIn').addEventListener('click', function () { zoomK(1); });
        root.querySelector('#klineZoomOut').addEventListener('click', function () { zoomK(-1); });
        root.querySelector('#klineReset').addEventListener('click', function () {
          var total = seriesFor(chartState.period).length;
          views[chartState.period] = { size: Math.min(defaultBars[chartState.period], total), end: total };
          drawK();
        });
        TA.on(root, 'click', '#indToggles button', function (e, t) {
          var k = t.getAttribute('data-ind');
          chartState.inds[k] = !chartState.inds[k];
          t.classList.toggle('active', chartState.inds[k]);
          drawK();
        });
        TA.on(root, 'click', '#stockTabs .tab', function (e, t) {
          root.querySelectorAll('#stockTabs .tab').forEach(function (x) { x.classList.toggle('active', x === t); });
          drawTab(t.getAttribute('data-t'));
        });

        var wb = root.querySelector('#wlBtn');
        wb.addEventListener('click', function () {
          var has = TA.store.watchlists().some(function (l) { return l.items.indexOf(code) >= 0; });
          TA.store.update('watchlists', function (lists) {
            lists.forEach(function (l) {
              if (has) l.items = l.items.filter(function (c) { return c !== code; });
              else if (l.id === 'wl_watch' && l.items.indexOf(code) < 0) l.items.push(code);
            });
            return lists;
          });
          TA.shell.refreshSidebarBadges();
          TA.router.reload();
          TA.ui.toast({ title: has ? '已取消自选' : '已加入自选', type: 'success' });
        });
        root.querySelector('#alertBtn').addEventListener('click', function () { alertModal(code); });
        root.querySelector('#btBtn').addEventListener('click', function () {
          TA.router.go('/backtest/new?stock=' + code);
        });
      }
    };
  };

  /* ==========================================================
     4. 板块热力图
     ========================================================== */
  P.heatmap = function (params) {
    var sectors = TA.mock.sectors();
    var html = head('板块热力图',
      '颜色越红涨幅越大、越绿跌幅越大 · 点击板块查看成分股',
      '<div class="segmented" id="heatSeg">' +
        '<button class="active" data-k="pct">涨跌幅</button>' +
        '<button data-k="inflow">资金流</button></div>');

    html += '<div class="card mb16"><div class="card-body">' +
      '<div id="heatBox" style="height:360px"></div>' +
      '<div class="row between mt12 text-xs muted"><span class="down">-6%</span>' +
        '<span>0</span><span class="up">+6%</span></div>' +
      '</div></div>';

    html += '<div class="card"><div class="card-head"><span class="ct" id="drillTitle">板块列表</span>' +
      '<span class="ch-hint">点击任意板块下钻成分股</span></div>' +
      '<div class="card-body flush"><div id="drillBox"></div></div></div>';

    function drill(name) {
      var sec = TA.mock.sectors().filter(function (x) { return x.name === name; })[0];
      var members = TA.mock.stocks().filter(function (s) { return s.industry === name; });
      if (!members.length) members = TA.mock.stocks().slice(0, 8);
      members = members.slice().sort(function (a, b) { return b.pct - a.pct; });
      var box = TA.$('#drillBox');
      TA.$('#drillTitle').innerHTML = TA.esc(name) + ' <span class="ch-hint">' + members.length + ' 只成分股 · 板块 ' + fmt.pct(sec.pct) + '</span>';
      TA.table.render(box, {
        rowKey: 'code', rows: members, pageSize: 10,
        columns: [
          { key: 'name', title: '名称 / 代码', html: function (r) { return '<div class="cell-name"><span class="nm">' + TA.esc(r.name) + '</span><span class="cd">' + r.code + '</span></div>'; } },
          { key: 'price', title: '最新价', align: 'right', format: function (r) { return fmt.num(r.price); }, tdClass: function (r) { return fmt.dir(r.pct); } },
          { key: 'pct', title: '涨跌幅', align: 'right', html: function (r) { return pctCell(r.pct); } },
          { key: 'amount', title: '成交额', align: 'right', format: function (r) { return fmt.money(r.amount); } },
          { key: 'mainInflow', title: '主力净流入', align: 'right', format: function (r) { return fmt.money(r.mainInflow, 'yuan'); }, tdClass: function (r) { return fmt.dir(r.mainInflow); } },
          { key: 'mktcap', title: '市值', align: 'right', format: function (r) { return fmt.money(r.mktcap); } }
        ],
        onRowClick: function (r) { TA.router.go('/stock/' + r.code); }
      });
    }

    return {
      html: html,
      mount: function (root) {
        function draw(kind) {
          var items = TA.mock.sectors().map(function (s) {
            return { name: s.name, pct: kind === 'inflow' ? +(s.inflow / 1e8).toFixed(2) : s.pct, weight: s.weight };
          });
          TA.charts.heat(root.querySelector('#heatBox'), {
            items: items, height: 360,
            onClick: function (name) { drill(name); }
          });
        }
        draw('pct');
        TA.on(root, 'click', '#heatSeg button', function (e, t) {
          root.querySelectorAll('#heatSeg button').forEach(function (b) { b.classList.toggle('active', b === t); });
          draw(t.getAttribute('data-k'));
        });
        drill(TA.mock.sectors()[0].name);
      }
    };
  };

  /* ==========================================================
     5. 行情预警
     ========================================================== */
  P.alerts = function () {
    var list = TA.store.alerts();
    var html = head('行情预警',
      '共 ' + list.length + ' 条规则 · ' + list.filter(function (a) { return a.status === 'on'; }).length + ' 条生效中',
      '<button class="btn btn-default" id="alertSettings">' + TA.icon('settings') + '通知设置</button>' +
      '<button class="btn btn-primary" id="newAlert">' + TA.icon('plus') + '新建预警</button>');

    html += '<div class="table-wrap"><div id="alertList"></div></div>';

    html += '<div class="notice mt16"><span class="n-icon">' + TA.icon('info') + '</span>' +
      '<div>预警依赖行情源轮询，实际触发可能有 1~3 分钟延迟；微信通道需先在<b>设置 → 通知设置</b>中绑定。</div></div>';

    return {
      html: html,
      mount: function (root) {
        function render() {
          var ls = TA.store.alerts();
          TA.table.render(root.querySelector('#alertList'), {
            rowKey: 'id', rows: ls, pageSize: 10,
            columns: [
              {
                key: 'name', title: '标的', html: function (r) {
                  return '<div class="cell-name"><span class="nm">' + TA.esc(r.name) + '</span><span class="cd">' + r.code + '</span></div>';
                }
              },
              { key: 'type', title: '类型', html: function (r) { return '<span class="tag gray">' + TA.esc(r.type) + '</span>'; } },
              { key: 'cond', title: '触发条件' },
              {
                key: 'channel', title: '通知方式', html: function (r) {
                  return r.channel.map(function (c) { return '<span class="tag outline mr8">' + TA.esc(c) + '</span>'; }).join('');
                }
              },
              { key: 'hit', title: '触发次数', align: 'right' },
              {
                key: 'status', title: '状态', html: function (r) {
                  return '<label class="switch" data-act="toggle" data-id="' + r.id + '">' +
                    '<input type="checkbox"' + (r.status === 'on' ? ' checked' : '') + '><span class="track"></span></label>';
                }
              },
              {
                key: 'act', title: '', align: 'right', html: function (r) {
                  return '<div class="row-actions">' +
                    '<button class="btn btn-ghost btn-sm btn-icon" data-act="edit" data-id="' + r.id + '">' + TA.svg('edit') + '</button>' +
                    '<button class="btn btn-ghost btn-sm btn-icon" data-act="del" data-id="' + r.id + '">' + TA.svg('trash') + '</button></div>';
                }
              }
            ],
            empty: {
              title: '还没有设置任何预警',
              desc: '价格突破、涨跌幅、金叉死叉、成交量异动都能提醒你。',
              action: '<button class="btn btn-primary btn-sm" id="emptyNew">新建预警</button>'
            },
            onMount: function () {
              var eb = root.querySelector('#emptyNew');
              if (eb) eb.addEventListener('click', function () { alertModal(); });
            }
          });
        }
        render();

        TA.on(root, 'click', '#newAlert', function () { alertModal(); });
        TA.on(root, 'click', '#alertSettings', function () { TA.router.go('/settings#notify'); });
        TA.on(root, 'click', '[data-act]', function (e, t) {
          var id = t.getAttribute('data-id'), act = t.getAttribute('data-act');
          if (act === 'toggle') {
            TA.store.update('alerts', function (ls) {
              ls.forEach(function (a) { if (a.id === id) a.status = a.status === 'on' ? 'off' : 'on'; });
              return ls;
            });
            TA.shell.refreshSidebarBadges(); render();
          } else if (act === 'del') {
            TA.ui.confirm({ title: '删除预警', danger: true, okText: '删除', message: '删除后将不再收到该条预警提醒。' }).then(function (ok) {
              if (!ok) return;
              TA.store.update('alerts', function (ls) { return ls.filter(function (a) { return a.id !== id; }); });
              TA.shell.refreshSidebarBadges(); render();
              TA.ui.toast({ title: '已删除', type: 'success' });
            });
          } else if (act === 'edit') {
            var a = TA.store.alerts().filter(function (x) { return x.id === id; })[0];
            alertModal(a.code, a);
          }
        });
      }
    };
  };

  /** 预警编辑弹窗 */
  function alertModal(code, editing) {
    var s = code ? TA.mock.stock(code) : null;
    var TYPES = ['价格突破', '涨跌幅', '金叉死叉', '成交量异动'];
    var CHANNELS = ['站内', '邮件', '微信'];
    var cur = editing || { type: TYPES[0], cond: '', channel: ['站内'] };

    TA.ui.modal({
      title: editing ? '编辑预警' : '新建预警', size: 'sm',
      body:
        '<div class="field"><div class="field-label">标的</div>' +
          '<input class="input" id="alStock" value="' + (s ? TA.esc(s.name + ' ' + s.code) : '') + '" placeholder="输入代码或名称搜索"></div>' +
        '<div class="field"><div class="field-label">预警类型</div>' +
          '<select class="select" id="alType">' + TYPES.map(function (t) {
            return '<option' + (cur.type === t ? ' selected' : '') + '>' + t + '</option>';
          }).join('') + '</select></div>' +
        '<div class="field"><div class="field-label">条件</div>' +
          '<div class="row gap8">' +
            '<select class="select" id="alOp" style="width:88px"><option>&gt;</option><option>&lt;</option></select>' +
            '<input class="input" id="alVal" value="' + TA.esc((cur.cond || '').replace(/[^\d.\-]/g, '')) + '" placeholder="数值">' +
            '<span class="text-sm muted" id="alUnit">元</span>' +
          '</div>' +
          '<div class="field-hint" id="alHint">当价格高于设定值时提醒</div>' +
        '</div>' +
        '<div class="field"><div class="field-label">通知方式</div>' +
          '<div class="row gap12" id="alChannel">' +
            CHANNELS.map(function (c) {
              return '<label class="check"><input type="checkbox" value="' + c + '"' + (cur.channel.indexOf(c) >= 0 ? ' checked' : '') + '>' +
                '<span class="box">' + TA.svg('check') + '</span><span>' + c + '</span></label>';
            }).join('') +
          '</div></div>',
      foot: '<button class="btn btn-default" onclick="TA.ui.close()">取消</button>' +
        '<button class="btn btn-primary" id="alSave">保存</button>',
      onMount: function (node, close) {
        var sel = { code: code || null };
        var inp = node.querySelector('#alStock');
        inp.addEventListener('focus', function () {
          var r = TA.mock.search('').slice(0, 0);
        });
        inp.addEventListener('input', function () {
          var kw = inp.value.trim();
          if (!kw) return;
          var hit = TA.mock.search(kw)[0];
          if (hit) { sel.code = hit.code; }
        });
        node.querySelector('#alType').addEventListener('change', function () {
          var t = this.value;
          node.querySelector('#alUnit').textContent = t === '价格突破' ? '元' : (t === '涨跌幅' ? '%' : (t === '成交量异动' ? '倍' : ''));
          node.querySelector('#alHint').textContent = {
            '价格突破': '当价格高于/低于设定值时提醒',
            '涨跌幅': '当日涨跌幅超过设定幅度时提醒',
            '金叉死叉': '指标出现金叉或死叉时提醒（无需数值）',
            '成交量异动': '量比超过设定倍数时提醒'
          }[t];
        });
        node.querySelector('#alSave').addEventListener('click', function () {
          if (!sel.code) { TA.ui.toast({ title: '请先选择标的', type: 'error' }); return; }
          var st = TA.mock.stock(sel.code);
          var type = node.querySelector('#alType').value;
          var op = node.querySelector('#alOp').value;
          var val = node.querySelector('#alVal').value.trim();
          var chs = Array.prototype.slice.call(node.querySelectorAll('#alChannel input:checked')).map(function (i) { return i.value; });
          if (!chs.length) { TA.ui.toast({ title: '至少选择一种通知方式', type: 'error' }); return; }
          var cond = type === '金叉死叉' ? 'MACD 金叉' : '价格 ' + op + ' ' + val + (type === '涨跌幅' ? '%' : (type === '成交量异动' ? '倍' : ''));
          var list = TA.store.alerts();
          if (editing) {
            list.forEach(function (a) {
              if (a.id === editing.id) { a.code = st.code; a.name = st.name; a.type = type; a.cond = cond; a.channel = chs; }
            });
          } else {
            list.push({
              id: TA.uid('al'), code: st.code, name: st.name, type: type, cond: cond,
              status: 'on', hit: 0, channel: chs, created: fmt.date(new Date())
            });
          }
          TA.store.saveAlerts(list);
          TA.shell.refreshSidebarBadges();
          TA.ui.toast({ title: editing ? '已更新预警' : '预警已创建', type: 'success' });
          close();
          TA.router.reload();
        });
      }
    });
  }

  P.alertModal = alertModal;

})(window);
