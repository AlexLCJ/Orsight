/* ==========================================================
   stock-chart.js — 个股详情专属多窗行情图（Canvas，无外部依赖）
   - 主图 K 线/分时：主图指标（MA/EMA/BOLL/BBI/SMA）+ 成交量副图
     + 最多 3 个可选副图指标（MACD/KDJ/RSI/BIAS/CCI/WR/OBV/ROC），
     所有窗口共享同一时间窗口
   - 十字光标跨全部窗口联动，右侧刻度/底部时间轴/最新价线对齐
   - 连续拖动、滚轮/触控板缩放与横滑（指针日期为锚）、回到最新/重置
   - 指标在数据或参数变化时一次性预计算；拖动/缩放/悬停只走
     requestAnimationFrame 合并重绘，不重建 DOM、不发请求
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;
  var FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif';
  var MIN_VISIBLE = 12;

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  /* ---------- 指标计算（一次性） ---------- */
  function ma(values, n) {
    var out = new Array(values.length), sum = 0;
    for (var i = 0; i < values.length; i++) {
      sum += values[i] || 0;
      if (i >= n) sum -= values[i - n] || 0;
      out[i] = i >= n - 1 ? sum / n : null;
    }
    return out;
  }
  function ema(values, n) {
    var out = new Array(values.length);
    if (!values.length) return out;
    var k = 2 / (n + 1);
    out[0] = values[0];
    for (var i = 1; i < values.length; i++) out[i] = values[i] * k + out[i - 1] * (1 - k);
    return out;
  }
  function macdSeries(closes, fast, slow, signal) {
    var ef = ema(closes, fast), es = ema(closes, slow);
    var dif = new Array(closes.length), dea, hist = new Array(closes.length);
    for (var i = 0; i < closes.length; i++) dif[i] = ef[i] - es[i];
    dea = ema(dif, signal);
    for (var j = 0; j < closes.length; j++) hist[j] = (dif[j] - dea[j]) * 2;
    return { dif: dif, dea: dea, macd: hist };
  }

  /* 中国式 SMA(X,N,M)：Y = (X*M + Y'*(N-M)) / N（默认 M=1），用于 KDJ/RSI 平滑 */
  function smaSeries(values, n, weight) {
    var out = new Array(values.length), previous = 0;
    for (var i = 0; i < values.length; i++) {
      previous = i === 0 ? values[0] : (values[i] * weight + previous * (n - weight)) / n;
      out[i] = isNum(previous) ? previous : null;
    }
    return out;
  }
  function rollingHhv(values, n) {
    var out = new Array(values.length);
    for (var i = 0; i < values.length; i++) {
      var mx = -Infinity;
      for (var j = Math.max(0, i - n + 1); j <= i; j++) mx = Math.max(mx, values[j]);
      out[i] = mx;
    }
    return out;
  }
  function rollingLlv(values, n) {
    var out = new Array(values.length);
    for (var i = 0; i < values.length; i++) {
      var mn = Infinity;
      for (var j = Math.max(0, i - n + 1); j <= i; j++) mn = Math.min(mn, values[j]);
      out[i] = mn;
    }
    return out;
  }
  function rollingStd(values, n) {
    var out = new Array(values.length), sum = 0, sumSq = 0;
    for (var i = 0; i < values.length; i++) {
      sum += values[i]; sumSq += values[i] * values[i];
      if (i >= n) { sum -= values[i - n]; sumSq -= values[i - n] * values[i - n]; }
      if (i < n - 1) { out[i] = null; continue; }
      var m = sum / n, variance = Math.max(0, sumSq / n - m * m);
      out[i] = Math.sqrt(variance);
    }
    return out;
  }
  function rollingMeanAbsDev(values, n) {
    var out = new Array(values.length);
    for (var i = 0; i < values.length; i++) {
      if (i < n - 1) { out[i] = null; continue; }
      var mean = 0, j;
      for (j = i - n + 1; j <= i; j++) mean += values[j];
      mean /= n;
      var deviation = 0;
      for (j = i - n + 1; j <= i; j++) deviation += Math.abs(values[j] - mean);
      out[i] = deviation / n;
    }
    return out;
  }
  var SUB_DEFS = ['MACD', 'KDJ', 'RSI', 'BIAS', 'CCI', 'WR', 'OBV', 'ROC'];
  var MAIN_DEFS = ['MA', 'EMA', 'BOLL', 'BBI', 'SMA'];

  /* ---------- 数字格式 ---------- */
  function fmtPrice(v, decimals) {
    if (!isNum(v)) return '—';
    return v.toFixed(decimals === undefined ? 2 : decimals);
  }
  function fmtVolume(v) {
    if (!isNum(v)) return '—';
    var a = Math.abs(v);
    if (a >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (a >= 1e4) return (v / 1e4).toFixed(2) + '万';
    if (a >= 1000) return (v / 1000).toFixed(1) + '千';
    return String(Math.round(v));
  }
  function fmtInd(v, range) {
    if (!isNum(v)) return '—';
    return Math.abs(range || 0) >= 1 ? v.toFixed(2) : v.toFixed(3);
  }
  function niceStep(raw) {
    if (!(raw > 0)) return 1;
    var pow = Math.pow(10, Math.floor(Math.log10(raw)));
    var n = raw / pow;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
  }
  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function tag(ctx, x, y, w, h, bg, fg, text) {
    roundRect(ctx, x, y, w, h, 3);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.font = '600 11px ' + FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + w / 2, y + h / 2 + 0.5);
  }

  /* =========================================================
     StockChart
     ========================================================= */
  function StockChart(container, options) {
    if (!container) throw new Error('StockChart 需要容器');
    this.el = container;
    this.opts = options || {};
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'sd-chart-canvas';
    this.canvas.setAttribute('aria-label', '个股行情图，可拖动平移、滚轮缩放，方向键平移');
    this.canvas.setAttribute('role', 'img');
    this.el.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');

    this.mode = 'candle';
    this.bars = [];
    this.prevClose = null;
    this.periodKey = 'day';
    this.cfg = {
      main: 'MA', ma: [5, 10, 20], ema: [5, 10, 20],
      boll: { period: 20, mult: 2 }, bbi: [3, 6, 12, 24], sma: { period: 5, weight: 1 },
      volMa: [5, 10, 20], sub: ['MACD'], macd: { fast: 12, slow: 26, signal: 9 }
    };
    this.indicators = { main: [], volMa: [], subs: [] };
    this.layout = null;
    this.view = { count: 0, right: 0 };
    this.minCount = MIN_VISIBLE;
    this.defaultCount = 120;
    this.hover = null;
    this.drag = null;
    this.pinch = null;
    this.pointers = new Map();
    this.zoomState = null;
    this.anim = null;
    this.frame = 0;
    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this.theme = null;

    this.refreshTheme();
    this.bind();
    this.resize();
    var self = this;
    if (global.ResizeObserver) {
      this.ro = new ResizeObserver(function () { self.resize(); });
      this.ro.observe(this.el);
    }
    this.themeObserver = new MutationObserver(function () { self.refreshTheme(); self.invalidate(); });
    this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  StockChart.prototype.refreshTheme = function () {
    var cs = getComputedStyle(document.documentElement);
    function v(name, fb) {
      var value = cs.getPropertyValue(name);
      return value && value.trim() ? value.trim() : fb;
    }
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    this.theme = {
      dark: dark,
      up: v('--up', '#E34D59'),
      down: v('--down', '#2BA471'),
      text: v('--text', '#252525'),
      muted: v('--muted', '#666666'),
      muted2: v('--muted-2', '#888888'),
      border: v('--border', '#E6E6E6'),
      grid: v('--grid-line', dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.07)'),
      surface: v('--surface', dark ? '#202020' : '#ffffff'),
      tagBg: dark ? '#3A3A3A' : '#4A4A4A',
      crosshair: dark ? 'rgba(255,255,255,.38)' : 'rgba(60,60,60,.45)',
      ma: [v('--brand-mark', '#AD542F'), '#C98A2E', '#5B7FB4'],
      volMa: ['rgba(173,84,47,.55)', 'rgba(201,138,46,.55)', 'rgba(91,127,180,.55)']
    };
  };

  StockChart.prototype.bind = function () {
    var self = this, c = this.canvas;
    this.handlers = {
      down: function (e) { self.onDown(e); },
      move: function (e) { self.onMove(e); },
      up: function (e) { self.onUp(e); },
      leave: function () { self.onLeave(); },
      wheel: function (e) { self.onWheel(e); },
      dbl: function () { self.resetView(); },
      drag: function (e) { e.preventDefault(); }
    };
    c.addEventListener('pointerdown', this.handlers.down);
    c.addEventListener('pointermove', this.handlers.move);
    c.addEventListener('pointerup', this.handlers.up);
    c.addEventListener('pointercancel', this.handlers.up);
    c.addEventListener('pointerleave', this.handlers.leave);
    c.addEventListener('wheel', this.handlers.wheel, { passive: false });
    c.addEventListener('dblclick', this.handlers.dbl);
    c.addEventListener('dragstart', this.handlers.drag);
    c.style.touchAction = 'pan-y';
    c.style.cursor = 'crosshair';
    c.style.userSelect = 'none';
    c.style.webkitUserSelect = 'none';
  };

  StockChart.prototype.destroy = function () {
    if (this.ro) this.ro.disconnect();
    if (this.themeObserver) this.themeObserver.disconnect();
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    var c = this.canvas;
    c.removeEventListener('pointerdown', this.handlers.down);
    c.removeEventListener('pointermove', this.handlers.move);
    c.removeEventListener('pointerup', this.handlers.up);
    c.removeEventListener('pointercancel', this.handlers.up);
    c.removeEventListener('pointerleave', this.handlers.leave);
    c.removeEventListener('wheel', this.handlers.wheel);
    c.removeEventListener('dblclick', this.handlers.dbl);
    c.removeEventListener('dragstart', this.handlers.drag);
    if (this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas);
  };

  StockChart.prototype.resize = function () {
    var w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.width = w;
    this.height = h;
    this.dpr = Math.min(global.devicePixelRatio || 1, 2.5);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.computeLayout();
    this.invalidate();
  };

  /* ---------- 布局 ---------- */
  StockChart.prototype.computeLayout = function () {
    var W = this.width, H = this.height;
    if (!W || !H) return;
    var pad = { left: 4, right: 58, top: 24, bottom: 24 };
    var iw = Math.max(40, W - pad.left - pad.right);
    var area = Math.max(80, H - pad.top - pad.bottom);
    var subs = this.mode === 'candle' ? (this.indicators.subs || []) : [];
    var subCount = subs.length;
    var gap = 12;
    var volH = Math.round(clamp(area * 0.17, 40, 86));
    var room = area - volH - gap * (subCount + 1);
    var subH = subCount ? Math.round(clamp(room * 0.30 / subCount, 38, 88)) : 0;
    var priceH = room - subH * subCount;
    if (priceH < 110 && subCount) {
      var shrink = Math.ceil((110 - priceH) / subCount);
      subH = Math.max(32, subH - shrink);
      priceH = room - subH * subCount;
    }
    if (priceH < 60) priceH = 60;
    var price = { top: pad.top, bottom: pad.top + priceH, height: priceH };
    var vol = { top: price.bottom + gap, bottom: price.bottom + gap + volH, height: volH };
    var subPanes = [];
    var top = vol.bottom;
    for (var i = 0; i < subCount; i++) {
      top += gap;
      subPanes.push({ top: top, bottom: top + subH, height: subH, sub: subs[i], index: i });
      top += subH;
    }
    this.layout = {
      W: W, H: H, padLeft: pad.left, padRight: pad.right,
      iw: iw, padTop: pad.top, padBottom: pad.bottom,
      price: price, volume: vol, subs: subPanes,
      lastBottom: subCount ? subPanes[subCount - 1].bottom : vol.bottom,
      x0: pad.left, x1: pad.left + iw,
      timeY: H - 8
    };
  };

  StockChart.prototype.setData = function (payload) {
    payload = payload || {};
    this.mode = payload.mode === 'trend' ? 'trend' : 'candle';
    this.bars = Array.isArray(payload.bars) ? payload.bars : [];
    this.prevClose = isNum(payload.prevClose) ? payload.prevClose : null;
    this.periodKey = payload.periodKey || '';
    var n = this.bars.length;
    var fallback = this.periodKey === 'week' || this.periodKey === 'month' ? 80 : 120;
    var wanted = payload.defaultCount ? payload.defaultCount : (this.mode === 'trend' ? n : fallback);
    this.defaultCount = Math.max(1, Math.min(n || 1, Math.round(wanted)));
    this.minCount = Math.min(n || MIN_VISIBLE, payload.minCount || MIN_VISIBLE);
    this.view.count = this.defaultCount;
    this.view.right = n;
    this.hover = null;
    this.zoomState = null;
    this.anim = null;
    this.computeIndicators();
    this.computeLayout();
    this.emitView();
    this.emitHover(null);
    this.invalidate();
  };

  StockChart.prototype.computeIndicators = function () {
    var bars = this.bars, i;
    var closes = [], vols = [], highs = [], lows = [], tps = [];
    for (i = 0; i < bars.length; i++) {
      var c = isNum(bars[i].c) ? bars[i].c : (isNum(bars[i].p) ? bars[i].p : 0);
      var v = isNum(bars[i].v) ? bars[i].v : 0;
      closes.push(c); vols.push(v);
      highs.push(isNum(bars[i].h) ? bars[i].h : c);
      lows.push(isNum(bars[i].l) ? bars[i].l : c);
      tps.push((highs[i] + lows[i] + c) / 3);
    }
    if (this.mode === 'trend') {
      this.indicators = { main: [], volMa: [], subs: [] };
      return;
    }
    var cfg = this.cfg, theme = this.theme;
    this.indicators = {
      main: this.computeMainLines(closes),
      volMa: (cfg.volMa || [5, 10, 20]).map(function (n) { return ma(vols, n); }),
      subs: (cfg.sub || []).slice(0, 3).map(function (key) {
        return buildSubIndicator(key, {
          closes: closes, vols: vols, highs: highs, lows: lows, tps: tps, bars: bars
        }, cfg, theme);
      })
    };
  };

  StockChart.prototype.computeMainLines = function (closes) {
    var cfg = this.cfg, th = this.theme, lines = [];
    var color = function (index) { return th.ma[index % th.ma.length]; };
    if (cfg.main === 'EMA') {
      (cfg.ema || cfg.ma).forEach(function (n, index) {
        lines.push({ name: 'EMA' + n, values: ema(closes, n), color: color(index) });
      });
    } else if (cfg.main === 'BOLL') {
      var period = Math.max(2, Math.round(cfg.boll.period || 20));
      var mult = isNum(cfg.boll.mult) ? cfg.boll.mult : 2;
      var mid = ma(closes, period);
      var std = rollingStd(closes, period);
      lines.push({ name: '上轨', values: mid.map(function (m, idx) {
        return isNum(m) && isNum(std[idx]) ? m + mult * std[idx] : null;
      }), color: color(0), dash: true });
      lines.push({ name: '中轨', values: mid, color: color(1) });
      lines.push({ name: '下轨', values: mid.map(function (m, idx) {
        return isNum(m) && isNum(std[idx]) ? m - mult * std[idx] : null;
      }), color: color(2), dash: true });
    } else if (cfg.main === 'BBI') {
      var periods = cfg.bbi || [3, 6, 12, 24];
      var averages = periods.map(function (n) { return ma(closes, n); });
      lines.push({ name: 'BBI', values: closes.map(function (_, idx) {
        var sum = 0;
        for (var k = 0; k < averages.length; k++) {
          var value = averages[k][idx];
          if (!isNum(value)) return null;
          sum += value;
        }
        return sum / averages.length;
      }), color: color(0) });
    } else if (cfg.main === 'SMA') {
      var p = Math.max(2, Math.round(cfg.sma.period || 5));
      var weight = clamp(Math.round(cfg.sma.weight || 1), 1, p);
      lines.push({ name: 'SMA(' + p + ',' + weight + ')', values: smaSeries(closes, p, weight), color: color(0) });
    } else {
      cfg.ma.forEach(function (n, index) {
        lines.push({ name: 'MA' + n, values: ma(closes, n), color: color(index) });
      });
    }
    return lines;
  };

  function buildSubIndicator(key, ctx, cfg, theme) {
    var closes = ctx.closes, vols = ctx.vols, highs = ctx.highs, lows = ctx.lows, tps = ctx.tps;
    var colors = theme.ma;
    var line = function (name, values, index) {
      return { name: name, values: values, color: colors[index % colors.length] };
    };
    var i, j;
    if (key === 'KDJ') {
      var n = 9;
      var hhv = rollingHhv(highs, n), llv = rollingLlv(lows, n);
      var rsv = closes.map(function (c, idx) {
        var range = hhv[idx] - llv[idx];
        return range > 0 ? (c - llv[idx]) / range * 100 : 50;
      });
      var k = smaSeries(rsv, 3, 1), d = smaSeries(k, 3, 1);
      var jv = k.map(function (value, idx) { return 3 * value - 2 * d[idx]; });
      return { key: key, label: 'KDJ(9,3,3)', mode: 'fixed', min: -20, max: 120, zero: false,
        format: 'num2', lines: [line('K', k, 0), line('D', d, 1), line('J', jv, 2)] };
    }
    if (key === 'RSI') {
      var up = [0], down = [0];
      for (i = 1; i < closes.length; i++) {
        var diff = closes[i] - closes[i - 1];
        up.push(Math.max(diff, 0)); down.push(Math.max(-diff, 0));
      }
      return { key: key, label: 'RSI(6,12,24)', mode: 'fixed', min: 0, max: 100, zero: false, format: 'num2',
        lines: [6, 12, 24].map(function (period, idx) {
          var upAvg = smaSeries(up, period, 1), downAvg = smaSeries(down, period, 1);
          return line('RSI' + period, closes.map(function (_, pos) {
            var total = (upAvg[pos] || 0) + (downAvg[pos] || 0);
            return total > 0 ? (upAvg[pos] || 0) / total * 100 : 50;
          }), idx);
        }) };
    }
    if (key === 'BIAS') {
      return { key: key, label: 'BIAS(6,12,24)', mode: 'sym', zero: true, format: 'pct',
        lines: [6, 12, 24].map(function (period, idx) {
          var average = ma(closes, period);
          return line('BIAS' + period, closes.map(function (c, pos) {
            return isNum(average[pos]) && average[pos] ? (c - average[pos]) / average[pos] * 100 : null;
          }), idx);
        }) };
    }
    if (key === 'CCI') {
      var averageTp = ma(tps, 14);
      var meanDev = rollingMeanAbsDev(tps, 14);
      return { key: key, label: 'CCI(14)', mode: 'sym', zero: true, format: 'num2',
        lines: [line('CCI', tps.map(function (tp, idx) {
          var denom = 0.015 * (meanDev[idx] || 0);
          return isNum(averageTp[idx]) && denom ? (tp - averageTp[idx]) / denom : null;
        }), 0)] };
    }
    if (key === 'WR') {
      var hhvW = rollingHhv(highs, 14), llvW = rollingLlv(lows, 14);
      return { key: key, label: 'WR(14)', mode: 'fixed', min: 0, max: 100, zero: false, format: 'num2',
        lines: [line('WR', closes.map(function (c, idx) {
          var range = hhvW[idx] - llvW[idx];
          return range > 0 ? (hhvW[idx] - c) / range * 100 : 50;
        }), 0)] };
    }
    if (key === 'OBV') {
      var obv = [0];
      for (j = 1; j < closes.length; j++) {
        var change = closes[j] - closes[j - 1];
        obv.push(obv[j - 1] + (change > 0 ? vols[j] : change < 0 ? -vols[j] : 0));
      }
      return { key: key, label: 'OBV', mode: 'normal', zero: true, format: 'vol',
        lines: [line('OBV', obv, 0)] };
    }
    if (key === 'ROC') {
      return { key: key, label: 'ROC(12)', mode: 'sym', zero: true, format: 'pct',
        lines: [line('ROC', closes.map(function (c, idx) {
          if (idx < 12) return null;
          var base = closes[idx - 12];
          return base ? (c - base) / base * 100 : null;
        }), 0)] };
    }
    /* MACD 默认副图 */
    var m = macdSeries(closes, cfg.macd.fast, cfg.macd.slow, cfg.macd.signal);
    return { key: 'MACD', label: 'MACD(' + cfg.macd.fast + ',' + cfg.macd.slow + ',' + cfg.macd.signal + ')',
      mode: 'sym', zero: true, format: 'macd',
      lines: [line('DIF', m.dif, 1), line('DEA', m.dea, 2)], hist: m.macd };
  }

  StockChart.prototype.setIndicatorConfig = function (cfg) {
    if (!cfg) return;
    if (cfg.main && MAIN_DEFS.indexOf(cfg.main) >= 0) this.cfg.main = cfg.main;
    if (Array.isArray(cfg.ma) && cfg.ma.length === 3) this.cfg.ma = cfg.ma.slice();
    if (Array.isArray(cfg.ema) && cfg.ema.length === 3) this.cfg.ema = cfg.ema.slice();
    if (cfg.boll) {
      this.cfg.boll = {
        period: Math.max(2, Math.round(cfg.boll.period || this.cfg.boll.period)),
        mult: isNum(cfg.boll.mult) ? cfg.boll.mult : this.cfg.boll.mult
      };
    }
    if (Array.isArray(cfg.bbi) && cfg.bbi.length === 4) this.cfg.bbi = cfg.bbi.slice();
    if (cfg.sma) {
      this.cfg.sma = {
        period: Math.max(2, Math.round(cfg.sma.period || this.cfg.sma.period)),
        weight: clamp(Math.round(cfg.sma.weight || this.cfg.sma.weight), 1, 250)
      };
    }
    if (Array.isArray(cfg.volMa) && cfg.volMa.length) this.cfg.volMa = cfg.volMa.slice();
    if (Array.isArray(cfg.sub)) {
      this.cfg.sub = cfg.sub.filter(function (key) { return SUB_DEFS.indexOf(key) >= 0; }).slice(0, 3);
    }
    if (cfg.macd) {
      this.cfg.macd = {
        fast: cfg.macd.fast || this.cfg.macd.fast,
        slow: cfg.macd.slow || this.cfg.macd.slow,
        signal: cfg.macd.signal || this.cfg.macd.signal
      };
    }
    this.computeIndicators();
    this.computeLayout();
    this.emitHover(this.hover ? this.hoverInfo() : null);
    this.invalidate();
  };

  StockChart.prototype.defaultView = function () {
    var n = this.bars.length;
    return { count: Math.min(n, this.defaultCount), right: n };
  };

  StockChart.prototype.resetView = function () {
    var v = this.defaultView();
    this.animateTo(v.count, v.right);
  };

  StockChart.prototype.goLatest = function () {
    var n = this.bars.length;
    if (!n) return;
    this.animateTo(clamp(this.view.count, this.minCount, n), n);
  };

  StockChart.prototype.restoreView = function (v) {
    var n = this.bars.length;
    if (!n || !v) return;
    this.view.count = clamp(v.count, this.minCount, n);
    this.view.right = clamp(v.right, this.view.count, n);
    this.emitView();
    this.invalidate();
  };

  StockChart.prototype.getView = function () {
    return { count: this.view.count, right: this.view.right };
  };

  StockChart.prototype.animateTo = function (count, right) {
    var n = this.bars.length;
    count = clamp(count, this.minCount, n);
    right = clamp(right, count, n);
    if (Math.abs(count - this.view.count) < 0.01 && Math.abs(right - this.view.right) < 0.01) return;
    this.zoomState = null;
    this.anim = {
      from: { count: this.view.count, right: this.view.right },
      to: { count: count, right: right },
      start: performance.now(),
      dur: 180
    };
    this.invalidate();
  };

  StockChart.prototype.zoomBy = function (factor, anchorFraction) {
    var n = this.bars.length, L = this.layout;
    if (!n || !L) return;
    var f = anchorFraction === undefined ? 0.5 : clamp(anchorFraction, 0, 1);
    var px = L.x0 + L.iw * f;
    var base = this.zoomState ? this.zoomState.target : this.view.count;
    var target = clamp(base * factor, this.minCount, n);
    this.anim = null;
    this.zoomState = { target: target, anchorIndex: this.indexAt(px), f: f };
    this.invalidate();
  };

  /* ---------- 悬停 ---------- */
  StockChart.prototype.hoverInfo = function () {
    if (!this.hover) return null;
    var idx = this.hover.idx, bar = this.bars[idx];
    if (!bar) return null;
    var ind = this.indicators;
    var valueAt = function (values) { return values && values[idx] !== undefined ? values[idx] : null; };
    return {
      idx: idx,
      bar: bar,
      pane: this.hover.pane,
      main: (ind.main || []).map(function (line) {
        return { name: line.name, color: line.color, value: valueAt(line.values) };
      }),
      volMa: (ind.volMa || []).map(function (values) { return valueAt(values); }),
      subs: (ind.subs || []).map(function (sub) {
        return {
          key: sub.key, label: sub.label, format: sub.format,
          lines: sub.lines.map(function (line) {
            return { name: line.name, color: line.color, value: valueAt(line.values) };
          }),
          hist: sub.hist ? valueAt(sub.hist) : null
        };
      })
    };
  };

  StockChart.prototype.emitHover = function (info) {
    if (this.opts.onHover) this.opts.onHover(info || null);
  };

  StockChart.prototype.emitView = function () {
    var n = this.bars.length;
    if (!n) { this.opts.onView && this.opts.onView(null); return; }
    var left = Math.max(0, this.view.right - this.view.count);
    var right = Math.min(n, this.view.right);
    var i0 = clamp(Math.floor(left), 0, n - 1);
    var i1 = clamp(Math.ceil(right) - 1, 0, n - 1);
    var info = {
      count: Math.round(this.view.count),
      total: n,
      left: left,
      right: right,
      first: this.bars[i0],
      last: this.bars[i1]
    };
    if (this.opts.onView) this.opts.onView(info);
  };

  /* ---------- 指针交互 ---------- */
  StockChart.prototype.pointerPos = function (e) {
    var r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  StockChart.prototype.indexAt = function (px) {
    var L = this.layout;
    if (!L || !this.view.count) return 0;
    var left = this.view.right - this.view.count;
    return left + (clamp(px, L.x0, L.x1) - L.x0) / L.iw * this.view.count;
  };

  StockChart.prototype.onDown = function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!this.bars.length) return;
    e.preventDefault();
    this.zoomState = null;
    this.anim = null;
    try { this.canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    this.el.classList.add('is-dragging');
    this.canvas.style.cursor = 'grabbing';
    if (this.pointers.size === 1) {
      this.drag = {
        id: e.pointerId, startX: e.clientX,
        startRight: this.view.right, count: this.view.count, moved: false
      };
      this.hover = null;
      this.emitHover(null);
    } else if (this.pointers.size === 2) {
      this.drag = null;
      var pts = [];
      this.pointers.forEach(function (p) { pts.push(p); });
      var midX = (pts[0].x + pts[1].x) / 2;
      var dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
      var L = this.layout, pos = this.pointerPos({ clientX: midX, clientY: 0 });
      var f = clamp((pos.x - L.x0) / L.iw, 0, 1);
      this.pinch = {
        startDist: dist, startCount: this.view.count,
        anchorIndex: this.indexAt(pos.x), f: f, startMidX: midX
      };
    }
    this.invalidate();
  };

  StockChart.prototype.onMove = function (e) {
    var tracked = this.pointers.get(e.pointerId);
    if (tracked) { tracked.x = e.clientX; tracked.y = e.clientY; }
    if (this.pointers.size >= 2 && this.pinch) {
      e.preventDefault();
      this.applyPinch();
      return;
    }
    if (this.drag && this.drag.id === e.pointerId) {
      var dx = e.clientX - this.drag.startX;
      if (Math.abs(dx) > 2) this.drag.moved = true;
      var n = this.bars.length, L = this.layout;
      if (n && L) {
        var right = clamp(this.drag.startRight - dx / L.iw * this.drag.count, this.drag.count, n);
        if (Math.abs(right - this.view.right) > 0.001) {
          this.view.right = right;
          this.emitView();
          this.invalidate();
        }
      }
      var p = this.pointerPos(e);
      this.updateHover(p.x, p.y);
      return;
    }
    var pos = this.pointerPos(e);
    this.updateHover(pos.x, pos.y);
  };

  StockChart.prototype.applyPinch = function () {
    var pts = [], L = this.layout;
    this.pointers.forEach(function (p) { pts.push(p); });
    if (pts.length < 2 || !L) return;
    var dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
    var midX = (pts[0].x + pts[1].x) / 2;
    var n = this.bars.length;
    var count = clamp(this.pinch.startCount * (this.pinch.startDist / dist), this.minCount, n);
    var shift = (midX - this.pinch.startMidX) / L.iw * count;
    var right = clamp(this.pinch.anchorIndex + (1 - this.pinch.f) * count - shift, count, n);
    this.view.count = count;
    this.view.right = right;
    this.emitView();
    this.invalidate();
  };

  StockChart.prototype.onUp = function (e) {
    this.pointers.delete(e.pointerId);
    try {
      if (this.canvas.hasPointerCapture && this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
    } catch (err) { /* ignore */ }
    if (!this.pointers.size) {
      this.drag = null;
      this.pinch = null;
      this.el.classList.remove('is-dragging');
      this.canvas.style.cursor = 'crosshair';
      if (e.pointerType !== 'mouse') {
        this.hover = null;
        this.emitHover(null);
      }
      this.invalidate();
    } else if (this.pointers.size === 1) {
      var id = this.pointers.keys().next().value, p = this.pointers.get(id);
      this.drag = { id: id, startX: p.x, startRight: this.view.right, count: this.view.count, moved: true };
      this.pinch = null;
    }
  };

  StockChart.prototype.onLeave = function () {
    if (this.drag || this.pinch) return;
    this.hover = null;
    this.emitHover(null);
    this.invalidate();
  };

  StockChart.prototype.onWheel = function (e) {
    if (!this.bars.length) return;
    e.preventDefault();
    var rect = this.canvas.getBoundingClientRect();
    var L = this.layout;
    var dx = e.deltaX || 0;
    var dy = e.deltaY || 0;
    if (e.deltaMode === 1) { dx *= 16; dy *= 16; }
    else if (e.deltaMode === 2) { dx *= 100; dy *= 100; }
    var n = this.bars.length;
    // 鼠标 Shift+滚轮也按横向平移处理（浏览器未把它映射到 deltaX 时的兜底）
    if (e.shiftKey && Math.abs(dx) < Math.abs(dy)) { dx = dy; dy = 0; }
    // 触控板双指左右滑动（横向 deltaX 占主导）：平移时间轴，不改变可见根数。
    // 与页面横向滚动同方向：向右滚动/右滑 => 查看更晚的数据，向左 => 查看更早历史。
    if (!e.ctrlKey && Math.abs(dx) > Math.abs(dy) * 1.2) {
      var shift = dx / L.iw * this.view.count;
      var panRight = clamp(this.view.right + shift, this.view.count, n);
      if (Math.abs(panRight - this.view.right) > 0.001) {
        this.zoomState = null;
        this.anim = null;
        this.view.right = panRight;
        this.emitView();
        this.invalidate();
      }
      return;
    }
    var px = clamp(e.clientX - rect.left, L.x0, L.x1);
    var f = (px - L.x0) / L.iw;
    // 与常见行情软件/触控板一致：向上滚或双指外扩（deltaY < 0）放大，向下滚（deltaY > 0）缩小。
    var factor = Math.exp(dy * 0.0016);
    var base = this.zoomState ? this.zoomState.target : this.view.count;
    var target = clamp(base * factor, this.minCount, n);
    if (Math.abs(target - base) < 0.0001) return;
    this.anim = null;
    this.zoomState = { target: target, anchorIndex: this.indexAt(px), f: f };
    this.invalidate();
  };

  StockChart.prototype.updateHover = function (px, py) {
    var L = this.layout, n = this.bars.length;
    if (!L || !n) return;
    var inX = px >= L.x0 - 2 && px <= L.x1 + 2;
    var paneInfo = inX ? this.paneAt(py) : null;
    if (!paneInfo) {
      if (this.hover) { this.hover = null; this.emitHover(null); this.invalidate(); }
      return;
    }
    var idx = clamp(Math.floor(this.indexAt(px)), 0, n - 1);
    var left = Math.max(0, Math.ceil(this.view.right - this.view.count));
    var right = Math.min(n - 1, Math.ceil(this.view.right) - 1);
    idx = clamp(idx, left, right);
    var changed = !this.hover || this.hover.idx !== idx || this.hover.pane !== paneInfo.kind ||
      this.hover.subIndex !== paneInfo.index;
    this.hover = { idx: idx, pane: paneInfo.kind, subIndex: paneInfo.index, x: px, y: py };
    if (changed) this.emitHover(this.hoverInfo());
    this.invalidate();
  };

  StockChart.prototype.invalidate = function () {
    if (this.frame) return;
    var self = this;
    this.frame = requestAnimationFrame(function () {
      self.frame = 0;
      self.tick();
    });
  };

  StockChart.prototype.tick = function () {
    var dirty = false;
    if (this.zoomState) {
      var z = this.zoomState, n = this.bars.length;
      var count = this.view.count + (z.target - this.view.count) * 0.3;
      if (Math.abs(z.target - count) < 0.02) count = z.target;
      this.view.count = count;
      this.view.right = clamp(z.anchorIndex + (1 - z.f) * count, count, n);
      if (count === z.target) this.zoomState = null;
      this.emitView();
      dirty = true;
    }
    if (this.anim) {
      var a = this.anim;
      var t = clamp((performance.now() - a.start) / a.dur, 0, 1);
      var e = 1 - Math.pow(1 - t, 3);
      this.view.count = a.from.count + (a.to.count - a.from.count) * e;
      this.view.right = a.from.right + (a.to.right - a.from.right) * e;
      if (t >= 1) {
        this.view.count = a.to.count;
        this.view.right = a.to.right;
        this.anim = null;
      }
      this.emitView();
      dirty = true;
    }
    this.draw();
    if (dirty) this.invalidate();
  };

  /* ---------- 具体绘制 ---------- */
  StockChart.prototype.draw = function () {
    var ctx = this.ctx, W = this.width, H = this.height, L = this.layout;
    if (!W || !H) return;
    ctx.clearRect(0, 0, W, H);
    if (!L || !this.bars.length) {
      ctx.fillStyle = this.theme.muted2;
      ctx.font = '12px ' + FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('没有可显示的行情数据', W / 2, H / 2);
      return;
    }
    var range = this.priceRange();
    var volMax = this.volumeMax();
    this.drawGrid(range);
    this.drawPricePane(range);
    this.drawVolumePane(volMax);
    for (var si = 0; si < (L.subs || []).length; si++) this.drawSubPane(L.subs[si].sub, L.subs[si]);
    this.drawAxes(range, volMax);
    this.drawLatestLine(range);
    this.drawTimeAxis();
    this.drawCrosshair(range, volMax);
  };

  StockChart.prototype.visible = function () {
    var n = this.bars.length;
    var left = Math.max(0, this.view.right - this.view.count);
    var right = Math.min(n, this.view.right);
    return {
      left: left, right: right,
      i0: clamp(Math.floor(left), 0, n - 1),
      i1: clamp(Math.ceil(right) - 1, 0, n - 1),
      slot: this.layout.iw / Math.max(1, this.view.count)
    };
  };

  StockChart.prototype.xOf = function (i) {
    var v = this.visible();
    return this.layout.x0 + (i - v.left + 0.5) * v.slot;
  };

  StockChart.prototype.refClose = function (i) {
    if (this.mode === 'trend') {
      if (isNum(this.prevClose)) return this.prevClose;
      return this.bars.length ? this.bars[0].c : 0;
    }
    if (i > 0) return this.bars[i - 1].c;
    if (isNum(this.prevClose)) return this.prevClose;
    return this.bars[0].o;
  };

  StockChart.prototype.priceRange = function () {
    var v = this.visible(), bars = this.bars, i, b;
    if (this.mode === 'trend') {
      var base = this.refClose(0) || (bars.length ? bars[0].c : 1);
      var dev = 0;
      for (i = v.i0; i <= v.i1; i++) {
        b = bars[i];
        if (!b) continue;
        dev = Math.max(dev, Math.abs(b.c - base));
        if (isNum(b.avg)) dev = Math.max(dev, Math.abs(b.avg - base));
      }
      var range = Math.max(dev * 1.12, Math.abs(base) * 0.0025, 0.01);
      return { min: base - range, max: base + range, base: base, span: range * 2 };
    }
    var mn = Infinity, mx = -Infinity, mainLines = this.indicators.main || [];
    for (i = v.i0; i <= v.i1; i++) {
      b = bars[i];
      if (!b) continue;
      mn = Math.min(mn, b.l, b.o, b.c);
      mx = Math.max(mx, b.h, b.o, b.c);
    }
    for (var k = 0; k < mainLines.length; k++) {
      for (i = v.i0; i <= v.i1; i++) {
        var value = mainLines[k].values && mainLines[k].values[i];
        if (isNum(value)) { mn = Math.min(mn, value); mx = Math.max(mx, value); }
      }
    }
    if (!isFinite(mn) || !isFinite(mx)) { mn = 0; mx = 1; }
    var pad = (mx - mn) * 0.06 || Math.abs(mx) * 0.01 || 0.01;
    return { min: mn - pad, max: mx + pad, base: null, span: (mx - mn) + pad * 2 };
  };

  StockChart.prototype.volumeMax = function () {
    var v = this.visible(), mx = 0, i;
    for (i = v.i0; i <= v.i1; i++) {
      var b = this.bars[i];
      if (b && isNum(b.v)) mx = Math.max(mx, b.v);
    }
    var volMa = this.indicators.volMa || [];
    for (var k = 0; k < volMa.length; k++) {
      for (i = v.i0; i <= v.i1; i++) {
        var m = volMa[k] && volMa[k][i];
        if (isNum(m)) mx = Math.max(mx, m);
      }
    }
    return mx > 0 ? mx * 1.08 : 1;
  };

  StockChart.prototype.subRange = function (sub) {
    var v = this.visible(), i, mn = Infinity, mx = -Infinity;
    var scan = function (values) {
      for (i = v.i0; i <= v.i1; i++) {
        var value = values && values[i];
        if (isNum(value)) { mn = Math.min(mn, value); mx = Math.max(mx, value); }
      }
    };
    (sub.lines || []).forEach(function (line) { scan(line.values); });
    if (sub.hist) scan(sub.hist);
    if (sub.mode === 'fixed') return { min: sub.min, max: sub.max };
    if (!isFinite(mn) || !isFinite(mx)) { mn = -1; mx = 1; }
    if (sub.mode === 'sym') {
      var magnitude = Math.max(Math.abs(mn), Math.abs(mx), 0.0001);
      return { min: -magnitude * 1.12, max: magnitude * 1.12 };
    }
    if (sub.zero) { mn = Math.min(mn, 0); mx = Math.max(mx, 0); }
    var pad = (mx - mn) * 0.1 || Math.abs(mx) * 0.05 || 1;
    return { min: mn - pad, max: mx + pad };
  };

  StockChart.prototype.subValueText = function (sub, value) {
    if (!isNum(value)) return '—';
    if (sub.format === 'macd') return (value >= 0 ? '+' : '') + value.toFixed(3);
    if (sub.format === 'pct') return (value >= 0 ? '+' : '') + value.toFixed(2) + '%';
    if (sub.format === 'vol') return fmtVolume(value);
    return value.toFixed(2);
  };

  StockChart.prototype.paneAt = function (py) {
    var L = this.layout;
    if (!L) return null;
    if (py >= L.price.top && py <= L.price.bottom) return { kind: 'price', pane: L.price };
    if (py >= L.volume.top && py <= L.volume.bottom) return { kind: 'volume', pane: L.volume };
    var subs = L.subs || [];
    for (var i = 0; i < subs.length; i++) {
      if (py >= subs[i].top && py <= subs[i].bottom) return { kind: 'sub', pane: subs[i], index: i };
    }
    return null;
  };

  StockChart.prototype.priceTicks = function (range) {
    var L = this.layout, out = [];
    var step = niceStep((range.max - range.min) / 4);
    var start = Math.ceil(range.min / step) * step;
    for (var value = start; value <= range.max + step * 1e-6; value += step) {
      var y = L.price.bottom - (value - range.min) / (range.max - range.min) * L.price.height;
      if (y < L.price.top + 2 || y > L.price.bottom - 2) continue;
      out.push({ value: value, y: y });
    }
    return out;
  };

  StockChart.prototype.drawGrid = function (range) {
    var ctx = this.ctx, L = this.layout, th = this.theme;
    ctx.save();
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    // 主图横向网格与右侧价格刻度共用同一组刻度值，保证刻度与网格对齐
    var ticks = range ? this.priceTicks(range) : [];
    for (var i = 0; i < ticks.length; i++) {
      var py = Math.round(ticks[i].y) + 0.5;
      ctx.beginPath();
      ctx.moveTo(L.x0, py);
      ctx.lineTo(L.x1, py);
      ctx.stroke();
    }
    // 成交量副图 2 等分参考线
    for (var j = 1; j < 2; j++) {
      var vy = Math.round(L.volume.top + L.volume.height * j / 2) + 0.5;
      ctx.beginPath();
      ctx.moveTo(L.x0, vy);
      ctx.lineTo(L.x1, vy);
      ctx.stroke();
    }
    // 纵向网格跟随时间轴刻度
    var labels = this.timeTicks();
    for (var j = 0; j < labels.length; j++) {
      var x = Math.round(this.xOf(labels[j].idx)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, L.price.top);
      ctx.lineTo(x, L.lastBottom || L.volume.bottom);
      ctx.stroke();
    }
    ctx.restore();
  };

  StockChart.prototype.timeTicks = function () {
    var v = this.visible(), L = this.layout;
    var count = clamp(Math.floor(L.iw / 124), 2, 7);
    var out = [];
    var span = v.right - v.left;
    if (span <= 0) return out;
    for (var k = 0; k < count; k++) {
      var idx = Math.round(v.left + (span - 1) * (count === 1 ? 0.5 : k / (count - 1)));
      idx = clamp(idx, v.i0, v.i1);
      out.push({ idx: idx, x: this.xOf(idx) });
    }
    return out;
  };

  StockChart.prototype.axisText = function (bar) {
    if (!bar) return '';
    var d = String(bar.d || '');
    if (this.mode === 'trend') return bar.t || d.slice(11, 16) || d;
    if (this.periodKey === 'm1' || this.periodKey === 'm5' || this.periodKey === 'm15' ||
      this.periodKey === 'm30' || this.periodKey === 'm60') {
      return d.length >= 16 ? d.slice(5, 16) : d;
    }
    if (this.periodKey === 'month') return d.length >= 7 ? d.slice(0, 7) : d;
    return d.length >= 10 ? d.slice(5, 10) : d;
  };

  StockChart.prototype.drawPricePane = function (range) {
    var ctx = this.ctx, L = this.layout, th = this.theme, v = this.visible();
    var pane = L.price;
    function y(v) { return pane.bottom - (v - range.min) / (range.max - range.min) * pane.height; }
    ctx.save();
    ctx.beginPath();
    ctx.rect(L.x0, pane.top, L.iw, pane.height);
    ctx.clip();
    var i, b;
    if (this.mode === 'trend') {
      var last = this.bars[this.bars.length - 1];
      var ref = isNum(this.prevClose) ? this.prevClose : (this.bars[0] ? this.bars[0].c : 0);
      var dir = last && last.c >= ref ? 'up' : 'down';
      // 基准虚线
      ctx.strokeStyle = th.muted2;
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(L.x0, y(range.base));
      ctx.lineTo(L.x1, y(range.base));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      // 价格线
      ctx.strokeStyle = dir === 'up' ? th.up : th.down;
      ctx.lineWidth = 1.5;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (i = v.i0; i <= v.i1; i++) {
        b = this.bars[i];
        if (!b) continue;
        var px = this.xOf(i), py = y(b.c);
        if (i === v.i0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.stroke();
      // 均价线
      var hasAvg = false;
      ctx.strokeStyle = th.ma[1];
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (i = v.i0; i <= v.i1; i++) {
        b = this.bars[i];
        if (!b || !isNum(b.avg)) continue;
        var ax = this.xOf(i), ay = y(b.avg);
        if (!hasAvg) { ctx.moveTo(ax, ay); hasAvg = true; } else ctx.lineTo(ax, ay);
      }
      if (hasAvg) ctx.stroke();
    } else {
      var slot = v.slot;
      var cw = clamp(slot * 0.66, 1, 13);
      for (i = v.i0; i <= v.i1; i++) {
        b = this.bars[i];
        if (!b) continue;
        var x = this.xOf(i);
        var up = b.c >= b.o;
        ctx.strokeStyle = up ? th.up : th.down;
        ctx.fillStyle = up ? th.up : th.down;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, y(b.h));
        ctx.lineTo(Math.round(x) + 0.5, y(b.l));
        ctx.stroke();
        var yo = y(b.o), yc = y(b.c);
        var top = Math.min(yo, yc), height = Math.max(1, Math.abs(yc - yo));
        ctx.fillRect(x - cw / 2, top, cw, height);
      }
      // 主图指标叠加线（MA/EMA/BOLL/BBI/SMA，全部由真实 OHLC 预计算）
      var mainLines = this.indicators.main || [];
      for (var k = 0; k < mainLines.length; k++) {
        var line = mainLines[k];
        if (!line.values) continue;
        ctx.strokeStyle = line.color;
        ctx.lineWidth = 1.2;
        ctx.lineJoin = 'round';
        if (line.dash) ctx.setLineDash([4, 3]);
        ctx.beginPath();
        var started = false;
        for (i = v.i0; i <= v.i1; i++) {
          var value = line.values[i];
          if (!isNum(value)) { started = false; continue; }
          var mx = this.xOf(i), my = y(value);
          if (!started) { ctx.moveTo(mx, my); started = true; } else ctx.lineTo(mx, my);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    ctx.restore();
  };

  StockChart.prototype.drawVolumePane = function (volMax) {
    var ctx = this.ctx, L = this.layout, th = this.theme, v = this.visible();
    var pane = L.volume;
    function y(value) { return pane.bottom - clamp(value / volMax, 0, 1) * pane.height; }
    ctx.save();
    ctx.beginPath();
    ctx.rect(L.x0, pane.top, L.iw, pane.height);
    ctx.clip();
    var cw = clamp(v.slot * 0.66, 1, 13);
    for (var i = v.i0; i <= v.i1; i++) {
      var b = this.bars[i];
      if (!b) continue;
      var up = this.mode === 'trend' ? b.c >= this.refClose(i) : b.c >= b.o;
      ctx.fillStyle = up ? th.up : th.down;
      ctx.globalAlpha = 0.72;
      var x = this.xOf(i), top = y(b.v || 0);
      ctx.fillRect(x - cw / 2, top, cw, Math.max(1, pane.bottom - top));
      ctx.globalAlpha = 1;
    }
    var volMa = this.indicators.volMa || [];
    for (var k = 0; k < volMa.length; k++) {
      var values = volMa[k];
      if (!values) continue;
      ctx.strokeStyle = th.volMa[k % th.volMa.length];
      ctx.lineWidth = 1;
      ctx.beginPath();
      var started = false;
      for (var j = v.i0; j <= v.i1; j++) {
        var value = values[j];
        if (!isNum(value)) { started = false; continue; }
        var mx = this.xOf(j), my = y(value);
        if (!started) { ctx.moveTo(mx, my); started = true; } else ctx.lineTo(mx, my);
      }
      ctx.stroke();
    }
    ctx.restore();
  };

  StockChart.prototype.drawSubPane = function (sub, pane) {
    var ctx = this.ctx, L = this.layout, th = this.theme, v = this.visible();
    var range = this.subRange(sub);
    function y(value) { return pane.bottom - (value - range.min) / (range.max - range.min || 1) * pane.height; }
    ctx.save();
    ctx.beginPath();
    ctx.rect(L.x0, pane.top, L.iw, pane.height);
    ctx.clip();
    // 副图内 2 条参考横线
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (var g = 1; g < 3; g++) {
      var gy = Math.round(pane.top + pane.height * g / 3) + 0.5;
      ctx.beginPath();
      ctx.moveTo(L.x0, gy);
      ctx.lineTo(L.x1, gy);
      ctx.stroke();
    }
    // 零轴
    var zeroVisible = range.min < 0 && range.max > 0;
    if (zeroVisible) {
      var zeroY = y(0);
      ctx.strokeStyle = th.grid;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(L.x0, zeroY);
      ctx.lineTo(L.x1, zeroY);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    var cw = clamp(v.slot * 0.58, 1, 11);
    if (sub.hist) {
      for (var i = v.i0; i <= v.i1; i++) {
        var histValue = sub.hist[i];
        if (!isNum(histValue)) continue;
        ctx.fillStyle = histValue >= 0 ? th.up : th.down;
        ctx.globalAlpha = 0.78;
        var hx = this.xOf(i), hy = y(histValue), baseY = y(0);
        ctx.fillRect(hx - cw / 2, Math.min(hy, baseY), cw, Math.max(1, Math.abs(hy - baseY)));
        ctx.globalAlpha = 1;
      }
    }
    for (var k = 0; k < (sub.lines || []).length; k++) {
      var line = sub.lines[k];
      ctx.strokeStyle = line.color;
      ctx.lineWidth = 1.2;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      var started = false;
      for (var j = v.i0; j <= v.i1; j++) {
        var value = line.values[j];
        if (!isNum(value)) { started = false; continue; }
        var lx = this.xOf(j), ly = y(value);
        if (!started) { ctx.moveTo(lx, ly); started = true; } else ctx.lineTo(lx, ly);
      }
      ctx.stroke();
    }
    ctx.restore();
  };

  StockChart.prototype.drawAxes = function (range, volMax) {
    var ctx = this.ctx, L = this.layout, th = this.theme;
    ctx.save();
    ctx.font = '11px ' + FONT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = th.muted2;
    // 主图右侧价格刻度（与 drawGrid 使用同一组刻度值）
    var decimals = range.max - range.min < 1.5 ? 3 : 2;
    var pticks = this.priceTicks(range);
    for (var t = 0; t < pticks.length; t++) {
      ctx.fillText(fmtPrice(pticks[t].value, decimals), L.x1 + 7, pticks[t].y);
    }
    // 成交量右侧刻度
    ctx.fillText(fmtVolume(volMax), L.x1 + 7, L.volume.top + 8);
    ctx.fillText(fmtVolume(volMax / 2), L.x1 + 7, (L.volume.top + L.volume.bottom) / 2);
    // 各副图右侧刻度（最多 3 个副图）
    for (var si = 0; si < (L.subs || []).length; si++) {
      var pane = L.subs[si], sub = pane.sub;
      var sr = this.subRange(sub);
      var ticks;
      if (sr.min < 0 && sr.max > 0) ticks = [sr.max, 0, sr.min];
      else ticks = [sr.max, (sr.max + sr.min) / 2, sr.min];
      // 副图很矮时只保留上下两个刻度，避免标签互相压住
      if (pane.height < 64) ticks = [sr.max, sr.min];
      for (var k = 0; k < ticks.length; k++) {
        var value = ticks[k];
        var yy = pane.bottom - (value - sr.min) / (sr.max - sr.min || 1) * pane.height;
        yy = clamp(yy, pane.top + 6, pane.bottom - 6);
        ctx.fillText(this.subValueText(sub, value), L.x1 + 7, yy);
      }
    }
    ctx.restore();
  };

  StockChart.prototype.drawLatestLine = function (range) {
    var L = this.layout, th = this.theme, ctx = this.ctx;
    var last = this.bars[this.bars.length - 1];
    if (!last) return;
    var ref = this.refClose(this.bars.length - 1);
    var color = last.c >= ref ? th.up : th.down;
    if (last.c < range.min || last.c > range.max) return;
    var y = L.price.bottom - (last.c - range.min) / (range.max - range.min) * L.price.height;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.75;
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(L.x0, Math.round(y) + 0.5);
    ctx.lineTo(L.x1, Math.round(y) + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    var tagY = clamp(y - 8, L.price.top, L.price.bottom - 16);
    tag(ctx, L.x1 + 2, tagY, L.padRight - 4, 16, color, '#fff', fmtPrice(last.c, range.span < 1.5 ? 3 : 2));
    ctx.restore();
  };

  StockChart.prototype.drawTimeAxis = function () {
    var ctx = this.ctx, L = this.layout, th = this.theme;
    var ticks = this.timeTicks();
    ctx.save();
    ctx.font = '11px ' + FONT;
    ctx.fillStyle = th.muted2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (var i = 0; i < ticks.length; i++) {
      var t = ticks[i];
      var text = this.axisText(this.bars[t.idx]);
      var x = clamp(t.x, L.x0 + 24, L.x1 - 24);
      ctx.fillText(text, x, L.H - 10);
    }
    ctx.restore();
  };

  StockChart.prototype.drawCrosshair = function (range, volMax) {
    var h = this.hover;
    if (!h || !this.bars[h.idx]) return;
    var ctx = this.ctx, L = this.layout, th = this.theme;
    var bar = this.bars[h.idx];
    var x = this.xOf(h.idx);
    ctx.save();
    ctx.strokeStyle = th.crosshair;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, L.price.top);
    ctx.lineTo(Math.round(x) + 0.5, L.lastBottom || L.volume.bottom);
    ctx.stroke();
    var paneInfo = this.paneAt(h.y);
    if (paneInfo) {
      ctx.beginPath();
      ctx.moveTo(L.x0, Math.round(h.y) + 0.5);
      ctx.lineTo(L.x1, Math.round(h.y) + 0.5);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    // 悬停值标签（主图价格 / 成交量 / 任意副图指标值）
    if (paneInfo && paneInfo.kind === 'price') {
      var price = range.min + (L.price.bottom - h.y) / L.price.height * (range.max - range.min);
      tag(ctx, L.x1 + 2, clamp(h.y - 8, L.price.top, L.price.bottom - 16), L.padRight - 4, 16, th.tagBg, '#fff',
        fmtPrice(price, range.max - range.min < 1.5 ? 3 : 2));
    } else if (paneInfo && paneInfo.kind === 'volume') {
      var vol = (L.volume.bottom - h.y) / L.volume.height * volMax;
      tag(ctx, L.x1 + 2, clamp(h.y - 8, L.volume.top, L.volume.bottom - 16), L.padRight - 4, 16, th.tagBg, '#fff', fmtVolume(vol));
    } else if (paneInfo && paneInfo.kind === 'sub') {
      var sub = paneInfo.pane.sub;
      var sr = this.subRange(sub);
      var value = sr.min + (paneInfo.pane.bottom - h.y) / paneInfo.pane.height * (sr.max - sr.min);
      tag(ctx, L.x1 + 2, clamp(h.y - 8, paneInfo.pane.top, paneInfo.pane.bottom - 16), L.padRight - 4, 16, th.tagBg, '#fff',
        this.subValueText(sub, value));
    }
    // 底部时间标签
    var text = this.mode === 'trend' ? (bar.t || bar.d) : bar.d;
    ctx.font = '11px ' + FONT;
    var tw = ctx.measureText(text).width + 14;
    var tx = clamp(x - tw / 2, L.x0, L.x1 - tw);
    tag(ctx, tx, L.H - 22, tw, 16, th.tagBg, '#fff', text);
    // 主图指标交点
    var mainLines = this.indicators.main || [];
    var mainDecimals = range.max - range.min < 1.5 ? 3 : 2;
    for (var k = 0; k < mainLines.length; k++) {
      var valueMain = mainLines[k].values[h.idx];
      if (!isNum(valueMain)) continue;
      var py = L.price.bottom - (valueMain - range.min) / (range.max - range.min) * L.price.height;
      ctx.fillStyle = mainLines[k].color;
      ctx.beginPath();
      ctx.arc(x, py, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    if (this.mode === 'trend' && isNum(bar.avg)) {
      var avgY = L.price.bottom - (bar.avg - range.min) / (range.max - range.min) * L.price.height;
      ctx.fillStyle = th.ma[1];
      ctx.beginPath();
      ctx.arc(x, avgY, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    // 副图指标交点
    for (var si = 0; si < (L.subs || []).length; si++) {
      var pane = L.subs[si], sub = pane.sub;
      var sr2 = this.subRange(sub);
      for (var j = 0; j < (sub.lines || []).length; j++) {
        var subLine = sub.lines[j];
        var subValue = subLine.values[h.idx];
        if (!isNum(subValue)) continue;
        var sy = pane.bottom - (subValue - sr2.min) / (sr2.max - sr2.min || 1) * pane.height;
        ctx.fillStyle = subLine.color;
        ctx.beginPath();
        ctx.arc(x, sy, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  };

  StockChart.prototype.debugState = function () {
    return {
      mode: this.mode,
      count: this.view.count,
      right: this.view.right,
      total: this.bars.length,
      hover: this.hover ? this.hover.idx : null,
      main: this.cfg.main,
      subs: (this.layout && this.layout.subs ? this.layout.subs.length : 0)
    };
  };

  TA.StockChart = StockChart;
})(window);
