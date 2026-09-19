/* ==========================================================
   router.js — 基于 hash 的前端路由
   页面注册：TA.router.add('/stock/:code', handler, { module:'market', nav:'watchlist' })
   handler(params) 可返回 HTML 字符串，或 { html, mount(root) }
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;

  var routes = [];
  var notFound = null;
  var current = null;

  function compile(pattern) {
    var keys = [];
    var rx = pattern.replace(/\/:([\w]+)/g, function (_, k) { keys.push(k); return '/([^/]+)'; });
    return { rx: new RegExp('^' + rx + '$'), keys: keys };
  }

  var Router = TA.router = {
    routes: routes,

    add: function (pattern, handler, meta) {
      var c = compile(pattern);
      routes.push({ pattern: pattern, rx: c.rx, keys: c.keys, handler: handler, meta: meta || {} });
      return Router;
    },

    otherwise: function (handler) { notFound = handler; return Router; },

    /** 当前路径（不含 #） */
    path: function () {
      var h = location.hash.replace(/^#/, '');
      return h || '/market/dashboard';
    },

    /** 当前路由路径（不含查询参数） */
    routePath: function () {
      return Router.path().split('?')[0] || '/market/dashboard';
    },

    /** Hash 查询参数。跨模块跳转用它传递 strategy、code、ids 等上下文。 */
    query: function (path) {
      var raw = String(path || Router.path()).split('?')[1] || '';
      var out = {};
      raw.split('&').forEach(function (part) {
        if (!part) return;
        var pair = part.split('=');
        var key = decodeURIComponent(pair.shift() || '');
        if (!key) return;
        out[key] = decodeURIComponent(pair.join('=') || '').replace(/\+/g, ' ');
      });
      return out;
    },

    go: function (path, replace) {
      var target = '#/' + String(path).replace(/^#?\/?/, '');
      if (location.hash === target) { Router.reload(); return; }
      if (replace) location.replace(target); else location.hash = target;
    },

    back: function () { history.back(); },

    reload: function () { resolve(true); },

    match: function (path) {
      var routePath = String(path || '').split('?')[0];
      var query = Router.query(path);
      for (var i = 0; i < routes.length; i++) {
        var m = routes[i].rx.exec(routePath);
        if (m) {
          var params = {};
          routes[i].keys.forEach(function (k, idx) { params[k] = decodeURIComponent(m[idx + 1]); });
          Object.keys(query).forEach(function (k) {
            if (params[k] === undefined) params[k] = query[k];
          });
          params.$query = query;
          return { route: routes[i], params: params };
        }
      }
      return null;
    },

    start: function () {
      global.addEventListener('hashchange', function () { resolve(); });
      if (!location.hash) location.replace('#/market/dashboard');
      resolve();
    }
  };

  function resolve(isReload) {
    var path = Router.path();
    var found = Router.match(path);
    var main = TA.$('#main');
    var loading = TA.$('#routeLoading');

    if (!found) {
      if (notFound) { render(notFound, {}, { pattern: path }); }
      return;
    }

    loading.classList.add('on');
    // 让 loading 条有机会渲染
    setTimeout(function () {
      try {
        render(found.route.handler, found.params, found.route.meta, path);
      } catch (err) {
        console.error('[router] 渲染失败', path, err);
        main.innerHTML = '<div class="notice danger"><span class="n-icon">' + TA.icon('alert') +
          '</span><div>页面渲染出错：<b>' + TA.esc(err.message) + '</b></div></div>';
      }
      loading.classList.remove('on');
    }, 60);

    current = path;
  }

  function render(handler, params, meta, path) {
    var main = TA.$('#main');
    var out = handler(params, meta) || '';
    var html = typeof out === 'string' ? out : (out.html || '');
    var mount = typeof out === 'object' ? out.mount : null;

    main.innerHTML = html;
    main.scrollTop = 0;
    main.classList.remove('animate-in');
    void main.offsetWidth;
    main.classList.add('animate-in');

    if (mount) { try { mount(main, params); } catch (e) { console.error('[router] mount 失败', e); } }

    // 更新导航高亮
    if (TA.shell) TA.shell.syncNav(meta, path);
    // 记录最近浏览
    if (meta && meta.title) document.title = meta.title + ' · TradingAssistant';
  }

})(window);
