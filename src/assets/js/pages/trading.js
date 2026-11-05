/* ==========================================================
   pages/trading.js — 模拟跟踪（账户 / 持仓 / 记录 / 盈亏分析）
   说明：只做模拟盘，所有下单真实写入本地账户（TA.store.account），
        实盘不在本产品范围内；涉及大模型的能力统一由 Agent 投研智能助手提供。
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA, fmt = TA.fmt;
  var P = TA.pages = TA.pages || {};

  /* ---------------- 账户读写与归一化 ---------------- */
  function getAcct() {
    var a = TA.store.account();
    if (!a.orders) a.orders = [];
    if (!a.init) a.init = 1000000;
    return a;
  }
  /** 基于最新行情重算持仓市值 / 盈亏 / 总资产 */
  function normalize(a) {
    var positions = (a.positions || []).map(function (p) {
      var s = TA.mock.stock(p.code);
      var price = s ? s.price : p.cost;
      var pct = s ? s.pct : 0;
      var mv = +(p.shares * price).toFixed(2);
      var pnl = +(p.shares * (price - p.cost)).toFixed(2);
      var pnlPct = +((price / p.cost - 1) * 100).toFixed(2);
      return {
        code: p.code, name: p.name || (s ? s.name : p.code),
        shares: p.shares, cost: p.cost, price: price, pct: pct,
        mv: mv, pnl: pnl, pnlPct: pnlPct, weight: 0
      };
    });
    var mv = positions.reduce(function (x, p) { return x + p.mv; }, 0);
    positions.forEach(function (p) { p.weight = mv ? +((p.mv / mv) * 100).toFixed(1) : 0; });
    var cash = a.cash;
    var total = +(cash + mv).toFixed(2);
    var init = a.init;
    var pnl = +(total - init).toFixed(2);
    var pnlPct = +((total / init - 1) * 100).toFixed(2);
    var dayPnl = +positions.reduce(function (x, p) { return x + p.mv * p.pct / 100; }, 0).toFixed(2);
    a.positions = positions; a.mv = mv; a.total = total;
    a.pnl = pnl; a.pnlPct = pnlPct; a.dayPnl = dayPnl; a.cash = cash;
    if (!a.equity) a.equity = TA.mock.series(2024, 240, { start: init, drift: .0008, vol: .009 });
    if (!a.bench) a.bench = TA.mock.series(2031, 240, { start: init, drift: .0002, vol: .01 });
    if (!a.labels) a.labels = TA.mock.labels(240);
    return a;
  }
  /** 落库前只保留必要字段（shares/cost + cash + orders + 历史曲线） */
  function strip(a) {
    var clean = {
      init: a.init, cash: a.cash,
      positions: a.positions.map(function (p) { return { code: p.code, name: p.name, shares: p.shares, cost: p.cost }; }),
      orders: a.orders || [],
      equity: a.equity, bench: a.bench, labels: a.labels
    };
    return clean;
  }
  function save(a) { TA.store.saveAccount(strip(a)); }

  /** 真实下单：校验 + 更新账户 + 写一条订单 */
  function submitOrder(side, code, name, price, qty) {
    var a = normalize(getAcct());
    price = +price; qty = Math.floor(+qty / 100) * 100;
    if (!(qty > 0)) return { ok: false, msg: '数量需为大于 0 的 100 整数倍' };
    if (!(price > 0)) return { ok: false, msg: '价格无效' };
    var amount = +(qty * price).toFixed(2);
    var fee = +(amount * 0.00025 + (side === 'sell' ? amount * 0.001 : 0)).toFixed(2);
    if (side === 'buy') {
      if (amount + fee > a.cash + 0.0001) {
        return { ok: false, msg: '可用资金不足（差 ' + fmt.money(amount + fee - a.cash) + '）' };
      }
      a.cash = +(a.cash - amount - fee).toFixed(2);
      var pos = null;
      a.positions.forEach(function (p) { if (p.code === code) pos = p; });
      if (pos) {
        var ns = pos.shares + qty;
        pos.cost = +((pos.cost * pos.shares + amount) / ns).toFixed(2);
        pos.shares = ns;
      } else {
        a.positions.push({ code: code, name: name, shares: qty, cost: price });
      }
    } else {
      var cur = null;
      a.positions.forEach(function (p) { if (p.code === code) cur = p; });
      if (!cur) return { ok: false, msg: '未持有该股票，无法卖出' };
      if (qty > cur.shares) return { ok: false, msg: '持股不足，最多可卖 ' + cur.shares + ' 股' };
      a.cash = +(a.cash + amount - fee).toFixed(2);
      cur.shares -= qty;
      if (cur.shares <= 0) a.positions = a.positions.filter(function (p) { return p.code !== code; });
    }
    var order = {
      id: TA.uid('od'), time: fmt.datetime(new Date()), code: code, name: name,
      side: side === 'buy' ? '买入' : '卖出', qty: qty, price: price,
      amount: amount, fee: fee, status: '已成交', from: '手动'
    };
    a.orders = a.orders || [];
    a.orders.unshift(order);
    save(a);
    return { ok: true, order: order };
  }

  /* ---------------- 下单弹窗 ---------------- */
  function orderModal(preset) {
    preset = preset || {};
    var side = preset.side === 'sell' ? 'sell' : 'buy';
    var sel = preset.code ? { code: preset.code, name: TA.mock.stock(preset.code).name } : null;
    var title = preset.mode === 'clear' ? '清仓卖出' : (preset.mode === 'add' ? '加仓买入' : '模拟下单');
    if (preset.mode === 'clear') side = 'sell';
    if (preset.mode === 'add') side = 'buy';

    TA.ui.modal({
      title: title, sub: '模拟盘 · 不产生真实资金变动', size: 'sm',
      body:
        '<div class="field"><div class="field-label">交易方向</div>' +
          '<div class="segmented block" id="odSide">' +
            '<button data-s="buy" class="' + (side === 'buy' ? 'active' : '') + '">买入</button>' +
            '<button data-s="sell" class="' + (side === 'sell' ? 'active' : '') + '">卖出</button>' +
          '</div></div>' +
        '<div class="field"><div class="field-label">标的</div>' +
          '<input class="input" id="odStock" value="' + (sel ? TA.esc(sel.name + ' ' + sel.code) : '') + '" placeholder="输入代码 / 名称 / 拼音搜索"></div>' +
        '<div id="odHint" class="field-hint"></div>' +
        '<div class="row gap12">' +
          '<div class="field" style="flex:1;margin-bottom:0"><div class="field-label">价格（元）</div>' +
            '<input class="input" id="odPrice" type="number" min="0" step="0.01" value="' + (preset.price || '') + '" placeholder="0.00"></div>' +
          '<div class="field" style="flex:1;margin-bottom:0"><div class="field-label">数量（股）</div>' +
            '<input class="input" id="odQty" type="number" min="0" step="100" value="' + (preset.qty || '') + '" placeholder="100 的整数倍"></div>' +
        '</div>' +
        '<div id="odEstimate" class="td-estimate"></div>',
      foot: '<button class="btn btn-default" onclick="TA.ui.close()">取消</button>' +
        '<button class="btn ' + (side === 'buy' ? 'btn-primary' : 'btn-danger') + '" id="odSubmit">确认' + (side === 'buy' ? '买入' : '卖出') + '</button>',
      onMount: function (node, close) {
        var a = normalize(getAcct());
        var cur = sel;
        var priceInput = node.querySelector('#odPrice');
        var qtyInput = node.querySelector('#odQty');
        var hint = node.querySelector('#odHint');
        var est = node.querySelector('#odEstimate');
        var submitBtn = node.querySelector('#odSubmit');
        var sideBtns = node.querySelectorAll('#odSide button');

        function refresh() {
          var s = cur ? TA.mock.stock(cur.code) : null;
          if (s) {
            hint.innerHTML = '现价 <b class="' + fmt.dir(s.pct) + '">' + fmt.num(s.price) + '</b>（' + fmt.pct(s.pct) + '）' +
              (side === 'buy' ? ' · 可用资金 ' + fmt.money(a.cash) : '');
            if (!priceInput.value) priceInput.value = s.price;
          }
          var price = +priceInput.value || 0, qty = Math.floor(+qtyInput.value / 100) * 100;
          if (!qty) { est.innerHTML = ''; return; }
          var amount = +(qty * price).toFixed(2);
          var fee = +(amount * 0.00025 + (side === 'sell' ? amount * 0.001 : 0)).toFixed(2);
          var lines = [
            ['成交额', fmt.money(amount, 'yuan')],
            ['预计手续费', fmt.money(fee, 'yuan')]
          ];
          if (side === 'buy') lines.push(['成交后可用资金', fmt.money(a.cash - amount - fee, 'yuan')]);
          else {
            var p0 = null; a.positions.forEach(function (p) { if (p.code === cur.code) p0 = p; });
            lines.push(['可卖数量', p0 ? p0.shares + ' 股' : '0 股']);
            lines.push(['成交后可用资金', fmt.money(a.cash + amount - fee, 'yuan')]);
          }
          est.innerHTML = lines.map(function (l) {
            return '<div class="td-est-row"><span>' + l[0] + '</span><b class="mono">' + l[1] + '</b></div>';
          }).join('');
        }
        function pick(code) {
          var s = TA.mock.stock(code);
          if (!s) return;
          cur = { code: s.code, name: s.name };
          node.querySelector('#odStock').value = s.name + ' ' + s.code;
          refresh();
        }

        var stockInput = node.querySelector('#odStock');
        stockInput.addEventListener('input', function () {
          var kw = stockInput.value.trim();
          if (!kw) { cur = null; hint.innerHTML = ''; return; }
          var hit = TA.mock.search(kw)[0];
          if (hit) pick(hit.code);
        });
        priceInput.addEventListener('input', refresh);
        qtyInput.addEventListener('input', refresh);

        sideBtns.forEach(function (b) {
          b.addEventListener('click', function () {
            side = b.getAttribute('data-s');
            sideBtns.forEach(function (x) { x.classList.toggle('active', x === b); });
            submitBtn.className = 'btn ' + (side === 'buy' ? 'btn-primary' : 'btn-danger');
            submitBtn.textContent = '确认' + (side === 'buy' ? '买入' : '卖出');
            refresh();
          });
        });

        if (sel) refresh();

        submitBtn.addEventListener('click', function () {
          if (!cur) { TA.ui.toast({ title: '请先选择标的', type: 'error' }); return; }
          TA.ui.busy(submitBtn, true);
          var res = submitOrder(side, cur.code, cur.name, priceInput.value, qtyInput.value);
          TA.ui.busy(submitBtn, false);
          if (!res.ok) { TA.ui.toast({ title: '下单失败', desc: res.msg, type: 'error' }); return; }
          TA.ui.toast({ title: (side === 'buy' ? '买入' : '卖出') + '成功', desc: cur.name + ' ' + res.order.qty + ' 股 · ' + fmt.money(res.order.amount), type: 'success' });
          close();
          TA.router.reload();
        });
      }
    });
  }

  /* ---------------- 小工具 ---------------- */
  function posRow(p) {
    return '<tr>' +
      '<td><div class="cell-name"><span class="nm">' + TA.esc(p.name) + '</span><span class="cd">' + p.code + '</span></div></td>' +
      '<td class="num">' + fmt.num(p.cost) + '</td>' +
      '<td class="num ' + fmt.dir(p.pct) + '">' + fmt.num(p.price) + '</td>' +
      '<td class="num">' + fmt.money(p.mv) + '</td>' +
      '<td class="num ' + fmt.dir(p.pnl) + '">' + fmt.sign(p.pnl) + '</td>' +
      '<td class="num ' + fmt.dir(p.pnlPct) + '">' + fmt.pct(p.pnlPct) + '</td>' +
      '<td class="num">' + p.weight.toFixed(1) + '%</td>' +
      '<td class="num ' + fmt.dir(p.pct) + '">' + fmt.pct(p.pct) + '</td>' +
      '</tr>';
  }

  /* ==========================================================
     1. 账户总览
     ========================================================== */
  P.tradeAccount = function () {
    var a = normalize(getAcct());
    var html =
      '<div class="crumbs"><a href="#/trade">模拟跟踪</a><span class="sep">/</span><span>跟踪总览</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">模拟跟踪 · 账户总览 <span class="tag outline">仅模拟</span></div>' +
        '<div class="page-sub">虚拟资金 ' + fmt.money(a.init) + ' · 数据每日收盘后更新（演示）</div>' +
      '</div><div class="page-actions">' +
        '<a class="btn btn-default" href="#/trade/positions">' + TA.icon('briefcase') + '持仓</a>' +
        '<a class="btn btn-default" href="#/trade/records">' + TA.icon('list') + '交易记录</a>' +
        '<button class="btn btn-primary" id="quickOrder">' + TA.icon('plus') + '快速下单</button>' +
      '</div></div>' +
      '<div class="td-compliance"><span class="n-icon">' + TA.icon('shield') + '</span>' +
        '<div><b>模拟交易，不构成投资建议。</b>本账户为虚拟资金，所有成交均为模拟，<b>不对接任何券商、不做实盘</b>。请以本人券商 App 的真实数据为准。</div></div>' +
      '<div class="stat-grid mt16">' +
        TA.table.stat('总资产', fmt.money(a.total), (a.pnl >= 0 ? '▲ ' : '▼ ') + fmt.sign(a.pnl), fmt.dir(a.pnl), '初始资金 ' + fmt.money(a.init)) +
        TA.table.stat('可用资金', fmt.money(a.cash), '可用于买入', '', '含未成交冻结') +
        TA.table.stat('持仓市值', fmt.money(a.mv), a.positions.length + ' 只标的', '', '占总资产 ' + (a.total ? (a.mv / a.total * 100).toFixed(1) : 0) + '%') +
        TA.table.stat('累计盈亏', fmt.sign(a.pnl), fmt.pct(a.pnlPct), fmt.dir(a.pnl), '相对初始资金') +
        TA.table.stat('今日盈亏', fmt.sign(a.dayPnl), '', fmt.dir(a.dayPnl), '按现价 × 涨跌幅估算') +
      '</div>' +
      '<div class="board-grid mt16">' +
        '<div class="card"><div class="card-head"><span class="ct">收益曲线（账户 vs 基准）</span>' +
          '<span class="ch-hint">基准：沪深300 等权</span></div>' +
          '<div class="card-body"><div id="eqChart" style="height:280px"></div></div></div>' +
        '<div class="col" style="gap:16px">' +
          '<div class="card"><div class="card-head"><span class="ct">仓位分布</span></div>' +
            '<div class="card-body"><div id="donutChart" style="height:200px"></div></div></div>' +
          '<div class="card"><div class="card-head"><span class="ct">持仓概览</span>' +
            '<span class="spacer"></span><a class="btn btn-ghost btn-sm" href="#/trade/positions">查看全部' + TA.icon('chevronRight') + '</a></div>' +
            '<div class="card-body flush"><div class="mini-list">' +
              a.positions.slice().sort(function (x, y) { return y.weight - x.weight; }).slice(0, 5).map(function (p) {
                return '<div class="mini-row" data-code="' + p.code + '">' +
                  '<span class="rk"></span>' +
                  '<span><span class="nm">' + TA.esc(p.name) + '</span><span class="cd">' + p.code + '</span></span>' +
                  '<span class="pv muted">' + fmt.money(p.mv) + '</span>' +
                  '<span class="pc ' + fmt.dir(p.pnl) + '">' + fmt.pct(p.pnlPct) + '</span></div>';
              }).join('') +
            '</div></div></div>' +
        '</div>' +
      '</div>';

    return {
      html: html,
      mount: function (root) {
        TA.charts.line(root.querySelector('#eqChart'), {
          series: [
            { name: '我的账户', data: a.equity, color: 'var(--brand)', area: true },
            { name: '基准', data: a.bench, color: 'var(--warn)', dash: true }
          ],
          labels: a.labels, height: 280, formatY: function (v) { return fmt.money(v); }
        });
        TA.charts.donut(root.querySelector('#donutChart'), {
          height: 200,
          items: a.positions.map(function (p, i) {
            return { name: p.name, value: p.mv, color: TA.charts.colors.palette[i % TA.charts.colors.palette.length] };
          }),
          center: { value: a.positions.length + ' 只', label: '持仓数' }
        });
        var qo = root.querySelector('#quickOrder');
        if (qo) qo.addEventListener('click', function () { orderModal(); });
        TA.on(root, 'click', '.mini-row[data-code]', function (e, t) { TA.router.go('/stock/' + t.getAttribute('data-code')); });
      }
    };
  };

  /* ==========================================================
     2. 持仓
     ========================================================== */
  P.tradePositions = function () {
    var a = normalize(getAcct());
    var html =
      '<div class="crumbs"><a href="#/trade">模拟跟踪</a><span class="sep">/</span><span>模拟持仓</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">模拟持仓 <span class="tag outline">仅模拟</span></div>' +
        '<div class="page-sub">共 ' + a.positions.length + ' 只 · 持仓市值 ' + fmt.money(a.mv) + ' · 可用资金 ' + fmt.money(a.cash) + '</div>' +
      '</div><div class="page-actions">' +
        '<button class="btn btn-primary" id="posOrder">' + TA.icon('plus') + '快速下单</button>' +
      '</div></div>' +
      '<div class="td-compliance"><span class="n-icon">' + TA.icon('shield') + '</span>' +
        '<div>模拟持仓，仅供练习。<b>不构成投资建议</b>，实盘请以券商 App 为准。</div></div>' +
      '<div class="table-wrap mt16"><div id="posTable"></div></div>';

    return {
      html: html,
      mount: function (root) {
        function render() {
          var acc = normalize(getAcct());
          TA.table.render(root.querySelector('#posTable'), {
            rowKey: 'code', rows: acc.positions, pageSize: 0,
            columns: [
              { key: 'name', title: '代码 / 名称', html: function (r) { return '<div class="cell-name"><span class="nm">' + TA.esc(r.name) + '</span><span class="cd">' + r.code + '</span></div>'; } },
              { key: 'cost', title: '成本价', align: 'right', format: function (r) { return fmt.num(r.cost); } },
              { key: 'price', title: '现价', align: 'right', format: function (r) { return fmt.num(r.price); }, tdClass: function (r) { return fmt.dir(r.pct); } },
              { key: 'mv', title: '市值', align: 'right', format: function (r) { return fmt.money(r.mv); } },
              { key: 'pnl', title: '盈亏', align: 'right', format: function (r) { return fmt.sign(r.pnl); }, tdClass: function (r) { return fmt.dir(r.pnl); } },
              { key: 'pnlPct', title: '盈亏率', align: 'right', html: function (r) { return '<span class="' + fmt.dir(r.pnlPct) + '">' + fmt.pct(r.pnlPct) + '</span>'; } },
              { key: 'weight', title: '仓位占比', align: 'right', format: function (r) { return r.weight.toFixed(1) + '%'; } },
              { key: 'pct', title: '今日涨跌', align: 'right', html: function (r) { return '<span class="' + fmt.dir(r.pct) + '">' + fmt.pct(r.pct) + '</span>'; } },
              {
                key: 'act', title: '操作', align: 'right', html: function (r) {
                  return '<div class="row-actions">' +
                    '<button class="btn btn-soft btn-sm" data-act="add" data-code="' + r.code + '">加仓</button>' +
                    '<button class="btn btn-default btn-sm" data-act="reduce" data-code="' + r.code + '">减仓</button>' +
                    '<button class="btn btn-ghost btn-sm" data-act="clear" data-code="' + r.code + '">清仓</button>' +
                    '<button class="btn btn-ghost btn-sm btn-icon" data-act="alert" data-code="' + r.code + '" title="设置预警">' + TA.svg('bell') + '</button></div>';
                }
              }
            ],
            onRowClick: function (r) { TA.router.go('/stock/' + r.code); },
            empty: { title: '当前没有持仓', desc: '用「快速下单」买入第一只股票，或挂一个策略自动建仓。' },
            onMount: function () {
              // 合计行
              var t = root.querySelector('#posTable .tbl');
              if (!t) return;
              var acc2 = normalize(getAcct());
              var totalPnl = acc2.positions.reduce(function (x, p) { return x + p.pnl; }, 0);
              var f = document.createElement('tfoot');
              f.innerHTML = '<tr><td colspan="3" class="text-xs muted">合计</td>' +
                '<td class="num">' + fmt.money(acc2.mv) + '</td>' +
                '<td class="num ' + fmt.dir(totalPnl) + '">' + fmt.sign(totalPnl) + '</td>' +
                '<td class="num ' + fmt.dir(acc2.pnlPct) + '">' + fmt.pct(acc2.pnlPct) + '</td>' +
                '<td class="num">100%</td><td></td><td></td></tr>';
              t.appendChild(f);
            }
          });
        }
        render();
        var po = root.querySelector('#posOrder');
        if (po) po.addEventListener('click', function () { orderModal(); });
        TA.on(root, 'click', '[data-act]', function (e, t) {
          var code = t.getAttribute('data-code'), act = t.getAttribute('data-act');
          if (act === 'alert') { TA.router.go('/market/alerts?code=' + code); return; }
          if (act === 'clear') {
            var p = normalize(getAcct()).positions.filter(function (x) { return x.code === code; })[0];
            if (p) orderModal({ code: code, side: 'sell', mode: 'clear', qty: p.shares, price: p.price });
            return;
          }
          orderModal({ code: code, side: act === 'add' ? 'buy' : 'sell', mode: act === 'add' ? 'add' : 'reduce' });
        });
      }
    };
  };

  /* ==========================================================
     3. 交易记录
     ========================================================== */
  P.tradeRecords = function () {
    var a = normalize(getAcct());
    var all = (TA.mock.orders().concat(a.orders || [])).slice().sort(function (x, y) { return x.time < y.time ? 1 : -1; });
    var html =
      '<div class="crumbs"><a href="#/trade">模拟跟踪</a><span class="sep">/</span><span>交易记录</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">交易记录 <span class="tag outline">仅模拟</span></div>' +
        '<div class="page-sub">共 ' + all.length + ' 条 · 含历史模拟成交与你的手动下单</div>' +
      '</div><div class="page-actions">' +
        '<button class="btn btn-default" id="recExport">' + TA.icon('download') + '导出 CSV</button>' +
      '</div></div>' +
      '<div class="card mt16"><div class="card-body">' +
        '<div class="row gap12 wrap mb12">' +
          '<div class="segmented" id="recSide"><button class="active" data-v="all">全部</button><button data-v="买入">买入</button><button data-v="卖出">卖出</button></div>' +
          '<div class="segmented" id="recFrom"><button class="active" data-v="all">全部来源</button><button data-v="手动">手动</button><button data-v="Agent">Agent</button><button data-v="策略">策略</button></div>' +
          '<div class="segmented" id="recStatus"><button class="active" data-v="all">全部状态</button><button data-v="已成交">已成交</button><button data-v="已撤单">已撤单</button></div>' +
          '<div class="chip-wrap" style="margin-left:auto">' +
            ['全部', '近7天', '近30天'].map(function (c, i) { return '<span class="chip ' + (i === 0 ? 'active' : '') + '" data-range="' + (['all', '7', '30'][i]) + '">' + c + '</span>'; }).join('') +
          '</div>' +
        '</div>' +
        '<div id="recTable"></div>' +
      '</div></div>';

    return {
      html: html,
      mount: function (root) {
        var f = { side: 'all', from: 'all', status: 'all', range: 'all' };
        function inRange(t) {
          if (f.range === 'all') return true;
          var days = f.range === '7' ? 7 : 30;
          var d = new Date(t.time.replace(/-/g, '/'));
          return (Date.now() - d.getTime()) <= days * 86400000;
        }
        function render() {
          var rows = all.filter(function (o) {
            if (f.side !== 'all' && o.side !== f.side) return false;
            if (f.status !== 'all' && o.status !== f.status) return false;
            if (f.from !== 'all') {
              if (o.from === '手动' && f.from !== '手动') return false;
              if (o.from.indexOf('Agent') >= 0 && f.from !== 'Agent') return false;
              if (o.from.indexOf('策略') >= 0 && f.from !== '策略') return false;
            }
            return inRange(o);
          });
          TA.table.render(root.querySelector('#recTable'), {
            rowKey: 'id', rows: rows, pageSize: 12,
            columns: [
              { key: 'time', title: '时间', width: '150px', sortable: true },
              { key: 'name', title: '代码 / 名称', html: function (r) { return '<div class="cell-name"><span class="nm">' + TA.esc(r.name) + '</span><span class="cd">' + r.code + '</span></div>'; } },
              { key: 'side', title: '方向', html: function (r) { return '<span class="tag ' + (r.side === '买入' ? 'red' : 'green') + '">' + r.side + '</span>'; } },
              { key: 'qty', title: '数量', align: 'right', format: function (r) { return r.qty + ' 股'; } },
              { key: 'price', title: '价格', align: 'right', format: function (r) { return fmt.num(r.price); } },
              { key: 'amount', title: '金额', align: 'right', format: function (r) { return fmt.money(r.amount, 'yuan'); } },
              { key: 'fee', title: '手续费', align: 'right', format: function (r) { return fmt.money(r.fee, 'yuan'); } },
              { key: 'status', title: '状态', html: function (r) { return '<span class="muted">' + r.status + '</span>'; } },
              { key: 'from', title: '来源', html: function (r) { return '<span class="tag outline">' + TA.esc(r.from) + '</span>'; } }
            ],
            onRowClick: function (r) { TA.router.go('/stock/' + r.code); },
            empty: { title: '没有符合条件的记录', desc: '调整上方筛选条件试试。' }
          });
        }
        render();
        TA.on(root, 'click', '#recSide button', function (e, t) {
          f.side = t.getAttribute('data-v');
          root.querySelectorAll('#recSide button').forEach(function (b) { b.classList.toggle('active', b === t); });
          render();
        });
        TA.on(root, 'click', '#recFrom button', function (e, t) {
          f.from = t.getAttribute('data-v');
          root.querySelectorAll('#recFrom button').forEach(function (b) { b.classList.toggle('active', b === t); });
          render();
        });
        TA.on(root, 'click', '#recStatus button', function (e, t) {
          f.status = t.getAttribute('data-v');
          root.querySelectorAll('#recStatus button').forEach(function (b) { b.classList.toggle('active', b === t); });
          render();
        });
        TA.on(root, 'click', '[data-range]', function (e, t) {
          f.range = t.getAttribute('data-range');
          root.querySelectorAll('[data-range]').forEach(function (b) { b.classList.toggle('active', b === t); });
          render();
        });
        root.querySelector('#recExport').addEventListener('click', function () {
          var rows = all.filter(function (o) {
            if (f.side !== 'all' && o.side !== f.side) return false;
            if (f.status !== 'all' && o.status !== f.status) return false;
            return inRange(o);
          });
          TA.table.exportCsv(rows, [
            { title: '时间', key: 'time' }, { title: '代码', key: 'code' }, { title: '名称', key: 'name' },
            { title: '方向', key: 'side' }, { title: '数量', key: 'qty' }, { title: '价格', key: 'price' },
            { title: '金额', key: 'amount' }, { title: '手续费', key: 'fee' }, { title: '状态', key: 'status' }, { title: '来源', key: 'from' }
          ], '交易记录');
        });
      }
    };
  };

  /* ==========================================================
     4. 盈亏分析
     ========================================================== */
  P.tradeAnalysis = function () {
    var a = normalize(getAcct());
    var all = (TA.mock.orders().concat(a.orders || [])).slice();
    // 估算收益归因（选股 / 择时 / 行业）——明确标注为估算
    var rnd = TA.rand(TA.hash('attr' + a.total));
    var attr = [
      { name: '选股', value: +(a.pnl * (0.4 + rnd() * 0.2)).toFixed(0) },
      { name: '择时', value: +(a.pnl * (0.2 + rnd() * 0.2)).toFixed(0) },
      { name: '行业', value: +(a.pnl * (0.15 + rnd() * 0.2)).toFixed(0) }
    ];
    var unattr = +(a.pnl - attr[0].value - attr[1].value - attr[2].value).toFixed(0);
    if (unattr) attr.push({ name: '其他', value: unattr });

    // 月度盈亏（估算，稳定）
    var months = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
    var r2 = TA.rand(TA.hash('month' + a.total));
    var monthly = months.map(function (m) { return { m: m, v: +((r2() - 0.42) * (Math.abs(a.pnl) || 100000) / 8).toFixed(0) }; });

    // 交易统计（次数取真实，其余标注估算）
    var tradeCount = all.length;
    var r3 = TA.rand(TA.hash('stat' + tradeCount));
    var maxWin = +(Math.abs(a.pnl) * (0.01 + r3() * 0.03)).toFixed(0) || 0;
    var maxLoss = -(maxWin * (0.4 + r3() * 0.6)).toFixed(0);
    var winRate = +(48 + r3() * 18).toFixed(1);
    var plRatio = +(1.4 + r3() * 1.2).toFixed(2);
    var avgDays = Math.floor(6 + r3() * 20);

    var html =
      '<div class="crumbs"><a href="#/trade">模拟跟踪</a><span class="sep">/</span><span>盈亏分析</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">盈亏分析 <span class="tag outline">仅模拟</span></div>' +
        '<div class="page-sub">账户累计盈亏 ' + fmt.sign(a.pnl) + '（' + fmt.pct(a.pnlPct) + '）· 归因与胜率为估算口径</div>' +
      '</div></div>' +
      '<div class="td-compliance"><span class="n-icon">' + TA.icon('info') + '</span>' +
        '<div>本页归因、月度盈亏与胜率为<b>基于样本的估算</b>，仅用于演示盈亏结构，<b>不构成真实业绩承诺</b>。</div></div>' +
      '<div class="board-grid mt16">' +
        '<div class="card"><div class="card-head"><span class="ct">收益归因（估算）</span>' +
          '<span class="ch-hint">选股 / 择时 / 行业</span></div>' +
          '<div class="card-body"><div id="attrChart" style="height:220px"></div>' +
            '<div id="attrLegend" class="td-legend"></div></div></div>' +
        '<div class="card"><div class="card-head"><span class="ct">基准对比</span></div>' +
          '<div class="card-body"><div id="benchChart" style="height:220px"></div></div></div>' +
      '</div>' +
      '<div class="card mt16"><div class="card-head"><span class="ct">月度盈亏</span>' +
        '<span class="ch-hint">正红负绿 · 估算</span></div>' +
        '<div class="card-body"><div id="monthChart" style="height:200px"></div></div></div>' +
      '<div class="card mt16"><div class="card-head"><span class="ct">交易统计</span></div>' +
        '<div class="card-body"><div class="grid grid-3 td-stat-grid">' +
          statBox('交易次数', tradeCount, '笔', '真实成交数', 'var(--text)') +
          statBox('胜率', winRate + '%', '', '估算口径', 'var(--brand)') +
          statBox('盈亏比', plRatio, '', '估算口径', 'var(--brand)') +
          statBox('平均持仓天数', avgDays, ' 天', '估算口径', 'var(--text)') +
          statBox('最大单笔盈利', fmt.money(maxWin), '', '估算口径', 'var(--up)') +
          statBox('最大单笔亏损', fmt.money(maxLoss), '', '估算口径', 'var(--down)') +
        '</div></div></div>';

    function statBox(label, value, unit, hint, color) {
      return '<div class="td-stat"><div class="k">' + label + '</div>' +
        '<div class="v" style="color:' + color + '">' + value + '<span class="u">' + unit + '</span></div>' +
        '<div class="h">' + hint + '</div></div>';
    }

    return {
      html: html,
      mount: function (root) {
        TA.charts.donut(root.querySelector('#attrChart'), {
          height: 220,
          items: attr.map(function (x, i) { return { name: x.name, value: Math.abs(x.value) || 1, color: TA.charts.colors.palette[i % TA.charts.colors.palette.length] }; }),
          center: { value: fmt.sign(a.pnl), label: '累计盈亏' }
        });
        root.querySelector('#attrLegend').innerHTML = attr.map(function (x, i) {
          return '<span class="td-lg-item"><i style="background:' + TA.charts.colors.palette[i % TA.charts.colors.palette.length] + '"></i>' +
            x.name + ' <b>' + fmt.sign(x.value) + '</b></span>';
        }).join('');

        TA.charts.line(root.querySelector('#benchChart'), {
          height: 220,
          series: [
            { name: '我的账户', data: a.equity, color: 'var(--brand)', area: true },
            { name: '基准', data: a.bench, color: 'var(--warn)', dash: true }
          ],
          labels: a.labels, formatY: function (v) { return fmt.money(v); }
        });

        TA.charts.bars(root.querySelector('#monthChart'), {
          height: 200,
          values: monthly.map(function (x) { return x.v; }),
          labels: monthly.map(function (x) { return x.m; }),
          colors: monthly.map(function (x) { return x.v >= 0 ? 'var(--up)' : 'var(--down)'; }),
          formatY: function (v) { return fmt.money(v); }
        });
      }
    };
  };

})(window);
