const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const test = require('node:test');
const root = path.resolve(__dirname, '..');
function renderer() {
  const context = vm.createContext({ window: { TA: {} }, URL });
  for (const file of ['src/assets/js/vendor/marked.umd.js', 'src/assets/js/core/markdown.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
  }
  return context.window.TA.markdown.render;
}
test('assistant Markdown renders headings, emphasis, nested lists, code, tables and quotes', () => {
  const render = renderer();
  const html = render('# 标题\n\n**重点**与*提示*\n\n- 一\n  - 二\n\n> 引用\n\n`a < b`\n\n```js\n<script>alert(1)</script>\n```\n\n| 指标 | 值 |\n| --- | --- |\n| PE | 12 |');
  for (const tag of ['h1', 'strong', 'em', 'ul', 'blockquote', 'code', 'pre', 'table']) assert.match(html, new RegExp('<' + tag + '(?:>| )'));
  assert.match(html, /&lt;script&gt;/);
});
test('model HTML stays text, unsafe links are inert, and images never load remotely', () => {
  const render = renderer();
  const html = render('<img src=x onerror=alert(1)>\n\n<script>alert(2)</script>\n\n[x](javascript:alert%281%29) [y](data:text/html,x) [ok](https://example.com/a?q=1)\n\n![tracker](https://evil.example/tracker.png)');
  assert.doesNotMatch(html, /<(?:script|img|iframe|svg)\b|href="(?:javascript|data):/i);
  assert.match(html, /href="https:\/\/example.com\/a\?q=1"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, /&lt;img/);
});
test('unfinished Markdown during generation and extremely nested input remain renderable', () => {
  const render = renderer();
  assert.match(render('## 正在写\n\n**尚未闭合'), /正在写/);
  assert.match(render('```python\nprint("你好")'), /你好/);
  assert.equal(typeof render('> '.repeat(3000) + 'deep'), 'string');
});
