/* Read-only capability discovery; all execution remains behind the server gateway. */
(function (global) {
  'use strict';
  var TA = global.TA;
  var P = TA.pages = TA.pages || {};
  var TABS = [
    { id: 'teams', name: '团队', icon: 'users', help: '按流程协作的研究团队。' },
    { id: 'agents', name: 'Agent', icon: 'bot', help: '默认助手固定展示；研究成员与专家团共用同一角色定义。' },
    { id: 'skills', name: 'Skills', icon: 'book', help: '研究方法与数据来源，不是额外模型。内置方法默认启用；也可以导入 Skill 包，检查并确认后启用。' },
    { id: 'mcp', name: 'MCP', icon: 'server', help: '外部服务连接器。未接入时不建立连接，也不读取真实邮箱。' },
    { id: 'tools', name: '工具', icon: 'tool', help: '可审查的查询、计算与业务动作。标为“可使用”的工具已接入默认助手，其余仍待接入。' }
  ];
  var STATES = { unadapted: '待接入', unconfigured: '未配置', available: '可使用', pending_review: '待审核', disabled: '已停用', incompatible: '不兼容', error: '服务未连接', in_team: '随专家团运行' };
  var MODES = { data: '对话中自动先查数据', standalone: '可独立使用', team_context: '需要团队上下文', workflow: '按四团队流程协作', method: '绑定后续研究的方法', connector: '需单独授权的连接器', tool: '受限业务工具' };
  var ENTRY_ID = /^[a-z][a-z0-9-]{0,63}$/;

  function tabOf(kind) { return TABS.filter(function (tab) { return tab.id === kind; })[0]; }
  function text(value) { return typeof value === 'string' ? value : ''; }
  function strings(values) { return Array.isArray(values) ? values.filter(function (value) { return typeof value === 'string'; }) : []; }
  function validEntry(entry, kind) {
    return entry && entry.kind === kind && typeof entry.id === 'string' && ENTRY_ID.test(entry.id) &&
      typeof entry.name === 'string' && typeof entry.summary === 'string' && typeof entry.version === 'string' &&
      Object.prototype.hasOwnProperty.call(STATES, entry.status) && typeof entry.statusReason === 'string';
  }
  function listPath(kind, query, status, scope) {
    return '/agent/market?tab=' + encodeURIComponent(kind) + (query ? '&query=' + encodeURIComponent(query) : '') +
      (status ? '&status=' + encodeURIComponent(status) : '') + (scope === 'teams' ? '&scope=teams' : '');
  }
  function detailPath(kind, id) { return '/agent/market/' + encodeURIComponent(kind) + '/' + encodeURIComponent(id); }
  function statusHtml(entry) {
    return '<span class="am-status am-status-' + entry.status + '"><i aria-hidden="true"></i>' + TA.esc(STATES[entry.status]) + '</span>';
  }
  function runLabel(entry) {
    return entry.runMode === 'standalone' && entry.status === 'unadapted' ? '可独立分析 · 待接入' : (MODES[entry.runMode] || '运行方式待核验');
  }
  function cardHtml(entry, suffix) { return TA.agentDesign.card(entry, { suffix: suffix }); }
  function collectionsHtml() {
    return '<div class="am-collections" aria-label="按用途浏览">' + [
      ['股票研究', '四组协作，形成完整研究判断', 'teams', 'gitBranch', 'research'],
      ['研究方法', '财报解读与可比公司分析', 'skills', 'book', 'methods'],
      ['数据与工具', '行情、公司财务与公告资料', 'tools', 'barChart', 'data']
    ].map(function(item) {
      return '<a class="am-collection am-collection-' + item[4] + '" href="#' + listPath(item[2], '', '') + '"><div><small>ORSIGHT COLLECTION</small><h2>' + item[0] + '</h2><p>' + item[1] + '</p></div><span class="am-collection-art">' + TA.icon(item[3], 'lg') + '<i></i><i></i></span>' + TA.icon('arrowRight', 'sm') + '</a>';
    }).join('') + '</div>';
  }
  function directoryHeading(state) {
    if (state.kind !== 'teams' && state.kind !== 'agents') return '';
    return '<div class="am-directory-heading"><nav aria-label="Agent 类型">' + [
      ['全部', listPath('teams', '', ''), state.kind === 'teams' && state.scope !== 'teams'],
      ['Agent', listPath('agents', '', ''), state.kind === 'agents'],
      ['团队', listPath('teams', '', '', 'teams'), state.scope === 'teams']
    ].map(function(item) { return '<a href="#' + item[1] + '"' + (item[2] ? ' aria-current="page"' : '') + '>' + item[0] + '</a>'; }).join('') + '</nav><span>按职责选择 Agent 或团队</span></div>';
  }
  function listHtml(values) {
    var items = strings(values);
    return items.length ? '<ul>' + items.map(function (value) { return '<li>' + TA.esc(value) + '</li>'; }).join('') + '</ul>' : '<p>尚未登记。</p>';
  }
  function sectionHtml(title, values) { return '<section class="am-detail-section"><h2>' + title + '</h2>' + listHtml(values) + '</section>'; }
  function relationshipsHtml(entry) {
    var teams = Array.isArray(entry.teams) ? entry.teams.filter(function (team) { return validEntry(team, 'teams'); }) : [];
    var members = Array.isArray(entry.members) ? entry.members.filter(function (member) { return validEntry(member, 'agents'); }) : [];
    var html = '';
    if (teams.length) html += '<section class="am-detail-section"><h2>' + (entry.kind === 'agents' ? '所属团队' : '协作流程') +
      '</h2><div class="am-flow">' + teams.map(function (team) {
        return '<a href="#' + detailPath('teams', team.id) + '"><b>' + TA.esc(team.name) + '</b><small>' +
          (team.memberIds || []).length + ' 位成员</small>' + TA.icon('chevronRight', 'sm') + '</a>';
      }).join('') + '</div></section>';
    if (members.length) html += '<section class="am-detail-section"><h2>团队成员 <span>' + members.length +
      ' 位 · 复用 Agent 目录</span></h2><div class="am-members">' + members.map(function (member) {
        return '<a href="#' + detailPath('agents', member.id) + '?fromTeam=' + encodeURIComponent(entry.id) + '">' +
          TA.icon(text(member.icon), 'sm') + '<span><b>' + TA.esc(member.name) + '</b><small>' + TA.esc(member.summary) +
          '</small></span>' + TA.icon('chevronRight', 'sm') + '</a>';
      }).join('') + '</div></section>';
    return html;
  }
  function sourceHtml(entry) {
    var source = entry.source || {}, url = text(source.url);
    if (!/^https:\/\/[^\s<>"']+$/i.test(url)) url = '';
    var version = text(source.version), path = text(entry.sourcePath);
    if (url && /^[a-f0-9]{40}$/.test(version) && path) {
      url += '/blob/' + version + '/' + path.split('/').map(encodeURIComponent).join('/');
    }
    return '<section class="am-detail-section"><h2>来源与版本</h2>' +
      (url ? '<a class="am-source-link" href="' + TA.esc(url) + '" target="_blank" rel="noopener noreferrer">' + TA.esc(text(source.name)) +
        TA.icon('externalLink', 'sm') + '</a>' : '<p>' + TA.esc(text(source.name)) + '</p>') +
      '<p class="am-source-version">' + TA.esc(version) + '</p><p>' + TA.esc(text(source.license)) + '</p><p>' +
      TA.esc(text(source.note)) + '</p></section>';
  }
  function switchHtml(entry) {
    return '<label class="switch am-switch"><input type="checkbox" data-entry-toggle' + (entry.enabled ? ' checked' : '') +
      '><span class="track"></span><span class="sw-label">' + (entry.enabled ? '已启用' : '已停用') + '</span></label>';
  }
  function credentialHtml(state) {
    var info = state || {};
    var label = info.hasToken ? (info.expired ? '已保存的凭证已过期（' + TA.esc(text(info.keyHint)) + '）' : '已保存凭证 ' + TA.esc(text(info.keyHint))) : '尚未填写凭证';
    return '<section class="am-detail-section am-credential"><h2>NeoData 凭证</h2><p id="amCredState">' + label +
      (info.expiresAt && !info.expired ? '，有效至 ' + TA.esc(new Date(info.expiresAt).toLocaleString('zh-CN', { hour12: false })) : '') + '</p>' +
      '<label class="am-credential-field"><span>粘贴凭证</span><input id="amCredToken" type="password" maxlength="4096" autocomplete="off" spellcheck="false" placeholder="NeoData 服务凭证（12 小时有效）"></label>' +
      '<p class="am-credential-error" id="amCredError" role="alert" hidden></p><div class="am-credential-actions">' +
      '<button type="button" class="am-secondary" data-cred-save>保存凭证</button>' + (info.hasToken ? '<button type="button" class="am-text-button" data-cred-clear>清除</button>' : '') +
      '</div></section>';
  }
  function importHtml(entry) {
    var r = entry.importRecord;
    if (!r || typeof r !== 'object') return '';
    var list = function (title, values) {
      var items = strings(values);
      return items.length ? '<h3>' + title + '（' + items.length + '）</h3><ul>' + items.slice(0, 30).map(function (v) {
        return '<li>' + TA.esc(v) + '</li>'; }).join('') + '</ul>' : '';
    };
    return '<section class="am-detail-section am-import-review"><h2>导入检查结果</h2><p>文件 ' + TA.esc(text(r.filename)) +
      ' · 导入于 ' + TA.esc(r.importedAt ? new Date(r.importedAt).toLocaleString('zh-CN', { hour12: false }) : '—') + '</p>' +
      '<p class="am-source-version">SHA-256 ' + TA.esc(text(r.sha256)) + '</p>' +
      (strings(r.warnings).length ? '<div class="am-import-warn">' + TA.icon('alert', 'sm') + '<ul>' + strings(r.warnings).map(function (w) {
        return '<li>' + TA.esc(w) + '</li>'; }).join('') + '</ul></div>' : '<p>未发现需要特别注意的内容。</p>') +
      list('已保存的文本文件', r.storedFiles) + list('未保存的脚本或可执行文件', r.skippedScripts) + list('已忽略的其他文件', r.ignoredFiles) +
      (strings(r.triggers).length ? '<p>自动选用关键词：' + TA.esc(strings(r.triggers).join('、')) + '</p>' : '<p>没有声明关键词，只能在输入框上方手动选用。</p>') +
      '<div class="am-credential-actions">' + (r.status === 'approved' ? '' : '<button type="button" class="am-secondary" data-approve-import>确认启用</button>') +
      '<button type="button" class="am-text-button" data-delete-import>删除此 Skill</button></div>' +
      '<small>启用后只把 SKILL.md 的文字作为研究方法交给模型；包内脚本不保存、不执行，也不授予联网或文件权限。</small></section>';
  }
  function importPanelHtml() {
    return '<section class="am-import"><div><b>' + TA.icon('upload', 'sm') + '导入 Skill 包</b><p>ZIP · 不超过 1 MB · 包含 SKILL.md</p></div>' +
      '<label class="am-secondary am-import-button"><input type="file" accept=".zip,application/zip" id="amImportFile" hidden>选择文件</label>' +
      '<p class="am-credential-error" id="amImportError" role="alert" hidden></p></section>';
  }
  function actionHtml(entry) {
    var usable = entry.available === true && entry.selectable === true && (entry.kind === 'agents' || entry.kind === 'teams');
    var action = usable ? '<button type="button" class="am-primary" data-use-entry>在对话中使用</button>' :
      '<button type="button" class="am-primary" disabled>' + (entry.status === 'disabled' ? '已停用，打开开关后可使用' : '尚未就绪，暂不可使用') + '</button>';
    if (entry.toggleable) action = switchHtml(entry) + ((entry.kind === 'agents' || entry.kind === 'teams') && entry.runMode !== 'team_context' &&
      entry.status !== 'in_team' && entry.status !== 'disabled' ? action : '');
    if (entry.status === 'unconfigured' && (entry.id === 'default-assistant' || entry.id === 'full-research')) {
      action = (entry.toggleable ? switchHtml(entry) : '') + '<a href="#/agent/config" class="am-primary">配置模型 API</a>';
    }
    return action;
  }
  function teamDetailHtml(entry) {
    return TA.agentDesign.team(entry, actionHtml(entry), statusHtml(entry)) +
      (entry.status !== 'available' ? '<p class="am-team-state">' + TA.esc(entry.statusReason) + '</p>' : '');
  }
  function detailHtml(entry, credential) {
    if (entry.kind === 'teams' && entry.id === 'full-research') return teamDetailHtml(entry);
    var action = actionHtml(entry);
    if (entry.kind === 'agents' && entry.blueprint) {
      if (entry.executorTeamId) action = (entry.toggleable ? switchHtml(entry) : '') +
        (entry.status === 'disabled' ? '' : '<button type="button" class="am-primary" data-design-use="' + entry.id + '" data-design-kind="agents">使用团队</button>');
      return TA.agentDesign.agent(entry, action, frame && frame.state.view) +
        '<details class="ad-source am-readiness"><summary>可用性与运行说明</summary><b>' + TA.esc(runLabel(entry)) + '</b><p>' + TA.esc(entry.statusReason) + '</p><p>' + TA.esc(entry.modelPolicy) + '</p></details>';
    }
    return '<div class="am-detail-heading"><span class="am-detail-icon">' + TA.icon(text(entry.icon), 'lg') +
      '</span><div><h1>' + TA.esc(entry.name) + '</h1><p>' + TA.esc(entry.summary) + '</p></div>' + statusHtml(entry) + '</div>' +
      '<div class="am-detail-layout"><div class="am-detail-main"><section class="am-detail-section"><h2>负责什么</h2><p>' +
      TA.esc(text(entry.description)) + '</p></section>' + (strings(entry.useCases).length ? sectionHtml('适合什么问题', entry.useCases) : '') +
      '<div class="am-input-output">' + sectionHtml('需要的输入', entry.inputs) + sectionHtml('返回什么', entry.outputs) + '</div>' +
      relationshipsHtml(entry) + sectionHtml('依赖与前置材料', entry.dependencies) + sectionHtml('边界与限制', entry.limitations) + '</div>' +
      '<aside class="am-detail-aside"><section class="am-detail-section am-readiness"><h2>当前状态</h2>' + statusHtml(entry) +
      '<p>' + TA.esc(entry.statusReason) + '</p><b>' + TA.esc(runLabel(entry)) + '</b>' +
      action + '<small>' + toggleHelp(entry) + '</small>' +
      (entry.runMode === 'team_context' ? '<a class="am-context-link" href="#/agent/market/teams/full-research">查看 TradingAgents</a>' : '') +
      '</section>' + (entry.executor === 'neodata' ? credentialHtml(credential) : '') + importHtml(entry) + '<section class="am-detail-section"><h2>模型配置</h2><p>' + TA.esc(text(entry.modelPolicy)) +
      '</p></section>' + sectionHtml('操作权限', entry.permissions) + sourceHtml(entry) +
      '<p class="am-catalog-version">目录版本 ' + TA.esc(entry.version) + '</p></aside></div>' +
      '';
  }
  function toggleHelp(entry) {
    if (!entry.toggleable) return entry.status === 'pending_review' ? '查看下方检查结果后确认启用。' : '选择只带回对话，不发送问题、不调用模型。';
    if (entry.executor === 'neodata') return '开启后，新问题会默认先查数据；也可在输入框里对单条问题取消。';
    if (entry.executor === 'method') return '开启后出现在输入框上方；问题含相关关键词时自动选中，也可手动选择或取消。';
    if (entry.kind === 'teams') return '停用后不能启动新的专家团研究，已完成的报告不受影响。';
    if (entry.kind === 'agents') return '停用后专家团运行时跳过该分析师；至少保留一位分析师。';
    if (entry.kind === 'tools') return '停用后默认助手不再附带该工具的数据。';
    return '开关只影响后续新任务。';
  }
  function loadingHtml(state) {
    return '<div class="am-empty" role="status">正在加载' +
      (state.detail ? '详情' : TA.esc(state.tab ? state.tab.name : '目录')) + '…</div>';
  }
  function failureHtml() {
    return '<div class="am-empty" role="alert">' + TA.icon('alert', 'lg') + '<h2>暂时无法读取能力目录</h2>' +
      '<p>请稍后重试。</p><button type="button" data-market-retry>重新加载</button></div>';
  }

  // 页面外框只在整页渲染时创建一次；分类/详情切换走 router 的 update 通道，
  // 顶部导航、能力市场标题、分类栏和筛选控件都不再销毁重建。
  var frame = null;

  function readState(params) {
    params = params || {};
    var kind = params.kind || params.tab || 'teams';
    var detail = typeof params.id === 'string';
    return {
      kind: kind, detail: detail, id: detail ? params.id : '',
      query: text(params.query).slice(0, 100), status: text(params.status), scope: params.scope === 'teams' ? 'teams' : 'all', view: text(params.view),
      fromTeam: typeof params.fromTeam === 'string' && ENTRY_ID.test(params.fromTeam) ? params.fromTeam : '',
      tab: tabOf(kind)
    };
  }
  function viewKey(state) { return state.detail ? 'detail:' + state.kind + ':' + state.id : 'list:' + state.kind + ':' + state.scope; }

  function listBarHtml(state) {
    return '<form class="am-filters" id="amFilters"><label class="am-search">' +
      TA.icon('search', 'sm') + '<input id="amSearch" type="search" maxlength="100" value="' + TA.esc(state.query) +
      '" placeholder="搜索名称、职责或来源" aria-label="搜索能力"></label><label class="am-status-filter">' +
      '<select id="amStatus" aria-label="筛选能力状态"><option value="">全部状态</option>' + Object.keys(STATES).map(function (value) {
        return '<option value="' + value + '">' + STATES[value] + '</option>';
      }).join('') + '</select>' + TA.icon('chevronDown', 'sm') + '</label><span id="amResultCount"></span></form>';
  }
  function tabsHtml(state) {
    return '<nav class="am-tabs" aria-label="能力分类">' + TABS.filter(function (item) { return item.id !== 'agents'; }).map(function (item) {
      var on = state.kind === item.id || (item.id === 'teams' && state.kind === 'agents');
      return '<a href="#' + listPath(item.id, '', '') + '" data-market-tab="' + item.id + '" class="' + (on ? 'active' : '') + '"' +
        (on ? ' aria-current="page"' : '') + '>' + TA.icon(item.icon, 'sm') + TA.term(item.id === 'teams' ? 'Agent' : item.id === 'mcp' ? '连接器' : item.name) +
        '<span data-market-count="' + item.id + '"></span></a>';
    }).join('') + '</nav>';
  }
  function crumbHtml(state) {
    return '<div class="am-breadcrumb"><a href="#' + listPath(state.kind, state.query, state.status, state.scope) + '">' + TA.icon('arrowLeft', 'sm') +
      '返回市场' + '</a>' +
      (state.fromTeam ? '<a href="#' + detailPath('teams', state.fromTeam) + '">返回团队详情</a>' : '') + '</div>';
  }
  function pageHtml(state) {
    return '<div class="am-page" id="amPage"><header class="am-header"><div class="am-header-title">' +
      '<div><h1>能力市场</h1></div></div>' +
      '<div class="am-header-actions"><a href="#/agent/config">' + TA.icon('settings', 'sm') + '模型 API</a>' +
      '<a href="#' + TA.esc(TA.agentContext.returnPath()) + '" class="am-return">' + TA.icon('arrowLeft', 'sm') + '返回对话</a></div></header>' +
      tabsHtml(state) + '<div class="am-workspace"><div class="am-body">' +
      '<div id="amListBar"' + (state.detail ? ' hidden' : '') + '>' + listBarHtml(state) + '</div>' +
      '<div id="amCrumbBar"' + (state.detail ? '' : ' hidden') + '>' + (state.detail ? crumbHtml(state) : '') + '</div>' +
      '<div id="amResults" aria-live="polite"><div class="am-empty" role="status">正在读取目录…</div></div></div></div></div>';
  }

  /** 外框仍是该根节点上的当前页面；离开能力市场后旧的回调一律失效。 */
  function mounted(f) {
    return frame === f && !!f.page && f.root.querySelector('#amPage') === f.page;
  }
  function active(f, token) { return mounted(f) && f.sequence === token; }
  function syncTabs(f, state) {
    Array.prototype.forEach.call(f.page.querySelectorAll('.am-tabs a'), function (link) {
      var on = link.getAttribute('data-market-tab') === (state.kind === 'agents' ? 'teams' : state.kind);
      if (link.classList) link.classList.toggle('active', on);
      if (on) link.setAttribute('aria-current', 'page');
      else if (link.removeAttribute) link.removeAttribute('aria-current');
    });
  }
  function syncMode(f, state) {
    if (state.detail) {
      var key = state.kind + state.id + state.fromTeam;
      if (f.crumbKey !== key) { f.crumbBar.innerHTML = crumbHtml(state); f.crumbKey = key; }
      f.listBar.hidden = true;
      f.crumbBar.hidden = false;
      return;
    }
    f.crumbBar.hidden = true;
    f.crumbBar.innerHTML = '';
    f.crumbKey = '';
    f.listBar.hidden = false;
    if (f.help) f.help.textContent = state.tab ? state.tab.help : '该分类不存在，请选择上方分类。';
    if (f.count) f.count.textContent = '';
  }
  function syncFilters(f, state) {
    if (f.search && f.search.value !== state.query) f.search.value = state.query;
    if (f.statusSelect && f.statusSelect.value !== state.status) f.statusSelect.value = state.status;
  }
  function load(f) {
    // 延迟回调（搜索防抖等）可能在离开能力市场之后才触发，不能改写当前 URL 或结果区。
    if (!mounted(f)) return;
    var state = f.state, token = ++f.sequence;
    f.results.setAttribute('aria-busy', 'true');
    // 换分类/换详情时先清掉上一块内容，避免旧卡片在新分类下仍然可点；
    // 同一分类内的搜索和筛选保留旧结果，等新数据到达再替换。
    var key = viewKey(state);
    if (f.loadedKey !== key) {
      f.results.innerHTML = loadingHtml(state);
      f.loadedKey = key;
    }
    function failed() { if (active(f, token)) f.results.innerHTML = failureHtml(); }
    if (!state.tab) { failed(); f.results.setAttribute('aria-busy', 'false'); return; }
    if (state.detail) {
      f.activeEntry = null;
      return TA.services.call('market.catalog.get', { kind: state.kind, id: state.id }).then(function (data) {
        if (!active(f, token)) return;
        if (!data || !validEntry(data.entry, state.kind) || data.entry.id !== state.id) throw new Error('Invalid entry');
        f.activeEntry = data.entry;
        if (data.entry.executor !== 'neodata') { f.results.innerHTML = detailHtml(data.entry); TA.agentDesign.ready(f.page); return; }
        return TA.services.call('skill.neodata.credential.get').then(function (credential) {
          if (active(f, token)) f.results.innerHTML = detailHtml(data.entry, credential && credential.credential);
        });
      }).catch(failed).finally(function () { if (active(f, token)) f.results.setAttribute('aria-busy', 'false'); });
    }
    // 输入框是当前筛选的唯一来源；URL 只用于深链接和前进后退。
    var query = f.search ? String(f.search.value || '').slice(0, 100) : f.state.query;
    var status = f.statusSelect ? String(f.statusSelect.value || '') : f.state.status;
    history.replaceState(null, '', '#' + listPath(state.kind, query, status, state.scope));
    return TA.services.call('market.catalog.list', { kind: state.kind, query: query, status: status }).then(function (data) {
      if (!active(f, token)) return;
      if (!data || data.kind !== state.kind || !Array.isArray(data.items) || !data.items.every(function (entry) { return validEntry(entry, state.kind); })) {
        throw new Error('Invalid catalog');
      }
      TABS.forEach(function (item) {
        var node = f.root.querySelector('[data-market-count="' + item.id + '"]');
        var count = data.counts && data.counts[item.id];
        if (item.id === 'teams' && data.counts) count += data.counts.agents;
        if (node) node.textContent = typeof count === 'number' && isFinite(count) && count >= 0 ? String(count) : '';
      });
      if (f.count) f.count.textContent = data.items.length + ' 项';
      var suffix = (query ? '?query=' + encodeURIComponent(query) : '') + (status ? (query ? '&' : '?') + 'status=' + encodeURIComponent(status) : '');
      if (state.scope === 'teams') suffix += (suffix ? '&' : '?') + 'scope=teams';
      var pinned = state.kind === 'agents' && validEntry(data.defaultAgent, 'agents') ? data.defaultAgent : null;
      var items = data.items.filter(function (entry) { return !pinned || entry.id !== pinned.id; });
      if (pinned) items.unshift(pinned);
      if (state.kind === 'teams' && state.scope !== 'teams') items = items.concat(data.standaloneAgents || []);
      f.listEntries = items;
      if (f.count) f.count.textContent = items.length + ' 项';
      f.results.innerHTML = (state.kind === 'teams' && state.scope !== 'teams' && !query && !status ? collectionsHtml() : '') + directoryHeading(state) +
        (items.length ? '<div class="am-grid am-grid-' + state.kind + '">' + items.map(function (entry) { return cardHtml(entry, suffix); }).join('') + '</div>' :
          '<div class="am-empty"><h2>没有匹配的能力</h2><p>试试其他关键词或状态。</p></div>') +
        (state.kind === 'skills' ? importPanelHtml() + '<details class="am-source-note"><summary>来源</summary><p>财报业绩解读、可比公司分析改编自 Anthropic 官方方法（Apache-2.0），只作为方法说明加入提示词。NeoData 来自你提供的 Skill 包，由受控适配器调用，不执行原包脚本、不读取其他软件的凭证；原包未附许可证，仅在本机使用。中金官方 Skill 仍待授权。</p></details>' : '') +
        '';
    }).catch(failed).finally(function () { if (active(f, token)) f.results.setAttribute('aria-busy', 'false'); });
  }

  function bind(f) {
    var page = f.page, root = f.root;
    function selectGroup(id) {
      var entry = f.activeEntry;
      if (!mounted(f) || !entry || entry.id !== 'full-research') return;
      root.querySelector('#amTeamMembers').innerHTML = TA.agentDesign.memberGrid(entry, id);
      page.querySelectorAll('[data-network-group]').forEach(function(node) {
        node.setAttribute('aria-pressed', String(node.getAttribute('data-network-group') === id));
      });
      page.querySelectorAll('[data-network-wire]').forEach(function(node) {
        node.classList.toggle('is-selected', node.getAttribute('data-network-wire') === id);
      });
    }
    TA.agentDesign.bind(page, function () { return mounted(f) ? f.activeEntry : null; });
    TA.on(page, 'click', '[data-network-group]', function (_, node) { selectGroup(node.getAttribute('data-network-group')); });
    TA.on(page, 'click', '[data-design-use]', function (_, node) {
      if (!mounted(f)) return;
      var id = node.getAttribute('data-design-use');
      var entry = f.activeEntry && f.activeEntry.id === id ? f.activeEntry : (f.listEntries || []).filter(function (item) { return item.id === id; })[0];
      if (!entry && f.activeEntry && f.activeEntry.members) entry = f.activeEntry.members.filter(function(item) { return item.id === id; })[0];
      function use(item) {
        if (!mounted(f)) return;
        if (item.status === 'unconfigured') { TA.router.go('/agent/config'); return; }
        if (!item.available || !item.selectable) { TA.ui.toast({ title: item.statusReason, type: 'info' }); return; }
        return TA.agentContext.useEntry(item);
      }
      if (entry && entry.executorTeamId) {
        if (f.activeEntry && f.activeEntry.id === entry.executorTeamId) return use(f.activeEntry);
        node.disabled = true;
        var token = f.sequence;
        return TA.services.call('market.catalog.get', { kind: 'teams', id: entry.executorTeamId }).then(function(data) {
          if (active(f, token)) return use(data.entry);
        }).catch(settingFailed).finally(function() { node.disabled = false; });
      }
      if (entry) return use(entry);
    });
    function settingFailed(error) {
      var box = root.querySelector('#amCredError');
      var message = error && error.detail && typeof error.detail.message === 'string' ? error.detail.message : '保存失败，请确认本机服务正在运行后重试。';
      if (box) { box.textContent = message; box.hidden = false; } else TA.ui.toast({ title: message, type: 'error' });
    }
    TA.on(page, 'click', '[data-market-retry]', function () { if (mounted(f)) load(f); });
    TA.on(page, 'click', '[data-use-entry]', function () {
      if (mounted(f) && f.activeEntry) TA.agentContext.useEntry(f.activeEntry);
    });
    root.querySelector('#amFilters').addEventListener('submit', function (event) {
      event.preventDefault();
      if (mounted(f)) load(f);
    });
    f.search.addEventListener('input', TA.debounce(function () { if (mounted(f)) load(f); }, 220));
    f.statusSelect.addEventListener('change', function () { if (mounted(f)) load(f); });
    page.addEventListener('change', function (event) {
      if (!event.target.matches || !event.target.matches('[data-entry-toggle]') || frame !== f || !f.activeEntry) return;
      var input = event.target, wanted = input.checked, entry = f.activeEntry;
      input.disabled = true;
      TA.services.call('market.entry.setEnabled', { kind: entry.kind, id: entry.id, enabled: wanted }).then(function () {
        TA.ui.toast({ title: wanted ? '已启用 ' + entry.name : '已停用 ' + entry.name, type: 'success' });
        if (mounted(f)) load(f);
      }).catch(function (error) { input.checked = !wanted; input.disabled = false; settingFailed(error); });
    });
    TA.on(page, 'click', '[data-cred-save]', function () {
      var field = root.querySelector('#amCredToken');
      var value = field.value.trim();
      field.value = '';
      if (!value) { settingFailed({ detail: { message: '请先粘贴凭证。' } }); return; }
      TA.services.call('skill.neodata.credential.save', { token: value }).then(function () {
        TA.ui.toast({ title: '已保存 NeoData 凭证', type: 'success' });
        if (mounted(f)) load(f);
      }).catch(settingFailed);
    });
    TA.on(page, 'click', '[data-cred-clear]', function () {
      TA.services.call('skill.neodata.credential.clear').then(function () {
        TA.ui.toast({ title: '已清除 NeoData 凭证', type: 'success' });
        if (mounted(f)) load(f);
      }).catch(settingFailed);
    });
    page.addEventListener('change', function (event) {
      if (!event.target || event.target.id !== 'amImportFile' || !event.target.files || !event.target.files[0]) return;
      var file = event.target.files[0], box = root.querySelector('#amImportError');
      event.target.value = '';
      var fail = function (message) { if (box) { box.textContent = message; box.hidden = false; } };
      if (!/\.zip$/i.test(file.name)) { fail('请选择 .zip 格式的 Skill 包。'); return; }
      if (file.size > 1024 * 1024) { fail('Skill 包不能超过 1 MB。'); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var data = String(reader.result || '').split(',')[1] || '';
        TA.services.call('skill.import', { filename: file.name, data: data }).then(function (skill) {
          if (!skill || typeof skill.id !== 'string') throw new Error('Invalid import');
          TA.ui.toast({ title: '已导入「' + skill.name + '」，请查看检查结果后确认启用', type: 'success' });
          TA.router.go('/agent/market/skills/' + encodeURIComponent(skill.id));
        }).catch(function (error) {
          fail(error && error.detail && typeof error.detail.message === 'string' ? error.detail.message : '导入失败，请确认本机服务正在运行。');
        });
      };
      reader.onerror = function () { fail('无法读取该文件。'); };
      reader.readAsDataURL(file);
    });
    TA.on(page, 'click', '[data-approve-import]', function () {
      if (frame !== f || !f.activeEntry) return;
      var entry = f.activeEntry, r = entry.importRecord || {};
      TA.ui.confirm({
        title: '启用导入的「' + entry.name + '」？',
        message: '启用后，选用它的问题会把 SKILL.md 的文字作为研究方法交给模型。' + (strings(r.warnings).length
          ? '<br><br>检查提示：' + TA.esc(strings(r.warnings).join('；')) : '') + '<br><br>包内脚本不会被执行；方法质量请自行判断。',
        okText: '确认启用'
      }).then(function (ok) {
        if (!ok) return;
        TA.services.call('skill.import.approve', { id: entry.id }).then(function () {
          TA.ui.toast({ title: '已启用 ' + entry.name, type: 'success' });
          if (mounted(f)) load(f);
        }).catch(settingFailed);
      });
    });
    TA.on(page, 'click', '[data-delete-import]', function () {
      if (frame !== f || !f.activeEntry) return;
      var entry = f.activeEntry;
      TA.ui.confirm({ title: '删除「' + entry.name + '」？', danger: true, okText: '删除',
        message: '删除本机保存的 Skill 文件和启用设置；已有对话记录不受影响。' }).then(function (ok) {
        if (!ok) return;
        TA.services.call('skill.import.remove', { id: entry.id }).then(function () {
          TA.ui.toast({ title: '已删除', type: 'success' });
          TA.router.go('/agent/market?tab=skills');
        }).catch(settingFailed);
      });
    });
  }

  /** fresh=true 时建立外框；否则在当前外框上只更新内容区。 */
  function enter(root, params, fresh) {
    var state = readState(params);
    if (!fresh) {
      if (!frame || frame.root !== root || frame.page !== root.querySelector('#amPage')) {
        throw new Error('ability market frame is not mounted');
      }
      var previous = frame.viewKey;
      frame.state = state;
      frame.activeEntry = null;
      frame.viewKey = viewKey(state);
      if (previous !== frame.viewKey) frame.root.scrollTop = 0;
      syncTabs(frame, state);
      syncMode(frame, state);
      syncFilters(frame, state);
      load(frame);
      return;
    }
    frame = {
      root: root,
      page: root.querySelector('#amPage'),
      results: root.querySelector('#amResults'),
      listBar: root.querySelector('#amListBar'),
      crumbBar: root.querySelector('#amCrumbBar'),
      help: root.querySelector('#amHelp'),
      count: root.querySelector('#amResultCount'),
      search: root.querySelector('#amSearch'),
      statusSelect: root.querySelector('#amStatus'),
      sequence: 0,
      activeEntry: null,
      crumbKey: '',
      loadedKey: '',
      viewKey: viewKey(state),
      state: state
    };
    if (state.detail) frame.crumbKey = state.kind + state.id + state.fromTeam;
    bind(frame);
    syncMode(frame, state);
    load(frame);
  }

  P.agentMarket = function (params) {
    return {
      html: pageHtml(readState(params)),
      mount: function (root) { enter(root, params, true); },
      update: function (root, next) { enter(root, next, false); }
    };
  };
})(window);
