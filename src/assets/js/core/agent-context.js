/* Composer drafts and market navigation. Selection never grants execution rights. */
(function (global) {
  'use strict';
  var TA = global.TA;
  var SAFE_RETURN = /^\/agent(?:\?(?:run|strategy|draft)=[a-zA-Z0-9_.%~-]{1,240})?$/;
  var ID = /^[a-z][a-z0-9-]{0,63}$/;

  function pathFor(params) {
    params = params || {};
    if (typeof params.run === 'string' && params.run.length <= 120) return '/agent?run=' + encodeURIComponent(params.run);
    if (typeof params.draft === 'string' && params.draft.length <= 120) return '/agent?draft=' + encodeURIComponent(params.draft);
    if (typeof params.strategy === 'string' && params.strategy.length <= 120) return '/agent?strategy=' + encodeURIComponent(params.strategy);
    return '/agent';
  }
  function drafts() {
    var values = TA.store.get('agentComposerDrafts', []);
    return Array.isArray(values) ? values.filter(function (item) {
      return item && typeof item.path === 'string' && SAFE_RETURN.test(item.path) && typeof item.text === 'string';
    }) : [];
  }
  function saveAt(path, text) {
    if (!SAFE_RETURN.test(path) || typeof text !== 'string') return;
    TA.store.set('agentComposerDrafts', [{ path: path, text: text.slice(0, 1000) }].concat(
      drafts().filter(function (item) { return item.path !== path; })
    ).slice(0, 20));
  }
  function context() {
    var value = TA.store.get('agentMarketContext', null);
    return value && typeof value.path === 'string' && SAFE_RETURN.test(value.path) ? value : { path: '/agent' };
  }

  TA.agentContext = {
    path: pathFor,
    readDraft: function (params, fallback) {
      var path = pathFor(params);
      var item = drafts().filter(function (entry) { return entry.path === path; })[0];
      return item ? item.text.slice(0, 1000) : (fallback || '');
    },
    saveDraft: function (params, text) { saveAt(pathFor(params), text); },
    remember: function (params, executor, hasConversation) {
      TA.store.set('agentMarketContext', {
        path: pathFor(params), executorType: executor.type, executorId: executor.id,
        hasConversation: !!hasConversation
      });
    },
    returnPath: function () { return context().path; },
    open: function (kind) {
      var tab = ['teams', 'agents', 'skills', 'mcp', 'tools'].indexOf(kind) >= 0 ? kind : 'teams';
      TA.router.go('/agent/market?tab=' + tab);
    },
    takeSelection: function (params) {
      var value = TA.store.get('agentMarketSelection', null);
      if (!value || value.path !== pathFor(params)) return null;
      TA.store.set('agentMarketSelection', null);
      if ((value.type !== 'agent' && value.type !== 'team') || typeof value.id !== 'string' || !ID.test(value.id)
          || typeof value.name !== 'string' || typeof value.version !== 'string') return null;
      return { type: value.type, id: value.id, name: value.name.slice(0, 80), version: value.version.slice(0, 80) };
    },
    useEntry: function (entry) {
      if (!entry || entry.status !== 'available' || entry.available !== true || entry.selectable !== true || (entry.kind !== 'agents' && entry.kind !== 'teams')
          || typeof entry.id !== 'string' || !ID.test(entry.id) || typeof entry.name !== 'string'
          || typeof entry.version !== 'string') return Promise.resolve(false);
      var previous = context(), type = entry.kind === 'agents' ? 'agent' : 'team';
      var changed = previous.hasConversation && (previous.executorType !== type || previous.executorId !== entry.id);
      var confirmation = changed ? TA.ui.confirm({
        title: '在新对话中使用？',
        message: '切换执行者会新建对话。原对话保留，未发送内容会带到新对话；此操作不会调用模型。',
        okText: '新建并带回草稿'
      }) : Promise.resolve(true);
      return confirmation.then(function (ok) {
        if (!ok) return false;
        var target = changed ? '/agent' : previous.path;
        if (changed) {
          var oldDraft = drafts().filter(function (item) { return item.path === previous.path; })[0];
          saveAt(target, oldDraft ? oldDraft.text : '');
        }
        TA.store.set('agentMarketSelection', {
          path: target, type: type, id: entry.id, name: entry.name.slice(0, 80), version: entry.version.slice(0, 80)
        });
        TA.router.go(target);
        return true;
      });
    }
  };
})(window);
