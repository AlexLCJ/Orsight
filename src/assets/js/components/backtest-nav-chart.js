/* Net asset chart. Inherits the market terminal's continuous viewport and gestures.
   Financial series stay in backtest-results; no candle or return data is fabricated. */
(function (global) {
  'use strict';
  var TA = global.TA, Base = TA.StockChart;
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function valid(v) { return typeof v === 'number' && isFinite(v); }
  var FONT = '11px "SF Mono", "PingFang SC", monospace';
  function NavChart(el, options) {
    this.payload = null;
    this.markerNodes = [];
    Base.call(this, el, options);
    this.mode = 'nav'; this.periodKey = 'day';
    this.canvas.className = 'bt-nav-canvas';
    this.canvas.setAttribute('aria-label', '回测净值图，滚轮缩放、拖动平移、双指缩放');
    this.layer = document.createElement('div'); this.layer.className = 'bt-nav-markers';
    el.appendChild(this.layer);
    var self = this;
    this.keyHandler = function (e) {
      if (e.target.closest('[data-bt-marker]')) return;
      var count = self.view.count, right = self.view.right;
      if (e.key === '+' || e.key === '=') self.zoomBy(.8);
      else if (e.key === '-' || e.key === '_') self.zoomBy(1.25);
      else if (e.key === 'Home' || e.key === '0') self.resetView();
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') self.animateTo(count, right + count * (e.key === 'ArrowLeft' ? -.1 : .1));
      else return;
      e.preventDefault();
    };
    el.addEventListener('keydown', this.keyHandler);
  }
  NavChart.prototype = Object.create(Base.prototype);
  NavChart.prototype.constructor = NavChart;
  // Listen on the whole plot so overlay fill markers never block wheel or drag gestures.
  NavChart.prototype.bind = function () {
    var self = this;
    this.handlers = {
      down: function (e) {
        if (e.target.closest('[data-bt-marker]')) {
          self.markerPress = { pointerId: e.pointerId, pointerType: e.pointerType, x: e.clientX, y: e.clientY };
        } else self.onDown(e);
      },
      move: function (e) {
        var press = self.markerPress;
        if (press && press.pointerId === e.pointerId && !self.drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 3) {
          self.onDown({ button: 0, pointerId: press.pointerId, pointerType: press.pointerType,
            clientX: press.x, clientY: press.y, preventDefault: function () {} });
        }
        self.onMove(e);
      },
      up: function (e) { self.markerPress = null; self.onUp(e); },
      leave: function () { self.onLeave(); },
      wheel: function (e) { self.onWheel(e); },
      dbl: function (e) { if (!e.target.closest('[data-bt-marker]')) self.resetView(); },
      drag: function (e) { e.preventDefault(); }
    };
    this.el.addEventListener('pointerdown', this.handlers.down);
    this.el.addEventListener('pointermove', this.handlers.move);
    this.el.addEventListener('pointerup', this.handlers.up);
    this.el.addEventListener('pointercancel', this.handlers.up);
    this.el.addEventListener('pointerleave', this.handlers.leave);
    this.el.addEventListener('wheel', this.handlers.wheel, { passive: false });
    this.el.addEventListener('dblclick', this.handlers.dbl);
    this.el.addEventListener('dragstart', this.handlers.drag);
    this.canvas.style.touchAction = 'pan-y'; this.canvas.style.cursor = 'crosshair';
  };
  NavChart.prototype.computeLayout = function () {
    var W = this.width, H = this.height;
    if (!W || !H) return;
    var right = this.payload && this.payload.mode === 'equity' ? 76 : 62;
    var top = 14, bottom = H - 28;
    this.layout = { W: W, H: H, x0: 4, x1: W - right, iw: Math.max(40, W - right - 4),
      padRight: right, price: { top: top, bottom: bottom, height: bottom - top },
      subs: [], lastBottom: bottom };
  };
  NavChart.prototype.paneAt = function (y) {
    return this.layout && y >= this.layout.price.top && y <= this.layout.price.bottom ? { kind: 'price', pane: this.layout.price } : null;
  };
  NavChart.prototype.configure = function (payload) {
    var changed = !this.payload || this.payload.dates !== payload.dates;
    this.payload = payload;
    this.offset = payload.start || 0;
    if (changed) {
      this.bars = payload.dates.slice(this.offset, payload.end + 1).map(function (date) { return { d: date }; });
      this.defaultCount = this.bars.length; this.minCount = Math.min(12, this.bars.length);
      this.view = { count: this.defaultCount, right: this.bars.length };
      this.zoomState = null; this.anim = null; this.hover = null;
    }
    var v = this.layout ? this.visible() : { i0: 0, i1: this.bars.length - 1 };
    if (payload.i0 !== undefined && (v.i0 + this.offset !== payload.i0 || v.i1 + this.offset !== payload.i1)) {
      this.view.count = payload.i1 - payload.i0 + 1;
      this.view.right = payload.i1 - this.offset + 1;
      this.zoomState = null; this.anim = null;
    }
    this.layer.textContent = '';
    var self = this;
    this.markerNodes = (payload.markers || []).map(function (marker) {
      var button = document.createElement('button');
      button.type = 'button'; button.className = 'bt-nav-marker ' + marker.side;
      button.setAttribute('data-bt-marker', ''); button.setAttribute('data-fill-id', marker.fillId || '');
      button.setAttribute('data-side', marker.side); button.setAttribute('data-marker-date', marker.date);
      button.setAttribute('aria-label', marker.label); button.title = marker.label;
      if (String(marker.fillId) === String(payload.selected) && payload.selected) button.classList.add('is-selected');
      self.layer.appendChild(button); return { button: button, marker: marker };
    });
    this.computeLayout(); this.emitView(); this.invalidate();
  };
  NavChart.prototype.emitView = function () {
    if (!this.payload || !this.bars.length || !this.layout) return;
    var v = this.visible();
    var info = { i0: v.i0 + this.offset, i1: v.i1 + this.offset, count: this.view.count, right: this.view.right };
    this.el.dataset.visibleStart = this.bars[v.i0].d;
    this.el.dataset.visibleEnd = this.bars[v.i1].d;
    this.el.dataset.visibleCount = String(this.view.count);
    if (this.opts.onView) this.opts.onView(info);
  };
  NavChart.prototype.hoverInfo = function () {
    if (!this.hover) return null;
    return { idx: this.hover.idx + this.offset, x: this.xOf(this.hover.idx), y: this.hover.y };
  };
  NavChart.prototype.axisText = function (bar) { return bar.d.slice(2, 10); };
  NavChart.prototype.color = function (line) {
    return line.key === 'strategy' ? this.theme.text : line.key === 'index' ? this.theme.ma[0] : '#8A919C';
  };
  NavChart.prototype.priceTicks = function (range) {
    var raw = (range.max - range.min) / 5;
    var power = Math.pow(10, Math.floor(Math.log10(raw))), fraction = raw / power;
    var step = (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10) * power;
    var ticks = [], L = this.layout;
    for (var value = Math.ceil(range.min / step) * step; value <= range.max; value += step) {
      ticks.push({ value: value, y: L.price.bottom - (value - range.min) / (range.max - range.min) * L.price.height });
    }
    return ticks;
  };
  NavChart.prototype.draw = function () {
    var ctx = this.ctx, L = this.layout, p = this.payload, th = this.theme;
    if (!ctx || !L || !p || !this.bars.length) return;
    var self = this, visible = this.visible(), lo = Infinity, hi = -Infinity;
    p.lines.forEach(function (line) {
      for (var i = visible.i0; i <= visible.i1; i++) {
        var value = line.values[i + self.offset];
        if (valid(value)) { lo = Math.min(lo, value); hi = Math.max(hi, value); }
      }
    });
    if (!isFinite(lo) || !isFinite(hi)) return;
    var padding = (hi - lo) * .1 || Math.abs(hi) * .05 || 1;
    var range = { min: lo - padding, max: hi + padding };
    function Y(value) { return L.price.bottom - (value - range.min) / (range.max - range.min) * L.price.height; }
    ctx.clearRect(0, 0, this.width, this.height);
    var ticks = this.priceTicks(range), timeTicks = this.timeTicks();
    ctx.save(); ctx.font = FONT; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ticks.forEach(function (tick) {
      ctx.strokeStyle = th.grid; ctx.setLineDash([2, 4]);
      ctx.beginPath(); ctx.moveTo(L.x0, tick.y); ctx.lineTo(L.x1, tick.y); ctx.stroke();
      ctx.fillStyle = th.muted2; ctx.fillText(p.formatValue(tick.value), L.x1 + 8, tick.y);
    });
    timeTicks.forEach(function (tick) {
      ctx.strokeStyle = th.grid; ctx.setLineDash([2, 4]);
      ctx.beginPath(); ctx.moveTo(tick.x, L.price.top); ctx.lineTo(tick.x, L.price.bottom); ctx.stroke();
    });
    ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.rect(L.x0, L.price.top, L.iw, L.price.height); ctx.clip();
    p.lines.forEach(function (line) {
      ctx.beginPath(); var started = false;
      for (var i = visible.i0; i <= visible.i1; i++) {
        var value = line.values[i + self.offset];
        if (!valid(value)) { started = false; continue; }
        var x = self.xOf(i), y = Y(value);
        if (started) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        started = true;
      }
      ctx.strokeStyle = self.color(line); ctx.lineWidth = line.key === 'strategy' ? 1.8 : 1.2;
      ctx.setLineDash(line.key === 'index' ? [4, 4] : []); ctx.lineJoin = 'round'; ctx.stroke();
    });
    ctx.restore();
    this.drawTimeAxis();
    this.markerNodes.forEach(function (item) {
      var marker = item.marker, index = marker.index - self.offset;
      var value = p.lines[0].values[marker.index];
      var show = p.showMarkers && index >= visible.left - .5 && index < visible.right && valid(value);
      var button = item.button;
      button.hidden = !show;
      if (!show) return;
      var x = self.xOf(index), y = clamp(Y(value) + (marker.side === 'buy' ? 10 : -10), L.price.top + 7, L.price.bottom - 7);
      button.style.transform = 'translate(' + (x - 7).toFixed(2) + 'px,' + (y - 7).toFixed(2) + 'px)';
      button.dataset.markerX = x.toFixed(3);
    });
    if (this.hover) {
      var h = this.hover, x = this.xOf(h.idx), globalIndex = h.idx + this.offset;
      ctx.save(); ctx.strokeStyle = th.crosshair; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(x, L.price.top); ctx.lineTo(x, L.price.bottom); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(L.x0, h.y); ctx.lineTo(L.x1, h.y); ctx.stroke(); ctx.setLineDash([]);
      p.lines.forEach(function (line) {
        if (!valid(line.values[globalIndex])) return;
        ctx.fillStyle = self.color(line); ctx.beginPath(); ctx.arc(x, Y(line.values[globalIndex]), 2.8, 0, Math.PI * 2); ctx.fill();
      });
      ctx.font = FONT;
      var text = p.dates[globalIndex], width = ctx.measureText(text).width + 12;
      var tx = clamp(x - width / 2, L.x0, L.x1 - width);
      ctx.fillStyle = th.tagBg; ctx.fillRect(tx, L.H - 22, width, 18);
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, tx + width / 2, L.H - 13);
      var valueText = p.formatValue(range.min + (L.price.bottom - h.y) / L.price.height * (range.max - range.min));
      ctx.fillStyle = th.tagBg; ctx.fillRect(L.x1 + 2, h.y - 9, L.padRight - 4, 18);
      ctx.fillStyle = '#fff'; ctx.fillText(valueText, L.x1 + L.padRight / 2, h.y);
      ctx.restore();
    }
  };
  NavChart.prototype.invalidate = function () { if (!this.disposed) Base.prototype.invalidate.call(this); };
  NavChart.prototype.destroy = function () {
    this.disposed = true;
    this.el.removeEventListener('keydown', this.keyHandler);
    var self = this;
    ['pointerdown','pointermove','pointerup','pointercancel','pointerleave','wheel','dblclick','dragstart'].forEach(function (event) {
      var key = { pointerdown:'down', pointermove:'move', pointerup:'up', pointercancel:'up', pointerleave:'leave', wheel:'wheel', dblclick:'dbl', dragstart:'drag' }[event];
      self.el.removeEventListener(event, self.handlers[key]);
    });
    if (this.layer) this.layer.remove();
    Base.prototype.destroy.call(this);
  };
  TA.NavChart = NavChart;
})(window);
