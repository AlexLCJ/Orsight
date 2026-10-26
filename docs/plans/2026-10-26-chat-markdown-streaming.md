# Chat Markdown and Streaming Implementation Plan

**Goal:** Render assistant Markdown safely and display answer text while the model is generating it.

**Architecture:** Keep the existing JSON contract for older clients. Opt into newline-delimited JSON using the Accept header, forwarding Pi text deltas through the Python gateway and a fetch reader. Persist only the validated final answer; keep interrupted partial text visibly incomplete. Render Markdown with a pinned, locally served Marked build, escaped raw HTML, safe links and no remote image loading.

**Tech Stack:** Existing browser JavaScript/CSS, Node Pi SDK, Python HTTP server; Marked 18.0.11 (MIT), already installed with the agent runtime.

1. Add regression tests proving Markdown formatting and hostile HTML/link safety, early model deltas before completion, split UTF-8 transport, gateway persistence/replay and interrupted answers. Run them before implementation.
2. Add the local Markdown build/license and shared renderer. Use it for chat and expert role reports; style headings, lists, quotes, code and horizontally scrollable tables.
3. Subscribe to Pi text events and add opt-in streaming without forwarding reasoning events. Scrub secrets across chunk boundaries, preserve final JSON validation and save completed messages before the final event.
4. Read the response incrementally in the browser; update the active answer with animation-frame batching, preserve scroll position when reading older content, retain partial text on errors and prevent old-page callbacks from changing a new conversation.
5. Run focused regressions and the existing Python/Node/browser suites. Verify the live DeepSeek Flash chain with a short bounded prompt, inspect desktop/mobile screenshots and advance asset versions.

Existing unrelated working-tree changes and local credentials are retained. No GitHub push is part of this task.
