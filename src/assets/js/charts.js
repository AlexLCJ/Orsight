/* ==========================================================
   charts.js — 轻量 SVG 图表（折线 / K线 / 柱状 / 热力 / 环形 / 雷达 / 仪表）
   无外部依赖，随主题色自动变化，窗口 resize 自动重绘
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;
  var registry = [];
  var seq = 0;

  var C = {
    brand: 'var(--brand)',
    up: 'var(--up)',
    down: 'var(--down)',
    muted: 'var(--muted-2)',
    grid: 'var(--grid-line)',
    axis: 'var(--border)',
    palette: ['#AD542F', '#F2B137', '#2BA471', '#E34D59', '#7B61FF', '#00A6A7', '#D96BB0', '#8A919C']
  };

  function w(el) {
    var c = typeof el === 'string' ? document.querySelector(el) : el;
    if (!c) return null;
    c.style.position = c.style.position || 'relative';
    return c;
  }
  function box(el, height) {
    var c = w(el);
    if (!c) return null;
    return { c: c, W: Math.max(240, c.clientWidth || 600), H: height || (c.clientHeight || 260) };
  }
  function svg(W, H, inner) {
    return '<svg width="100%" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" ' +
      'preserveAspectRatio="xMidYMid meet" style="display:block;overflow:visible">' + inner + '</svg>';
  }
  function niceNum(v) {
    if (Math.abs(v) >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (Math.abs(v) >= 1e4) return (v / 1e4).toFixed(1) + '万';
    if (Math.abs(v) >= 1000) return v.toFixed(0);
    return v.toFixed(2);
  }
  function esc(s) { return TA.esc(s); }

  /* ---------- 注册与重绘 ---------- */
  function register(el, type, opts) {
    var c = typeof el === 'string' ? document.querySelector(el) : el;
    if (!c) return;
    registry = registry.filter(function (r) { return document.body.contains(r.el); });
    for (var i = 0; i < registry.length; i++) {
      if (registry[i].el === c && registry[i].type === type) { registry[i].opts = opts; return; }
    }
    registry.push({ el: c, type: type, opts: opts });
  }
  var redraw = TA.debounce(function () {
    registry = registry.filter(function (r) { return document.body.contains(r.el); });
    registry.forEach(function (r) {
      try { CH[r.type](r.el, r.opts); } catch (e) { /* ignore */ }
    });
  }, 180);
  global.addEventListener('resize', redraw);

  /* ---------- 悬浮提示 ---------- */
  function tipOn(container) {
    var t = container.querySelector('.chart-tip');
    if (!t) {
      t = document.createElement('div');
      t.className = 'chart-tip';
      t.style.cssText = 'position:absolute;pointer-events:none;z-index:5;background:var(--surface);' +
        'border:1px solid var(--border-strong);border-radius:8px;padding:8px 10px;font-size:12px;' +
        'box-shadow:0 8px 24px rgba(16,24,40,.18);white-space:nowrap;display:none;line-height:1.7';
      container.appendChild(t);
    }
    return t;
  }

  var CH = TA.charts = {
    colors: C,

    /* ================= 折线图 ================= */
    /**
     * opts: { series:[{name,color,data:[num],dash,fill,area}], labels:[], height,
     *         formatY, formatX, tooltip:true, yZero:false }
     */
    line: function (el, opts) {
      var b = box(el, opts.height || 260); if (!b) return;
      var W = b.W, H = b.H, pad = { l: 52, r: 16, t: 14, b: 26 };
      var series = (opts.series || []).filter(function (s) { return s && s.data && s.data.length; });
      if (!series.length) { b.c.innerHTML = '<div class="tbl-empty">暂无数据</div>'; return; }

      var n = series[0].data.length;
      var vals = [];
      series.forEach(function (s) { s.data.forEach(function (v) { if (v !== null && v !== undefined) vals.push(Number(v)); }); });
      var mn = Math.min.apply(null, vals), mx = Math.max.apply(null, vals);
      if (opts.yZero) { mn = Math.min(0, mn); mx = Math.max(0, mx); }
      var span = (mx - mn) || Math.abs(mx) || 1;
      mn -= span * .08; mx += span * .08;

      var iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
      function X(i) { return pad.l + (n === 1 ? iw / 2 : iw * i / (n - 1)); }
      function Y(v) { return pad.t + ih - (Number(v) - mn) / (mx - mn) * ih; }

      var gid = 'grad' + (++seq);
      var out = '<defs>';
      series.forEach(function (s, si) {
        if (!s.area) return;
        out += '<linearGradient id="' + gid + si + '" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0%" stop-color="' + (s.color || C.brand) + '" stop-opacity=".26"/>' +
          '<stop offset="100%" stop-color="' + (s.color || C.brand) + '" stop-opacity="0"/></linearGradient>';
      });
      out += '</defs>';

      // 网格 + Y 轴刻度
      var ticks = 4;
      for (var i = 0; i <= ticks; i++) {
        var v = mn + (mx - mn) * i / ticks, y = Y(v);
        out += '<line x1="' + pad.l + '" y1="' + y + '" x2="' + (W - pad.r) + '" y2="' + y + '" stroke="' + C.grid + '" stroke-width="1"/>';
        out += '<text x="' + (pad.l - 8) + '" y="' + (y + 4) + '" text-anchor="end" font-size="11" fill="' + C.muted + '">' +
          (opts.formatY ? opts.formatY(v) : niceNum(v)) + '</text>';
      }
      // X 轴标签
      var labels = opts.labels || [];
      if (labels.length) {
        var step = Math.max(1, Math.ceil(labels.length / 7));
        for (var j = 0; j < labels.length; j += step) {
          out += '<text x="' + X(j) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="11" fill="' + C.muted + '">' + esc(labels[j]) + '</text>';
        }
      }

      // 数据线
      series.forEach(function (s, si) {
        var d = '', started = false;
        s.data.forEach(function (v, i) {
          if (v === null || v === undefined) { started = false; return; }
          d += (started ? 'L' : 'M') + X(i) + ' ' + Y(v) + ' ';
          started = true;
        });
        if (s.area) {
          var ad = d + 'L' + X(s.data.length - 1) + ' ' + Y(mn) + ' L' + X(0) + ' ' + Y(mn) + ' Z';
          out += '<path d="' + ad + '" fill="url(#' + gid + si + ')"/>';
        }
        out += '<path d="' + d + '" fill="none" stroke="' + (s.color || C.brand) + '" stroke-width="' + (s.width || 2) + '"' +
          ' stroke-linejoin="round" stroke-linecap="round"' + (s.dash ? ' stroke-dasharray="5 4"' : '') + '/>';
        if (s.dots) {
          s.data.forEach(function (v, i) {
            out += '<circle cx="' + X(i) + '" cy="' + Y(v) + '" r="2.5" fill="' + (s.color || C.brand) + '"/>';
          });
        }
      });

      // 基准线
      if (opts.baseline !== undefined) {
        var by = Y(opts.baseline);
        out += '<line x1="' + pad.l + '" y1="' + by + '" x2="' + (W - pad.r) + '" y2="' + by + '" stroke="' + C.muted + '" stroke-dasharray="4 4" stroke-width="1"/>';
      }

      // 交互层
      var hoverLine = '<line class="hl" x1="0" y1="' + pad.t + '" x2="0" y2="' + (pad.t + ih) + '" stroke="' + C.muted + '" stroke-width="1" stroke-dasharray="3 3" opacity="0"/>';
      var dots = series.map(function (s) { return '<circle class="hd" r="4" fill="' + (s.color || C.brand) + '" stroke="var(--surface)" stroke-width="2" opacity="0"/>'; }).join('');
      out += hoverLine + dots +
        '<rect class="hit" x="' + pad.l + '" y="' + pad.t + '" width="' + iw + '" height="' + ih + '" fill="transparent"/>';

      b.c.innerHTML = svg(W, H, out);
      register(b.c, 'line', opts);

      // hover
      var svgEl = b.c.querySelector('svg');
      var hl = svgEl.querySelector('.hl');
      var hds = Array.prototype.slice.call(svgEl.querySelectorAll('.hd'));
      var hit = svgEl.querySelector('.hit');
      var tip = tipOn(b.c);
      hit.addEventListener('mousemove', function (e) {
        var r = svgEl.getBoundingClientRect();
        var scale = W / r.width;
        var x = (e.clientX - r.left) * scale;
        var idx = Math.round((x - pad.l) / (iw / Math.max(1, n - 1)));
        idx = TA.clamp(idx, 0, n - 1);
        hl.setAttribute('x1', X(idx)); hl.setAttribute('x2', X(idx)); hl.setAttribute('opacity', '1');
        hds.forEach(function (hd, si) {
          var v = series[si].data[idx];
          if (v === null || v === undefined) { hd.setAttribute('opacity', '0'); return; }
          hd.setAttribute('cx', X(idx)); hd.setAttribute('cy', Y(v)); hd.setAttribute('opacity', '1');
        });
        var html = '<div style="font-size:11px;color:var(--muted);margin-bottom:3px">' + esc(labels[idx] || ('第 ' + (idx + 1) + ' 期')) + '</div>';
        series.forEach(function (s) {
          if (s.data[idx] === null || s.data[idx] === undefined) return;
          html += '<div><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:' + (s.color || C.brand) + ';margin-right:6px"></span>' +
            esc(s.name) + ' <b style="margin-left:6px;font-variant-numeric:tabular-nums">' +
            (opts.formatY ? opts.formatY(s.data[idx]) : niceNum(s.data[idx])) + '</b></div>';
        });
        tip.innerHTML = html;
        tip.style.display = 'block';
        var px = X(idx) / scale;
        tip.style.left = TA.clamp(px + 14, 4, b.c.clientWidth - tip.offsetWidth - 4) + 'px';
        tip.style.top = '12px';
      });
      hit.addEventListener('mouseleave', function () {
        hl.setAttribute('opacity', '0');
        hds.forEach(function (hd) { hd.setAttribute('opacity', '0'); });
        tip.style.display = 'none';
      });
    },

    /* ================= K 线图 ================= */
    /**
     * opts: { data:[{d,o,h,l,c,v}], height, volume:true, overlays:[{type:'ma',n:5,color}] }
     */
    kline: function (el, opts) {
      var b = box(el, opts.height || 320); if (!b) return;
      var data = opts.data || [];
      if (!data.length) { b.c.innerHTML = '<div class="tbl-empty">暂无数据</div>'; return; }
      var W = b.W, H = b.H;
      var volH = opts.volume ? 56 : 0;
      var pad = { l: 52, r: 16, t: 14, b: 26 };
      var iw = W - pad.l - pad.r;
      var ih = H - pad.t - pad.b - volH;   // 主图（蜡烛）高度，成交量占底部 volH

      var mn = Infinity, mx = -Infinity, vmax = 0;
      data.forEach(function (k) {
        // 极端行情下收盘/开盘价可能超出影线范围，必须一并纳入 Y 轴范围
        mn = Math.min(mn, k.l, k.o, k.c);
        mx = Math.max(mx, k.h, k.o, k.c);
        vmax = Math.max(vmax, k.v || 0);
      });
      var span = (mx - mn) || 1; mn -= span * .05; mx += span * .05;

      function X(i) { return pad.l + iw * (i + .5) / data.length; }
      function Y(v) { return pad.t + ih - (v - mn) / (mx - mn) * ih; }
      /** 绘图坐标钳制到主图区域，异常数据也不会画出界 */
      function YC(v) { return Math.max(pad.t, Math.min(pad.t + ih, Y(v))); }

      var out = '';
      for (var i = 0; i <= 4; i++) {
        var v = mn + (mx - mn) * i / 4, y = Y(v);
        out += '<line x1="' + pad.l + '" y1="' + y + '" x2="' + (W - pad.r) + '" y2="' + y + '" stroke="' + C.grid + '"/>';
        out += '<text x="' + (pad.l - 8) + '" y="' + (y + 4) + '" text-anchor="end" font-size="11" fill="' + C.muted + '">' + v.toFixed(2) + '</text>';
      }

      var cw = Math.max(1.5, Math.min(11, iw / data.length * .62));
      data.forEach(function (k, i) {
        var up = k.c >= k.o, col = up ? C.up : C.down;
        var x = X(i);
        out += '<line x1="' + x + '" y1="' + YC(k.h) + '" x2="' + x + '" y2="' + YC(k.l) + '" stroke="' + col + '" stroke-width="1"/>';
        var yo = YC(k.o), yc = YC(k.c);
        var top = Math.min(yo, yc), hgt = Math.max(1.2, Math.abs(yc - yo));
        out += '<rect x="' + (x - cw / 2) + '" y="' + top + '" width="' + cw + '" height="' + hgt + '" fill="' + col + '" rx="1"/>';
        if (opts.volume) {
          var vh = (k.v || 0) / (vmax || 1) * (volH - 8);
          var vy = H - pad.b - volH + (volH - 8 - vh);
          out += '<rect x="' + (x - cw / 2) + '" y="' + vy + '" width="' + cw + '" height="' + vh + '" fill="' + col + '" opacity=".55" rx="1"/>';
        }
      });

      // 叠加线（MA 均线或直接传入数值序列，如布林线）
      (opts.overlays || []).forEach(function (ov) {
        var d = '';
        var values = ov.values;
        if (!values) {
          values = data.map(function (_, i) {
            if (i < ov.n - 1) return null;
            var s = 0; for (var j = 0; j < ov.n; j++) s += data[i - j].c;
            return s / ov.n;
          });
        }
        for (var i = 0; i < values.length; i++) {
          if (values[i] === null || values[i] === undefined) continue;
          d += (d ? 'L' : 'M') + X(i) + ' ' + YC(values[i]) + ' ';
        }
        out += '<path d="' + d + '" fill="none" stroke="' + (ov.color || C.brand) + '" stroke-width="1.3" opacity=".9"' +
          (ov.dash ? ' stroke-dasharray="4 3"' : '') + '/>';
      });

      // X 轴日期
      var step = Math.max(1, Math.ceil(data.length / 6));
      for (var j = 0; j < data.length; j += step) {
        out += '<text x="' + X(j) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="11" fill="' + C.muted + '">' + esc(data[j].label || data[j].d) + '</text>';
      }

      var hl = '<line class="hl" x1="0" y1="' + pad.t + '" x2="0" y2="' + (pad.t + ih) + '" stroke="' + C.muted + '" stroke-dasharray="3 3" opacity="0"/>';
      out += hl + '<rect class="hit" x="' + pad.l + '" y="' + pad.t + '" width="' + iw + '" height="' + ih + '" fill="transparent"/>';

      b.c.innerHTML = svg(W, H, out);
      register(b.c, 'kline', opts);
      b.c.__klineOptions = { onPan: opts.onPan, onZoom: opts.onZoom, slotWidth: b.c.clientWidth / data.length };
      if (!b.c.__klineGesture) {
        b.c.__klineGesture = { pointerId: null, lastX: 0 };
        b.c.style.cursor = 'grab';
        b.c.style.touchAction = 'pan-y';
        b.c.addEventListener('pointerdown', function (e) {
          if (e.button !== 0 || !e.target.closest('svg')) return;
          var gesture = b.c.__klineGesture;
          gesture.pointerId = e.pointerId;
          gesture.lastX = e.clientX;
          b.c.setPointerCapture(e.pointerId);
          b.c.style.cursor = 'grabbing';
          e.preventDefault();
        });
        b.c.addEventListener('pointermove', function (e) {
          var gesture = b.c.__klineGesture;
          if (gesture.pointerId !== e.pointerId) return;
          var config = b.c.__klineOptions;
          var slot = Math.max(3, config.slotWidth);
          var bars = Math.trunc((e.clientX - gesture.lastX) / slot);
          if (bars && config.onPan) {
            gesture.lastX += bars * slot;
            config.onPan(-bars);
          }
        });
        function endDrag(e) {
          if (b.c.__klineGesture.pointerId !== e.pointerId) return;
          b.c.__klineGesture.pointerId = null;
          b.c.style.cursor = 'grab';
          if (b.c.hasPointerCapture(e.pointerId)) b.c.releasePointerCapture(e.pointerId);
        }
        b.c.addEventListener('pointerup', endDrag);
        b.c.addEventListener('pointercancel', endDrag);
        b.c.addEventListener('wheel', function (e) {
          var config = b.c.__klineOptions;
          if (!config.onZoom) return;
          e.preventDefault();
          var rect = b.c.getBoundingClientRect();
          var fraction = TA.clamp((e.clientX - rect.left - pad.l) / Math.max(1, rect.width - pad.l - pad.r), 0, 1);
          config.onZoom(e.deltaY < 0 ? 1 : -1, fraction);
        }, { passive: false });
      }

      var svgEl = b.c.querySelector('svg');
      var line = svgEl.querySelector('.hl');
      var hit = svgEl.querySelector('.hit');
      var tip = tipOn(b.c);
      hit.addEventListener('mousemove', function (e) {
        var r = svgEl.getBoundingClientRect(), scale = W / r.width;
        var x = (e.clientX - r.left) * scale;
        var idx = TA.clamp(Math.floor((x - pad.l) / (iw / data.length)), 0, data.length - 1);
        line.setAttribute('x1', X(idx)); line.setAttribute('x2', X(idx)); line.setAttribute('opacity', '1');
        var k = data[idx];
        tip.innerHTML =
          '<div style="color:var(--muted);font-size:11px;margin-bottom:3px">' + esc(k.d) + '</div>' +
          '<div>开 <b>' + k.o.toFixed(2) + '</b>　高 <b>' + k.h.toFixed(2) + '</b></div>' +
          '<div>收 <b class="' + (k.c >= k.o ? 'up' : 'down') + '">' + k.c.toFixed(2) + '</b>　低 <b>' + k.l.toFixed(2) + '</b></div>' +
          '<div style="color:var(--muted)">量 ' + niceNum(k.v) + '　幅 <b class="' + (k.c >= k.o ? 'up' : 'down') + '">' +
          (((k.c / (data[idx - 1] ? data[idx - 1].c : (opts.previousClose || k.o))) - 1) * 100).toFixed(2) + '%</b></div>';
        tip.style.display = 'block';
        tip.style.left = TA.clamp(X(idx) / scale + 14, 4, b.c.clientWidth - tip.offsetWidth - 4) + 'px';
        tip.style.top = '12px';
      });
      hit.addEventListener('mouseleave', function () { line.setAttribute('opacity', '0'); tip.style.display = 'none'; });
    },

    /* ================= 柱状图 ================= */
    bars: function (el, opts) {
      var b = box(el, opts.height || 220); if (!b) return;
      var vals = opts.values || [], labels = opts.labels || [];
      var W = b.W, H = b.H, pad = { l: 52, r: 16, t: 14, b: 26 };
      var iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
      var mx = Math.max.apply(null, vals.concat([0])), mn = Math.min.apply(null, vals.concat([0]));
      var span = (mx - mn) || 1; if (mn >= 0) { mn = 0; } else { mn -= span * .15; } mx += span * .1;
      function Y(v) { return pad.t + ih - (v - mn) / (mx - mn) * ih; }

      var out = '';
      for (var i = 0; i <= 4; i++) {
        var v = mn + (mx - mn) * i / 4, y = Y(v);
        out += '<line x1="' + pad.l + '" y1="' + y + '" x2="' + (W - pad.r) + '" y2="' + y + '" stroke="' + C.grid + '"/>';
        out += '<text x="' + (pad.l - 8) + '" y="' + (y + 4) + '" text-anchor="end" font-size="11" fill="' + C.muted + '">' +
          (opts.formatY ? opts.formatY(v) : niceNum(v)) + '</text>';
      }
      var slot = iw / vals.length, bw = Math.min(38, slot * .6);
      vals.forEach(function (v, i) {
        var x = pad.l + slot * i + (slot - bw) / 2;
        var y = Y(v), h = Math.abs(Y(mn) - y);
        var col = opts.colors ? (opts.colors[i] || (v >= 0 ? C.up : C.down)) : C.brand;
        out += '<rect x="' + x + '" y="' + Math.min(y, Y(mn)) + '" width="' + bw + '" height="' + Math.max(1, h) + '" rx="2" fill="' + col + '"><title>' +
          esc(labels[i] || '') + ' ' + v + '</title></rect>';
        if (labels.length <= 14) {
          out += '<text x="' + (x + bw / 2) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="11" fill="' + C.muted + '">' + esc(labels[i] || '') + '</text>';
        }
      });
      b.c.innerHTML = svg(W, H, out);
      register(b.c, 'bars', opts);
    },

    /* ================= 板块热力图（矩形树图近似：等分网格） ================= */
    heat: function (el, opts) {
      var b = box(el, opts.height || 320); if (!b) return;
      var items = opts.items || [];
      if (!items.length) { b.c.innerHTML = ''; return; }
      var W = b.W, H = b.H, gap = 4;
      var totalWeight = 0;
      items.forEach(function (it) { totalWeight += (it.weight || 1); });

      // 简易 squarify：按行填充
      var area = W * H, out = '';
      var x = 0, y = 0, rowH = 0, rowItems = [], rows = [];
      items.forEach(function (it) {
        rowItems.push(it);
      });
      // 直接按权重分配为矩形网格（列数自适应）
      var cols = Math.max(2, Math.round(Math.sqrt(items.length * W / H)));
      var rowsN = Math.ceil(items.length / cols);
      var cw = W / cols, chh = H / rowsN;
      items.forEach(function (it, i) {
        var r = Math.floor(i / cols), c = i % cols;
        var p = Number(it.pct || 0);
        var alpha = TA.clamp(Math.abs(p) / 5, .12, .92);
        var col = p >= 0 ? 'rgba(227,77,89,' + alpha + ')' : 'rgba(43,164,113,' + alpha + ')';
        var px = c * cw + gap / 2, py = r * chh + gap / 2, pw = cw - gap, ph = chh - gap;
        var fs = TA.clamp(Math.min(pw / 5.5, ph / 3.4), 10, 15);
        out += '<g class="heat-cell" style="cursor:pointer" data-name="' + esc(it.name) + '">' +
          '<rect x="' + px + '" y="' + py + '" width="' + pw + '" height="' + ph + '" rx="4" fill="' + col + '"/>' +
          '<text x="' + (px + pw / 2) + '" y="' + (py + ph / 2 - 2) + '" text-anchor="middle" font-size="' + fs + '" fill="#fff" opacity=".95">' + esc(it.name) + '</text>' +
          '<text x="' + (px + pw / 2) + '" y="' + (py + ph / 2 + fs * 1.1) + '" text-anchor="middle" font-size="' + (fs * .88) + '" fill="#fff" opacity=".8">' +
          (p > 0 ? '+' : '') + p.toFixed(2) + '%</text></g>';
      });
      b.c.innerHTML = svg(W, H, out);
      register(b.c, 'heat', opts);
      if (opts.onClick) {
        TA.on(b.c, 'click', '.heat-cell', function (e, t) { opts.onClick(t.getAttribute('data-name')); });
      }
    },

    /* ================= 环形图 ================= */
    donut: function (el, opts) {
      var b = box(el, opts.height || 180); if (!b) return;
      var items = opts.items || [];
      var total = items.reduce(function (s, it) { return s + Math.abs(it.value); }, 0) || 1;
      var size = Math.min(b.H, 180), cx = b.W / 2, cy = b.H / 2;
      var R = size / 2 - 4, r = R * .62;
      var out = '', a0 = -Math.PI / 2;
      items.forEach(function (it, i) {
        var frac = Math.abs(it.value) / total;
        var a1 = a0 + frac * Math.PI * 2;
        var big = frac > .5 ? 1 : 0;
        var p = [
          'M', cx + R * Math.cos(a0), cy + R * Math.sin(a0),
          'A', R, R, 0, big, 1, cx + R * Math.cos(a1), cy + R * Math.sin(a1),
          'L', cx + r * Math.cos(a1), cy + r * Math.sin(a1),
          'A', r, r, 0, big, 0, cx + r * Math.cos(a0), cy + r * Math.sin(a0), 'Z'
        ].join(' ');
        out += '<path d="' + p + '" fill="' + (it.color || C.palette[i % C.palette.length]) + '"><title>' +
          esc(it.name) + ' ' + (total ? (Math.abs(it.value) / total * 100).toFixed(1) : 0) + '%</title></path>';
        a0 = a1;
      });
      if (opts.center) {
        out += '<text x="' + cx + '" y="' + (cy - 2) + '" text-anchor="middle" font-size="18" font-weight="600" fill="var(--text)">' + esc(opts.center.value) + '</text>' +
          '<text x="' + cx + '" y="' + (cy + 16) + '" text-anchor="middle" font-size="11" fill="var(--muted-2)">' + esc(opts.center.label) + '</text>';
      }
      b.c.innerHTML = svg(b.W, b.H, out);
      register(b.c, 'donut', opts);
    },

    /* ================= 雷达图 ================= */
    radar: function (el, opts) {
      var b = box(el, opts.height || 240); if (!b) return;
      var axes = opts.axes || [], series = opts.series || [];
      var cx = b.W / 2, cy = b.H / 2 + 4, R = Math.min(b.W, b.H) / 2 - 34;
      var n = axes.length || 1;
      var max = opts.max || 100;
      function pt(i, v) {
        var a = -Math.PI / 2 + i * Math.PI * 2 / n;
        var rr = R * (v / max);
        return [cx + rr * Math.cos(a), cy + rr * Math.sin(a)];
      }
      var out = '';
      [.25, .5, .75, 1].forEach(function (f) {
        var d = [];
        for (var i = 0; i < n; i++) { var p = pt(i, max * f); d.push(p[0] + ',' + p[1]); }
        out += '<polygon points="' + d.join(' ') + '" fill="none" stroke="' + C.grid + '"/>';
      });
      for (var i = 0; i < n; i++) {
        var p = pt(i, max);
        out += '<line x1="' + cx + '" y1="' + cy + '" x2="' + p[0] + '" y2="' + p[1] + '" stroke="' + C.grid + '"/>';
        var lp = pt(i, max * 1.18);
        out += '<text x="' + lp[0] + '" y="' + lp[1] + '" text-anchor="middle" font-size="11" fill="' + C.muted + '">' + esc(axes[i]) + '</text>';
      }
      series.forEach(function (s) {
        var d = [];
        s.values.forEach(function (v, i) { var p = pt(i, v); d.push(p[0] + ',' + p[1]); });
        out += '<polygon points="' + d.join(' ') + '" fill="' + (s.color || C.brand) + '" fill-opacity=".16" stroke="' + (s.color || C.brand) + '" stroke-width="2"/>';
      });
      b.c.innerHTML = svg(b.W, b.H, out);
      register(b.c, 'radar', opts);
    },

    /* ================= 仪表盘（可信度等） ================= */
    gauge: function (el, opts) {
      var b = box(el, opts.height || 130); if (!b) return;
      var v = TA.clamp(opts.value || 0, 0, opts.max || 100);
      var W = b.W, H = b.H, cx = W / 2, cy = H * .82, R = Math.min(W / 2 - 10, H * .78);
      var a0 = Math.PI, a1 = 0;
      // 从左向右沿上半圆递减角度；递增会把进度端点画到下半圆。
      var a = a0 - (v / (opts.max || 100)) * Math.PI;
      function P(ang, r) { return [cx + r * Math.cos(ang), cy - r * Math.sin(ang)]; }
      var bg = 'M' + P(a0, R) + ' A' + R + ' ' + R + ' 0 0 1 ' + P(a1, R);
      var fg = 'M' + P(a0, R) + ' A' + R + ' ' + R + ' 0 0 1 ' + P(a, R);
      var out =
        '<path d="' + bg + '" fill="none" stroke="var(--surface-3)" stroke-width="10" stroke-linecap="round"/>' +
        '<path d="' + fg + '" fill="none" stroke="' + (opts.color || C.brand) + '" stroke-width="10" stroke-linecap="round"/>' +
        '<circle cx="' + P(a, R)[0] + '" cy="' + P(a, R)[1] + '" r="6" fill="var(--surface)" stroke="' + (opts.color || C.brand) + '" stroke-width="3"/>' +
        '<text x="' + cx + '" y="' + (cy - 14) + '" text-anchor="middle" font-size="22" font-weight="700" fill="var(--text)">' + esc(opts.label || v) + '</text>' +
        '<text x="' + cx + '" y="' + (cy + 6) + '" text-anchor="middle" font-size="11" fill="var(--muted-2)">' + esc(opts.sub || '') + '</text>';
      b.c.innerHTML = svg(W, H, out);
      register(b.c, 'gauge', opts);
    },

    /* ================= 迷你走势（内联字符串） ================= */
    spark: function (values, color, w, h) {
      w = w || 72; h = h || 22;
      var mn = Math.min.apply(null, values), mx = Math.max.apply(null, values);
      var span = (mx - mn) || 1;
      var d = values.map(function (v, i) {
        return (i ? 'L' : 'M') + (i * w / (values.length - 1)).toFixed(1) + ' ' + (h - (v - mn) / span * h).toFixed(1);
      }).join(' ');
      return '<span class="spark"><svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
        '<path d="' + d + '" fill="none" stroke="' + (color || 'var(--brand)') + '" stroke-width="1.5" stroke-linejoin="round"/></svg></span>';
    },

    /* ================= 参数敏感性热力矩阵 ================= */
    matrix: function (el, opts) {
      var b = box(el, opts.height || 200); if (!b) return;
      var m = opts.matrix || [], xs = opts.xLabels || [], ys = opts.yLabels || [];
      var W = b.W, H = b.H, pad = { l: 46, r: 12, t: 22, b: 24 };
      var iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
      var cw = iw / xs.length, chh = ih / ys.length;
      var flat = [];
      m.forEach(function (row) { row.forEach(function (v) { flat.push(v); }); });
      var mx = Math.max.apply(null, flat.concat([0])), mn = Math.min.apply(null, flat.concat([0]));
      var out = '';
      xs.forEach(function (x, i) {
        out += '<text x="' + (pad.l + cw * i + cw / 2) + '" y="' + (pad.t - 7) + '" text-anchor="middle" font-size="11" fill="var(--muted-2)">' + esc(x) + '</text>';
      });
      m.forEach(function (row, r) {
        out += '<text x="' + (pad.l - 8) + '" y="' + (pad.t + chh * r + chh / 2 + 4) + '" text-anchor="end" font-size="11" fill="var(--muted-2)">' + esc(ys[r] || '') + '</text>';
        row.forEach(function (v, c) {
          var t = (v - mn) / ((mx - mn) || 1);
          var col = v >= 0 ? 'rgba(227,77,89,' + (.12 + t * .8) + ')' : 'rgba(43,164,113,' + (.12 + (1 - t) * .8) + ')';
          out += '<rect x="' + (pad.l + cw * c + 1) + '" y="' + (pad.t + chh * r + 1) + '" width="' + (cw - 2) + '" height="' + (chh - 2) + '" rx="3" fill="' + col + '"/>' +
            '<text x="' + (pad.l + cw * c + cw / 2) + '" y="' + (pad.t + chh * r + chh / 2 + 4) + '" text-anchor="middle" font-size="11" fill="var(--text)" opacity=".85">' +
            (opts.format ? opts.format(v) : v.toFixed(1)) + '</text>';
        });
      });
      b.c.innerHTML = svg(W, H, out);
      register(b.c, 'matrix', opts);
    },

    /** 手动重绘某个容器内的所有图表 */
    refresh: redraw
  };

})(window);
