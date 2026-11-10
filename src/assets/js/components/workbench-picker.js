/* Searchable, keyboard-operated workbench pickers. Popups live above split-pane clipping. */
(function (global) {
  'use strict';
  var TA = global.TA; TA.components = TA.components || {};
  TA.components.workbenchPicker = function (trigger, options) {
    var menu = document.createElement('div');
    menu.id = options.id; menu.className = 'wb-picker-menu ' + (options.className || ''); menu.hidden = true;
    menu.innerHTML = '<div class="wb-picker-heading"><span>' + TA.esc(options.title) + '</span><span data-picker-count></span></div>' +
      '<div class="wb-picker-search"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4 4"/></svg>' +
      '<input type="search" autocomplete="off" spellcheck="false" aria-label="' + TA.esc(options.searchLabel) + '" placeholder="' + TA.esc(options.searchLabel) + '" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="' + options.id + 'List"></div>' +
      '<div class="wb-picker-options" id="' + options.id + 'List" role="listbox" aria-label="' + TA.esc(options.title) + '"></div>';
    document.body.appendChild(menu);
    var input = menu.querySelector('input'), list = menu.querySelector('[role=listbox]');
    var items = [], selected = '', active = -1, filtered = [], opened = false;
    trigger.setAttribute('aria-haspopup', 'listbox'); trigger.setAttribute('aria-expanded', 'false'); trigger.setAttribute('aria-controls', list.id);
    function position() {
      if (!opened) return;
      var rect = trigger.getBoundingClientRect();
      var width = Math.min(options.width || 400, innerWidth - 24);
      if (options.matchWidth) width = Math.max(Math.min(rect.width, innerWidth - 24), width);
      menu.style.width = width + 'px';
      menu.style.left = Math.max(12, Math.min(innerWidth - width - 12, options.alignEnd ? rect.right - width : rect.left)) + 'px';
      var below = innerHeight - rect.bottom - 18, above = rect.top - 18;
      var useAbove = below < 220 && above > below;
      menu.style.maxHeight = Math.max(150, Math.min(440, (useAbove ? above : below))) + 'px';
      menu.style.top = useAbove ? 'auto' : (rect.bottom + 8) + 'px';
      menu.style.bottom = useAbove ? (innerHeight - rect.top + 8) + 'px' : 'auto';
    }
    function highlight(scroll) {
      var nodes = list.querySelectorAll('[role=option]');
      Array.prototype.forEach.call(nodes, function (node, i) { node.classList.toggle('is-active', i === active); });
      if (nodes[active]) {
        input.setAttribute('aria-activedescendant', nodes[active].id);
        if (scroll) nodes[active].scrollIntoView({ block: 'nearest' });
      } else input.removeAttribute('aria-activedescendant');
    }
    function render() {
      var query = input.value.trim().toLowerCase().replace(/[.\/]/g, '-');
      filtered = items.filter(function (item) { return !query || String(item.search || item.label || '').toLowerCase().replace(/[.\/]/g, '-').indexOf(query) >= 0; });
      list.innerHTML = filtered.map(function (item, i) {
        return '<button type="button" role="option" tabindex="-1" id="' + options.id + 'Option' + i + '" class="wb-picker-option' + (item.id === selected ? ' selected' : '') + '" aria-selected="' + (item.id === selected) + '" data-picker-id="' + TA.esc(item.id) + '"' +
          (options.optionAttribute ? ' ' + options.optionAttribute + '="' + TA.esc(item.id) + '"' : '') + '>' + options.renderOption(item) + '</button>';
      }).join('') || '<div class="wb-picker-empty">' + (query ? '没有匹配的记录' : '暂无记录') + '</div>';
      var index = filtered.findIndex(function (item) { return item.id === selected; });
      active = index >= 0 ? index : filtered.length ? 0 : -1;
      menu.querySelector('[data-picker-count]').textContent = items.length + (options.unit || ' 项');
      highlight(false);
    }
    function close(focus) {
      opened = false; menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); input.setAttribute('aria-expanded', 'false');
      if (focus && trigger.isConnected) trigger.focus({ preventScroll: true });
    }
    function open() {
      if (trigger.disabled || !items.length) return;
      if (global.__wbOpenPicker && global.__wbOpenPicker !== api) global.__wbOpenPicker.close();
      global.__wbOpenPicker = api;
      input.value = ''; render(); opened = true; menu.hidden = false;
      trigger.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-expanded', 'true');
      position(); input.focus({ preventScroll: true }); highlight(true);
    }
    function choose(id) {
      close(true);
      if (options.onSelect) options.onSelect(id);
    }
    function triggerClick() { if (opened) close(); else open(); }
    function triggerKey(e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(); }
    }
    function menuKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); if (!filtered.length) return;
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + filtered.length) % filtered.length; highlight(true);
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault(); active = e.key === 'Home' ? 0 : filtered.length - 1; highlight(true);
      } else if (e.key === 'Enter' && filtered[active]) { e.preventDefault(); choose(filtered[active].id); }
      else if (e.key === 'Tab') close(false);
    }
    function outside(e) { if (opened && !menu.contains(e.target) && !trigger.contains(e.target)) close(false); }
    function scrolling(e) { if (opened && !menu.contains(e.target)) position(); }
    trigger.addEventListener('click', triggerClick); trigger.addEventListener('keydown', triggerKey);
    menu.addEventListener('keydown', menuKey);
    menu.addEventListener('click', function (e) { var row = e.target.closest('[data-picker-id]'); if (row) choose(row.getAttribute('data-picker-id')); });
    input.addEventListener('input', function () { render(); position(); });
    document.addEventListener('pointerdown', outside, true); document.addEventListener('focusin', outside, true);
    global.addEventListener('resize', position); document.addEventListener('scroll', scrolling, true);
    var api = {
      update: function (values, value) {
        items = values || []; selected = value || ''; trigger.disabled = !items.length;
        render(); options.renderTrigger(trigger, items.find(function (item) { return item.id === selected; }) || null, items);
        if (opened) position();
      },
      open: open, close: close,
      destroy: function () {
        close(); menu.remove(); trigger.removeEventListener('click', triggerClick); trigger.removeEventListener('keydown', triggerKey);
        document.removeEventListener('pointerdown', outside, true); document.removeEventListener('focusin', outside, true);
        global.removeEventListener('resize', position); document.removeEventListener('scroll', scrolling, true);
        if (global.__wbOpenPicker === api) global.__wbOpenPicker = null;
      }
    };
    return api;
  };
})(window);
