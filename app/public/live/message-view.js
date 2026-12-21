// Only decorate actual GitHub pull requests. Keep the original target and any authored link label.
function decoratePullRequest(link) {
  const url = URL.parse(link.getAttribute("href"));
  if (url?.origin !== "https://github.com" || url.username || url.password) return;
  const match = /^\/[\w.-]+\/([\w.-]+)\/pull\/([1-9]\d*)(?:\/(?:files|commits|checks)?)?$/.exec(url.pathname);
  if (!match) return;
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

function withPullRequestIcons(html) {
  if (!/github\.com\//i.test(html)) return html;
  const content = document.createElement("template");
  content.innerHTML = html;
  content.content.querySelectorAll("a[href]").forEach(decoratePullRequest);
  return content.innerHTML;
}

// Read-only task text uses the same renderer in details, Todo, and recurring plans.
async function loadTaskMessageRenderer(values) {
  try {
    const { createTaskMessageRenderer } = await import("/live/task-message.bundle.js");
    const render = await createTaskMessageRenderer(values);
    return value => withPullRequestIcons(render(value));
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
