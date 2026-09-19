/* ==========================================================
   pages/agent.js — M5 AI 交易 Agent
   五个页面：广场 / 对话式创建 / 配置 / 决策流水 / 表现追踪
   原则：可解释（决策看得到 数据·打分·风控·结论），AI 推理一律 pending 占位
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA, fmt = TA.fmt;
  var P = TA.pages = TA.pages || {};

  /* ---------------- 公共小工具 ---------------- */
  function getAgent(id) {
    return TA.store.agents().filter(function (a) { return a.id === id; })[0] ||
      TA.mock.agents().filter(function (a) { return a.id === id; })[0] || null;
  }
  function saveAgent(agent) {
    var list = TA.store.agents().map(function (a) { return a.id === agent.id ? agent : a; });
    if (!list.some(function (a) { return a.id === agent.id; })) list.push(agent);
    TA.store.saveAgents(list);
  }
  function ensureRisk(a) {
    a.risk = a.risk || {};
    if (a.risk.single === undefined) a.risk.single = 15;
    if (a.risk.industry === undefined) a.risk.industry = 30;
    if (a.risk.stop === undefined) a.risk.stop = 10;
    if (a.risk.dayLoss === undefined) a.risk.dayLoss = 3;
    if (a.risk.cash === undefined) a.risk.cash = 10;
    if (a.risk.maxTrade === undefined) a.risk.maxTrade = 3;
    if (!a.blacklist) a.blacklist = [];
    if (!a.factors) a.factors = [];
    if (!a.triggers) a.triggers = ['定时巡检', '信号触发'];
    return a;
  }
  function styleTagClass(style) {
    return { '稳健': 'green', '均衡': '', '进攻': 'red', '博弈': 'warn' }[style] || '';
  }
  function actionTagClass(act) {
    if (act === '买入' || act === '加仓') return 'red';
    if (act === '卖出' || act === '减仓') return 'green';
    return 'gray';
  }
  function scoreClass(v) {
    if (v >= 75) return 'good'; if (v >= 50) return 'warn'; return 'bad';
  }
  function POOLS() { return ['全市场', '沪深300', '中证500', '中证800', '创业板', '科创板', '自选清单', '同行业']; }
  function STYLES() { return ['稳健', '均衡', '进攻', '博弈']; }
  function FREQS() { return ['日', '周', '月']; }
  function TRIGGERS() { return ['定时巡检', '价格异动', '信号触发', '手动问询']; }

  function headWith(title, sub, actions) {
    return '<div class="page-head"><div class="ph-left">' +
      '<div class="page-title">' + title + '</div>' +
      '<div class="page-sub">' + sub + '</div></div>' +
      '<div class="page-actions">' + (actions || '') + '</div></div>';
  }
  function aiNotice() {
    return '<div class="notice mt16"><span class="n-icon">' + TA.icon('bot') + '</span>' +
      '<div><b>AI 能力待接入</b>：当前为界面与交互演示，模型推理接口留空，正式版接入后决策将由大模型驱动，且每一步都保留可追溯的证据链。</div></div>';
  }

  /* ==========================================================
     5.1 Agent 广场
     ========================================================== */
  P.agentSquare = function () {
    var mine = TA.store.agents();
    var square = TA.mock.agentSquare();

    var html =
      '<div class="crumbs"><a href="#/market/dashboard">行情</a><span class="sep">/</span><span>Agent 广场</span></div>' +
      headWith('Agent 广场',
        '挑一个模板直接使用，或对话式创建专属于你的交易 Agent',
        '<a class="btn btn-primary" href="#/agent/create">' + TA.icon('message') + '对话式创建</a>');

    html += '<div class="notice info"><span class="n-icon">' + TA.icon('info') + '</span>' +
      '<div>本模块所有 AI 推理能力<b>待接入</b>。当前展示界面骨架与完整交互，Agent 历史表现数据来自模拟，不构成投资建议。</div></div>';

    // 我的 Agent
    html += '<div class="ag-sec-title"><span>我的 Agent</span><span class="ag-sec-hint">' + mine.length + ' 个 · 点击卡片上的按钮管理</span></div>';
    if (!mine.length) {
      html += TA.ui.empty({
        icon: 'bot', title: '还没有属于你的 Agent',
        desc: '从下方广场挑一个模板「使用」，或用「对话式创建」描述你的投资习惯，几步即可生成一个。',
        action: '<a class="btn btn-primary" href="#/agent/create">对话式创建</a>'
      });
    } else {
      html += '<div class="ag-grid">' + mine.map(function (a) {
        ensureRisk(a);
        var on = a.status === 'on';
        return '<div class="ag-card" data-id="' + a.id + '">' +
          '<div class="agc-head">' +
            '<div class="agc-avatar">' + TA.esc(a.avatar || a.name.charAt(0)) + '</div>' +
            '<div class="agc-name"><div class="agc-t">' + TA.esc(a.name) +
              '<span class="tag ' + styleTagClass(a.style) + ' ml8">' + a.style + '</span></div>' +
              '<div class="text-xs muted mt4">' + TA.esc(a.desc || '') + '</div></div>' +
            '<label class="switch" data-act="toggle" data-id="' + a.id + '"><input type="checkbox"' + (on ? ' checked' : '') + '><span class="track"></span></label>' +
          '</div>' +
          '<div class="agc-stats">' +
            '<div class="m"><div class="k">累计收益</div><div class="v ' + fmt.dir(a.ret) + '">' + fmt.pct(a.ret, 1) + '</div></div>' +
            '<div class="m"><div class="k">最大回撤</div><div class="v down">' + a.mdd + '%</div></div>' +
            '<div class="m"><div class="k">决策次数</div><div class="v">' + a.decisions + '</div></div>' +
          '</div>' +
          '<div class="agc-foot">' +
            '<a class="btn btn-default btn-sm" href="#/agent/config/' + a.id + '">配置</a>' +
            '<a class="btn btn-soft btn-sm" href="#/agent/decisions/' + a.id + '">决策流水</a>' +
            '<a class="btn btn-ghost btn-sm" href="#/agent/performance/' + a.id + '">表现</a>' +
          '</div>' +
        '</div>';
      }).join('') + '</div>';
    }

    // Agent 广场
    html += '<div class="ag-sec-title mt20"><span>Agent 广场</span><span class="ag-sec-hint">优质模板，可直接套用</span></div>';
    html += '<div class="ag-grid">' + square.map(function (it) {
      return '<div class="ag-square" data-id="' + it.id + '">' +
        '<div class="agc-head">' +
          '<div class="agc-avatar ag-sq-ic">' + TA.icon(it.icon) + '</div>' +
          '<div class="agc-name"><div class="agc-t">' + TA.esc(it.name) +
            '<span class="tag ' + styleTagClass(it.style) + ' ml8">' + it.style + '</span></div>' +
            '<div class="text-xs muted mt4">' + it.users + ' 人使用中</div></div>' +
        '</div>' +
        '<div class="agc-desc">' + TA.esc(it.desc) + '</div>' +
        '<div class="agc-stats">' +
          '<div class="m"><div class="k">历史收益</div><div class="v ' + fmt.dir(it.ret) + '">' + fmt.pct(it.ret, 1) + '</div></div>' +
          '<div class="m"><div class="k">最大回撤</div><div class="v down">' + it.mdd + '%</div></div>' +
          '<div class="m"><div class="k">胜率</div><div class="v">' + it.win + '%</div></div>' +
        '</div>' +
        '<div class="ag-sq-fit"><span class="ag-sq-fit-l">适合</span>' + TA.esc(it.fit) + '</div>' +
        '<div class="agc-foot"><button class="btn btn-primary btn-sm btn-block" data-act="use" data-id="' + it.id + '">' + TA.icon('sparkles') + '使用此模板</button></div>' +
      '</div>';
    }).join('') + '</div>';

    html += aiNotice();

    return {
      html: html,
      mount: function (root) {
        TA.on(root, 'click', '[data-act="toggle"]', function (e, t) {
          e.stopPropagation();
          var id = t.getAttribute('data-id');
          TA.store.update('agents', function (ls) {
            ls.forEach(function (a) { if (a.id === id) a.status = a.status === 'on' ? 'off' : 'on'; });
            return ls;
          });
          TA.router.reload();
        });
        TA.on(root, 'click', '[data-act="use"]', function (e, t) {
          e.stopPropagation();
          var it = TA.mock.agentSquare().filter(function (x) { return x.id === t.getAttribute('data-id'); })[0];
          if (!it) return;
          var agent = {
            id: TA.uid('ag'),
            name: it.name + '（我的）',
            style: it.style, avatar: it.name.charAt(0),
            desc: it.desc, pool: '全市场', holdCount: 8, freq: '周',
            ret: 0, mdd: 0, winRate: 0, decisions: 0, status: 'off',
            risk: { single: 15, industry: 30, stop: 10, dayLoss: 3, cash: 10, maxTrade: 3 },
            blacklist: [], factors: [], triggers: ['定时巡检', '信号触发'],
            created: fmt.date(new Date())
          };
          saveAgent(agent);
          TA.ui.toast({ title: '已创建 Agent：' + agent.name, type: 'success' });
          TA.router.go('/agent/config/' + agent.id);
        });
      }
    };
  };

  /* ==========================================================
     5.2 对话式创建
     ========================================================== */
  P.agentCreate = function (params) {
    var STEPS = [
      { key: 'focus', q: '你想让 Agent 主要盯哪类股票？', chips: ['大盘蓝筹', '成长股', '题材概念', '低估值高股息', 'ETF/指数'] },
      { key: 'drawdown', q: '你能接受多大的回撤？', chips: ['3% 以内', '5%~10%', '10%~20%', '能扛 20% 以上'] },
      { key: 'freq', q: '希望多久调一次仓？', chips: ['每天', '每周', '每月', '有信号才动'] },
      { key: 'single', q: '单只股票最多想买多少仓位？', chips: ['5% 以内', '10% 左右', '15%~20%', '不限'] }
    ];
    var FREQ_MAP = { '每天': '日', '每周': '周', '每月': '月', '有信号才动': '信号' };
    var SINGLE_MAP = { '5% 以内': 5, '10% 左右': 10, '15%~20%': 15, '不限': 30 };
    var DRAW_MAP = { '3% 以内': [3, 2, '稳健'], '5%~10%': [8, 3, '均衡'], '10%~20%': [15, 5, '进攻'], '能扛 20% 以上': [25, 8, '博弈'] };
    var POOL_MAP = { '大盘蓝筹': '沪深300', '成长股': '创业板', '题材概念': '全市场', '低估值高股息': '中证800', 'ETF/指数': '全市场' };

    var draft = { focus: '', style: '稳健', pool: '全市场', freq: '周', holdCount: 8,
      risk: { single: 15, industry: 30, stop: 10, dayLoss: 3, cash: 10, maxTrade: 3 },
      factors: [], strategy: '' };
    var answers = {};
    var step = 0;
    var msgs = [];
    var done = false;

    // 从策略页预填
    var strategyId = params && params.strategy;
    var preStrategy = null;
    if (strategyId) {
      preStrategy = TA.store.strategies().filter(function (s) { return s.id === strategyId; })[0] ||
        TA.mock.strategies().filter(function (s) { return s.id === strategyId; })[0];
    }

    var html =
      '<div class="crumbs"><a href="#/agent">Agent 广场</a><span class="sep">/</span><span>对话式创建</span></div>' +
      headWith('对话式创建 Agent',
        '用大白话描述你的投资习惯，系统生成专属 Agent，随时可改',
        '<a class="btn btn-default" href="#/agent">取消</a>');

    html += '<div class="notice warn"><span class="n-icon">' + TA.icon('info') + '</span>' +
      '<div><b>当前为规则匹配演示</b>：真正的语义理解依赖大模型。下面几个问题用关键词规则映射成 Agent 配置，接入大模型后会换成自然语言理解。</div></div>';

    html += '<div class="ag-create-layout">' +
      '<div class="ag-chat-card">' +
        '<div class="ag-chat-head"><span class="ag-chat-dot"></span>Agent 助手 · 在线</div>' +
        '<div class="ag-chat" id="agChat"></div>' +
        '<div class="ag-chat-input">' +
          '<input class="input" id="agInput" placeholder="输入你的回答，回车发送…">' +
          '<button class="btn btn-primary" id="agSend">' + TA.icon('send') + '发送</button>' +
        '</div>' +
      '</div>' +
      '<div class="ag-draft-card">' +
        '<div class="pp-head"><div class="ct">实时草案</div><div class="text-xs muted mt8" id="agDraftHint">回答上方问题，草案会自动生成</div></div>' +
        '<div class="pp-body" id="agDraft"></div>' +
        '<div class="card-foot col" style="align-items:stretch;gap:8px" id="agDraftFoot"></div>' +
      '</div>' +
    '</div>';

    function pushAgent(text, chips) {
      msgs.push({ role: 'agent', text: text, chips: chips || null, stepIndex: step });
    }

    function renderChat() {
      var box = TA.$('#agChat');
      if (!box) return;
      box.innerHTML = msgs.map(function (m) {
        if (m.role === 'agent') {
          return '<div class="ag-msg agent"><div class="ag-av">' + TA.icon('bot', 'sm') + '</div>' +
            '<div class="ag-bubble">' + TA.esc(m.text) +
            (m.chips && m.stepIndex === step ?
              '<div class="ag-chips">' + m.chips.map(function (c) {
                return '<button class="chip" data-ans="' + TA.esc(c) + '" data-step="' + m.stepIndex + '">' + TA.esc(c) + '</button>';
              }).join('') + '</div>' : '') +
            '</div></div>';
        }
        return '<div class="ag-msg user"><div class="ag-bubble">' + TA.esc(m.text) + '</div></div>';
      }).join('');
      box.scrollTop = box.scrollHeight;
    }

    function applyAnswer(key, text) {
      answers[key] = text;
      if (key === 'focus') {
        draft.focus = text;
        draft.pool = POOL_MAP[text] || '全市场';
        draft.factors = [text + '偏好'];
      } else if (key === 'drawdown') {
        var d = DRAW_MAP[text];
        if (d) { draft.risk.stop = d[0]; draft.risk.dayLoss = d[1]; draft.style = d[2]; }
      } else if (key === 'freq') {
        draft.freq = FREQ_MAP[text] || '周';
      } else if (key === 'single') {
        draft.risk.single = SINGLE_MAP[text] !== undefined ? SINGLE_MAP[text] : 15;
      }
    }

    function renderDraft() {
      var box = TA.$('#agDraft');
      if (!box) return;
      var name = draft.name || (draft.style + (draft.focus ? '·' + draft.focus : '') + ' Agent');
      box.innerHTML =
        '<div class="ag-draft-row"><span class="k">名称</span><span class="v">' + TA.esc(name) + '</span></div>' +
        '<div class="ag-draft-row"><span class="k">风格</span><span class="v"><span class="tag ' + styleTagClass(draft.style) + '">' + draft.style + '</span></span></div>' +
        '<div class="ag-draft-row"><span class="k">股票池</span><span class="v">' + TA.esc(draft.pool) + '</span></div>' +
        '<div class="ag-draft-row"><span class="k">调仓频率</span><span class="v">' + TA.esc(draft.freq) + '</span></div>' +
        (draft.strategy ? '<div class="ag-draft-row"><span class="k">核心策略</span><span class="v">' + TA.esc(draft.strategy) + '</span></div>' : '') +
        '<div class="ag-draft-sub">风控草案</div>' +
        '<div class="ag-draft-row"><span class="k">单票上限</span><span class="v">' + draft.risk.single + '%</span></div>' +
        '<div class="ag-draft-row"><span class="k">回撤止损</span><span class="v">' + draft.risk.stop + '%</span></div>' +
        '<div class="ag-draft-row"><span class="k">单日亏损上限</span><span class="v">' + draft.risk.dayLoss + '%</span></div>';
      var foot = TA.$('#agDraftFoot');
      if (done) {
        foot.innerHTML = '<button class="btn btn-primary btn-block" id="agConfirm">' + TA.icon('check') + '确认创建</button>';
        var b = foot.querySelector('#agConfirm');
        if (b) b.addEventListener('click', doCreate);
      } else {
        foot.innerHTML = '<div class="text-xs muted" style="text-align:center">完成全部问题后可创建</div>';
      }
    }

    function answer(text) {
      text = (text || '').trim();
      if (!text || done) return;
      var cur = STEPS[step];
      if (!cur) return;
      msgs.push({ role: 'user', text: text });
      applyAnswer(cur.key, text);
      step++;
      if (step < STEPS.length) {
        pushAgent(STEPS[step].q, STEPS[step].chips);
      } else {
        done = true;
        msgs.push({ role: 'agent', text: '都问完啦 ✅ 右侧草案已生成，确认无误就点「确认创建」，之后还能在配置面板细调。' });
      }
      renderChat(); renderDraft();
    }

    function doCreate() {
      var name = draft.name || (draft.style + (draft.focus ? '·' + draft.focus : '') + ' Agent');
      var agent = {
        id: TA.uid('ag'),
        name: name, style: draft.style, avatar: draft.style.charAt(0),
        desc: (draft.focus ? draft.focus + '偏好，' : '') + draft.freq + '调仓，回撤止损 ' + draft.risk.stop + '%',
        pool: draft.pool, holdCount: draft.holdCount, freq: draft.freq,
        ret: 0, mdd: 0, winRate: 0, decisions: 0, status: 'off',
        risk: { single: draft.risk.single, industry: draft.risk.industry, stop: draft.risk.stop,
          dayLoss: draft.risk.dayLoss, cash: draft.risk.cash, maxTrade: draft.risk.maxTrade },
        blacklist: [], factors: draft.strategy ? draft.factors.concat([draft.strategy]) : draft.factors,
        triggers: ['定时巡检', '信号触发'],
        created: fmt.date(new Date())
      };
      saveAgent(agent);
      TA.ui.toast({ title: 'Agent 已创建：' + agent.name, type: 'success' });
      TA.router.go('/agent/config/' + agent.id);
    }

    return {
      html: html,
      mount: function (root) {
        // 预填策略
        if (preStrategy) {
          draft.strategy = preStrategy.name;
          pushAgent('检测到你从策略「' + preStrategy.name + '」过来，已把它预填为 Agent 的核心策略，可在右侧草案查看。下面再回答几个问题即可。', null);
        }
        pushAgent('你好，我是你的 Agent 助手。我会用几个问题弄明白你的投资习惯，然后生成专属 Agent。', null);
        pushAgent(STEPS[0].q, STEPS[0].chips);
        renderChat(); renderDraft();

        TA.on(root, 'click', '[data-ans]', function (e, t) {
          var st = parseInt(t.getAttribute('data-step'), 10);
          if (st !== step) return;
          answer(t.getAttribute('data-ans'));
        });
        var input = root.querySelector('#agInput');
        var send = function () { answer(input.value); input.value = ''; input.focus(); };
        root.querySelector('#agSend').addEventListener('click', send);
        input.addEventListener('keydown', function (e) { if (e.key === 'Enter') send(); });
      }
    };
  };

  /* ==========================================================
     5.3 配置面板
     ========================================================== */
  P.agentConfig = function (params) {
    var id = params.id;
    var agent = getAgent(id);
    if (!agent) {
      return {
        html:
          '<div class="crumbs"><a href="#/agent">Agent 广场</a><span class="sep">/</span><span>配置</span></div>' +
          headWith('Agent 配置', '未找到该 Agent') +
          TA.ui.empty({ icon: 'bot', title: '找不到这个 Agent', desc: '它可能已被删除，或链接有误。',
            action: '<a class="btn btn-primary" href="#/agent">回到 Agent 广场</a>' })
      };
    }
    ensureRisk(agent);
    var cfg = JSON.parse(JSON.stringify(agent));

    var factorOpts = {};
    TA.mock.factors().concat(TA.store.myFactors()).forEach(function (f) { factorOpts[f.name] = true; });
    TA.store.strategies().forEach(function (s) { factorOpts[s.name] = true; });
    factorOpts = Object.keys(factorOpts);

    function riskRow(key, label, min, max, step, unit, hint) {
      return '<div class="ag-risk-row">' +
        '<div class="ag-risk-top"><span class="ag-risk-label">' + label + '</span>' +
          '<span class="ag-risk-val mono" data-rv="' + key + '">' + cfg.risk[key] + unit + '</span></div>' +
        '<input type="range" class="slider" data-risk="' + key + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + cfg.risk[key] + '">' +
        '<div class="ag-risk-hint" data-rh="' + key + '">' + hint + '</div>' +
      '</div>';
    }
    function riskHint(key) {
      var r = cfg.risk;
      return {
        single: '单只股票最多买 ' + r.single + '%，避免把鸡蛋放在一个篮子里',
        industry: '单一行业仓位不超过 ' + r.industry + '%，分散行业风险',
        stop: '组合回撤达到 ' + r.stop + '% 时全部止损，截断亏损',
        dayLoss: '单日亏损达到 ' + r.dayLoss + '% 就停止交易，防止情绪失控',
        cash: '始终保留至少 ' + r.cash + '% 现金，应对突发机会或补仓',
        maxTrade: '每天最多交易 ' + r.maxTrade + ' 次，避免频繁操作'
      }[key] || '';
    }

    function riskComplete() {
      var r = cfg.risk;
      return r.single > 0 && r.industry > 0 && r.stop > 0 && r.dayLoss > 0 && r.cash >= 0 && r.maxTrade > 0;
    }

    var html =
      '<div class="crumbs"><a href="#/agent">Agent 广场</a><span class="sep">/</span><span>' + TA.esc(agent.name) + ' · 配置</span></div>' +
      headWith(TA.esc(agent.name) + ' · 配置',
        '定义 Agent 的交易风格与风控底线，全程点选，不用写代码',
        '<a class="btn btn-default" href="#/agent/decisions/' + id + '">决策流水</a>' +
        '<a class="btn btn-default" href="#/agent/performance/' + id + '">表现追踪</a>');

    html += '<div class="editor-layout">' +
      // 左：表单
      '<div>' +
        // 基本信息
        '<div class="card mb16"><div class="card-head"><span class="ct">基本信息</span></div><div class="card-body">' +
          '<div class="row gap12 wrap">' +
            '<div style="flex:2;min-width:200px"><div class="field-label">Agent 名称</div>' +
              '<input class="input" id="agName" value="' + TA.esc(cfg.name) + '" placeholder="给 Agent 起个名字"></div>' +
            '<div style="flex:1;min-width:120px"><div class="field-label">风格</div>' +
              '<select class="select" id="agStyle">' + STYLES().map(function (s) {
                return '<option' + (cfg.style === s ? ' selected' : '') + '>' + s + '</option>';
              }).join('') + '</select></div>' +
            '<div style="flex:1;min-width:140px"><div class="field-label">股票池</div>' +
              '<select class="select" id="agPool">' + POOLS().map(function (p) {
                return '<option' + (cfg.pool === p ? ' selected' : '') + '>' + p + '</option>';
              }).join('') + '</select></div>' +
          '</div>' +
          '<div class="row gap12 wrap mt8">' +
            '<div style="flex:1;min-width:160px"><div class="field-label">持仓数（' + cfg.holdCount + ' 只）</div>' +
              '<input type="range" class="slider" id="agHold" min="1" max="30" step="1" value="' + cfg.holdCount + '"></div>' +
            '<div style="flex:1;min-width:160px"><div class="field-label">调仓频率</div>' +
              '<select class="select" id="agFreq">' + FREQS().map(function (f) {
                return '<option' + (cfg.freq === f ? ' selected' : '') + '>' + f + '</option>';
              }).join('') + '</select></div>' +
            '<div style="flex:1;min-width:160px;display:flex;align-items:flex-end"><label class="switch" style="padding-bottom:6px">' +
              '<input type="checkbox" id="agStatus"' + (cfg.status === 'on' ? ' checked' : '') + '><span class="track"></span>' +
              '<span class="sw-label">运行状态：' + (cfg.status === 'on' ? '运行中' : '已停止') + '</span></label></div>' +
          '</div>' +
        '</div></div>' +

        // 信号与策略
        '<div class="card mb16"><div class="card-head"><span class="ct">使用的信号 / 策略</span>' +
          '<span class="ch-hint">点选 Agent 参考的选股信号（因子）与策略</span></div>' +
          '<div class="card-body"><div class="chip-wrap" id="agFactors">' +
            factorOpts.map(function (n) {
              return '<span class="chip ' + (cfg.factors.indexOf(n) >= 0 ? 'active' : '') + '" data-fac="' + TA.esc(n) + '">' + TA.esc(n) + '</span>';
            }).join('') +
          '</div></div></div>' +

        // 风控规则（强制）
        '<div class="card mb16" id="agRiskCard"><div class="card-head"><span class="ct">风控规则</span>' +
          '<span class="tag red">强制配置</span></div><div class="card-body">' +
          riskRow('single', '单票仓位上限', 0, 30, 1, '%', riskHint('single')) +
          riskRow('industry', '行业集中度上限', 10, 100, 5, '%', riskHint('industry')) +
          riskRow('stop', '回撤止损', 0, 30, 1, '%', riskHint('stop')) +
          riskRow('dayLoss', '单日最大亏损', 0, 10, 1, '%', riskHint('dayLoss')) +
          riskRow('cash', '最小现金比例', 0, 50, 5, '%', riskHint('cash')) +
          riskRow('maxTrade', '日最大交易次数', 1, 20, 1, ' 次', riskHint('maxTrade')) +
          '<div class="ag-risk-row"><div class="ag-risk-top"><span class="ag-risk-label">黑名单</span>' +
            '<span class="ag-risk-hint">这些股票永不交易</span></div>' +
            '<div class="row gap8"><input class="input" id="agBlInput" placeholder="搜索代码 / 名称，回车添加">' +
            '</div><div class="chip-wrap mt8" id="agBlacklist">' +
            cfg.blacklist.map(function (c) {
              return '<span class="chip active" data-bl="' + TA.esc(c) + '">' + TA.esc(c) + TA.svg('x') + '</span>';
            }).join('') + '</div></div>' +
        '</div></div>' +

        // 触发方式
        '<div class="card mb16"><div class="card-head"><span class="ct">触发方式</span>' +
          '<span class="ch-hint">Agent 何时开始工作</span></div><div class="card-body">' +
          '<div class="row gap12 wrap">' + TRIGGERS().map(function (t) {
            return '<label class="check"><input type="checkbox" value="' + t + '"' + (cfg.triggers.indexOf(t) >= 0 ? ' checked' : '') + '>' +
              '<span class="box">' + TA.svg('check') + '</span><span>' + t + '</span></label>';
          }).join('') + '</div>' +
          '<div class="mt12">' +
            '<button class="btn btn-soft btn-sm" id="agAiRisk">' + TA.icon('sparkles') + '让 AI 体检风控配置</button>' +
          '</div>' +
        '</div></div>' +

        '<div id="agRiskWarn"></div>' +
      '</div>' +

      // 右：草案总览（配置快照）
      '<div class="preview-panel">' +
        '<div class="pp-head"><div class="ct">配置快照</div><div class="text-xs muted mt8" id="agSnapHint">修改左侧，这里同步更新</div></div>' +
        '<div class="pp-body" id="agSnap"></div>' +
      '</div>' +
    '</div>';

    // sticky 保存栏
    html += '<div class="ag-savebar">' +
      '<div class="text-xs muted" id="agSaveHint">配置变更会保存在本地</div>' +
      '<span class="spacer"></span>' +
      '<button class="btn btn-default" id="agCancel">取消</button>' +
      '<button class="btn btn-danger-soft" id="agDelete">' + TA.icon('trash') + '删除</button>' +
      '<button class="btn btn-primary" id="agSave">' + TA.icon('save') + '保存配置</button>' +
    '</div>';

    function renderSnap() {
      var box = TA.$('#agSnap');
      if (!box) return;
      box.innerHTML =
        '<div class="ag-draft-row"><span class="k">风格</span><span class="v"><span class="tag ' + styleTagClass(cfg.style) + '">' + cfg.style + '</span></span></div>' +
        '<div class="ag-draft-row"><span class="k">股票池</span><span class="v">' + TA.esc(cfg.pool) + '</span></div>' +
        '<div class="ag-draft-row"><span class="k">持仓 / 频率</span><span class="v">' + cfg.holdCount + ' 只 · ' + cfg.freq + '</span></div>' +
        '<div class="ag-draft-row"><span class="k">信号数</span><span class="v">' + cfg.factors.length + ' 个</span></div>' +
        '<div class="ag-draft-row"><span class="k">黑名单</span><span class="v">' + (cfg.blacklist.length ? cfg.blacklist.length + ' 只' : '无') + '</span></div>' +
        '<div class="ag-draft-sub">风控底线</div>' +
        '<div class="ag-draft-row"><span class="k">单票 / 行业</span><span class="v">' + cfg.risk.single + '% / ' + cfg.risk.industry + '%</span></div>' +
        '<div class="ag-draft-row"><span class="k">止损 / 日亏</span><span class="v">' + cfg.risk.stop + '% / ' + cfg.risk.dayLoss + '%</span></div>' +
        '<div class="ag-draft-row"><span class="k">现金 / 日交易</span><span class="v">' + cfg.risk.cash + '% / ' + cfg.risk.maxTrade + ' 次</span></div>';
    }
    function renderWarn() {
      var w = TA.$('#agRiskWarn');
      if (!w) return;
      if (riskComplete()) { w.innerHTML = ''; TA.$('#agSaveHint').textContent = '配置完整，可安全运行'; }
      else {
        w.innerHTML = '<div class="notice danger mb0"><span class="n-icon">' + TA.icon('alert') + '</span>' +
          '<div><b>风控规则未配置完整</b>，Agent 不会执行任何交易。请把单票上限、行业集中度、回撤止损、单日亏损、日交易次数都设为大于 0。</div></div>';
        TA.$('#agSaveHint').textContent = '风控不完整，保存将被拦截';
      }
    }

    return {
      html: html,
      mount: function (root) {
        renderSnap(); renderWarn();

        function refreshHints() {
          ['single', 'industry', 'stop', 'dayLoss', 'cash', 'maxTrade'].forEach(function (k) {
            var v = TA.$('[data-rv="' + k + '"]'); if (v) v.textContent = cfg.risk[k] + (k === 'maxTrade' ? ' 次' : '%');
            var h = TA.$('[data-rh="' + k + '"]'); if (h) h.textContent = riskHint(k);
          });
        }

        root.querySelector('#agName').addEventListener('input', function (e) { cfg.name = e.target.value; renderSnap(); });
        root.querySelector('#agStyle').addEventListener('change', function (e) { cfg.style = e.target.value; renderSnap(); });
        root.querySelector('#agPool').addEventListener('change', function (e) { cfg.pool = e.target.value; renderSnap(); });
        root.querySelector('#agFreq').addEventListener('change', function (e) { cfg.freq = e.target.value; renderSnap(); });
        root.querySelector('#agHold').addEventListener('input', function (e) {
          cfg.holdCount = parseInt(e.target.value, 10);
          var lbl = e.target.previousElementSibling; if (lbl) lbl.textContent = '持仓数（' + cfg.holdCount + ' 只）';
          renderSnap();
        });
        root.querySelector('#agStatus').addEventListener('change', function (e) {
          cfg.status = e.target.checked ? 'on' : 'off';
          var lab = e.target.nextElementSibling;
          if (lab) lab.textContent = '运行状态：' + (cfg.status === 'on' ? '运行中' : '已停止');
        });

        root.addEventListener('input', function (e) {
          var k = e.target.getAttribute && e.target.getAttribute('data-risk');
          if (k) { cfg.risk[k] = parseInt(e.target.value, 10); refreshHints(); renderSnap(); renderWarn(); }
        });

        TA.on(root, 'click', '#agFactors .chip', function (e, t) {
          var n = t.getAttribute('data-fac');
          var i = cfg.factors.indexOf(n);
          if (i >= 0) cfg.factors.splice(i, 1); else cfg.factors.push(n);
          t.classList.toggle('active', i < 0);
          renderSnap();
        });

        // 触发方式
        TA.on(root, 'change', '.check input', function () {
          cfg.triggers = Array.prototype.slice.call(root.querySelectorAll('.check input:checked')).map(function (i) { return i.value; });
          renderSnap();
        });

        // 黑名单
        var blInput = root.querySelector('#agBlInput');
        function addBlacklist(code) {
          code = (code || '').trim();
          if (!code) return;
          if (cfg.blacklist.indexOf(code) < 0) {
            cfg.blacklist.push(code);
            var wrap = root.querySelector('#agBlacklist');
            wrap.innerHTML += '<span class="chip active" data-bl="' + TA.esc(code) + '">' + TA.esc(code) + TA.svg('x') + '</span>';
            renderSnap();
          }
        }
        blInput.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter') return;
          var kw = blInput.value.trim();
          if (!kw) return;
          var hit = TA.mock.search(kw)[0];
          if (hit) { addBlacklist(hit.name + '(' + hit.code + ')'); blInput.value = ''; }
          else { addBlacklist(kw); blInput.value = ''; }
        });
        TA.on(root, 'click', '#agBlacklist .chip', function (e, t) {
          var c = t.getAttribute('data-bl');
          cfg.blacklist = cfg.blacklist.filter(function (x) { return x !== c; });
          t.remove(); renderSnap();
        });

        // AI 风控体检（占位）
        root.querySelector('#agAiRisk').addEventListener('click', function () {
          TA.ui.drawer({
            title: 'AI 风控体检', sub: cfg.name,
            body: TA.ui.pending({
              title: 'AI 风控体检待接入',
              desc: '接入后将基于你的历史回测与持仓分布，给出：单票/行业集中度是否过偏、止损线是否过宽、与同类 Agent 的风险对比。当前仅保留入口。',
              action: '<div class="mt16 text-sm muted">当前风控草案：单票 ' + cfg.risk.single + '% · 行业 ' + cfg.risk.industry +
                '% · 止损 ' + cfg.risk.stop + '% · 日亏 ' + cfg.risk.dayLoss + '%</div>'
            }),
            foot: '<button class="btn btn-default" onclick="TA.ui.close()">关闭</button>'
          });
        });

        root.querySelector('#agCancel').addEventListener('click', function () { TA.router.go('/agent'); });
        root.querySelector('#agDelete').addEventListener('click', function () {
          TA.ui.confirm({ title: '删除 Agent', danger: true, okText: '删除', message: '删除「' + TA.esc(cfg.name) + '」后不可恢复，相关决策流水也会一并清除。' })
            .then(function (ok) {
              if (!ok) return;
              TA.store.saveAgents(TA.store.agents().filter(function (a) { return a.id !== id; }));
              TA.ui.toast({ title: '已删除', type: 'success' });
              TA.router.go('/agent');
            });
        });
        root.querySelector('#agSave').addEventListener('click', function () {
          if (!cfg.name.trim()) { TA.ui.toast({ title: '请先填写 Agent 名称', type: 'error' }); return; }
          if (!riskComplete()) {
            TA.ui.toast({ title: '风控规则未配置完整，无法保存', type: 'error' });
            renderWarn();
            TA.$('#agRiskCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
            return;
          }
          saveAgent(cfg);
          TA.ui.toast({ title: '配置已保存', type: 'success' });
          TA.router.reload();
        });
      }
    };
  };

  /* ==========================================================
     5.4 决策流水（可解释）
     ========================================================== */
  P.agentDecisions = function (params) {
    var id = params.id;
    var agents = TA.store.agents();
    if (!agents.length) agents = TA.mock.agents();
    var cur = agents.filter(function (a) { return a.id === id; })[0] || agents[0];

    var allDecisions = TA.mock.decisions(cur.id);
    // 给数据补一个「结论/动作」稳定性字段
    var rows = allDecisions.slice();

    var filters = { agent: cur.id, trigger: '', action: '', passed: '', kw: '' };

    var html =
      '<div class="crumbs"><a href="#/agent">Agent 广场</a><span class="sep">/</span><span>决策流水</span></div>' +
      headWith('决策流水',
        '每一次决策都留痕：它看了什么、信号打几分、风控是否放行',
        '<button class="btn btn-default" id="agExport">' + TA.icon('download') + '导出 CSV</button>');

    html += '<div class="card mb16"><div class="card-body">' +
      '<div class="ag-filter-bar">' +
        '<div class="ag-fb-item"><span class="ag-fb-l">Agent</span>' +
          '<select class="select sm" id="fAgent">' + agents.map(function (a) {
            return '<option value="' + a.id + '"' + (a.id === cur.id ? ' selected' : '') + '>' + TA.esc(a.name) + '</option>';
          }).join('') + '</select></div>' +
        '<div class="ag-fb-item"><span class="ag-fb-l">触发</span>' +
          '<select class="select sm" id="fTrigger"><option value="">全部</option>' +
            ['定时巡检', '价格异动', '信号触发', '风控触发', '手动问询'].map(function (t) {
              return '<option' + (filters.trigger === t ? ' selected' : '') + '>' + t + '</option>';
            }).join('') + '</select></div>' +
        '<div class="ag-fb-item"><span class="ag-fb-l">动作</span>' +
          '<select class="select sm" id="fAction"><option value="">全部</option>' +
            ['买入', '卖出', '观望', '加仓', '减仓'].map(function (t) {
              return '<option' + (filters.action === t ? ' selected' : '') + '>' + t + '</option>';
            }).join('') + '</select></div>' +
        '<div class="ag-fb-item"><span class="ag-fb-l">风控</span>' +
          '<select class="select sm" id="fPassed"><option value="">全部</option>' +
            '<option value="pass">通过</option><option value="block">拦截</option></select></div>' +
        '<div class="ag-fb-item" style="flex:1;min-width:160px"><span class="ag-fb-l">搜索</span>' +
          '<input class="input sm" id="fKw" placeholder="标的 / 理由关键词"></div>' +
      '</div>' +
    '</div></div>';

    html += '<div class="table-wrap"><div id="agDecisionsTable"></div></div>';

    function passText(d) { return d.risk.indexOf('拦截') >= 0 ? '拦截：' + d.risk.split('拦截：')[1] : '通过'; }

    function filtered() {
      return rows.filter(function (d) {
        if (filters.trigger && d.trigger !== filters.trigger) return false;
        if (filters.action && d.action !== filters.action) return false;
        if (filters.passed === 'pass' && d.risk.indexOf('拦截') >= 0) return false;
        if (filters.passed === 'block' && d.risk.indexOf('拦截') < 0) return false;
        if (filters.kw) {
          var kw = filters.kw.toLowerCase();
          if ((d.name + d.code + d.reason + d.trigger).toLowerCase().indexOf(kw) < 0) return false;
        }
        return true;
      });
    }

    function render() {
      var list = filtered();
      TA.table.render(TA.$('#agDecisionsTable'), {
        rowKey: 'id', rows: list, pageSize: 12,
        columns: [
          { key: 'time', title: '时间', width: '120px', html: function (r) { return '<span class="text-sm">' + TA.esc(r.time) + '</span>'; } },
          { key: 'trigger', title: '触发来源', html: function (r) { return '<span class="tag outline">' + TA.esc(r.trigger) + '</span>'; } },
          { key: 'name', title: '标的', html: function (r) { return '<div class="cell-name"><span class="nm">' + TA.esc(r.name) + '</span><span class="cd">' + r.code + '</span></div>'; } },
          { key: 'action', title: '动作', html: function (r) { return '<span class="tag ' + actionTagClass(r.action) + '">' + r.action + '</span>'; } },
          { key: 'score', title: '综合评分', align: 'right', html: function (r) { return '<span class="ag-score ' + scoreClass(r.score) + '">' + r.score + '</span>'; } },
          {
            key: 'risk', title: '风控', html: function (r) {
              var blocked = r.risk.indexOf('拦截') >= 0;
              return '<span class="tag ' + (blocked ? 'red' : 'green') + '">' + passText(r) + '</span>';
            }
          },
          { key: 'reason', title: '说明', html: function (r) { return '<span class="text-sm muted">' + TA.esc(r.reason) + '</span>'; } }
        ],
        onRowClick: function (r) { openDetail(r); },
        empty: { title: '没有符合条件的决策', desc: '放宽筛选条件，或切换其它 Agent 查看。', action: '' }
      });
    }

    function openDetail(d) {
      var blocked = d.risk.indexOf('拦截') >= 0;
      var blockReason = blocked ? d.risk.split('拦截：')[1] : null;
      var checks = [
        { name: '单票仓位上限（' + (cur.risk ? cur.risk.single : 15) + '%）', ok: !blockReason || blockReason !== '单票超限' },
        { name: '行业集中度（' + (cur.risk ? cur.risk.industry : 30) + '%）', ok: !blockReason || blockReason !== '行业集中度' },
        { name: '单日亏损上限（' + (cur.risk ? cur.risk.dayLoss : 3) + '%）', ok: !blockReason || blockReason !== '当日亏损上限' },
        { name: '最小现金比例（' + (cur.risk ? cur.risk.cash : 10) + '%）', ok: !blockReason || blockReason !== '现金比例不足' },
        { name: '黑名单校验', ok: !blockReason || blockReason !== '黑名单' }
      ];
      if (d.passed && !blocked) checks.forEach(function (c) { c.ok = true; });

      var signalsHtml = d.evidence.signals.map(function (s) {
        return '<div class="ag-sig-row"><span class="ag-sig-name">' + TA.esc(s.name) + '</span>' +
          '<span class="progress sm"><span class="bar ' + (s.v >= 75 ? 'ok' : (s.v >= 50 ? 'warn' : 'bad')) + '" style="width:' + s.v + '%"></span></span>' +
          '<span class="ag-sig-v mono ' + scoreClass(s.v) + '">' + s.v + '</span></div>';
      }).join('');

      var checksHtml = checks.map(function (c) {
        return '<div class="ag-chk ' + (c.ok ? 'ok' : 'bad') + '">' +
          '<span class="ag-chk-ic">' + TA.svg(c.ok ? 'check' : 'x') + '</span>' +
          '<span>' + TA.esc(c.name) + '</span>' +
          '<span class="ag-chk-st ' + (c.ok ? 'pass' : 'fail') + '">' + (c.ok ? '通过' : '拦截') + '</span></div>';
      }).join('');

      var body =
        '<div class="ag-detail">' +
          '<div class="ag-d-head">' +
            '<div><span class="tag ' + actionTagClass(d.action) + '">' + d.action + '</span>' +
              ' <b>' + TA.esc(d.name) + '</b> <span class="muted mono">' + d.code + '</span></div>' +
            '<div class="text-xs muted mt4">' + d.time + ' · 触发：' + TA.esc(d.trigger) + ' · 综合评分 <b class="' + scoreClass(d.score) + '">' + d.score + '</b></div>' +
          '</div>' +

          '<div class="ag-d-sec"><div class="ag-d-t">① 它看了哪些数据</div><div class="chip-wrap">' +
            d.evidence.data.map(function (x) { return '<span class="chip active">' + TA.esc(x) + '</span>'; }).join('') + '</div></div>' +

          '<div class="ag-d-sec"><div class="ag-d-t">② 各信号打分</div>' +
            '<div id="agSigRadar" style="height:220px;margin:4px 0 8px"></div>' +
            '<div class="ag-sigs">' + signalsHtml + '</div></div>' +

          '<div class="ag-d-sec"><div class="ag-d-t">③ 风控逐项检查</div><div class="ag-chks">' + checksHtml + '</div></div>' +

          '<div class="ag-d-sec"><div class="ag-d-t">④ 最终结论</div>' +
            '<div class="notice ' + (blocked ? 'danger' : 'info') + '"><span class="n-icon">' + TA.icon(blocked ? 'alert' : 'check') + '</span>' +
            '<div><b>' + (blocked ? '风控拦截，未执行交易' : '风控放行，按纪律执行') + '</b><br>' + TA.esc(d.reason) + '</div></div></div>' +
        '</div>';

      TA.ui.drawer({
        title: '决策详情', sub: cur.name,
        body: body,
        onMount: function (node) {
          TA.charts.radar(node.querySelector('#agSigRadar'), {
            height: 220,
            axes: d.evidence.signals.map(function (s) { return s.name; }),
            series: [{ name: '信号打分', color: 'var(--brand)', values: d.evidence.signals.map(function (s) { return s.v; }) }],
            max: 100
          });
        },
        foot: '<button class="btn btn-default" onclick="TA.ui.close()">关闭</button>'
      });
    }

    return {
      html: html,
      mount: function (root) {
        render();
        root.querySelector('#fAgent').addEventListener('change', function (e) {
          TA.router.go('/agent/decisions/' + e.target.value);
        });
        root.querySelector('#fTrigger').addEventListener('change', function (e) { filters.trigger = e.target.value; render(); });
        root.querySelector('#fAction').addEventListener('change', function (e) { filters.action = e.target.value; render(); });
        root.querySelector('#fPassed').addEventListener('change', function (e) { filters.passed = e.target.value; render(); });
        root.querySelector('#fKw').addEventListener('input', TA.debounce(function (e) { filters.kw = e.target.value; render(); }, 200));
        root.querySelector('#agExport').addEventListener('click', function () {
          TA.table.exportCsv(filtered(), [
            { title: '时间', key: 'time' }, { title: '触发', key: 'trigger' },
            { title: '代码', key: 'code' }, { title: '名称', key: 'name' },
            { title: '动作', key: 'action' }, { title: '综合评分', csv: function (r) { return r.score; } },
            { title: '风控', csv: function (r) { return passText(r); } }, { title: '说明', key: 'reason' }
          ], '决策流水-' + cur.name);
        });
      }
    };
  };

  /* ==========================================================
     5.5 表现追踪
     ========================================================== */
  P.agentPerf = function (params) {
    var id = params.id;
    var agent = getAgent(id);
    if (!agent) {
      return {
        html:
          '<div class="crumbs"><a href="#/agent">Agent 广场</a><span class="sep">/</span><span>表现</span></div>' +
          headWith('表现追踪', '未找到该 Agent') +
          TA.ui.empty({ icon: 'bot', title: '找不到这个 Agent', desc: '它可能已被删除。',
            action: '<a class="btn btn-primary" href="#/agent">回到 Agent 广场</a>' })
      };
    }
    ensureRisk(agent);

    var decisions = TA.mock.decisions(agent.id);
    var counts = { 买入: 0, 卖出: 0, 观望: 0, 加仓: 0, 减仓: 0 };
    decisions.forEach(function (d) { if (counts[d.action] !== undefined) counts[d.action]++; });

    var seed = TA.hash(agent.id || 'ag');
    var days = 120;
    var eq = TA.mock.series(seed, days, { start: 100, drift: (agent.ret / 100) / days + 0.0004, vol: 0.012 });
    var manual = TA.mock.series(seed + 3, days, { start: 100, drift: (agent.ret * 0.6 / 100) / days, vol: 0.013 });
    var bench = TA.mock.series(seed + 7, days, { start: 100, drift: 0.0003, vol: 0.01 });
    var labels = TA.mock.labels(days);

    var annual = +(agent.ret * 0.85).toFixed(1);
    var hit = agent.winRate || 50;
    var avgHold = (TA.rand(seed + 11)() * 20 + 6).toFixed(0);
    var plRatio = (TA.rand(seed + 13)() * 2.4 + 0.9).toFixed(2);

    // 月度对比（Agent vs 手动）
    var mLabels = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
    var rnd = TA.rand(seed + 21);
    var monthAgent = mLabels.map(function () { return +((rnd() - 0.35) * 10).toFixed(1); });
    var rnd2 = TA.rand(seed + 23);
    var monthManual = mLabels.map(function () { return +((rnd2() - 0.4) * 9).toFixed(1); });

    var html =
      '<div class="crumbs"><a href="#/agent">Agent 广场</a><span class="sep">/</span><span>' + TA.esc(agent.name) + ' · 表现</span></div>' +
      headWith(TA.esc(agent.name) + ' · 表现追踪',
        '模拟盘表现与手动操作对比 · Agent 帮你克服人性弱点',
        '<a class="btn btn-default" href="#/agent/decisions/' + id + '">决策流水</a>' +
        '<button class="btn btn-soft" id="agAiDiag">' + TA.icon('sparkles') + 'AI 诊断</button>');

    html += '<div class="stat-grid">' +
      TA.table.stat('累计收益', fmt.pct(agent.ret, 1), '', fmt.dir(agent.ret), '模拟盘累计') +
      TA.table.stat('年化收益', fmt.pct(annual, 1), '', fmt.dir(annual), '折算到一年') +
      TA.table.stat('最大回撤', agent.mdd + '%', '', 'down', '期间最大跌幅') +
      TA.table.stat('决策命中率', hit + '%', '', '', '盈利决策占比') +
    '</div>';

    html += '<div class="ag-perf-grid">' +
      '<div class="card"><div class="card-head"><span class="ct">收益曲线</span>' +
        '<span class="ch-hint">Agent vs 手动 vs 基准</span></div>' +
        '<div class="card-body"><div id="agEqChart" style="height:280px"></div>' +
        '<div class="ag-legend">' +
          '<span><i style="background:var(--up)"></i>Agent</span>' +
          '<span><i style="background:var(--muted-2)"></i>手动操作</span>' +
          '<span><i style="background:var(--brand)"></i>基准(沪深300)</span></div></div></div>' +

      '<div class="card"><div class="card-head"><span class="ct">决策命中率</span></div>' +
        '<div class="card-body" style="display:flex;flex-direction:column;align-items:center;justify-content:center">' +
        '<div id="agHitGauge" style="height:200px;width:100%"></div>' +
        '<div class="text-xs muted mt8">盈利决策 ' + hit + '% · 共 ' + decisions.length + ' 次</div></div></div>' +
    '</div>';

    html += '<div class="ag-perf-grid mt16">' +
      '<div class="card"><div class="card-head"><span class="ct">决策统计</span></div><div class="card-body flush"><div id="agStatTable"></div></div></div>' +
      '<div class="card"><div class="card-head"><span class="ct">动作分布</span></div>' +
        '<div class="card-body" style="display:flex;align-items:center;justify-content:center">' +
        '<div id="agActDonut" style="height:200px;width:100%"></div></div></div>' +
    '</div>';

    html += '<div class="card mt16"><div class="card-head"><span class="ct">与手动操作对比（月度收益）</span></div>' +
      '<div class="card-body"><div id="agMonthBars" style="height:240px"></div>' +
      '<div class="notice info mt12"><span class="n-icon">' + TA.icon('info') + '</span>' +
      '<div>Agent 在震荡与下跌行情中更守纪律（严格止损、不情绪化加仓），月度收益波动更小；手动操作常因追涨杀跌放大回撤。本对比为模拟演示。</div></div>' +
    '</div>';

    html += '<div class="notice warn mt16"><span class="n-icon">' + TA.icon('alert') + '</span>' +
      '<div><b>模拟盘数据，不构成投资建议。</b>Agent 历史表现不代表未来收益，正式使用前请先在模拟盘充分观察。</div></div>';

    return {
      html: html,
      mount: function (root) {
        TA.charts.line(root.querySelector('#agEqChart'), {
          height: 280,
          series: [
            { name: 'Agent', data: eq, color: 'var(--up)', area: true },
            { name: '手动操作', data: manual, color: 'var(--muted-2)' },
            { name: '基准', data: bench, color: 'var(--brand)', dash: true }
          ],
          labels: labels, formatY: function (v) { return v.toFixed(0); }
        });
        TA.charts.gauge(root.querySelector('#agHitGauge'), {
          value: hit, max: 100, height: 200,
          label: hit + '%', sub: '命中率', color: hit >= 55 ? 'var(--down)' : (hit >= 45 ? 'var(--warn)' : 'var(--up)')
        });
        TA.charts.donut(root.querySelector('#agActDonut'), {
          height: 200,
          items: [
            { name: '买入', value: counts.买入, color: 'var(--up)' },
            { name: '卖出', value: counts.卖出, color: 'var(--down)' },
            { name: '观望', value: counts.观望, color: 'var(--muted-2)' },
            { name: '加仓', value: counts.加仓, color: '#F2B137' },
            { name: '减仓', value: counts.减仓, color: '#7B61FF' }
          ],
          center: { value: decisions.length, label: '次决策' }
        });
        TA.charts.bars(root.querySelector('#agMonthBars'), {
          height: 240,
          values: monthAgent.map(function (v, i) { return v; }).concat(monthManual),
          labels: mLabels.concat(mLabels),
          colors: monthAgent.concat(monthManual).map(function (v, i) { return i < 12 ? 'var(--up)' : 'var(--muted-2)'; }),
          formatY: function (v) { return v.toFixed(0) + '%'; }
        });

        TA.table.render(root.querySelector('#agStatTable'), {
          rowKey: 'k', rows: [
            { k: '买入次数', v: counts.买入 },
            { k: '卖出次数', v: counts.卖出 },
            { k: '观望次数', v: counts.观望 },
            { k: '加仓 / 减仓', v: counts.加仓 + ' / ' + counts.减仓 },
            { k: '平均持仓天数', v: avgHold + ' 天' },
            { k: '盈亏比', v: plRatio }
          ], pageSize: 0,
          columns: [
            { key: 'k', title: '指标', html: function (r) { return '<span class="text-sm">' + TA.esc(r.k) + '</span>'; } },
            { key: 'v', title: '数值', align: 'right', html: function (r) { return '<span class="text-sm bold mono">' + TA.esc(r.v) + '</span>'; } }
          ]
        });

        root.querySelector('#agAiDiag').addEventListener('click', function () {
          TA.ui.drawer({
            title: 'AI 表现诊断', sub: agent.name,
            body: TA.ui.pending({
              title: 'AI 诊断待接入',
              desc: '接入后将结合收益曲线、回撤、信号命中率，给出：当前风格是否适合近期市场、是否有过度交易、哪些信号贡献最大、下一步优化建议。当前仅保留入口。',
              action: '<div class="mt16 text-sm muted">当前快照：累计 ' + fmt.pct(agent.ret, 1) + ' · 回撤 ' + agent.mdd +
                '% · 命中率 ' + hit + '% · 盈亏比 ' + plRatio + '</div>'
            }),
            foot: '<button class="btn btn-default" onclick="TA.ui.close()">关闭</button>'
          });
        });
      }
    };
  };

})(window);
