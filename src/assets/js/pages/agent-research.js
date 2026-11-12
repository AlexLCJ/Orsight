/* TradingAgents four-team run card: shows only state reported by the server. */
(function (global) {
  'use strict';
  var TA = global.TA;
  var TEAMS = [
    { name: '分析师团队', roles: [['ta-fundamentals', '基本面分析师'], ['ta-sentiment', '情绪分析师'], ['ta-news', '新闻分析师'], ['ta-technical', '技术分析师']] },
    { name: '研究员团队', roles: [['ta-bull', '多头研究员'], ['ta-bear', '空头研究员'], ['ta-research-manager', '研究主管']] },
    { name: '交易代理团队', roles: [['ta-trader', '交易代理']] },
    { name: '风险管理与投资组合团队', roles: [['ta-risk-aggressive', '激进风险分析师'], ['ta-risk-conservative', '保守风险分析师'], ['ta-risk-neutral', '中立风险分析师'], ['ta-portfolio-manager', '投资组合经理']] }
  ];
  var RATINGS = { Buy: '买入', Overweight: '增持', Hold: '持有', Underweight: '减持', Sell: '卖出', REVIEW: '需人工复核' };
  var STATUS = { queued: '排队中', running: '运行中', complete: '已完成', partial: '部分完成', failed: '失败', cancelled: '已取消' };
  var ROLE = { pending: '等待', done: '已完成', missing: '未产出', skipped: '未运行', disabled: '已停用' };
  var NODE_NAMES = { 'Market Analyst': '技术分析师', 'Social Analyst': '情绪分析师', 'News Analyst': '新闻分析师',
    'Fundamentals Analyst': '基本面分析师', 'Bull Researcher': '多头研究员', 'Bear Researcher': '空头研究员',
    'Research Manager': '研究主管', 'Trader': '交易代理', 'Aggressive Analyst': '激进风险分析师',
    'Conservative Analyst': '保守风险分析师', 'Neutral Analyst': '中立风险分析师', 'Portfolio Manager': '投资组合经理' };
  var NODE_ROLE = {
    'Fundamentals Analyst': 'ta-fundamentals', 'Social Analyst': 'ta-sentiment',
    'News Analyst': 'ta-news', 'Market Analyst': 'ta-technical',
    'Bull Researcher': 'ta-bull', 'Bear Researcher': 'ta-bear',
    'Research Manager': 'ta-research-manager', 'Trader': 'ta-trader',
    'Aggressive Analyst': 'ta-risk-aggressive', 'Conservative Analyst': 'ta-risk-conservative',
    'Neutral Analyst': 'ta-risk-neutral', 'Portfolio Manager': 'ta-portfolio-manager'
  };
  var ROLE_LABEL = {};
  TEAMS.forEach(function (team) { team.roles.forEach(function (role) { ROLE_LABEL[role[0]] = role[1]; }); });
  var ORBIT = {
    'ta-fundamentals': { short: '基本面', ring: 0, angle: -90, tone: 'analyst' },
    'ta-sentiment': { short: '情绪', ring: 0, angle: 0, tone: 'analyst' },
    'ta-news': { short: '新闻', ring: 0, angle: 90, tone: 'analyst' },
    'ta-technical': { short: '技术', ring: 0, angle: 180, tone: 'analyst' },
    'ta-bull': { short: '多头', ring: 1, angle: -45, tone: 'research' },
    'ta-bear': { short: '空头', ring: 1, angle: 45, tone: 'research' },
    'ta-research-manager': { short: '主管', ring: 1, angle: 135, tone: 'research' },
    'ta-trader': { short: '交易', ring: 1, angle: 225, tone: 'trader' },
    'ta-risk-aggressive': { short: '激进', ring: 2, angle: -90, tone: 'risk' },
    'ta-risk-conservative': { short: '保守', ring: 2, angle: 0, tone: 'risk' },
    'ta-risk-neutral': { short: '中立', ring: 2, angle: 90, tone: 'risk' },
    'ta-portfolio-manager': { short: '经理', ring: 2, angle: 180, tone: 'portfolio' }
  };
  var ORBIT_RADII = [20, 30.5, 41];
  var CARD_RUNS = Object.create(null);
  var TERMINAL = { complete: true, partial: true, failed: true, cancelled: true };
  var TICKER = /^(?:[0-9]{6}(?:\.(?:SS|SZ|SH))?|[0-9]{4,5}\.HK|[A-Za-z][A-Za-z0-9.\-]{0,11})$/i;

  function text(value) { return typeof value === 'string' ? value : ''; }
  function count(value) { return typeof value === 'number' && isFinite(value) && value >= 0 ? Math.floor(value) : 0; }
  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }

  function roleState(run, role) {
    var item = run.roles && run.roles[role];
    return item && ROLE[item.status] ? item.status : 'pending';
  }

  function traceRole(item) {
    if (!item) return '';
    return item.kind === 'tool' ? (NODE_ROLE[item.node] || '') : (NODE_ROLE[item.name] || '');
  }

  function tracesFor(run, role) {
    var trace = Array.isArray(run.trace) ? run.trace : [];
    return trace.filter(function (item) { return traceRole(item) === role; });
  }

  function activeRole(run) {
    if (TERMINAL[run.status] || !Array.isArray(run.trace) || !run.trace.length) return '';
    // The latest trace may belong to an already-finished agent. Highlight the
    // most recent role that still has work in flight.
    for (var i = run.trace.length - 1; i >= 0; i--) {
      var role = traceRole(run.trace[i]);
      if (role && roleState(run, role) !== 'done' && roleState(run, role) !== 'disabled') return role;
    }
    return '';
  }

  function activityLabel(run, role) {
    var state = roleState(run, role);
    var item = run.roles && run.roles[role] || {};
    if (state === 'done') {
      var size = text(item.report).length;
      return '已完成' + (size ? ' · 报告 ' + size + ' 字' : '');
    }
    var trace = tracesFor(run, role);
    var last = trace[trace.length - 1];
    if (last) {
      if (last.kind === 'tool') return '工具 · ' + text(last.name) + (last.status === 'error' ? '（失败）' : '');
      return (NODE_NAMES[last.name] || text(last.name)) + ' · ' + (last.status === 'error' ? '失败' : '完成');
    }
    if (state === 'running') return '正在调度';
    if (state === 'pending') return '等待调度';
    return ROLE[state] || '等待';
  }

  function networkHtml(run) {
    var roles = run.roles && typeof run.roles === 'object' ? run.roles : {};
    var done = 0, total = 0;
    TEAMS.forEach(function (team) {
      team.roles.forEach(function (role) {
        var state = roleState(run, role[0]);
        if (state !== 'disabled') total++;
        if (state === 'done') done++;
      });
    });
    total = total || 12;
    var active = activeRole(run);
    var live = !TERMINAL[run.status];
    var activeLabel = active ? ROLE_LABEL[active] : '';
    var nodes = TEAMS.reduce(function (all, team) { return all.concat(team.roles); }, []).map(function (role) {
      var meta = ORBIT[role[0]] || { short: role[1].slice(0, 2), ring: 0, angle: 0, tone: 'analyst' };
      var angle = meta.angle * Math.PI / 180;
      var radius = ORBIT_RADII[meta.ring] || 20;
      var x = 50 + Math.cos(angle) * radius;
      var y = 50 + Math.sin(angle) * radius;
      var state = roleState(run, role[0]);
      var align = x < 25 ? 'left' : x > 75 ? 'right' : 'center';
      return '<button type="button" class="ar-agent ar-agent-' + state + (active === role[0] ? ' is-active' : '') +
        ' ar-orbit-node" data-agent-role="' + TA.esc(role[0]) + '" data-tone="' + TA.esc(meta.tone) +
        '" data-align="' + align + '" style="--x:' + x.toFixed(2) + '%;--y:' + y.toFixed(2) + '%;" aria-expanded="false" title="' +
        TA.esc(role[1]) + ' · ' + TA.esc(activityLabel(run, role[0])) + '">' +
        '<span class="ar-orbit-avatar"><span class="ar-orbit-initial">' + TA.esc(meta.short) + '</span><i class="ar-agent-dot"></i></span>' +
        '<span class="ar-orbit-label"><b>' + TA.esc(role[1]) + '</b><em class="ar-agent-activity">' +
        TA.esc(activityLabel(run, role[0])) + '</em></span></button>';
    }).join('');
    var teams = TEAMS.map(function (team) {
      var count = team.roles.filter(function (role) { return roleState(run, role[0]) === 'done'; }).length;
      return '<span class="ar-orbit-legend-row" data-tone="' + (ORBIT[team.roles[0][0]] || {}).tone + '"><i></i><b>' +
        TA.esc(team.name) + '</b><small>' + count + '/' + team.roles.length + '</small></span>';
    }).join('');
    var subtitle = !live
      ? (done === total ? '全部 Agent 已完成，点击头像查看完整报告与执行轨迹。' : '本轮已结束，部分 Agent 未产出报告。')
      : (activeLabel ? activeLabel + '正在执行，其他 Agent 保持在线。' : '研究任务正在排队，Agent 即将上线。');
    var statusLabel = live ? 'LIVE' : 'ARCHIVED';
    return '<div class="ar-network"><section class="ar-orbit" aria-label="多智能体协同运行图">' +
      '<div class="ar-network-head"><div><span class="ar-network-eyebrow">MULTI-AGENT ORCHESTRATION</span><b>多智能体协同</b></div>' +
        '<div class="ar-orbit-status"><span class="ar-orbit-live' + (live ? '' : ' is-archived') + '"><i></i>' + statusLabel + '</span>' +
        '<span class="ar-network-count">' + done + ' / ' + total + '</span></div></div>' +
      '<div class="ar-orbit-layout"><div class="ar-orbit-main">' +
        '<div class="ar-orbit-stage"><div class="ar-orbit-grid" aria-hidden="true"></div>' +
          '<div class="ar-orbit-rings" aria-hidden="true"><i class="ar-orbit-ring r1"></i><i class="ar-orbit-ring r2"></i><i class="ar-orbit-ring r3"></i></div>' +
          '<div class="ar-orbit-core" aria-hidden="true"><span class="ar-orbit-core-halo"></span><span class="ar-orbit-core-orb">✦</span><small>ORCHESTRATE</small></div>' +
          nodes +
        '</div>' +
        '<div class="ar-orbit-copy"><span class="ar-orbit-copy-eyebrow">WORK TOGETHER, LIVE</span><h3>' +
          (live ? '在同一个研究现场协同' : '一次完整的研究协同') + '</h3><p>' + TA.esc(subtitle) + '</p></div>' +
      '</div><aside class="ar-orbit-aside"><div class="ar-orbit-inspector-title"><span>AGENT INSPECTOR</span><small>成员报告 / 工具轨迹</small></div>' +
        '<div class="ar-agent-empty" data-agent-empty><b>选择一位 Agent</b><p>点击轨道上的头像，查看该角色的成员报告、工具调用与执行轨迹。模型内部思维链不展示。</p>' +
          '<div class="ar-orbit-legend">' + teams + '</div></div>' +
        '<div class="ar-agent-drawer" data-agent-drawer hidden></div></aside></div></section></div>';
  }

  function agentPanelHtml(runId, role) {
    var run = CARD_RUNS[runId];
    var label = ROLE_LABEL[role];
    if (!run || !label) return '';
    var state = roleState(run, role);
    var item = run.roles && run.roles[role] || {};
    var report = text(item.report);
    var trace = tracesFor(run, role);
    var stateLabel = state === 'done'
      ? '已完成' + (report.length ? ' · 报告 ' + report.length + ' 字' : '')
      : (ROLE[state] || state);
    var html = '<div class="ar-agent-detail"><div class="ar-agent-detail-head"><div><span class="ar-agent-detail-eyebrow">AGENT DETAIL</span>' +
      '<b>' + TA.esc(label) + '</b><small>' + TA.esc(stateLabel) + '</small></div>' +
      '<button type="button" class="ar-agent-close" data-agent-close aria-label="关闭角色详情">&times;</button></div>';
    if (report) {
      html += '<div class="ar-agent-detail-report ag-answer-body ag-markdown">' + TA.markdown.render(report) + '</div>';
    } else {
      html += '<p class="ar-agent-detail-empty">' + (TERMINAL[run.status] ? '本轮没有产出这位角色的报告正文。' :
        '这个角色正在等待或执行，报告尚未产出。') + ' 模型内部思维链不展示，下面是已记录的工具与节点轨迹。</p>';
    }
    if (trace.length) {
      html += '<div class="ar-agent-detail-trace"><b>工具与节点轨迹</b><ol>' + trace.slice(-24).map(function (item) {
        var name = item.kind === 'tool' ? '工具 · ' + text(item.name) : (NODE_NAMES[item.name] || text(item.name));
        return '<li class="ar-trace-' + (item.status === 'error' ? 'error' : 'ok') + '"><span>' + TA.esc(name) + '</span>' +
          (item.input ? '<small>' + TA.esc(item.input) + '</small>' : '') + '<em>' +
          (count(item.ms) ? (count(item.ms) / 1000).toFixed(1) + ' 秒' : '') +
          (item.kind === 'tool' && typeof item.outputChars === 'number' ? ' · ' + count(item.outputChars) + ' 字' : '') +
          (item.status === 'error' ? ' · 失败' : '') + '</em></li>';
      }).join('') + '</ol></div>';
    } else {
      html += '<p class="ar-agent-detail-empty">尚未记录到这位角色的工具或节点轨迹。</p>';
    }
    return html + '</div>';
  }

  function overviewHtml(run) {
    var ov = run.overview;
    if (!ov || typeof ov !== 'object' || !text(ov.conclusion)) return '';
    var limited = ov.limited === true;
    var evidence = Array.isArray(ov.keyEvidence) ? ov.keyEvidence.filter(function (x) { return typeof x === 'string'; }) : [];
    var risks = Array.isArray(ov.risks) ? ov.risks.filter(function (x) { return typeof x === 'string'; }) : [];
    var watch = Array.isArray(ov.watch) ? ov.watch.filter(function (x) { return typeof x === 'string'; }) : [];
    var rating = text(ov.ratingLabel) || RATINGS[run.rating] || '';
    var html = '<section class="ar-overview' + (limited ? ' limited' : '') + '" aria-label="研究总览">' +
      '<div class="ar-overview-head"><span class="ar-overview-eyebrow">研究总览</span>' +
        (rating ? '<span class="ar-overview-rating">最终评级：' + TA.esc(rating) + '</span>' : '') +
        (limited ? '<span class="ar-overview-flag">研究受限</span>' : '') + '</div>' +
      '<p class="ar-overview-conclusion">' + TA.esc(text(ov.conclusion)) + '</p>' +
      '<div class="ar-overview-grid">' +
        '<div class="ar-overview-block"><b>' + (limited ? '关键依据（模型表述，未核验）' : '关键依据') + '</b>' + (evidence.length
          ? '<ul>' + evidence.map(function (item) { return '<li>' + TA.esc(item) + '</li>'; }).join('') + '</ul>'
          : '<p>来源没有留下可提炼的关键依据；请查看成员报告。</p>') + '</div>' +
        '<div class="ar-overview-block"><b>主要风险</b>' + (risks.length
          ? '<ul>' + risks.map(function (item) { return '<li>' + TA.esc(item) + '</li>'; }).join('') + '</ul>'
          : '<p>来源没有留下明确的风险段落；不能把缺少表述当作没有风险。</p>') + '</div>' +
        '<div class="ar-overview-block"><b>资料完整性与结论边界</b><p>' + TA.esc(text(ov.coverage) || '未记录资料完整性。') + '</p></div>' +
        '<div class="ar-overview-block"><b>后续应关注</b>' + (watch.length
          ? '<ul>' + watch.map(function (item) { return '<li>' + TA.esc(item) + '</li>'; }).join('') + '</ul>'
          : '<p>来源没有给出明确的后续观察事项。</p>') + '</div>' +
      '</div>' +
      (ov.limited ? '<p class="ar-overview-alert">' +
        (count(ov.dataGaps) ? '资料缺口 ' + count(ov.dataGaps) + ' 处：' : '研究资料不完整：') +
        '评级只是模型基于当前可见资料的观点，不能作为交易依据；请先看下方数据缺口和完整研究判断。</p>' : '') +
      (ov.historicalFallback ? '<p class="ar-overview-note">历史报告缺少结构化总览，已从保存的经理判断与成员报告正文提炼；未新增事实或数据。</p>' : '') +
      (ov.notice ? '<p class="ar-overview-note">' + TA.esc(text(ov.notice)) + '</p>' : '') +
      '</section>';
    return html;
  }

  function cardHtml(run, index) {
    if (!run || typeof run !== 'object' || typeof run.id !== 'string') {
      return '<div class="ag-answer-title">专家团研究</div><p>运行记录不可用。</p>';
    }
    CARD_RUNS[run.id] = run;
    var roles = run.roles && typeof run.roles === 'object' ? run.roles : {};
    var done = 0, total = 0;
    TEAMS.forEach(function (team) {
      team.roles.forEach(function (r) {
        var state = roles[r[0]] && roles[r[0]].status;
        if (state !== 'disabled') total++;
        if (state === 'done') done++;
      });
    });
    total = total || 12;
    var status = STATUS[run.status] ? run.status : 'running';
    var usage = run.usage || {};
    var limits = run.limits || {};
    var html = '<div class="ar-card" data-run-card="' + TA.esc(run.id) + '"><div class="ar-head"><div><div class="ag-answer-title">完整投研专家团 · ' +
      TA.esc(text(run.ticker)) + '</div><small>截至 ' + TA.esc(text(run.tradeDate)) + ' · ' + TA.esc(text(run.modelName)) +
      ' · TradingAgents ' + TA.esc(text(run.tradingAgentsVersion) || '') + '</small></div><span class="ar-status ar-status-' + status + '">' +
      STATUS[status] + '</span></div><div class="ar-progress" role="progressbar" aria-valuemin="0" aria-valuemax="' + total + '" aria-valuenow="' + done +
      '"><i style="width:' + Math.round(done / total * 100) + '%"></i></div><p class="ar-meta">已完成 ' + done + ' / ' + total + ' 个角色' +
      (total < 12 ? '（' + (12 - total) + ' 位分析师已停用）' : '') + ' · 模型调用 ' +
      count(usage.modelCalls) + ' / ' + (count(usage.limit) || 60) + ' 次' + (count(usage.inputTokens) ? ' · 约 ' +
      (count(usage.inputTokens) + count(usage.outputTokens)) + ' tokens' : '') + '</p>';
    if (count(limits.outputTokensPerCall) && count(limits.timeoutSeconds)) {
      html += '<p class="ar-meta">请求输出上限 ' + count(limits.outputTokensPerCall) + ' Token/次 · 时限 ' +
        Math.ceil(limits.timeoutSeconds / 60) + ' 分钟' + (count(limits.totalTokens) ? ' · 总 Token 上限 ' + count(limits.totalTokens) : '') + ' · 费用未知' +
        (count(run.elapsedSeconds) ? ' · 已用时 ' + count(run.elapsedSeconds) + ' 秒' : '') + '</p>';
    }
    html += networkHtml(run);
    html += overviewHtml(run);
    html += TEAMS.map(function (team) {
      return '<div class="ar-team"><b>' + team.name + '</b>' + team.roles.map(function (r) {
        var item = roles[r[0]] || {}, state = ROLE[item.status] ? item.status : 'pending';
        var label = '<span class="ar-role-name">' + r[1] + '</span><span class="ar-role-state ar-role-' + state + '">' + ROLE[state] + '</span>';
        return state === 'done' && text(item.report)
          ? '<details class="ar-role" data-role="' + r[0] + '"><summary>' + label + '</summary><div class="ag-answer-body ag-markdown">' + TA.markdown.render(item.report) + '</div></details>'
          : '<div class="ar-role ar-role-row">' + label + '</div>';
      }).join('') + '</div>';
    }).join('');
    if (run.rating || text(run.decision)) {
      var ov = run.overview && typeof run.overview === 'object' ? run.overview : {};
      var ratingLabel = run.rating ? (RATINGS[run.rating] || run.rating) : '未给出评级';
      html += '<div class="ar-decision"><b>投资组合经理的研究判断：' + TA.esc(ratingLabel) + '</b>' +
        (ov.limited ? '<p class="ar-decision-warning">本次资料不完整' +
          (count(ov.dataGaps) ? '（' + count(ov.dataGaps) + ' 处缺口）' : '') +
          '：评级仅供参考，不能当作完整证据下的交易结论。</p>' : '') +
        '<small>研究产物，不是交易指令；评级由模型生成，请结合来源自行判断。</small>' +
        (text(run.decision) ? '<details class="ar-decision-full" open><summary>查看经理原始判断（未改写）</summary>' +
          '<div class="ag-answer-body ag-markdown">' + TA.markdown.render(text(run.decision)) + '</div></details>' : '') +
        '</div>';
    }
    if (run.error && run.error.message) {
      html += '<div class="ag-answer-error" role="alert"><div class="ag-answer-title">' + (status === 'partial' ? '研究未全部完成' : '研究未完成') +
        '</div><p>' + TA.esc(text(run.error.message)) + '</p></div>';
    }
    var sources = Array.isArray(run.dataSources) ? run.dataSources.filter(function (s) { return typeof s === 'string'; }) : [];
    if (sources.length) {
      html += '<div class="ag-chat-sources"><b>数据来源</b>' + sources.map(function (s) { return '<span>' + TA.esc(s) + '</span>'; }).join('') + '</div>';
    }
    var gaps = Array.isArray(run.dataGaps) ? run.dataGaps.filter(function (g) { return g && typeof g.reason === 'string'; }) : [];
    if (gaps.length) {
      html += '<details class="ar-gaps"' + (TERMINAL[status] ? ' open' : '') + '><summary>资料缺口 ' + gaps.length +
        ' 处 · 相关结论需谨慎</summary><ul>' + gaps.slice(0, 20).map(function (g) {
          return '<li><b>' + TA.esc(text(g.tool) || '数据工具') + '</b>' + (text(g.input) ? '<small>' + TA.esc(g.input) + '</small>' : '') +
            '<span>' + TA.esc(g.reason) + '</span></li>';
        }).join('') + '</ul><small>由工具返回内容自动识别，可能有误报；角色报告齐全不代表资料齐全。</small></details>';
    }
    var trace = Array.isArray(run.trace) ? run.trace.filter(function (t) { return t && typeof t.name === 'string'; }) : [];
    if (trace.length) {
      html += '<details class="ar-trace"><summary>执行轨迹 · ' + trace.length + ' 步</summary><ol>' + trace.slice(-120).map(function (t) {
        var name = t.kind === 'tool' ? '工具 · ' + t.name : (NODE_NAMES[t.name] || t.name);
        return '<li class="ar-trace-' + (t.status === 'error' ? 'error' : 'ok') + '"><span>' + TA.esc(name) + '</span>' +
          (t.input ? '<small>' + TA.esc(t.input) + '</small>' : '') + '<em>' + (count(t.ms) ? (count(t.ms) / 1000).toFixed(1) + ' 秒' : '') +
          (t.kind === 'tool' && typeof t.outputChars === 'number' ? ' · ' + count(t.outputChars) + ' 字' : '') + (t.status === 'error' ? ' · 失败' : '') + '</em></li>';
      }).join('') + '</ol></details>';
    }
    if (!TERMINAL[status]) html += '<button type="button" class="ar-cancel" data-cancel-run="' + TA.esc(run.id) + '">停止研究</button>';
    else if (done) html += '<button type="button" class="ar-followup" data-followup-run="' + TA.esc(run.id) + '" data-followup-label="' +
      TA.esc(text(run.ticker)) + '">' + TA.icon('message', 'sm') + '基于此报告追问</button>';
    return html + '</div>';
  }

  TA.agentResearch = {
    TEAM_ID: 'full-research',
    isTeam: function (executor) { return !!executor && executor.type === 'team' && executor.id === 'full-research'; },
    isTerminal: function (run) { return !!run && !!TERMINAL[run.status]; },
    validTicker: function (value) { return TICKER.test(String(value || '').trim()); },
    today: today,
    cardHtml: cardHtml,
    agentPanelHtml: agentPanelHtml
  };
})(window);
