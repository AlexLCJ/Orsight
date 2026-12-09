/* ==========================================================
   utils.js — 图标库 / DOM 助手 / 格式化 / 随机数
   全局命名空间：window.TA
   ========================================================== */
(function (global) {
  'use strict';

  var TA = global.TA = global.TA || {};

  /* ---------------------------------------------------------
     1. 图标库（24x24 描边风格）
     --------------------------------------------------------- */
  var P = {
    search: '<circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>',
    bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    chevronDown: '<path d="M6 9l6 6 6-6"/>',
    chevronUp: '<path d="M18 15l-6-6-6 6"/>',
    chevronRight: '<path d="M9 18l6-6-6-6"/>',
    chevronLeft: '<path d="M15 18l-6-6 6-6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M18 6L6 18M6 6l12 12"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    star: '<path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>',
    filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z"/>',
    layers: '<path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    trendingUp: '<path d="M23 6l-9.5 9.5-5-5L1 18"/><path d="M17 6h6v6"/>',
    trendingDown: '<path d="M23 18l-9.5-9.5-5 5L1 6"/><path d="M17 18h6v-6"/>',
    barChart: '<path d="M12 20V10M18 20V4M6 20v-4"/>',
    barChart2: '<path d="M18 20V10M12 20V4M6 20v-6"/>',
    pieChart: '<path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/>',
    zap: '<path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>',
    cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/>',
    bot: '<rect x="4" y="7" width="16" height="13" rx="3"/><circle cx="9.5" cy="13" r="1.2"/><circle cx="14.5" cy="13" r="1.2"/><path d="M12 7V4"/><circle cx="12" cy="3" r="1"/><path d="M2 12v3M22 12v3"/>',
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
    fileText: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M16 13H8M16 17H8M10 9H8"/>',
    newspaper: '<rect x="2" y="3" width="20" height="18" rx="2"/><path d="M7 8h6M7 12h10M7 16h10M17 3v18"/>',
    globe: '<circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4.5" ry="10"/><path d="M2 12h20M4 6h16M4 18h16"/>',
    code: '<path d="M8 5l-7 7 7 7M16 5l7 7-7 7M14 3l-4 18"/>',
    message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    wallet: '<rect x="2" y="6" width="20" height="13" rx="2"/><path d="M2 10h20"/><circle cx="17" cy="14.5" r="1"/>',
    briefcase: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    alert: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    refresh: '<path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5M12 15V3"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5M12 3v12"/>',
    share: '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="M16 6l-4-4-4 4M12 2v13"/>',
    copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
    play: '<path d="M5 3l14 9-14 9V3z"/>',
    pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
    moreH: '<circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/><circle cx="5" cy="12" r="1.2"/>',
    moreV: '<circle cx="12" cy="12" r="1.2"/><circle cx="12" cy="5" r="1.2"/><circle cx="12" cy="19" r="1.2"/>',
    arrowUp: '<path d="M12 19V5M5 12l7-7 7 7"/>',
    arrowDown: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
    arrowRight: '<path d="M5 12h14M12 5l7 7-7 7"/>',
    arrowLeft: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
    home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
    users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><path d="M1 1l22 22"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M22 6l-10 7L2 6"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    externalLink: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6M10 14L21 3"/>',
    sparkles: '<path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z"/><path d="M19 15l.7 1.8L21.5 17.5l-1.8.7L19 20l-.7-1.8L16.5 17.5l1.8-.7L19 15z"/>',
    flask: '<path d="M9 3h6M10 3v6.5L4.7 17.8A2 2 0 0 0 6.4 21h11.2a2 2 0 0 0 1.7-3.2L14 9.5V3"/><path d="M8.5 14h7"/>',
    gauge: '<path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><path d="M16 16h.01"/>',
    pin: '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
    drag: '<circle cx="9" cy="6" r="1.3"/><circle cx="9" cy="12" r="1.3"/><circle cx="9" cy="18" r="1.3"/><circle cx="15" cy="6" r="1.3"/><circle cx="15" cy="12" r="1.3"/><circle cx="15" cy="18" r="1.3"/>',
    percent: '<path d="M19 5L5 19"/><circle cx="7.5" cy="7.5" r="2.5"/><circle cx="16.5" cy="16.5" r="2.5"/>',
    database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>',
    flame: '<path d="M12 22c4 0 7-2.8 7-6.5 0-4.5-4-6-4-9.5 0 0-2 1.5-2 4 0-1.5-1-3-3-4 0 3-3 4-3 9.5C7 19.2 8 22 12 22z"/>',
    bookmark: '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    creditCard: '<rect x="1" y="4" width="22" height="16" rx="2"/><path d="M1 10h22"/>',
    award: '<circle cx="12" cy="8" r="7"/><path d="M8.21 13.89L7 23l5-3 5 3-1.21-9.12"/>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8M7 3v5h8"/>',
    send: '<path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"/>',
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/>',
    inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    server: '<rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6 6h.01M6 18h.01"/>',
    tool: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    logOut: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/>',
    table: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>',
    layout: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9"/>',
    gitBranch: '<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
    crosshair: '<circle cx="12" cy="12" r="10"/><path d="M22 12h-4M6 12H2M12 6V2M12 22v-4"/>',
    scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4L8.12 15.88M14.47 14.48L20 20M8.12 8.12L12 12"/>',
    scale: '<path d="M12 3v18M7 21h10M4 7h16M4 7l-2 6h4L4 7zM20 7l-2 6h4l-2-6z"/>',
    volume: '<path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/>',
    bellOff: '<path d="M13.73 21a2 2 0 0 1-3.46 0M18.63 13A17.89 17.89 0 0 1 18 8M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14M18 8a6 6 0 0 0-9.33-5"/><path d="M1 1l22 22"/>',
    zoomIn: '<circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35M11 8v6M8 11h6"/>',
    maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>',
    rotate: '<path d="M23 4v6h-6"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
    repeat: '<path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>'
  };

  TA.ICONS = P;

  /** 生成图标 HTML：<span class="si [size]">…</span> */
  TA.icon = function (name, size) {
    var d = P[name] || P.info;
    return '<span class="si' + (size ? ' ' + size : '') + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg></span>';
  };
  /** 只取 svg 本体（用于按钮内部） */
  TA.svg = function (name, sw) {
    var d = P[name] || P.info;
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + (sw || 1.8) +
      '" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>';
  };
  /** 实心图标（品牌 logo 等） */
  TA.iconFill = function (d, size) {
    return '<span class="si' + (size ? ' ' + size : '') + '"><svg viewBox="0 0 24 24" fill="currentColor">' + d + '</svg></span>';
  };

  /* ---------------------------------------------------------
     2. DOM 助手
     --------------------------------------------------------- */
  TA.$ = function (sel, root) { return (root || document).querySelector(sel); };
  TA.$$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /** 字符串 → DOM 节点 */
  TA.h = function (html) {
    var t = document.createElement('template');
    t.innerHTML = String(html).trim();
    return t.content.firstElementChild;
  };

  /** HTML 转义 */
  TA.esc = function (s) {
    if (s === null || s === undefined) return '';
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  /** 事件委托 */
  TA.on = function (root, evt, sel, fn) {
    root.addEventListener(evt, function (e) {
      var t = e.target.closest(sel);
      if (t && root.contains(t)) fn.call(t, e, t);
    });
  };

  TA.debounce = function (fn, wait) {
    var t;
    return function () {
      var args = arguments, ctx = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(ctx, args); }, wait || 150);
    };
  };

  TA.uid = function (p) {
    return (p || 'id') + '_' + Math.random().toString(36).slice(2, 9);
  };

  TA.sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  TA.clamp = function (v, a, b) { return Math.min(b, Math.max(a, v)); };

  /* ---------------------------------------------------------
     3. 格式化
     --------------------------------------------------------- */
  var fmt = TA.fmt = {};

  fmt.num = function (v, d) {
    if (v === null || v === undefined || isNaN(v)) return '--';
    var n = Number(v);
    var digits = d === undefined ? 2 : d;
    return n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  };

  fmt.int = function (v) {
    if (v === null || v === undefined || isNaN(v)) return '--';
    return Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 0 });
  };

  /** 带符号百分比：0.0123 → +1.23% */
  fmt.pct = function (v, d, withSign) {
    if (v === null || v === undefined || isNaN(v)) return '--';
    var digits = d === undefined ? 2 : d;
    var s = Number(v).toFixed(digits) + '%';
    if (withSign === false) return s;
    return (Number(v) > 0 ? '+' : '') + s;
  };

  /** 金额缩写：亿 / 万 */
  fmt.money = function (v, unit) {
    if (v === null || v === undefined || isNaN(v)) return '--';
    var n = Number(v);
    var abs = Math.abs(n);
    if (unit === 'yuan') return fmt.int(n);
    if (abs >= 1e8) return (n / 1e8).toFixed(2) + '亿';
    if (abs >= 1e4) return (n / 1e4).toFixed(2) + '万';
    return fmt.num(n, 0);
  };

  /** 市值等：直接给「亿」为单位的数值 */
  fmt.yi = function (v) {
    if (v === null || v === undefined || isNaN(v)) return '--';
    return Number(v).toFixed(1) + '亿';
  };

  fmt.date = function (d) {
    if (!d) return '--';
    var dt = (d instanceof Date) ? d : new Date(d);
    if (isNaN(dt)) return String(d);
    return dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate());
  };
  fmt.time = function (d) {
    var dt = (d instanceof Date) ? d : new Date(d);
    return pad(dt.getHours()) + ':' + pad(dt.getMinutes());
  };
  fmt.datetime = function (d) { return fmt.date(d) + ' ' + fmt.time(d); };
  fmt.rel = function (d) {
    var diff = (Date.now() - new Date(d).getTime()) / 1000;
    if (diff < 60) return '刚刚';
    if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
    if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
    if (diff < 86400 * 7) return Math.floor(diff / 86400) + ' 天前';
    return fmt.date(d);
  };
  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  /** 涨跌色 class */
  fmt.dir = function (v) { return Number(v) > 0 ? 'up' : (Number(v) < 0 ? 'down' : 'flat'); };
  fmt.sign = function (v, d) {
    var n = Number(v);
    if (isNaN(n)) return '--';
    return (n > 0 ? '+' : '') + fmt.num(n, d === undefined ? 2 : d);
  };

  /** 数字 → 中文星标（1-5，支持 0.5） */
  fmt.stars = function (score) {
    var full = Math.floor(score), half = score - full >= .5, out = '';
    for (var i = 0; i < 5; i++) {
      out += '<span class="' + (i < full ? '' : (i === full && half ? '' : 'off')) + '">' +
        (i < full || (i === full && half) ? TA.svg('star') : TA.svg('star')) + '</span>';
    }
    return '<span class="stars">' + out + '</span>';
  };

  /* ---------------------------------------------------------
     4. 伪随机（可复现的模拟数据）
     --------------------------------------------------------- */
  TA.rand = function (seed) {
    var s = seed >>> 0 || 1;
    return function () {
      s |= 0; s = (s + 0x6D2B79F5) | 0;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  /** 基于种子的简易哈希（字符串 → 数字） */
  TA.hash = function (str) {
    var h = 2166136261;
    for (var i = 0; i < String(str).length; i++) {
      h ^= String(str).charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  };
  TA.pick = function (arr, rnd) { return arr[Math.floor((rnd || Math.random)() * arr.length) % arr.length]; };

  /* ---------------------------------------------------------
     5. 术语表（悬浮解释）
     --------------------------------------------------------- */
  TA.TERMS = {
    'Agent': '执行研究任务的助手角色。目录会说明它需要的输入、返回内容和实际接入状态；角色名称不等于模型或授权。',
    'Skills': '可复用的研究方法。只有经过适配、满足依赖并由服务端实际加载后才会生效，不会因选中标签而获得工具权限。',
    'MCP': '连接外部服务的一种接口方式。连接器仍需独立授权，并限定可以查询或执行的动作。',
    '因子': '选股信号（因子）',
    '选股信号（因子）': '给每只股票打分的一个规则，比如「最近 20 天涨得多」。分数高的股票更容易被选中。',
    'IC': '信息系数。信号打分与未来收益的相关性，越高说明信号越准。一般 0.03 以上算可用。',
    '夏普': '夏普比率。每承担 1 份波动换来的超额收益，>1 算不错，>2 很优秀。',
    '回撤': '最大回撤。从最高点跌到最低点的幅度，衡量你最多会亏多少。',
    '年化': '年化收益。把这段时间的收益折算成一整年的收益率，方便横向比较。',
    '换手率': '换手率。当天成交量占流通股的比例，越高说明交易越活跃。',
    '滑点': '滑点。下单价与实际成交价的差异，回测中用来模拟真实交易损耗。',
    '胜率': '盈利交易次数占总交易次数的比例。',
    '超额收益': '相对基准（如沪深300）多赚的部分。',
    '样本外': '没被用来调参的那段数据。样本外表现好，才说明策略不是「背答案」。',
    'PE': '市盈率。股价 ÷ 每股盈利，越低通常越"便宜"。',
    'PB': '市净率。股价 ÷ 每股净资产，衡量相对账面价值的溢价。',
    'ROE': '净资产收益率。公司用股东的钱赚钱的效率，长期 >15% 算优秀。',
    'MA': '移动平均线。过去 N 天收盘价的平均值，用来判断趋势方向。',
    'MACD': '指数平滑异同平均线。判断趋势强弱与转折的常用指标。',
    'RSI': '相对强弱指标。0-100，>70 偏热，<30 偏冷。',
    'KDJ': '随机指标。判断超买超卖的短线指标。',
    '布林带': '布林带。均线上下各画两条波动通道，突破上下轨常被视为极端信号。',
    '量比': '量比。当前成交量与过去 5 日平均的比值，>1 说明放量。',
    '北向资金': '通过沪深港通流入 A 股的外资，常被视作"聪明钱"风向。',
    '两融': '融资融券余额，反映杠杆资金参与度。',
    '调仓频率': '多久重新检查一次持仓并调整，日/周/月最常见。',
    '可信度': '可信度体检。检查这个回测结果有多大可能是运气而非真本事。'
  };

  /** 生成一个带术语解释的 span */
  TA.term = function (word, text) {
    var key = TA.TERMS[word] ? word : null;
    if (!key) return TA.esc(text || word);
    return '<span class="term" data-term="' + TA.esc(word) + '">' + TA.esc(text || word) + '</span>';
  };

  /* ---------------------------------------------------------
     6. 日期工具
     --------------------------------------------------------- */
  TA.dateAdd = function (base, days) {
    var d = new Date(base);
    d.setDate(d.getDate() + days);
    return d;
  };
  /** 生成从 end 往前倒推 count 个交易日（跳过周末）的日期数组 */
  TA.tradeDays = function (count, end) {
    var res = [], d = end ? new Date(end) : new Date();
    while (res.length < count) {
      var w = d.getDay();
      if (w !== 0 && w !== 6) res.unshift(new Date(d));
      d.setDate(d.getDate() - 1);
    }
    return res;
  };

})(window);
