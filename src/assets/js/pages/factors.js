/* ==========================================================
   pages/factors.js — 因子库 / 自己定义信号 / AI 帮我挖 / 信号组合 / 我的因子库
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA, fmt = TA.fmt;
  var P = TA.pages = TA.pages || {};

  function head(title, sub, actions) {
    return '<div class="page-head"><div class="ph-left">' +
      '<div class="page-title">' + title + '</div>' +
      '<div class="page-sub">' + sub + '</div>' +
      '</div><div class="page-actions">' + (actions || '') + '</div></div>';
  }
  function crumbs(cur) {
    return '<div class="crumbs"><a href="#/factors">因子工坊</a><span class="sep">/</span><span>' + cur + '</span></div>';
  }

  /* ==========================================================
     3.1 因子库
     ========================================================== */
  var libState = { cat: '全部', kw: '', sort: 'ic' };

  P.factors = function () {
    var cats = ['全部'].concat(TA.mock.factorCategories());

    var html = head('因子库',
      '每个' + TA.term('因子', '选股信号（因子）') + '都带一张体检报告 · 先看清再决定要不要用',
      '<a class="btn btn-default" href="#/factors/builder">' + TA.icon('tool') + '自己定义信号</a>' +
      '<a class="btn btn-default" href="#/factors/ai">' + TA.icon('sparkles') + 'AI 帮我挖</a>' +
      '<a class="btn btn-primary" href="#/factors/mine">' + TA.icon('bookmark') + '我的因子库</a>');

    html += '<div class="f-filters">' +
      '<div class="chip-wrap" id="fCats">' +
        cats.map(function (c) {
          return '<span class="chip ' + (libState.cat === c ? 'active' : '') + '" data-cat="' + c + '">' + c + '</span>';
        }).join('') +
      '</div>' +
      '<input class="input f-filter-search" id="fKw" placeholder="搜索信号名称或逻辑" value="' + TA.esc(libState.kw) + '">' +
      '<label class="f-sort">排序' +
        '<select class="select" id="fSort">' +
          [['ic', '按 IC'], ['annual', '按年化'], ['hot', '按热度'], ['turnover', '按换手']].map(function (s) {
            return '<option value="' + s[0] + '"' + (libState.sort === s[0] ? ' selected' : '') + '>' + s[1] + '</option>';
          }).join('') +
        '</select></label>' +
      '</div>';

    html += '<div id="fGrid" class="f-grid"></div>';

    return {
      html: html,
      mount: function (root) {
        function list() {
          var ls = TA.mock.factors().filter(function (f) {
            if (libState.cat !== '全部' && f.category !== libState.cat) return false;
            if (libState.kw) {
              var kw = libState.kw.toLowerCase();
              if ((f.name + f.desc).toLowerCase().indexOf(kw) < 0) return false;
            }
            return true;
          });
          var k = libState.sort;
          return ls.sort(function (a, b) { return b[k] - a[k]; });
        }

        function render() {
          var ls = list();
          root.querySelector('#fGrid').innerHTML = ls.length ? ls.map(function (f) {
            var spark = TA.charts.spark(
              TA.mock.series(TA.hash(f.id), 24, { start: 100, drift: f.annual / 6000, vol: .02 }),
              f.annual >= 0 ? 'var(--up)' : 'var(--down)', 92, 24);
            return '<div class="f-fcard" data-f="' + f.id + '">' +
              '<div class="fc-head"><div class="fc-title">' +
                '<div class="fc-name">' + TA.esc(f.name) + '</div>' +
                '<div class="fc-desc">' + TA.esc(f.desc) + '</div>' +
              '</div>' +
              '<span class="tag gray">' + TA.esc(f.category) + '</span></div>' +
              '<div class="fc-spark"><span>近三年衰减</span>' + spark +
                '<span class="' + fmt.dir(f.decay[2] - f.decay[0]) + '">' + fmt.pct(f.decay[2] - f.decay[0], 1) + '</span></div>' +
              '<div class="fc-metrics">' +
                '<div class="m"><div class="k">IC</div><div class="v">' + f.ic.toFixed(4) + '</div></div>' +
                '<div class="m"><div class="k">年化</div><div class="v ' + fmt.dir(f.annual) + '">' + fmt.pct(f.annual, 1) + '</div></div>' +
                '<div class="m"><div class="k">最大回撤</div><div class="v down">' + f.drawdown.toFixed(1) + '%</div></div>' +
                '<div class="m"><div class="k">换手率</div><div class="v">' + f.turnover + '%</div></div>' +
              '</div>' +
              '<div class="fc-foot">' +
                '<span class="tag outline">' + TA.esc(f.source) + '</span>' +
                '<span class="text-xs muted-2">' + TA.icon('flame', 'sm') + ' ' + f.hot + '</span>' +
                '<span class="spacer"></span>' +
                '<label class="switch" data-toggle="' + f.id + '"><input type="checkbox"' + (f.status === 'on' ? ' checked' : '') + '><span class="track"></span></label>' +
              '</div>' +
            '</div>';
          }).join('') : TA.ui.empty({ icon: 'flask', title: '没有匹配的信号', desc: '换个分类或关键词试试。' });
        }

        render();

        TA.on(root, 'click', '#fCats .chip', function (e, t) {
          libState.cat = t.getAttribute('data-cat');
          root.querySelectorAll('#fCats .chip').forEach(function (c) { c.classList.toggle('active', c === t); });
          render();
        });
        root.querySelector('#fKw').addEventListener('input', function (e) { libState.kw = e.target.value; render(); });
        root.querySelector('#fSort').addEventListener('change', function (e) { libState.sort = e.target.value; render(); });

        TA.on(root, 'click', '[data-toggle]', function (e, t) {
          e.stopPropagation();
          var id = t.getAttribute('data-toggle');
          var f = TA.mock.factors().filter(function (x) { return x.id === id; })[0];
          if (f) f.status = f.status === 'on' ? 'off' : 'on';
          TA.ui.toast({ title: (f.status === 'on' ? '已启用 ' : '已停用 ') + f.name, type: 'info', duration: 1600 });
        });

        TA.on(root, 'click', '.f-fcard', function (e, t) {
          var f = TA.mock.factors().filter(function (x) { return x.id === t.getAttribute('data-f'); })[0];
          if (!f) return;
          openDetail(f);
        });
      }
    };
  };

  function openDetail(f) {
    var eq = TA.mock.series(TA.hash('eq' + f.id), 180, { start: 1, drift: f.annual / 25000, vol: .01 });
    var bm = TA.mock.series(TA.hash('bm' + f.id), 180, { start: 1, drift: .0002, vol: .009 });
    TA.ui.drawer({
      title: f.name, size: 'lg',
      sub: f.category + ' · ' + f.source + ' · 更新于 ' + f.updated,
      body:
        '<div class="f-detail-sec"><div class="ds-title"><span class="ds-line"></span>信号逻辑</div>' +
          '<div class="text-sm muted" style="line-height:1.8">' + TA.esc(f.desc) + '</div>' +
          '<div class="f-meta-row mt12">' +
            '<span>IC <b>' + f.ic.toFixed(4) + '</b></span><span>IR <b>' + f.ir + '</b></span>' +
            '<span>夏普 <b>' + f.sharpe + '</b></span><span>胜率 <b>' + f.winRate + '%</b></span>' +
          '</div></div>' +
        '<div class="f-detail-sec"><div class="ds-title"><span class="ds-line"></span>历史表现（相对基准）</div>' +
          '<div id="fdChart" style="height:200px"></div></div>' +
        '<div class="f-detail-sec"><div class="ds-title"><span class="ds-line"></span>近三年衰减趋势</div>' +
          '<div id="fdDecay" style="height:150px"></div>' +
          '<div class="text-xs muted mt8">逐年 IC 均值：' + f.decay.map(function (d) { return d.toFixed(2); }).join(' → ') +
            '，' + (f.decay[2] < f.decay[0] ? '呈衰减趋势，注意信号拥挤风险' : '保持稳定') + '</div></div>' +
        '<div class="f-detail-sec"><div class="ds-title"><span class="ds-line"></span>适用环境</div>' +
          '<div class="f-env">' + f.env.map(function (x) { return '<span class="tag">' + TA.esc(x) + '</span>'; }).join('') + '</div></div>' +
        '<div class="f-detail-sec"><div class="ds-title"><span class="ds-line"></span>相似信号</div>' +
          '<div class="f-similar">' + f.similar.map(function (x) { return '<span class="chip">' + TA.esc(x) + '</span>'; }).join('') + '</div>' +
          '<div class="text-xs muted mt8">同时用多个高度相似的信号，等于把鸡蛋放在同一个篮子里。</div></div>',
      foot:
        '<span class="mf-left">历史表现不代表未来，建议先小范围试用</span>' +
        '<button class="btn btn-default" onclick="TA.ui.close()">关闭</button>' +
        '<button class="btn btn-primary" id="fdCollect">收录到我的因子库</button>',
      onMount: function (node, close) {
        TA.charts.line(node.querySelector('#fdChart'), {
          height: 200,
          series: [
            { name: f.name, data: eq, color: 'var(--brand)', area: true },
            { name: '基准', data: bm, color: 'var(--muted-2)', dash: true }
          ],
          labels: TA.mock.labels(180), formatY: function (v) { return v.toFixed(2); }
        });
        TA.charts.bars(node.querySelector('#fdDecay'), {
          height: 150,
          values: f.decay, labels: ['2024', '2025', '2026'],
          formatY: function (v) { return v.toFixed(1); }
        });
        node.querySelector('#fdCollect').addEventListener('click', function () {
          var mine = TA.store.myFactors();
          if (mine.some(function (m) { return m.name === f.name; })) {
            TA.ui.toast({ title: '已经在你的因子库里了', type: 'info' }); return;
          }
          mine.push({
            id: TA.uid('mf'), name: f.name, category: f.category, desc: f.desc,
            expr: f.name + '（系统预置）',
            ic: f.ic, annual: f.annual, drawdown: f.drawdown, sharpe: f.sharpe, turnover: f.turnover,
            source: '因子库收录', status: 'on', version: 1,
            created: fmt.date(new Date()), updated: fmt.date(new Date())
          });
          TA.store.saveMyFactors(mine);
          TA.shell.refreshSidebarBadges();
          TA.ui.toast({ title: '已收录「' + f.name + '」', type: 'success' });
          close();
        });
      }
    });
  }

  /* ==========================================================
     3.2 自己定义信号
     ========================================================== */
  var IND_GROUPS = [
    { label: '行情', items: [['OPEN', '开盘价'], ['HIGH', '最高价'], ['LOW', '最低价'], ['CLOSE', '收盘价'], ['VOLUME', '成交量'], ['AMOUNT', '成交额']] },
    { label: '均线', items: [['MA5', '5 日均线'], ['MA10', '10 日均线'], ['MA20', '20 日均线'], ['MA60', '60 日均线']] },
    { label: '技术指标', items: [['RSI14', 'RSI(14)'], ['MACD', 'MACD'], ['KDJ_K', 'KDJ-K'], ['BOLL_UP', '布林上轨'], ['BOLL_LOW', '布林下轨']] },
    { label: '财务', items: [['PE', '市盈率'], ['PB', '市净率'], ['ROE', 'ROE'], ['REV_GROWTH', '营收增速'], ['PROFIT_GROWTH', '净利增速']] },
    { label: '资金', items: [['MAIN_INFLOW', '主力净流入'], ['NORTH_INFLOW', '北向资金'], ['MARGIN', '两融余额']] }
  ];
  var OPS = [
    { key: 'div', label: '÷ 除以', need: 'operand' },
    { key: 'mul', label: '× 乘以', need: 'operand' },
    { key: 'add', label: '+ 加上', need: 'operand' },
    { key: 'sub', label: '− 减去', need: 'operand' },
    { key: 'mean', label: '取 N 日均值', need: 'num' },
    { key: 'rank', label: '全市场排名', need: 'none' },
    { key: 'std', label: '标准化', need: 'none' },
    { key: 'gt', label: '大于 >', need: 'num' },
    { key: 'lt', label: '小于 <', need: 'num' }
  ];
  var TPL = {
    '缩量回踩': [
      { left: 'VOLUME', op: 'div', right: 'MEAN', num: 20 },
      { left: '$prev', op: 'lt', right: '', num: 0.6 }
    ],
    '动量排名': [
      { left: 'CLOSE', op: 'div', right: 'CLOSE', num: 20 },
      { left: '$prev', op: 'rank', right: '', num: 20 }
    ],
    '资金流入强度': [
      { left: 'MAIN_INFLOW', op: 'mean', right: '', num: 5 },
      { left: '$prev', op: 'std', right: '', num: 20 }
    ]
  };
  var buildState = { steps: [], name: '' };

  function labelOf(code) {
    if (!code) return '';
    if (code === 'MEAN') return '其 N 日均值';
    var found = null;
    IND_GROUPS.forEach(function (g) {
      g.items.forEach(function (it) { if (it[0] === code) found = it[1]; });
    });
    return found || code;
  }

  P.factorBuilder = function () {
    var html = crumbs('自己定义信号') +
      head('自己定义信号',
        '从基础指标出发，用加/减/乘/除/排名/取均值/比大小拼出你的信号 · 完全不依赖 AI',
        '<a class="btn btn-default" href="#/factors/mine">' + TA.icon('bookmark') + '我的因子库</a>' +
        '<a class="btn btn-ghost" href="#/factors/ai">' + TA.icon('sparkles') + '让 AI 帮我挖</a>');

    html += '<div class="f-builder-layout">' +
      '<div class="f-ind-panel"><div class="ip-head">基础指标</div><div class="ip-body">' +
        IND_GROUPS.map(function (g) {
          return '<div class="f-ind-group"><div class="ig-label">' + g.label + '</div>' +
            g.items.map(function (it) {
              return '<div class="f-ind-item" data-ind="' + it[0] + '">' +
                TA.icon('plus', 'sm') + '<span>' + TA.esc(it[1]) + '</span>' +
                '<span class="ii-code">' + it[0] + '</span></div>';
            }).join('') + '</div>';
        }).join('') +
      '</div></div>' +

      '<div>' +
        '<div class="f-templates"><span class="text-xs muted">从模板开始：</span>' +
          Object.keys(TPL).map(function (k) { return '<button class="chip" data-tpl="' + k + '">' + k + '</button>'; }).join('') +
        '</div>' +
        '<div class="f-pipeline" id="pipeline"></div>' +
      '</div>' +

      '<div class="f-expr-panel">' +
        '<div class="ep-head">生成的信号</div>' +
        '<div class="f-expr-box" id="exprBox">（还没有任何步骤）</div>' +
        '<div class="f-expr-meta" id="exprMeta"></div>' +
        '<div class="f-name-row"><input class="input" id="fbName" placeholder="给信号起个名字" value="' + TA.esc(buildState.name) + '"></div>' +
        '<div class="f-actions-row">' +
          '<button class="btn btn-default" id="fbRun">' + TA.icon('play') + '试跑</button>' +
          '<button class="btn btn-primary" id="fbSave">' + TA.icon('save') + '保存</button>' +
        '</div>' +
        '<div class="text-xs muted mt12">试跑用全市场数据快速估算信号表现，结果仅供演示；正式结论请到「策略回测」跑完整流程。</div>' +
      '</div>' +
    '</div>';

    return {
      html: html,
      mount: function (root) {
        function exprOf(steps) {
          var prev = null;
          steps.forEach(function (s) {
            var l = s.left === '$prev' ? prev : s.left;
            var o = OPS.filter(function (x) { return x.key === s.op; })[0] || OPS[0];
            var body;
            if (o.need === 'operand') {
              body = l + ' ' + ({ div: '/', mul: '*', add: '+', sub: '-' }[s.op]) + ' ' +
                (s.right === 'MEAN' ? 'MA(' + l + ',' + s.num + ')' : s.right);
            } else if (o.need === 'num') {
              body = s.op === 'mean' ? 'MA(' + l + ',' + s.num + ')' : l + ' ' + (s.op === 'gt' ? '>' : '<') + ' ' + s.num;
            } else {
              body = (s.op === 'rank' ? 'RANK' : 'ZSCORE') + '(' + l + ')';
            }
            prev = body;
          });
          return prev || '';
        }

        function readable(steps) {
          var out = [];
          steps.forEach(function (s) {
            var l = s.left === '$prev' ? '上一步结果' : labelOf(s.left);
            var o = OPS.filter(function (x) { return x.key === s.op; })[0];
            if (o.need === 'operand') out.push(l + ' ' + ({ div: '÷', mul: '×', add: '+', sub: '−' }[s.op]) + ' ' + (s.right === 'MEAN' ? '其 ' + s.num + ' 日均值' : labelOf(s.right)));
            else if (o.need === 'num') out.push(s.op === 'mean' ? l + ' 取 ' + s.num + ' 日均值' : l + (s.op === 'gt' ? ' 大于 ' : ' 小于 ') + s.num);
            else out.push((s.op === 'rank' ? '对 ' : '标准化 ') + l + (s.op === 'rank' ? ' 做全市场排名' : ''));
          });
          return out;
        }

        function render() {
          var box = root.querySelector('#pipeline');
          if (!buildState.steps.length) {
            box.innerHTML = '<div class="pl-empty">从左侧点选一个指标开始<br><span class="text-xs">例如：成交量 ÷ 成交量 20 日均值 &lt; 0.6（缩量）</span></div>';
          } else {
            var texts = readable(buildState.steps);
            box.innerHTML = buildState.steps.map(function (s, i) {
              var o = OPS.filter(function (x) { return x.key === s.op; })[0] || OPS[0];
              var leftOpts = (i === 0 ? '' : '<option value="$prev"' + (s.left === '$prev' ? ' selected' : '') + '>上一步结果</option>') +
                IND_GROUPS.map(function (g) {
                  return g.items.map(function (it) {
                    return '<option value="' + it[0] + '"' + (s.left === it[0] ? ' selected' : '') + '>' + TA.esc(it[1]) + '</option>';
                  }).join('');
                }).join('');
              var rightOpts = '<option value="MEAN"' + (s.right === 'MEAN' ? ' selected' : '') + '>其 N 日均值</option>' +
                IND_GROUPS.map(function (g) {
                  return g.items.map(function (it) {
                    return '<option value="' + it[0] + '"' + (s.right === it[0] ? ' selected' : '') + '>' + TA.esc(it[1]) + '</option>';
                  }).join('');
                }).join('');
              return '<div class="f-step">' +
                '<div class="st-head"><span class="st-no">第 ' + (i + 1) + ' 步</span>' +
                  '<span class="text-xs muted">' + TA.esc(texts[i]) + '</span>' +
                  '<span class="st-ops">' +
                    (i > 0 ? '<button class="st-op-btn" data-up="' + i + '" title="上移">' + TA.svg('arrowUp') + '</button>' : '') +
                    (i < buildState.steps.length - 1 ? '<button class="st-op-btn" data-down="' + i + '" title="下移">' + TA.svg('arrowDown') + '</button>' : '') +
                    '<button class="st-op-btn del" data-del="' + i + '" title="删除">' + TA.svg('trash') + '</button>' +
                  '</span></div>' +
                '<div class="st-row">' +
                  '<select class="select" data-k="left" data-i="' + i + '">' + leftOpts + '</select>' +
                  '<select class="select" data-k="op" data-i="' + i + '">' +
                    OPS.map(function (x) { return '<option value="' + x.key + '"' + (s.op === x.key ? ' selected' : '') + '>' + x.label + '</option>'; }).join('') +
                  '</select>' +
                  (o.need === 'operand' ? '<select class="select" data-k="right" data-i="' + i + '">' + rightOpts + '</select>' : '') +
                  ((o.need === 'num' || (o.need === 'operand' && s.right === 'MEAN')) ? '<input class="input st-num" type="number" data-k="num" data-i="' + i + '" value="' + s.num + '">' : '') +
                '</div>' +
                '<div class="st-note">' + (i === buildState.steps.length - 1 ? '最后一步通常是一个「比大小」，输出是否命中的判断' : '这一步的结果会传给下一步') + '</div>' +
              '</div>';
            }).join('');
          }
          root.querySelector('#exprBox').textContent = exprOf(buildState.steps) || '（还没有任何步骤）';
          root.querySelector('#exprMeta').innerHTML = buildState.steps.length ?
            '<span class="tag gray">' + buildState.steps.length + ' 步</span>' +
            '<span class="tag outline">' + (['gt', 'lt'].indexOf(buildState.steps[buildState.steps.length - 1].op) >= 0 ? '布尔信号' : '打分信号') + '</span>' +
            '<button class="btn btn-ghost btn-sm" id="fbClear">清空</button>' : '';
          var cl = root.querySelector('#fbClear');
          if (cl) cl.addEventListener('click', function () { buildState.steps = []; render(); });
        }

        render();

        TA.on(root, 'click', '[data-ind]', function (e, t) {
          buildState.steps.push({ left: t.getAttribute('data-ind'), op: 'div', right: 'MEAN', num: 20 });
          render();
        });
        TA.on(root, 'click', '[data-tpl]', function (e, t) {
          buildState.steps = JSON.parse(JSON.stringify(TPL[t.getAttribute('data-tpl')]));
          if (!buildState.name) { buildState.name = t.getAttribute('data-tpl'); root.querySelector('#fbName').value = buildState.name; }
          render();
        });
        TA.on(root, 'click', '[data-del]', function (e, t) { buildState.steps.splice(+t.getAttribute('data-del'), 1); render(); });
        TA.on(root, 'click', '[data-up]', function (e, t) {
          var i = +t.getAttribute('data-up'), s = buildState.steps[i];
          buildState.steps[i] = buildState.steps[i - 1]; buildState.steps[i - 1] = s; render();
        });
        TA.on(root, 'click', '[data-down]', function (e, t) {
          var i = +t.getAttribute('data-down'), s = buildState.steps[i];
          buildState.steps[i] = buildState.steps[i + 1]; buildState.steps[i + 1] = s; render();
        });
        root.addEventListener('change', function (e) {
          var k = e.target.getAttribute && e.target.getAttribute('data-k');
          if (!k) return;
          buildState.steps[+e.target.getAttribute('data-i')][k] = e.target.value;
          render();
        });
        root.addEventListener('input', function (e) {
          var k = e.target.getAttribute && e.target.getAttribute('data-k');
          if (k === 'num') {
            buildState.steps[+e.target.getAttribute('data-i')].num = parseFloat(e.target.value) || 0;
            render();
          }
        });
        root.querySelector('#fbName').addEventListener('input', function (e) { buildState.name = e.target.value; });

        root.querySelector('#fbRun').addEventListener('click', function () {
          if (!buildState.steps.length) { TA.ui.toast({ title: '请先添加至少一个步骤', type: 'error' }); return; }
          var seed = TA.hash(buildState.name + buildState.steps.length + JSON.stringify(buildState.steps));
          var rnd = TA.rand(seed);
          var ic = +(rnd() * .07 + .005).toFixed(4);
          var annual = +((rnd() - .3) * 40).toFixed(1);
          var eq = TA.mock.series(seed, 240, { start: 1, drift: annual / 25000, vol: .012 });
          TA.ui.modal({
            title: '试跑结果', size: 'lg',
            sub: '全市场 · 近 2 年 · 演示数据',
            body:
              '<div class="notice warn mb16"><span class="n-icon">' + TA.icon('alert') + '</span>' +
                '<div>试跑使用简化口径与本地模拟数据，<b>仅用于快速判断方向</b>；正式结论请到「策略回测」跑完整流程。</div></div>' +
              '<div class="stat-grid g3 mb16">' +
                TA.table.stat('IC', ic.toFixed(4), ic > .03 ? '高于 0.03，方向可用' : '偏弱，建议调整', ic > .03 ? 'up' : 'down') +
                TA.table.stat('年化收益', fmt.pct(annual, 1), '相对基准 ' + fmt.pct(annual - 6, 1), fmt.dir(annual)) +
                TA.table.stat('最大回撤', '-' + (rnd() * 30 + 6).toFixed(1) + '%', '换手 ' + Math.round(rnd() * 300 + 40) + '%', 'down') +
              '</div>' +
              '<div class="text-sm bold mb8">信号分组年化（第 1 组为信号最强）</div>' +
              '<div id="fbRunChart" style="height:220px"></div>',
            foot: '<span class="mf-left">表达式：' + TA.esc(exprOf(buildState.steps)) + '</span>' +
              '<button class="btn btn-default" onclick="TA.ui.close()">继续编辑</button>' +
              '<button class="btn btn-primary" id="fbRunSave">保存到我的因子库</button>',
            onMount: function (node, close) {
              TA.charts.bars(node.querySelector('#fbRunChart'), {
                height: 220,
                values: [1, 2, 3, 4, 5].map(function () { return +((rnd() - .35) * 22).toFixed(1); }),
                labels: ['第1组', '第2组', '第3组', '第4组', '第5组'],
                colors: ['var(--up)', 'var(--up)', 'var(--brand)', 'var(--down)', 'var(--down)'],
                formatY: function (v) { return v.toFixed(0) + '%'; }
              });
              node.querySelector('#fbRunSave').addEventListener('click', function () { close(); root.querySelector('#fbSave').click(); });
            }
          });
        });

        root.querySelector('#fbSave').addEventListener('click', function () {
          if (!buildState.name.trim()) {
            TA.ui.toast({ title: '请先给信号起个名字', type: 'error' });
            root.querySelector('#fbName').focus(); return;
          }
          if (!buildState.steps.length) { TA.ui.toast({ title: '至少要有一个计算步骤', type: 'error' }); return; }
          var seed = TA.hash(buildState.name + JSON.stringify(buildState.steps));
          var rnd = TA.rand(seed);
          var mine = TA.store.myFactors();
          mine.push({
            id: TA.uid('mf'), name: buildState.name.trim(),
            category: '自创', desc: readable(buildState.steps).join('，然后 '),
            expr: exprOf(buildState.steps),
            ic: +(rnd() * .07 + .005).toFixed(4),
            annual: +((rnd() - .3) * 40).toFixed(1),
            drawdown: -Math.abs(+(rnd() * 30 + 6).toFixed(1)),
            sharpe: +(rnd() * 1.6 + .2).toFixed(2),
            turnover: Math.round(rnd() * 300 + 40),
            source: '手动创建', status: 'on', version: 1,
            created: fmt.date(new Date()), updated: fmt.date(new Date())
          });
          TA.store.saveMyFactors(mine);
          TA.shell.refreshSidebarBadges();
          buildState = { steps: [], name: '' };
          TA.ui.toast({ title: '已保存到我的因子库', type: 'success' });
          TA.router.go('/factors/mine');
        });
      }
    };
  };

  /* ==========================================================
     3.3 AI 帮我挖信号（AI 待接入）
     ========================================================== */
  var DIRS = ['价值', '成长', '质量', '动量', '反转', '波动', '情绪'];
  var aiState = { dirs: ['动量'], source: 'both', text: '' };

  P.factorAI = function () {
    var html = crumbs('AI 帮我挖信号') +
      head('AI 帮我挖信号 <span class="tag warn">AI</span>',
        '描述想法或选方向，AI 从研报与数据中找灵感 · 每个候选都带出处并跑完回测',
        '<a class="btn btn-default" href="#/factors/builder">' + TA.icon('tool') + '自己手动定义</a>' +
        '<a class="btn btn-ghost" href="#/factors">因子库</a>');

    html += '<div class="notice info mb16"><span class="n-icon">' + TA.icon('info') + '</span>' +
      '<div>本功能依赖大模型与研报解析服务，<b>当前版本尚未接入</b>。下面的交互与结果展示框架已就绪，' +
      '接入后即可直接使用；在此之前 AI 不会返回任何"假结果"。</div></div>';

    html += '<div class="f-ai-input">' +
      '<div class="ai-label">① 说说你的想法</div>' +
      '<textarea class="textarea" id="aiText" placeholder="例如：我想找那种前期跌了很多、最近开始放量企稳、而且机构在加仓的股票">' + TA.esc(aiState.text) + '</textarea>' +
      '<div class="f-ai-dirs"><div class="text-xs muted mb8">② 或者选几个方向（可多选）</div>' +
        '<div class="chip-wrap" id="aiDirs">' + DIRS.map(function (d) {
          return '<span class="chip ' + (aiState.dirs.indexOf(d) >= 0 ? 'active' : '') + '" data-dir="' + d + '">' + d + '</span>';
        }).join('') + '</div></div>' +
      '<div class="f-ai-source"><div class="text-xs muted" style="width:100%">③ 来源</div>' +
        [['both', '两者结合'], ['report', '研报'], ['ai', 'AI 原创']].map(function (s) {
          return '<label class="check"><input type="radio" name="aisrc" value="' + s[0] + '"' + (aiState.source === s[0] ? ' checked' : '') + '>' +
            '<span class="box">' + TA.svg('check') + '</span><span>' + s[1] + '</span></label>';
        }).join('') +
      '</div>' +
      '<div class="row mt16"><span class="spacer"></span>' +
        '<button class="btn btn-primary" id="aiRun">' + TA.icon('sparkles') + '开始挖掘</button></div>' +
    '</div>';

    html += '<div class="card"><div class="card-head"><span class="ct">候选信号</span>' +
      '<span class="ch-hint">收录前请先看回测与来源</span></div>' +
      '<div class="card-body">' +
        TA.ui.pending({
          icon: 'sparkles',
          title: '还没有开始挖掘',
          desc: '点击上方「开始挖掘」后，这里会列出候选信号，每个都会标注来源（研报出处可跳转 / AI 原创标注风险）并自动跑完回测。',
          action: '<div class="mt12"><span class="f-flag">' + TA.icon('info', 'sm') + '这一轮还没有找到可信信号</span></div>'
        }) +
      '</div></div>';

    return {
      html: html,
      mount: function (root) {
        TA.on(root, 'click', '#aiDirs .chip', function (e, t) {
          var d = t.getAttribute('data-dir'), i = aiState.dirs.indexOf(d);
          if (i >= 0) aiState.dirs.splice(i, 1); else aiState.dirs.push(d);
          t.classList.toggle('active', i < 0);
        });
        root.addEventListener('change', function (e) {
          if (e.target.name === 'aisrc') aiState.source = e.target.value;
        });
        root.querySelector('#aiText').addEventListener('input', function (e) { aiState.text = e.target.value; });

        root.querySelector('#aiRun').addEventListener('click', function () {
          if (!aiState.text.trim() && !aiState.dirs.length) {
            TA.ui.toast({ title: '先说点什么，或至少选一个方向', type: 'error' }); return;
          }
          var STEPS = [
            { t: '解析你的想法', d: '提取关键要素与约束' },
            { t: '检索相关研报与文献', d: '在研报库中匹配方向' },
            { t: '生成候选表达式', d: '转化为可计算信号' },
            { t: '回测验证', d: '跑历史数据看是否站得住' }
          ];
          TA.ui.modal({
            title: 'AI 正在挖掘信号', size: 'sm',
            sub: aiState.dirs.join(' / ') || aiState.text.slice(0, 20),
            body: '<div class="f-ai-steps" id="aiSteps">' + STEPS.map(function (s, i) {
                return '<div class="f-ai-step" data-i="' + i + '"><span class="as-icon">' + (i + 1) + '</span>' +
                  '<span><b>' + s.t + '</b><div class="text-xs muted">' + s.d + '</div></span>' +
                  '<span class="as-bar"></span></div>';
              }).join('') + '</div>' +
              '<div id="aiResult" style="display:none"></div>',
            foot: '<button class="btn btn-default" id="aiCancel">中断</button>' +
              '<button class="btn btn-primary" id="aiDone" disabled>完成</button>',
            maskClose: false,
            onMount: function (node, close) {
              var i = 0, timer = null;
              function step() {
                if (i >= STEPS.length) {
                  node.querySelector('#aiResult').style.display = 'block';
                  node.querySelector('#aiResult').innerHTML =
                    '<div class="notice warn"><span class="n-icon">' + TA.icon('alert') + '</span><div>' +
                      '<b>本轮未找到可信信号。</b><br>AI 挖掘服务尚未接入，系统不会编造结果。' +
                      '接入后，通过回测的候选会列在这里，未通过的一律不展示。' +
                    '</div></div>' +
                    '<div class="mt12 text-xs muted">你可以：换个更具体的想法重试，或用「自己定义信号」手动搭一个。</div>';
                  node.querySelector('#aiDone').disabled = false;
                  return;
                }
                var el = node.querySelector('.f-ai-step[data-i="' + i + '"]');
                el.classList.add('active');
                el.querySelector('.as-icon').innerHTML = '<span class="as-spin">' + TA.svg('refresh') + '</span>';
                timer = setTimeout(function () {
                  el.classList.remove('active'); el.classList.add('done');
                  el.querySelector('.as-icon').innerHTML = TA.svg('check');
                  i++; step();
                }, 700);
              }
              step();
              node.querySelector('#aiCancel').addEventListener('click', function () {
                clearTimeout(timer);
                TA.ui.toast({ title: '已中断，不扣额度', type: 'info' });
                close();
              });
              node.querySelector('#aiDone').addEventListener('click', function () { close(); });
            }
          });
        });
      }
    };
  };

  /* ==========================================================
     3.4 信号组合
     ========================================================== */
  var cmbState = { picked: {}, mode: 'equal', weights: {} };

  P.factorCombine = function () {
    var src = TA.mock.factors().slice(0, 10).concat(TA.store.myFactors());
    var html = crumbs('信号组合') +
      head('信号组合',
        '把多个信号按权重合成一个组合信号 · 分散单一信号失效的风险',
        '<button class="btn btn-default" id="cmbReset">重置</button>' +
        '<button class="btn btn-primary" id="cmbBacktest">' + TA.icon('barChart') + '一键回测</button>');

    html += '<div class="f-combine-layout">' +
      '<div class="f-cmb-list" id="cmbList"></div>' +
      '<div class="f-cmb-panel">' +
        '<div class="ep-head">组合方式</div>' +
        '<div class="mode-bar" id="cmbMode">' +
          [['equal', '等权'], ['custom', '自定义'], ['ai', 'AI 建议']].map(function (m) {
            return '<button class="chip ' + (cmbState.mode === m[0] ? 'active' : '') + '" data-mode="' + m[0] + '">' + m[1] + '</button>';
          }).join('') +
        '</div>' +
        '<div class="f-cmb-preview" id="cmbPreview"></div>' +
        '<div class="f-cmb-sum" id="cmbSum"></div>' +
        '<div class="text-xs muted mt12">组合后的指标为加权估算值，实际表现以回测为准。</div>' +
      '</div>' +
    '</div>';

    return {
      html: html,
      mount: function (root) {
        var list = src;
        function pickedList() { return list.filter(function (f) { return cmbState.picked[f.id]; }); }
        function weightOf(f, ps) {
          return cmbState.weights[f.id] === undefined ? Math.round(100 / Math.max(1, ps.length)) : cmbState.weights[f.id];
        }
        function render() {
          var ps = pickedList();
          root.querySelector('#cmbList').innerHTML = list.map(function (f) {
            var on = !!cmbState.picked[f.id], wt = weightOf(f, ps);
            return '<div class="f-cmb-item">' +
              '<label class="check"><input type="checkbox" data-pick="' + f.id + '"' + (on ? ' checked' : '') + '>' +
                '<span class="box">' + TA.svg('check') + '</span><span>' + TA.esc(f.name) + ' <span class="muted-2">' + (f.category || '自创') + '</span></span></label>' +
              '<span class="ci-metrics"><span>IC <span class="v">' + Number(f.ic).toFixed(4) + '</span></span>' +
                '<span>年化 <span class="v ' + fmt.dir(f.annual) + '">' + fmt.pct(f.annual, 1) + '</span></span></span>' +
              (on && cmbState.mode === 'custom' ?
                '<span class="f-cmb-weight"><input type="range" class="slider" min="0" max="100" step="5" value="' + wt + '" data-w="' + f.id + '">' +
                  '<span class="wv" data-wv="' + f.id + '">' + wt + '%</span></span>' : '') +
            '</div>';
          }).join('');

          var ic = 0, ann = 0, dd = 0, to = 0, sum = 0;
          ps.forEach(function (f) {
            var ww = weightOf(f, ps) / 100; sum += weightOf(f, ps);
            ic += Number(f.ic) * ww; ann += Number(f.annual) * ww;
            dd += Math.abs(Number(f.drawdown)) * ww; to += Number(f.turnover || 0) * ww;
          });
          root.querySelector('#cmbPreview').innerHTML = ps.length ?
            '<div class="pp"><div class="k">组合 IC（估算）</div><div class="v">' + ic.toFixed(4) + '</div></div>' +
            '<div class="pp"><div class="k">组合年化（估算）</div><div class="v ' + fmt.dir(ann) + '">' + fmt.pct(ann, 1) + '</div></div>' +
            '<div class="pp"><div class="k">加权回撤</div><div class="v down">-' + dd.toFixed(1) + '%</div></div>' +
            '<div class="pp"><div class="k">加权换手</div><div class="v">' + Math.round(to) + '%</div></div>'
            : '<div class="pp" style="grid-column:span 2"><div class="k">尚未选择信号</div><div class="v muted" style="font-size:14px;font-weight:400">左侧勾选 2 个以上信号后查看</div></div>';
          root.querySelector('#cmbSum').innerHTML = ps.length ?
            (cmbState.mode === 'custom'
              ? '权重合计 <b class="' + (Math.abs(sum - 100) < 1 ? 'ok' : 'warn') + '">' + sum + '%</b>' +
                (Math.abs(sum - 100) < 1 ? '，已归一' : '，建议调整至 100%')
              : '当前为<b>等权</b>组合，共 ' + ps.length + ' 个信号，各占 ' + (100 / ps.length).toFixed(0) + '%')
            : '';
        }
        render();

        root.addEventListener('change', function (e) {
          var p = e.target.getAttribute && e.target.getAttribute('data-pick');
          if (p) { cmbState.picked[p] = e.target.checked; render(); }
        });
        root.addEventListener('input', function (e) {
          var w = e.target.getAttribute && e.target.getAttribute('data-w');
          if (!w) return;
          cmbState.weights[w] = parseInt(e.target.value, 10);
          var el = root.querySelector('[data-wv="' + w + '"]');
          if (el) el.textContent = cmbState.weights[w] + '%';
          var ps = pickedList(), sum = 0;
          ps.forEach(function (f) { sum += weightOf(f, ps); });
          root.querySelector('#cmbSum').innerHTML = '权重合计 <b class="' + (Math.abs(sum - 100) < 1 ? 'ok' : 'warn') + '">' + sum + '%</b>' +
            (Math.abs(sum - 100) < 1 ? '，已归一' : '，建议调整至 100%');
        });
        TA.on(root, 'click', '#cmbMode .chip', function (e, t) {
          var m = t.getAttribute('data-mode');
          if (m === 'ai') {
            TA.ui.modal({
              title: 'AI 建议权重', size: 'sm',
              body: TA.ui.pending({
                title: 'AI 权重建议待接入',
                desc: '接入后会根据各信号的历史表现与相关性，给出更稳健的权重分配，并解释为什么这么配。',
                action: '<div class="mt12"><button class="btn btn-default btn-sm" onclick="TA.ui.close()">知道了</button></div>'
              })
            });
            return;
          }
          cmbState.mode = m;
          root.querySelectorAll('#cmbMode .chip').forEach(function (c) { c.classList.toggle('active', c === t); });
          render();
        });
        root.querySelector('#cmbReset').addEventListener('click', function () {
          cmbState = { picked: {}, mode: 'equal', weights: {} };
          root.querySelectorAll('#cmbMode .chip').forEach(function (c) { c.classList.toggle('active', c.getAttribute('data-mode') === 'equal'); });
          render();
        });
        root.querySelector('#cmbBacktest').addEventListener('click', function () {
          if (pickedList().length < 2) { TA.ui.toast({ title: '至少选择 2 个信号再回测', type: 'error' }); return; }
          TA.router.go('/backtest/new');
        });
      }
    };
  };

  /* ==========================================================
     3.5 我的因子库
     ========================================================== */
  P.myFactors = function () {
    var html = crumbs('我的因子库') +
      head('我的因子库',
        '手动创建的和 AI 挖的都在同一个库里 · 支持启停、版本与分享',
        '<div class="f-mine-actions">' +
          '<a class="btn btn-default" href="#/factors/combine">' + TA.icon('layers') + '信号组合</a>' +
          '<a class="btn btn-default" href="#/factors/builder">' + TA.icon('tool') + '新建信号</a>' +
          '<a class="btn btn-primary" href="#/factors/ai">' + TA.icon('sparkles') + 'AI 帮我挖</a>' +
        '</div>');

    html += '<div class="table-wrap"><div class="table-bar">' +
      '<div class="tb-left"><span class="text-sm muted" id="mfCount"></span></div>' +
      '<div class="tb-right"><button class="btn btn-default btn-sm" id="mfExport">' + TA.icon('download') + '导出</button></div>' +
      '</div><div id="mfTable"></div></div>';

    return {
      html: html,
      mount: function (root) {
        function render() {
          var list = TA.store.myFactors();
          root.querySelector('#mfCount').textContent = '共 ' + list.length + ' 个信号 · ' +
            list.filter(function (f) { return f.status === 'on'; }).length + ' 个启用中';
          TA.table.render(root.querySelector('#mfTable'), {
            rowKey: 'id', rows: list, pageSize: 10,
            columns: [
              {
                key: 'name', title: '信号名称', html: function (r) {
                  return '<div><b>' + TA.esc(r.name) + '</b>' +
                    (r.expr ? '<div class="text-xs muted-2 mono" style="max-width:320px;overflow:hidden;text-overflow:ellipsis">' + TA.esc(r.expr) + '</div>' : '') + '</div>';
                }
              },
              { key: 'category', title: '分类', html: function (r) { return '<span class="tag gray">' + TA.esc(r.category) + '</span>'; } },
              { key: 'source', title: '来源', html: function (r) { return '<span class="tag ' + (r.source === 'AI 挖掘' ? 'warn' : 'outline') + '">' + TA.esc(r.source) + '</span>'; } },
              { key: 'ic', title: 'IC', align: 'right', format: function (r) { return Number(r.ic).toFixed(4); } },
              { key: 'annual', title: '年化', align: 'right', html: function (r) { return '<span class="' + fmt.dir(r.annual) + '">' + fmt.pct(r.annual, 1) + '</span>'; } },
              { key: 'version', title: '版本', align: 'right', format: function (r) { return 'v' + r.version; } },
              { key: 'updated', title: '更新时间', align: 'right' },
              {
                key: 'status', title: '状态', html: function (r) {
                  return '<label class="switch" data-toggle="' + r.id + '"><input type="checkbox"' + (r.status === 'on' ? ' checked' : '') + '><span class="track"></span></label>';
                }
              },
              {
                key: 'act', title: '', align: 'right', html: function (r) {
                  return '<div class="row-actions">' +
                    '<button class="btn btn-ghost btn-sm" data-share="' + r.id + '">分享</button>' +
                    '<button class="btn btn-ghost btn-sm btn-icon" data-copy="' + r.id + '" title="复制">' + TA.svg('copy') + '</button>' +
                    '<button class="btn btn-ghost btn-sm btn-icon" data-del="' + r.id + '" title="删除">' + TA.svg('trash') + '</button></div>';
                }
              }
            ],
            onRowClick: function (r) {
              TA.ui.drawer({
                title: r.name, sub: r.category + ' · ' + r.source + ' · v' + r.version,
                body:
                  '<div class="f-detail-sec"><div class="ds-title"><span class="ds-line"></span>表达式</div>' +
                    '<div class="f-expr-box">' + TA.esc(r.expr || '—') + '</div></div>' +
                  '<div class="f-detail-sec"><div class="ds-title"><span class="ds-line"></span>逻辑说明</div>' +
                    '<div class="text-sm muted" style="line-height:1.8">' + TA.esc(r.desc || '—') + '</div></div>' +
                  '<div class="f-detail-sec"><div class="ds-title"><span class="ds-line"></span>体检指标</div>' +
                    '<div class="f-meta-row">' +
                      '<span>IC <b>' + Number(r.ic).toFixed(4) + '</b></span>' +
                      '<span>年化 <b class="' + fmt.dir(r.annual) + '">' + fmt.pct(r.annual, 1) + '</b></span>' +
                      '<span>回撤 <b class="down">' + r.drawdown + '%</b></span>' +
                      '<span>夏普 <b>' + r.sharpe + '</b></span>' +
                      '<span>换手 <b>' + r.turnover + '%</b></span>' +
                    '</div></div>' +
                  '<div class="f-detail-sec"><div class="ds-title"><span class="ds-line"></span>版本记录</div>' +
                    '<div class="timeline">' +
                      '<div class="tl-item active"><div class="tl-t">v' + r.version + ' 当前版本<span class="tl-time">' + r.updated + '</span></div>' +
                        '<div class="tl-d">最近一次修改</div></div>' +
                      '<div class="tl-item"><div class="tl-t">v1 创建<span class="tl-time">' + r.created + '</span></div>' +
                        '<div class="tl-d">来源：' + TA.esc(r.source) + '</div></div>' +
                    '</div></div>',
                foot: '<button class="btn btn-default" onclick="TA.ui.close()">关闭</button>' +
                  '<a class="btn btn-primary" href="#/backtest/new">用它跑回测</a>'
              });
            },
            empty: {
              title: '因子库还是空的',
              desc: '可以自己搭一个信号，也可以等 AI 挖掘功能接入后再来。',
              action: '<a class="btn btn-primary btn-sm" href="#/factors/builder">自己定义信号</a>'
            }
          });
        }
        render();

        TA.on(root, 'click', '[data-toggle]', function (e, t) {
          e.stopPropagation();
          var id = t.getAttribute('data-toggle');
          TA.store.update('myFactors', function (ls) {
            ls.forEach(function (f) { if (f.id === id) f.status = f.status === 'on' ? 'off' : 'on'; });
            return ls;
          });
          render();
        });
        TA.on(root, 'click', '[data-del]', function (e, t) {
          e.stopPropagation();
          var id = t.getAttribute('data-del');
          var f = TA.store.myFactors().filter(function (x) { return x.id === id; })[0];
          TA.ui.confirm({ title: '删除信号', danger: true, okText: '删除', message: '确定删除「' + TA.esc(f.name) + '」？使用它的组合与策略会受影响。' })
            .then(function (ok) {
              if (!ok) return;
              TA.store.saveMyFactors(TA.store.myFactors().filter(function (x) { return x.id !== id; }));
              TA.shell.refreshSidebarBadges();
              render();
              TA.ui.toast({ title: '已删除', type: 'success' });
            });
        });
        TA.on(root, 'click', '[data-copy]', function (e, t) {
          e.stopPropagation();
          var id = t.getAttribute('data-copy');
          TA.store.update('myFactors', function (ls) {
            var s = ls.filter(function (x) { return x.id === id; })[0];
            if (s) {
              var cp = JSON.parse(JSON.stringify(s));
              cp.id = TA.uid('mf'); cp.name = s.name + ' 副本'; cp.version = 1; cp.status = 'off';
              cp.created = fmt.date(new Date()); cp.updated = fmt.date(new Date());
              ls.push(cp);
            }
            return ls;
          });
          render();
          TA.ui.toast({ title: '已复制', type: 'success' });
        });
        TA.on(root, 'click', '[data-share]', function (e, t) {
          e.stopPropagation();
          copyText(location.href.split('#')[0] + '#/factors/mine?id=' + t.getAttribute('data-share'));
        });
        root.querySelector('#mfExport').addEventListener('click', function () {
          TA.table.exportCsv(TA.store.myFactors(), [
            { title: '名称', key: 'name' }, { title: '分类', key: 'category' }, { title: '来源', key: 'source' },
            { title: '表达式', key: 'expr' }, { title: 'IC', key: 'ic' }, { title: '年化', csv: function (r) { return r.annual + '%'; } },
            { title: '状态', key: 'status' }
          ], '我的因子库');
        });
      }
    };
  };

  function copyText(text) {
    var ta = TA.h('<textarea class="f-clip"></textarea>');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    if (!ok && navigator.clipboard) {
      navigator.clipboard.writeText(text).then(function () {
        TA.ui.toast({ title: '分享链接已复制', type: 'success' });
      });
      return;
    }
    TA.ui.toast({ title: ok ? '分享链接已复制' : '复制失败，请手动复制', desc: text, type: ok ? 'success' : 'error' });
  }

})(window);
