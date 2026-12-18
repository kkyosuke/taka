// This view projects board data only. The server's blockedBy list remains the
// source of truth for whether a prerequisite has been satisfied.
function createDependencyView(root) {
  const contents = root.querySelector("#dependency-content");
  const filter = root.querySelector("[data-dependency-filter]");
  const demoDependencies = new Map([[128, [121, 126]], [127, [128]], [123, [120]]]);
  let lastSource = null;
  let lastView = "";

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function graph(source, authenticated) {
    const tasks = new Map(source.map((row) => {
      const id = String(row.id);
      const prerequisiteIds = (authenticated ? row.raw.dependencyIds : demoDependencies.get(row.id)) ?? [];
      const blockers = authenticated
        ? (row.raw.blockedBy || [])
        : prerequisiteIds.filter((dep) => source.find((r) => r.id === dep)?.k !== 3);
      return [id, {
        id,
        title: authenticated ? row.raw.title : row.title,
        state: row.k,
        deps: Array.from(new Set(prerequisiteIds.map(String))),
        blocked: new Set(blockers.map(String)),
      }];
    }));
    const dependents = [...tasks.values()].filter((task) => task.deps.length);
    const ids = new Set(dependents.flatMap((task) => [task.id, ...task.deps]));
    const next = new Map();
    const indegree = new Map();
    const layers = new Map();
    for (const id of ids) {
      next.set(id, []);
      indegree.set(id, tasks.get(id)?.deps.length ?? 0);
      layers.set(id, 1);
    }
    for (const task of dependents)
      for (const id of task.deps) next.get(id).push(task.id);
    const queue = [...ids].filter((id) => indegree.get(id) === 0);
    for (let index = 0; index < queue.length; index++) {
      const id = queue[index];
      for (const child of next.get(id)) {
        layers.set(child, Math.max(layers.get(child), layers.get(id) + 1));
        indegree.set(child, indegree.get(child) - 1);
        if (indegree.get(child) === 0) queue.push(child);
      }
    }
    return { tasks, dependents, ids, layers, indegree };
  }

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

  function render(source, authenticated, loadingMarkup = "", candidates = []) {
    lastSource = { source, authenticated, loadingMarkup, candidates };
    if (loadingMarkup) {
      filter.hidden = true;
      if (lastView !== loadingMarkup) contents.innerHTML = loadingMarkup;
      lastView = loadingMarkup;
      return;
    }
    const { tasks, dependents, ids, layers, indegree } = graph(source, authenticated);
    const blockedOnly = filter.getAttribute("aria-pressed") === "true";
    const onHold = (task) => task.state === 0 && task.blocked.size > 0;
    const waiting = dependents.filter(onHold);
    filter.hidden = dependents.length === 0;

    const ready = candidates.filter(({ id }) => tasks.has(id) && ids.has(id));
    const key = JSON.stringify([blockedOnly, ready, [...ids].map((id) => {
      const task = tasks.get(id);
      return task ? [id, task.title, task.state, task.deps, [...task.blocked]] : [id];
    })]);
    if (key === lastView) return;
    lastView = key;
    if (!dependents.length) {
      empty("先行タスクが設定されたタスクはまだありません。");
      return;
    }

    const focused = contents.contains(document.activeElement)
      ? document.activeElement.getAttribute("href") : null;
    const focusGroup = document.activeElement?.closest(".dependency-ready") ? ".dependency-ready a" : ".dependency-stage a";
    const stats = element("dl", "dependency-stats");
    for (const [name, count] of [
      ["関連タスク", [...ids].filter((id) => tasks.has(id)).length],
      ["依存関係", dependents.reduce((total, task) => total + task.deps.length, 0)],
      ["先行待ち", waiting.length],
    ]) {
      const item = element("div");
      item.append(element("dt", "", name), element("dd", "", `${count}件`));
      stats.append(item);
    }
    const groups = new Map();
    for (const task of blockedOnly ? waiting : dependents) {
      // Cycles are blocked by the server. Do not loop if a legacy snapshot has one.
      const layer = indegree.get(task.id) > 0 ? Infinity : layers.get(task.id);
      if (!groups.has(layer)) groups.set(layer, []);
      groups.get(layer).push(task);
    }
    const fragment = document.createDocumentFragment();
    if (authenticated) fragment.append(readySummary(ready, tasks));
    fragment.append(stats);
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
    contents.replaceChildren(fragment);
    if (focused)
      ([...contents.querySelectorAll(focusGroup)].find((link) => link.getAttribute("href") === focused)
        ?? [...contents.querySelectorAll("a")].find((link) => link.getAttribute("href") === focused))?.focus({ preventScroll: true });
  }

  filter.addEventListener("click", () => {
    filter.setAttribute("aria-pressed", String(filter.getAttribute("aria-pressed") !== "true"));
    if (lastSource) render(lastSource.source, lastSource.authenticated, lastSource.loadingMarkup, lastSource.candidates);
  });
  return render;
}
