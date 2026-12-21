// Only static paths enter SVG markup. Never request an icon from the destination.
function messageLinkIcon(url) {
  const github = url.hostname === "github.com" || url.hostname === "www.github.com";
  const path = github
    ? "M9 22v-4c-4.5 1.4-4.5-2-6-2.5M15 22v-3.9c0-1-.3-1.7-.8-2.1 3.7-.4 7.3-1.8 7.3-7a5.4 5.4 0 0 0-1.5-3.8c.2-.8.6-2.2-.1-3.8 0 0-1.3-.4-4.1 1.5a14 14 0 0 0-7.6 0C5.4 1 4.1 1.4 4.1 1.4 3.4 3 3.8 4.4 4 5.2A5.4 5.4 0 0 0 2.5 9c0 5.2 3.6 6.6 7.3 7-.5.4-.8 1.1-.8 2.1"
    : "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7L12 5M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7L12 19";
  const template = document.createElement("template");
  template.innerHTML = icon(path);
  const svg = template.content.firstElementChild;
  svg.classList.add(github ? "github-link" : "web-link");
  return svg;
}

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
  link.insertAdjacentHTML("afterbegin", icon("M6 8v8M14 6h1a3 3 0 0 1 3 3v7M16 3l-3 3 3 3M8.5 5.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M8.5 18.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M20.5 18.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0"));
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
  try {
    const { createTaskMessageRenderer } = await import("/live/task-message.bundle.js");
    const render = await createTaskMessageRenderer(values);
    return value => withMessageLinkIcons(render(value));
  } catch {
    return escapeHtml;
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
    if (node.isConnected && container.contains(node)) node.innerHTML = render(text);
  }
}
