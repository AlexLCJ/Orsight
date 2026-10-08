/* ==========================================================
   shell.js — 顶栏导航 / 侧边栏 / 全局搜索 / 通知 / 账户菜单
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;
  var fmt = TA.fmt;

  /* ---------------- 导航配置 ---------------- */
  var NAV = [
    {
      key: 'market', name: '行情', icon: 'activity', defaultPath: '/market/dashboard',
      groups: [{ label: '行情中心', items: [
        { id: 'dashboard', name: '行情看板', icon: 'activity', path: '/market/dashboard' },
        { id: 'watchlist', name: '自选清单', icon: 'star', path: '/market/watchlist', badge: 'watchlistCount' },
        { id: 'heatmap', name: '市场分布', icon: 'grid', path: '/market/heatmap' },
        { id: 'alerts', name: '行情预警（Demo）', icon: 'bell', path: '/market/alerts' }
      ] }]
    },
    {
      key: 'screener', name: '选股', icon: 'filter', defaultPath: '/screener',
      groups: [{ label: '主观选股', items: [
        { id: 'screener', name: '股票筛选器', icon: 'filter', path: '/screener' },
        { id: 'templates', name: '模板库', icon: 'layers', path: '/screener/templates' },
        { id: 'screenResult', name: '选股结果', icon: 'list', path: '/screener/result', hide: true }
      ] }]
    },
    {
      key: 'strategy', name: '我的策略', icon: 'save', defaultPath: '/strategies',
      groups: [
        { label: '策略管理', items: [
          { id: 'strategies', name: '策略列表', icon: 'save', path: '/strategies' },
          { id: 'strategyNew', name: '新建策略', icon: 'plus', path: '/strategies/new' },
          { id: 'strategyEditor', name: '策略编辑器', icon: 'sliders', path: '/strategies/new', hide: true }
        ] },
        { label: '从选股开始', items: [
          { id: 'strategyTemplates', name: '策略模板', icon: 'layers', path: '/screener/templates' },
          { id: 'strategyFromScreen', name: '先筛选股票', icon: 'filter', path: '/screener' }
        ] }
      ]
    },
    {
      key: 'backtest', name: '回测', icon: 'barChart', defaultPath: '/backtest',
      groups: [{ label: '策略回测', items: [
        { id: 'backtestList', name: '我的回测', icon: 'clock', path: '/backtest' },
        { id: 'backtestNew', name: '新建回测', icon: 'plus', path: '/backtest/new' },
        { id: 'backtestReport', name: '回测报告', icon: 'fileText', path: '/backtest/report/bt_1', hide: true },
        { id: 'backtestCred', name: '可信度体检', icon: 'shield', path: '/backtest/credibility/bt_1', hide: true },
        { id: 'backtestCompare', name: '策略对比', icon: 'gitBranch', path: '/backtest/compare' }
      ] }]
    },
    {
      key: 'tracking', name: '模拟跟踪', icon: 'wallet', defaultPath: '/trade',
      groups: [{ label: '模拟跟踪', items: [
        { id: 'tradeAccount', name: '跟踪总览', icon: 'wallet', path: '/trade' },
        { id: 'tradePositions', name: '模拟持仓', icon: 'briefcase', path: '/trade/positions' },
        { id: 'tradeRecords', name: '交易记录', icon: 'list', path: '/trade/records' },
        { id: 'tradeAnalysis', name: '盈亏分析', icon: 'pieChart', path: '/trade/analysis' }
      ] }]
    },
    {
      key: 'factor', name: '因子', icon: 'flask', defaultPath: '/factors',
      groups: [{ label: '因子工坊 · 进阶', items: [
        { id: 'factors', name: '因子库', icon: 'database', path: '/factors' },
        { id: 'factorBuilder', name: '自己定义信号', icon: 'tool', path: '/factors/builder' },
        { id: 'factorCombine', name: '信号组合', icon: 'layers', path: '/factors/combine' },
        { id: 'myFactors', name: '我的因子库', icon: 'bookmark', path: '/factors/mine', badge: 'myFactorCount' }
      ] }]
    },
    {
      key: 'agent', name: 'Agent', icon: 'bot', defaultPath: '/agent',
      groups: [{ label: 'AI 投研', items: [
        { id: 'agentAssistant', name: '投研智能助手', icon: 'message', path: '/agent', tag: 'AI' },
        { id: 'agentScreener', name: '说话选股', icon: 'filter', path: '/agent/screener' },
        { id: 'agentFactors', name: '信号研究', icon: 'flask', path: '/agent/factors' },
        { id: 'agentResearch', name: '研报问答', icon: 'fileText', path: '/agent/research' },
        { id: 'agentPlugins', name: 'Agent 插件', icon: 'tool', path: '/agent/plugins' },
        { id: 'agentDecisions', name: '决策流水', icon: 'list', path: '/agent/decisions' },
        { id: 'agentPerformance', name: '表现追踪', icon: 'barChart', path: '/agent/performance' }
      ] }]
    },
    {
      key: 'research', name: '研究', icon: 'fileText', defaultPath: '/research',
      groups: [{ label: '研报与资讯 · 进阶', items: [
        { id: 'researchReports', name: '研报中心', icon: 'fileText', path: '/research' },
        { id: 'researchNews', name: '新闻舆情', icon: 'newspaper', path: '/research/news' },
        { id: 'researchFollow', name: '我的关注', icon: 'bookmark', path: '/research/follows' }
      ] }]
    }
  ];

  var FOOT = [
    { id: 'settings', name: '设置', icon: 'settings', path: '/settings' },
    { id: 'help', name: '帮助与引导', icon: 'help', path: '/help' }
  ];

  var BADGES = {
    watchlistCount: function () { return TA.store.watchlists()[0].items.length; },
    alertCount: function () {
      return TA.store.alerts().filter(function (a) { return a.status === 'on'; }).length;
    },
    myFactorCount: function () { return TA.store.myFactors().length; }
  };

  function moduleOf(key) {
    return NAV.filter(function (m) { return m.key === key; })[0] || NAV[0];
  }
  function allItems() {
    var out = [];
    NAV.forEach(function (m) {
      m.groups.forEach(function (g) {
        g.items.forEach(function (it) { out.push({ module: m.key, name: m.name + ' · ' + it.name, path: it.path, icon: it.icon }); });
      });
    });
    return out;
  }

  var Shell = TA.shell = {
    NAV: NAV,
    currentModule: 'market',

    /* ---------------- 渲染顶栏 ---------------- */
    renderTopbar: function () {
      var nav = TA.$('#mainNav');
      nav.innerHTML = NAV.filter(function (m) { return m.top !== false; }).map(function (m) {
        return '<a class="nav-item" data-module="' + m.key + '" href="#' + m.defaultPath + '">' + m.name + '</a>';
      }).join('');

      TA.$('#logoIcon').innerHTML =
        '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M5 3h3v9l7-9h4l-7 8 8 10h-4l-6-7.5V21H5z"/></svg>';

      // 移动端菜单按钮
      if (!TA.$('#mobileMenuBtn')) {
        var btn = TA.h('<button class="icon-btn" id="mobileMenuBtn" style="display:none">' + TA.svg('list') + '</button>');
        TA.$('#mainNav').parentNode.insertBefore(btn, TA.$('#mainNav'));
        btn.addEventListener('click', function () { document.body.classList.toggle('mobile-nav-open'); });
        var st = document.createElement('style');
        st.textContent = '@media (max-width:768px){#mobileMenuBtn{display:flex !important}}';
        document.head.appendChild(st);
      }

      // 主题按钮已在 theme.js 处理
      TA.$('#globalSearchTrigger').addEventListener('click', Shell.openSearch);
      TA.$('#notifyBtn').addEventListener('click', function (e) {
        e.stopPropagation();
        Shell.openNotifications(this);
      });
      TA.$('#avatarBtn').addEventListener('click', function (e) {
        e.stopPropagation();
        Shell.openAccountMenu(this);
      });
      Shell.refreshNotifyDot();
    },

    /* ---------------- 渲染侧边栏 ---------------- */
    renderSidebar: function (moduleKey) {
      var m = moduleOf(moduleKey);
      Shell.currentModule = m.key;
      var alerts = TA.store.alerts().filter(function (a) { return a.status === 'on'; }).length;

      var html =
        '<div class="workspace" id="wsBtn">' +
          '<span class="dot"></span><span class="w-name">我的工作区</span>' +
          '<span class="chev">' + TA.svg('chevronDown') + '</span>' +
        '</div>' +
        '<div class="menu">' +
          m.groups.map(function (g) {
            return '<div class="menu-group-label">' + TA.esc(g.label) + '</div>' +
              g.items.filter(function (it) { return !it.hide; }).map(function (it) {
                var b = it.badge && BADGES[it.badge] ? BADGES[it.badge]() : 0;
                return '<a class="menu-item" data-nav="' + it.id + '" href="#' + it.path + '">' +
                  TA.icon(it.icon) + '<span>' + TA.esc(it.name) + '</span>' +
                  (it.tag ? '<span class="sub-badge">' + it.tag + '</span>' : '') +
                  (b ? '<span class="badge">' + b + '</span>' : '') + '</a>';
              }).join('');
          }).join('') +
        '</div>' +
        '<div class="sidebar-foot">' +
          FOOT.map(function (f) {
            return '<a class="foot-item" data-nav="' + f.id + '" href="#' + f.path + '">' + TA.icon(f.icon) + '<span>' + f.name + '</span></a>';
          }).join('') +
        '</div>';

      var sb = TA.$('#sidebar');
      sb.innerHTML = html;

      var ws = TA.$('#wsBtn');
      ws.addEventListener('click', function (e) {
        e.stopPropagation();
        TA.ui.dropdown(ws, [
          { type: 'label', text: '工作区' },
          { key: 'w1', text: '我的工作区', icon: 'user', short: '当前' },
          { key: 'w2', text: '家人账户', icon: 'users' },
          { type: 'sep' },
          { key: 'new', text: '新建工作区', icon: 'plus', onClick: function () { TA.ui.toast({ title: '演示环境暂不支持新建工作区', type: 'info' }); } }
        ]);
      });
    },

    /* ---------------- 导航同步 ---------------- */
    syncNav: function (meta, path) {
      // 顶栏
      TA.$$('#mainNav .nav-item').forEach(function (a) {
        a.classList.toggle('active', a.getAttribute('data-module') === meta.module);
      });
      // 侧边栏模块切换
      if (Shell.currentModule !== meta.module) Shell.renderSidebar(meta.module);
      TA.$$('#sidebar .menu-item, #sidebar .foot-item').forEach(function (a) {
        a.classList.toggle('active', a.getAttribute('data-nav') === meta.nav);
      });
      document.body.classList.remove('mobile-nav-open');
    },

    refreshSidebarBadges: function () { Shell.renderSidebar(Shell.currentModule); },

    /* ---------------- 通知 ---------------- */
    refreshNotifyDot: function () {
      var list = TA.store.notifications();
      var unread = list.filter(function (n) { return !n.read; }).length;
      var dot = TA.$('#notifyDot');
      if (dot) dot.classList.toggle('on', unread > 0);
    },

    openNotifications: function (anchor) {
      var list = TA.store.notifications();
      var ICON = { alert: 'bell', agent: 'bot', backtest: 'barChart', report: 'fileText', system: 'info' };
      var html =
        '<div style="width:330px;max-height:420px;overflow:auto">' +
          '<div style="display:flex;align-items:center;padding:4px 10px 8px">' +
            '<b style="font-size:13px">通知</b>' +
            '<button class="btn btn-ghost btn-sm" id="markAll" style="margin-left:auto">全部已读</button>' +
          '</div>' +
          (list.length ? list.map(function (n) {
            return '<div class="dd-item" data-nid="' + n.id + '" style="align-items:flex-start;gap:10px">' +
              '<span style="margin-top:2px;color:var(--brand)">' + TA.icon(ICON[n.type] || 'info') + '</span>' +
              '<span style="flex:1;min-width:0">' +
                '<div style="font-size:13px;' + (n.read ? 'color:var(--muted)' : 'font-weight:500') + '">' + TA.esc(n.title) + '</div>' +
                '<div style="font-size:12px;color:var(--muted);margin-top:2px;white-space:normal">' + TA.esc(n.desc) + '</div>' +
                '<div style="font-size:11px;color:var(--muted-2);margin-top:3px">' + n.time + '</div>' +
              '</span>' +
              (n.read ? '' : '<span style="width:7px;height:7px;border-radius:50%;background:var(--brand);margin-top:6px"></span>') +
            '</div>';
          }).join('') : '<div class="tbl-empty">暂无通知</div>') +
          '<div class="dd-sep"></div>' +
          '<button class="dd-item" data-goto="notifications" style="justify-content:center;color:var(--brand)">查看全部通知</button>' +
        '</div>';
      var node = TA.h('<div class="dropdown" style="padding:8px">' + html + '</div>');
      document.body.appendChild(node);
      var r = anchor.getBoundingClientRect();
      node.style.left = Math.max(8, Math.min(r.right - node.offsetWidth, global.innerWidth - node.offsetWidth - 8)) + 'px';
      node.style.top = (r.bottom + 6) + 'px';

      function close() { node.remove(); document.removeEventListener('mousedown', outside); }
      function outside(e) { if (!node.contains(e.target) && !anchor.contains(e.target)) close(); }
      setTimeout(function () { document.addEventListener('mousedown', outside); }, 0);

      node.addEventListener('click', function (e) {
        if (e.target.closest('#markAll')) {
          TA.store.saveNotifications(TA.store.notifications().map(function (n) { n.read = true; return n; }));
          Shell.refreshNotifyDot(); close();
          TA.ui.toast({ title: '已全部标记为已读', type: 'success' });
          return;
        }
        var goto = e.target.closest('[data-goto]');
        if (goto) { close(); TA.router.go('/notifications'); return; }
        var item = e.target.closest('[data-nid]');
        if (item) {
          var id = item.getAttribute('data-nid');
          TA.store.saveNotifications(TA.store.notifications().map(function (n) { if (n.id === id) n.read = true; return n; }));
          Shell.refreshNotifyDot(); close();
        }
      });
    },

    /* ---------------- 账户菜单 ---------------- */
    openAccountMenu: function (anchor) {
      var s = TA.store.settings();
      TA.ui.dropdown(anchor, [
        { type: 'label', text: '李小满（演示账号）' },
        { key: 'account', text: '账户与用量', icon: 'user', onClick: function () { TA.router.go('/account'); } },
        { key: 'settings', text: '设置', icon: 'settings', onClick: function () { TA.router.go('/settings'); } },
        { key: 'help', text: '帮助与引导', icon: 'help', onClick: function () { TA.router.go('/help'); } },
        { type: 'sep' },
        {
          key: 'reset', text: '重置演示数据', icon: 'rotate', danger: true, onClick: function () {
            TA.ui.confirm({
              title: '重置演示数据？', danger: true, okText: '重置',
              message: '将清空本地保存的自选、策略、因子、回测与模拟盘数据，恢复到初始演示状态。'
            }).then(function (ok) {
              if (!ok) return;
              TA.store.clear();
              TA.ui.toast({ title: '已重置，正在刷新…', type: 'success' });
              setTimeout(function () { location.reload(); }, 600);
            });
          }
        }
      ], { align: 'right' });
    },

    /* ---------------- 全局搜索（⌘K） ---------------- */
    openSearch: function () {
      TA.ui.closeDropdown();
      var pages = allItems();
      TA.ui.modal({
        title: '全局搜索',
        size: 'lg',
        body:
          '<div style="position:relative;margin-bottom:10px">' +
            '<span style="position:absolute;left:12px;top:10px;color:var(--muted-2)">' + TA.icon('search') + '</span>' +
            '<input class="input lg" id="paletteInput" style="padding-left:38px;height:42px;font-size:14px" ' +
              'placeholder="搜索股票代码 / 名称 / 功能页面（试试 600519 或 回测）">' +
          '</div>' +
          '<div id="paletteResult" style="max-height:380px;overflow:auto"></div>' +
          '<div style="display:flex;gap:14px;padding-top:10px;border-top:1px solid var(--border);font-size:11px;color:var(--muted-2);margin-top:10px">' +
            '<span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 打开</span><span><kbd>Esc</kbd> 关闭</span>' +
          '</div>',
        foot: '',
        onMount: function (node, close) {
          var input = node.querySelector('#paletteInput');
          var resBox = node.querySelector('#paletteResult');
          var idx = 0, cur = [];

          function render() {
            var kw = input.value.trim();
            var stocks = kw ? TA.marketLive.search(kw, 6) : TA.store.recent().slice(0, 5).map(function (r) { return { code: r.id, name: r.name, recent: true }; });
            stocks = stocks.filter(function (s) { return !!TA.marketLive.stock(s.code); });
            var pagesHit = kw ? pages.filter(function (p) { return p.name.indexOf(kw) >= 0; }).slice(0, 6) : pages.slice(0, 5);
            cur = [];
            var html = '';
            if (!kw && stocks.length) html += '<div class="dd-label">最近浏览</div>';
            if (stocks.length) {
              html += '<div class="dd-label">' + (kw ? '股票' : '') + '</div>';
              html += stocks.map(function (s) {
                cur.push({ type: 'stock', id: s.code });
                var full = TA.marketLive.stock(s.code);
                return '<button class="dd-item" data-i="' + cur.length + '">' + TA.icon('trendingUp') +
                  '<span><b>' + TA.esc(s.name || full.name) + '</b> <span class="muted-2">' + s.code + '</span></span>' +
                  '<span class="dd-short ' + (full.pct === null ? '' : fmt.dir(full.pct)) + '">' + (full.pct === null ? '无报价' : fmt.pct(full.pct)) + '</span></button>';
              }).join('');
            }
            if (pagesHit.length) {
              html += '<div class="dd-label">功能页面</div>';
              html += pagesHit.map(function (p) {
                cur.push({ type: 'page', id: p.path });
                return '<button class="dd-item" data-i="' + cur.length + '">' + TA.icon(p.icon) +
                  '<span>' + TA.esc(p.name) + '</span><span class="dd-short">跳转</span></button>';
              }).join('');
            }
            if (!html) html = '<div class="tbl-empty">没有找到「' + TA.esc(kw) + '」相关内容</div>';
            resBox.innerHTML = html;
            idx = 0; highlight();
          }
          function highlight() {
            resBox.querySelectorAll('.dd-item').forEach(function (b, i) {
              b.style.background = i === idx ? 'var(--brand-soft)' : '';
            });
          }
          function go(i) {
            var item = cur[i];
            if (!item) return;
            close();
            if (item.type === 'stock') {
              var s = TA.marketLive.stock(item.id);
              TA.store.pushRecent({ id: s.code, name: s.name });
              TA.router.go('/stock/' + s.code);
            } else {
              TA.router.go(item.id);
            }
          }
          input.addEventListener('input', render);
          TA.marketLive.ensure().then(function () { if (node.isConnected) render(); }).catch(function () { if (node.isConnected) render(); });
          input.addEventListener('keydown', function (e) {
            if (e.key === 'ArrowDown') { idx = Math.min(cur.length - 1, idx + 1); highlight(); e.preventDefault(); }
            else if (e.key === 'ArrowUp') { idx = Math.max(0, idx - 1); highlight(); e.preventDefault(); }
            else if (e.key === 'Enter') go(idx);
          });
          resBox.addEventListener('click', function (e) {
            var b = e.target.closest('.dd-item');
            if (b) go(parseInt(b.getAttribute('data-i'), 10) - 1);
          });
          setTimeout(function () { input.focus(); }, 20);
          render();
        }
      });
    },

    init: function () {
      Shell.renderTopbar();
      Shell.renderSidebar('market');

      // 填充静态 data-icon 图标（顶栏搜索/通知等）
      TA.$$('[data-icon]').forEach(function (el) {
        el.innerHTML = TA.svg(el.getAttribute('data-icon'));
      });

      // ⌘K / Ctrl+K
      document.addEventListener('keydown', function (e) {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          Shell.openSearch();
        }
      });
    }
  };

})(window);
