/* ==========================================================
   theme.js — 深浅主题
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;

  var Theme = TA.theme = {
    KEY: 'ta-theme',

    current: function () {
      return document.documentElement.getAttribute('data-theme') || 'light';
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
      // 每次打开 Demo 都以浅色开始；本次浏览仍可手动切换深色。
      Theme.apply('light');

      var btn = TA.$('#themeToggle');
      if (btn) btn.addEventListener('click', function () {
        Theme.toggle();
        TA.ui && TA.ui.toast({ type: 'info', title: '已切换为' + (Theme.current() === 'dark' ? '深色' : '浅色') + '主题', duration: 1400 });
      });
    }
  };

})(window);
