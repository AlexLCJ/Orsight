/* Marketplace cards and source-backed Agent definition inspector. */
(function (global) {
  'use strict';
  var TA = global.TA,
    esc = TA.esc,
    icon = TA.icon;
  var GROUPS = { analysts: '分析师', researchers: '研究员', trading: '交易员', risk: '风控', default: '独立 Agent' };
  var MARKS = {
    'ta-news': '闻',
    'ta-fundamentals': '研',
    'ta-sentiment': '情',
    'ta-technical': '技',
    'ta-bull': '多',
    'ta-bear': '空',
    'ta-research-manager': '策',
    'ta-trader': '交',
    'ta-risk-aggressive': '进',
    'ta-risk-conservative': '稳',
    'ta-risk-neutral': '衡',
    'ta-portfolio-manager': '组',
    'default-assistant': '问'
  };
  var TOOL_ICONS = {
    get_news: 'newspaper',
    get_global_news: 'globe',
    get_macro_indicators: 'barChart',
    get_prediction_markets: 'eye',
    get_fundamentals: 'briefcase',
    get_balance_sheet: 'scale',
    get_cashflow: 'trendingUp',
    get_income_statement: 'barChart2',
    get_insider_transactions: 'users',
    get_stock_data: 'activity',
    get_indicators: 'sliders',
    get_verified_market_snapshot: 'shield',
    fetch_stocktwits_messages: 'message',
    fetch_reddit_posts: 'users'
  };
  var FLOW = {
    analysts: ['研究任务', '分析师', '研究员'],
    researchers: ['分析报告', '多空讨论', '研究主管', '交易员'],
    trading: ['研究计划', '交易员', '风控讨论'],
    risk: ['交易计划', '风险讨论', '投资组合经理'],
    default: ['问题与资料', '模型回答', '用户会话']
  };
  function path(e, tab) {
    return '#/agent/market/' + e.kind + '/' + e.id + (tab ? '?view=' + tab : '');
  }
  function group(e) {
    return e.blueprint
      ? e.blueprint.group
      : e.teams && e.teams[0]
        ? e.teams[0].id
        : e.teamIds && e.teamIds[0]
          ? e.teamIds[0]
          : GROUPS[e.id]
            ? e.id
            : 'default';
  }
  function portrait(e) {
    return (
      '<span class="ad-avatar ad-avatar-' +
      esc(group(e)) +
      '" aria-hidden="true">' +
      (MARKS[e.id] ? '<span>' + MARKS[e.id] + '</span>' : icon(e.icon || 'bot')) +
      '<i></i></span>'
    );
  }
  function card(e, options) {
    options = options || {};
    var node = options.node,
      business = options.group,
      internal = !!e.executorTeamId;
    var subtitle = business
      ? 'TradingAgents · 业务组'
      : internal
        ? 'TradingAgents · ' + GROUPS[group(e)]
        : e.kind === 'teams'
          ? '多 Agent 协作'
          : e.kind === 'agents'
            ? '独立 Agent'
            : { skills: '研究方法', mcp: '连接器', tools: '数据工具' }[e.kind];
    var attrs = node
      ? 'data-work-node="model" aria-pressed="' + (options.selected !== false) + '"'
      : business
        ? 'data-network-group="' + e.id + '" aria-pressed="' + !!options.selected + '"'
        : 'href="' + esc(path(e) + (options.suffix || (internal ? '?fromTeam=' + e.executorTeamId : ''))) + '"';
    var tag = node || business ? 'button' : 'a';
    var label = business ? '展开' : '使用';
    var use = business
      ? 'data-network-group="' + e.id + '"'
      : 'data-design-use="' + e.id + '" data-design-kind="' + e.kind + '"';
    var usable =
      (internal && e.status !== 'disabled') ||
      (e.available && e.selectable && (e.kind === 'agents' || e.kind === 'teams'));
    var tags = business
      ? (e.outputs || []).slice(0, 1)
      : e.kind === 'teams'
        ? ['股票研究', '4 个业务组']
        : e.kind === 'agents'
          ? [internal ? '团队成员' : '问答与资料检索']
          : [e.statusLabel || '已登记'];
    return (
      '<article class="ad-card' +
      (node ? ' ad-card-node' : '') +
      (business ? ' ad-card-group' : '') +
      '" data-entry-id="' +
      e.id +
      '">' +
      '<' +
      tag +
      ' class="ad-card-main" ' +
      attrs +
      (tag === 'button' ? ' type="button"' : '') +
      ' aria-label="查看' +
      esc(e.name) +
      '详情">' +
      '<span class="ad-card-head">' +
      portrait(e) +
      '<span class="ad-card-title"><b>' +
      esc(business ? GROUPS[e.id] : e.name) +
      '</b><small>' +
      esc(subtitle) +
      '</small></span></span>' +
      '<span class="ad-card-description">' +
      esc(e.summary) +
      '</span>' +
      (!node
        ? '<span class="ad-tags">' +
          tags
            .map(function (t) {
              return '<span>' + esc(t) + '</span>';
            })
            .join('') +
          '</span>'
        : '') +
      '</' +
      tag +
      '>' +
      (business || usable
        ? '<button type="button" class="ad-card-use" ' +
          use +
          ' aria-label="' +
          label +
          esc(e.name) +
          '"' +
          (internal ? ' title="通过 TradingAgents 团队使用"' : '') +
          '>' +
          label +
          '</button>'
        : '') +
      '<footer class="ad-card-foot">' +
      (node
        ? '<button type="button" data-agent-tab="prompt">' +
          icon('fileText', 'sm') +
          'Prompt ' +
          e.blueprint.blocks.length +
          '</button><button type="button" data-agent-tab="tools">' +
          icon('tool', 'sm') +
          '工具 ' +
          e.blueprint.tools.length +
          '</button>'
        : '<span>' +
          (business
            ? (e.memberIds || []).length + ' 位成员'
            : e.kind === 'teams'
              ? (e.memberIds || []).length + ' 位成员'
              : internal
                ? '随团队运行'
                : e.statusLabel || '已登记') +
          '</span><span class="ad-card-arrow">' +
          icon('arrowRight', 'sm') +
          '</span>') +
      '</footer></article>'
    );
  }
  function memberGrid(e, id) {
    var team = e.teams.filter(function (t) {
      return t.id === id;
    })[0];
    return (
      '<header class="ad-members-heading"><div><small>TEAM MEMBERS</small><h2>' +
      GROUPS[id] +
      '<span>' +
      team.memberIds.length +
      ' 位成员</span></h2></div><p>' +
      esc(team.summary) +
      '</p></header>' +
      '<div class="am-grid ad-member-grid">' +
      e.members
        .filter(function (m) {
          return team.memberIds.indexOf(m.id) >= 0;
        })
        .map(function (m) {
          return card(m);
        })
        .join('') +
      '</div>'
    );
  }
  function team(e, actions, status) {
    return (
      '<header class="ad-detail-heading"><div class="ad-title-lockup">' +
      portrait(e) +
      '<div><small>AGENT TEAM</small><h1>' +
      esc(e.name) +
      '</h1><p>' +
      esc(e.summary) +
      '</p></div></div><div class="ad-heading-actions">' +
      actions +
      '</div></header>' +
      '<section class="ad-team-network" aria-label="TradingAgents 团队网络"><header class="ad-section-heading"><h2>' +
      icon('gitBranch', 'sm') +
      '团队编排</h2><span>4 个业务组 · 12 位成员</span></header>' +
      '<div class="ad-team-root"><span>' +
      icon('gitBranch') +
      '</span><b>TradingAgents</b><small>研究任务</small></div><svg class="ad-team-wires" viewBox="0 0 1000 65" preserveAspectRatio="none" aria-hidden="true">' +
      e.teams
        .map(function (t, i) {
          var x = 125 + i * 250;
          return (
            '<path class="' +
            (i === 0 ? 'is-selected' : '') +
            '" data-network-wire="' +
            t.id +
            '" d="M500 0 C500 32 ' +
            x +
            ' 22 ' +
            x +
            ' 65"/>'
          );
        })
        .join('') +
      '</svg>' +
      '<div class="ad-group-grid">' +
      e.teams
        .map(function (t) {
          return card(t, { group: true, selected: t.id === 'analysts' });
        })
        .join('') +
      '</div><p class="ad-flow-caption">' +
      icon('arrowRight', 'sm') +
      '收集证据 <span>→</span> 多空讨论 <span>→</span> 交易计划 <span>→</span> 风险复核</p></section>' +
      '<section id="amTeamMembers" aria-live="polite">' +
      memberGrid(e, 'analysts') +
      '</section><details class="ad-source"><summary>团队说明与来源</summary><p>' +
      esc(e.description) +
      '</p><p>' +
      esc(e.source.name) +
      ' · ' +
      esc(e.source.version) +
      '</p></details>'
    );
  }
  function miniNode(key, title, subtitle, contents) {
    return (
      '<button type="button" class="ad-node ad-node-' +
      key +
      '" data-work-node="' +
      key +
      '" aria-pressed="false">' +
      contents +
      '<b>' +
      esc(title) +
      '</b><small>' +
      esc(subtitle) +
      '</small></button>'
    );
  }
  function documentIcon(report) {
    return (
      '<span class="ad-document' +
      (report ? ' ad-report' : '') +
      '"><span><i>' +
      (report ? 'REPORT' : 'PROMPT') +
      '</i>' +
      icon(report ? 'barChart' : 'fileText', 'sm') +
      '</span><i></i><i></i><i></i>' +
      (report ? '<span class="ad-report-bars"><i></i><i></i><i></i><i></i></span>' : '<em>{ context }</em>') +
      '</span>'
    );
  }
  function toolNode(t, style, selected) {
    return (
      '<button type="button" class="ad-tool-node" data-work-node="tool:' +
      t.id +
      '" aria-pressed="' +
      !!selected +
      '"' +
      (style ? ' style="' + style + '"' : '') +
      '><span class="ad-tool-socket">' +
      icon(TOOL_ICONS[t.id] || 'tool') +
      '</span><b>' +
      esc(t.name) +
      '</b><code>' +
      esc(t.id) +
      '</code></button>'
    );
  }
  function wire(key, d, extra) {
    return '<path data-work-wire="' + key + '" d="' + d + '"' + (extra || '') + '/>';
  }
  function workflow(e) {
    var seq = FLOW[group(e)];
    return (
      '<button class="ad-handoff" type="button" data-work-node="workflow">' +
      icon('gitBranch', 'sm') +
      seq
        .map(function (t) {
          return '<span' + (t === GROUPS[group(e)] ? ' class="current"' : '') + '>' + esc(t) + '</span>';
        })
        .join(icon('chevronRight', 'sm')) +
      '</button>'
    );
  }
  function canvasControls() {
    return (
      '<div class="ad-canvas-toolbar"><span>横向滑动查看编排</span><div><button type="button" data-canvas-zoom="out" aria-label="缩小画布">' +
      icon('minus', 'sm') +
      '</button><button type="button" data-canvas-zoom="reset" aria-label="居中并恢复原始大小">100%</button><button type="button" data-canvas-zoom="in" aria-label="放大画布">' +
      icon('plus', 'sm') +
      '</button><button type="button" data-canvas-zoom="fit" aria-label="适应画布">' +
      icon('crosshair', 'sm') +
      '</button></div></div>'
    );
  }
  function ready(page) {
    page.querySelectorAll('.ad-canvas-scroll').forEach(function (viewport) {
      var canvas = viewport.querySelector('.ad-canvas');
      canvas.style.width = Math.max(viewport.clientWidth, 700) + 'px';
      viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2;
    });
  }
  function flow(e) {
    var d = e.blueprint,
      loop = d.mode === 'tool-loop',
      pre = d.mode === 'prefetch';
    var input = d.group === 'default' ? '问题与材料' : '研究上下文';
    var folder =
      '<span class="ad-folder"><i></i><span>' +
      icon('inbox') +
      '<code>{' +
      (d.group === 'default' ? 'question' : 'instrument') +
      '}<br>{' +
      (d.group === 'default' ? 'context' : 'trade_date') +
      '}</code></span></span>';
    var paths =
      wire('input', 'M166 258L326 258') + wire('prompt', 'M450 150L450 188') + wire('output', 'M574 258L746 258');
    if (loop)
      paths +=
        d.tools
          .map(function (t, i) {
            var x = ((i + 0.5) * 900) / d.tools.length;
            return wire('tool:' + t.id, 'M450 346 C450 385 ' + x + ' 376 ' + x + ' 405');
          })
          .join('') +
        wire(
          'return',
          'M825 468L825 510Q825 522 813 522L615 522Q603 522 603 510L603 292L574 292',
          ' class="ad-loop-wire"'
        );
    if (pre)
      paths +=
        wire('prefetch', 'M104 290L104 370Q104 385 119 385L788 385', ' class="ad-prefetch-wire"') +
        d.tools
          .map(function (t, i) {
            var x = ((i + 0.5) * 900) / d.tools.length;
            return (
              wire('tool:' + t.id, 'M' + x + ' 405L' + x + ' 385') +
              wire('prefetch-result', 'M' + x + ' 492L' + x + ' 525', ' class="ad-prefetch-wire"')
            );
          })
          .join('') +
        wire(
          'prefetch-result',
          'M112 525L788 525L788 82Q788 70 776 70L492 70',
          ' class="ad-prefetch-wire ad-prefetch-return"'
        );
    return (
      '<div class="ad-editor-layout"><section class="ad-viewport"><div class="ad-canvas-scroll" tabindex="0" aria-label="编排画布，可横向滚动"><div class="ad-canvas ad-flow-canvas" aria-label="Agent 编排逻辑"><div class="ad-canvas-label">' +
      icon('gitBranch', 'sm') +
      '编排定义<span>点击节点查看详情</span></div><svg class="ad-wires" viewBox="0 0 900 570" preserveAspectRatio="none" aria-hidden="true">' +
      paths +
      '</svg>' +
      miniNode(
        'input',
        input,
        d.group === 'default' ? '问题 · 历史消息 · 附加资料' : '证券身份 · 研究日期 · 上游材料',
        folder
      ) +
      miniNode('prompt', '提示词组装', d.blocks.length + ' 个组成模块', documentIcon(false)) +
      '<div class="ad-model-node"><i class="ad-port-in"></i><i class="ad-port-out"></i>' +
      card(e, { node: true }) +
      '</div>' +
      miniNode('output', e.outputs[0], d.reportKey, documentIcon(true)) +
      '<span class="ad-edge-label ad-output-label">' +
      (loop ? '完成分析' : '生成内容') +
      '</span>' +
      (loop || pre
        ? '<span class="ad-edge-label ad-tool-label">' +
          (loop ? 'tool_calls' : '资料预取') +
          '</span><div class="ad-flow-tools" style="--tool-count:' +
          d.tools.length +
          '">' +
          d.tools
            .map(function (t) {
              return toolNode(t);
            })
            .join('') +
          '</div><p class="ad-canvas-note">' +
          (loop ? 'ToolMessage 返回模型，继续分析或输出报告' : '工作流先取资料，作为上下文交给模型') +
          '</p>'
        : workflow(e)) +
      '</div></div>' +
      canvasControls() +
      '</section><aside class="ad-inspector" id="adInspector" aria-live="polite">' +
      inspector(e, 'model') +
      '</aside></div>'
    );
  }
  function values(items) {
    return (
      '<div class="ad-values">' +
      items
        .map(function (v) {
          return '<span>' + esc(v) + '</span>';
        })
        .join('') +
      '</div>'
    );
  }
  function ports(tool) {
    if (!tool.parameters.length) return '<p class="ad-muted">按当前问题由服务端准备检索条件。</p>';
    var h = Math.max(120, tool.parameters.length * 37),
      sources = [true, false].filter(function (v) {
        return tool.parameters.some(function (p) {
          return p.injected === v;
        });
      });
    function sy(v) {
      return sources.length === 1 ? h / 2 : v ? h * 0.27 : h * 0.73;
    }
    return (
      '<div class="ad-port-map" style="height:' +
      h +
      'px"><svg viewBox="0 0 290 ' +
      h +
      '" preserveAspectRatio="none" aria-hidden="true">' +
      tool.parameters
        .map(function (p, i) {
          var y = i * 37 + 18;
          return (
            '<path class="' +
            (p.injected ? 'injected' : '') +
            '" d="M80 ' +
            sy(p.injected) +
            ' C100 ' +
            sy(p.injected) +
            ' 100 ' +
            y +
            ' 122 ' +
            y +
            '"/>'
          );
        })
        .join('') +
      '</svg>' +
      sources
        .map(function (v) {
          return (
            '<span class="ad-param-source ' +
            (v ? 'injected' : '') +
            '" style="top:' +
            (sy(v) - 10) +
            'px">' +
            icon(v ? 'layers' : 'bot', 'sm') +
            (v ? '研究任务' : '模型参数') +
            '</span>'
          );
        })
        .join('') +
      tool.parameters
        .map(function (p, i) {
          return (
            '<div class="ad-param" style="top:' +
            i * 37 +
            'px" title="' +
            esc(p.from || '模型在调用时生成') +
            '"><i></i><code>' +
            esc(p.name) +
            '</code><small>' +
            esc(p.type) +
            '</small></div>'
          );
        })
        .join('') +
      '</div>'
    );
  }
  function inspector(e, node) {
    var d = e.blueprint,
      key = node.split(':')[1],
      t = d.tools.filter(function (t) {
        return t.id === key;
      })[0];
    if (t)
      return (
        '<div class="ad-inspector-kicker">' +
        icon(TOOL_ICONS[t.id] || 'tool') +
        (d.mode === 'prefetch' ? '工作流资料预取' : '模型工具调用') +
        '</div><h2>' +
        esc(t.name) +
        '</h2><code class="ad-function">' +
        esc(t.id) +
        '()</code><p>' +
        esc(t.description.split('\n')[0]) +
        '</p>' +
        (t.condition ? '<p class="ad-condition">' + icon('gitBranch', 'sm') + esc(t.condition) + '</p>' : '') +
        '<h3>输入映射 <small>' +
        t.parameters.length +
        ' INPUTS</small></h3>' +
        ports(t) +
        '<h3>返回 <small>OUTPUT</small></h3><div class="ad-return">' +
        icon('fileText', 'sm') +
        '资料文本 ' +
        icon('arrowRight', 'sm') +
        icon('bot', 'sm') +
        '</div><p class="ad-muted">' +
        (d.mode === 'prefetch' ? '合入 Prompt，交给模型整理。' : '以 ToolMessage 返回当前 Agent。') +
        '</p><details class="ad-code-details"><summary>' +
        icon('code', 'sm') +
        '开发定义</summary><code>' +
        esc(t.source) +
        '</code><p>' +
        esc(t.description) +
        '</p></details>'
      );
    var title, copy, content;
    if (node === 'input') {
      title = '研究输入';
      copy = '本次任务传给当前 Agent 的上下文。';
      content = values(e.inputs);
    } else if (node === 'output') {
      title = e.outputs[0];
      copy = '当前节点完成后写回工作流。';
      content =
        values(e.outputs) + '<h3>状态字段</h3><code class="ad-function">' + esc(d.reportKey) + '</code>' + workflow(e);
    } else if (node === 'prompt') {
      title = '提示词组装';
      copy = '从当前代码读取模板，运行时填入本轮变量。';
      content =
        values(
          d.blocks.map(function (b) {
            return b.name;
          })
        ) +
        '<button type="button" class="ad-text-action" data-agent-tab="prompt">查看 Prompt ' +
        icon('arrowRight', 'sm') +
        '</button>';
    } else if (node === 'workflow') {
      title = GROUPS[d.group] + '工作流';
      copy = '当前角色的上下游协作。';
      content = workflow(e) + '<h3>输入与输出</h3>' + values(e.inputs.concat(e.outputs));
    } else {
      title = e.name;
      copy = e.summary;
      content =
        '<dl class="ad-facts"><div><dt>模型</dt><dd>' +
        esc(d.group === 'default' ? '对话中选择' : /manager/.test(e.id) ? '任务深度模型' : '任务快速模型') +
        '</dd></div><div><dt>调用方式</dt><dd>' +
        (d.mode === 'tool-loop' ? 'Tool calling' : d.mode === 'prefetch' ? '资料预取' : '报告协作') +
        '</dd></div><div><dt>工具依赖</dt><dd>' +
        d.tools.length +
        ' 个</dd></div><div><dt>Prompt</dt><dd>' +
        d.blocks.length +
        ' 个模块</dd></div></dl><h3>所属流程</h3>' +
        workflow(e) +
        '<button type="button" class="ad-text-action" data-agent-tab="prompt">查看 Prompt ' +
        icon('arrowRight', 'sm') +
        '</button>';
    }
    return (
      '<div class="ad-inspector-kicker">' +
      icon(
        node === 'model'
          ? 'bot'
          : node === 'prompt'
            ? 'fileText'
            : node === 'input'
              ? 'inbox'
              : node === 'output'
                ? 'fileText'
                : 'gitBranch'
      ) +
      ({ model: 'Agent 节点', input: '上下文', prompt: 'Prompt', output: '输出产物', workflow: '协作流程' }[node] ||
        'Agent') +
      '</div><h2>' +
      esc(title) +
      '</h2><p>' +
      esc(copy) +
      '</p>' +
      content +
      '<details class="ad-code-details"><summary>定义来源</summary><code>' +
      esc(d.source) +
      '</code></details>'
    );
  }
  function prompt(e, id, view) {
    var blocks = e.blueprint.blocks,
      b =
        blocks.filter(function (b) {
          return b.id === id;
        })[0] || blocks[0];
    function code(text) {
      return esc(text).replace(/\{([^{}]+)\}/g, '<mark>{$1}</mark>');
    }
    var toolbar =
      '<div class="ad-prompt-toolbar"><span>' +
      blocks.length +
      ' 个模块 <i>·</i> 上下文在运行时填入</span><div class="ad-segment"><button type="button" data-prompt-view="blocks" aria-pressed="' +
      (view !== 'raw') +
      '">组成</button><button type="button" data-prompt-view="raw" aria-pressed="' +
      (view === 'raw') +
      '">模板原文</button></div></div>';
    if (view === 'raw')
      return (
        toolbar +
        '<div class="ad-prompt-document"><small>组合模板 · 占位符尚未填入</small><pre>' +
        code(
          blocks
            .map(function (p) {
              return '[' + p.kind + ' · ' + p.name + ']\n' + p.text;
            })
            .join('\n\n')
        ) +
        '</pre></div>'
      );
    return (
      toolbar +
      '<div class="ad-prompt-layout"><nav class="ad-prompt-outline" aria-label="Prompt 组成">' +
      blocks
        .map(function (p, i) {
          return (
            '<button type="button" data-prompt-block="' +
            p.id +
            '" aria-pressed="' +
            (b.id === p.id) +
            '"><span>' +
            String(i + 1).padStart(2, '0') +
            '</span><span><b>' +
            esc(p.name) +
            '</b><small>' +
            esc(p.kind) +
            '</small></span>' +
            icon('chevronRight', 'sm') +
            '</button>'
          );
        })
        .join('') +
      '</nav><section class="ad-prompt-document"><div class="ad-document-heading"><span>' +
      esc(b.kind) +
      '</span>' +
      icon('fileText') +
      '</div><h2>' +
      esc(b.name) +
      '</h2><p>' +
      esc(b.summary) +
      '</p>' +
      (b.variables.length
        ? '<div class="ad-variables">' +
          b.variables
            .map(function (v) {
              return '<code>{' + esc(v) + '}</code>';
            })
            .join('') +
          '</div>'
        : '') +
      '<pre>' +
      code(b.text) +
      '</pre><footer>' +
      esc(b.source) +
      '</footer></section></div>'
    );
  }
  function tools(e) {
    var d = e.blueprint;
    if (!d.tools.length)
      return (
        '<div class="ad-dependencies"><header><small>WORKFLOW DEPENDENCIES</small><h2>从上游接收研究材料</h2><p>该角色通过报告和讨论上下文协作。</p></header>' +
        workflow(e) +
        '<div class="ad-dependency-inputs">' +
        e.inputs
          .map(function (v) {
            return '<span>' + icon('fileText') + esc(v) + '</span>';
          })
          .join('') +
        '</div><a href="#/agent/market/teams/full-research">查看 TradingAgents 团队 ' +
        icon('arrowRight', 'sm') +
        '</a></div>'
      );
    var positions = d.tools.map(function (t, i) {
      var a = ((-90 + (360 * i) / d.tools.length + (d.tools.length === 4 ? -45 : 0)) * Math.PI) / 180;
      return { t: t, x: 50 + 35 * Math.cos(a), y: 50 + 34 * Math.sin(a) };
    });
    return (
      '<div class="ad-editor-layout"><section class="ad-viewport"><div class="ad-canvas-scroll" tabindex="0" aria-label="编排画布，可横向滚动"><div class="ad-canvas ad-tools-canvas"><div class="ad-canvas-label">' +
      icon('link', 'sm') +
      '工具依赖<span>' +
      d.tools.length +
      ' 个接口</span></div><svg class="ad-wires" viewBox="0 0 900 570" preserveAspectRatio="none" aria-hidden="true">' +
      positions
        .map(function (p, index) {
          return wire(
            'tool:' + p.t.id,
            'M450 285 Q' + p.x * 9 + ' 285 ' + p.x * 9 + ' ' + p.y * 5.7,
            index === 0 ? ' class="is-selected"' : ''
          );
        })
        .join('') +
      '</svg><div class="ad-tool-hub">' +
      card(e, { node: true, selected: false }) +
      '</div>' +
      positions
        .map(function (p, index) {
          return toolNode(p.t, 'left:' + p.x + '%;top:' + p.y + '%', index === 0);
        })
        .join('') +
      '<p class="ad-canvas-note">' +
      (d.mode === 'prefetch' ? '工作流准备资料 → Agent' : 'Agent 选择工具 → 结果返回 Agent') +
      '</p></div></div>' +
      canvasControls() +
      '</section><aside class="ad-inspector" id="adInspector">' +
      inspector(e, 'tool:' + d.tools[0].id) +
      '</aside></div>'
    );
  }
  function agent(e, actions, view) {
    var d = e.blueprint,
      tab = ['prompt', 'tools'].indexOf(view) >= 0 ? view : 'flow';
    return (
      '<header class="ad-detail-heading"><div class="ad-title-lockup">' +
      portrait(e) +
      '<div><small>' +
      (d.group === 'default' ? 'ORSIGHT AGENT' : 'TRADINGAGENTS / ' + GROUPS[d.group]) +
      '</small><h1>' +
      esc(e.name) +
      '</h1><p>' +
      esc(e.summary) +
      '</p></div></div><div class="ad-heading-actions">' +
      actions +
      '</div></header><nav class="ad-tabs" aria-label="Agent 详情">' +
      [
        ['flow', 'gitBranch', '编排', ''],
        ['prompt', 'fileText', 'Prompt', d.blocks.length],
        ['tools', 'tool', '工具与依赖', d.tools.length]
      ]
        .map(function (t) {
          return (
            '<button type="button" data-agent-tab="' +
            t[0] +
            '" aria-selected="' +
            (tab === t[0]) +
            '">' +
            icon(t[1], 'sm') +
            t[2] +
            '<small>' +
            t[3] +
            '</small></button>'
          );
        })
        .join('') +
      '<span>' +
      (d.group === 'default' ? 'Pi' : 'LangGraph') +
      ' · 编排定义</span></nav><div id="adTabContent">' +
      (tab === 'prompt' ? prompt(e, '', 'blocks') : tab === 'tools' ? tools(e) : flow(e)) +
      '</div><footer class="ad-source"><span>' +
      esc(d.source) +
      '</span><span>源码模板 · 只读</span></footer>'
    );
  }
  function bind(page, getEntry) {
    var selectedBlock = '',
      tab = 'flow',
      promptView = 'blocks',
      stateId = '';
    function current() {
      var e = getEntry();
      if (e && stateId !== e.id) {
        stateId = e.id;
        selectedBlock = '';
        promptView = 'blocks';
      }
      return e;
    }
    function selection(node) {
      var e = current();
      if (!e || !e.blueprint) return;
      var inspectorEl = page.querySelector('#adInspector');
      if (inspectorEl) inspectorEl.innerHTML = inspector(e, node);
      page.querySelectorAll('[data-work-node]').forEach(function (n) {
        n.setAttribute('aria-pressed', String(n.getAttribute('data-work-node') === node));
      });
      page.querySelectorAll('[data-work-wire]').forEach(function (n) {
        n.classList.toggle('is-selected', n.getAttribute('data-work-wire') === node);
      });
    }
    function renderTab() {
      var e = current();
      if (!e || !e.blueprint) return;
      page.querySelector('#adTabContent').innerHTML =
        tab === 'prompt' ? prompt(e, selectedBlock, promptView) : tab === 'tools' ? tools(e) : flow(e);
      page.querySelectorAll('.ad-tabs [data-agent-tab]').forEach(function (n) {
        n.setAttribute('aria-selected', String(n.getAttribute('data-agent-tab') === tab));
      });
      ready(page);
      if (tab !== 'prompt')
        selection(tab === 'tools' && e.blueprint.tools.length ? 'tool:' + e.blueprint.tools[0].id : 'model');
    }
    TA.on(page, 'click', '[data-canvas-zoom]', function (_, button) {
      var viewport = button.closest('.ad-viewport').querySelector('.ad-canvas-scroll');
      var canvas = viewport.querySelector('.ad-canvas'),
        action = button.getAttribute('data-canvas-zoom');
      var scale = Number(canvas.getAttribute('data-scale') || 1);
      scale =
        action === 'fit'
          ? Math.min(1, viewport.clientWidth / parseFloat(canvas.style.width))
          : action === 'reset'
            ? 1
            : Math.max(0.4, Math.min(1.6, scale + (action === 'in' ? 0.1 : -0.1)));
      canvas.style.zoom = scale;
      canvas.setAttribute('data-scale', scale);
      viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2;
      button.closest('.ad-canvas-toolbar').querySelector('[data-canvas-zoom="reset"]').textContent =
        Math.round(scale * 100) + '%';
    });
    TA.on(page, 'click', '[data-work-node]', function (_, n) {
      selection(n.getAttribute('data-work-node'));
    });
    TA.on(page, 'click', '[data-agent-tab]', function (_, n) {
      tab = n.getAttribute('data-agent-tab');
      renderTab();
    });
    TA.on(page, 'click', '[data-prompt-block]', function (_, n) {
      current();
      selectedBlock = n.getAttribute('data-prompt-block');
      tab = 'prompt';
      renderTab();
    });
    TA.on(page, 'click', '[data-prompt-view]', function (_, n) {
      current();
      promptView = n.getAttribute('data-prompt-view');
      tab = 'prompt';
      renderTab();
    });
  }
  TA.agentDesign = {
    card: card,
    team: team,
    memberGrid: memberGrid,
    agent: agent,
    flow: flow,
    inspector: inspector,
    prompt: prompt,
    bind: bind,
    ready: ready
  };
})(window);
