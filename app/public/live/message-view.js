/* GitHub Invertocat — @primer/octicons 19.44.0, mark-github-16.svg
https://github.com/primer/octicons
MIT License

Copyright (c) 2026 GitHub Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
const githubMark = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656"/></svg>`;

const webLinkPath = "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7L12 5M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7L12 19";
const prLinkPath = "M6 8v8M14 6h1a3 3 0 0 1 3 3v7M16 3l-3 3 3 3M8.5 5.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M8.5 18.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M20.5 18.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0";
let githubIconProto, webIconProto, prLinkIconHtml;
function iconProto(github) {
  if (github && githubIconProto) return githubIconProto;
  if (!github && webIconProto) return webIconProto;
  const template = document.createElement("template");
  template.innerHTML = github ? githubMark : icon(webLinkPath);
  const svg = template.content.firstElementChild;
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add(github ? "github-link" : "web-link");
  if (github) githubIconProto = svg;
  else webIconProto = svg;
  return svg;
}

// Only static paths enter SVG markup. Never request an icon from the destination.
function messageLinkIcon(url) {
  const github = url.hostname === "github.com" || url.hostname === "www.github.com";
  return iconProto(github).cloneNode(true);
}

// Conservative check matching markdown-it enabled rules (URLs, Markdown links,
// autolinks, backslash punctuation escapes) and fenced Jiku blocks.
const richMessagePattern = /https?:\/\/|\[[^\]]*\]\(|`{3,}|~{3,}|\\[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/i;
const jikuFencePattern = /(?:`{3,}|~{3,})[ \t]*jiku\b/i;
const needsRichMessage = (value) => typeof value === "string" && richMessagePattern.test(value);
const escapePlainHtml = (value) =>
  String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
    );
const renderedMessageCache = new Map();
const RENDERED_MESSAGE_CACHE_MAX = 512;

// Hayate messages stay plain text, including when the formatter is unavailable.
async function setChatText(node, text) {
  node.textContent = text;
  if (!/https?:\/\//i.test(text)) return;
  try {
    const { messageUrls } = await import("/live/task-message.bundle.js");
    if (!node.isConnected || node.textContent !== text) return;
    const fragment = document.createDocumentFragment();
    let start = 0;
    for (const match of messageUrls(text)) {
      const group = document.createElement("bdi");
      group.className = "chat-url";
      group.append(messageLinkIcon(new URL(match.url)), match.raw);
      fragment.append(text.slice(start, match.index), group);
      start = match.lastIndex;
    }
    if (start) node.replaceChildren(fragment, text.slice(start));
  } catch { /* The original text is already visible. */ }
}

function decorateMessageLink(link) {
  const url = URL.parse(link.getAttribute("href"));
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
  const match = url.origin === "https://github.com" &&
    /^\/[\w.-]+\/([\w.-]+)\/pull\/([1-9]\d*)(?:\/(?:files|commits|checks)?)?$/.exec(url.pathname);
  if (!match) {
    link.prepend(messageLinkIcon(url));
    return;
  }
  const label = link.textContent.trim();
  const plain = /^https?:\/\//i.test(label);
  link.classList.add("github-pr");
  link.title = url.href;
  if (plain) {
    link.setAttribute("aria-label", label);
    link.dataset.prNumber = match[2];
    link.textContent = match[1] + " #" + match[2];
  }
  prLinkIconHtml ??= icon(prLinkPath);
  link.insertAdjacentHTML("afterbegin", prLinkIconHtml);
}

function withMessageLinkIcons(html) {
  if (!html.includes("<a ")) return html;
  const content = document.createElement("template");
  content.innerHTML = html;
  content.content.querySelectorAll("a[href]").forEach(decorateMessageLink);
  return content.innerHTML;
}

// Read-only task text uses the same renderer in details, Todo, and recurring plans.
async function loadTaskMessageRenderer(values) {
  if (!values.some(needsRichMessage)) return escapePlainHtml;
  const wantJiku = values.some((value) => typeof value === "string" && jikuFencePattern.test(value));
  const prefix = wantJiku ? "j:" : "p:";
  if (values.every((value) => !needsRichMessage(value) || renderedMessageCache.has(prefix + value))) {
    return (value) => {
      if (!needsRichMessage(value)) return escapePlainHtml(value);
      return renderedMessageCache.get(prefix + value) ?? escapePlainHtml(value);
    };
  }
  try {
    const { createTaskMessageRenderer } = await import("/live/task-message.bundle.js");
    const render = await createTaskMessageRenderer(values);
    return (value) => {
      if (!needsRichMessage(value)) return escapePlainHtml(value);
      const key = prefix + value;
      const cached = renderedMessageCache.get(key);
      if (cached !== undefined) return cached;
      const html = withMessageLinkIcons(render(value));
      if (renderedMessageCache.size >= RENDERED_MESSAGE_CACHE_MAX) {
        const oldest = renderedMessageCache.keys().next().value;
        if (oldest !== undefined) renderedMessageCache.delete(oldest);
      }
      renderedMessageCache.set(key, html);
      return html;
    };
  } catch {
    return escapePlainHtml;
  }
}

async function hydrateTodoTaskMessages(container, rows) {
  const nodes = container.querySelectorAll("[data-todo-question]");
  const targets = rows.flatMap((row, index) => {
    const question = nodes[index];
    if (!question) return [];
    const card = question.closest(".card");
    const reply = card?.querySelector("[data-todo-reply]");
    const description = card?.querySelector("[data-todo-description]");
    const previous = card?.querySelector("[data-todo-previous-question]");
    const previousResponse = card?.querySelector("[data-todo-previous-response]");
    const reports = (row.reports ?? []).slice(-2);
    return [
      [question, row.questionBody ?? row.raw.message ?? ""],
      ...(reply ? [[reply, row.reply]] : []),
      ...(description ? [[description, row.raw.description]] : []),
      ...(previous && row.previousReview ? [[previous, row.previousReview.question]] : []),
      ...(previousResponse && row.previousReview ? [[previousResponse, row.previousReview.body]] : []),
      ...Array.from(card?.querySelectorAll("[data-todo-report]") ?? [], (node) =>
        [node, reports[Number(node.dataset.todoReport)]?.[2] ?? ""],
      ),
    ];
  });
  await hydrateTaskMessageTargets(container, targets);
}

async function hydrateTaskMessageTargets(container, targets) {
  if (!targets.length) return;
  const render = await loadTaskMessageRenderer(targets.map(([, value]) => value));
  for (const [node, value] of targets) {
    // An async formatter must not touch a replaced or outgoing card, or any
    // form, reply draft, or focused control surrounding the text.
    if (
      node.isConnected &&
      container.contains(node) &&
      !node.closest(".outgoing") &&
      // Focusing the message itself is safe: only its children are replaced.
      (node === document.activeElement || !node.contains(document.activeElement))
    ) {
      const html = render(value);
      if (node.innerHTML !== html) node.innerHTML = html;
    }
  }
}


async function hydrateBoardTaskMessages(container) {
  const targets = [];
  for (const node of container.querySelectorAll("[data-board-message]:not([data-rendering])")) {
    const row = findTask(node.dataset.boardMessage);
    if (!row) continue;
    node.dataset.rendering = "";
    targets.push([node, row.messageText]);
  }
  if (!targets.length) return;
  const render = await loadTaskMessageRenderer(targets.map(([, text]) => text));
  for (const [node, text] of targets) {
    if (node.isConnected && container.contains(node)) {
      const html = render(text);
      if (node.innerHTML !== html) node.innerHTML = html;
    }
  }
}
