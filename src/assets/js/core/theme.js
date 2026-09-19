/* ==========================================================
   theme.js — 深浅主题
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;

  var Theme = TA.theme = {
    KEY: 'ta-theme',

    current: function () {
      return document.documentElement.getAttribute('data-theme') || 'dark';
    },

    apply: function (t) {
      document.documentElement.setAttribute('data-theme', t);
      // 图标由静态双 SVG + CSS（html[data-theme]）控制，无需 JS 替换
      TA.store.update('settings', function (s) { s.theme = t; return s; });
    },

    toggle: function () {
      var next = Theme.current() === 'dark' ? 'light' : 'dark';
      Theme.apply(next);
      return next;
    },

    init: function () {
      var saved = TA.store.get('settings').theme;
      if (!saved) {
        saved = global.matchMedia && global.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
      }
      Theme.apply(saved);

      var btn = TA.$('#themeToggle');
      if (btn) btn.addEventListener('click', function () {
        Theme.toggle();
        TA.ui && TA.ui.toast({ type: 'info', title: '已切换为' + (Theme.current() === 'dark' ? '深色' : '浅色') + '主题', duration: 1400 });
      });
    }
  };

})(window);
