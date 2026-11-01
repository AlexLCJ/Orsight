/* ==========================================================
   pages/system.js — 设置 / 帮助与引导 / 账户与用量 / 通知中心
   （少量新样式放 pages-research.css，.sy- 前缀）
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

  /* ==========================================================
     8.3 / 8.6 设置
     ========================================================== */
  var setState = { tab: 'appearance' };

  P.settings = function () {
    var s = TA.store.settings();
    var tabs = [['appearance', '外观'], ['notify', '通知设置'], ['quota', '额度与数据'], ['about', '关于与合规']];

    var html = head('设置', '外观 / 通知 / 额度 / 合规，改动即时保存',
      '<a class="btn btn-default" href="#/account">' + TA.icon('user') + '账户与用量</a>');

    html += '<div class="tabs" id="setTabs">' +
      tabs.map(function (t) {
        return '<div class="tab ' + (setState.tab === t[0] ? 'active' : '') + '" data-t="' + t[0] + '">' + t[1] + '</div>';
      }).join('') + '</div>';

    html += '<div class="card"><div class="card-body" id="setBody"></div></div>';

    return {
      html: html,
      mount: function (root) {
        function render() {
          var st = TA.store.settings();
          var body = root.querySelector('#setBody');
          if (setState.tab === 'appearance') {
            body.innerHTML =
              '<div class="switch-row">' +
                '<div class="sr-main"><div class="sr-title">深色主题</div>' +
                  '<div class="sr-desc">深色更适合盯盘，浅色更适合白天。选择会被记住。</div></div>' +
                '<label class="switch"><input type="checkbox" id="themeSwitch"' + (TA.theme.current() === 'dark' ? ' checked' : '') + '><span class="track"></span></label>' +
              '</div>' +
              '<div class="switch-row">' +
                '<div class="sr-main"><div class="sr-title">默认市场</div>' +
                  '<div class="sr-desc">行情看板默认展示的市场</div></div>' +
                '<select class="select" id="mktDefault" style="width:120px">' +
                  ['A股', '港股', '美股'].map(function (m) {
                    return '<option' + (st.market === m[0] ? ' selected' : '') + ' value="' + m[0] + '">' + m + '</option>';
                  }).join('') + '</select>' +
              '</div>' +
              '<div class="switch-row">' +
                '<div class="sr-main"><div class="sr-title">涨跌颜色（A 股约定）</div>' +
                  '<div class="sr-desc">涨红跌绿，符合国内软件习惯</div></div>' +
                '<span class="row gap8"><span class="tag red">涨 +2.3%</span><span class="tag green">跌 -1.5%</span></span>' +
              '</div>';
            body.querySelector('#themeSwitch').addEventListener('change', function () {
              TA.theme.toggle();
              this.checked = TA.theme.current() === 'dark';
            });
            body.querySelector('#mktDefault').addEventListener('change', function () {
              TA.store.update('settings', function (x) { x.market = this.value; return x; }.bind(this));
              TA.ui.toast({ title: '已保存', type: 'success', duration: 1400 });
            });
          } else if (setState.tab === 'notify') {
            var ch = [
              ['site', '站内通知', '在页面右上角通知中心里显示'],
              ['mail', '邮件通知', '发送到你注册的邮箱'],
              ['wechat', '微信通知', '需要先绑定微信（待接入）']
            ];
            var ev = [
              ['alert', '行情预警触发', '价格突破 / 涨跌幅 / 金叉死叉 / 量能异动'],
              ['agent', '投研任务', '投研助手完成研究或需要你补充信息'],
              ['report', '研报更新', '关注的股票 / 行业有新研报']
            ];
            body.innerHTML =
              '<div class="sy-sec-label">通知渠道</div>' +
              ch.map(function (c) {
                return '<div class="switch-row"><div class="sr-main"><div class="sr-title">' + c[1] + '</div>' +
                  '<div class="sr-desc">' + c[2] + '</div></div>' +
                  '<label class="switch ' + (c[0] === 'wechat' ? 'disabled' : '') + '">' +
                    '<input type="checkbox" data-ch="' + c[0] + '"' + (st.notify[c[0]] ? ' checked' : '') + '><span class="track"></span></label></div>';
              }).join('') +
              '<div class="sy-sec-label mt20">通知事件</div>' +
              ev.map(function (c) {
                return '<div class="switch-row"><div class="sr-main"><div class="sr-title">' + c[1] + '</div>' +
                  '<div class="sr-desc">' + c[2] + '</div></div>' +
                  '<label class="switch"><input type="checkbox" data-ev="' + c[0] + '"' + (st.notify[c[0]] ? ' checked' : '') + '><span class="track"></span></label></div>';
              }).join('') +
              '<div class="notice mt16"><span class="n-icon">' + TA.icon('info') + '</span>' +
                '<div>邮件 / 微信通道依赖服务端推送能力，<b>当前版本尚未接入</b>，开关仅保存在本地。</div></div>';
            body.addEventListener('change', function (e) {
              var ch2 = e.target.getAttribute && e.target.getAttribute('data-ch');
              var ev2 = e.target.getAttribute && e.target.getAttribute('data-ev');
              if (!ch2 && !ev2) return;
              var key = ch2 || ev2;
              TA.store.update('settings', function (x) { x.notify[key] = e.target.checked; return x; });
              TA.ui.toast({ title: '已保存', type: 'success', duration: 1200 });
            });
          } else if (setState.tab === 'quota') {
            var q = st.quota;
            var usedPct = Math.min(100, Math.round(q.used / q.total * 100));
            body.innerHTML =
              '<div class="sy-quota-head"><div><div class="sy-sec-label">本月 AI 额度 · 演示</div>' +
                '<div class="text-sm muted">演示用量 ' + q.used + ' / ' + q.total + ' 点 · ' + usedPct + '%</div></div>' +
                '<span class="tag ' + (usedPct > 80 ? 'red' : (usedPct > 50 ? 'warn' : 'green')) + '">' +
                  (usedPct > 80 ? '即将用尽' : (usedPct > 50 ? '正常' : '充足')) + '</span></div>' +
              '<div class="progress mt12"><div class="bar ' + (usedPct > 80 ? 'bad' : (usedPct > 50 ? 'warn' : '')) + '" style="width:' + usedPct + '%"></div></div>' +
              '<div class="notice mt16"><span class="n-icon">' + TA.icon('zap') + '</span>' +
                '<div>额度数字是 Demo 展示。未来接入模型 API 后，才会按实际调用记录用量，并在长任务前显示费用估计。</div></div>' +
              '<div class="sy-quota-head mt20"><div class="sy-sec-label">数据说明</div></div>' +
              '<div class="text-sm muted" style="line-height:2">' +
                '行情：当前为 Demo 模拟数据，真实数据源待接入<br>' +
                '研报：当前为 Demo 模拟数据，授权资料检索待接入<br>' +
                '回测：当前为本地演示结果，Python 真实执行待接入<br>' +
                '安全：当前未接入模型 API Key，也不连接券商账户</div>';
          } else {
            body.innerHTML =
              '<div class="text-sm" style="line-height:2.1">' +
                '<b>Orsight 观序</b><br>AI Research. Informed Decisions.<br>看见规律，判断有据。<br>' +
                '<span class="muted">完整投资 Web 工作台，以自然语言投研助手为重点；当前展示前端 Demo。</span></div>' +
              '<div class="notice danger mt16"><span class="n-icon">' + TA.icon('alert') + '</span>' +
                '<div><b>重要声明</b>：本产品所有内容（含 AI 投研输出、回测结果）均<b>不构成投资建议</b>；' +
                '当前 Demo 数据和报告仅供界面演示；市场有风险，投资需谨慎。</div></div>' +
              '<div class="row gap8 mt16">' +
                '<button class="btn btn-default btn-sm" id="resetData">' + TA.icon('rotate') + '重置演示数据</button>' +
              '</div>';
            body.querySelector('#resetData').addEventListener('click', function () {
              TA.ui.confirm({
                title: '重置演示数据？', danger: true, okText: '重置',
                message: '将清空本地保存的自选、策略、因子、回测与模拟盘数据，恢复到初始演示状态。'
              }).then(function (ok) {
                if (!ok) return;
                TA.store.clear();
                TA.ui.toast({ title: '已重置，正在刷新…', type: 'success' });
                setTimeout(function () { location.reload(); }, 600);
              });
            });
          }
        }
        render();

        TA.on(root, 'click', '#setTabs .tab', function (e, t) {
          setState.tab = t.getAttribute('data-t');
          root.querySelectorAll('#setTabs .tab').forEach(function (x) { x.classList.toggle('active', x === t); });
          render();
        });
      }
    };
  };

  /* ==========================================================
     8.5 帮助与引导
     ========================================================== */
  P.help = function () {
    var html = head('帮助与引导', '三步上手 · 术语都能看得懂');

    html += '<div class="grid grid-3 mb20">' +
      [['filter', '① 先选股', '用筛选器或模板挑出符合你想法的股票', '#/screener', '去选股'],
       ['barChart', '② 再回测', '把想法放到历史数据里验证，看可信度体检', '#/backtest/new', '去回测'],
       ['wallet', '③ 模拟跟踪', '满意了先用虚拟资金持续观察，不急着动真钱', '#/trade', '去模拟跟踪']].map(function (s) {
        return '<div class="card hoverable sy-guide-card"><div class="card-body">' +
          '<div class="sy-guide-icon">' + TA.icon(s[0], 'lg') + '</div>' +
          '<div class="bold mt12">' + s[1] + '</div>' +
          '<div class="text-sm muted mt4" style="line-height:1.7">' + s[2] + '</div>' +
          '<a class="btn btn-soft btn-sm mt12" href="' + s[3] + '">' + s[4] + TA.icon('arrowRight') + '</a>' +
        '</div></div>';
      }).join('') + '</div>';

    // 术语表
    var terms = Object.keys(TA.TERMS).filter(function (k) { return k !== '因子'; });
    html += '<div class="card mb16"><div class="card-head"><span class="ct">常用术语</span>' +
      '<span class="ch-hint">全站名词下方有虚线的都可以悬停查看解释</span></div>' +
      '<div class="card-body"><div class="sy-term-grid">' +
      terms.map(function (k) {
        return '<div class="sy-term-item"><div class="sy-term-k">' + TA.esc(k) + '</div>' +
          '<div class="sy-term-v">' + TA.esc(TA.TERMS[k]) + '</div></div>';
      }).join('') + '</div></div></div>';

    // FAQ
    var FAQ = [
      ['回测收益很高，是不是就能赚钱了？', '不能这样判断。当前 Demo 的回测报告只是界面演示，不是真实 Python 计算。以后接入真实回测，也要核对数据区间、费用、过拟合和样本外表现。'],
      ['AI 会不会替我买股票？', '不会。投研助手帮助整理问题、查找证据和形成策略草案；规则需要你确认，历史验证交给回测模块。本产品不通过 Agent 执行真实下单。'],
      ['行情数据是实时的吗？', '不是。当前页面使用 Demo 模拟数据，真实行情源尚未接入。以后接入时会标明数据来源、时间和延迟。'],
      ['可以做实盘交易吗？', '不做。出于合规考虑，产品止步于模拟盘；你确认策略后，自行在券商 App 下单。'],
      ['我的数据存在哪里？', '当前 Demo 中的自选、策略和研究提交记录保存在你自己的浏览器本地；还没有接入模型 API Key 或券商账户。']
    ];
    html += '<div class="card"><div class="card-head"><span class="ct">常见问题</span></div>' +
      '<div class="card-body"><div class="accordion">' +
      FAQ.map(function (f, i) {
        return '<div class="acc-item' + (i === 0 ? ' open' : '') + '">' +
          '<div class="acc-head"><b>' + TA.esc(f[0]) + '</b><span class="acc-chev">' + TA.svg('chevronDown') + '</span></div>' +
          '<div class="acc-body">' + TA.esc(f[1]) + '</div></div>';
      }).join('') + '</div></div></div>';

    return {
      html: html,
      mount: function (root) {
        TA.on(root, 'click', '.acc-head', function (e, t) {
          var item = t.closest('.acc-item');
          item.classList.toggle('open');
        });
      }
    };
  };

  /* ==========================================================
     8.2 账户与用量
     ========================================================== */
  P.account = function () {
    var st = TA.store.settings();
    var q = st.quota;
    var usedPct = Math.min(100, Math.round(q.used / q.total * 100));
    var html = head('账户与用量', '演示账号 · 数据仅保存在本地浏览器',
      '<a class="btn btn-default" href="#/settings">' + TA.icon('settings') + '设置</a>');

    html += '<div class="card mb16"><div class="card-body row gap16 wrap">' +
      '<div class="avatar" style="width:56px;height:56px;font-size:20px">李</div>' +
      '<div><div class="bold" style="font-size:16px">李小满</div>' +
        '<div class="text-sm muted mt4">138****6789 · demo@tradingassistant.cn</div>' +
        '<div class="mt8"><span class="tag">体验版</span><span class="tag outline ml8">注册于 2026-08-20</span></div></div>' +
      '<span class="spacer"></span>' +
      '<button class="btn btn-danger-soft" id="logoutBtn">' + TA.icon('logOut') + '退出登录</button>' +
    '</div></div>';

    html += '<div class="card mb16"><div class="card-head"><span class="ct">AI 额度</span>' +
      '<span class="ch-hint">每月 1 日重置</span></div><div class="card-body">' +
      '<div class="row between mb8"><span class="text-sm">已用 <b>' + q.used + '</b> / ' + q.total + ' 点</span>' +
        '<span class="text-sm muted">' + usedPct + '%</span></div>' +
      '<div class="progress"><div class="bar ' + (usedPct > 80 ? 'bad' : (usedPct > 50 ? 'warn' : '')) + '" style="width:' + usedPct + '%"></div></div>' +
      '<div class="row gap8 mt16 text-xs muted">' +
        '<span>' + TA.icon('sparkles', 'sm') + ' AI 挖信号 40 点/次</span>' +
        '<span>' + TA.icon('fileText', 'sm') + ' 研报速读 5 点/篇</span>' +
        '<span>' + TA.icon('message', 'sm') + ' 智能问答 2 点/次</span>' +
      '</div></div></div>';

    var records = [
      ['2026-09-07 10:12', 'AI 挖信号', '动量方向 · 1 轮', '-40'],
      ['2026-09-06 16:40', '研报速读', '贵州茅台：2026 中报点评', '-5'],
      ['2026-09-06 09:30', '智能问答', '「宁德时代目标价」', '-2'],
      ['2026-09-05 20:11', '额度提醒', '本月已使用 128 点', '0']
    ];
    html += '<div class="table-wrap"><div id="accRecords"></div></div>';

    return {
      html: html,
      mount: function (root) {
        TA.table.render(root.querySelector('#accRecords'), {
          rowKey: '0', rows: records, pageSize: 10,
          columns: [
            { key: '0', title: '时间' },
            { key: '1', title: '类型', html: function (r) { return '<span class="tag gray">' + TA.esc(r[1]) + '</span>'; } },
            { key: '2', title: '内容' },
            { key: '3', title: '额度变动', align: 'right', html: function (r) {
              return '<span class="' + (r[3] === '0' ? 'muted' : 'up') + '">' + r[3] + '</span>';
            } }
          ],
          onRowClick: function () {}
        });
        root.querySelector('#logoutBtn').addEventListener('click', function () {
          TA.ui.confirm({
            title: '退出登录？', okText: '退出',
            message: '当前为演示环境，退出只是打个招呼，不会真的清除数据。'
          }).then(function (ok) {
            if (ok) TA.ui.toast({ title: '演示环境暂不支持真实登出', type: 'info' });
          });
        });
      }
    };
  };

  /* ==========================================================
     通知中心
     ========================================================== */
  var notifTab = 'all';

  P.notificationsPage = function () {
    var html = head('通知中心', '预警 / Agent / 回测 / 研报 / 系统消息',
      '<button class="btn btn-default" id="markAll">' + TA.icon('check') + '全部已读</button>' +
      '<a class="btn btn-default" href="#/settings">' + TA.icon('settings') + '通知设置</a>');

    html += '<div class="tabs" id="ntTabs">' +
      [['all', '全部'], ['alert', '预警'], ['agent', 'Agent'], ['backtest', '回测'], ['report', '研报'], ['system', '系统']].map(function (t) {
        return '<div class="tab ' + (notifTab === t[0] ? 'active' : '') + '" data-t="' + t[0] + '">' + t[1] + '</div>';
      }).join('') + '</div>';

    html += '<div class="table-wrap"><div id="ntList"></div></div>';

    return {
      html: html,
      mount: function (root) {
        var ICON = { alert: 'bell', agent: 'bot', backtest: 'barChart', report: 'fileText', system: 'info' };
        function render() {
          var list = TA.store.notifications().filter(function (n) {
            return notifTab === 'all' || n.type === notifTab;
          });
          root.querySelector('#ntList').innerHTML = list.length ? list.map(function (n) {
            return '<div class="rs-news-item' + (n.read ? '' : ' unread') + '" data-id="' + n.id + '" style="cursor:pointer">' +
              '<span style="color:var(--brand);flex-shrink:0;margin-top:2px">' + TA.icon(ICON[n.type] || 'info') + '</span>' +
              '<div style="flex:1;min-width:0">' +
                '<div class="rs-nw-title" style="' + (n.read ? 'color:var(--muted);font-weight:400' : 'font-weight:600') + '">' + TA.esc(n.title) + '</div>' +
                '<div class="rs-nw-meta">' + TA.esc(n.desc) + ' · ' + n.time + '</div>' +
              '</div>' +
              (n.read ? '' : '<span class="nt-unread-dot"></span>') +
            '</div>';
          }).join('') : TA.ui.empty({ icon: 'inbox', title: '没有通知', desc: '新的预警、投研任务和研报更新会出现在这里。' });
        }
        render();

        TA.on(root, 'click', '#ntTabs .tab', function (e, t) {
          notifTab = t.getAttribute('data-t');
          root.querySelectorAll('#ntTabs .tab').forEach(function (x) { x.classList.toggle('active', x === t); });
          render();
        });
        TA.on(root, 'click', '#markAll', function () {
          TA.store.saveNotifications(TA.store.notifications().map(function (n) { n.read = true; return n; }));
          TA.shell.refreshNotifyDot();
          render();
          TA.ui.toast({ title: '已全部标记为已读', type: 'success' });
        });
        TA.on(root, 'click', '.rs-news-item[data-id]', function (e, t) {
          var id = t.getAttribute('data-id');
          TA.store.saveNotifications(TA.store.notifications().map(function (n) { if (n.id === id) n.read = true; return n; }));
          TA.shell.refreshNotifyDot();
          render();
        });
      }
    };
  };

})(window);
