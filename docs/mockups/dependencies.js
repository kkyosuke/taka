function dependencyElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function createDependencyView(root) {
  const element = dependencyElement;
  const contents = root.querySelector("#dependency-content");
  const controls = root.querySelector(".dependency-controls");
  const filter = root.querySelector("[data-dependency-filter]");
  const modes = root.querySelectorAll("[data-mode]");
  let stageMode = false, lastSource, lastView = "", requested = null, selected = null;
  let disconnect;

  function card(task, state, label) {
    const node = element(task ? "a" : "div", "dependency-card");
    node.dataset.state = state;
    if (task) node.href = "#dependencies/" + task.id;
    node.append(
      element("strong", "", task?.title ?? "一覧に表示されない先行タスク"),
      element("small", "", label),
    );
    return node;
  }

  function flow(task, tasks) {
    const li = element("li", "dependency-flow");
    const prerequisites = element("div", "dependency-side");
    prerequisites.classList.add("dependency-prerequisites");
    const list = element("ul", "dependency-inputs");
    prerequisites.append(element("p", "dependency-label", "先行タスク"), list);
    for (const id of task.deps) {
      const source = tasks.get(id);
      const waiting = task.blocked.has(id);
      const label = source
        ? `${states[source.state][0]} · ${waiting ? "完了待ち" : "先行条件を満たしています"}`
        : `状態を確認できません · ${waiting ? "完了待ち" : "先行条件を満たしています"}`;
      const style = source?.state === 4 ? "cancelled" : waiting ? "waiting" : "ready";
      const entry = element("li");
      entry.append(card(source, style, label));
      list.append(entry);
    }

    const arrow = element("div", "dependency-arrow", "→");
    arrow.setAttribute("aria-hidden", "true");
    const dependent = element("div", "dependency-side");
    dependent.classList.add("dependency-output");
    const status = states[task.state][0];
    const hint = task.state !== 0 ? status
      : task.blocked.size ? `先行待ち ${task.blocked.size}件` : "先行条件を満たしています";
    dependent.append(
      element("p", "dependency-label", "後続タスク"),
      card(task, task.state === 4 ? "cancelled" : task.blocked.size && task.state === 0 ? "waiting" : "neutral", hint),
    );
    li.append(prerequisites, arrow, dependent);
    return li;
  }

  function empty(message) {
    contents.replaceChildren(element("p", "dependency-empty", message));
  }

  function readySummary(entries, tasks) {
    const section = element("section", "dependency-ready");
    const title = element("h2", "", "今進められる先行タスク");
    title.id = "dependency-ready-heading";
    section.setAttribute("aria-labelledby", title.id);
    section.append(title);
    if (!entries.length) {
      section.append(element("p", "", "今すぐ着手できる先行タスクはありません。"));
      return section;
    }
    const list = element("ul");
    for (const { id, count, assignee } of entries) {
      const item = element("li");
      const label = `先行待ちの後続 ${count}件${assignee ? " · 担当予定：" + assignee : ""}`;
      item.append(card(tasks.get(id), "ready", label));
      list.append(item);
    }
    section.append(list);
    return section;
  }

  function stages(fragment, { tasks, dependents, waiting, layers }, blockedOnly) {
    const groups = new Map();
    for (const task of blockedOnly ? waiting : dependents) {
      // Cycles are blocked by the server. Do not loop if a legacy snapshot has one.
      const layer = layers.get(task.id);
      if (!groups.has(layer)) groups.set(layer, []);
      groups.get(layer).push(task);
    }
    if (!groups.size)
      fragment.append(element("p", "dependency-empty", "先行待ちのタスクはありません。"));
    for (const [layer, entries] of [...groups].sort(([a], [b]) => a - b)) {
      const section = element("section", "dependency-stage");
      const title = element("h2", "", Number.isFinite(layer) ? `段階 ${layer}` : "段階を判定できないタスク");
      title.id = "dependency-stage-" + layer;
      section.setAttribute("aria-labelledby", title.id);
      const list = element("ul", "dependency-flows");
      for (const task of entries) list.append(flow(task, tasks));
      section.append(title, list);
      fragment.append(section);
    }
  }

  function diagrams(fragment, graph, blockedOnly) {
    const flows = dependencyFlows(graph, blockedOnly);
    if (!flows.length) {
      fragment.append(element("p", "dependency-empty", "先行待ちのタスクはありません。"));
      return;
    }
    const active = flows.find(flow => flow.members.has(requested));
    const flow = active ?? flows[0];
    const layout = element("div", "df-layout");
    layout.classList.toggle("is-selected", !!active);
    if (flows.length > 1) {
      const list = element("section", "df-list");
      list.setAttribute("aria-label", "フロー一覧");
      list.append(element("h2", "", "フロー一覧（" + flows.length + "）"));
      for (const entry of flows) {
        const item = element("a", "df-item");
        item.href = "#dependencies/flow/" + entry.id;
        if (entry === flow) item.setAttribute("aria-current", "true");
        item.append(element("strong", "", entry.title));
        const labels = [entry.nodes.length + "件", "先行待ち " + entry.pending + "件"];
        if (entry.questions) labels.push("回答待ち " + entry.questions + "件");
        item.append(element("small", "", labels.join(" · ")));
        list.append(item);
      }
      layout.append(list);
    }
    const panel = element("section", "df-panel");
    panel.setAttribute("aria-labelledby", "df-title");
    const header = element("div", "df-header");
    if (flows.length > 1) {
      const back = element("a", "df-back", "‹ フロー一覧");
      back.href = "#dependencies";
      header.append(back);
    }
    const title = element("h2", "", flow.title);
    title.id = "df-title";
    title.tabIndex = -1;
    header.append(title, element("span", "df-count", "先行待ち " + flow.pending + "件"));
    panel.append(header);
    if (flow.cyclic) {
      panel.append(element("p", "dependency-empty", "順序を判定できません。「段階別」で関係を確認できます。"));
    } else {
      const first = flow.nodes.find(t => t.state === 2 && t.row.raw?.latestKind !== "reply")
        ?? flow.nodes.find(t => t.state !== 3 && t.state !== 4) ?? flow.nodes[0];
      if (!flow.members.has(selected) || !graph.tasks.has(selected)) selected = first.id;
      disconnect = mountDependencyDiagram(panel, graph, flow, selected, id => { selected = id; });
    }
    layout.append(panel);
    fragment.append(layout);
  }

  function render(source, authenticated, loadingMarkup = "", candidates = []) {
    lastSource = [source, authenticated, loadingMarkup, candidates];
    if (loadingMarkup) {
      disconnect?.();
      controls.hidden = false;
      controls.inert = true;
      if (lastView !== loadingMarkup) contents.innerHTML = loadingMarkup;
      lastView = loadingMarkup;
      return;
    }
    const route = location.hash.split("/");
    const previous = requested;
    if (route[1] === "flow") requested = route[2];
    else if (!route[1]) requested = null;
    if (previous !== requested) stageMode = false;
    const graph = dependencyGraph(source, authenticated);
    const { tasks, dependents, ids, waiting } = graph;
    const blockedOnly = filter.getAttribute("aria-pressed") === "true";
    controls.inert = false;
    controls.hidden = !dependents.length;
    modes.forEach(button => button.setAttribute("aria-pressed", String((button.dataset.mode === "stage") === stageMode)));
    const ready = candidates.filter(({ id }) => tasks.has(id) && ids.has(id));
    const key = JSON.stringify([requested, stageMode, blockedOnly, ready, [...ids].map(id => {
      const task = tasks.get(id);
      if (!task) return [id];
      const { row } = task;
      const raw = row.raw;
      return [id, task.title, task.state, task.deps, [...task.blocked], row.readiness, row.number,
        raw?.version, raw?.stalled, raw?.paused, raw?.projectName, raw?.dueOn, raw?.scheduledAt, raw?.stepStartAt,
        raw?.startAt, raw?.agentName, raw?.assignedAgentName, raw?.latestKind, raw?.controlKind];
    })]);
    if (lastView === key) return;
    lastView = key;
    disconnect?.();
    disconnect = null;
    if (!dependents.length) {
      empty("先行タスクが設定されたタスクはまだありません。");
      return;
    }
    const focused = contents.contains(document.activeElement) ? document.activeElement : null;
    const fragment = document.createDocumentFragment();
    const stats = element("dl", "dependency-stats");
    for (const [name, count] of [
      ["関連タスク", [...ids].filter(id => tasks.has(id)).length],
      ["依存関係", dependents.reduce((total, task) => total + task.deps.length, 0)],
      ["先行待ち", waiting.length],
    ]) {
      const item = element("div");
      item.append(element("dt", "", name), element("dd", "", count + "件"));
      stats.append(item);
    }
    if (authenticated) {
      if (stageMode) fragment.append(readySummary(ready, tasks));
      else if (ready.length) {
        const disclosure = element("details", "df-ready");
        disclosure.open = !!contents.querySelector(".df-ready[open]");
        disclosure.append(element("summary", "", "今進められる先行タスク"), readySummary(ready, tasks));
        fragment.append(disclosure);
      }
    }
    fragment.append(stats);
    if (stageMode) stages(fragment, graph, blockedOnly);
    else diagrams(fragment, graph, blockedOnly);
    contents.replaceChildren(fragment);
    if (previous !== requested) {
      const target = requested ? contents.querySelector("#df-title") :
        [...contents.querySelectorAll(".df-item")].find(a => a.hash.endsWith("/" + previous));
      target?.focus({ preventScroll: true });
      if (requested && contents.querySelector(".df-back")?.offsetWidth)
        contents.querySelector(".df-panel").scrollIntoView({ block: "start" });
      else if (target?.offsetWidth) target.scrollIntoView({ block: "nearest" });
    } else if (focused) {
      const key = focused.dataset.key || focused.getAttribute("href");
      const replacement = [...contents.querySelectorAll("[data-key],a")].find(el =>
        key && (el.dataset.key || el.getAttribute("href")) === key);
      (replacement ?? contents.querySelector(".df-node[aria-pressed=true]"))?.focus({ preventScroll: true });
    }
  }
  filter.addEventListener("click", () => {
    filter.setAttribute("aria-pressed", String(filter.getAttribute("aria-pressed") !== "true"));
    if (lastSource) render(...lastSource);
  });
  modes.forEach(button => button.addEventListener("click", () => {
    stageMode = button.dataset.mode === "stage";
    if (lastSource) render(...lastSource);
  }));
  return render;
}
