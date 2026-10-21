/* Read-only capability discovery; all execution remains behind the server gateway. */
(function (global) {
  'use strict';
  var TA = global.TA;
  var P = TA.pages = TA.pages || {};
  var TABS = [
    { id: 'teams', name: '专家团', icon: 'users', help: '按流程协作的研究团队。查看成员与前置材料，选择不会启动研究。' },
    { id: 'agents', name: 'Agent', icon: 'bot', help: '默认助手固定展示；研究成员与专家团共用同一角色定义。' },
    { id: 'skills', name: 'Skills', icon: 'book', help: '研究方法与数据来源，不是额外模型。内置方法默认启用；也可以导入 Skill 包，检查并确认后启用。' },
    { id: 'mcp', name: 'MCP', icon: 'server', help: '外部服务连接器。未接入时不建立连接，也不读取真实邮箱。' },
    { id: 'tools', name: '工具', icon: 'tool', help: '可审查的查询、计算与业务动作。标为“可提交”的工具已接入默认助手，其余仍待接入。' }
  ];
  var STATES = { unadapted: '待接入', unconfigured: '未配置', available: '可提交', pending_review: '待审核', disabled: '已停用', incompatible: '不兼容', error: '服务未连接', in_team: '随专家团运行' };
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
  function listPath(kind, query, status) {
    return '/agent/market?tab=' + encodeURIComponent(kind) + (query ? '&query=' + encodeURIComponent(query) : '') +
      (status ? '&status=' + encodeURIComponent(status) : '');
  }
  function detailPath(kind, id) { return '/agent/market/' + encodeURIComponent(kind) + '/' + encodeURIComponent(id); }
  function statusHtml(entry) {
    return '<span class="am-status am-status-' + entry.status + '"><i aria-hidden="true"></i>' + TA.esc(STATES[entry.status]) + '</span>';
  }
  function runLabel(entry) {
    return entry.runMode === 'standalone' && entry.status === 'unadapted' ? '可独立分析 · 待接入' : (MODES[entry.runMode] || '运行方式待核验');
  }
  function cardHtml(entry, suffix, pinned) {
    var full = entry.kind === 'teams' && entry.id === 'full-research';
    var members = Array.isArray(entry.memberIds) ? entry.memberIds.length : 0;
    return '<a class="am-card' + (full ? ' am-card-featured' : '') + (pinned ? ' am-card-default' : '') +
      '" href="#' + detailPath(entry.kind, entry.id) + suffix + '" data-entry-id="' + TA.esc(entry.id) + '">' +
      '<div class="am-card-top"><span class="am-card-icon">' + TA.icon(text(entry.icon), 'lg') + '</span>' + statusHtml(entry) + '</div>' +
      '<div class="am-card-copy">' + (pinned ? '<small>默认执行者 · 始终保留</small>' : '') + '<h2>' + TA.esc(entry.name) +
      '</h2><p>' + TA.esc(entry.summary) + '</p></div><div class="am-card-foot"><span>' +
      TA.esc(full ? '完整预设 · ' + (entry.teamIds || []).length + ' 个团队 · ' + members + ' 位成员' :
        (members ? members + ' 位成员' : runLabel(entry))) +
      '</span><span>查看详情 ' + TA.icon('chevronRight', 'sm') + '</span></div></a>';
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
      '</div><small>凭证只保存在本机 TradingAssistant/.cache，不写入浏览器、不回传页面；本项目不会读取 WorkBuddy 等其他软件保存的凭证。</small></section>';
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
    return '<section class="am-import"><div><b>' + TA.icon('upload', 'sm') + '导入 Skill 包</b><p>上传 .zip（不超过 1 MB，需包含 SKILL.md）。系统先检查路径、体积、脚本和权限声明，检查结果确认后才启用；脚本不会被保存或执行。</p></div>' +
      '<label class="am-secondary am-import-button"><input type="file" accept=".zip,application/zip" id="amImportFile" hidden>选择文件</label>' +
      '<p class="am-credential-error" id="amImportError" role="alert" hidden></p></section>';
  }
  function detailHtml(entry, credential) {
    var usable = entry.available === true && entry.selectable === true && (entry.kind === 'agents' || entry.kind === 'teams');
    var action = usable ? '<button type="button" class="am-primary" data-use-entry>在对话中使用</button>' :
      '<button type="button" class="am-primary" disabled>' + (entry.status === 'disabled' ? '已停用，打开开关后可使用' : '尚未就绪，暂不可使用') + '</button>';
    if (entry.toggleable) action = switchHtml(entry) + ((entry.kind === 'agents' || entry.kind === 'teams') && entry.runMode !== 'team_context' &&
      entry.status !== 'in_team' && entry.status !== 'disabled' ? action : '');
    if (entry.kind === 'agents' && entry.id === 'default-assistant' && entry.status === 'unconfigured') {
      action = '<a class="am-primary" href="#/agent/config">先配置模型 API</a>';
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
      (entry.runMode === 'team_context' ? '<a class="am-context-link" href="#/agent/market/teams/full-research">查看完整投研专家团</a>' : '') +
      '</section>' + (entry.executor === 'neodata' ? credentialHtml(credential) : '') + importHtml(entry) + '<section class="am-detail-section"><h2>模型配置</h2><p>' + TA.esc(text(entry.modelPolicy)) +
      '</p></section>' + sectionHtml('操作权限', entry.permissions) + sourceHtml(entry) +
      '<p class="am-catalog-version">目录版本 ' + TA.esc(entry.version) + '</p></aside></div>' +
      '<p class="am-disclaimer">研究内容仅供参考，不构成投资建议。</p>';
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
  function failureHtml() {
    return '<div class="am-empty" role="alert">' + TA.icon('alert', 'lg') + '<h2>暂时无法读取能力目录</h2>' +
      '<p>请确认通过 main.py 启动工作台，或返回目录检查分类与编号。没有调用模型。</p><button type="button" data-market-retry>重新读取</button></div>';
  }

  P.agentMarket = function (params) {
    params = params || {};
    var kind = params.kind || params.tab || 'teams', tab = tabOf(kind), detail = typeof params.id === 'string';
    var query = text(params.query).slice(0, 100), status = text(params.status);
    var fromTeam = typeof params.fromTeam === 'string' && ENTRY_ID.test(params.fromTeam) ? params.fromTeam : '';
    var html = '<div class="am-page" id="amPage"><header class="am-header"><div class="am-header-title">' +
      '<span class="am-heading-icon">' + TA.icon('grid') + '</span><div><h1>能力市场</h1><p>找到合适的研究方式，先了解，再使用。</p></div></div>' +
      '<div class="am-header-actions"><a href="#/agent/config">' + TA.icon('settings', 'sm') + '模型 API</a>' +
      '<a href="#' + TA.esc(TA.agentContext.returnPath()) + '" class="am-return">' + TA.icon('arrowLeft', 'sm') + '返回对话</a></div></header>' +
      '<nav class="am-tabs" aria-label="能力分类">' + TABS.map(function (item) {
        return '<a href="#' + listPath(item.id, '', '') + '" class="' + (kind === item.id ? 'active' : '') + '"' +
          (kind === item.id ? ' aria-current="page"' : '') + '>' + TA.icon(item.icon, 'sm') + TA.term(item.name) +
          '<span data-market-count="' + item.id + '"></span></a>';
      }).join('') + '</nav><div class="am-body">' +
      (detail ? '<div class="am-breadcrumb"><a href="#' + listPath(kind, query, status) + '">' + TA.icon('arrowLeft', 'sm') +
        '返回' + TA.esc(tab ? tab.name : '目录') + '</a>' + (fromTeam ? '<a href="#' + detailPath('teams', fromTeam) + '">返回团队详情</a>' : '') + '</div>' :
        '<div class="am-list-heading"><p>' + TA.esc(tab ? tab.help : '该分类不存在，请选择上方分类。') +
        '</p><span id="amResultCount"></span></div><form class="am-filters" id="amFilters"><label class="am-search">' +
        TA.icon('search', 'sm') + '<input id="amSearch" type="search" maxlength="100" value="' + TA.esc(query) +
        '" placeholder="搜索名称、职责或来源" aria-label="搜索能力"></label><label class="am-status-filter"><span>状态</span>' +
        '<select id="amStatus" aria-label="筛选能力状态"><option value="">全部状态</option>' + Object.keys(STATES).map(function (value) {
          return '<option value="' + value + '"' + (status === value ? ' selected' : '') + '>' + STATES[value] + '</option>';
        }).join('') + '</select></label><button type="submit">搜索</button></form>') +
      '<div id="amResults" aria-live="polite"><div class="am-empty" role="status">正在读取目录，不会调用模型…</div></div></div></div>';
    return { html: html, mount: function (root) {
      var page = root.querySelector('#amPage'), results = root.querySelector('#amResults'), sequence = 0, activeEntry = null;
      function active(token) { return root.isConnected && root.querySelector('#amPage') === page && token === sequence; }
      function failed(token) { if (active(token)) results.innerHTML = failureHtml(); }
      function load() {
        var token = ++sequence;
        results.setAttribute('aria-busy', 'true');
        if (!tab) { failed(token); results.setAttribute('aria-busy', 'false'); return; }
        if (detail) {
          activeEntry = null;
          return TA.services.call('market.catalog.get', { kind: kind, id: params.id }).then(function (data) {
            if (!active(token)) return;
            if (!data || !validEntry(data.entry, kind) || data.entry.id !== params.id) throw new Error('Invalid entry');
            activeEntry = data.entry;
            if (activeEntry.executor !== 'neodata') { results.innerHTML = detailHtml(activeEntry); return; }
            return TA.services.call('skill.neodata.credential.get').then(function (state) {
              if (active(token)) results.innerHTML = detailHtml(activeEntry, state && state.credential);
            });
          }).catch(function () { failed(token); }).finally(function () { if (active(token)) results.setAttribute('aria-busy', 'false'); });
        }
        query = root.querySelector('#amSearch').value;
        status = root.querySelector('#amStatus').value;
        history.replaceState(null, '', '#' + listPath(kind, query, status));
        return TA.services.call('market.catalog.list', { kind: kind, query: query, status: status }).then(function (data) {
          if (!active(token)) return;
          if (!data || data.kind !== kind || !Array.isArray(data.items) || !data.items.every(function (entry) { return validEntry(entry, kind); })) {
            throw new Error('Invalid catalog');
          }
          TABS.forEach(function (item) {
            var count = data.counts && data.counts[item.id];
            root.querySelector('[data-market-count="' + item.id + '"]').textContent =
              typeof count === 'number' && isFinite(count) && count >= 0 ? String(count) : '';
          });
          root.querySelector('#amResultCount').textContent = data.items.length + ' 个匹配条目';
          var suffix = (query ? '?query=' + encodeURIComponent(query) : '') + (status ? (query ? '&' : '?') + 'status=' + encodeURIComponent(status) : '');
          var pinned = kind === 'agents' && validEntry(data.defaultAgent, 'agents') && data.defaultAgent.id === 'default-assistant' ? data.defaultAgent : null;
          var items = data.items.filter(function (entry) { return !pinned || entry.id !== pinned.id; });
          results.innerHTML = (pinned ? '<div class="am-pinned">' + cardHtml(pinned, '', true) + '</div>' : '') +
            (items.length ? '<div class="am-grid am-grid-' + kind + '">' + items.map(function (entry) { return cardHtml(entry, suffix, false); }).join('') + '</div>' :
              '<div class="am-empty"><h2>没有匹配的' + (pinned ? '研究成员' : '能力') + '</h2><p>换个关键词，或将状态改为“全部状态”。</p></div>') +
            (kind === 'skills' ? importPanelHtml() + '<p class="am-source-note">财报业绩解读、可比公司分析改编自 Anthropic 官方方法（Apache-2.0），只作为方法说明加入提示词。NeoData 来自你提供的 Skill 包，由受控适配器调用，不执行原包脚本、不读取其他软件的凭证；原包未附许可证，仅在本机使用。中金官方 Skill 仍待授权。</p>' : '') +
            '<p class="am-disclaimer">浏览与选择不产生模型用量；研究内容不构成投资建议。</p>';
        }).catch(function () { failed(token); }).finally(function () { if (active(token)) results.setAttribute('aria-busy', 'false'); });
      }
      TA.on(page, 'click', '[data-market-retry]', load);
      TA.on(page, 'click', '[data-use-entry]', function () {
        if (activeEntry) TA.agentContext.useEntry(activeEntry);
      });
      function settingFailed(error) {
        var box = root.querySelector('#amCredError');
        var message = error && error.detail && typeof error.detail.message === 'string' ? error.detail.message : '保存失败，请确认本机服务正在运行后重试。';
        if (box) { box.textContent = message; box.hidden = false; } else TA.ui.toast({ title: message, type: 'error' });
      }
      page.addEventListener('change', function (event) {
        if (!event.target.matches || !event.target.matches('[data-entry-toggle]') || !activeEntry) return;
        var input = event.target, wanted = input.checked;
        input.disabled = true;
        TA.services.call('market.entry.setEnabled', { kind: activeEntry.kind, id: activeEntry.id, enabled: wanted }).then(function () {
          TA.ui.toast({ title: wanted ? '已启用 ' + activeEntry.name : '已停用 ' + activeEntry.name, type: 'success' });
          load();
        }).catch(function (error) { input.checked = !wanted; input.disabled = false; settingFailed(error); });
      });
      TA.on(page, 'click', '[data-cred-save]', function () {
        var field = root.querySelector('#amCredToken');
        var value = field.value.trim();
        field.value = '';
        if (!value) { settingFailed({ detail: { message: '请先粘贴凭证。' } }); return; }
        TA.services.call('skill.neodata.credential.save', { token: value }).then(function () {
          TA.ui.toast({ title: '已保存 NeoData 凭证', type: 'success' }); load();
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
        if (!activeEntry) return;
        var r = activeEntry.importRecord || {};
        TA.ui.confirm({
          title: '启用导入的「' + activeEntry.name + '」？',
          message: '启用后，选用它的问题会把 SKILL.md 的文字作为研究方法交给模型。' + (strings(r.warnings).length
            ? '<br><br>检查提示：' + TA.esc(strings(r.warnings).join('；')) : '') + '<br><br>包内脚本不会被执行；方法质量请自行判断。',
          okText: '确认启用'
        }).then(function (ok) {
          if (!ok) return;
          TA.services.call('skill.import.approve', { id: activeEntry.id }).then(function () {
            TA.ui.toast({ title: '已启用 ' + activeEntry.name, type: 'success' }); load();
          }).catch(settingFailed);
        });
      });
      TA.on(page, 'click', '[data-delete-import]', function () {
        if (!activeEntry) return;
        TA.ui.confirm({ title: '删除「' + activeEntry.name + '」？', danger: true, okText: '删除',
          message: '删除本机保存的 Skill 文件和启用设置；已有对话记录不受影响。' }).then(function (ok) {
          if (!ok) return;
          TA.services.call('skill.import.remove', { id: activeEntry.id }).then(function () {
            TA.ui.toast({ title: '已删除', type: 'success' });
            TA.router.go('/agent/market?tab=skills');
          }).catch(settingFailed);
        });
      });
      TA.on(page, 'click', '[data-cred-clear]', function () {
        TA.services.call('skill.neodata.credential.clear').then(function () {
          TA.ui.toast({ title: '已清除 NeoData 凭证', type: 'success' }); load();
        }).catch(settingFailed);
      });
      if (!detail) {
        root.querySelector('#amSearch').value = query;
        root.querySelector('#amStatus').value = status;
        root.querySelector('#amFilters').addEventListener('submit', function (event) { event.preventDefault(); load(); });
        root.querySelector('#amSearch').addEventListener('input', TA.debounce(function () {
          if (root.isConnected && root.querySelector('#amPage') === page) load();
        }, 220));
        root.querySelector('#amStatus').addEventListener('change', load);
      }
      load();
    } };
  };
})(window);
