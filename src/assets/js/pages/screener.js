/* ==========================================================
   pages/screener.js — 股票筛选器 / 说话选股 / 选股结果 / 模板库
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA, fmt = TA.fmt;
  var P = TA.pages = TA.pages || {};

  /* ---------------- 可选字段定义 ---------------- */
  function tech(s, key) {
    // 技术指标类条件：用稳定伪随机模拟"是否命中"
    var r = TA.rand(TA.hash(s.code + key))();
    return r;
  }
  var FIELDS = [
    { key: 'pct', label: '涨跌幅', cat: '行情面', unit: '%', get: function (s) { return s.pct; } },
    { key: 'amount', label: '成交额', cat: '行情面', unit: '亿', get: function (s) { return s.amount / 1e8; } },
    { key: 'amplitude', label: '振幅', cat: '行情面', unit: '%', get: function (s) { return s.amplitude; } },
    { key: 'upDays', label: '连续涨跌天数', cat: '行情面', unit: '天', get: function (s) { return s.upDays; } },

    { key: 'turnover', label: '换手率', cat: '技术面', unit: '%', get: function (s) { return s.turnover; } },
    { key: 'volumeRatio', label: '量比', cat: '技术面', unit: '倍', get: function (s) { return s.volumeRatio; } },
    { key: 'rsi', label: 'RSI', cat: '技术面', unit: '', get: function (s) { return 20 + tech(s, 'rsi') * 70; } },
    { key: 'kdj', label: 'KDJ 金叉', cat: '技术面', type: 'bool', get: function (s) { return tech(s, 'kdj') > .6; } },
    { key: 'macd', label: 'MACD 金叉', cat: '技术面', type: 'bool', get: function (s) { return tech(s, 'macd') > .55; } },
    { key: 'maBull', label: '均线多头排列', cat: '技术面', type: 'bool', get: function (s) { return tech(s, 'ma') > .5; } },
    { key: 'bollUp', label: '突破布林上轨', cat: '技术面', type: 'bool', get: function (s) { return tech(s, 'boll') > .75; } },

    { key: 'pe', label: 'PE（市盈率）', cat: '基本面', unit: '倍', get: function (s) { return s.pe; } },
    { key: 'pb', label: 'PB（市净率）', cat: '基本面', unit: '倍', get: function (s) { return s.pb; } },
    { key: 'roe', label: 'ROE', cat: '基本面', unit: '%', get: function (s) { return s.roe; } },
    { key: 'gross', label: '毛利率', cat: '基本面', unit: '%', get: function (s) { return s.gross; } },
    { key: 'revGrowth', label: '营收增速', cat: '基本面', unit: '%', get: function (s) { return s.revGrowth; } },
    { key: 'profitGrowth', label: '净利增速', cat: '基本面', unit: '%', get: function (s) { return s.profitGrowth; } },
    { key: 'dividend', label: '股息率', cat: '基本面', unit: '%', get: function (s) { return s.dividend; } },
    { key: 'mktcap', label: '总市值', cat: '基本面', unit: '亿', get: function (s) { return s.mktcap / 1e8; } },
    { key: 'industry', label: '所属行业', cat: '基本面', type: 'select', get: function (s) { return s.industry; },
      options: ['白酒', '银行', '电池', '光伏', '半导体', '医药', '家电', '汽车', '证券', '电力', '煤炭', '房地产', '食品饮料', '通信'] },

    { key: 'mainInflow', label: '主力净流入', cat: '资金面', unit: '亿', get: function (s) { return s.mainInflow / 1e8; } },
    { key: 'northInflow', label: '北向资金', cat: '资金面', unit: '亿', get: function (s) { return s.northInflow / 1e8; } },
    { key: 'margin', label: '两融余额', cat: '资金面', unit: '亿', get: function (s) { return s.margin / 1e8; } }
  ];
  var CATS = ['行情面', '技术面', '基本面', '资金面'];
  var OPS = [['gt', '大于'], ['lt', '小于'], ['gte', '≥'], ['lte', '≤']];
  function fieldOf(k) { return FIELDS.filter(function (f) { return f.key === k; })[0]; }

  /* ---------------- 状态 ---------------- */
  var state = {
    groups: CATS.map(function (c) { return { cat: c, logic: 'AND', conds: [] }; }),
    exclude: [],
    result: null
  };

  function allConds() {
    return state.groups.reduce(function (a, g) { return a.concat(g.conds); }, []);
  }

  function evalCond(s, c) {
    var f = fieldOf(c.field);
    if (!f) return true;
    var v = f.get(s);
    if (f.type === 'bool') return c.op === 'isTrue' ? !!v : !v;
    if (f.type === 'select') {
      if (c.op === 'in') return String(v) === c.value;
      return String(v) !== c.value;
    }
    var target = parseFloat(c.value);
    if (isNaN(target)) return true;
    switch (c.op) {
      case 'gt': return Number(v) > target;
      case 'lt': return Number(v) < target;
      case 'gte': return Number(v) >= target;
      case 'lte': return Number(v) <= target;
      default: return true;
    }
  }

  function runScreen() {
    var pool = TA.mock.stocks();
    var out = [];
    pool.forEach(function (s) {
      var reasons = [];
      var ok = state.groups.every(function (g) {
        if (!g.conds.length) return true;
        var rs = g.conds.map(function (c) {
          var pass = evalCond(s, c);
          if (pass) reasons.push(condText(c));
          return pass;
        });
        return g.logic === 'AND' ? rs.every(Boolean) : rs.some(Boolean);
      });
      var excluded = state.exclude.some(function (c) { return evalCond(s, c); });
      if (ok && !excluded) out.push({ stock: s, reasons: reasons });
    });
    return out;
  }

  function condText(c) {
    var f = fieldOf(c.field);
    if (!f) return '';
    if (f.type === 'bool') return f.label + (c.op === 'isTrue' ? '' : '(否)');
    if (f.type === 'select') return f.label + (c.op === 'in' ? ' = ' : ' ≠ ') + c.value;
    var opTxt = { gt: '>', lt: '<', gte: '≥', lte: '≤' }[c.op] || '';
    return f.label + ' ' + opTxt + ' ' + c.value + (f.unit || '');
  }

  /* ==========================================================
     股票筛选器
     ========================================================== */
  P.screener = function () {
    var html =
      '<div class="crumbs"><a href="#/screener">选股</a><span class="sep">/</span><span>股票筛选器</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">股票筛选器</div>' +
        '<div class="page-sub">全程点选，不用写代码 · 条件改动即时预览命中数</div>' +
      '</div><div class="page-actions">' +
        '<a class="btn btn-default" href="#/screener/templates">' + TA.icon('layers') + '模板库</a>' +
        '<a class="btn btn-default" href="#/screener/ai">' + TA.icon('message') + '说话选股</a>' +
        '<button class="btn btn-default" id="saveCond">' + TA.icon('save') + '保存条件</button>' +
        '<button class="btn btn-primary" id="runScreen">' + TA.icon('play') + '运行选股</button>' +
      '</div></div>';

    html += '<div class="screener-layout">' +
      '<div>' +
        '<div id="condArea"></div>' +
        '<div class="card">' +
          '<div class="card-head"><span class="ct">排除条件</span><span class="ch-hint">命中任一即剔除</span>' +
            '<span class="spacer"></span><button class="btn btn-ghost btn-sm" id="addExclude">' + TA.icon('plus') + '添加</button></div>' +
          '<div class="card-body" id="excludeArea"></div>' +
        '</div>' +
      '</div>' +
      '<div class="preview-panel">' +
        '<div class="pp-head"><div class="text-xs muted">实时命中</div>' +
          '<div class="pp-count" id="hitCount">--</div>' +
          '<div class="text-xs muted" id="hitHint">全市场 ' + TA.mock.stocks().length + ' 只</div></div>' +
        '<div class="pp-body">' +
          '<div class="text-xs muted mb8">命中前列</div>' +
          '<div class="pp-list" id="hitList"></div>' +
        '</div>' +
        '<div class="card-foot">' +
          '<button class="btn btn-primary btn-block" id="runScreen2">查看完整结果</button>' +
        '</div>' +
      '</div>' +
    '</div>';

    return {
      html: html,
      mount: function (root) {
        function renderConds() {
          root.querySelector('#condArea').innerHTML = state.groups.map(function (g, gi) {
            return '<div class="cond-group">' +
              '<div class="cond-group-head">' +
                TA.esc(g.cat) +
                (g.conds.length > 1 ?
                  '<span class="segmented ml8" data-g="' + gi + '">' +
                    '<button class="' + (g.logic === 'AND' ? 'active' : '') + '" data-logic="AND">并且</button>' +
                    '<button class="' + (g.logic === 'OR' ? 'active' : '') + '" data-logic="OR">或者</button>' +
                  '</span>' : '') +
                '<span class="spacer"></span>' +
                '<span class="cg-hint">' + g.conds.length + ' 条</span>' +
                '<button class="btn btn-ghost btn-sm" data-addcond="' + gi + '">' + TA.icon('plus') + '加条件</button>' +
              '</div>' +
              '<div class="cond-group-body">' +
                (g.conds.length ? g.conds.map(function (c, ci) {
                  return condRowHtml(gi, ci, c);
                }).join('') : '<div class="cond-empty">未设置条件 · 点击右上角「加条件」</div>') +
              '</div>' +
            '</div>';
          }).join('');
        }

        function condRowHtml(gi, ci, c) {
          var f = fieldOf(c.field) || FIELDS[0];
          var opts = FIELDS.filter(function (x) { return x.cat === state.groups[gi].cat; });
          var valHtml;
          if (f.type === 'bool') {
            valHtml = '<select class="select" data-k="op" data-g="' + gi + '" data-c="' + ci + '">' +
              '<option value="isTrue"' + (c.op === 'isTrue' ? ' selected' : '') + '>满足</option>' +
              '<option value="isFalse"' + (c.op === 'isFalse' ? ' selected' : '') + '>不满足</option></select>';
          } else if (f.type === 'select') {
            valHtml = '<select class="select" data-k="op" data-g="' + gi + '" data-c="' + ci + '" style="width:76px">' +
              '<option value="in"' + (c.op === 'in' ? ' selected' : '') + '>属于</option>' +
              '<option value="notIn"' + (c.op === 'notIn' ? ' selected' : '') + '>不属于</option></select>' +
              '<select class="select" data-k="value" data-g="' + gi + '" data-c="' + ci + '">' +
                f.options.map(function (o) { return '<option' + (c.value === o ? ' selected' : '') + '>' + o + '</option>'; }).join('') +
              '</select>';
          } else {
            valHtml = '<select class="select" data-k="op" data-g="' + gi + '" data-c="' + ci + '" style="width:76px">' +
              OPS.map(function (o) { return '<option value="' + o[0] + '"' + (c.op === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') +
              '</select>' +
              '<div class="input-affix suffix"><input class="input" type="number" data-k="value" data-g="' + gi + '" data-c="' + ci + '" value="' + TA.esc(c.value) + '">' +
                '<span class="affix">' + (f.unit || '') + '</span></div>';
          }
          return '<div class="cond-row">' +
            '<select class="select" data-k="field" data-g="' + gi + '" data-c="' + ci + '">' +
              opts.map(function (o) { return '<option value="' + o.key + '"' + (c.field === o.key ? ' selected' : '') + '>' + o.label + '</option>'; }).join('') +
            '</select>' +
            valHtml +
            '<button class="cr-del" data-delcond="' + gi + '" data-c="' + ci + '">' + TA.svg('x') + '</button>' +
          '</div>';
        }

        function renderExclude() {
          root.querySelector('#excludeArea').innerHTML = state.exclude.length ?
            state.exclude.map(function (c, i) {
              var f = fieldOf(c.field);
              var inner = f.type === 'bool'
                ? '<select class="select" data-k="op" data-x="' + i + '"><option value="isTrue"' + (c.op === 'isTrue' ? ' selected' : '') + '>满足</option><option value="isFalse"' + (c.op === 'isFalse' ? ' selected' : '') + '>不满足</option></select><span></span>'
                : '<select class="select" data-k="op" data-x="' + i + '" style="width:76px">' +
                  OPS.map(function (o) { return '<option value="' + o[0] + '"' + (c.op === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
                  '<div class="input-affix suffix"><input class="input" type="number" data-k="value" data-x="' + i + '" value="' + TA.esc(c.value) + '"><span class="affix">' + (f.unit || '') + '</span></div>';
              return '<div class="cond-row">' +
                '<select class="select" data-k="field" data-x="' + i + '">' +
                  FIELDS.map(function (o) { return '<option value="' + o.key + '"' + (c.field === o.key ? ' selected' : '') + '>' + o.label + '</option>'; }).join('') +
                '</select>' + inner +
                '<button class="cr-del" data-delex="' + i + '">' + TA.svg('x') + '</button></div>';
            }).join('')
            : '<div class="cond-empty">暂无排除条件（例如：排除 ST、排除亏损股）</div>';
        }

        function refreshPreview() {
          var res = runScreen();
          root.querySelector('#hitCount').textContent = res.length;
          var total = TA.mock.stocks().length;
          root.querySelector('#hitHint').textContent = '占全市场 ' + (res.length / total * 100).toFixed(1) + '%（共 ' + total + ' 只）';
          root.querySelector('#hitList').innerHTML = res.slice(0, 12).map(function (r) {
            var s = r.stock;
            return '<div class="mini-row" data-code="' + s.code + '" style="grid-template-columns:1fr auto auto;padding:7px 0">' +
              '<span><span class="nm">' + TA.esc(s.name) + '</span><span class="cd">' + s.code + '</span></span>' +
              '<span class="pv muted">' + fmt.num(s.price) + '</span>' +
              '<span class="pc ' + fmt.dir(s.pct) + '">' + fmt.pct(s.pct) + '</span></div>';
          }).join('') || '<div class="cond-empty">没有命中，试试放宽条件</div>';
          state.result = res;
        }

        function fullRender() { renderConds(); renderExclude(); refreshPreview(); }
        fullRender();

        // 加条件
        TA.on(root, 'click', '[data-addcond]', function (e, t) {
          var gi = parseInt(t.getAttribute('data-addcond'), 10);
          var cat = state.groups[gi].cat;
          var f = FIELDS.filter(function (x) { return x.cat === cat; })[0];
          state.groups[gi].conds.push({
            field: f.key, op: f.type === 'bool' ? 'isTrue' : (f.type === 'select' ? 'in' : 'gt'),
            value: f.type === 'select' ? f.options[0] : ''
          });
          fullRender();
        });
        TA.on(root, 'click', '[data-delcond]', function (e, t) {
          var gi = parseInt(t.getAttribute('data-delcond'), 10), ci = parseInt(t.getAttribute('data-c'), 10);
          state.groups[gi].conds.splice(ci, 1);
          fullRender();
        });
        TA.on(root, 'click', '[data-logic]', function (e, t) {
          var gi = parseInt(t.closest('[data-g]').getAttribute('data-g'), 10);
          state.groups[gi].logic = t.getAttribute('data-logic');
          fullRender();
        });
        TA.on(root, 'click', '#addExclude', function () {
          state.exclude.push({ field: 'pe', op: 'lt', value: '0' });
          fullRender();
        });
        TA.on(root, 'click', '[data-delex]', function (e, t) {
          state.exclude.splice(parseInt(t.getAttribute('data-delex'), 10), 1);
          fullRender();
        });

        // 条件变更
        function bindChange(scope) {
          scope.addEventListener('change', function (e) {
            var el = e.target;
            var k = el.getAttribute('data-k');
            if (!k) return;
            if (el.hasAttribute('data-x')) {
              var xi = parseInt(el.getAttribute('data-x'), 10);
              state.exclude[xi][k] = el.value;
            } else {
              var gi = parseInt(el.getAttribute('data-g'), 10), ci = parseInt(el.getAttribute('data-c'), 10);
              var c = state.groups[gi].conds[ci];
              if (k === 'field') {
                var f = fieldOf(el.value);
                c.field = el.value;
                c.op = f.type === 'bool' ? 'isTrue' : (f.type === 'select' ? 'in' : 'gt');
                c.value = f.type === 'select' ? f.options[0] : '';
              } else {
                c[k] = el.value;
              }
            }
            fullRender();
          });
          scope.addEventListener('input', TA.debounce(function (e) {
            var el = e.target;
            var k = el.getAttribute && el.getAttribute('data-k');
            if (k !== 'value') return;
            if (el.hasAttribute('data-x')) state.exclude[parseInt(el.getAttribute('data-x'), 10)].value = el.value;
            else state.groups[parseInt(el.getAttribute('data-g'), 10)].conds[parseInt(el.getAttribute('data-c'), 10)].value = el.value;
            refreshPreview();
          }, 260));
        }
        bindChange(root);

        TA.on(root, 'click', '.mini-row[data-code]', function (e, t) { TA.router.go('/stock/' + t.getAttribute('data-code')); });

        function goResult() {
          var res = runScreen();
          state.result = res;
          if (!res.length) { TA.ui.toast({ title: '没有命中任何股票', type: 'warn' }); return; }
          TA.router.go('/screener/result');
        }
        root.querySelector('#runScreen').addEventListener('click', goResult);
        root.querySelector('#runScreen2').addEventListener('click', goResult);

        root.querySelector('#saveCond').addEventListener('click', function () {
          var n = allConds().length + state.exclude.length;
          if (!n) { TA.ui.toast({ title: '请先设置条件', type: 'error' }); return; }
          TA.ui.prompt({ title: '保存为我的条件', label: '名称', placeholder: '例如：放量突破 60 日线', value: '' }).then(function (name) {
            if (!name) return;
            var list = TA.store.savedScreens();
            list.push({
              id: TA.uid('sc'), name: name,
              desc: allConds().map(condText).slice(0, 3).join(' · ') || '含排除条件',
              count: runScreen().length, updated: fmt.date(new Date())
            });
            TA.store.saveSavedScreens(list);
            TA.ui.toast({ title: '已保存「' + name + '」', type: 'success' });
          });
        });
      }
    };
  };

  /* ==========================================================
     说话选股（AI 留空）
     ========================================================== */
  P.aiScreen = function () {
    var examples = [
      '连续三天缩量下跌后反弹的股票',
      '市值 500 亿以上、ROE 大于 15%、最近一个月涨幅前 20%',
      '主力资金连续三天净流入且股价在 60 日均线上方',
      '股息率超过 4% 且市盈率低于 15 倍的银行股'
    ];
    var html =
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">说话选股 <span class="tag warn">AI 辅助</span></div>' +
        '<div class="page-sub">用中文描述你的想法，AI 帮你翻译成可执行的选股条件</div>' +
      '</div><div class="page-actions">' +
        '<a class="btn btn-default" href="#/screener">' + TA.icon('sliders') + '改用手动筛选</a>' +
      '</div></div>';

    html += '<div class="card mb16"><div class="card-body">' +
      '<div class="field" style="margin-bottom:8px">' +
        '<textarea class="textarea" id="nlInput" style="min-height:96px;font-size:14px" ' +
          'placeholder="例如：我想找最近放量突破 60 日新高、而且主力资金在流入的科技股"></textarea></div>' +
      '<div class="row between wrap" style="gap:10px">' +
        '<div class="row gap8 wrap"><span class="text-xs muted">试试：</span>' +
          examples.map(function (x) { return '<button class="chip" data-ex="' + TA.esc(x) + '">' + TA.esc(x.length > 16 ? x.slice(0, 16) + '…' : x) + '</button>'; }).join('') +
        '</div>' +
        '<button class="btn btn-primary" id="nlRun">' + TA.icon('sparkles') + '解析为条件</button>' +
      '</div>' +
      '</div></div>';

    html += '<div class="card"><div class="card-head"><span class="ct">AI 解析结果</span>' +
      '<span class="ch-hint">确认后可继续手动微调</span></div>' +
      '<div class="card-body">' + TA.ui.pending({
        icon: 'sparkles',
        title: 'AI 解析能力待接入',
        desc: '此功能依赖大模型接口（V2 排期）。前端已预留完整交互：输入 → 解析 → 展示理解结果 → 手动微调 → 运行选股。' +
          '<br>在接入前，你可以直接用「手动筛选」完成同样的事情。',
        action: '<div class="mt16"><a class="btn btn-primary" href="#/screener">去手动筛选</a></div>'
      }) + '</div></div>';

    return {
      html: html,
      mount: function (root) {
        TA.on(root, 'click', '[data-ex]', function (e, t) {
          root.querySelector('#nlInput').value = t.getAttribute('data-ex');
        });
        root.querySelector('#nlRun').addEventListener('click', function () {
          var v = root.querySelector('#nlInput').value.trim();
          if (!v) { TA.ui.toast({ title: '请先描述你的想法', type: 'error' }); return; }
          TA.ui.toast({ title: 'AI 解析服务尚未接入', desc: '已记录你的输入，可在手动筛选中复现', type: 'info', duration: 3000 });
        });
      }
    };
  };

  /* ==========================================================
     选股结果
     ========================================================== */
  var resultState = { sort: 'score', minScore: 0, kw: '' };

  P.result = function () {
    var res = state.result || runScreen();
    var html =
      '<div class="crumbs"><a href="#/screener">选股</a><span class="sep">/</span><span>选股结果</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">选股结果</div>' +
        '<div class="page-sub" id="resSub">共 ' + res.length + ' 只 · 条件 ' + (allConds().length + state.exclude.length) + ' 条</div>' +
      '</div><div class="page-actions">' +
        '<button class="btn btn-default" id="addAllWl">' + TA.icon('star') + '全部加入自选</button>' +
        '<button class="btn btn-default" id="toStrategy">' + TA.icon('save') + '保存为策略</button>' +
        '<button class="btn btn-default" id="toBacktest">' + TA.icon('barChart') + '直接回测</button>' +
        '<button class="btn btn-primary" id="expRes">' + TA.icon('download') + '导出</button>' +
      '</div></div>';

    html += '<div class="result-toolbar">' +
      '<input class="input sm" id="resKw" style="width:180px" placeholder="按名称/代码过滤">' +
      '<div class="segmented" id="resSort">' +
        [['score', '综合评分'], ['pct', '涨跌幅'], ['amount', '成交额'], ['mktcap', '市值']].map(function (s) {
          return '<button class="' + (resultState.sort === s[0] ? 'active' : '') + '" data-s="' + s[0] + '">' + s[1] + '</button>';
        }).join('') + '</div>' +
      '<label class="row gap8 text-xs muted">最低评分' +
        '<input type="range" class="slider" id="resScore" min="0" max="100" value="' + resultState.minScore + '" style="width:120px">' +
        '<span id="resScoreV">' + resultState.minScore + '</span></label>' +
      '<span class="spacer"></span>' +
      '<span class="text-xs muted" id="resCount"></span>' +
      '</div>';

    html += '<div class="table-wrap"><div id="resTable"></div></div>';

    return {
      html: html,
      mount: function (root) {
        function rows() {
          var res = state.result || runScreen();
          return res.filter(function (r) {
            if (r.stock.score < resultState.minScore) return false;
            if (resultState.kw) {
              var kw = resultState.kw.toLowerCase();
              if (r.stock.name.toLowerCase().indexOf(kw) < 0 && r.stock.code.indexOf(kw) < 0) return false;
            }
            return true;
          }).sort(function (a, b) {
            var k = resultState.sort;
            if (k === 'score') return b.stock.score - a.stock.score;
            return b.stock[k] - a.stock[k];
          });
        }
        function render() {
          var rs = rows();
          root.querySelector('#resCount').textContent = '显示 ' + rs.length + ' 只';
          TA.table.render(root.querySelector('#resTable'), {
            rowKey: 'code',
            rows: rs.map(function (r) {
              return {
                code: r.stock.code, name: r.stock.name, price: r.stock.price, pct: r.stock.pct,
                amount: r.stock.amount, mktcap: r.stock.mktcap, score: r.stock.score,
                industry: r.stock.industry, reasons: r.reasons, _s: r.stock
              };
            }),
            pageSize: 20,
            columns: [
              {
                key: 'score', title: '评分', width: '62px', html: function (r) {
                  var cls = r.score >= 80 ? 'a' : (r.score >= 60 ? 'b' : 'c');
                  return '<span class="score-badge ' + cls + '">' + r.score + '</span>';
                }
              },
              {
                key: 'name', title: '名称 / 代码', html: function (r) {
                  return '<div class="cell-name"><span class="nm">' + TA.esc(r.name) + '</span>' +
                    '<span class="cd">' + r.code + '</span><span class="tag gray ml8">' + TA.esc(r.industry) + '</span></div>';
                }
              },
              { key: 'price', title: '最新价', align: 'right', format: function (r) { return fmt.num(r.price); }, tdClass: function (r) { return fmt.dir(r.pct); } },
              { key: 'pct', title: '涨跌幅', align: 'right', html: function (r) { return pct(r.pct); } },
              { key: 'amount', title: '成交额', align: 'right', format: function (r) { return fmt.money(r.amount); } },
              { key: 'mktcap', title: '市值', align: 'right', format: function (r) { return fmt.money(r.mktcap); } },
              {
                key: 'reasons', title: '入选原因（命中条件）', html: function (r) {
                  return '<div class="hit-reason">' + (r.reasons.length ?
                    r.reasons.slice(0, 3).map(function (x) { return '<span class="tag">' + TA.esc(x) + '</span>'; }).join('') +
                    (r.reasons.length > 3 ? '<span class="tag outline">+' + (r.reasons.length - 3) + '</span>' : '')
                    : '<span class="muted-2">—</span>') + '</div>';
                }
              },
              {
                key: 'act', title: '', align: 'right', html: function (r) {
                  return '<div class="row-actions">' +
                    '<button class="btn btn-ghost btn-sm" data-wl="' + r.code + '">加自选</button></div>';
                }
              }
            ],
            onRowClick: function (r) { TA.router.go('/stock/' + r.code); },
            onMount: function () {
              root.querySelectorAll('[data-wl]').forEach(function (b) {
                b.addEventListener('click', function (e) {
                  e.stopPropagation();
                  addToWatch(b.getAttribute('data-wl'));
                });
              });
            }
          });
        }
        function pct(v) { return '<span class="' + fmt.dir(v) + '">' + fmt.pct(v) + '</span>'; }

        function addToWatch(code) {
          TA.store.update('watchlists', function (lists) {
            lists.forEach(function (l) { if (l.id === 'wl_watch' && l.items.indexOf(code) < 0) l.items.push(code); });
            return lists;
          });
          TA.shell.refreshSidebarBadges();
          TA.ui.toast({ title: '已加入自选', type: 'success' });
        }

        render();
        root.querySelector('#resKw').addEventListener('input', function (e) { resultState.kw = e.target.value; render(); });
        root.querySelector('#resScore').addEventListener('input', function (e) {
          resultState.minScore = parseInt(e.target.value, 10);
          root.querySelector('#resScoreV').textContent = resultState.minScore;
          render();
        });
        TA.on(root, 'click', '#resSort button', function (e, t) {
          resultState.sort = t.getAttribute('data-s');
          root.querySelectorAll('#resSort button').forEach(function (b) { b.classList.toggle('active', b === t); });
          render();
        });
        root.querySelector('#addAllWl').addEventListener('click', function () {
          var rs = rows();
          TA.store.update('watchlists', function (lists) {
            lists.forEach(function (l) {
              if (l.id === 'wl_watch') rs.forEach(function (r) { if (l.items.indexOf(r.code) < 0) l.items.push(r.code); });
            });
            return lists;
          });
          TA.shell.refreshSidebarBadges();
          TA.ui.toast({ title: '已加入 ' + rs.length + ' 只到自选', type: 'success' });
        });
        root.querySelector('#toStrategy').addEventListener('click', function () {
          TA.ui.toast({ title: '已携带当前条件', desc: '可在策略编辑器中补充买卖与仓位规则', type: 'info' });
          TA.router.go('/strategies/new');
        });
        root.querySelector('#toBacktest').addEventListener('click', function () { TA.router.go('/backtest/new'); });
        root.querySelector('#expRes').addEventListener('click', function () {
          var rs = rows();
          TA.table.exportCsv(rs, [
            { title: '代码', key: 'code' }, { title: '名称', key: 'name' }, { title: '评分', key: 'score' },
            { title: '最新价', key: 'price' }, { title: '涨跌幅', csv: function (r) { return r.pct + '%'; } },
            { title: '入选原因', csv: function (r) { return r.reasons.join('；'); } }
          ], '选股结果');
        });
      }
    };
  };

  /* ==========================================================
     模板库
     ========================================================== */
  P.templates = function () {
    var tpls = TA.mock.screenTemplates();
    var saved = TA.store.savedScreens();
    var ICONS = { '稳健': 'shield', '进攻': 'trendingUp', '博弈': 'zap' };

    var html =
      '<div class="crumbs"><a href="#/screener">选股</a><span class="sep">/</span><span>模板库</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">策略模板库</div>' +
        '<div class="page-sub">拿来就能用，参数可以随便改</div></div></div>';

    html += '<div class="section"><div class="section-head"><span class="st">内置模板</span>' +
      '<span class="hint">点击卡片一键套用</span></div>' +
      '<div class="grid grid-4">' +
      tpls.map(function (t) {
        return '<div class="tpl-card" data-tpl="' + t.id + '">' +
          '<div class="tc-head"><div class="tc-icon">' + TA.icon(ICONS[t.tag] || 'layers') + '</div>' +
            '<div><div class="tc-name">' + TA.esc(t.name) + '</div>' +
            '<div class="text-xs muted">' + t.conds + ' 个条件</div></div>' +
            '<span class="tag ' + (t.tag === '进攻' ? 'red' : (t.tag === '稳健' ? 'green' : 'warn')) + '" style="margin-left:auto">' + t.tag + '</span></div>' +
          '<div class="tc-desc">' + TA.esc(t.desc) + '</div>' +
          '<div class="tc-foot"><span>' + TA.icon('flame', 'sm') + t.hot + ' 人使用</span>' +
            '<span class="up">近一年 ' + fmt.pct(t.ret, 1, false) + '</span>' +
            '<span class="spacer"></span><span class="text-xs" style="color:var(--brand)">一键套用</span></div>' +
          '</div>';
      }).join('') + '</div></div>';

    html += '<div class="section"><div class="section-head"><span class="st">我保存的条件</span></div>' +
      '<div class="table-wrap"><div id="savedBox"></div></div></div>';

    return {
      html: html,
      mount: function (root) {
        TA.on(root, 'click', '[data-tpl]', function (e, t) {
          applyTemplate(t.getAttribute('data-tpl'));
        });
        function renderSaved() {
          var list = TA.store.savedScreens();
          TA.table.render(root.querySelector('#savedBox'), {
            rowKey: 'id', rows: list, pageSize: 10,
            columns: [
              { key: 'name', title: '名称', html: function (r) { return '<b>' + TA.esc(r.name) + '</b>'; } },
              { key: 'desc', title: '条件摘要' },
              { key: 'count', title: '上次命中', align: 'right', format: function (r) { return r.count + ' 只'; } },
              { key: 'updated', title: '更新时间', align: 'right' },
              {
                key: 'act', title: '', align: 'right', html: function (r) {
                  return '<div class="row-actions"><button class="btn btn-ghost btn-sm" data-use="' + r.id + '">载入</button>' +
                    '<button class="btn btn-ghost btn-sm btn-icon" data-del="' + r.id + '">' + TA.svg('trash') + '</button></div>';
                }
              }
            ],
            empty: { title: '还没有保存过条件', desc: '在筛选器里配好条件后，点「保存条件」就会出现在这里。' }
          });
        }
        renderSaved();
        TA.on(root, 'click', '[data-use]', function (e, t) {
          TA.ui.toast({ title: '已载入条件（演示）', desc: '正式版会还原完整条件组合', type: 'info' });
          loadPreset('value');
        });
        TA.on(root, 'click', '[data-del]', function (e, t) {
          var id = t.getAttribute('data-del');
          TA.store.saveSavedScreens(TA.store.savedScreens().filter(function (x) { return x.id !== id; }));
          renderSaved();
          TA.ui.toast({ title: '已删除', type: 'success' });
        });
      }
    };
  };

  /** 模板 → 预置条件 */
  function applyTemplate(id) {
    var PRESET = {
      t1: { pe: '<20', pb: '<2', dividend: '>3', roe: '>10' },
      t2: { revGrowth: '>20', profitGrowth: '>25', roe: '>15' },
      t3: { pct: '>0', volumeRatio: '>1.2', amount: '>5' },
      t4: { pct: '<0', upDays: '<0', volumeRatio: '>1.3' },
      t5: { turnover: '<3', roe: '>12' },
      t6: { dividend: '>4' },
      t7: { mktcap: '>500', maBull: true },
      t8: { mainInflow: '>0.5', turnover: '>1' }
    };
    var p = PRESET[id] || {};
    state.groups.forEach(function (g) { g.conds = []; });
    Object.keys(p).forEach(function (k) {
      var f = fieldOf(k);
      if (!f) return;
      var g = state.groups.filter(function (x) { return x.cat === f.cat; })[0];
      if (!g) return;
      if (f.type === 'bool') g.conds.push({ field: k, op: 'isTrue', value: '' });
      else {
        var m = String(p[k]).match(/([<>])(\d+)/);
        g.conds.push({ field: k, op: m[1] === '<' ? 'lt' : 'gt', value: m[2] });
      }
    });
    state.exclude = [];
    TA.router.go('/screener');
    TA.ui.toast({ title: '模板已套用', desc: '可在筛选器中继续调整参数', type: 'success' });
  }
  function loadPreset(kind) {
    state.groups.forEach(function (g) { g.conds = []; });
    var g = state.groups.filter(function (x) { return x.cat === '基本面'; })[0];
    g.conds.push({ field: 'pe', op: 'lt', value: '25' });
    g.conds.push({ field: 'roe', op: 'gt', value: '15' });
    TA.router.go('/screener');
  }
  P.loadPreset = loadPreset;

})(window);
