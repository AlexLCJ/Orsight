/* ==========================================================
   store.js — 本地状态与持久化（localStorage）
   AI / 后端接口尚未接入，所有数据均为本地模拟态
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;
  var NS = 'ta:';

  /* localStorage 在 file:// 或隐私模式下可能不可用，降级为内存存储 */
  var mem = {};
  var ls = (function () {
    try {
      localStorage.setItem('__ta_test__', '1');
      localStorage.removeItem('__ta_test__');
      return localStorage;
    } catch (e) {
      return {
        getItem: function (k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
        setItem: function (k, v) { mem[k] = String(v); },
        removeItem: function (k) { delete mem[k]; }
      };
    }
  })();

  var listeners = {};

  /** 各类数据的默认初始值（首次使用时惰性生成） */
  var DEFAULTS = {
    watchlists: function () { return TA.mock.defaultWatchlists(); },
    strategies: function () { return TA.mock.strategies(); },
    myFactors: function () { return TA.mock.myFactors(); },
    backtests: function () { return TA.mock.backtests(); },
    alerts: function () { return TA.mock.alerts(); },
    notifications: function () { return TA.mock.notifications(); },
    account: function () { return TA.mock.account(); },
    savedScreens: function () { return TA.mock.savedScreens(); },
    follows: function () { return { stocks: ['600519', '300750'], industries: ['白酒', '新能源'], topics: ['AI 算力'] }; },
    recent: function () { return []; },
    settings: function () {
      return {
        theme: 'light', market: 'A',
        notify: { site: true, mail: true, wechat: false, alert: true, agent: true, report: false },
        quota: { used: 128, total: 1000 }
      };
    }
  };

  function fallback(key, def) {
    if (def !== undefined) return typeof def === 'function' ? def() : def;
    return DEFAULTS[key] ? DEFAULTS[key]() : undefined;
  }

  var Store = TA.store = {
    /** 读取（带默认值） */
    get: function (key, def) {
      try {
        var raw = ls.getItem(NS + key);
        if (raw === null) return fallback(key, def);
        return JSON.parse(raw);
      } catch (e) {
        return fallback(key, def);
      }
    },
    set: function (key, val) {
      try { ls.setItem(NS + key, JSON.stringify(val)); } catch (e) { /* 容量不足时静默 */ }
      (listeners[key] || []).forEach(function (fn) { try { fn(val); } catch (e) {} });
      return val;
    },
    /** 基于旧值更新 */
    update: function (key, fn, def) {
      var cur = Store.get(key, def);
      var next = fn(cur);
      return Store.set(key, next === undefined ? cur : next);
    },
    remove: function (key) { ls.removeItem(NS + key); },
    on: function (key, fn) { (listeners[key] = listeners[key] || []).push(fn); },
    clear: function () {
      Object.keys(ls === localStorage ? localStorage : mem)
        .filter(function (k) { return k.indexOf(NS) === 0; })
        .forEach(function (k) { ls.removeItem(k); });
    },

    /* ---------- 业务级便捷方法 ---------- */

    /** 自选清单 */
    watchlists: function () { return Store.get('watchlists'); },
    saveWatchlists: function (v) { return Store.set('watchlists', v); },

    /** 我的策略 */
    strategies: function () { return Store.get('strategies'); },
    saveStrategies: function (v) { return Store.set('strategies', v); },

    /** 我的因子库 */
    myFactors: function () { return Store.get('myFactors'); },
    saveMyFactors: function (v) { return Store.set('myFactors', v); },

    /** 回测任务 */
    backtests: function () { return Store.get('backtests'); },
    saveBacktests: function (v) { return Store.set('backtests', v); },

    /** 预警 */
    alerts: function () { return Store.get('alerts'); },
    saveAlerts: function (v) { return Store.set('alerts', v); },

    /** 通知 */
    notifications: function () {
      var list = Store.get('notifications');
      return (Array.isArray(list) ? list : []).map(function (n) {
        if (n.id !== 'n2' || n.title !== '趋势跟踪猎手 完成决策') return n;
        return Object.assign({}, n, {
          title: '投研智能助手功能规划',
          desc: '自然语言投研与证据报告尚待接入，当前为 Demo 展示'
        });
      });
    },
    saveNotifications: function (v) { return Store.set('notifications', v); },

    /** 模拟盘账户 */
    account: function () { return Store.get('account'); },
    saveAccount: function (v) { return Store.set('account', v); },

    /** 收藏的研报 / 关注 */
    follows: function () { return Store.get('follows'); },
    saveFollows: function (v) { return Store.set('follows', v); },

    /** 最近浏览 */
    recent: function () { return Store.get('recent', []); },
    pushRecent: function (item) {
      return Store.update('recent', function (list) {
        list = (list || []).filter(function (x) { return x.id !== item.id; });
        list.unshift(item);
        return list.slice(0, 12);
      }, []);
    },

    /** 筛选器保存的条件 */
    savedScreens: function () { return Store.get('savedScreens'); },
    saveSavedScreens: function (v) { return Store.set('savedScreens', v); },

    /** 设置 */
    settings: function () { return Store.get('settings'); },
    saveSettings: function (v) { return Store.set('settings', v); }
  };

})(window);
