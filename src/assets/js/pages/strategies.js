/* ==========================================================
   pages/strategies.js — 我的策略（列表 / 编辑器）
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA, fmt = TA.fmt;
  var P = TA.pages = TA.pages || {};

  var RULE_LIB = {
    buy: [
      '收盘价回踩 20 日均线（偏差 < 2%）',
      '收盘价突破 60 日新高',
      'MACD 金叉',
      '成交量 > 20 日均量 × 1.5',
      '主力资金连续 3 日净流入',
      'RSI < 30（超卖区）',
      '连续 3 日缩量下跌后收阳',
      'PE 低于行业平均水平',
      '北向资金连续 5 日加仓'
    ],
    sell: [
      '收盘价跌破 10 日均线',
      '收盘价跌破 20 日均线',
      '止盈 +20%',
      '止盈 +10%',
      '止损 -8%',
      '止损 -5%',
      'MACD 死叉',
      '持有超过 20 个交易日',
      '主力资金连续 3 日净流出',
      '移动止盈：回撤 8% 离场'
    ]
  };

  var FREQS = ['日', '周', '月', '手动'];
  var POOLS = ['全市场', '沪深300', '中证500', '中证800', '创业板', '科创板', '自选清单', '同行业'];

  /* ==========================================================
     我的策略列表
     ========================================================== */
  P.strategies = function () {
    var list = TA.store.strategies();
    var html =
      '<div class="crumbs"><span>策略管理</span><span class="sep">/</span><span>我的策略</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">我的策略</div>' +
        '<div class="page-sub">选股只是第一步，把「买什么 + 怎么买 + 买多少」拼成一套完整打法</div>' +
      '</div><div class="page-actions">' +
        '<a class="btn btn-default" href="#/screener">' + TA.icon('filter') + '先去选股</a>' +
        '<a class="btn btn-primary" href="#/strategies/new">' + TA.icon('plus') + '新建策略</a>' +
      '</div></div>';

    if (!list.length) {
      html += TA.ui.empty({
        icon: 'save', title: '还没有创建策略',
        desc: '策略 = 买入条件 + 卖出条件 + 仓位规则 + 调仓频率，全程点选，不用写代码。',
        action: '<a class="btn btn-primary" href="#/strategies/new">创建第一个策略</a>'
      });
      return html;
    }

    html += '<div class="grid grid-2">' + list.map(function (s) {
      var up = s.ret >= 0;
      return '<div class="strategy-card" data-id="' + s.id + '">' +
        '<div class="sc-head">' +
          '<div style="flex:1;min-width:0">' +
            '<div class="sc-name">' + TA.esc(s.name) +
              '<span class="tag ' + (s.status === 'on' ? 'green' : 'gray') + ' ml8">' + (s.status === 'on' ? '运行中' : '已停止') + '</span></div>' +
            '<div class="text-xs muted mt4">' + s.tags.map(function (t) { return '<span class="tag outline mr8">' + TA.esc(t) + '</span>'; }).join('') + '</div>' +
          '</div>' +
          '<label class="switch" data-act="toggle" data-id="' + s.id + '"><input type="checkbox"' + (s.status === 'on' ? ' checked' : '') + '><span class="track"></span></label>' +
        '</div>' +
        '<div class="sc-desc">' + TA.esc(s.desc) + '</div>' +
        '<div class="sc-metrics">' +
          '<div class="m"><div class="k">累计收益</div><div class="v ' + fmt.dir(s.ret) + '">' + fmt.pct(s.ret, 1) + '</div></div>' +
          '<div class="m"><div class="k">年化</div><div class="v ' + fmt.dir(s.annual) + '">' + fmt.pct(s.annual, 1) + '</div></div>' +
          '<div class="m"><div class="k">最大回撤</div><div class="v down">' + s.drawdown.toFixed(1) + '%</div></div>' +
          '<div class="m"><div class="k">胜率</div><div class="v">' + s.winRate.toFixed(1) + '%</div></div>' +
        '</div>' +
        '<div class="sc-foot">' +
          '<span class="text-xs muted">' + TA.icon('repeat', 'sm') + ' ' + s.freq + '调仓 · ' + s.pool + ' · 跑过 ' + s.runs + ' 次</span>' +
          '<span class="spacer"></span>' +
          '<button class="btn btn-default btn-sm" data-act="edit" data-id="' + s.id + '">编辑</button>' +
          '<button class="btn btn-soft btn-sm" data-act="bt" data-id="' + s.id + '">送回测</button>' +
          '<button class="btn btn-ghost btn-sm btn-icon" data-act="copy" data-id="' + s.id + '">' + TA.svg('copy') + '</button>' +
          '<button class="btn btn-ghost btn-sm btn-icon" data-act="del" data-id="' + s.id + '">' + TA.svg('trash') + '</button>' +
        '</div>' +
      '</div>';
    }).join('') + '</div>';

    html += '<div class="notice mt16"><span class="n-icon">' + TA.icon('info') + '</span>' +
      '<div>策略表现来自历史回测，<b>不代表未来收益</b>。正式使用前建议先跑一次「可信度体检」，再挂模拟盘观察。</div></div>';

    return {
      html: html,
      mount: function (root) {
        TA.on(root, 'click', '[data-act]', function (e, t) {
          var id = t.getAttribute('data-id'), act = t.getAttribute('data-act');
          e.stopPropagation();
          if (act === 'toggle') {
            TA.store.update('strategies', function (ls) {
              ls.forEach(function (s) { if (s.id === id) s.status = s.status === 'on' ? 'off' : 'on'; });
              return ls;
            });
            TA.router.reload();
          } else if (act === 'edit') {
            TA.router.go('/strategies/' + id);
          } else if (act === 'bt') {
            TA.router.go('/backtest/new?strategy=' + id);
          } else if (act === 'copy') {
            TA.store.update('strategies', function (ls) {
              var src = ls.filter(function (s) { return s.id === id; })[0];
              if (src) {
                var cp = JSON.parse(JSON.stringify(src));
                cp.id = TA.uid('st'); cp.name = src.name + ' 副本'; cp.status = 'off'; cp.runs = 0;
                ls.push(cp);
              }
              return ls;
            });
            TA.router.reload();
            TA.ui.toast({ title: '已复制策略', type: 'success' });
          } else if (act === 'del') {
            TA.ui.confirm({ title: '删除策略', danger: true, okText: '删除', message: '删除后不可恢复，相关的模拟盘任务也会停止。' }).then(function (ok) {
              if (!ok) return;
              TA.store.saveStrategies(TA.store.strategies().filter(function (s) { return s.id !== id; }));
              TA.router.reload();
              TA.ui.toast({ title: '已删除', type: 'success' });
            });
          }
        });
      }
    };
  };

  /* ==========================================================
     策略编辑器
     ========================================================== */
  var editorState = null;

  function blankStrategy() {
    return {
      id: TA.uid('st'), name: '', tags: ['自创'], status: 'off',
      freq: '日', pool: '沪深300',
      buy: [], sell: [],
      position: { single: 15, total: 90, holdCount: 8, industry: 30 }
    };
  }

  P.strategyEditor = function (params) {
    var id = params.id;
    var list = TA.store.strategies();
    var s = id ? list.filter(function (x) { return x.id === id; })[0] : null;
    editorState = s ? JSON.parse(JSON.stringify(s)) : blankStrategy();
    var isNew = !s;

    var html =
      '<div class="crumbs"><a href="#/strategies">我的策略</a><span class="sep">/</span><span>' + (isNew ? '新建策略' : TA.esc(s.name)) + '</span></div>' +
      '<div class="page-head"><div class="ph-left">' +
        '<div class="page-title">' + (isNew ? '策略编辑器' : TA.esc(s.name)) + '</div>' +
        '<div class="page-sub">点选即可定义完整交易模式 · 不用写代码，也不用 AI 替你做决定</div>' +
      '</div><div class="page-actions">' +
        '<a class="btn btn-default" href="#/strategies">取消</a>' +
        '<button class="btn btn-default" id="preCheck">' + TA.icon('shield') + '规则自检</button>' +
        '<button class="btn btn-primary" id="saveStrategy">' + TA.icon('save') + '保存策略</button>' +
      '</div></div>';

    html += '<div class="editor-layout">' +
      '<div>' +
        // 基本信息
        '<div class="card mb16"><div class="card-head"><span class="ct">基本信息</span></div><div class="card-body">' +
          '<div class="row gap12 wrap">' +
            '<div style="flex:2;min-width:200px"><div class="field-label">策略名称</div>' +
              '<input class="input" id="stName" value="' + TA.esc(editorState.name) + '" placeholder="例如：回踩均线买入法"></div>' +
            '<div style="flex:1;min-width:120px"><div class="field-label">调仓频率</div>' +
              '<select class="select" id="stFreq">' + FREQS.map(function (f) {
                return '<option' + (editorState.freq === f ? ' selected' : '') + '>' + f + '</option>';
              }).join('') + '</select></div>' +
            '<div style="flex:1;min-width:140px"><div class="field-label">股票池</div>' +
              '<select class="select" id="stPool">' + POOLS.map(function (f) {
                return '<option' + (editorState.pool === f ? ' selected' : '') + '>' + f + '</option>';
              }).join('') + '</select></div>' +
          '</div>' +
          '<div class="field" style="margin:12px 0 0"><div class="field-label">标签</div>' +
            '<div class="chip-wrap" id="stTags">' +
              ['趋势跟踪', '价值', '反转', '网格', '定投', '波段', '自创', '模板改'].map(function (t) {
                return '<span class="chip ' + (editorState.tags.indexOf(t) >= 0 ? 'active' : '') + '" data-tag="' + t + '">' + t + '</span>';
              }).join('') + '</div></div>' +
        '</div></div>' +

        '<div id="ruleArea"></div>' +
      '</div>' +

      // 右侧：规则总览 + 下一步
      '<div class="preview-panel">' +
        '<div class="pp-head"><div class="ct">规则总览</div>' +
          '<div class="text-xs muted mt8" id="ruleSummary">—</div></div>' +
        '<div class="pp-body">' +
          '<div class="col" style="gap:12px">' +
            '<div><div class="text-xs muted mb4">买入条件</div><div id="sumBuy" class="col" style="gap:4px"></div></div>' +
            '<div><div class="text-xs muted mb4">卖出条件</div><div id="sumSell" class="col" style="gap:4px"></div></div>' +
            '<div><div class="text-xs muted mb4">仓位与频率</div><div id="sumPos" class="text-sm"></div></div>' +
          '</div>' +
        '</div>' +
        '<div class="card-foot col" style="align-items:stretch;gap:8px">' +
          '<button class="btn btn-primary btn-block" id="toBacktest">' + TA.icon('barChart') + '送去回测验证</button>' +
          '<button class="btn btn-default btn-block" id="toSim">' + TA.icon('wallet') + '加入模拟跟踪</button>' +
          '<button class="btn btn-default btn-block" id="toAgent">' + TA.icon('bot') + '交给 Agent 托管</button>' +
        '</div>' +
      '</div>' +
    '</div>';

    return {
      html: html,
      mount: function (root) {
        function renderRules() {
          root.querySelector('#ruleArea').innerHTML =
            ruleBlock('buy', '买入条件', '满足后按仓位规则买入', 'arrowUp') +
            ruleBlock('sell', '卖出条件', '含止盈止损，触发即卖出', 'arrowDown') +
            positionBlock();
        }

        function ruleBlock(kind, title, hint, icon) {
          var arr = editorState[kind];
          return '<div class="rule-block ' + (kind === 'buy' ? 'buy' : 'sell') + '">' +
            '<div class="rb-head"><span class="rb-icon">' + TA.icon(icon) + '</span>' +
              '<span>' + title + '</span><span class="text-xs muted" style="font-weight:400">' + hint + '</span>' +
              '<span class="spacer"></span><span class="tag gray">' + arr.length + ' 条</span></div>' +
            '<div class="rb-body">' +
              (arr.length ? arr.map(function (r, i) {
                return '<div class="rule-item"><span class="ri-no">' + (i + 1) + '</span>' +
                  '<span>' + TA.esc(r) + '</span>' +
                  '<span class="ri-del" data-delrule="' + kind + '" data-i="' + i + '">' + TA.svg('x') + '</span></div>';
              }).join('') : '<div class="cond-empty">还没有条件，点击下方按钮添加</div>') +
              '<div class="add-rule" data-addrule="' + kind + '">' + TA.icon('plus') + '添加' + title + '</div>' +
            '</div></div>';
        }

        function positionBlock() {
          var p = editorState.position;
          return '<div class="rule-block pos">' +
            '<div class="rb-head"><span class="rb-icon">' + TA.icon('shield') + '</span><span>仓位与风控</span>' +
              '<span class="spacer"></span><span class="tag gray">强制</span></div>' +
            '<div class="rb-body">' +
              sliderRow('单票仓位上限', 'single', p.single, 5, 100, 5, '%') +
              sliderRow('总仓位上限', 'total', p.total, 10, 100, 5, '%') +
              sliderRow('最大持仓数', 'holdCount', p.holdCount, 1, 30, 1, ' 只') +
              sliderRow('单行业上限', 'industry', p.industry, 10, 100, 5, '%') +
            '</div></div>';
        }

        function sliderRow(label, key, val, min, max, step, unit) {
          return '<div class="row gap12">' +
            '<span class="text-sm" style="width:96px">' + label + '</span>' +
            '<input type="range" class="slider" data-pos="' + key + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + val + '">' +
            '<span class="text-sm bold mono" data-pv="' + key + '" style="width:52px;text-align:right">' + val + unit + '</span>' +
            '</div>';
        }

        function renderSummary() {
          var p = editorState.position;
          root.querySelector('#sumBuy').innerHTML = editorState.buy.length ?
            editorState.buy.map(function (r) { return '<div class="text-xs">· ' + TA.esc(r) + '</div>'; }).join('') :
            '<div class="text-xs muted-2">未设置</div>';
          root.querySelector('#sumSell').innerHTML = editorState.sell.length ?
            editorState.sell.map(function (r) { return '<div class="text-xs">· ' + TA.esc(r) + '</div>'; }).join('') :
            '<div class="text-xs muted-2">未设置</div>';
          root.querySelector('#sumPos').innerHTML =
            '单票 ≤ ' + p.single + '% · 总仓位 ≤ ' + p.total + '% · 最多 ' + p.holdCount + ' 只 · 单行业 ≤ ' + p.industry + '%<br>' +
            '<span class="muted">' + editorState.freq + '调仓 · 股票池：' + editorState.pool + '</span>';
          var n = editorState.buy.length + editorState.sell.length;
          root.querySelector('#ruleSummary').textContent = '共 ' + n + ' 条规则';
        }

        renderRules(); renderSummary();

        TA.on(root, 'click', '[data-addrule]', function (e, t) {
          var kind = t.getAttribute('data-addrule');
          TA.ui.modal({
            title: '添加' + (kind === 'buy' ? '买入' : '卖出') + '条件',
            size: 'sm',
            body: '<div class="text-xs muted mb8">从常见规则中选择，也可以稍后在文本里微调</div>' +
              '<div class="col" style="gap:6px;max-height:360px;overflow:auto">' +
              RULE_LIB[kind].map(function (r) {
                return '<div class="check-row" data-rule="' + TA.esc(r) + '"><span>' + TA.esc(r) + '</span>' +
                  '<span class="spacer"></span>' + TA.icon('plus', 'sm') + '</div>';
              }).join('') + '</div>',
            onMount: function (node, close) {
              TA.on(node, 'click', '[data-rule]', function (e, rr) {
                var text = rr.getAttribute('data-rule');
                if (editorState[kind].indexOf(text) < 0) editorState[kind].push(text);
                close(); renderRules(); renderSummary();
              });
            }
          });
        });

        TA.on(root, 'click', '[data-delrule]', function (e, t) {
          var kind = t.getAttribute('data-delrule'), i = parseInt(t.getAttribute('data-i'), 10);
          editorState[kind].splice(i, 1);
          renderRules(); renderSummary();
        });

        root.addEventListener('input', function (e) {
          var pos = e.target.getAttribute && e.target.getAttribute('data-pos');
          if (pos) {
            editorState.position[pos] = parseInt(e.target.value, 10);
            var pv = root.querySelector('[data-pv="' + pos + '"]');
            var unit = pos === 'holdCount' ? ' 只' : '%';
            if (pv) pv.textContent = editorState.position[pos] + unit;
            renderSummary();
          }
        });

        TA.on(root, 'click', '#stTags .chip', function (e, t) {
          var tag = t.getAttribute('data-tag');
          var i = editorState.tags.indexOf(tag);
          if (i >= 0) editorState.tags.splice(i, 1); else editorState.tags.push(tag);
          t.classList.toggle('active', i < 0);
        });

        root.querySelector('#stName').addEventListener('input', function (e) { editorState.name = e.target.value; });
        root.querySelector('#stFreq').addEventListener('change', function (e) { editorState.freq = e.target.value; renderSummary(); });
        root.querySelector('#stPool').addEventListener('change', function (e) { editorState.pool = e.target.value; renderSummary(); });

        root.querySelector('#preCheck').addEventListener('click', function () {
          var issues = [];
          if (!editorState.name.trim()) issues.push('还没有给策略起名字');
          if (!editorState.buy.length) issues.push('缺少买入条件，策略不会买入任何股票');
          if (!editorState.sell.length) issues.push('缺少卖出条件，只有买入没有卖出很危险');
          var hasStop = editorState.sell.some(function (r) { return r.indexOf('止损') >= 0; });
          if (!hasStop) issues.push('没有设置止损，单笔亏损可能失控');
          if (editorState.position.single > 40) issues.push('单票仓位 ' + editorState.position.single + '% 偏高，风险集中');
          if (editorState.position.industry > 50) issues.push('单行业上限过高，行业风险没有分散');

          TA.ui.modal({
            title: '规则自检', size: 'sm',
            body: issues.length
              ? '<div class="notice warn mb12"><span class="n-icon">' + TA.icon('alert') + '</span><div>发现 <b>' + issues.length + '</b> 个需要关注的地方</div></div>' +
                '<ul style="list-style:disc;padding-left:18px;font-size:13px;line-height:2;color:var(--muted)">' +
                issues.map(function (x) { return '<li>' + TA.esc(x) + '</li>'; }).join('') + '</ul>'
              : '<div class="notice info"><span class="n-icon">' + TA.icon('check') + '</span><div>规则完整，没有发现明显问题。建议继续送去回测验证。</div></div>' +
                '<div class="mt12 text-sm muted">接下来：回测 → 看可信度体检 → 加入模拟跟踪 → 再考虑交给 Agent。</div>',
            foot: '<button class="btn btn-default" onclick="TA.ui.close()">知道了</button>' +
              (issues.length ? '' : '<button class="btn btn-primary" id="pcGo">去回测</button>'),
            onMount: function (node, close) {
              var b = node.querySelector('#pcGo');
              if (b) b.addEventListener('click', function () { close(); save(function () { TA.router.go('/backtest/new?strategy=' + editorState.id); }); });
            }
          });
        });

        function save(cb) {
          if (!editorState.name.trim()) {
            TA.ui.toast({ title: '请先填写策略名称', type: 'error' });
            return false;
          }
          editorState.updated = fmt.date(new Date());
          TA.store.update('strategies', function (ls) {
            var i = -1;
            ls.forEach(function (x, idx) { if (x.id === editorState.id) i = idx; });
            if (i >= 0) ls[i] = editorState; else ls.push(editorState);
            return ls;
          });
          if (cb) { cb(); } else {
            TA.ui.toast({ title: '策略已保存', type: 'success' });
            TA.router.go('/strategies');
          }
          return true;
        }

        root.querySelector('#saveStrategy').addEventListener('click', function () { save(); });
        root.querySelector('#toBacktest').addEventListener('click', function () {
          save(function () { TA.router.go('/backtest/new?strategy=' + editorState.id); });
        });
        root.querySelector('#toSim').addEventListener('click', function () {
          save(function () { TA.router.go('/trade'); });
        });
        root.querySelector('#toAgent').addEventListener('click', function () {
          save(function () { TA.router.go('/agent/create?strategy=' + editorState.id); });
        });
      }
    };
  };

})(window);
