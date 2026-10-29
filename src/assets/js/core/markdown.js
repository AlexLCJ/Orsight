/* Marked 18.0.11, locally served. Model HTML is text; only HTTP(S) links are active. */
(function (global) {
  'use strict';
  var TA = global.TA;
  function escape(value) {
    return String(value || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var library = global.marked || (typeof marked !== 'undefined' ? marked : null);
  var parser = library && new library.Marked({ gfm: true, breaks: true, renderer: {
    html: function (token) { return escape(token.text); },
    link: function (token) {
      var label = this.parser.parseInline(token.tokens);
      var href = String(token.href || '').trim();
      if (!/^https?:\/\/[^\s<>"']+$/i.test(href)) return label;
      try { if (!new URL(href).hostname) return label; } catch (_) { return label; }
      return '<a href="' + escape(href) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
    },
    image: function (token) { return escape(token.text); }
  } });
  TA.markdown = { render: function (text) {
    text = typeof text === 'string' ? text : '';
    try { return parser ? parser.parse(text) : escape(text); }
    catch (_) { return escape(text); }
  } };
})(window);
