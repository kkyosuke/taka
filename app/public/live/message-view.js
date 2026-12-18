// Read-only task text uses the same renderer in details, Todo, and recurring plans.
async function loadTaskMessageRenderer(values) {
  try {
    const { createTaskMessageRenderer } = await import("/live/task-message.bundle.js");
    return await createTaskMessageRenderer(values);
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
