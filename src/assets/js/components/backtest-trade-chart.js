/* Run-specific market replay: frozen OHLCV, actual fill dates, no generated candles. */
(function (global) {
  'use strict';
  var TA = global.TA;
  TA.components = TA.components || {};
  var active = null;
  var esc = TA.esc;
  function price(v) { return Number(v).toFixed(2); }
  function amount(v) { return Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 2 }); }
  function day(v) { return String(v || '').slice(0, 10); }
  function codeKey(v) { return String(v || '').replace(/\D/g, '').slice(0, 6); }
  function closeActive() { if (active) active.close(); }

  TA.components.backtestTradeChart = { open: function (options) {
    closeActive();
    var previousFocus = document.activeElement;
    var dialog = document.createElement('dialog');
    dialog.className = 'bt-trade-dialog';
    dialog.setAttribute('aria-labelledby', 'btTradeTitle');
    var fills = (options.fills || []).filter(function (f) { return codeKey(f.code) === codeKey(options.code); });
    dialog.innerHTML = '<header class="bt-trade-head"><div><h2 id="btTradeTitle">' + esc(options.code) +
      ' <span>' + esc(options.name || '') + '</span></h2><p>日 K · 前复权 <span data-trade-range></span> · ' + fills.length + ' 笔成交</p></div>' +
      '<button type="button" class="bt-trade-close" data-trade-close aria-label="关闭买卖复盘" autofocus>×</button></header>' +
      '<div class="bt-trade-content"><div class="bt-trade-tools"><div class="bt-trade-key"><span class="up">▲ 买入</span><span class="down">▼ 卖出</span>' +
      '<span style="color:#da9b26">MA5</span><span style="color:#8f70ba">MA10</span><span style="color:#4488d3">MA20</span></div>' +
      '<div><button data-trade-zoom="out" aria-label="缩小K线" title="缩小">−</button><button data-trade-zoom="in" aria-label="放大K线" title="放大">+</button><button data-trade-reset title="显示全部回测区间">全部</button></div></div>' +
      '<div class="bt-trade-readout" data-trade-readout>正在读取本次回测行情…</div>' +
      '<div class="bt-trade-chart" data-trade-chart tabindex="0" aria-label="标的K线与成交量，滚轮缩放，拖动平移，方向键平移，加减号缩放"></div>' +
      '<div class="bt-trade-table-head"><h3>交易时间线</h3><span data-trade-fill-info>点击买卖点定位成交</span></div>' +
      '<div class="bt-trade-table-wrap"><table class="tbl"><thead><tr><th>成交日</th><th>方向</th><th class="num">价格</th><th class="num">数量（股）</th><th class="num">费用</th><th>原因</th></tr></thead><tbody>' +
      fills.map(function (f) { return '<tr data-trade-row="' + esc(f.fillId) + '" tabindex="0"><td class="mono">' + esc(day(f.date || f.time)) +
        '</td><td class="' + (f.side === 'buy' ? 'up' : 'down') + '">' + (f.side === 'buy' ? '买入' : '卖出') +
        '</td><td class="num">¥' + price(f.price) + '</td><td class="num">' + amount(f.shares) + '</td><td class="num">¥' +
        (f.feeTotal === null || f.feeTotal === undefined ? '—' : amount(f.feeTotal)) + '</td><td>' + esc(f.reason || '—') + '</td></tr>'; }).join('') +
      (!fills.length ? '<tr><td colspan="6" class="tbl-empty">本次运行没有该标的的成交记录</td></tr>' : '') +
      '</tbody></table></div></div>';
    document.body.appendChild(dialog);
    var controller = new AbortController();
    var chart = dialog.querySelector('[data-trade-chart]');
    var readout = dialog.querySelector('[data-trade-readout]');
    var bars = [], first = 0, last = 0, selected = options.selectedFillId || '', geometry = null;
    var averages = [], indexByDate = {}, closed = false, frame = 0, hover = -1;
    var drag = null, moved = false;
    function close() {
      if (closed) return;
      closed = true; controller.abort(); observer.disconnect(); cancelAnimationFrame(frame);
      dialog.close(); dialog.remove(); active = null;
      if (previousFocus && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
    }
    active = { close: close };
    dialog.addEventListener('cancel', function (e) { e.preventDefault(); close(); });
    dialog.querySelector('[data-trade-close]').onclick = close;
    dialog.addEventListener('click', function (e) { if (e.target === dialog) close(); });
    function queueDraw() { if (frame) return; frame = requestAnimationFrame(function () { frame = 0; draw(); }); }
    var observer = new ResizeObserver(queueDraw); observer.observe(chart);
    dialog.showModal();

    function zoom(factor, anchor) {
      if (!bars.length) return;
      var size = last - first + 1;
      var next = Math.min(bars.length, Math.max(Math.min(20, bars.length), Math.round(size * factor)));
      anchor = anchor === undefined ? .5 : Math.min(1, Math.max(0, anchor));
      first = Math.max(0, Math.min(bars.length - next, Math.round(first + size * anchor - next * anchor)));
      last = first + next - 1; queueDraw();
    }
    function pan(delta) {
      var size = last - first + 1;
      first = Math.max(0, Math.min(bars.length - size, first + delta)); last = first + size - 1; queueDraw();
    }
    function select(id, fromChart) {
      selected = id;
      var fill = fills.filter(function (f) { return String(f.fillId) === String(id); })[0];
      if (!fill) return;
      var index = indexByDate[day(fill.date || fill.time)];
      if (index !== undefined && (index < first || index > last)) {
        var size = last - first + 1;
        first = Math.max(0, Math.min(bars.length - size, index - Math.floor(size / 2))); last = first + size - 1;
      }
      dialog.querySelectorAll('[data-trade-row]').forEach(function (row) {
        var isSelected = row.getAttribute('data-trade-row') === String(id);
        row.classList.toggle('selected', isSelected);
        row.setAttribute('aria-selected', String(isSelected));
        if (isSelected && fromChart) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
      dialog.querySelector('[data-trade-fill-info]').textContent = day(fill.date || fill.time) + ' · ' +
        (fill.side === 'buy' ? '买入' : '卖出') + ' ' + amount(fill.shares) + ' 股 · ¥' + price(fill.price);
      hover = index === undefined ? -1 : index; queueDraw();
    }
    dialog.addEventListener('click', function (e) {
      var target = e.target.closest('[data-trade-marker], [data-trade-row], [data-trade-zoom], [data-trade-reset]');
      if (!target || moved) return;
      if (target.hasAttribute('data-trade-marker')) select(target.getAttribute('data-trade-marker'), true);
      else if (target.hasAttribute('data-trade-row')) select(target.getAttribute('data-trade-row'), false);
      else if (target.hasAttribute('data-trade-zoom')) zoom(target.getAttribute('data-trade-zoom') === 'in' ? .75 : 1.35);
      else { first = 0; last = bars.length - 1; queueDraw(); }
    });
    dialog.addEventListener('keydown', function (e) {
      var target = e.target.closest('[data-trade-marker], [data-trade-row]');
      if (target && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(target.getAttribute('data-trade-marker') || target.getAttribute('data-trade-row'), target.hasAttribute('data-trade-marker')); }
    });
    chart.addEventListener('keydown', function (e) {
      if (e.target !== chart) return;
      if (['ArrowLeft','ArrowRight','+','=','-','Home'].indexOf(e.key) < 0) return;
      e.preventDefault();
      if (e.key === 'Home') { first = 0; last = bars.length - 1; queueDraw(); }
      else if (e.key === '+' || e.key === '=') zoom(.75);
      else if (e.key === '-') zoom(1.35);
      else pan(Math.max(1, Math.round((last - first + 1) / 10)) * (e.key === 'ArrowLeft' ? -1 : 1));
    });
    chart.addEventListener('wheel', function (e) {
      if (!geometry) return;
      e.preventDefault(); var rect = chart.getBoundingClientRect();
      zoom(e.deltaY > 0 ? 1.12 : .89, (e.clientX - rect.left - geometry.left) / geometry.width);
    }, { passive: false });
    chart.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || !geometry || e.target.closest('[data-trade-marker]')) return;
      drag = { x: e.clientX, first: first, last: last }; moved = false;
      chart.setPointerCapture(e.pointerId);
    });
    chart.addEventListener('pointermove', function (e) {
      if (!geometry) return;
      var rect = chart.getBoundingClientRect();
      if (drag) {
        var shift = Math.round((drag.x - e.clientX) / geometry.width * (drag.last - drag.first + 1));
        if (Math.abs(e.clientX - drag.x) > 4) moved = true;
        var size = drag.last - drag.first + 1;
        first = Math.max(0, Math.min(bars.length - size, drag.first + shift)); last = first + size - 1;
      }
      hover = Math.min(last, Math.max(first, first + Math.floor((e.clientX - rect.left - geometry.left) / geometry.width * (last - first + 1))));
      if (drag) queueDraw(); else updateHover();
    });
    function endDrag(e) { drag = null; if (chart.hasPointerCapture(e.pointerId)) chart.releasePointerCapture(e.pointerId); setTimeout(function () { moved = false; }, 0); }
    chart.addEventListener('pointerup', endDrag); chart.addEventListener('pointercancel', endDrag);
    chart.addEventListener('pointerleave', function () { if (!drag) { hover = -1; updateHover(); } });
    chart.addEventListener('dblclick', function () { first = 0; last = bars.length - 1; queueDraw(); });

    function draw() {
      if (closed || !bars.length) return;
      var W = Math.max(280, chart.clientWidth), H = Math.max(320, Math.min(510, innerHeight * .52));
      var left = 8, right = 64, top = 24, bottom = 27, volHeight = 82, gap = 26;
      var focusedMarker = dialog.contains(document.activeElement) && document.activeElement.getAttribute('data-trade-marker');
      var width = W - left - right, priceHeight = H - top - bottom - volHeight - gap;
      var volTop = top + priceHeight + gap, count = last - first + 1;
      var low = Infinity, high = -Infinity, maxVol = 1;
      for (var i = first; i <= last; i++) {
        low = Math.min(low, bars[i].low); high = Math.max(high, bars[i].high); maxVol = Math.max(maxVol, bars[i].volume || 0);
        averages.forEach(function (ma) { if (ma[i] !== null) { low = Math.min(low, ma[i]); high = Math.max(high, ma[i]); } });
      }
      var spread = high - low || high * .05 || 1; high += spread * .12; low -= spread * .12;
      var rawStep = (high - low) / 5, magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
      var fraction = rawStep / magnitude;
      var tickStep = (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10) * magnitude;
      function X(index) { return left + (index - first + .5) / count * width; }
      function Y(value) { return top + (high - value) / (high - low) * priceHeight; }
      var out = '', cw = Math.max(.6, Math.min(12, width / count * .65));
      function line(x1,y1,x2,y2,extra) { return '<line x1="'+x1+'" y1="'+y1+'" x2="'+x2+'" y2="'+y2+'" '+extra+'/>'; }
      function label(x,y,text,anchor,color) { return '<text x="'+x+'" y="'+y+'" text-anchor="'+(anchor || 'start')+'" fill="'+(color || 'var(--muted-2)')+'" font-size="11">'+esc(text)+'</text>'; }
      for (var value = Math.ceil(low / tickStep) * tickStep; value <= high; value += tickStep) {
        var yy = Y(value);
        out += line(left,yy,W-right,yy,'stroke="var(--border)" stroke-dasharray="2 4"') + label(W-right+9,yy+4,price(value));
      }
      var dateStep = Math.max(1, Math.ceil(count / Math.max(2, Math.floor(width / 140))));
      for (i = first; i <= last; i += dateStep) {
        out += line(X(i),top,X(i),H-bottom,'stroke="var(--border)" stroke-dasharray="2 4"') + label(Math.min(W-right-34, Math.max(left+34,X(i))),H-6,bars[i].date,'middle');
      }
      out += line(left,volTop-10,W-right,volTop-10,'stroke="var(--border)"');
      for (i = first; i <= last; i++) {
        var bar = bars[i], color = bar.close >= bar.open ? 'var(--up)' : 'var(--down)', x = X(i);
        out += '<g data-trade-candle="'+esc(bar.date)+'">' + line(x,Y(bar.high),x,Y(bar.low),'stroke="'+color+'"') +
          '<rect x="'+(x-cw/2)+'" y="'+Math.min(Y(bar.open),Y(bar.close))+'" width="'+cw+'" height="'+Math.max(1,Math.abs(Y(bar.open)-Y(bar.close)))+'" fill="'+color+'"/></g>';
        var vh = (bar.volume || 0) / maxVol * volHeight;
        out += '<rect x="'+(x-cw/2)+'" y="'+(volTop+volHeight-vh)+'" width="'+cw+'" height="'+vh+'" fill="'+color+'" opacity=".65"/>';
      }
      averages.forEach(function (ma, n) {
        var path = '';
        for (var j = first; j <= last; j++) if (ma[j] !== null) path += (path ? ' L ' : 'M ') + X(j) + ' ' + Y(ma[j]);
        out += '<path d="'+path+'" fill="none" stroke="'+['#da9b26','#8f70ba','#4488d3'][n]+'" stroke-width="1.15"/>';
      });
      out += label(left+5,volTop+8,'成交量（股）') + label(W-right+9,volTop+12,amount(Math.round(maxVol)));
      fills.forEach(function (fill) {
        var idx = indexByDate[day(fill.date || fill.time)];
        if (idx === undefined || idx < first || idx > last) return;
        var buy = fill.side === 'buy', x = X(idx), y = Y(buy ? bars[idx].low : bars[idx].high) + (buy ? 12 : -12);
        var sign = buy ? 1 : -1, color = buy ? 'var(--up)' : 'var(--down)';
        var aria = day(fill.date || fill.time) + ' ' + (buy ? '买入' : '卖出') + ' ' + amount(fill.shares) + '股，成交价' + price(fill.price);
        out += '<g role="button" tabindex="0" data-trade-marker="'+esc(fill.fillId)+'" data-trade-date="'+esc(day(fill.date || fill.time))+'" data-trade-x="'+x+'" aria-label="'+esc(aria)+'"><title>'+esc(aria)+'</title>' +
          (String(selected) === String(fill.fillId) ? '<circle cx="'+x+'" cy="'+y+'" r="10" fill="none" stroke="'+color+'"/>' : '') +
          '<path d="M '+x+' '+(y-5*sign)+' L '+(x-5)+' '+(y+4*sign)+' L '+(x+5)+' '+(y+4*sign)+' Z" fill="'+color+'" stroke="var(--surface)" stroke-width=".8"/>' +
          '<rect x="'+(x-8)+'" y="'+(y-8)+'" width="16" height="16" fill="transparent"/></g>';
      });
      out += '<g data-trade-crosshair opacity="0" pointer-events="none">' +
        '<line data-trade-cross-v y1="'+top+'" y2="'+(H-bottom)+'" stroke="var(--muted)" stroke-dasharray="4 3"/>' +
        '<line data-trade-cross-h x1="'+left+'" x2="'+(W-right)+'" stroke="var(--muted)" stroke-dasharray="4 3"/></g>';
      chart.innerHTML = '<svg width="100%" height="'+H+'" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+esc(bars[first].date+'至'+bars[last].date+' K线与实际成交买卖点')+'">'+out+'</svg>';
      geometry = { left:left, width:width, X:X, Y:Y };
      updateHover();
      if (focusedMarker) chart.querySelectorAll('[data-trade-marker]').forEach(function (marker) {
        if (marker.getAttribute('data-trade-marker') === focusedMarker) marker.focus({ preventScroll: true });
      });
    }
    function updateHover() {
      if (!geometry || !bars.length) return;
      var current = hover >= first && hover <= last ? hover : last, bar = bars[current];
      readout.textContent = bar.date + '   开 ' + price(bar.open) + '   高 ' + price(bar.high) + '   低 ' + price(bar.low) + '   收 ' + price(bar.close) + '   量 ' + amount(bar.volume) + ' 股';
      var group = chart.querySelector('[data-trade-crosshair]');
      if (!group) return;
      group.setAttribute('opacity', hover >= first && hover <= last ? '1' : '0');
      var v = group.querySelector('[data-trade-cross-v]'), h = group.querySelector('[data-trade-cross-h]');
      v.setAttribute('x1', geometry.X(current)); v.setAttribute('x2', geometry.X(current));
      h.setAttribute('y1', geometry.Y(bar.close)); h.setAttribute('y2', geometry.Y(bar.close));
    }

    fetch('/api/backtest/jobs/' + encodeURIComponent(options.jobId) + '/market', { signal: controller.signal }).then(function (r) {
      return r.json().then(function (data) { if (!r.ok) throw new Error(data.message || '行情快照读取失败'); return data; });
    }).then(function (data) {
      if (closed) return;
      if (codeKey(data.code) !== codeKey(options.code)) throw new Error('本次回测没有该标的的行情快照');
      bars = (data.bars || []).filter(function (bar) { return [bar.open,bar.high,bar.low,bar.close,bar.volume].every(function (n) { return typeof n === 'number' && isFinite(n); }); });
      if (!bars.length) throw new Error('本次回测没有可用的日线行情');
      bars.forEach(function (bar, i) { indexByDate[bar.date] = i; });
      averages = [5,10,20].map(function (period) { var sum = 0; return bars.map(function (bar,i) { sum += bar.close; if (i >= period) sum -= bars[i-period].close; return i+1 >= period ? sum/period : null; }); });
      first = 0; last = bars.length - 1;
      dialog.querySelector('[data-trade-range]').textContent = ' · ' + bars[0].date + ' — ' + bars[last].date;
      var unmatched = fills.filter(function (f) { return indexByDate[day(f.date || f.time)] === undefined; }).length;
      if (unmatched) dialog.querySelector('[data-trade-fill-info]').textContent = unmatched + ' 笔成交日期无对应K线，仅在表格展示';
      if (selected) select(selected, false);
      draw();
    }).catch(function (error) {
      if (closed || error.name === 'AbortError') return;
      readout.textContent = '行情不可用'; chart.innerHTML = '<div class="bt-trade-error" role="status">'+esc(error.message)+'<p>成交表保留本次运行的真实记录。</p></div>';
    });
  }, close: closeActive };
})(window);
