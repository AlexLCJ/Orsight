# Browser dependency

`marked.umd.js` is the unmodified UMD build of Marked **18.0.11**, copied from the project's installed `agent/node_modules/marked/lib/marked.umd.js`. Its MIT license is retained in `marked.LICENSE`.

Upstream: https://github.com/markedjs/marked

The browser loads this local file, without a CDN. Application rendering policy lives in `../core/markdown.js`: raw HTML is escaped, only HTTP(S) links are active, and Markdown images render as text without remote requests. Marked itself is a parser, not an HTML sanitizer; do not bypass these renderer rules with model-controlled HTML or extensions.
