/* ==========================================================
   pages/research.js — 研报中心 / 新闻舆情 / 智能问答 / 我的关注
   AI 相关能力（研报速读、智能问答）留空，用占位说明
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA, fmt = TA.fmt;
  var P = TA.pages = TA.pages || {};

  function head(title, sub, actions) {
    return '<div class="page-head"><div class="ph-left">' +
      '<div class="page-title">' + title + '</div>' +
      '<div class="page-sub">' + sub + '</div>' +
      '</div><div class="page-actions">' + (actions || '') + '</div></div>';
  }
  function crumbs(cur) {
    return '<div class="crumbs"><a href="#/research">研究</a><span class="sep">/</span><span>' + cur + '</span></div>';
  }
  function ratingTag(r) {
    var cls = r === '买入' ? 'red' : (r === '增持' ? 'warn' : 'gray');
    return '<span class="tag ' + cls + '">' + TA.esc(r) + '</span>';
  }
  function sentiTag(s) {
    return s === 'positive' ? '<span class="tag red">偏多</span>'
      : (s === 'negative' ? '<span class="tag green">偏空</span>' : '<span class="tag gray">中性</span>');
  }

  /* ==========================================================
     7.1 研报中心
     ========================================================== */
  var rpState = { kw: '', industry: '', org: '', days: 'all' };

  P.researchReports = function () {
    var all = TA.mock.reports();
    var inds = Array.from(new Set(all.map(function (r) { return r.industry; })));
    var orgs = Array.from(new Set(all.map(function (r) { return r.org; })));

    var html = crumbs('研报中心') +
      head('研报中心',
        '券商研报聚合 · ' + all.length + ' 篇 · 数据源：东方财富研报接口（未接入，本地演示数据）',
        '<a class="btn btn-default" href="#/research/news">' + TA.icon('newspaper') + '新闻舆情</a>' +
        '<a class="btn btn-default" href="#/research/qa">' + TA.icon('message') + '智能问答</a>' +
        '<a class="btn btn-primary" href="#/research/follows">' + TA.icon('bookmark') + '我的关注</a>');

    html += '<div class="rs-filter-bar">' +
      '<input class="input" id="rpKw" style="width:220px" placeholder="搜索标题 / 股票" value="' + TA.esc(rpState.kw) + '">' +
      '<select class="select" id="rpInd" style="width:130px"><option value="">全部行业</option>' +
        inds.map(function (i) { return '<option' + (rpState.industry === i ? ' selected' : '') + '>' + TA.esc(i) + '</option>'; }).join('') + '</select>' +
      '<select class="select" id="rpOrg" style="width:130px"><option value="">全部机构</option>' +
        orgs.map(function (i) { return '<option' + (rpState.org === i ? ' selected' : '') + '>' + TA.esc(i) + '</option>'; }).join('') + '</select>' +
      '<div class="segmented" id="rpDays">' +
        [['all', '全部'], ['3', '近 3 天'], ['7', '近一周']].map(function (s) {
          return '<button class="' + (rpState.days === s[0] ? 'active' : '') + '" data-d="' + s[0] + '">' + s[1] + '</button>';
        }).join('') + '</div>' +
      '<span class="spacer"></span>' +
      '<span class="text-xs muted" id="rpCount"></span>' +
      '</div>';

    html += '<div class="rs-report-list" id="rpList"></div>';

    return {
      html: html,
      mount: function (root) {
        function list() {
          return TA.mock.reports().filter(function (r) {
            if (rpState.kw) {
              var kw = rpState.kw.toLowerCase();
              if ((r.title + r.name + r.code).toLowerCase().indexOf(kw) < 0) return false;
            }
            if (rpState.industry && r.industry !== rpState.industry) return false;
            if (rpState.org && r.org !== rpState.org) return false;
            if (rpState.days !== 'all') {
              var d = new Date(r.date.replace(/-/g, '/')).getTime();
              if (Date.now() - d > parseInt(rpState.days, 10) * 86400000) return false;
            }
            return true;
          });
        }
        function render() {
          var ls = list();
          root.querySelector('#rpCount').textContent = ls.length + ' 篇';
          root.querySelector('#rpList').innerHTML = ls.length ? ls.map(function (r) {
            return '<div class="rs-report-item" data-code="' + r.code + '">' +
              '<div class="rs-rp-main">' +
                '<div class="rs-rp-title">' + TA.esc(r.title) + '</div>' +
                '<div class="rs-rp-summary">' + TA.esc(r.summary) + '</div>' +
                '<div class="rs-rp-meta">' +
                  '<span class="tag gray">' + TA.esc(r.industry) + '</span>' +
                  '<span>' + TA.esc(r.org) + ' · ' + TA.esc(r.author) + '</span>' +
                  '<span>' + r.date + ' · ' + r.pages + ' 页</span>' +
                  (r.ratingChange === '上调' ? '<span class="tag warn">上调评级</span>' : '') +
                '</div>' +
              '</div>' +
              '<div class="rs-rp-side">' +
                '<div class="rs-rp-target"><div class="k">目标价</div><div class="v">' + fmt.num(r.target) + '</div></div>' +
                ratingTag(r.rating) +
                '<div class="rs-rp-btns">' +
                  '<button class="btn btn-soft btn-sm" data-sum="' + r.id + '">AI 速读</button>' +
                  '<button class="btn btn-default btn-sm" data-pdf="' + r.id + '">原文</button>' +
                '</div>' +
              '</div>' +
            '</div>';
          }).join('') : TA.ui.empty({ icon: 'fileText', title: '没有匹配的研报', desc: '放宽筛选条件试试。' });
        }
        render();

        root.querySelector('#rpKw').addEventListener('input', function (e) { rpState.kw = e.target.value; render(); });
        root.querySelector('#rpInd').addEventListener('change', function (e) { rpState.industry = e.target.value; render(); });
        root.querySelector('#rpOrg').addEventListener('change', function (e) { rpState.org = e.target.value; render(); });
        TA.on(root, 'click', '#rpDays button', function (e, t) {
          rpState.days = t.getAttribute('data-d');
          root.querySelectorAll('#rpDays button').forEach(function (b) { b.classList.toggle('active', b === t); });
          render();
        });
        TA.on(root, 'click', '.rs-report-item', function (e, t) {
          if (e.target.closest('button')) return;
          TA.router.go('/stock/' + t.getAttribute('data-code'));
        });
        TA.on(root, 'click', '[data-sum]', function (e, t) {
          var r = TA.mock.reports().filter(function (x) { return x.id === t.getAttribute('data-sum'); })[0];
          if (!r) return;
          TA.ui.modal({
            title: 'AI 研报速读', size: 'lg',
            sub: TA.esc(r.title) + ' · ' + r.org + ' · ' + r.date,
            body: TA.ui.pending({
              icon: 'sparkles',
              title: 'AI 速读能力待接入',
              desc: '接入后将自动抽取：核心观点 / 目标价 / 评级 / 关键假设 / 风险提示，并标注对应原文位置。',
              action: '<div class="mt16 rs-static-sum">' +
                '<div class="ss-row"><span class="k">核心观点</span><span>' + TA.esc(r.summary) + '</span></div>' +
                '<div class="ss-row"><span class="k">评级 / 目标价</span><span>' + r.rating + ' · ' + fmt.num(r.target) + '</span></div>' +
                '<div class="ss-row"><span class="k">关键假设</span><span>' + r.assumptions.map(TA.esc).join('；') + '</span></div>' +
                '<div class="ss-row"><span class="k">风险提示</span><span>' + r.risks.map(TA.esc).join('；') + '</span></div>' +
                '</div>'
            }),
            foot: '<button class="btn btn-default" onclick="TA.ui.close()">关闭</button>' +
              '<a class="btn btn-primary" href="#/stock/' + r.code + '">查看个股</a>'
          });
        });
        TA.on(root, 'click', '[data-pdf]', function () {
          TA.ui.toast({
            title: '研报 PDF 原文待接入',
            desc: '数据源调研已完成（pdf.dfcfw.com），接入后可直接在线阅读全文',
            type: 'info', duration: 3200
          });
        });
      }
    };
  };

  /* ==========================================================
     7.4 新闻舆情
     ========================================================== */
  var nwState = { kw: '', senti: 'all' };

  P.researchNews = function () {
    var news = TA.mock.news();
    var pos = news.filter(function (n) { return n.sentiment === 'positive'; }).length;
    var neg = news.filter(function (n) { return n.sentiment === 'negative'; }).length;

    var html = crumbs('新闻舆情') +
      head('新闻舆情',
        '新闻流 + 情绪标签 + 重大事件提醒 · ' + news.length + ' 条',
        '<a class="btn btn-default" href="#/research">研报中心</a>' +
        '<a class="btn btn-primary" href="#/research/follows">我的关注</a>');

    html += '<div class="row gap16 mb16 wrap">' +
      '<div class="card rs-temp-card"><div class="k">市场情绪温度</div>' +
        '<div id="sentiGauge" style="height:110px"></div>' +
        '<div class="text-xs muted">偏多 ' + pos + ' 条 · 偏空 ' + neg + ' 条（近 10 条粗估）</div></div>' +
      '<div class="card rs-hot-card"><div class="rs-hot-title">' + TA.icon('flame') + '重大事件提醒</div>' +
        '<div class="rs-hot-item"><span class="dot"></span>两市成交额连续三日破万亿，情绪升温</div>' +
        '<div class="rs-hot-item"><span class="dot"></span>央行开展 4500 亿 MLF 操作，流动性平稳</div>' +
        '<div class="rs-hot-item"><span class="dot warn"></span>光伏行业座谈会召开，关注产能优化进展</div>' +
      '</div>' +
    '</div>';

    html += '<div class="rs-filter-bar">' +
      '<input class="input" id="nwKw" style="width:220px" placeholder="搜索新闻标题" value="' + TA.esc(nwState.kw) + '">' +
      '<div class="segmented" id="nwSenti">' +
        [['all', '全部'], ['positive', '偏多'], ['neutral', '中性'], ['negative', '偏空']].map(function (s) {
          return '<button class="' + (nwState.senti === s[0] ? 'active' : '') + '" data-s="' + s[0] + '">' + s[1] + '</button>';
        }).join('') + '</div>' +
      '<span class="spacer"></span><span class="text-xs muted" id="nwCount"></span>' +
      '</div>';

    html += '<div class="rs-news-list" id="nwList"></div>';

    return {
      html: html,
      mount: function (root) {
        function render() {
          var ls = TA.mock.news().filter(function (n) {
            if (nwState.kw && n.title.toLowerCase().indexOf(nwState.kw.toLowerCase()) < 0) return false;
            if (nwState.senti !== 'all' && n.sentiment !== nwState.senti) return false;
            return true;
          });
          root.querySelector('#nwCount').textContent = ls.length + ' 条';
          root.querySelector('#nwList').innerHTML = ls.map(function (n) {
            return '<div class="rs-news-item">' +
              '<div style="flex:1;min-width:0">' +
                '<div class="rs-nw-title">' + TA.esc(n.title) + '</div>' +
                '<div class="rs-nw-meta">' + n.source + ' · ' + n.time + ' · 热度 ' + n.hot + '</div>' +
              '</div>' +
              '<div class="row gap8" style="flex-shrink:0">' +
                n.related.map(function (r) { return '<span class="tag outline">' + TA.esc(r) + '</span>'; }).join('') +
                sentiTag(n.sentiment) +
              '</div>' +
            '</div>';
          }).join('') || TA.ui.empty({ icon: 'newspaper', title: '没有匹配的新闻', desc: '换个关键词或情绪筛选试试。' });
        }
        render();
        TA.charts.gauge(root.querySelector('#sentiGauge'), {
          value: Math.round(pos / Math.max(1, pos + neg) * 100), max: 100,
          label: Math.round(pos / Math.max(1, pos + neg) * 100) + '', sub: '偏多占比',
          color: 'var(--up)'
        });
        root.querySelector('#nwKw').addEventListener('input', function (e) { nwState.kw = e.target.value; render(); });
        TA.on(root, 'click', '#nwSenti button', function (e, t) {
          nwState.senti = t.getAttribute('data-s');
          root.querySelectorAll('#nwSenti button').forEach(function (b) { b.classList.toggle('active', b === t); });
          render();
        });
      }
    };
  };

  /* ==========================================================
     7.5 智能问答（AI 待接入）
     ========================================================== */
  var qaState = { msgs: [], input: '' };
  var QA_SUGGEST = [
    '贵州茅台最近有什么研报观点？',
    '宁德时代目标价是多少？',
    '最近新能源行业有什么大新闻？',
    '我的持仓里哪家公司上个月发了公告？'
  ];

  P.researchQA = function () {
    var html = crumbs('智能问答') +
      head('智能问答 <span class="tag warn">AI</span>',
        '基于研报 / 公告 / 新闻提问，答案带引用、可跳转原文',
        '<button class="btn btn-default" id="qaClear">' + TA.icon('trash') + '清空对话</button>');

    html += '<div class="notice info mb16"><span class="n-icon">' + TA.icon('info') + '</span>' +
      '<div>问答依赖「检索 + 大模型」，<b>当前版本尚未接入</b>。交互框架已就绪：提问后会保留你的问题，' +
      '接入后答案将附带<b>引用来源</b>并可跳转原文。</div></div>';

    html += '<div class="rs-qa-wrap">' +
      '<div class="ag-chat-head"><span class="ag-chat-dot"></span>研究助手 · 待接入</div>' +
      '<div class="rs-qa-chat" id="qaChat"></div>' +
      '<div class="ag-chat-input">' +
        '<input class="input" id="qaInput" placeholder="输入你的问题，回车发送" value="' + TA.esc(qaState.input) + '">' +
        '<button class="btn btn-primary" id="qaSend">' + TA.icon('send') + '发送</button>' +
      '</div>' +
      '<div class="rs-qa-suggest" id="qaSuggest">' +
        QA_SUGGEST.map(function (q) { return '<button class="chip" data-q="' + TA.esc(q) + '">' + TA.esc(q) + '</button>'; }).join('') +
      '</div>' +
    '</div>';

    return {
      html: html,
      mount: function (root) {
        function render() {
          root.querySelector('#qaChat').innerHTML = qaState.msgs.length ? qaState.msgs.map(function (m) {
            if (m.role === 'user') {
              return '<div class="ag-msg user"><div class="ag-bubble">' + TA.esc(m.text) + '</div></div>';
            }
            return '<div class="ag-msg agent"><div class="ag-av">' + TA.icon('bot', 'sm') + '</div>' +
              '<div class="ag-bubble">' + m.text + '</div></div>';
          }).join('') :
            '<div class="rs-qa-empty">' + TA.icon('message', 'xl') +
              '<div class="e-title">问我任何和研报、公告、新闻有关的问题</div>' +
              '<div class="e-desc">例如「某公司最近评级变化」「某行业目标价趋势」</div></div>';
          var box = root.querySelector('#qaChat');
          box.scrollTop = box.scrollHeight;
        }
        function send(text) {
          text = (text || '').trim();
          if (!text) return;
          qaState.msgs.push({ role: 'user', text: text });
          qaState.msgs.push({
            role: 'ai',
            text: '<span class="tag warn">AI 待接入</span> 已记录你的问题：「' + TA.esc(text) + '」。' +
              '接入后这里会给出带引用的回答，每条结论都可跳转到对应研报 / 公告 / 新闻原文。'
          });
          qaState.input = '';
          root.querySelector('#qaInput').value = '';
          render();
        }
        render();

        function bindSend() {
          root.querySelector('#qaSend').addEventListener('click', function () { send(root.querySelector('#qaInput').value); });
          root.querySelector('#qaInput').addEventListener('keydown', function (e) {
            if (e.key === 'Enter') send(this.value);
          });
          root.querySelector('#qaInput').addEventListener('input', function (e) { qaState.input = e.target.value; });
        }
        bindSend();
        TA.on(root, 'click', '#qaSuggest .chip', function (e, t) { send(t.getAttribute('data-q')); });
        root.querySelector('#qaClear').addEventListener('click', function () {
          if (!qaState.msgs.length) return;
          qaState.msgs = [];
          render();
          TA.ui.toast({ title: '对话已清空', type: 'success' });
        });
      }
    };
  };

  /* ==========================================================
     7.6 我的关注
     ========================================================== */
  P.researchFollow = function () {
    var html = crumbs('我的关注') +
      head('我的关注',
        '订阅股票 / 行业 / 主题，动态聚合推送',
        '<a class="btn btn-default" href="#/research">研报中心</a>');

    html += '<div class="grid grid-3 mb16">' + followBlock('stocks', '股票', 'user') +
      followBlock('industries', '行业', 'layers') + followBlock('topics', '主题', 'flame') + '</div>';

    html += '<div class="card"><div class="card-head"><span class="ct">关注动态</span>' +
      '<span class="ch-hint">根据你的关注项聚合</span></div>' +
      '<div class="card-body"><div class="timeline">' +
        '<div class="tl-item active"><div class="tl-t">你关注的 白酒行业 新增 4 篇研报<span class="tl-time">2 小时前</span></div>' +
          '<div class="tl-d">其中 2 篇上调评级，1 篇给出新的目标价</div></div>' +
        '<div class="tl-item"><div class="tl-t">贵州茅台 发布半年度报告<span class="tl-time">昨天</span></div>' +
          '<div class="tl-d">营收同比 +9.2%，机构一致预期维持买入</div></div>' +
        '<div class="tl-item"><div class="tl-t">你关注的 AI 算力 主题热度上升<span class="tl-time">2 天前</span></div>' +
          '<div class="tl-d">近 7 日相关研报数量环比 +60%，新闻提及量翻倍</div></div>' +
        '<div class="tl-item"><div class="tl-t">宁德时代 触发你的预警规则<span class="tl-time">3 天前</span></div>' +
          '<div class="tl-d">日跌幅超过 3%，已推送站内与邮件提醒</div></div>' +
      '</div></div></div>';

    function followBlock(key, label, icon) {
      return '<div class="card rs-follow-card" data-block="' + key + '">' +
        '<div class="card-head"><span class="ct">' + TA.icon(icon, 'sm') + ' 关注的' + label + '</span></div>' +
        '<div class="card-body">' +
          '<div class="chip-wrap" data-list="' + key + '"></div>' +
          '<div class="rs-follow-add"><input class="input sm" data-new="' + key + '" placeholder="添加' + label + '">' +
            '<button class="btn btn-soft btn-sm" data-add="' + key + '">' + TA.icon('plus') + '</button></div>' +
        '</div></div>';
    }

    return {
      html: html,
      mount: function (root) {
        function renderLists() {
          var f = TA.store.follows();
          root.querySelector('[data-list="stocks"]').innerHTML = f.stocks.length ?
            f.stocks.map(function (c) {
              var s = TA.mock.stock(c);
              return '<span class="chip active" data-rm="stocks" data-v="' + TA.esc(c) + '">' + TA.esc(s ? s.name : c) +
                '<span class="x">' + TA.svg('x') + '</span></span>';
            }).join('') : '<span class="text-xs muted-2">还没有关注任何股票</span>';
          root.querySelector('[data-list="industries"]').innerHTML = f.industries.length ?
            f.industries.map(function (i) {
              return '<span class="chip active" data-rm="industries" data-v="' + TA.esc(i) + '">' + TA.esc(i) +
                '<span class="x">' + TA.svg('x') + '</span></span>';
            }).join('') : '<span class="text-xs muted-2">还没有关注任何行业</span>';
          root.querySelector('[data-list="topics"]').innerHTML = f.topics.length ?
            f.topics.map(function (i) {
              return '<span class="chip active" data-rm="topics" data-v="' + TA.esc(i) + '">' + TA.esc(i) +
                '<span class="x">' + TA.svg('x') + '</span></span>';
            }).join('') : '<span class="text-xs muted-2">还没有关注任何主题</span>';
        }
        renderLists();

        TA.on(root, 'click', '[data-add]', function (e, t) {
          var key = t.getAttribute('data-add');
          var input = root.querySelector('[data-new="' + key + '"]');
          var v = input.value.trim();
          if (!v) return;
          TA.store.update('follows', function (f) {
            if (f[key].indexOf(v) < 0) f[key].push(v);
            return f;
          });
          input.value = '';
          renderLists();
          TA.ui.toast({ title: '已添加关注', type: 'success' });
        });
        TA.on(root, 'click', '[data-rm]', function (e, t) {
          var key = t.getAttribute('data-rm'), v = t.getAttribute('data-v');
          TA.store.update('follows', function (f) {
            f[key] = f[key].filter(function (x) { return x !== v; });
            return f;
          });
          renderLists();
        });
        root.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' && e.target.hasAttribute && e.target.hasAttribute('data-new')) {
            var btn = root.querySelector('[data-add="' + e.target.getAttribute('data-new') + '"]');
            if (btn) btn.click();
          }
        });
      }
    };
  };

})(window);
