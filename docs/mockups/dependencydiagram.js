// Draw against the measured cards, including wrapped text, zoom and the mobile layout.
function connectDependencyNodes(map, nodes, graph) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("aria-hidden", "true");
  map.prepend(svg);
  const edges = [];
  // Attach lines in visual order at both ends, regardless of the API's edge order.
  const order = new Map([...nodes.keys()].map((id, i) => [id, i]));
  const inputs = new Map();
  for (const from of nodes.keys()) {
    const outputs = graph.next.get(from).filter(id => nodes.has(id)).sort((a, b) => order.get(a) - order.get(b));
    outputs.forEach((to, index) => {
      if (!inputs.has(to)) inputs.set(to, { count: graph.tasks.get(to).deps.filter(id => nodes.has(id)).length, used: 0 });
      const ports = inputs.get(to);
      const line = document.createElementNS(ns, "path");
      svg.append(line);
      const skip = graph.layers.get(to) - graph.layers.get(from) > 1;
      if (skip) map.classList.add("has-bypass");
      edges.push({ from, to, line, skip,
        start: (index + 1) / (outputs.length + 1),
        end: ++ports.used / (ports.count + 1) });
    });
  }

  function draw() {
    const box = map.getBoundingClientRect();
    if (!box.width) return;
    const vertical = getComputedStyle(map).flexDirection === "column";
    const bounds = new Map();
    for (const [id, node] of nodes) {
      const r = node.getBoundingClientRect();
      bounds.set(id, vertical
        ? { start: r.top - box.top, end: r.bottom - box.top, offset: r.left - box.left, size: r.width }
        : { start: r.left - box.left, end: r.right - box.left, offset: r.top - box.top, size: r.height });
    }
    const p = (x, y) => vertical ? y + " " + x : x + " " + y;
    for (const { from, to, line, start, end, skip } of edges) {
      const a = bounds.get(from), b = bounds.get(to);
      const x = a.end, y = a.offset + a.size * start;
      const u = b.start - 4, v = b.offset + b.size * end;
      const bend = (u - x) * .52;
      // Route edges which skip a stage outside the cards.
      const path = skip
        ? "L" + p(x + 12, y) + "L" + p(x + 12, 7) + "L" + p(u - 12, 7) + "L" + p(u - 12, v) + "L" + p(u, v)
        : "C" + p(x + bend, y) + " " + p(u - bend, v) + " " + p(u, v);
      line.setAttribute("d", "M" + p(x, y) + path + "M" + p(u - 5, v - 4) + "L" + p(u, v) + "L" + p(u - 5, v + 4));
    }
  }
  let drawn = false, frame = 0;
  const scheduleDraw = () => {
    if (!drawn) {
      drawn = true;
      draw();
      return;
    }
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  };
  const observer = new ResizeObserver(scheduleDraw);
  observer.observe(map);
  for (const node of nodes.values()) observer.observe(node);

  function highlight(id, preview) {
    const related = new Set([id]);
    // Trace ancestors and descendants independently. Never cross from a shared
    // prerequisite into a sibling which doesn't depend on the selected task.
    for (const adjacent of [key => graph.tasks.get(key)?.deps ?? [], key => graph.next.get(key)]) {
      const queue = [id];
      for (const key of queue) {
        for (const n of adjacent(key)) {
          if (nodes.has(n) && !related.has(n)) { related.add(n); queue.push(n); }
        }
      }
    }
    for (const { from, to, line } of edges) {
      line.dataset.path = from === preview ? "done" : from === id || to === id ? "direct"
        : related.has(from) && related.has(to) ? "indirect" : "";
    }
  }
  return {
    highlight,
    disconnect() {
      cancelAnimationFrame(frame);
      frame = 0;
      observer.disconnect();
    },
  };
}

function mountDependencyDiagram(panel, graph, flow, selected, onSelect) {
  const el = dependencyElement;
  const { tasks, layers } = graph;
  const viewport = el("div", "df-viewport");
  const map = el("div", "df-map");
  const nodes = new Map(), columns = new Map();
  let preview = null;
  for (const id of flow.ordered) {
    const task = tasks.get(id);
    const layer = layers.get(id);
    if (!columns.has(layer)) {
      const column = el("div", "df-column");
      columns.set(layer, column);
      map.append(column);
    }
    const node = el(task ? "button" : "div", "df-node");
    if (task) {
      node.type = "button";
      node.dataset.key = "node-" + id;
      node.append(el("small", "df-number", taskCode(task.row)));
      node.onclick = () => {
        selected = id;
        onSelect(id);
        update();
        info.scrollIntoView({ block: "nearest" });
      };
    }
    node.append(el("strong", "", task?.title ?? "一覧に表示されない先行タスク"), el("span", "df-status"));
    columns.get(layer).append(node);
    nodes.set(id, node);
  }
  // Keep labels legible in large graphs. Only the canvas scrolls.
  const widest = [...columns.values()].reduce((max, column) => Math.max(max, column.childElementCount), 0);
  map.style.setProperty("--df-columns", columns.size);
  map.style.setProperty("--df-rows", widest);
  const wires = connectDependencyNodes(map, nodes, graph);
  viewport.append(map);
  const info = el("div", "df-info");
  const context = el("div", "df-context");
  context.setAttribute("aria-live", "polite");
  const controls = el("div", "df-actions");
  const open = el("a", "df-open", "詳細を開く");
  open.dataset.key = "detail";
  const trial = el("button", "df-trial");
  trial.type = "button";
  trial.dataset.key = "trial";
  trial.onclick = () => {
    preview = preview ? null : selected;
    update();
    info.scrollIntoView({ block: "nearest" });
    if (trial.hidden) nodes.get(selected).focus({ preventScroll: true });
  };
  controls.append(trial, open);
  info.append(context, controls);
  const banner = el("div", "df-preview");
  panel.append(banner, viewport, info);

  function update() {
    for (const [id, node] of nodes) {
      const task = tasks.get(id);
      const [label, tone] = dependencyStatus(task, preview);
      node.querySelector(".df-status").textContent = label;
      node.dataset.tone = tone;
      if (task) node.setAttribute("aria-pressed", String(id === selected));
    }
    wires.highlight(selected, preview);
    banner.hidden = !preview;
    banner.textContent = preview ? taskCode(tasks.get(preview).row) + " の完了後をプレビュー中" : "";
    const task = tasks.get(selected);
    const { row } = task;
    const raw = row.raw;
    const { affected, released } = dependencyImpact(graph, selected, preview);
    const canPreview = affected.length > 0 && !task.blocked.size && task.state < 3;
    trial.hidden = !preview && !canPreview;
    trial.textContent = preview ? "現在に戻る" : "完了後を見る";
    open.href = link(row, "dependencies");
    open.textContent = preview ? "実際の詳細へ" : "詳細を開く";
    const heading = el("h3", "", task.title);
    heading.prepend(el("small", "df-number", taskCode(row)));
    context.replaceChildren(heading);
    const meta = [dependencyStatus(task, preview)[0], raw?.projectName];
    if (raw?.agentName || raw?.assignedAgentName) meta.push(raw.agentName || raw.assignedAgentName);
    if (raw?.dueOn) meta.push("期限 " + raw.dueOn);
    if (row.readiness === "scheduled") meta.push("開始予定 " + row.due);
    context.append(el("p", "df-meta", meta.filter(Boolean).join(" · ")));
    if (raw?.latestKind === "question" && task.state === 2 && !preview)
      context.append(el("p", "df-question", raw.message));
    const waiting = [...task.blocked].filter(id => id !== preview);
    if (task.state === 0 && waiting.length) {
      const labels = waiting.map(id => {
        const source = tasks.get(id);
        return !source ? "状態不明の先行タスク" : source.title + (source.state === 4 ? "（中止）" : "");
      });
      context.append(el("p", "df-reason", "完了待ち　" + labels.join("、")));
    }
    if (affected.length) {
      const prefix = preview === selected ? "" : "完了すると";
      const impact = released.length
        ? "後続" + affected.length + "件のうち" + released.length + "件の先行待ちが解消"
        : "後続" + affected.length + "件はほかの先行タスクも待っています";
      context.append(el("p", "df-impact", (released.length ? prefix : "") + impact));
    }
    const after = preview ? flow.pending - dependencyImpact(graph, preview).released.length : null;
    panel.querySelector(".df-count").textContent = "先行待ち " + flow.pending + "件" +
      (after === null ? "" : " → " + after + "件");
  }
  update();
  return wires.disconnect;
}
