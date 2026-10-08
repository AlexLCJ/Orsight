/* ==========================================================
   app.js — 路由表注册与启动
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;
  var P = TA.pages;
  var R = TA.router;

  function h(fn, meta) {
    return function (params) {
      if (!fn) {
        return '<div class="page-head"><div class="ph-left"><div class="page-title">页面建设中</div>' +
          '<div class="page-sub">该模块的页面尚未实现</div></div></div>';
      }
      var out = fn(params, meta) || '';
      if (typeof out === 'string') out = { html: out };
      return out;
    };
  }
  function redirect(path) {
    return function () {
      return { html: '', mount: function () { TA.router.go(path, true); } };
    };
  }

  /* ---------------- 行情 ---------------- */
  R.add('/market/dashboard', h(P.dashboard), { module: 'market', nav: 'dashboard', title: '行情看板' });
  // 兼容旧收藏链接：/home 不再展示独立工作台，直接呈现行情看板。
  R.add('/home', h(P.dashboard), { module: 'market', nav: 'dashboard', title: '行情看板' });
  R.add('/market/watchlist', h(P.watchlist), { module: 'market', nav: 'watchlist', title: '自选清单' });
  R.add('/market/heatmap', h(P.heatmap), { module: 'market', nav: 'heatmap', title: '市场分布' });
  R.add('/market/alerts', h(P.alerts), { module: 'market', nav: 'alerts', title: '行情预警（Demo）' });
  R.add('/stock/:code', h(P.stock), { module: 'market', nav: 'watchlist', title: '个股详情' });

  /* ---------------- 选股 ---------------- */
  R.add('/screener', h(P.screener), { module: 'screener', nav: 'screener', title: '股票筛选器' });
  R.add('/screener/ai', redirect('/agent/screener'), { module: 'agent', nav: 'agentScreener', title: '说话选股' });
  R.add('/screener/result', h(P.result), { module: 'screener', nav: 'screenResult', title: '选股结果' });
  R.add('/screener/templates', h(P.templates), { module: 'screener', nav: 'templates', title: '模板库' });

  /* ---------------- 我的策略 ---------------- */
  R.add('/strategies', h(P.strategies), { module: 'strategy', nav: 'strategies', title: '我的策略' });
  R.add('/strategies/new', h(P.strategyEditor), { module: 'strategy', nav: 'strategyNew', title: '新建策略' });
  R.add('/strategies/:id', h(P.strategyEditor), { module: 'strategy', nav: 'strategies', title: '策略编辑器' });

  /* ---------------- 因子工坊 ---------------- */
  R.add('/factors', h(P.factors), { module: 'factor', nav: 'factors', title: '因子库' });
  R.add('/factors/builder', h(P.factorBuilder), { module: 'factor', nav: 'factorBuilder', title: '自己定义信号' });
  R.add('/factors/ai', redirect('/agent/factors'), { module: 'agent', nav: 'agentFactors', title: '信号研究' });
  R.add('/factors/combine', h(P.factorCombine), { module: 'factor', nav: 'factorCombine', title: '信号组合' });
  R.add('/factors/mine', h(P.myFactors), { module: 'factor', nav: 'myFactors', title: '我的因子库' });

  /* ---------------- 回测 ---------------- */
  R.add('/backtest', h(P.backtestList), { module: 'backtest', nav: 'backtestList', title: '我的回测' });
  R.add('/backtest/new', h(P.backtestNew), { module: 'backtest', nav: 'backtestNew', title: '新建回测' });
  R.add('/backtest/report/:id', h(P.backtestReport), { module: 'backtest', nav: 'backtestReport', title: '回测报告' });
  R.add('/backtest/credibility/:id', h(P.backtestCred), { module: 'backtest', nav: 'backtestCred', title: '可信度体检' });
  R.add('/backtest/compare', h(P.backtestCompare), { module: 'backtest', nav: 'backtestCompare', title: '策略对比' });

  /* ---------------- Agent ---------------- */
  R.add('/agent', h(P.agentAssistant), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/agent/screener', h(function (params) { params.mode = 'screener'; return P.agentAssistant(params); }), { module: 'agent', nav: 'agentScreener', title: '说话选股' });
  R.add('/agent/factors', h(function (params) { params.mode = 'factors'; return P.agentAssistant(params); }), { module: 'agent', nav: 'agentFactors', title: '信号研究' });
  R.add('/agent/research', h(function (params) { params.mode = 'research'; return P.agentAssistant(params); }), { module: 'agent', nav: 'agentResearch', title: '研报问答' });
  R.add('/agent/config', h(P.agentConfig), { module: 'agent', nav: 'agentAssistant', title: 'AI 配置' });
  R.add('/agent/plugins', h(P.agentPlugins), { module: 'agent', nav: 'agentPlugins', title: 'Agent 插件' });
  R.add('/agent/decisions', h(P.agentDecisions), { module: 'agent', nav: 'agentDecisions', title: '决策流水' });
  R.add('/agent/performance', h(P.agentPerformance), { module: 'agent', nav: 'agentPerformance', title: '表现追踪' });
  // 旧 Demo 收藏链接保留可达，但不再展示交易 Agent 创建与配置流程。
  R.add('/agent/create', h(P.agentAssistant), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/agent/config/:id', h(P.agentLegacy), { module: 'agent', nav: 'agentAssistant', title: 'Agent 入口已调整' });
  R.add('/agent/decisions/:id', h(P.agentDecisions), { module: 'agent', nav: 'agentDecisions', title: '决策流水' });
  R.add('/agent/performance/:id', h(P.agentPerformance), { module: 'agent', nav: 'agentPerformance', title: '表现追踪' });

  /* ---------------- 模拟跟踪 ---------------- */
  R.add('/trade', h(P.tradeAccount), { module: 'tracking', nav: 'tradeAccount', title: '模拟跟踪总览' });
  R.add('/trade/positions', h(P.tradePositions), { module: 'tracking', nav: 'tradePositions', title: '模拟持仓' });
  R.add('/trade/records', h(P.tradeRecords), { module: 'tracking', nav: 'tradeRecords', title: '交易记录' });
  R.add('/trade/analysis', h(P.tradeAnalysis), { module: 'tracking', nav: 'tradeAnalysis', title: '盈亏分析' });

  /* ---------------- 研究 ---------------- */
  R.add('/research', h(P.researchReports), { module: 'research', nav: 'researchReports', title: '研报中心' });
  R.add('/research/news', h(P.researchNews), { module: 'research', nav: 'researchNews', title: '新闻舆情' });
  R.add('/research/qa', redirect('/agent/research'), { module: 'agent', nav: 'agentResearch', title: '研报问答' });
  R.add('/research/follows', h(P.researchFollow), { module: 'research', nav: 'researchFollow', title: '我的关注' });

  /* ---------------- 系统 ---------------- */
  R.add('/settings', h(P.settings), { nav: 'settings', title: '设置' });
  R.add('/help', h(P.help), { nav: 'help', title: '帮助与引导' });
  R.add('/account', h(P.account), { nav: '', title: '账户与用量' });
  R.add('/notifications', h(P.notificationsPage), { nav: '', title: '通知中心' });

  R.otherwise(function () {
    return '<div class="empty" style="padding:90px 20px">' +
      '<div class="e-icon">' + TA.icon('alert', 'lg') + '</div>' +
      '<div class="e-title">页面不存在</div>' +
      '<div class="e-desc">地址 ' + TA.esc(TA.router.path()) + ' 没有对应的页面</div>' +
      '<a class="btn btn-primary" href="#/market/dashboard">回到行情看板</a></div>';
  });

  /* ---------------- 启动 ---------------- */
  function boot() {
    TA.theme.init();
    TA.shell.init();
    R.start();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})(window);
