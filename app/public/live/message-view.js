// Both the detail dialog and Todo use the same authenticated message renderer.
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
    const reply = question.closest(".card")?.querySelector("[data-todo-reply]");
    return [
      [question, row.questionBody ?? row.raw.message ?? ""],
      ...(reply ? [[reply, row.reply]] : []),
    ];
  });
  if (!targets.length) return;
  const render = await loadTaskMessageRenderer(targets.map(([, value]) => value));
  for (const [node, value] of targets) {
    // An async formatter must not touch a replaced or outgoing card, or any
    // form, reply draft, or focused control surrounding the message.
    if (node.isConnected && container.contains(node) && !node.closest(".outgoing")) {
      node.innerHTML = render(value);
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
