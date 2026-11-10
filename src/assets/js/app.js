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
  R.add('/screener/ai', redirect('/agent'), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/screener/result', h(P.result), { module: 'screener', nav: 'screenResult', title: '选股结果' });
  R.add('/screener/templates', h(P.templates), { module: 'screener', nav: 'templates', title: '模板库' });

  /* ---------------- 我的策略 ---------------- */
  R.add('/strategies', h(P.strategies), { module: 'strategy', nav: 'strategies', title: '我的策略' });
  R.add('/strategies/new', h(P.strategyEditor), { module: 'strategy', nav: 'strategyNew', title: '新建策略' });
  R.add('/strategies/:id', h(P.strategyEditor), { module: 'strategy', nav: 'strategies', title: '策略编辑器' });

  /* ---------------- 因子工坊 ---------------- */
  R.add('/factors', h(P.factors), { module: 'factor', nav: 'factors', title: '因子库' });
  R.add('/factors/builder', h(P.factorBuilder), { module: 'factor', nav: 'factorBuilder', title: '自己定义信号' });
  R.add('/factors/ai', redirect('/agent'), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/factors/combine', h(P.factorCombine), { module: 'factor', nav: 'factorCombine', title: '信号组合' });
  R.add('/factors/mine', h(P.myFactors), { module: 'factor', nav: 'myFactors', title: '我的因子库' });

  /* ---------------- 回测 ---------------- */
  R.add('/backtest/workbench', h(P.backtestWorkbench), { module: 'backtest', nav: 'backtestList', title: '回测工作台' });
  R.add('/backtest', h(P.backtestList), { module: 'backtest', nav: 'backtestList', title: '历史回测' });
  R.add('/backtest/new', h(P.backtestNew), { module: 'backtest', nav: 'backtestNew', title: '新建回测' });
  R.add('/backtest/code/:id', h(P.backtestCode), { module: 'backtest', nav: 'backtestList', title: '代码查看' });
  R.add('/backtest/report/:id', h(P.backtestReport), { module: 'backtest', nav: 'backtestReport', title: '回测报告' });
  R.add('/backtest/credibility/:id', h(P.backtestCred), { module: 'backtest', nav: 'backtestCred', title: '可信度体检' });
  // 已移除的策略对比入口：旧书签回到真实历史列表。
  R.add('/backtest/compare', redirect('/backtest'), { module: 'backtest', nav: 'backtestList', title: '历史回测' });

  /* ---------------- Agent ---------------- */
  R.add('/agent', h(P.agentAssistant), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/agent/screener', redirect('/agent'), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/agent/factors', redirect('/agent'), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/agent/research', redirect('/agent'), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/agent/config', h(P.agentConfig), { module: 'agent', nav: 'agentAssistant', title: 'AI 配置' });
  // 同一个能力市场外框：分类/详情切换只更新内容区，不重建标题和分类栏。
  R.add('/agent/market', h(P.agentMarket), { module: 'agent', nav: 'agentMarket', title: '能力市场', reuse: 'agent-market' });
  R.add('/agent/market/:kind/:id', h(P.agentMarket), { module: 'agent', nav: 'agentMarket', title: '能力详情', reuse: 'agent-market' });
  // 兼容旧插件收藏；能力目录不再属于模型 API 配置。
  R.add('/agent/plugins', redirect('/agent/market?tab=tools'), { module: 'agent', nav: 'agentMarket', title: '能力市场' });
  R.add('/agent/decisions', redirect('/agent'), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/agent/performance', redirect('/agent'), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/agent/create', redirect('/agent'), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/agent/config/:id', redirect('/agent/config'), { module: 'agent', nav: 'agentAssistant', title: 'AI 配置' });
  R.add('/agent/decisions/:id', redirect('/agent'), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/agent/performance/:id', redirect('/agent'), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });

  /* ---------------- 模拟跟踪 ---------------- */
  R.add('/trade', h(P.tradeAccount), { module: 'tracking', nav: 'tradeAccount', title: '模拟跟踪总览' });
  R.add('/trade/positions', h(P.tradePositions), { module: 'tracking', nav: 'tradePositions', title: '模拟持仓' });
  R.add('/trade/records', h(P.tradeRecords), { module: 'tracking', nav: 'tradeRecords', title: '交易记录' });
  R.add('/trade/analysis', h(P.tradeAnalysis), { module: 'tracking', nav: 'tradeAnalysis', title: '盈亏分析' });

  /* ---------------- 研究（已移除） ---------------- */
  // 独立「研究」模块已移除：研报中心/新闻舆情/我的关注不再有页面，旧收藏统一回到投研智能助手。
  R.add('/research', redirect('/agent'), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });
  R.add('/research/:page', redirect('/agent'), { module: 'agent', nav: 'agentAssistant', title: '投研智能助手' });

  /* ---------------- 系统 ---------------- */
  R.add('/settings', h(P.settings), { nav: 'settings', title: '设置' });
  R.add('/help', h(P.help), { nav: 'help', title: '帮助与引导' });
  R.add('/account', h(P.account), { nav: '', title: '个人设置' });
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
    TA.store.init().catch(function(error){
      TA.ui.toast({title:'用户工作区暂不可用',desc:error.message+'；当前修改暂时无法保存，请稍后重试。',type:'error',duration:7000});
    }).then(function(){TA.shell.refreshSidebarBadges();R.start();});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})(window);
