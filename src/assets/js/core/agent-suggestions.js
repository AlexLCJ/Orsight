/* Local, explainable questions from the same quote snapshot as the market dashboard. */
(function (global) {
  'use strict';
  var TA = global.TA;
  var DAY = 86400000;
  function list(value) { return Array.isArray(value) ? value : []; }
  function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max || 80) : ''; }
  function number(value) { return typeof value === 'number' && isFinite(value); }
  function pct(value) { return (value > 0 ? '+' : '') + value.toFixed(2) + '%'; }
  function item(title, question, reason, entity) { return { title: title, text: question, reason: reason, entity: entity || '' }; }
  function timeLabel(value) {
    var date = new Date(value);
    return isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
    });
  }
  function build(options) {
    options = options || {};
    var now = options.now || Date.now(), batch = Math.max(0, Math.floor(options.batch || 0));
    var snapshot = options.snapshot;
    var trusted = snapshot && typeof snapshot.source === 'string' && snapshot.source && Array.isArray(snapshot.stocks);
    var when = trusted ? Date.parse(snapshot.retrievedAt) : NaN;
    var old = !isFinite(when) || now - when > 18 * 3600000 || when > now + 300000;
    var stale = trusted && (snapshot.stale === true || old);
    var stocks = trusted ? snapshot.stocks.filter(function (s) { return s && /^\d{6}$/.test(s.code) && text(s.name, 40); }) : [];
    var stockMap = {};
    stocks.forEach(function (s) { stockMap[s.code] = s; });
    var indices = trusted ? list(snapshot.indices).filter(function (i) { return i && text(i.name) && number(i.pct); }) : [];
    var summary = trusted && snapshot.summary || {};
    var up = number(summary.up) && summary.up >= 0 ? summary.up : null;
    var down = number(summary.down) && summary.down >= 0 ? summary.down : null;
    var flat = number(summary.flat) && summary.flat >= 0 ? summary.flat : 0;
    var total = up !== null && down !== null ? up + down + flat : 0;
    var ratio = total ? up / total : null;
    var positives = indices.filter(function (i) { return i.pct > 0; }).length;
    var negatives = indices.filter(function (i) { return i.pct < 0; }).length;
    var stamp = timeLabel(trusted && snapshot.retrievedAt);
    var marketReason = (stale ? '缓存快照' : '行情快照') + (stamp ? ' · ' + stamp : ' · 时间未知');
    var facts = total ? '上涨 ' + up + ' 家 / 下跌 ' + down + ' 家' : '';
    var market = [], watch = [], history = [], general = [
      item('先看市场全貌', '帮我查看最新 A 股指数和涨跌家数，区分市场整体方向与个股分化。', '先核对行情，再讨论原因'),
      item('核查消息与事实', '解读公司公告时，如何区分已经披露的事实、市场推测和仍缺少的资料？', '从证据出发'),
      item('验证一个想法', '把单只股票均线交叉的想法整理成回测规则，需要先确定哪些参数？', '形成规则后再确认回测'),
      item('把风险想清楚', '研究一家公司时，财务、估值和现金流分别应核查哪些风险？', '先建立研究框架'),
      item('检查数据时间', '分析最新行情和财报时，怎样核对交易日期、报告期与公告日期，避免混用？', '核对数据口径')
    ];
    var notice = trusted ? (snapshot.source + (stamp ? ' · 抓取于 ' + stamp : '') +
      (stale ? ' · 缓存或较早快照，请先核对最新行情' : ' · 抓取时间不等于交易时间')) : '行情暂未取得，先从关注与研究问题开始';
    if (trusted && (total || indices.length)) {
      if (stale) {
        market.push(item('回看这份行情', '结合这份较早的行情快照，市场有哪些特征？请先核对最新数据再作比较。', marketReason + (facts ? ' · ' + facts : '')));
      } else {
        var diverged = (positives && negatives) || (positives && ratio !== null && ratio < .35) ||
          (negatives && ratio !== null && ratio > .65);
        var rising = !diverged && positives > 0 && negatives === 0 && ratio !== null && ratio >= .65;
        var falling = !diverged && negatives > 0 && positives === 0 && ratio !== null && ratio <= .35;
        var title = diverged ? '看懂市场分化' : rising ? '这轮普涨怎么看' : falling ? '这轮下跌怎么看' : '看清市场结构';
        var question = diverged ? (positives && negatives
          ? '当前快照中主要指数涨跌分化，结合可取得的个股涨跌分布，应如何理解这种差异，哪些解释还需要证据？'
          : '当前快照中指数与个股表现存在分化，应如何理解这种背离，哪些解释还需要证据？')
          : rising ? '当前快照显示市场普涨，这轮上涨有哪些特征？哪些证据支持持续，哪些风险值得关注？'
            : falling ? '当前快照显示市场普遍下跌，回落有哪些特征？应优先核查哪些风险和可能的反例？'
              : '结合当前指数和涨跌家数，A 股整体方向与内部结构有哪些不同？';
        if ((rising || falling) && indices.length) {
          var focus = indices.slice().sort(function (a, b) { return rising ? b.pct - a.pct : a.pct - b.pct; })[0];
          question = '快照中' + text(focus.name, 30) + ' ' + pct(focus.pct) + (rising ? '，市场普涨。' : '，市场普遍下跌。') +
            (rising ? '这轮上涨能否持续？' : '这轮回落有哪些特征？') + '请分析支持证据、反例和主要风险。';
        }
        market.push(item(title, question, marketReason + (facts ? ' · ' + facts : '')));
        if (total) market.push(item('从涨跌家数看广度', '当前快照中上涨 ' + up + ' 家、下跌 ' + down + ' 家。这种市场广度说明什么，又有哪些判断局限？', marketReason));
        if (indices.length) {
          var ranked = indices.slice().sort(function (a, b) { return b.pct - a.pct; });
          var strongest = ranked[0], weakest = ranked[ranked.length - 1];
          if (strongest !== weakest) market.push(item('比较指数表现', strongest.name + ' ' + pct(strongest.pct) + '，' +
            weakest.name + ' ' + pct(weakest.pct) + '。两者表现为何不同？请区分事实与待验证的解释。', marketReason));
        }
      }
    }

    // Read only explicitly saved preferences; the caller deliberately avoids store Demo defaults.
    var codes = [];
    list(options.watchlists).forEach(function (w) { list(w && w.items).forEach(function (code) { if (codes.indexOf(code) < 0) codes.push(code); }); });
    list(options.follows && options.follows.stocks).forEach(function (code) { if (codes.indexOf(code) < 0) codes.push(code); });
    codes.map(function (code) { return stockMap[code] || (/^\d{6}$/.test(code) ? { code: code, name: code } : null); })
      .filter(Boolean).sort(function (a, b) { return (number(b.pct) ? Math.abs(b.pct) : -1) - (number(a.pct) ? Math.abs(a.pct) : -1); })
      .slice(0, 12).forEach(function (s) {
        var name = text(s.name, 40), move = !stale && number(s.pct) ? '快照中' + name + '涨跌幅为 ' + pct(s.pct) + '，' : '';
        watch.push(item('看看自选 · ' + name, move + '帮我结合' + name + '（' + s.code + '）的行情、最新财报和公告，分析值得关注的变化与风险。',
          '来自已保存的自选 / 股票关注' + (move ? ' · ' + marketReason : ''), s.code));
      });

    var interests = {}, seenSessions = {}, entries = [];
    list(options.records).slice(0, 80).forEach(function (record) {
      if (!record) return;
      if (record.sessionId) seenSessions[record.sessionId] = true;
      var questions = list(record.messages).filter(function (m) { return m && m.role === 'user'; }).slice(-20)
        .map(function (m) { return m.text; });
      if (!questions.length) questions = [record.question];
      entries.push({ questions: questions, at: record.updatedAtISO || record.createdAtISO });
    });
    list(options.sessions).slice(0, 100).forEach(function (s) {
      if (s && !seenSessions[s.sessionId]) entries.push({ questions: [s.title], at: s.updatedAt || s.createdAt });
    });
    var named = stocks.slice().sort(function (a, b) { return b.name.length - a.name.length; });
    function remember(id, name, score, topic) {
      var entry = interests[id] || { id: id, name: name, score: 0, topic: topic };
      entry.score += score; interests[id] = entry;
    }
    var topics = ['半导体', '新能源', '人工智能', '机器人', '白酒', '银行', '均线', '回测'];
    entries.forEach(function (entry) {
      var at = Date.parse(entry.at), age = now - at;
      if (!isFinite(at) || age < -DAY || age > 30 * DAY) return;
      var seen = {}, score = 1 + Math.max(0, 7 - age / DAY);
      entry.questions.forEach(function (q) {
        q = text(q, 1000);
        var matched = [];
        (q.match(/\b\d{6}\b/g) || []).forEach(function (code) {
          if (stockMap[code] || /^(00|30|60|68|43|83|87|92)\d{4}$/.test(code)) matched.push(stockMap[code] || { code: code, name: code });
        });
        named.forEach(function (s) { if (s.name.length >= 2 && q.indexOf(s.name) >= 0 && !matched.some(function (m) { return m.name.indexOf(s.name) >= 0; })) matched.push(s); });
        matched.forEach(function (s) { if (!seen[s.code]) { remember(s.code, text(s.name, 40), score, false); seen[s.code] = true; } });
        topics.forEach(function (topic) { if (q.indexOf(topic) >= 0 && !seen[topic]) { remember(topic, topic, score, true); seen[topic] = true; } });
      });
    });
    Object.keys(interests).map(function (id) { return interests[id]; }).sort(function (a, b) { return b.score - a.score || a.id.localeCompare(b.id); })
      .slice(0, 12).forEach(function (s) {
        history.push(item('继续研究 · ' + s.name, s.topic
          ? '继续研究之前讨论的' + s.name + '：结合可核查的资料，哪些结论需要更新，还有哪些风险或反例？'
          : '继续研究' + s.name + '（' + s.id + '）：结合最新财报、公告和行情，哪些变化值得重新核查？', '来自近 30 天的用户对话', s.id));
      });
    list(options.follows && options.follows.industries).concat(list(options.follows && options.follows.topics)).slice(0, 12).forEach(function (topic) {
      topic = text(topic, 30);
      if (topic) watch.push(item('跟踪关注 · ' + topic, '帮我梳理' + topic + '值得跟踪的指标、相关公司和主要风险，标明已有资料与待核查的部分。', '来自已保存的主题关注', topic));
    });

    var chosen = [], usedEntities = {};
    function choose(pool) {
      for (var i = 0; i < pool.length; i++) {
        var next = pool[(batch + i) % pool.length];
        if ((next.entity && usedEntities[next.entity]) || chosen.some(function (s) { return s.text === next.text; })) continue;
        chosen.push(next); if (next.entity) usedEntities[next.entity] = true; return;
      }
    }
    choose(market.length ? market : general);
    choose(watch);
    choose(history);
    while (chosen.length < 3) {
      var before = chosen.length;
      choose(watch.concat(history, market.length ? general.slice(1) : general));
      if (chosen.length === before) break;
    }
    return { items: chosen.slice(0, 3), notice: notice, personalized: !!(watch.length || history.length) };
  }
  TA.agentSuggestions = { build: build };
})(window);
