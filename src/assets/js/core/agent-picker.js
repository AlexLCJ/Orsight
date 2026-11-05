/* Inline capability selection. Browsing never runs a model or changes the route. */
(function (global) {
  'use strict';
  var TA = global.TA;
  var CATEGORIES = [['teams', '专家团', 'users'], ['agents', 'Agent', 'bot'], ['skills', 'Skills', 'book'],
    ['mcp', 'MCP', 'server'], ['tools', '工具', 'tool']];
  var LABELS = { available: '可选', unadapted: '待接入', unconfigured: '未配置', disabled: '已停用',
    incompatible: '不兼容', error: '未连接', in_team: '随专家团运行', pending_review: '待审核' };
  function valid(entry) {
    return entry && typeof entry.id === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(entry.id) && typeof entry.name === 'string';
  }
  function canPick(kind, entry) {
    if (kind === 'skills') return entry.status === 'available' && entry.enabled !== false &&
      (entry.executor === 'method' || entry.executor === 'neodata');
    if (kind === 'tools') return entry.toggleable === true && (entry.status === 'available' || entry.status === 'disabled');
    return (kind === 'teams' || kind === 'agents') && entry.available === true && entry.selectable === true && entry.status === 'available';
  }
  function composerEntry(kind, entry) {
    if (kind === 'teams') return entry.runMode !== 'team_context' && entry.status !== 'in_team';
    if (kind === 'agents') return entry.status !== 'in_team' && !(entry.source && entry.source.id === 'tradingagents');
    return true;
  }
  TA.agentPicker = { create: function (options) {
    var menu = options.menu, trigger = options.trigger, expanded = '', cache = {}, pending = '', actionError = '';
    function current() { return options.getState() || {}; }
    function allowed(kind, entry) {
      var executor = current().executor;
      return canPick(kind, entry) && (kind !== 'skills' || (executor && executor.type === 'agent' && executor.id === 'default-assistant'));
    }
    function checked(kind, entry) {
      var state = current();
      if (kind === 'skills') return (state.skills || []).some(function (skill) { return skill.id === entry.id; });
      if (kind === 'tools') return entry.enabled === true;
      return state.executor && state.executor.id === entry.id && state.executor.type === (kind === 'teams' ? 'team' : 'agent');
    }
    function isCompact() {
      if (global.matchMedia) return global.matchMedia('(max-width: 720px)').matches;
      return (global.innerWidth || 1440) <= 720;
    }
    function categoryLabel(kind) {
      var item = CATEGORIES.filter(function (entry) { return entry[0] === kind; })[0];
      return item ? item[1] : kind;
    }
    function positionSubmenu() {
      var submenu = menu.querySelector && menu.querySelector('.ag-picker-submenu');
      if (!submenu) return;
      if (menu.classList) {
        menu.classList.add('ag-picker-expanded');
        menu.classList.remove('ag-picker-flip');
      }
      if (isCompact() || !menu.getBoundingClientRect || !submenu.getBoundingClientRect) return;
      var category = menu.querySelector('.ag-picker-category[data-picker-kind="' + expanded + '"]');
      if (!category || !category.getBoundingClientRect) return;
      var menuRect = menu.getBoundingClientRect();
      var rowRect = category.getBoundingClientRect();
      var top = Math.max(0, rowRect.top - menuRect.top - 8);
      submenu.style.top = top + 'px';
      var rect = submenu.getBoundingClientRect();
      var viewportWidth = global.innerWidth || 1440;
      var viewportHeight = global.innerHeight || 900;
      if (rect.right > viewportWidth - 12 && menu.classList) menu.classList.add('ag-picker-flip');
      if (rect.bottom > viewportHeight - 12) submenu.style.top = Math.max(0, top - (rect.bottom - viewportHeight + 12)) + 'px';
    }
    function focusFirstEntry() {
      if (!menu.querySelector) return;
      var first = menu.querySelector('.ag-picker-options [data-picker-entry]:not([disabled])');
      if (first) { first.focus(); return; }
      var back = isCompact() && menu.querySelector('.ag-picker-back');
      if (back) { back.focus(); return; }
      var category = menu.querySelector('[data-picker-kind="' + expanded + '"]');
      if (category) category.focus();
    }
    function entriesHtml(kind) {
      var data = cache[kind];
      if (!data || data.loading) return '<div class="ag-picker-state" role="status">正在加载…</div>';
      if (data.error) return '<div class="ag-picker-state" role="status">暂时无法读取能力<button type="button" data-picker-retry>重试</button></div>';
      if (!data.items.length) return '<div class="ag-picker-state">暂无可选项目</div>';
      return data.items.map(function (entry) {
        var enabled = allowed(kind, entry), on = checked(kind, entry);
        var secondary = enabled ? (kind === 'skills' ? (on ? '本条使用' : '本条不使用') : kind === 'tools' ? (on ? '已启用' : '已停用') : on ? '当前选择' : '')
          : (kind === 'skills' && canPick(kind, entry) ? '仅普通问答可用' : LABELS[entry.status] || '暂不可用');
        return '<button type="button" class="ag-picker-entry' + (on ? ' selected' : '') + '" data-picker-entry="' + TA.esc(entry.id) +
          '" data-picker-owner="' + kind + '" aria-pressed="' + (on ? 'true' : 'false') + '"' + (!enabled || pending ? ' disabled' : '') +
          ' title="' + TA.esc((kind === 'teams' || kind === 'agents') && enabled ? entry.name : entry.statusReason || entry.summary || entry.name) + '"><span class="ag-picker-entry-copy"><b>' + TA.esc(entry.name) +
          '</b>' + (secondary ? '<small>' + secondary + '</small>' : '') + '</span><span class="ag-picker-check" aria-hidden="true">' +
          (on ? TA.icon('check', 'sm') : '') + '</span></button>';
      }).join('');
    }
    function render() {
      if (!options.isActive()) return;
      var active = global.document && menu.contains && menu.contains(global.document.activeElement) ? global.document.activeElement : null;
      var focusedKind = active && active.getAttribute('data-picker-kind');
      var focusedEntry = active && active.getAttribute('data-picker-entry');
      var state = current();
      var openItem = CATEGORIES.filter(function (item) { return item[0] === expanded; })[0];
      var context = state.followRun ? '<div class="ag-picker-context">引用报告 · ' + TA.esc(state.followRun.label) +
        '<button type="button" data-clear-followup aria-label="取消引用报告">' + TA.icon('x', 'sm') + '</button></div>' : '';
      var main = '<div class="ag-picker-main"><div class="ag-picker-heading">添加到对话</div>' + context +
        CATEGORIES.map(function (item) {
          var open = expanded === item[0];
          return '<button type="button" class="ag-picker-category' + (open ? ' active' : '') + '" data-picker-kind="' + item[0] +
            '" aria-expanded="' + open + '" aria-controls="agPicker-' + item[0] + '">' + TA.icon(item[2], 'sm') +
            '<span>' + item[1] + '</span>' + TA.icon('chevronRight', 'sm') + '</button>';
        }).join('') + (actionError ? '<div class="ag-picker-state" role="alert">' + actionError + '</div>' : '') + '</div>';
      var submenu = '';
      if (openItem) {
        var data = cache[openItem[0]];
        var count = data && data.items ? data.items.length : '';
        submenu = '<div class="ag-picker-submenu" role="dialog" aria-label="' + TA.esc(openItem[1]) + '">' +
          '<div class="ag-picker-subhead"><button type="button" class="ag-picker-back" data-picker-back aria-label="返回能力分类">' +
          TA.icon('chevronLeft', 'sm') + '</button><b>' + TA.esc(openItem[1]) + '</b>' +
          (state.executor && state.executor.type === 'team' ? '<button type="button" class="ag-picker-reset" data-picker-reset>普通问答</button>'
            : (count !== '' ? '<small>' + count + ' 项</small>' : '')) + '</div>' +
          '<div class="ag-picker-options" id="agPicker-' + openItem[0] + '" role="group" aria-label="' + TA.esc(openItem[1]) + '">' +
          entriesHtml(openItem[0]) + '</div></div>';
      }
      menu.innerHTML = main + submenu;
      if (menu.classList && !openItem) menu.classList.remove('ag-picker-expanded');
      positionSubmenu();
      var selector = focusedKind ? '[data-picker-kind="' + focusedKind + '"]' : focusedEntry ? '[data-picker-entry="' + focusedEntry + '"]:not([disabled])' : '';
      var restored = selector && menu.querySelector && menu.querySelector(selector);
      if (restored) restored.focus();
      else if (expanded && menu.querySelector) {
        var currentCategory = isCompact() ? menu.querySelector('.ag-picker-back') :
          menu.querySelector('[data-picker-kind="' + expanded + '"]');
        if (currentCategory) currentCategory.focus();
      }
    }
    function load(kind, force) {
      if (!force && cache[kind]) { render(); return; }
      var request = cache[kind] = { loading: true };
      render();
      TA.services.call('market.catalog.list', { kind: kind }).then(function (data) {
        if (!options.isActive() || cache[kind] !== request) return;
        if (!data || !Array.isArray(data.items)) throw new Error('Invalid catalog');
        cache[kind] = { items: data.items.filter(function (entry) { return valid(entry) && composerEntry(kind, entry); }).slice(0, 100) }; render();
        if (expanded === kind) focusFirstEntry();
      }).catch(function () {
        if (!options.isActive() || cache[kind] !== request) return;
        cache[kind] = { error: true }; render();
      });
    }
    function expand(kind) {
      if (!CATEGORIES.some(function (item) { return item[0] === kind; })) return;
      expanded = expanded === kind ? '' : kind;
      actionError = ''; render();
      if (expanded) load(expanded);
    }
    function close(focus) {
      expanded = '';
      menu.hidden = true; trigger.setAttribute('aria-expanded', 'false');
      if (menu.classList) menu.classList.remove('ag-picker-expanded', 'ag-picker-flip');
      if (options.onClose) options.onClose();
      if (focus) trigger.focus();
    }
    function retain(event) { if (event && event.stopPropagation) event.stopPropagation(); }
    TA.on(menu, 'click', '[data-picker-kind]', function (event, button) { retain(event); expand(button.getAttribute('data-picker-kind')); });
    TA.on(menu, 'click', '[data-picker-back]', function (event) { retain(event); var previous = expanded; expanded = ''; render(); var category = menu.querySelector && menu.querySelector('[data-picker-kind="' + previous + '"]'); if (category) category.focus(); });
    TA.on(menu, 'click', '[data-picker-retry]', function (event) { retain(event); if (expanded) load(expanded, true); });
    TA.on(menu, 'click', '[data-picker-reset]', function (event) {
      retain(event);
      if (pending || !options.isActive()) return;
      Promise.resolve(options.onPick('agents', { id: 'default-assistant', name: '投研智能助手' })).then(function (result) {
        if (options.isActive() && result && result.close) close();
      }).catch(function () { actionError = '切换未完成，请重试。'; render(); });
    });
    TA.on(menu, 'click', '[data-picker-entry]', function (event, button) {
      retain(event);
      var kind = button.getAttribute('data-picker-owner'), id = button.getAttribute('data-picker-entry');
      var entry = cache[kind] && cache[kind].items && cache[kind].items.filter(function (item) { return item.id === id; })[0];
      if (!options.isActive() || pending || !entry || !allowed(kind, entry)) return;
      pending = id; actionError = ''; render();
      Promise.resolve().then(function () { return options.onPick(kind, entry); }).then(function (result) {
        if (!options.isActive()) return;
        if (result && result.close) close();
        else if (result && result.reload) load(kind, true);
      }).catch(function () { actionError = '设置未完成，请重试。'; }).finally(function () {
        pending = ''; render();
        if (!menu.hidden && menu.querySelector) {
          var button = menu.querySelector('[data-picker-entry="' + id + '"]'); if (button) button.focus();
        }
      });
    });
    menu.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
      var inSubmenu = event.target && event.target.closest && event.target.closest('.ag-picker-submenu');
      if (event.key === 'ArrowLeft' && expanded) {
        event.preventDefault();
        var openedKind = expanded;
        expanded = ''; render();
        var category = menu.querySelector && menu.querySelector('[data-picker-kind="' +
          (event.target && event.target.getAttribute('data-picker-kind') || openedKind) + '"]');
        if (!category && menu.querySelector) category = menu.querySelector('.ag-picker-category');
        if (category) category.focus();
        return;
      }
      if (event.key === 'ArrowRight' && event.target && event.target.getAttribute('data-picker-kind')) {
        event.preventDefault(); var kind = event.target.getAttribute('data-picker-kind');
        if (expanded !== kind) expand(kind);
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      var scope = inSubmenu || (expanded && event.target && event.target.getAttribute('data-picker-entry'))
        ? menu.querySelector('.ag-picker-submenu') : menu.querySelector('.ag-picker-main');
      var buttons = Array.prototype.slice.call(scope ? scope.querySelectorAll('button:not([disabled])') : []);
      var index = buttons.indexOf(event.target), direction = event.key === 'ArrowDown' ? 1 : -1;
      if (buttons.length) buttons[(index + direction + buttons.length) % buttons.length].focus();
    });
    return { render: render, close: close, invalidate: function (kind) {
      delete cache[kind];
      if (expanded === kind && !menu.hidden) load(kind);
    }, open: function (kind) {
      if (!options.isActive()) return;
      menu.hidden = false; trigger.setAttribute('aria-expanded', 'true');
      expanded = kind && CATEGORIES.some(function (item) { return item[0] === kind; }) ? kind : '';
      render(); if (expanded) load(expanded);
      var first = isCompact() && expanded && menu.querySelector ? menu.querySelector('.ag-picker-back') :
        (menu.querySelector && menu.querySelector('[data-picker-kind="' + (expanded || 'teams') + '"]'));
      if (first) first.focus();
    } };
  } };
})(window);
