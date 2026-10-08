/* ==========================================================
   pages/backtest.js — 策略回测（列表 / 新建 / 报告 / 可信度体检 / 对比）
   M4 模块核心，面向普通股民，强调「可验证 + 可信度体检」
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA, fmt = TA.fmt;
  var P = TA.pages = TA.pages || {};

  /* ---------------------------------------------------------
     模块级状态
     --------------------------------------------------------- */
  var runningProgress = {};   // 列表页运行中回测的进度
  var listTimer = null;      // 防止重复开定时器
  var compareSel = [];       // 对比页已选 id

  /* ---------------------------------------------------------
     通用小工具
     --------------------------------------------------------- */
  function parseHashQuery() {
    var h = location.hash.split('?')[1] || '';
    var out = {};
    h.split('&').forEach(function (p) {
      if (!p) return;
      var kv = p.split('=');
      out[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || '');
    });
    return out;
  }

  function getBacktest(id) {
    var list = TA.store.backtests();
    for (var i = 0; i < list.length; i++) { if (list[i].id === id) return list[i]; }
    return TA.mock.backtest(id);
  }

  function dirClass(v) { return Number(v) > 0 ? 'up' : (Number(v) < 0 ? 'down' : 'flat'); }
  function pct(v) { return fmt.pct(Number(v), 2); }
  function pct1(v) { return fmt.pct(Number(v), 1); }

  function statusTag(st) {
    if (st === 'running') return '<span class="tag warn">运行中</span>';
    if (st === 'failed') return '<span class="tag red">失败</span>';
    return '<span class="tag green">已完成</span>';
  }

  function rangeFromYears(n) {
    var end = new Date(), start = new Date();
    start.setFullYear(start.getFullYear() - n);
    return { start: fmt.date(start), end: fmt.date(end) };
  }

  function credColor(level) {
    return level === 'high' ? 'var(--down)' : (level === 'low' ? 'var(--up)' : 'var(--warn)');
  }
  function credText(level) {
    return level === 'high' ? '高' : (level === 'low' ? '低' : '中');
  }

  /* ==========================================================
     4.1 我的回测（列表）
     ========================================================== */
  P.backtestList = function () {
    var list = TA.store.backtests();
    // 初始化运行中进度
    list.forEach(function (b) {
      if (b.status === 'running' && runningProgress[b.id] === undefined) {
        runningProgress[b.id] = Math.random() * 40 + 20;
      }
    });

    var html =
      '<div class="crumbs"><a href="#/backtest">回测</a><span class="sep">/</span><span>我的回测</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">我的回测</div>' +
        '<div class="page-sub">把想法变成「带可信度体检」的历史验证 · 运行中的任务会自动推进</div>' +
      '</div><div class="page-actions">' +
        '<button class="btn btn-default" id="goCompare">' + TA.icon('gitBranch') + '策略对比</button>' +
        '<button class="btn btn-primary" id="goNew">' + TA.icon('plus') + '新建回测</button>' +
      '</div></div>';

    if (!list.length) {
      html += TA.ui.empty({
        icon: 'barChart', title: '还没有回测记录',
        desc: '选择一个策略，配置股票池与时间区间，几分钟就能看到它在历史上的表现。',
        action: '<button class="btn btn-primary" id="emptyNew">创建第一个回测</button>'
      });
      return {
        html: html,
        mount: function (root) {
          TA.on(root, 'click', '#goNew,#emptyNew', function () { TA.router.go('/backtest/new'); });
          TA.on(root, 'click', '#goCompare', function () { TA.router.go('/backtest/compare'); });
        }
      };
    }

    html += '<div class="table-wrap"><table class="tbl"><thead><tr>' +
      '<th>名称</th><th>状态</th><th>策略</th><th>区间</th><th class="num">总收益</th>' +
      '<th class="num">年化</th><th class="num">最大回撤</th><th class="num">夏普</th>' +
      '<th>创建时间</th><th></th>' +
      '</tr></thead><tbody>' +
      list.map(rowHtml).join('') +
      '</tbody></table></div>';

    html += '<div class="notice mt16"><span class="n-icon">' + TA.icon('info') + '</span>' +
      '<div>回测结果来自历史数据，<b>不代表未来收益</b>。正式参考前，务必先看「可信度体检」——它专门提示「这个结果可能只是运气」。</div></div>';

    return {
      html: html,
      mount: function (root) {
        function tick() {
          var changed = false;
          var ls = TA.store.backtests();
          ls.forEach(function (b) {
            if (b.status !== 'running') return;
            if (runningProgress[b.id] === undefined) runningProgress[b.id] = Math.random() * 40 + 20;
            runningProgress[b.id] = Math.min(100, runningProgress[b.id] + (Math.random() * 12 + 5));
            var bar = TA.$('#prog_' + b.id);
            if (bar) { bar.style.width = runningProgress[b.id].toFixed(0) + '%'; }
            var txt = TA.$('#progtxt_' + b.id);
            if (txt) { txt.textContent = runningProgress[b.id].toFixed(0) + '%'; }
            if (runningProgress[b.id] >= 100) {
              b.status = 'done';
              delete runningProgress[b.id];
              changed = true;
              TA.ui.toast({ title: '回测完成：' + b.name, type: 'success' });
            }
          });
          if (changed) { TA.store.saveBacktests(ls); TA.router.reload(); }
        }

        TA.on(root, 'click', '[data-act]', function (e, t) {
          var id = t.getAttribute('data-id'), act = t.getAttribute('data-act');
          if (act === 'report') { TA.router.go('/backtest/report/' + id); }
          else if (act === 'code') { TA.router.go('/backtest/code/' + encodeURIComponent(id)); }
          else if (act === 'compare') { TA.router.go('/backtest/compare?ids=' + id); }
          else if (act === 'del') {
            TA.ui.confirm({
              title: '删除回测', danger: true, okText: '删除',
              message: '删除后该回测报告与可信度体检将不可恢复。'
            }).then(function (ok) {
              if (!ok) return;
              TA.store.saveBacktests(TA.store.backtests().filter(function (x) { return x.id !== id; }));
              TA.router.reload();
              TA.ui.toast({ title: '已删除', type: 'success' });
            });
          }
        });

        TA.on(root, 'click', '#goNew', function () { TA.router.go('/backtest/new'); });
        TA.on(root, 'click', '#goCompare', function () { TA.router.go('/backtest/compare'); });

        if (!listTimer) { listTimer = setInterval(tick, 800); }
      }
    };

    function rowHtml(b) {
      var m = b.metrics || {};
      var st = '<div class="row gap8">' + statusTag(b.status) +
        (b.status === 'running'
          ? '<span class="text-xs muted" id="progtxt_' + b.id + '">' + (runningProgress[b.id] || 0).toFixed(0) + '%</span>'
          : '') + '</div>';
      if (b.status === 'running') {
        st += '<div class="progress sm mt8"><div class="bar warn" id="prog_' + b.id + '" style="width:' + (runningProgress[b.id] || 0) + '%"></div></div>';
      }
      return '<tr data-id="' + b.id + '">' +
        '<td><div class="bold text-sm">' + TA.esc(b.name) + '</div>' +
          (b.strategyName ? '<div class="text-xs muted-2 mt4">' + TA.esc(b.strategyName) + '</div>' : '') + '</td>' +
        '<td>' + st + '</td>' +
        '<td class="muted">' + TA.esc(b.pool || '—') + '</td>' +
        '<td class="muted mono text-xs">' + TA.esc(b.range || '—') + '</td>' +
        '<td class="num ' + dirClass(m.total) + '">' + pct(m.total) + '</td>' +
        '<td class="num ' + dirClass(m.annual) + '">' + pct(m.annual) + '</td>' +
        '<td class="num down">' + (m.mdd != null ? m.mdd.toFixed(1) + '%' : '—') + '</td>' +
        '<td class="num ' + dirClass(m.sharpe) + '">' + (m.sharpe != null ? m.sharpe.toFixed(2) : '—') + '</td>' +
        '<td class="muted text-xs">' + TA.esc(b.created || '—') + '</td>' +
        '<td><div class="row-actions bt-row-actions">' +
          '<button class="btn btn-default btn-sm" data-act="code" data-id="' + b.id + '">代码查看</button>' +
          '<button class="btn btn-soft btn-sm" data-act="report" data-id="' + b.id + '">报告</button>' +
          '<button class="btn btn-ghost btn-sm" data-act="compare" data-id="' + b.id + '">对比</button>' +
          '<button class="btn btn-ghost btn-sm btn-icon" data-act="del" data-id="' + b.id + '">' + TA.svg('trash') + '</button>' +
        '</div></td>' +
      '</tr>';
    }
  };

  /* ==========================================================
     4.2 新建回测
     ========================================================== */
  var FEE_DEFAULT = { commission: 2.5, stamp: 1, slippage: 0.1 };   // 万分之 / 千分之 / %
  var newState = null;

  P.backtestNew = function () {
    var q = parseHashQuery();
    var strategies = TA.store.strategies();
    var POOLS = ['全市场', '沪深300', '中证500', '中证800', '创业板', '自选清单'];
    newState = {
      strategyId: (q.strategy && findStrat(strategies, q.strategy)) ? q.strategy : (strategies[0] && strategies[0].id),
      pool: '沪深300',
      dateStart: rangeFromYears(3).start,
      dateEnd: rangeFromYears(3).end,
      capital: 1000000,
      freq: '日',
      hold: 10,
      fee: { commission: FEE_DEFAULT.commission, stamp: FEE_DEFAULT.stamp, slippage: FEE_DEFAULT.slippage }
    };

    var stratOpts = strategies.map(function (s) {
      return '<option value="' + s.id + '"' + (s.id === newState.strategyId ? ' selected' : '') + '>' + TA.esc(s.name) + '</option>';
    }).join('') + '<option value="__new">从选股条件新建…</option>';

    var poolOpts = POOLS.map(function (p) {
      return '<option' + (p === newState.pool ? ' selected' : '') + '>' + p + '</option>';
    }).join('');

    var html =
      '<div class="crumbs"><a href="#/backtest">回测</a><span class="sep">/</span><span>新建回测</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">新建回测</div>' +
        '<div class="page-sub">选策略、选股票池、设区间，全程点选 · 不用写代码</div>' +
      '</div><div class="page-actions">' +
        '<a class="btn btn-default" href="#/backtest">取消</a>' +
      '</div></div>';

    html += '<div class="editor-layout">' +
      '<div>' +
        '<div class="card mb16"><div class="card-head"><span class="ct">基本配置</span></div><div class="card-body">' +
          '<div class="row gap12 wrap">' +
            '<div style="flex:2;min-width:220px"><div class="field-label">策略来源 <span class="req">*</span></div>' +
              '<select class="select" id="strategySrc">' + stratOpts + '</select></div>' +
            '<div style="flex:1;min-width:160px"><div class="field-label">股票池 <span class="req">*</span></div>' +
              '<select class="select" id="pool">' + poolOpts + '</select></div>' +
          '</div>' +

          '<div class="field" id="fDate"><div class="field-label">回测区间 <span class="req">*</span></div>' +
            '<div class="row gap8 wrap">' +
              '<input class="input" id="dateStart" type="date" value="' + newState.dateStart + '" style="width:160px">' +
              '<span class="text-muted">~</span>' +
              '<input class="input" id="dateEnd" type="date" value="' + newState.dateEnd + '" style="width:160px">' +
              '<span class="chip-wrap" style="margin-left:4px">' +
                '<span class="chip" data-range="1">近 1 年</span>' +
                '<span class="chip" data-range="3">近 3 年</span>' +
                '<span class="chip" data-range="5">近 5 年</span>' +
              '</span>' +
            '</div>' +
            '<div class="field-error">请填写完整的起止日期，且结束日期需晚于开始日期</div></div>' +

          '<div class="row gap12 wrap" style="margin-top:4px">' +
            '<div style="flex:1;min-width:220px"><div class="field-label" id="fCapital">初始资金 <span class="req">*</span></div>' +
              '<div class="input-affix prefix"><span class="affix">¥</span>' +
                '<input class="input" id="capital" type="number" min="10000" step="10000" value="' + newState.capital + '"></div>' +
              '<div class="field-error">请输入大于 0 的初始资金</div></div>' +
            '<div style="flex:1;min-width:160px"><div class="field-label">调仓频率</div>' +
              '<div class="segmented" id="freqSeg">' +
                ['日', '周', '月'].map(function (f) {
                  return '<button class="' + (f === newState.freq ? 'active' : '') + '" data-f="' + f + '">' + f + '</button>';
                }).join('') + '</div></div>' +
            '<div style="flex:1;min-width:160px"><div class="field-label">最大持仓数</div>' +
              '<div class="stepper" id="holdStep">' +
                '<button data-step="-1">' + TA.svg('minus') + '</button>' +
                '<input id="holdCount" value="' + newState.hold + '" readonly>' +
                '<button data-step="1">' + TA.svg('plus') + '</button></div>' +
              '<div class="field-hint">范围 1 ~ 50 只</div></div>' +
          '</div>' +
        '</div></div>' +

        '<div class="card mb16"><div class="card-head"><span class="ct">手续费与滑点</span>' +
          '<span class="spacer"></span>' +
          '<button class="btn btn-ghost btn-sm" id="advToggle">' + TA.icon('sliders') + '高级设置</button>' +
          '</div><div class="card-body">' +
          '<div class="row gap12 wrap" style="margin-bottom:10px">' +
            '<span class="tag gray">佣金 万' + FEE_DEFAULT.commission + '</span>' +
            '<span class="tag gray">印花税 千' + FEE_DEFAULT.stamp + '</span>' +
            '<span class="tag gray">滑点 ' + FEE_DEFAULT.slippage + '%</span>' +
          '</div>' +
          '<div id="advBox" style="display:none">' +
            '<div class="row gap12 wrap">' +
              '<div style="flex:1;min-width:140px"><div class="field-label">佣金（万分之）</div>' +
                '<input class="input" id="commission" type="number" step="0.1" value="' + FEE_DEFAULT.commission + '"></div>' +
              '<div style="flex:1;min-width:140px"><div class="field-label">印花税（千分之）</div>' +
                '<input class="input" id="stamp" type="number" step="0.1" value="' + FEE_DEFAULT.stamp + '"></div>' +
              '<div style="flex:1;min-width:140px"><div class="field-label">滑点（%）</div>' +
                '<input class="input" id="slippage" type="number" step="0.01" value="' + FEE_DEFAULT.slippage + '"></div>' +
            '</div>' +
            '<button class="btn btn-soft btn-sm mt12" id="resetFee">' + TA.icon('refresh') + '恢复默认</button>' +
          '</div>' +
        '</div></div>' +

        '<div class="notice"><span class="n-icon">' + TA.icon('info') + '</span>' +
          '<div>本回测为<b>本地模拟引擎</b>演示，撮合与手续费均为估算，<b>不构成投资建议</b>。</div></div>' +

        '<div class="sticky-actions">' +
          '<span class="muted text-sm">' + TA.icon('clock') + ' 预计消耗 3 分钟算力</span>' +
          '<span class="spacer"></span>' +
          '<button class="btn btn-primary" id="startBtn">' + TA.icon('play') + '开始回测</button>' +
        '</div>' +
      '</div>' +

      '<div class="preview-panel">' +
        '<div class="pp-head"><div class="ct">配置摘要</div>' +
          '<div class="text-xs muted mt8" id="btSummary">—</div></div>' +
        '<div class="pp-body" id="btSummaryBody"></div>' +
        '<div class="card-foot col" style="align-items:stretch;gap:8px">' +
          '<button class="btn btn-primary btn-block" id="startBtn2">' + TA.icon('play') + '开始回测</button>' +
          '<button class="btn btn-default btn-block" id="resetAll">' + TA.icon('refresh') + '重置配置</button>' +
        '</div>' +
      '</div>' +
    '</div>';

    return {
      html: html,
      mount: function (root) {
        function stratName() {
          var id = TA.$('#strategySrc').value;
          if (id === '__new') return '从选股条件新建';
          var s = findStrat(TA.store.strategies(), id);
          return s ? s.name : '—';
        }
        function updateSummary() {
          newState.pool = TA.$('#pool').value;
          newState.capital = parseFloat(TA.$('#capital').value) || 0;
          newState.dateStart = TA.$('#dateStart').value;
          newState.dateEnd = TA.$('#dateEnd').value;
          var fee = newState.fee;
          TA.$('#btSummary').innerHTML = '共 ' + (newState.hold) + ' 只持仓 · ' + newState.freq + '调仓';
          TA.$('#btSummaryBody').innerHTML =
            '<div class="kv"><span class="k">策略</span><span class="v bold">' + TA.esc(stratName()) + '</span></div>' +
            '<div class="kv"><span class="k">股票池</span><span class="v">' + TA.esc(newState.pool) + '</span></div>' +
            '<div class="kv"><span class="k">区间</span><span class="v mono text-xs">' + TA.esc(newState.dateStart + ' ~ ' + newState.dateEnd) + '</span></div>' +
            '<div class="kv"><span class="k">初始资金</span><span class="v">' + fmt.money(newState.capital) + '</span></div>' +
            '<div class="kv"><span class="k">调仓</span><span class="v">' + newState.freq + ' · 最多 ' + newState.hold + ' 只</span></div>' +
            '<div class="kv"><span class="k">费用</span><span class="v text-xs muted">佣万' + fee.commission + ' / 印千' + fee.stamp + ' / 滑' + fee.slippage + '%</span></div>';
        }

        TA.$('#strategySrc').addEventListener('change', function () {
          newState.strategyId = this.value;
          if (this.value === '__new') { TA.ui.toast({ title: '选股条件新建为占位能力', desc: '当前版本未接入选股引擎，将使用示例策略继续', type: 'info' }); }
          updateSummary();
        });
        TA.$('#pool').addEventListener('change', updateSummary);
        TA.$('#capital').addEventListener('input', updateSummary);
        TA.$('#dateStart').addEventListener('change', updateSummary);
        TA.$('#dateEnd').addEventListener('change', updateSummary);

        TA.on(root, 'click', '#freqSeg button', function (e, t) {
          newState.freq = t.getAttribute('data-f');
          root.querySelectorAll('#freqSeg button').forEach(function (b) { b.classList.toggle('active', b === t); });
          updateSummary();
        });

        TA.on(root, 'click', '#holdStep button', function (e, t) {
          var d = parseInt(t.getAttribute('data-step'), 10);
          newState.hold = TA.clamp(newState.hold + d, 1, 50);
          TA.$('#holdCount').value = newState.hold;
          updateSummary();
        });

        TA.on(root, 'click', '.chip[data-range]', function (e, t) {
          var n = parseInt(t.getAttribute('data-range'), 10);
          var r = rangeFromYears(n);
          TA.$('#dateStart').value = r.start;
          TA.$('#dateEnd').value = r.end;
          updateSummary();
        });

        TA.$('#advToggle').addEventListener('click', function () {
          var box = TA.$('#advBox');
          box.style.display = box.style.display === 'none' ? 'block' : 'none';
        });
        function readFee() {
          newState.fee.commission = parseFloat(TA.$('#commission').value) || 0;
          newState.fee.stamp = parseFloat(TA.$('#stamp').value) || 0;
          newState.fee.slippage = parseFloat(TA.$('#slippage').value) || 0;
        }
        ['commission', 'stamp', 'slippage'].forEach(function (idk) {
          TA.$('#' + idk).addEventListener('input', function () { readFee(); updateSummary(); });
        });
        TA.$('#resetFee').addEventListener('click', function () {
          TA.$('#commission').value = FEE_DEFAULT.commission;
          TA.$('#stamp').value = FEE_DEFAULT.stamp;
          TA.$('#slippage').value = FEE_DEFAULT.slippage;
          readFee(); updateSummary();
          TA.ui.toast({ title: '已恢复默认费用', type: 'success' });
        });

        TA.$('#resetAll').addEventListener('click', function () {
          TA.router.reload();
        });

        function validate() {
          root.querySelectorAll('.field.invalid').forEach(function (f) { f.classList.remove('invalid'); });
          var ok = true, firstBad = null;
          var start = TA.$('#dateStart').value, end = TA.$('#dateEnd').value;
          var cap = parseFloat(TA.$('#capital').value);
          if (!start || !end || new Date(end) <= new Date(start)) {
            TA.$('#fDate').classList.add('invalid'); ok = false; firstBad = firstBad || '#fDate';
          }
          if (!cap || cap <= 0) {
            TA.$('#fCapital').classList.add('invalid'); ok = false; firstBad = firstBad || '#fCapital';
          }
          if (!ok) { TA.ui.toast({ title: '请完善必填项', desc: '带 * 的为必填，已标红', type: 'error' }); }
          return ok;
        }

        function start() {
          if (!validate()) return;
          readFee();
          var cfg = {
            name: stratName() + ' · 回测',
            strategyName: stratName(),
            strategyId: TA.$('#strategySrc').value,
            pool: TA.$('#pool').value,
            dateStart: TA.$('#dateStart').value,
            dateEnd: TA.$('#dateEnd').value,
            capital: parseFloat(TA.$('#capital').value),
            freq: newState.freq,
            hold: newState.hold
          };
          runQueue(cfg, function (bt) {
            TA.store.saveBacktests(TA.store.backtests().concat([bt]));
            TA.ui.close();
            TA.router.go('/backtest/report/' + bt.id);
          });
        }

        TA.$('#startBtn').addEventListener('click', start);
        TA.$('#startBtn2').addEventListener('click', start);

        updateSummary();
      }
    };

    function findStrat(arr, id) {
      for (var i = 0; i < arr.length; i++) { if (arr[i].id === id) return arr[i]; }
      return null;
    }
  };

  function runQueue(cfg, cb) {
    var body =
      '<div class="bt-queue">' +
        '<div class="tl-item" id="q1"><div class="tl-t">提交任务</div><div class="tl-d">已加入回测队列</div></div>' +
        '<div class="tl-item" id="q2"><div class="tl-t">排队中…</div>' +
          '<div class="tl-d" id="qwait">预计等待 2 秒</div>' +
          '<div class="progress sm mt8"><div class="bar" id="qbar" style="width:0%"></div></div></div>' +
        '<div class="tl-item" id="q3"><div class="tl-t">生成报告</div>' +
          '<div class="tl-d">策略 vs 基准 · 含可信度体检</div></div>' +
      '</div>';
    TA.ui.modal({ title: '回测任务队列', sub: cfg.name, body: body, size: 'sm', maskClose: false });

    TA.$('#q1').classList.add('done');
    setTimeout(function () { TA.$('#q2').classList.add('active'); }, 400);

    var p = 0, bar = TA.$('#qbar');
    var iv = setInterval(function () {
      p = Math.min(100, p + (Math.random() * 20 + 12));
      bar.style.width = p + '%';
      if (p >= 100) {
        clearInterval(iv);
        TA.$('#q2').classList.remove('active'); TA.$('#q2').classList.add('done');
        TA.$('#q3').classList.add('done');
        var bt = makeBacktest(cfg);
        setTimeout(function () { cb(bt); }, 360);
      }
    }, 240);
  }

  function makeBacktest(cfg) {
    var list = TA.mock.backtests();
    var tpl = list[0];
    var bt = JSON.parse(JSON.stringify(tpl));
    var seed = Math.floor(Math.random() * 90000) + 1000;
    bt.id = 'bt_' + seed;
    bt.name = cfg.name;
    bt.status = 'done';
    bt.created = fmt.datetime(new Date());
    bt.strategyName = cfg.strategyName;
    bt.strategyId = cfg.strategyId;
    bt.pool = cfg.pool;
    bt.init = cfg.capital;
    bt.freq = cfg.freq;
    bt.holdCount = cfg.hold;
    bt.range = cfg.dateStart + ' ~ ' + cfg.dateEnd;
    bt.credibility = TA.mock.credibility(seed);
    return bt;
  }

  /* ==========================================================
     4.3 回测报告
     ========================================================== */
  P.backtestReport = function (params) {
    var id = params.id;
    var bt = getBacktest(id);
    if (!bt) {
      return { html: '<div class="crumbs"><a href="#/backtest">回测</a></div>' +
        '<div class="notice danger mt16"><span class="n-icon">' + TA.icon('alert') + '</span><div>未找到该回测（' + TA.esc(id) + '）。</div></div>' };
    }
    var m = bt.metrics || {};
    var running = bt.status === 'running';
    var reportCred = bt.credibility || TA.mock.credibility(1);
    var reportRiskCount = reportCred.items.filter(function (x) { return x.score < 60; }).length;
    var reportVerdict = reportCred.level === 'low'
      ? '历史表现不等于有效策略：当前可信度偏低，建议先修改规则。'
      : (reportCred.level === 'high'
        ? '历史表现与稳健性都较好，仍建议先进入模拟跟踪。'
        : '历史表现不错，但可信度一般，建议延长样本外验证。');

    var html =
      '<div class="crumbs"><a href="#/backtest">回测</a><span class="sep">/</span><span>' + TA.esc(bt.name) + '</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">' + TA.esc(bt.name) + '</div>' +
        '<div class="page-sub">' + TA.esc(bt.pool) + ' · ' + TA.esc(bt.freq) + '调仓 · ' + TA.esc(bt.range) +
          ' · 初始 ' + fmt.money(bt.init) + (running ? ' · <span class="tag warn">运行中</span>' : '') + '</div>' +
      '</div><div class="page-actions">' +
        '<button class="btn btn-soft" id="credBtn">' + TA.icon('shield') + '可信度体检</button>' +
        '<button class="btn btn-default" id="toSim">' + TA.icon('wallet') + '加入模拟跟踪</button>' +
        '<button class="btn btn-primary" id="exportBtn">' + TA.icon('download') + '导出报告</button>' +
      '</div></div>';

    html += '<a class="bt-report-verdict ' + reportCred.level + '" href="#/backtest/credibility/' + id + '">' +
      '<span class="bt-rv-icon">' + TA.icon('shield', 'lg') + '</span>' +
      '<span class="bt-rv-main"><span class="text-xs muted">本次验证结论</span><b>' + reportVerdict + '</b>' +
        '<small>可信度综合 ' + reportCred.total + ' / 100' +
          (reportRiskCount ? ' · ' + reportRiskCount + ' 项需要重点检查' : ' · 暂无明显异常项') + '</small></span>' +
      '<span class="bt-rv-metric"><small>最大回撤</small><b class="down">' + (m.mdd != null ? m.mdd.toFixed(1) + '%' : '—') + '</b></span>' +
      '<span class="bt-rv-score"><small>' + credText(reportCred.level) + '可信度</small><b>' + reportCred.total + '</b></span>' +
      '<span class="bt-rv-link">查看完整体检' + TA.icon('chevronRight') + '</span></a>';

    html += '<div class="stat-grid g6">' +
      TA.table.stat('总收益', pct(m.total), '相对基准 ' + (m.alpha != null ? pct(m.alpha) : '—'), dirClass(m.total)) +
      TA.table.stat('年化', pct(m.annual), '', dirClass(m.annual)) +
      TA.table.stat('最大回撤', (m.mdd != null ? m.mdd.toFixed(1) + '%' : '—'), '', 'down') +
      TA.table.stat('夏普', (m.sharpe != null ? m.sharpe.toFixed(2) : '—'), '', dirClass(m.sharpe)) +
      TA.table.stat('胜率', (m.winRate != null ? m.winRate.toFixed(1) + '%' : '—'), '', dirClass(m.winRate - 50)) +
      TA.table.stat('换手率', (m.turnover != null ? m.turnover + '%' : '—'), '超额 ' + (m.alpha != null ? pct(m.alpha) : '—'), dirClass(m.alpha)) +
    '</div>';

    if (running) {
      html += '<div class="notice warn mt16"><span class="n-icon">' + TA.icon('clock') + '</span>' +
        '<div>该回测仍在运行中，下方为已产出的中间结果预览。</div></div>';
    }

    html += '<div class="card mt16"><div class="card-head"><span class="ct">收益曲线</span>' +
      '<span class="ch-hint">策略净值 vs 基准（沪深300）</span>' +
      '<span class="spacer"></span><span class="legend"><i class="lg-dot brand"></i>策略<i class="lg-dot muted2"></i>基准</span></div>' +
      '<div class="card-body"><div id="eqChart" style="height:280px"></div></div></div>';

    html += '<div class="card mt16"><div class="card-head"><span class="ct">明细分析</span></div>' +
      '<div class="card-body" style="padding-top:0">' +
      '<div class="tabs" id="rpTabs" style="margin-top:14px">' +
        '<div class="tab active" data-t="year">年度收益</div>' +
        '<div class="tab" data-t="month">月度收益</div>' +
        '<div class="tab" data-t="hold">持仓明细</div>' +
        '<div class="tab" data-t="trade">交易明细</div>' +
        '<div class="tab" data-t="industry">行业分布</div>' +
        '<div class="tab" data-t="contrib">个股贡献榜</div>' +
      '</div>' +
      '<div id="rpTabBody"></div>' +
      '</div></div>';

    html += '<div class="notice mt16"><span class="n-icon">' + TA.icon('info') + '</span>' +
      '<div><b>不构成投资建议。</b>以上为历史回测模拟结果，存在样本偏差与过拟合风险；' +
      '实盘收益可能与回测差异较大。数据来源为本地模拟引擎，未接入真实行情与成交。</div></div>';

    return {
      html: html,
      mount: function (root) {
        TA.charts.line(root.querySelector('#eqChart'), {
          height: 280,
          series: [
            { name: '策略', data: bt.equity, color: 'var(--brand)', area: true },
            { name: '基准', data: bt.benchmark, color: 'var(--muted-2)', dash: true }
          ],
          labels: bt.labels, formatY: function (v) { return (v).toFixed(2); }
        });

        function renderTab(key) {
          var body = root.querySelector('#rpTabBody');
          if (key === 'year') {
            body.innerHTML = '<div id="yearChart" style="height:240px;margin-top:8px"></div>';
            TA.charts.bars(body.querySelector('#yearChart'), {
              values: bt.yearly.map(function (x) { return x.v; }),
              labels: bt.yearly.map(function (x) { return x.year; }),
              height: 240, colors: bt.yearly.map(function (x) { return x.v >= 0 ? 'var(--up)' : 'var(--down)'; })
            });
          } else if (key === 'month') {
            body.innerHTML = '<div id="monthChart" style="height:240px;margin-top:8px"></div>';
            TA.charts.bars(body.querySelector('#monthChart'), {
              values: bt.monthly.map(function (x) { return x.v; }),
              labels: bt.monthly.map(function (x) { return x.m; }),
              height: 240, colors: bt.monthly.map(function (x) { return x.v >= 0 ? 'var(--up)' : 'var(--down)'; })
            });
          } else if (key === 'hold') {
            body.innerHTML = '<div id="holdTable"></div>';
            TA.table.render(body.querySelector('#holdTable'), {
              rowKey: 'code', rows: bt.holdings, pageSize: 8,
              columns: [
                { key: 'name', title: '名称 / 代码', html: function (r) { return '<div class="cell-name"><span class="nm">' + TA.esc(r.name) + '</span><span class="cd">' + r.code + '</span></div>'; } },
                { key: 'weight', title: '权重', align: 'right', format: function (r) { return r.weight + '%'; } },
                { key: 'pnl', title: '贡献', align: 'right', html: function (r) { return '<span class="' + dirClass(r.pnl) + '">' + fmt.sign(r.pnl, 1) + '%</span>'; } }
              ],
              onRowClick: function (r) { TA.router.go('/stock/' + r.code); }
            });
          } else if (key === 'trade') {
            body.innerHTML = '<div id="tradeTable"></div>';
            TA.table.render(body.querySelector('#tradeTable'), {
              rowKey: 'code', rows: bt.trades, pageSize: 10,
              columns: [
                { key: 'name', title: '名称 / 代码', html: function (r) { return '<div class="cell-name"><span class="nm">' + TA.esc(r.name) + '</span><span class="cd">' + r.code + '</span></div>'; } },
                { key: 'buyDate', title: '买入日期', sortable: true },
                { key: 'buyPrice', title: '买入价', align: 'right', sortable: true, format: function (r) { return fmt.num(r.buyPrice); } },
                { key: 'sellDate', title: '卖出日期', sortable: true },
                { key: 'sellPrice', title: '卖出价', align: 'right', sortable: true, format: function (r) { return fmt.num(r.sellPrice); } },
                { key: 'holdDays', title: '持仓天数', align: 'right', sortable: true },
                { key: 'pnl', title: '盈亏', align: 'right', sortable: true, html: function (r) { return '<span class="' + dirClass(r.pnl) + '">' + fmt.sign(r.pnl, 1) + '%</span>'; } }
              ],
              onRowClick: function (r) { TA.router.go('/stock/' + r.code); }
            });
          } else if (key === 'industry') {
            body.innerHTML = '<div class="row gap16 wrap"><div style="flex:1;min-width:240px"><div id="indChart" style="height:240px"></div></div>' +
              '<div style="flex:1;min-width:200px" id="indLegend"></div></div>';
            TA.charts.donut(body.querySelector('#indChart'), {
              height: 240,
              items: bt.industry.map(function (x, i) {
                return { name: x.name, value: x.value, color: TA.charts.colors.palette[i % TA.charts.colors.palette.length] };
              }),
              center: { value: bt.industry.length + '', label: '个行业' }
            });
            body.querySelector('#indLegend').innerHTML = '<div class="text-sm bold mb8">行业分布</div>' +
              bt.industry.map(function (x, i) {
                return '<div class="row between text-sm" style="padding:4px 0"><span><i class="lg-dot" style="background:' + TA.charts.colors.palette[i % TA.charts.colors.palette.length] + '"></i>' + TA.esc(x.name) + '</span><span class="muted">' + x.value + '%</span></div>';
              }).join('');
          } else if (key === 'contrib') {
            body.innerHTML = '<div id="contribChart" style="height:260px;margin-top:8px"></div>';
            var sorted = bt.holdings.slice().sort(function (a, b) { return b.pnl - a.pnl; }).slice(0, 10);
            TA.charts.bars(body.querySelector('#contribChart'), {
              values: sorted.map(function (x) { return x.pnl; }),
              labels: sorted.map(function (x) { return x.name; }),
              height: 260, colors: sorted.map(function (x) { return x.pnl >= 0 ? 'var(--up)' : 'var(--down)'; })
            });
          }
        }

        renderTab('year');

        TA.on(root, 'click', '#rpTabs .tab', function (e, t) {
          root.querySelectorAll('#rpTabs .tab').forEach(function (x) { x.classList.toggle('active', x === t); });
          renderTab(t.getAttribute('data-t'));
        });

        TA.on(root, 'click', '#credBtn', function () { TA.router.go('/backtest/credibility/' + id); });
        TA.on(root, 'click', '#toSim', function () { TA.router.go('/trade'); });
        TA.on(root, 'click', '#exportBtn', function () {
          var cols = [
            { title: '代码', key: 'code' },
            { title: '名称', key: 'name' },
            { title: '买入日期', key: 'buyDate' },
            { title: '买入价', key: 'buyPrice', format: function (r) { return fmt.num(r.buyPrice); } },
            { title: '卖出日期', key: 'sellDate' },
            { title: '卖出价', key: 'sellPrice', format: function (r) { return fmt.num(r.sellPrice); } },
            { title: '持仓天数', key: 'holdDays' },
            { title: '盈亏(%)', key: 'pnl', csv: function (r) { return r.pnl + '%'; } }
          ];
          TA.table.exportCsv(bt.trades, cols, '回测报告-' + bt.name);
        });
      }
    };
  };

  /* ==========================================================
     4.4 可信度体检
     ========================================================== */
  P.backtestCred = function (params) {
    var id = params.id;
    var bt = getBacktest(id);
    if (!bt) {
      return { html: '<div class="crumbs"><a href="#/backtest">回测</a></div>' +
        '<div class="notice danger mt16"><span class="n-icon">' + TA.icon('alert') + '</span><div>未找到该回测（' + TA.esc(id) + '）。</div></div>' };
    }
    var cred = bt.credibility || TA.mock.credibility(1);
    var total = cred.total, level = cred.level;
    var suspicious = cred.items.filter(function (x) { return x.score < 60; }).length;
    var verdict = suspicious > 0
      ? '这个结果有 ' + suspicious + ' 处值得怀疑，别急着下结论。'
      : '各项指标看起来都还稳，但仍建议先在模拟盘验证。';

    var html =
      '<div class="crumbs"><a href="#/backtest">回测</a><span class="sep">/</span>' +
        '<a href="#/backtest/report/' + id + '">' + TA.esc(bt.name) + '</a><span class="sep">/</span><span>可信度体检</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">可信度体检</div>' +
        '<div class="page-sub">专门回答一个问题：<b>这份漂亮曲线，有多少是运气？</b></div>' +
      '</div><div class="page-actions">' +
        '<a class="btn btn-default" href="#/backtest/report/' + id + '">' + TA.icon('barChart') + '返回报告</a>' +
      '</div></div>';

    // 顶部仪表
    html += '<div class="card mb16"><div class="card-body"><div class="bt-cred-top">' +
      '<div class="bt-gauge"><div id="gaugeBox" style="height:150px"></div></div>' +
      '<div class="bt-cred-verdict">' +
        '<div class="row gap8"><span class="tag ' + (level === 'high' ? 'green' : (level === 'low' ? 'red' : 'warn')) + '">' + credText(level) + '可信度</span>' +
          '<span class="text-xs muted">评级综合分 ' + total + ' / 100</span></div>' +
        '<div class="bt-cred-headline">' + verdict + '</div>' +
        '<div class="text-sm muted">综合 ' + cred.items.length + ' 个维度：样本内外对比、试验次数、参数敏感性、复杂度。' +
          '分数越高，说明结果越可能是「真本事」而非「恰好押中」。</div>' +
      '</div></div></div></div>';

    // 四维卡片
    html += '<div class="grid grid-2 bt-dim-grid">' +
      cred.items.map(function (it) {
        var isTrial = it.key === '试验次数';
        return '<div class="card bt-dim-card">' +
          '<div class="card-head"><span class="ct">' + TA.esc(it.key) + '</span>' +
            '<span class="spacer"></span><span class="tag ' + (it.score >= 75 ? 'green' : (it.score >= 55 ? 'warn' : 'red')) + '">' + it.score + ' 分</span></div>' +
          '<div class="card-body">' +
            '<div class="progress mt8"><div class="bar ' + (it.score >= 75 ? 'ok' : (it.score >= 55 ? 'warn' : 'bad')) + '" style="width:' + it.score + '%"></div></div>' +
            '<div class="text-sm muted mt12" style="line-height:1.7">' + TA.esc(it.desc) + '</div>' +
            (isTrial ? '<div class="notice warn mt12"><span class="n-icon">' + TA.icon('alert') + '</span>' +
              '<div>你一共试了 <b>' + cred.trials + '</b> 组参数。试得越多，挑出的「最好的那组」越可能只是<b>运气好</b>——就像抛硬币 100 次总会出现一段全是正面。</div></div>' : '') +
          '</div></div>';
      }).join('') +
    '</div>';

    // 参数敏感性热力矩阵
    html += '<div class="card mt16"><div class="card-head"><span class="ct">参数敏感性热力矩阵</span>' +
      '<span class="ch-hint">行 = 持仓数，列 = 参数组合，颜色越红收益越高、越绿越低</span></div>' +
      '<div class="card-body"><div id="matrixBox" style="height:240px"></div>' +
      '<div class="bt-matrix-note">' +
        '<b>怎么看：</b>如果格子颜色乱跳、稍微改一点参数收益就天差地别，说明策略很「脆」，换个市场就可能失灵；' +
        '如果整片颜色比较均匀、偏绿也不崩，反而更可信。本图展示在不同持仓数与参数档位下的年化收益差异。' +
      '</div></div></div>';

    // 结论与建议
    var advice, nextHint;
    if (level === 'high') { advice = '分数较高，策略有一定可信度。可以先用<b>小仓位</b>试水，边跑边观察。'; nextHint = '小仓位试水，严格控制单票比例。'; }
    else if (level === 'low') { advice = '分数偏低，这份结果很可能是<b>过拟合或运气</b>。建议<b>不要上真钱</b>，先回到策略改参数重跑。'; nextHint = '暂不建议实盘，优先排查过拟合。'; }
    else { advice = '分数中等，不算差但也不够稳。建议<b>延长样本外观察期</b>，用没参与调参的数据再验证一遍。'; nextHint = '延长样本外，谨慎对待。'; }

    html += '<div class="card mt16"><div class="card-head"><span class="ct">结论与建议</span></div>' +
      '<div class="card-body">' +
        '<div class="bt-advice ' + (level === 'high' ? 'ok' : (level === 'low' ? 'bad' : 'mid')) + '">' + advice + '</div>' +
        '<div class="row gap8 mt16">' +
          '<button class="btn btn-primary" id="goSim">' + TA.icon('wallet') + '加入模拟跟踪</button>' +
          '<button class="btn btn-default" id="rerun">' + TA.icon('refresh') + '改参数重跑</button>' +
          '<span class="spacer"></span>' +
          '<span class="text-xs muted">' + nextHint + '</span>' +
        '</div>' +
      '</div></div>';

    html += '<div class="notice mt16"><span class="n-icon">' + TA.icon('info') + '</span>' +
      '<div>可信度体检仅基于回测本身的统计特征给出风险提示，<b>不构成投资建议</b>。任何高分都不保证未来盈利。</div></div>';

    return {
      html: html,
      mount: function (root) {
        TA.charts.gauge(root.querySelector('#gaugeBox'), {
          value: total, max: 100, label: String(total), sub: '综合可信度',
          color: credColor(level)
        });
        TA.charts.matrix(root.querySelector('#matrixBox'), {
          matrix: cred.matrix.data,
          xLabels: cred.matrix.xs,
          yLabels: cred.matrix.ys
        });
        TA.on(root, 'click', '#goSim', function () { TA.router.go('/trade'); });
        TA.on(root, 'click', '#rerun', function () { TA.router.go('/backtest/new' + (bt.strategyId ? '?strategy=' + bt.strategyId : '')); });
      }
    };
  };

  /* ==========================================================
     4.5 策略对比
     ========================================================== */
  var CMP_METRICS = [
    { key: 'total', title: '总收益', fmt: function (v) { return pct(v); } },
    { key: 'annual', title: '年化', fmt: function (v) { return pct(v); } },
    { key: 'mdd', title: '最大回撤', fmt: function (v) { return v.toFixed(1) + '%'; } },
    { key: 'sharpe', title: '夏普', fmt: function (v) { return v.toFixed(2); } },
    { key: 'winRate', title: '胜率', fmt: function (v) { return v.toFixed(1) + '%'; } },
    { key: 'turnover', title: '换手率', fmt: function (v) { return v + '%'; } }
  ];

  P.backtestCompare = function () {
    var q = parseHashQuery();
    var all = TA.store.backtests();
    if (q.ids) {
      compareSel = q.ids.split(',').filter(function (x) { return x; });
    } else if (!compareSel.length && all.length) {
      compareSel = all.slice(0, 2).map(function (x) { return x.id; });
    }

    var html =
      '<div class="crumbs"><a href="#/backtest">回测</a><span class="sep">/</span><span>策略对比</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">策略对比</div>' +
        '<div class="page-sub">并排比较多个回测的核心指标与收益曲线（最多选 4 个）</div>' +
      '</div><div class="page-actions">' +
        '<a class="btn btn-default" href="#/backtest/new">' + TA.icon('plus') + '新建回测</a>' +
      '</div></div>';

    html += '<div class="bt-compare-layout">' +
      '<div class="card bt-sel-panel"><div class="card-head"><span class="ct">选择回测</span>' +
        '<span class="ch-hint">已选 ' + compareSel.length + '/4</span></div>' +
        '<div class="card-body flush"><div class="bt-sel-list" id="selList">' +
          all.map(function (b) {
            var on = compareSel.indexOf(b.id) >= 0;
            return '<div class="bt-sel-card' + (on ? ' selected' : '') + '" data-id="' + b.id + '">' +
              '<span class="bt-check">' + (on ? TA.svg('check') : '') + '</span>' +
              '<span class="bt-sel-main"><span class="nm">' + TA.esc(b.name) + '</span>' +
                '<span class="cd muted">' + TA.esc(b.pool) + ' · ' + pct((b.metrics || {}).total) + '</span></span>' +
              (on ? '<span class="tag green">已选</span>' : '<span class="tag gray">可选</span>') +
            '</div>';
          }).join('') +
        '</div></div></div>' +
      '<div class="bt-cmp-result" id="cmpResult"></div>' +
    '</div>';

    return {
      html: html,
      mount: function (root) {
        function renderResult() {
          var sel = compareSel.map(function (id) {
            for (var i = 0; i < all.length; i++) { if (all[i].id === id) return all[i]; }
            return null;
          }).filter(function (x) { return x; });

          var box = root.querySelector('#cmpResult');
          if (sel.length < 2) {
            box.innerHTML = TA.ui.empty({
              icon: 'gitBranch', title: '至少选择 2 个回测',
              desc: '在左侧勾选至少 2 个回测，即可并排比较指标并叠加收益曲线。'
            });
            return;
          }

          // 最优值：每行取最大（回撤为负，最大=最浅，视为更优）
          var best = {};
          CMP_METRICS.forEach(function (mt) {
            var vals = sel.map(function (b) { return (b.metrics || {})[mt.key]; });
            best[mt.key] = Math.max.apply(null, vals);
          });

          var table = '<div class="table-wrap mb16"><table class="tbl"><thead><tr>' +
            '<th>指标</th>' + sel.map(function (b) {
              return '<th>' + TA.esc(b.name) + '</th>';
            }).join('') + '</tr></thead><tbody>' +
            CMP_METRICS.map(function (mt) {
              return '<tr><td class="muted">' + mt.title + '</td>' + sel.map(function (b) {
                var v = (b.metrics || {})[mt.key];
                var isBest = (v === best[mt.key]);
                return '<td class="num ' + (isBest ? 'bt-best' : '') + '">' + mt.fmt(v) + (isBest ? ' <span class="tag green">最优</span>' : '') + '</td>';
              }).join('') + '</tr>';
            }).join('') + '</tbody></table></div>';

          var chart = '<div class="card"><div class="card-head"><span class="ct">收益曲线叠加</span>' +
            '<span class="ch-hint">策略净值（起点归一化到 1）</span></div>' +
            '<div class="card-body"><div id="cmpChart" style="height:280px"></div></div></div>';

          box.innerHTML = table + chart;

          var palette = TA.charts.colors.palette;
          TA.charts.line(box.querySelector('#cmpChart'), {
            height: 280,
            series: sel.map(function (b, i) {
              return { name: b.name, data: b.equity, color: palette[i % palette.length] };
            }),
            labels: sel[0].labels, formatY: function (v) { return v.toFixed(2); }
          });
        }

        TA.on(root, 'click', '.bt-sel-card', function (e, t) {
          var id = t.getAttribute('data-id');
          var idx = compareSel.indexOf(id);
          if (idx >= 0) { compareSel.splice(idx, 1); }
          else {
            if (compareSel.length >= 4) { TA.ui.toast({ title: '最多对比 4 个回测', type: 'warn' }); return; }
            compareSel.push(id);
          }
          root.querySelectorAll('.bt-sel-card').forEach(function (c) {
            var on = compareSel.indexOf(c.getAttribute('data-id')) >= 0;
            c.classList.toggle('selected', on);
            c.querySelector('.bt-check').innerHTML = on ? TA.svg('check') : '';
            var tag = c.querySelector('.tag');
            tag.className = 'tag ' + (on ? 'green' : 'gray');
            tag.textContent = on ? '已选' : '可选';
          });
          root.querySelector('.ch-hint').textContent = '已选 ' + compareSel.length + '/4';
          renderResult();
        });

        renderResult();
      }
    };
  };

  /* 原生 JupyterLab 启动入口：这里只展示连接状态，编辑器由 Lab 提供。 */
  P.backtestCode = function (params) {
    var id = params.id;
    var record = TA.store.backtests().filter(function (item) { return item.id === id; })[0];
    return {
      html: '<div class="bt-lab-entry" id="btLabWorkspace"><header class="bt-lab-head"><div><a href="#/backtest">' + TA.icon('arrowLeft', 'sm') +
        '返回我的回测</a><h1>代码查看</h1><p>' + TA.esc(record ? record.name : id) + '</p></div><div class="bt-lab-tools"><span class="bt-lab-label">JUPYTERLAB · NOTEBOOK</span><a class="btn btn-default btn-sm" id="btLabStandalone" target="_blank" rel="noopener" hidden>独立窗口打开</a></div></header>' +
        '<section class="bt-lab-connection" aria-labelledby="btLabTitle"><div class="bt-lab-mark" aria-hidden="true">' + TA.icon('fileText', 'lg') + '</div>' +
        '<h2 id="btLabTitle">正在打开 JupyterLab</h2><p id="btLabStatus" role="status">正在查找这次回测对应的 Notebook…</p>' +
        '<div class="bt-lab-meta"><span>回测 ID<strong>' + TA.esc(id) + '</strong></span><span>编辑器<strong>原生 JupyterLab</strong></span>' +
        '<span>文件格式<strong>.ipynb</strong></span></div>' +
        '<p class="bt-lab-note">接入后直接进入完整的 JupyterLab 工作台，查看代码、参数和运行输出。</p>' +
        '<div class="bt-lab-actions"><button class="btn btn-default" id="btLabRetry" disabled>重新连接</button><a class="btn btn-primary" href="#/backtest">返回回测列表</a></div></section><div class="bt-lab-host" id="btLabHost"></div></div>',
      mount: function (root) {
        // main 会被路由复用；只允许当前页面实例及其最新请求挂载 Lab。
        var workspace = root.querySelector('#btLabWorkspace');
        var host = root.querySelector('#btLabHost');
        var requestVersion = 0;
        var retry = root.querySelector('#btLabRetry');
        function openLab() {
          var version = ++requestVersion;
          retry.disabled = true;
          root.querySelector('#btLabTitle').textContent = '正在打开 JupyterLab';
          root.querySelector('#btLabStatus').textContent = '正在查找这次回测对应的 Notebook…';
          TA.services.call('backtest.lab.open', { backtestId: id }).then(function (result) {
            if (!workspace.isConnected || version !== requestVersion) return;
            if (!result || result.status !== 'ready' || result.backtestId !== id || !result.launchUrl) {
              throw new Error(result && result.message || '这次回测尚未关联可用的 Notebook');
            }
            var url = new URL(result.launchUrl, location.href);
            if (url.origin !== location.origin || !/^\/(?:jupyter\/)?lab\//.test(url.pathname) || url.username || url.password) {
              throw new Error('JupyterLab 地址配置无效，请检查后端配置');
            }
            workspace.classList.add('ready');
            var frame = document.createElement('iframe');
            frame.className = 'bt-lab-frame';
            frame.title = '原生 JupyterLab Notebook';
            frame.src = url.href;
            host.replaceChildren(frame);
            var standalone = root.querySelector('#btLabStandalone');
            standalone.href = url.href;
            standalone.hidden = false;
          }).catch(function (error) {
            if (!workspace.isConnected || version !== requestVersion) return;
            root.querySelector('#btLabTitle').textContent = 'JupyterLab 尚未就绪';
            root.querySelector('#btLabStatus').textContent = error.code === 'HTTP_404'
              ? 'JupyterLab 连接接口尚未接入，当前演示回测暂无实际执行的 Notebook。'
              : error.message || '连接失败，请稍后重试';
            retry.disabled = false;
          });
        }
        retry.addEventListener('click', openLab);
        openLab();
      }
    };
  };

})(window);
