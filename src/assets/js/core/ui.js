/* ==========================================================
   ui.js — Toast / Modal / Drawer / Dropdown / Confirm / 术语提示
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;
  var stack = [];   // 打开的浮层栈

  var UI = TA.ui = {};

  /* ---------------- Toast ---------------- */
  var TOAST_ICON = { success: 'check', error: 'alert', warn: 'alert', info: 'info' };

  UI.toast = function (opt) {
    opt = opt || {};
    var root = TA.$('#toastRoot');
    var type = opt.type || 'info';
    var node = TA.h(
      '<div class="toast ' + type + '">' +
        '<span class="t-icon">' + TA.svg(TOAST_ICON[type] || 'info') + '</span>' +
        '<div class="t-body">' +
          (opt.title ? '<div class="t-title">' + TA.esc(opt.title) + '</div>' : '') +
          (opt.desc ? '<div class="t-desc">' + opt.desc + '</div>' : '') +
        '</div>' +
        '<button class="modal-close" style="width:20px;height:20px">' + TA.svg('x') + '</button>' +
      '</div>'
    );
    root.appendChild(node);
    var timer = setTimeout(close, opt.duration || 2600);
    node.querySelector('.modal-close').addEventListener('click', close);
    function close() {
      clearTimeout(timer);
      node.classList.add('out');
      setTimeout(function () { node.remove(); }, 200);
    }
    return close;
  };

  /* ---------------- 通用浮层 ---------------- */
  function openLayer(node, opt) {
    var root = TA.$('#overlayRoot');
    var mask = TA.h('<div class="mask"></div>');
    var entry = { node: node, mask: mask, onClose: opt && opt.onClose };
    stack.push(entry);
    root.appendChild(mask);
    root.appendChild(node);

    mask.addEventListener('click', function () {
      if (opt && opt.maskClose === false) return;
      closeLayer(entry);
    });

    document.addEventListener('keydown', function esc(e) {
      if (e.key === 'Escape' && stack[stack.length - 1] === entry) {
        if (opt && opt.maskClose === false) return;
        closeLayer(entry);
      }
    });

    if (typeof opt.onMount === 'function') opt.onMount(node, function () { closeLayer(entry); });
    return entry;
  }

  function closeLayer(entry) {
    var i = stack.indexOf(entry);
    if (i < 0) return;
    stack.splice(i, 1);
    entry.node.remove();
    entry.mask.remove();
    if (entry.onClose) { try { entry.onClose(); } catch (e) {} }
    // 只剩一个遮罩时移除多余遮罩
    if (!stack.length) TA.$('#overlayRoot').innerHTML = '';
  }

  UI.close = function () {
    if (stack.length) closeLayer(stack[stack.length - 1]);
  };
  UI.closeAll = function () {
    while (stack.length) closeLayer(stack[stack.length - 1]);
  };

  /* ---------------- Modal ---------------- */
  /**
   * @param {{title,sub,body,foot,size,onMount,onClose,maskClose}} opt
   */
  UI.modal = function (opt) {
    opt = opt || {};
    var node = TA.h(
      '<div class="modal ' + (opt.size || '') + '" role="dialog">' +
        '<div class="modal-head">' +
          '<div class="mt2">' + (opt.title || '') +
            (opt.sub ? '<div class="text-xs muted" style="font-weight:400;margin-top:2px">' + opt.sub + '</div>' : '') +
          '</div>' +
          '<button class="modal-close" data-close>' + TA.svg('x') + '</button>' +
        '</div>' +
        '<div class="modal-body">' + (opt.body || '') + '</div>' +
        (opt.foot ? '<div class="modal-foot">' + opt.foot + '</div>' : '') +
      '</div>'
    );
    node.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { UI.close(); });
    });
    return openLayer(node, opt);
  };

  /* ---------------- Drawer ---------------- */
  UI.drawer = function (opt) {
    opt = opt || {};
    var node = TA.h(
      '<div class="drawer ' + (opt.size || '') + '" role="dialog">' +
        '<div class="modal-head">' +
          '<div class="mt2">' + (opt.title || '') +
            (opt.sub ? '<div class="text-xs muted" style="font-weight:400;margin-top:2px">' + opt.sub + '</div>' : '') +
          '</div>' +
          '<button class="modal-close" data-close>' + TA.svg('x') + '</button>' +
        '</div>' +
        '<div class="modal-body">' + (opt.body || '') + '</div>' +
        (opt.foot ? '<div class="modal-foot">' + opt.foot + '</div>' : '') +
      '</div>'
    );
    node.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { UI.close(); });
    });
    return openLayer(node, opt);
  };

  /* ---------------- Confirm ---------------- */
  UI.confirm = function (opt) {
    opt = opt || {};
    return new Promise(function (resolve) {
      var entry = UI.modal({
        title: opt.title || '确认操作',
        size: 'sm',
        body: '<div style="font-size:13px;line-height:1.75;color:var(--muted)">' + (opt.message || '') + '</div>',
        foot:
          '<button class="btn btn-default" data-no>' + (opt.cancelText || '取消') + '</button>' +
          '<button class="btn ' + (opt.danger ? 'btn-danger' : 'btn-primary') + '" data-yes>' + (opt.okText || '确定') + '</button>',
        maskClose: false,
        onMount: function (node, close) {
          // Resolve before closing: close() runs onClose, which would otherwise settle the promise as false first.
          node.querySelector('[data-yes]').addEventListener('click', function () { resolve(true); close(); });
          node.querySelector('[data-no]').addEventListener('click', function () { resolve(false); close(); });
        },
        onClose: function () { resolve(false); }
      });
      return entry;
    });
  };

  /* ---------------- Prompt（单行输入） ---------------- */
  UI.prompt = function (opt) {
    opt = opt || {};
    return new Promise(function (resolve) {
      UI.modal({
        title: opt.title || '输入',
        size: 'sm',
        body:
          '<div class="field"><div class="field-label">' + (opt.label || '') + '</div>' +
          '<input class="input" id="promptInput" value="' + TA.esc(opt.value || '') + '" placeholder="' + TA.esc(opt.placeholder || '') + '"></div>',
        foot: '<button class="btn btn-default" data-no>取消</button><button class="btn btn-primary" data-yes>确定</button>',
        maskClose: false,
        onMount: function (node, close) {
          var input = node.querySelector('#promptInput');
          setTimeout(function () { input.focus(); input.select(); }, 30);
          // close() invokes onClose synchronously; settle the entered value first.
          function ok() { resolve(input.value.trim()); close(); }
          node.querySelector('[data-yes]').addEventListener('click', ok);
          node.querySelector('[data-no]').addEventListener('click', function () { close(); resolve(null); });
          input.addEventListener('keydown', function (e) { if (e.key === 'Enter') ok(); });
        },
        onClose: function () { resolve(null); }
      });
    });
  };

  /* ---------------- Dropdown ---------------- */
  UI.dropdown = function (anchor, items, opt) {
    opt = opt || {};
    UI.closeDropdown();
    var html = '<div class="dropdown">';
    items.forEach(function (it) {
      if (it.type === 'sep') { html += '<div class="dd-sep"></div>'; return; }
      if (it.type === 'label') { html += '<div class="dd-label">' + TA.esc(it.text) + '</div>'; return; }
      html += '<button class="dd-item ' + (it.danger ? 'danger' : '') + '" data-i="' + TA.esc(it.key || it.text) + '">' +
        (it.icon ? TA.icon(it.icon) : '') + '<span>' + TA.esc(it.text) + '</span>' +
        (it.short ? '<span class="dd-short">' + TA.esc(it.short) + '</span>' : '') + '</button>';
    });
    html += '</div>';
    var node = TA.h(html);
    document.body.appendChild(node);

    var r = anchor.getBoundingClientRect();
    var w = node.offsetWidth, h = node.offsetHeight;
    var left = opt.align === 'right' ? r.right - w : r.left;
    var top = r.bottom + 6;
    if (top + h > global.innerHeight - 8) top = Math.max(8, r.top - h - 6);
    if (left + w > global.innerWidth - 8) left = global.innerWidth - w - 8;
    node.style.left = Math.max(8, left) + 'px';
    node.style.top = top + 'px';

    node.addEventListener('click', function (e) {
      var btn = e.target.closest('.dd-item');
      if (!btn) return;
      var key = btn.getAttribute('data-i');
      var item = items.filter(function (x) { return (x.key || x.text) === key; })[0];
      UI.closeDropdown();
      if (item && item.onClick) item.onClick();
    });

    UI._dd = node;
    setTimeout(function () {
      document.addEventListener('mousedown', outside);
    }, 0);
    function outside(e) {
      if (node.contains(e.target) || anchor.contains(e.target)) return;
      UI.closeDropdown();
    }
    UI._ddClose = function () { document.removeEventListener('mousedown', outside); };
    return node;
  };

  UI.closeDropdown = function () {
    if (UI._dd) { UI._dd.remove(); UI._dd = null; if (UI._ddClose) { UI._ddClose(); UI._ddClose = null; } }
  };

  /* ---------------- 术语悬浮解释 ---------------- */
  var tipEl = null;
  function showTip(target) {
    var word = target.getAttribute('data-term');
    var title = TA.TERMS[word] ? (TA.TERMS[word] === word ? word : word) : word;
    var desc = TA.TERMS[word] || '';
    var root = TA.$('#tipRoot');
    tipEl = TA.h('<div class="tip"><div class="tip-t">' + TA.esc(title) + '</div><div class="tip-d">' + TA.esc(desc) + '</div></div>');
    root.appendChild(tipEl);
    var r = target.getBoundingClientRect();
    var w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    var left = r.left + r.width / 2 - w / 2;
    var top = r.bottom + 8;
    if (top + h > global.innerHeight - 8) top = r.top - h - 8;
    tipEl.style.left = TA.clamp(left, 8, global.innerWidth - w - 8) + 'px';
    tipEl.style.top = top + 'px';
  }
  function hideTip() {
    if (tipEl) { tipEl.remove(); tipEl = null; }
  }

  document.addEventListener('mouseover', function (e) {
    var t = e.target.closest && e.target.closest('[data-term]');
    if (t) { if (!tipEl || tipEl._for !== t) { hideTip(); showTip(t); tipEl && (tipEl._for = t); } }
    else if (tipEl) hideTip();
  });
  document.addEventListener('scroll', hideTip, true);

  /* ---------------- 按钮 loading ---------------- */
  UI.busy = function (btn, on) {
    if (typeof btn === 'string') btn = TA.$(btn);
    if (!btn) return;
    btn.classList.toggle('loading', !!on);
  };

  /* ---------------- 空状态 ---------------- */
  UI.empty = function (opt) {
    opt = opt || {};
    return '<div class="empty">' +
      '<div class="e-icon">' + TA.icon(opt.icon || 'inbox', 'lg') + '</div>' +
      '<div class="e-title">' + TA.esc(opt.title || '暂无数据') + '</div>' +
      '<div class="e-desc">' + (opt.desc || '') + '</div>' +
      (opt.action ? opt.action : '') +
      '</div>';
  };

  /* ---------------- AI / 接口待接入占位 ---------------- */
  UI.pending = function (opt) {
    opt = opt || {};
    return '<div class="pending-slot">' +
      '<div class="ps-icon">' + TA.icon(opt.icon || 'sparkles', 'lg') + '</div>' +
      '<div class="ps-title">' + TA.esc(opt.title || 'AI 能力待接入') + '</div>' +
      '<div class="ps-desc">' + (opt.desc || '该能力依赖大模型服务，当前版本仅完成前端交互与页面骨架，接口留空。') + '</div>' +
      (opt.action || '') +
      '</div>';
  };

  /* ---------------- 数字滚动动画 ---------------- */
  UI.countUp = function (el, to, opt) {
    opt = opt || {};
    var dur = opt.duration || 600, d = opt.digits === undefined ? 2 : opt.digits;
    var from = parseFloat(String(el.textContent).replace(/[^\d.-]/g, '')) || 0;
    var start = performance.now();
    function step(now) {
      var p = Math.min(1, (now - start) / dur);
      var eased = 1 - Math.pow(1 - p, 3);
      el.textContent = (from + (to - from) * eased).toFixed(d);
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  };

})(window);
