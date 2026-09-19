/* ==========================================================
   mock.js — 本地模拟数据
   说明：AI 能力与行情接口尚未接入，所有数据由本地生成，
        保证每次刷新结果稳定（基于种子随机）。
   ========================================================== */
(function (global) {
  'use strict';
  var TA = global.TA;
  var mock = TA.mock = {};

  /* =============== 基础股票池 =============== */
  var RAW = [
    ['600519', '贵州茅台', '白酒'], ['000858', '五粮液', '白酒'], ['000568', '泸州老窖', '白酒'],
    ['600036', '招商银行', '银行'], ['601318', '中国平安', '保险'], ['601398', '工商银行', '银行'],
    ['601288', '农业银行', '银行'], ['601939', '建设银行', '银行'], ['600000', '浦发银行', '银行'],
    ['002142', '宁波银行', '银行'], ['601166', '兴业银行', '银行'], ['000001', '平安银行', '银行'],
    ['300750', '宁德时代', '电池'], ['002594', '比亚迪', '汽车'], ['300014', '亿纬锂能', '电池'],
    ['002460', '赣锋锂业', '锂'], ['002466', '天齐锂业', '锂'], ['300124', '汇川技术', '工控'],
    ['601012', '隆基绿能', '光伏'], ['688599', '天合光能', '光伏'], ['300274', '阳光电源', '光伏'],
    ['002129', 'TCL中环', '光伏'], ['600900', '长江电力', '电力'], ['601985', '中国核电', '电力'],
    ['600011', '华能国际', '电力'], ['003816', '中国广核', '电力'],
    ['300059', '东方财富', '证券'], ['600030', '中信证券', '证券'], ['600570', '恒生电子', '软件'],
    ['002415', '海康威视', '电子'], ['002475', '立讯精密', '电子'], ['688036', '传音控股', '电子'],
    ['688981', '中芯国际', '半导体'], ['603501', '韦尔股份', '半导体'], ['002371', '北方华创', '半导体设备'],
    ['300308', '中际旭创', '光模块'], ['000063', '中兴通讯', '通信'], ['600050', '中国联通', '通信'],
    ['600941', '中国移动', '通信'], ['601728', '中国电信', '通信'],
    ['600276', '恒瑞医药', '医药'], ['300760', '迈瑞医疗', '医疗器械'], ['603259', '药明康德', '医药'],
    ['300347', '泰格医药', '医药'], ['600436', '片仔癀', '中药'], ['300015', '爱尔眼科', '医疗服务'],
    ['000333', '美的集团', '家电'], ['000651', '格力电器', '家电'], ['600690', '海尔智家', '家电'],
    ['600887', '伊利股份', '食品饮料'], ['603288', '海天味业', '食品饮料'],
    ['600309', '万华化学', '化工'], ['601899', '紫金矿业', '有色金属'], ['600028', '中国石化', '石油'],
    ['601857', '中国石油', '石油'], ['601088', '中国神华', '煤炭'], ['601225', '陕西煤业', '煤炭'],
    ['000983', '山西焦煤', '煤炭'], ['600188', '兖矿能源', '煤炭'],
    ['600019', '宝钢股份', '钢铁'], ['600585', '海螺水泥', '建材'], ['601668', '中国建筑', '建筑'],
    ['601390', '中国中铁', '建筑'], ['601766', '中国中车', '轨交'],
    ['600048', '保利发展', '房地产'], ['000002', '万科A', '房地产'], ['001979', '招商蛇口', '房地产'],
    ['600104', '上汽集团', '汽车'], ['601633', '长城汽车', '汽车'], ['000625', '长安汽车', '汽车'],
    ['002714', '牧原股份', '农林牧渔'], ['600009', '上海机场', '交通运输'], ['601111', '中国国航', '航空'],
    ['000725', '京东方A', '面板'], ['000100', 'TCL科技', '面板'],
    ['002230', '科大讯飞', '软件'], ['688111', '金山办公', '软件'], ['300454', '深信服', '软件']
  ];

  var BASE = {
    '白酒': 1680, '银行': 8.6, '保险': 46, '电池': 210, '汽车': 26, '锂': 58, '工控': 62,
    '光伏': 22, '电力': 12, '证券': 16, '软件': 48, '电子': 32, '半导体': 78, '半导体设备': 320,
    '光模块': 96, '通信': 11, '医药': 44, '医疗器械': 268, '中药': 128, '医疗服务': 15,
    '家电': 38, '食品饮料': 34, '化工': 82, '有色金属': 14, '石油': 7.2, '煤炭': 19,
    '钢铁': 6.4, '建材': 26, '建筑': 5.8, '轨交': 7.4, '房地产': 9.6,
    '农林牧渔': 42, '交通运输': 38, '航空': 8.4, '面板': 4.6
  };

  var PY = { '贵州茅台': 'GZMT', '五粮液': 'WLY', '招商银行': 'ZSYH', '宁德时代': 'NDSD', '比亚迪': 'BYD' };

  mock.stocks = function (market) {
    if (market === 'HK' || market === 'US') return mock.overseas(market);
    if (!mock._stocks) {
      mock._stocks = RAW.map(function (r) {
        var code = r[0], name = r[1], ind = r[2];
        var rnd = TA.rand(TA.hash(code + name));
        var base = BASE[ind] || 20;
        var price = +(base * (0.6 + rnd() * 1.1)).toFixed(2);
        var pct = +((rnd() - 0.46) * 8).toFixed(2);
        var prev = +(price / (1 + pct / 100)).toFixed(2);
        var amount = Math.round((0.6 + rnd() * 90) * 1e8);
        return {
          code: code, name: name, market: 'A', industry: ind, py: PY[name] || '',
          price: price, prev: prev, change: +(price - prev).toFixed(2), pct: pct,
          open: +(prev * (1 + (rnd() - .5) * .02)).toFixed(2),
          high: +(price * (1 + rnd() * .03)).toFixed(2),
          low: +(price * (1 - rnd() * .03)).toFixed(2),
          amount: amount,
          turnover: +(rnd() * 5 + .2).toFixed(2),
          volumeRatio: +(0.5 + rnd() * 2.5).toFixed(2),
          amplitude: +(rnd() * 6 + 1).toFixed(2),
          mktcap: Math.round(price * (2 + rnd() * 90) * 1e8),
          pe: +(rnd() * 48 + 5).toFixed(1),
          pb: +(rnd() * 9 + .5).toFixed(2),
          roe: +(rnd() * 26 + 1).toFixed(1),
          gross: +(rnd() * 60 + 8).toFixed(1),
          revGrowth: +((rnd() - .3) * 45).toFixed(1),
          profitGrowth: +((rnd() - .35) * 70).toFixed(1),
          dividend: +(rnd() * 5).toFixed(2),
          mainInflow: Math.round((rnd() - .42) * 6e8),
          northInflow: Math.round((rnd() - .45) * 3e8),
          margin: Math.round(price * (rnd() * 3 + .3) * 1e8),
          upDays: Math.floor(rnd() * 5) - 2,
          tags: []
        };
      });
      // 打标签
      var TAGS = ['放量突破', '超跌', '资金流入', 'MA金叉', '缩量整理', '龙头', '高分红', '业绩预增'];
      mock._stocks.forEach(function (s) {
        var rnd = TA.rand(TA.hash(s.code + 'tag'));
        var n = 1 + Math.floor(rnd() * 2);
        for (var i = 0; i < n; i++) s.tags.push(TAGS[Math.floor(rnd() * TAGS.length)]);
        s.tags = s.tags.filter(function (v, i, a) { return a.indexOf(v) === i; });
        s.score = Math.round(50 + rnd() * 45);
      });
    }
    return mock._stocks;
  };

  mock.overseas = function (market) {
    var list = market === 'HK'
      ? [['00700', '腾讯控股', '互联网'], ['09988', '阿里巴巴-W', '互联网'], ['03690', '美团-W', '本地生活'],
         ['01211', '比亚迪股份', '汽车'], ['01810', '小米集团-W', '消费电子'], ['00939', '建设银行', '银行'],
         ['00005', '汇丰控股', '银行'], ['00941', '中国移动', '通信'], ['02318', '中国平安', '保险'], ['01024', '快手-W', '互联网']]
      : [['AAPL', '苹果', '消费电子'], ['MSFT', '微软', '软件'], ['NVDA', '英伟达', '半导体'],
         ['TSLA', '特斯拉', '汽车'], ['AMZN', '亚马逊', '电商'], ['GOOGL', '谷歌A', '互联网'],
         ['META', 'Meta', '互联网'], ['AMD', '超威半导体', '半导体'], ['NFLX', '奈飞', '流媒体'], ['BABA', '阿里巴巴', '电商']];
    return list.map(function (r) {
      var rnd = TA.rand(TA.hash(market + r[0]));
      var base = market === 'HK' ? 120 : 180;
      var price = +(base * (0.3 + rnd() * 2.4)).toFixed(2);
      var pct = +((rnd() - 0.46) * 7).toFixed(2);
      var prev = +(price / (1 + pct / 100)).toFixed(2);
      return {
        code: r[0], name: r[1], market: market, industry: r[2], py: '',
        price: price, prev: prev, change: +(price - prev).toFixed(2), pct: pct,
        open: +(prev * (1 + (rnd() - .5) * .02)).toFixed(2),
        high: +(price * (1 + rnd() * .02)).toFixed(2),
        low: +(price * (1 - rnd() * .02)).toFixed(2),
        amount: Math.round((0.5 + rnd() * 60) * 1e8), turnover: +(rnd() * 3 + .1).toFixed(2),
        volumeRatio: +(0.6 + rnd() * 2).toFixed(2), amplitude: +(rnd() * 5 + 1).toFixed(2),
        mktcap: Math.round(price * (5 + rnd() * 200) * 1e8),
        pe: +(rnd() * 40 + 8).toFixed(1), pb: +(rnd() * 12 + 1).toFixed(2),
        roe: +(rnd() * 30 + 2).toFixed(1), gross: +(rnd() * 55 + 15).toFixed(1),
        revGrowth: +((rnd() - .3) * 40).toFixed(1), profitGrowth: +((rnd() - .3) * 60).toFixed(1),
        dividend: +(rnd() * 3).toFixed(2), mainInflow: Math.round((rnd() - .5) * 5e8),
        northInflow: 0, margin: 0, upDays: Math.floor(rnd() * 5) - 2,
        tags: ['放量突破'], score: Math.round(50 + rnd() * 45)
      };
    });
  };

  mock.stock = function (code) {
    var all = mock.stocks().concat(mock.overseas('HK'), mock.overseas('US'));
    return all.filter(function (s) { return s.code === code; })[0] || mock.stocks()[0];
  };

  mock.search = function (kw) {
    kw = String(kw || '').trim().toLowerCase();
    if (!kw) return [];
    var all = mock.stocks().concat(mock.overseas('HK'), mock.overseas('US'));
    return all.filter(function (s) {
      return s.code.indexOf(kw) === 0 || s.name.indexOf(kw) >= 0 || (s.py || '').toLowerCase().indexOf(kw) === 0;
    }).slice(0, 12);
  };

  /* =============== 指数 =============== */
  mock.indices = function (market) {
    var A = [
      { code: 'sh000001', name: '上证指数', value: 3412.68, pct: 1.24 },
      { code: 'sz399001', name: '深证成指', value: 10887.32, pct: 0.87 },
      { code: 'sz399006', name: '创业板指', value: 2156.90, pct: -0.42 },
      { code: 'sh000688', name: '科创50', value: 1043.55, pct: 0.61 },
      { code: 'sh000300', name: '沪深300', value: 3968.21, pct: 0.95 },
      { code: 'sh000905', name: '中证500', value: 5876.43, pct: 0.33 }
    ];
    var HK = [
      { code: 'hkHSI', name: '恒生指数', value: 19876.4, pct: -0.58 },
      { code: 'hkHSCEI', name: '国企指数', value: 7012.8, pct: -0.42 },
      { code: 'hkHSTECH', name: '恒生科技', value: 4123.6, pct: 1.12 }
    ];
    var US = [
      { code: 'usDJI', name: '道琼斯', value: 43512.7, pct: 0.32 },
      { code: 'usIXIC', name: '纳斯达克', value: 19234.5, pct: 0.78 },
      { code: 'usINX', name: '标普500', value: 5987.3, pct: 0.45 }
    ];
    var list = market === 'HK' ? HK : (market === 'US' ? US : A);
    return list.map(function (it) {
      return {
        code: it.code, name: it.name, value: it.value, pct: it.pct,
        change: +(it.value * it.pct / 100).toFixed(2),
        amount: Math.round(1e11 + Math.random() * 8e11)
      };
    });
  };

  mock.marketSummary = function (market) {
    var rnd = TA.rand(market === 'A' ? 88 : (market === 'HK' ? 66 : 99));
    var up = Math.floor(1800 + rnd() * 1600);
    var down = Math.floor(900 + rnd() * 1400);
    return {
      up: up, down: down, flat: Math.floor(rnd() * 200),
      limitUp: Math.floor(rnd() * 60), limitDown: Math.floor(rnd() * 12),
      amount: 1.28e12 + rnd() * 4e11
    };
  };

  /* =============== 板块 =============== */
  mock.sectors = function () {
    if (mock._sectors) return mock._sectors;
    var names = ['半导体', '软件开发', '电池', '光伏设备', '白酒', '证券', '银行', '保险', '医药', '医疗器械',
      '汽车整车', '通信设备', '电力', '煤炭', '有色金属', '房地产', '建筑', '家电', '食品饮料', '农牧饲渔',
      '航天航空', '电子元件', '化学制品', '旅游酒店', '传媒', '环保', '钢铁', '交运设备', '综合行业', '水泥建材'];
    mock._sectors = names.map(function (n, i) {
      var rnd = TA.rand(TA.hash('sec' + n));
      return {
        name: n, pct: +((rnd() - .44) * 7).toFixed(2),
        weight: +(1 + rnd() * 5).toFixed(1),
        upCount: Math.floor(rnd() * 60), downCount: Math.floor(rnd() * 40),
        leader: mock.stocks()[Math.floor(rnd() * 40)],
        inflow: Math.round((rnd() - .45) * 4e9)
      };
    }).sort(function (a, b) { return b.pct - a.pct; });
    return mock._sectors;
  };

  /* =============== K 线 =============== */
  mock.kline = function (code, days, period) {
    days = days || 120;
    var seed = TA.hash(code + (period || 'd'));
    var rnd = TA.rand(seed);
    var s = mock.stock(code);
    // 反向游走：从现价倒推，保证最后一根蜡烛自然落在现价，避免人为跳空
    var closes = [], p = s.price;
    for (var i = 0; i < days; i++) {
      closes.unshift(p);
      p = p / (1 + (rnd() - .48) * .035);
    }
    var out = [];
    var dates = TA.tradeDays(days);
    for (var j = 0; j < days; j++) {
      var close = closes[j];
      var open = j > 0 ? closes[j - 1] : close / (1 + (rnd() - .5) * .01);
      var high = Math.max(open, close) * (1 + rnd() * .016);
      var low = Math.min(open, close) * (1 - rnd() * .016);
      var vol = Math.round((0.4 + rnd() * 2.2) * 1e7);
      out.push({
        d: (dates[j].getMonth() + 1) + '/' + dates[j].getDate(),
        o: +open.toFixed(2), h: +high.toFixed(2), l: +low.toFixed(2), c: +close.toFixed(2), v: vol
      });
    }
    return out;
  };

  /** 指数/净值曲线：返回数字数组 */
  mock.series = function (seed, days, opt) {
    opt = opt || {};
    var rnd = TA.rand(seed);
    var v = opt.start === undefined ? 100 : opt.start;
    var drift = opt.drift === undefined ? 0.0006 : opt.drift;
    var vol = opt.vol === undefined ? 0.013 : opt.vol;
    var out = [];
    for (var i = 0; i < days; i++) {
      v = v * (1 + drift + (rnd() - .5) * vol * 2);
      out.push(+v.toFixed(2));
    }
    return out;
  };

  mock.labels = function (days) {
    return TA.tradeDays(days).map(function (d) { return (d.getMonth() + 1) + '/' + d.getDate(); });
  };

  /* =============== 自选清单 =============== */
  mock.defaultWatchlists = function () {
    return [
      {
        id: 'wl_hold', name: '持仓', items: ['600519', '300750', '000858', '601318', '002594'],
        removable: false
      },
      {
        id: 'wl_watch', name: '观察', items: ['600036', '300059', '002415', '688981', '601012', '000333'],
        removable: true
      },
      {
        id: 'wl_black', name: '黑名单', items: ['600048', '000002'],
        removable: true
      }
    ];
  };

  /* =============== 因子库 =============== */
  var FACTOR_CATS = ['价值', '成长', '质量', '动量', '反转', '波动', '流动性', '情绪'];
  mock.factorCategories = function () { return FACTOR_CATS; };

  mock.factors = function () {
    if (mock._factors) return mock._factors;
    var defs = [
      ['低估值反转', '价值', 'PE 处于全市场后 30% 且近 20 日跌幅居前，等待估值修复'],
      ['高股息稳健', '价值', '近三年股息率均值前 20%，波动率低'],
      ['营收加速成长', '成长', '最近两季营收同比增速连续走高'],
      ['净利超预期', '成长', '实际净利高于市场一致预期 5% 以上'],
      ['高 ROE 质量', '质量', 'ROE 连续三年 > 15% 且经营现金流为正'],
      ['低负债稳健', '质量', '资产负债率低于行业均值且流动比率 > 2'],
      ['20 日动量', '动量', '过去 20 个交易日涨幅排名前 20%'],
      ['60 日趋势强度', '动量', '股价位于 60 日均线上方且均线向上'],
      ['超跌反弹', '反转', '近 20 日跌幅前 10% 且出现放量止跌'],
      ['缩量回踩', '反转', '成交量萎缩至 20 日均量 50% 以下且回踩均线'],
      ['低波动优选', '波动', '过去 60 日波动率后 30%'],
      ['波动率收缩', '波动', '近 5 日波动率显著低于近 60 日，变盘临近'],
      ['换手活跃度', '流动性', '换手率处于全市场前 30% 但不过热'],
      ['主力净流入', '流动性', '近 5 日主力资金净流入占成交额比例前 20%'],
      ['研报情绪升温', '情绪', '近 30 日机构上调评级次数显著增加'],
      ['新闻热度突变', '情绪', '新闻提及量较过去均值突增 3 倍以上'],
      ['北向加仓', '情绪', '北向持股占比近 10 日提升'],
      ['两融活跃', '情绪', '融资余额近 5 日增幅前 20%'],
      ['小市值弹性', '价值', '市值后 30% 且营收增速为正'],
      ['毛利率改善', '质量', '最近两季毛利率环比提升']
    ];
    mock._factors = defs.map(function (d, i) {
      var rnd = TA.rand(TA.hash('fac' + d[0]));
      var ic = +(rnd() * .08 + .005).toFixed(4);
      var annual = +((rnd() - .25) * 36).toFixed(1);
      return {
        id: 'f_' + (i + 1), name: d[0], category: d[1], desc: d[2],
        ic: ic, ir: +(ic * (rnd() * 2 + .5)).toFixed(3),
        annual: annual, drawdown: -Math.abs(+(rnd() * 34 + 6).toFixed(1)),
        sharpe: +(annual / 22).toFixed(2),
        turnover: +(rnd() * 340 + 30).toFixed(0),
        winRate: +(rnd() * 26 + 44).toFixed(1),
        decay: [+(rnd() * 6 + 1).toFixed(2), +(rnd() * 6 + .5).toFixed(2), +(rnd() * 5 - 1).toFixed(2)],
        env: [['趋势上行', '震荡', '下跌'][Math.floor(rnd() * 3)], ['大盘价值', '小盘成长', '全市场'][Math.floor(rnd() * 3)]],
        similar: [],
        source: ['系统预置', '系统预置', '研报提炼', '社区'][Math.floor(rnd() * 4)],
        hot: Math.floor(rnd() * 900 + 60),
        status: 'on',
        updated: '2026-0' + (1 + Math.floor(rnd() * 8)) + '-1' + Math.floor(rnd() * 9)
      };
    });
    mock._factors.forEach(function (f) {
      var rnd = TA.rand(TA.hash('sim' + f.name));
      f.similar = mock._factors.filter(function (x) { return x.id !== f.id; })
        .sort(function () { return rnd() - .5; }).slice(0, 3).map(function (x) { return x.name; });
    });
    return mock._factors;
  };

  mock.myFactors = function () {
    return [
      {
        id: 'mf_1', name: '缩量回踩 20 日线', category: '反转',
        desc: '成交量萎缩至 20 日均量 60% 以下，且股价回踩 20 日均线附近（±2%）',
        expr: 'VOL / MA(VOL,20) < 0.6 AND ABS(CLOSE / MA(CLOSE,20) - 1) < 0.02',
        ic: 0.0412, annual: 18.6, drawdown: -14.2, sharpe: 0.86, turnover: 210,
        source: '手动创建', status: 'on', version: 3,
        created: '2026-07-18', updated: '2026-09-02'
      },
      {
        id: 'mf_2', name: '研报上调 + 主力流入', category: '情绪',
        desc: '近 30 日机构上调评级，同时近 5 日主力资金净流入为正',
        expr: 'REPORT_UPGRADE(30) > 0 AND MAIN_INFLOW(5) > 0',
        ic: 0.0338, annual: 24.1, drawdown: -19.8, sharpe: 1.05, turnover: 168,
        source: 'AI 挖掘', status: 'on', version: 1,
        created: '2026-08-06', updated: '2026-08-06'
      },
      {
        id: 'mf_3', name: '高质量低波动', category: '质量',
        desc: 'ROE > 15% 且近 60 日波动率处于市场后 30%',
        expr: 'ROE > 15 AND RANK(VOLATILITY(60), ASC) < 0.3',
        ic: 0.0287, annual: 12.4, drawdown: -9.6, sharpe: 0.94, turnover: 96,
        source: '手动创建', status: 'off', version: 2,
        created: '2026-06-21', updated: '2026-08-30'
      }
    ];
  };

  /* =============== 选股模板 =============== */
  mock.screenTemplates = function () {
    return [
      { id: 't1', name: '价值低估', desc: '低 PE / 低 PB + 高股息，适合稳健型', hot: 3280, conds: 4, ret: 12.4, tag: '稳健' },
      { id: 't2', name: '成长精选', desc: '营收与净利双增 + 高 ROE，捕捉成长股', hot: 4120, conds: 5, ret: 21.6, tag: '进攻' },
      { id: 't3', name: '动量轮动', desc: '20 日涨幅居前 + 放量，顺势而为', hot: 2760, conds: 3, ret: 18.2, tag: '进攻' },
      { id: 't4', name: '超跌反弹', desc: '近 20 日跌幅前 10% + 放量止跌', hot: 1930, conds: 4, ret: 9.8, tag: '博弈' },
      { id: 't5', name: '低波动优选', desc: '低波动 + 高质量，回撤更小', hot: 1240, conds: 3, ret: 8.9, tag: '稳健' },
      { id: 't6', name: '高分红', desc: '股息率 > 4% 且连续分红 5 年', hot: 2180, conds: 3, ret: 11.2, tag: '稳健' },
      { id: 't7', name: '龙头动量', desc: '行业市值第一 + 60 日均线之上', hot: 1560, conds: 4, ret: 16.7, tag: '进攻' },
      { id: 't8', name: '主力跟庄', desc: '主力净流入连续 3 日为正 + 换手活跃', hot: 2410, conds: 3, ret: 14.5, tag: '博弈' }
    ];
  };

  mock.savedScreens = function () {
    return [
      { id: 's1', name: '我的低估成长', desc: 'PE<25 且 ROE>15% 且营收增速>10%', count: 27, updated: '2026-09-05' },
      { id: 's2', name: '放量突破 60 日线', desc: '量比>1.5 且收盘价突破 60 日新高', count: 14, updated: '2026-09-03' },
      { id: 's3', name: '超跌白马', desc: '市值>500亿 且近 20 日跌幅>15%', count: 8, updated: '2026-08-28' }
    ];
  };

  /* =============== 策略 =============== */
  mock.strategies = function () {
    return [
      {
        id: 'st_1', name: '回踩均线买入法', desc: '回踩 20 日线买入，跌破 10 日线卖出，单票不超过 15%',
        tags: ['趋势跟踪', '自创'], status: 'on', freq: '日', pool: '沪深300',
        ret: 23.6, annual: 19.2, drawdown: -13.8, sharpe: 1.24, winRate: 56.2,
        buy: [{ text: '收盘价回踩 20 日均线（偏差 < 2%）' }, { text: '成交量 > 20 日均量 × 0.8' }],
        sell: [{ text: '收盘价跌破 10 日均线' }, { text: '止盈 +20%' }, { text: '止损 -8%' }],
        position: { single: 15, total: 90, holdCount: 8 },
        updated: '2026-09-04', runs: 12
      },
      {
        id: 'st_2', name: '低估值轮动（月度）', desc: '每月选 PE 最低的 10 只，等权持有',
        tags: ['价值', '模板改'], status: 'on', freq: '月', pool: '全市场',
        ret: 15.3, annual: 12.8, drawdown: -18.4, sharpe: 0.88, winRate: 52.1,
        buy: [{ text: 'PE 处于全市场后 10%' }, { text: '市值 > 50 亿' }],
        sell: [{ text: '不再满足买入条件' }, { text: '止损 -12%' }],
        position: { single: 12, total: 95, holdCount: 10 },
        updated: '2026-08-30', runs: 6
      },
      {
        id: 'st_3', name: '网格交易（沪深300ETF）', desc: '每跌 3% 加一档，每涨 3% 减一档',
        tags: ['网格', '模板'], status: 'off', freq: '手动', pool: '自选',
        ret: 7.4, annual: 6.1, drawdown: -6.2, sharpe: 0.71, winRate: 61.5,
        buy: [{ text: '价格较上一档下跌 3%' }],
        sell: [{ text: '价格较上一档上涨 3%' }],
        position: { single: 100, total: 100, holdCount: 1 },
        updated: '2026-07-19', runs: 3
      },
      {
        id: 'st_4', name: '超跌反弹快打', desc: '连续下跌后放量止跌买入，反弹 8% 卖出',
        tags: ['反转', '自创'], status: 'on', freq: '日', pool: '全市场',
        ret: -4.2, annual: -3.6, drawdown: -22.1, sharpe: -0.12, winRate: 41.8,
        buy: [{ text: '近 20 日跌幅 > 18%' }, { text: '当日放量止跌（量比 > 1.5 且收阳）' }],
        sell: [{ text: '反弹 +8% 卖出' }, { text: '持有超过 10 日强制卖出' }],
        position: { single: 10, total: 80, holdCount: 10 },
        updated: '2026-09-01', runs: 4
      }
    ];
  };

  /* =============== 回测 =============== */
  function buildBacktest(id, name, seed, opt) {
    opt = opt || {};
    var days = opt.days || 500;
    var rnd = TA.rand(seed);
    var eq = mock.series(seed, days, { start: 1, drift: opt.drift === undefined ? .0009 : opt.drift, vol: opt.vol || .011 });
    var bm = mock.series(seed + 7, days, { start: 1, drift: .0003, vol: .010 });
    var total = (eq[eq.length - 1] / eq[0] - 1) * 100;
    var annual = (Math.pow(eq[eq.length - 1] / eq[0], 250 / days) - 1) * 100;
    var bmtotal = (bm[bm.length - 1] / bm[0] - 1) * 100;
    var peak = eq[0], mdd = 0;
    eq.forEach(function (v) { peak = Math.max(peak, v); mdd = Math.min(mdd, (v / peak - 1) * 100); });
    var trades = [];
    var tn = opt.trades || 46;
    var pool = mock.stocks();
    for (var i = 0; i < tn; i++) {
      var s = pool[Math.floor(rnd() * pool.length)];
      var pnl = +((rnd() - .42) * 24).toFixed(2);
      trades.push({
        code: s.code, name: s.name,
        buyDate: mock.labels(days)[Math.floor(rnd() * (days - 20))],
        buyPrice: +(s.price * (0.8 + rnd() * .3)).toFixed(2),
        sellDate: mock.labels(days)[Math.floor(rnd() * 20) + days - 20],
        sellPrice: +(s.price * (0.85 + rnd() * .35)).toFixed(2),
        shares: Math.floor(rnd() * 2000 + 100),
        pnl: pnl, holdDays: Math.floor(rnd() * 40 + 3)
      });
    }
    var years = [];
    for (var y = 2021; y <= 2026; y++) years.push({ year: String(y), v: +((rnd() - .3) * 40).toFixed(1) });
    var months = [];
    var mLabels = ['1月','2月','3月','4月','5月','6月','7月','8月','9月','10月','11月','12月'];
    mLabels.forEach(function (m) { months.push({ m: m, v: +((rnd() - .35) * 12).toFixed(1) }); });

    return {
      id: id, name: name, status: opt.status || 'done',
      created: opt.created || '2026-09-06 14:20',
      range: opt.range || '2024-01-01 ~ 2026-09-06',
      init: opt.init || 1000000, freq: opt.freq || '日', pool: opt.pool || '沪深300',
      holdCount: opt.holdCount || 10,
      metrics: {
        total: +total.toFixed(2), annual: +annual.toFixed(2), benchmark: +bmtotal.toFixed(2),
        alpha: +(annual - (bmtotal)).toFixed(2), mdd: +mdd.toFixed(2),
        sharpe: +((annual / 100) / (Math.abs(mdd) / 100 * 1.6 + .05)).toFixed(2),
        winRate: +(40 + rnd() * 22).toFixed(1), turnover: +(rnd() * 300 + 60).toFixed(0),
        sortino: +(rnd() * 2 + .3).toFixed(2), calmar: +(annual / Math.abs(mdd)).toFixed(2),
        tradeCount: tn, profitLoss: +(rnd() * 2 + .8).toFixed(2)
      },
      equity: eq, benchmark: bm, labels: mock.labels(days),
      yearly: years, monthly: months,
      trades: trades,
      holdings: pool.slice(0, opt.holdCount || 10).map(function (s) {
        return { code: s.code, name: s.name, weight: +(100 / (opt.holdCount || 10)).toFixed(1), pnl: +((rnd() - .4) * 30).toFixed(1) };
      }),
      industry: [
        { name: '电子', value: 22 }, { name: '医药', value: 16 }, { name: '电力设备', value: 14 },
        { name: '食品饮料', value: 12 }, { name: '银行', value: 10 }, { name: '其他', value: 26 }
      ],
      credibility: mock.credibility(seed)
    };
  }

  mock.credibility = function (seed) {
    var rnd = TA.rand(seed + 31);
    var trials = Math.floor(rnd() * 60 + 3);
    var isScore = Math.round(rnd() * 40 + 45);
    var oosScore = Math.round(rnd() * 40 + 40);
    var sensScore = Math.round(rnd() * 40 + 50);
    var cplxScore = Math.round(rnd() * 40 + 55);
    var total = Math.round((isScore + oosScore + sensScore + cplxScore) / 4);
    return {
      total: total,
      level: total >= 75 ? 'high' : (total >= 55 ? 'mid' : 'low'),
      trials: trials,
      items: [
        { key: '样本内外', score: isScore, desc: '样本内年化 ' + (rnd() * 20 + 14).toFixed(1) + '%，样本外 ' + (rnd() * 16 + 2).toFixed(1) + '%，衰减 ' + (rnd() * 40 + 10).toFixed(0) + '%' },
        { key: '试验次数', score: oosScore, desc: '本策略一共试过 ' + trials + ' 组参数，试得越多，"最好的那个"越可能是运气' },
        { key: '参数敏感性', score: sensScore, desc: '参数小幅扰动后收益波动 ' + (rnd() * 30 + 8).toFixed(0) + '%，' + (sensScore > 65 ? '较稳健' : '较敏感') },
        { key: '复杂度', score: cplxScore, desc: '共 ' + (Math.floor(rnd() * 8) + 2) + ' 条规则，' + (cplxScore > 65 ? '规则简洁' : '规则偏多，存在过拟合风险') }
      ],
      matrix: (function () {
        var xs = ['-20%', '-10%', '基准', '+10%', '+20%'];
        var ys = ['持仓数 5', '持仓数 10', '持仓数 15', '持仓数 20'];
        return { xs: xs, ys: ys, data: ys.map(function () { return xs.map(function () { return +((rnd() - .35) * 26).toFixed(1); }); }) };
      })()
    };
  };

  mock.backtests = function () {
    return [
      buildBacktest('bt_1', '回踩均线买入法 · 第 12 次', 1001, { drift: .0011, trades: 52, status: 'done', created: '2026-09-06 10:12' }),
      buildBacktest('bt_2', '低估值轮动（月度）', 1002, { drift: .0007, trades: 33, status: 'done', created: '2026-09-05 16:40', pool: '全市场' }),
      buildBacktest('bt_3', '超跌反弹快打 · 验证', 1003, { drift: -.0002, trades: 88, status: 'done', created: '2026-09-04 09:30', pool: '全市场' }),
      buildBacktest('bt_4', '主力资金跟随', 1004, { drift: .0009, trades: 61, status: 'running', created: '2026-09-07 13:50' }),
      buildBacktest('bt_5', '高质量低波动组合', 1005, { drift: .0006, trades: 21, status: 'done', created: '2026-08-29 11:02', pool: '中证500' })
    ];
  };

  mock.backtest = function (id) {
    var list = mock.backtests();
    return list.filter(function (b) { return b.id === id; })[0] || list[0];
  };

  /* =============== Agent =============== */
  mock.agents = function () {
    return [
      {
        id: 'ag_1', name: '稳健配置小助手', style: '稳健', status: 'on',
        desc: '以低波动 + 高股息为主，控制回撤优先',
        avatar: '稳', pool: '沪深300', holdCount: 8, freq: '周',
        ret: 12.4, mdd: -7.8, winRate: 58.3, decisions: 46,
        risk: { single: 12, industry: 30, stop: 10, dayLoss: 3, cash: 20, maxTrade: 3 },
        factors: ['高股息稳健', '低波动优选', '高 ROE 质量'],
        created: '2026-08-01'
      },
      {
        id: 'ag_2', name: '趋势跟踪猎手', style: '进攻', status: 'on',
        desc: '跟随 60 日趋势，突破加仓、破位离场',
        avatar: '趋', pool: '全市场', holdCount: 6, freq: '日',
        ret: 26.8, mdd: -19.2, winRate: 47.6, decisions: 128,
        risk: { single: 20, industry: 40, stop: 8, dayLoss: 5, cash: 10, maxTrade: 6 },
        factors: ['60 日趋势强度', '20 日动量', '换手活跃度'],
        created: '2026-07-15'
      },
      {
        id: 'ag_3', name: '研报驱动研究员', style: '均衡', status: 'off',
        desc: '跟踪机构上调评级与业绩超预期',
        avatar: '研', pool: '中证800', holdCount: 10, freq: '周',
        ret: 8.2, mdd: -12.1, winRate: 52.4, decisions: 34,
        risk: { single: 15, industry: 35, stop: 12, dayLoss: 4, cash: 15, maxTrade: 4 },
        factors: ['研报情绪升温', '净利超预期'],
        created: '2026-08-20'
      }
    ];
  };

  mock.agentSquare = function () {
    return [
      { id: 'as1', name: '稳健配置', icon: 'shield', style: '稳健', ret: 12.4, mdd: -7.8, win: 58.3, users: 3210, desc: '低波动 + 高股息，控制回撤优先', fit: '没时间盯盘、希望睡得着' },
      { id: 'as2', name: '趋势跟踪', icon: 'trendingUp', style: '进攻', ret: 26.8, mdd: -19.2, win: 47.6, users: 2480, desc: '跟随 60 日趋势，突破加仓、破位离场', fit: '能承受波动、追求弹性' },
      { id: 'as3', name: '价值挖掘', icon: 'award', style: '均衡', ret: 15.1, mdd: -14.6, win: 54.2, users: 1870, desc: '低估值 + 高质量，长期持有', fit: '认可基本面投资' },
      { id: 'as4', name: '研报驱动', icon: 'fileText', style: '均衡', ret: 8.2, mdd: -12.1, win: 52.4, users: 960, desc: '跟踪机构上调评级与业绩超预期', fit: '相信机构研究价值' },
      { id: 'as5', name: '网格交易', icon: 'grid', style: '稳健', ret: 7.4, mdd: -6.2, win: 61.5, users: 1420, desc: '震荡市高抛低吸，自动加減仓', fit: '标的长期横盘震荡' },
      { id: 'as6', name: '超跌反弹', icon: 'zap', style: '博弈', ret: -4.2, mdd: -22.1, win: 41.8, users: 720, desc: '连续下跌后放量止跌买入', fit: '高风险偏好（当前表现不佳）' }
    ];
  };

  mock.decisions = function (agentId) {
    var rnd = TA.rand(TA.hash(agentId || 'ag_1'));
    var pool = mock.stocks();
    var actions = ['买入', '卖出', '观望', '加仓', '减仓'];
    var reasons = [
      '60 日均线向上，趋势得分 82，风控放行',
      '信号打分 41 分，低于阈值 60，继续观察',
      '主力资金连续 3 日净流入，量能配合',
      '触发止盈规则（+20%），按纪律减仓一半',
      '行业集中度超限（电子 38% > 30%），本次不买入',
      '股价跌破 10 日均线，触发卖出条件',
      '回踩 20 日均线且缩量，符合买入形态'
    ];
    var out = [];
    for (var i = 0; i < 24; i++) {
      var s = pool[Math.floor(rnd() * pool.length)];
      var act = actions[Math.floor(rnd() * actions.length)];
      out.push({
        id: 'dc_' + i,
        time: '2026-09-0' + (1 + Math.floor(rnd() * 7)) + ' ' + (9 + Math.floor(rnd() * 6)) + ':' + String(Math.floor(rnd() * 60)).padStart(2, '0'),
        trigger: ['定时巡检', '价格异动', '信号触发', '风控触发', '手动问询'][Math.floor(rnd() * 5)],
        code: s.code, name: s.name,
        action: act,
        score: Math.round(rnd() * 100),
        passed: rnd() > .35,
        reason: reasons[Math.floor(rnd() * reasons.length)],
        risk: rnd() > .3 ? '通过' : '拦截：' + ['单票超限', '行业集中度', '当日亏损上限', '现金比例不足'][Math.floor(rnd() * 4)],
        evidence: {
          data: ['日线行情', '资金流', '财务指标', '研报情绪'].slice(0, Math.floor(rnd() * 3) + 2),
          signals: [
            { name: '20 日动量', v: Math.round(rnd() * 100) },
            { name: '资金流入', v: Math.round(rnd() * 100) },
            { name: '质量评分', v: Math.round(rnd() * 100) },
            { name: '估值分位', v: Math.round(rnd() * 100) }
          ]
        }
      });
    }
    return out;
  };

  /* =============== 预警 / 通知 =============== */
  mock.alerts = function () {
    return [
      { id: 'al1', code: '600519', name: '贵州茅台', type: '价格突破', cond: '价格 > 1850', status: 'on', hit: 0, channel: ['站内', '邮件'], created: '2026-08-12' },
      { id: 'al2', code: '300750', name: '宁德时代', type: '涨跌幅', cond: '日跌幅 < -3%', status: 'on', hit: 2, channel: ['站内'], created: '2026-07-30' },
      { id: 'al3', code: '000858', name: '五粮液', type: '金叉死叉', cond: 'MACD 金叉', status: 'on', hit: 1, channel: ['站内', '微信'], created: '2026-08-22' },
      { id: 'al4', code: '601318', name: '中国平安', type: '成交量异动', cond: '量比 > 2.5', status: 'off', hit: 5, channel: ['邮件'], created: '2026-06-11' },
      { id: 'al5', code: '002594', name: '比亚迪', type: '价格突破', cond: '价格 < 220', status: 'on', hit: 0, channel: ['站内'], created: '2026-09-01' }
    ];
  };

  mock.notifications = function () {
    return [
      { id: 'n1', type: 'alert', title: '宁德时代 触发预警', desc: '日跌幅 -3.42%，低于你设置的 -3%', time: '2026-09-07 10:24', read: false },
      { id: 'n2', type: 'agent', title: '趋势跟踪猎手 完成决策', desc: '对 6 只标的完成巡检，产生 2 条买入建议', time: '2026-09-07 09:30', read: false },
      { id: 'n3', type: 'backtest', title: '回测任务完成', desc: '「回踩均线买入法 · 第 12 次」已生成报告', time: '2026-09-06 10:15', read: false },
      { id: 'n4', type: 'report', title: '你关注的白酒行业 新增 4 篇研报', desc: '其中 2 篇上调评级', time: '2026-09-06 08:00', read: true },
      { id: 'n5', type: 'system', title: '额度提醒', desc: '本月 AI 额度已使用 128 / 1000', time: '2026-09-05 20:11', read: true }
    ];
  };

  /* =============== 模拟盘 =============== */
  mock.account = function () {
    var init = 1000000;
    var positions = [
      { code: '600519', name: '贵州茅台', shares: 100, cost: 1620.00 },
      { code: '300750', name: '宁德时代', shares: 800, cost: 196.50 },
      { code: '000858', name: '五粮液', shares: 500, cost: 138.20 },
      { code: '601318', name: '中国平安', shares: 2000, cost: 44.80 },
      { code: '002594', name: '比亚迪', shares: 300, cost: 235.60 },
      { code: '688981', name: '中芯国际', shares: 600, cost: 82.30 }
    ].map(function (p) {
      var s = mock.stock(p.code);
      return {
        code: p.code, name: p.name, shares: p.shares, cost: p.cost,
        price: s.price, pct: s.pct,
        mv: +(p.shares * s.price).toFixed(2),
        pnl: +(p.shares * (s.price - p.cost)).toFixed(2),
        pnlPct: +((s.price / p.cost - 1) * 100).toFixed(2),
        weight: 0
      };
    });
    var mv = positions.reduce(function (a, p) { return a + p.mv; }, 0);
    positions.forEach(function (p) { p.weight = +(p.mv / mv * 100).toFixed(1); });
    var cash = init - mv > 0 ? init - mv : 183240.55;
    var total = cash + mv;
    return {
      init: init, cash: +cash.toFixed(2), mv: +mv.toFixed(2), total: +total.toFixed(2),
      pnl: +(total - init).toFixed(2), pnlPct: +((total / init - 1) * 100).toFixed(2),
      dayPnl: +(positions.reduce(function (a, p) { return a + p.mv * p.pct / 100; }, 0)).toFixed(2),
      positions: positions,
      equity: mock.series(2024, 240, { start: 1000000, drift: .0008, vol: .009 }),
      bench: mock.series(2031, 240, { start: 1000000, drift: .0002, vol: .010 }),
      labels: mock.labels(240)
    };
  };

  mock.orders = function () {
    var rnd = TA.rand(77);
    var pool = mock.stocks();
    var out = [];
    for (var i = 0; i < 40; i++) {
      var s = pool[Math.floor(rnd() * pool.length)];
      var side = rnd() > .45 ? '买入' : '卖出';
      var qty = (Math.floor(rnd() * 15) + 1) * 100;
      var price = +(s.price * (.9 + rnd() * .18)).toFixed(2);
      out.push({
        id: 'od_' + i,
        time: '2026-09-0' + (1 + Math.floor(rnd() * 7)) + ' ' + (9 + Math.floor(rnd() * 5)) + ':' + String(Math.floor(rnd() * 60)).padStart(2, '0'),
        code: s.code, name: s.name, side: side, qty: qty, price: price,
        amount: +(qty * price).toFixed(2),
        fee: +(qty * price * 0.00025 + (side === '卖出' ? qty * price * 0.001 : 0)).toFixed(2),
        status: ['已成交', '已成交', '已成交', '已撤单'][Math.floor(rnd() * 4)],
        from: ['手动', 'Agent · 趋势跟踪猎手', '策略 · 回踩均线买入法'][Math.floor(rnd() * 3)]
      });
    }
    return out.sort(function (a, b) { return a.time < b.time ? 1 : -1; });
  };

  /* =============== 研报 / 新闻 =============== */
  var ORGS = ['中信证券', '国泰海通', '华泰证券', '招商证券', '广发证券', '中金公司', '兴业证券', '民生证券', '国盛证券', '天风证券'];
  var RATINGS = ['买入', '增持', '买入', '买入', '中性', '增持'];

  mock.reports = function (code) {
    var rnd = TA.rand(TA.hash('rp' + (code || 'all')));
    var pool = code ? [mock.stock(code)] : mock.stocks();
    var titles = ['深度报告：竞争格局改善，盈利能力有望修复', '季报点评：业绩超预期，上调全年盈利预测',
      '首次覆盖：行业景气度上行，龙头优先受益', '跟踪报告：需求边际改善，产能利用率回升',
      '年度策略：从规模扩张转向质量增长', '公司点评：新品放量，毛利率逐季提升',
      '行业专题：政策落地加速，渗透率进入快车道'];
    var out = [];
    for (var i = 0; i < (code ? 8 : 30); i++) {
      var s = pool[Math.floor(rnd() * pool.length)] || mock.stocks()[0];
      var rating = RATINGS[Math.floor(rnd() * RATINGS.length)];
      out.push({
        id: 'rp_' + i,
        title: s.name + '：' + titles[Math.floor(rnd() * titles.length)],
        code: s.code, name: s.name, industry: s.industry,
        org: ORGS[Math.floor(rnd() * ORGS.length)],
        author: ['张伟', '李娜', '王强', '刘洋', '陈静', '赵磊'][Math.floor(rnd() * 6)],
        rating: rating,
        ratingChange: rnd() > .7 ? '上调' : (rnd() > .5 ? '维持' : ''),
        target: +(s.price * (1 + (rnd() - .2) * .5)).toFixed(2),
        date: '2026-09-0' + (1 + Math.floor(rnd() * 7)),
        pages: Math.floor(rnd() * 30 + 8),
        summary: '核心观点：' + ['行业需求回暖，公司份额稳步提升', '成本端压力缓解，毛利率有望修复 2-3pct',
          '新品周期开启，明年收入弹性可期', '估值处于历史中枢下方，安全边际充足'][Math.floor(rnd() * 4)] + '。',
        assumptions: ['全年营收增速 ' + (rnd() * 30 + 5).toFixed(0) + '%', '毛利率维持 ' + (rnd() * 20 + 25).toFixed(0) + '% 左右'],
        risks: ['下游需求不及预期', '原材料价格波动', '行业竞争加剧']
      });
    }
    return out;
  };

  mock.news = function () {
    var rnd = TA.rand(4242);
    var src = ['证券时报', '上海证券报', '财联社', '第一财经', '新浪财经', '东方财富'];
    var texts = [
      '央行开展 4500 亿元 MLF 操作，中标利率维持不变',
      '两部门：加大对企业设备更新和技术改造的金融支持',
      '多家白酒企业中报预喜，机构称行业景气度回升',
      '新能源汽车 8 月销量同比增长 28%，渗透率创新高',
      '半导体设备招标数据回暖，国产替代进程加速',
      '光伏行业协会召开座谈会，讨论产能优化方案',
      '沪指站上 3400 点，成交额连续三日破万亿',
      '北向资金今日净买入 68 亿元，加仓电子与电力设备',
      '多家银行下调存款利率，息差压力有望缓解',
      '创新药医保谈判启动，多家企业产品纳入初审名单'
    ];
    return texts.map(function (t, i) {
      var s = mock.stocks()[Math.floor(rnd() * 40)];
      var sent = rnd() > .55 ? 'positive' : (rnd() > .35 ? 'neutral' : 'negative');
      return {
        id: 'nw_' + i, title: t, source: src[Math.floor(rnd() * src.length)],
        time: mock.labels(3)[0] + ' ' + (8 + Math.floor(rnd() * 10)) + ':' + String(Math.floor(rnd() * 60)).padStart(2, '0'),
        sentiment: sent, related: [s.name, mock.stocks()[Math.floor(rnd() * 40)].name],
        hot: Math.floor(rnd() * 900 + 50)
      };
    });
  };

  /* =============== 个股详情补充 =============== */
  mock.fundFlow = function (code) {
    var rnd = TA.rand(TA.hash('ff' + code));
    return {
      main: Math.round((rnd() - .42) * 8e8),
      superLarge: Math.round((rnd() - .45) * 4e8),
      large: Math.round((rnd() - .45) * 3e8),
      medium: Math.round((rnd() - .5) * 2e8),
      small: Math.round((rnd() - .5) * 2e8),
      series5: mock.series(TA.hash('ff5' + code), 20, { start: 0, drift: 0, vol: .5 }),
      north: Math.round((rnd() - .45) * 3e8)
    };
  };

  mock.financials = function (code) {
    var rnd = TA.rand(TA.hash('fin' + code));
    var s = mock.stock(code);
    var periods = ['2024Q1', '2024Q2', '2024Q3', '2024Q4', '2025Q1', '2025Q2'];
    return {
      periods: periods,
      revenue: periods.map(function () { return Math.round((0.8 + rnd() * .8) * 1e9); }),
      profit: periods.map(function () { return Math.round((0.08 + rnd() * .22) * 1e9); }),
      roe: periods.map(function () { return +(rnd() * 22 + 4).toFixed(1); }),
      gross: periods.map(function () { return +(rnd() * 50 + 12).toFixed(1); }),
      pe: s.pe, pb: s.pb, mktcap: s.mktcap, dividend: s.dividend
    };
  };

  mock.announcements = function (code) {
    var rnd = TA.rand(TA.hash('an' + code));
    var s = mock.stock(code);
    var types = ['2026 年半年度报告', '关于回购股份进展的公告', '关于股东减持计划的公告',
      '关于获得政府补助的公告', '2026 年第一次临时股东大会决议公告', '关于对外投资设立子公司的公告'];
    return types.map(function (t, i) {
      return { title: s.name + ' ' + t, date: '2026-0' + (6 + Math.floor(rnd() * 3)) + '-' + String(Math.floor(rnd() * 28) + 1).padStart(2, '0'), type: i % 3 === 0 ? 'important' : 'normal' };
    });
  };

  mock.stockReports = function (code) {
    return mock.reports(code);
  };

  mock.consensus = function (code) {
    var rnd = TA.rand(TA.hash('cs' + code));
    var s = mock.stock(code);
    return {
      cover: Math.floor(rnd() * 40 + 5),
      target: +(s.price * (1 + (rnd() - .1) * .4)).toFixed(2),
      ratings: [
        { name: '买入', n: Math.floor(rnd() * 20 + 5) },
        { name: '增持', n: Math.floor(rnd() * 12 + 2) },
        { name: '中性', n: Math.floor(rnd() * 6) },
        { name: '减持', n: Math.floor(rnd() * 3) }
      ],
      eps: [+(s.price / (s.pe || 20) * .8).toFixed(2), +(s.price / (s.pe || 20)).toFixed(2), +(s.price / (s.pe || 20) * 1.25).toFixed(2)],
      years: ['2026E', '2027E', '2028E']
    };
  };

})(window);
