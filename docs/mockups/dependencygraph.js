// dependencyIds defines the edges. Only the server's blockedBy defines outstanding work.
function dependencyGraph(source, authenticated) {
  const demo = new Map([[128, [121, 126]], [127, [128]], [123, [120]]]);
  const tasks = new Map(source.map(row => {
    const id = String(row.id);
    const raw = authenticated ? row.raw : null;
    const deps = (raw ? raw.dependencyIds : demo.get(row.id)) ?? [];
    const blocked = raw ? raw.blockedBy ?? [] : deps.filter(dep => source.find(r => r.id === dep)?.k !== 3);
    return [id, {
      id, title: raw ? raw.title : row.title, state: row.k, row,
      deps: [...new Set(deps.map(String))], blocked: new Set(blocked.map(String)),
    }];
  }));
  const dependents = [...tasks.values()].filter(task => task.deps.length);
  const ids = new Set(dependents.flatMap(task => [task.id, ...task.deps]));
  const next = new Map(), indegree = new Map(), layers = new Map();
  for (const id of ids) {
    next.set(id, []);
    indegree.set(id, tasks.get(id)?.deps.length ?? 0);
    layers.set(id, 1);
  }
  for (const task of dependents)
    for (const id of task.deps) next.get(id).push(task.id);
  const queue = [...ids].filter(id => indegree.get(id) === 0);
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    for (const child of next.get(id)) {
      layers.set(child, Math.max(layers.get(child), layers.get(id) + 1));
      indegree.set(child, indegree.get(child) - 1);
      if (!indegree.get(child)) queue.push(child);
    }
  }
  // A legacy cycle must never be drawn as an ordered sequence.
  for (const id of ids) if (indegree.get(id)) layers.set(id, Infinity);
  const waiting = dependents.filter(task => task.state === 0 && task.blocked.size > 0);
  return { tasks, dependents, ids, layers, next, waiting };
}

// Connected components, including shared prerequisites. Filtering keeps the immediate
// context of every waiting task, without claiming that invisible tasks are complete.
function dependencyFlows(graph, blockedOnly) {
  const { tasks, ids, layers, next, waiting } = graph;
  const visible = blockedOnly ? new Set(waiting.flatMap(t => [t.id, ...t.deps])) : ids;
  const visited = new Set();
  const flows = [];
  for (const start of visible) {
    if (visited.has(start)) continue;
    const members = new Set([start]);
    let pending = 0, questions = 0;
    for (const id of members) {
      visited.add(id);
      const task = tasks.get(id);
      if (task?.state === 0 && task.blocked.size) pending++;
      if (task?.state === 2 && task.row.raw?.latestKind !== "reply") questions++;
      const successors = next.get(id).filter(n => visible.has(n));
      for (const adjacent of [...successors, ...(task?.deps ?? [])])
        if (visible.has(adjacent)) members.add(adjacent);
    }
    // A status update can reorder the board. Keep each stage in task-number order.
    const ordered = [...members].sort((a, b) => layers.get(a) - layers.get(b) ||
      (tasks.get(a)?.row.number ?? 0) - (tasks.get(b)?.row.number ?? 0));
    const nodes = ordered.map(id => tasks.get(id)).filter(Boolean);
    const ends = nodes.filter(task => !next.get(task.id).some(id => visible.has(id)));
    const target = ends.at(-1) ?? nodes[0];
    const title = target.title + (ends.length > 1 ? " ほか" + (ends.length - 1) + "件" : "");
    flows.push({ id: target.id, title, ordered, members, nodes, pending, questions,
      cyclic: ordered.some(id => !Number.isFinite(layers.get(id))) });
  }
  return flows.sort((a, b) => b.questions - a.questions || b.pending - a.pending);
}

function dependencyImpact(graph, id, preview = null) {
  const affected = graph.next.get(id).map(n => graph.tasks.get(n))
    .filter(t => t.state === 0 && t.blocked.has(id));
  const released = affected.filter(t => t.blocked.size === 1 ||
    (t.blocked.size === 2 && preview !== id && t.blocked.has(preview)));
  return { affected, released };
}

function dependencyStatus(task, preview) {
  if (!task) return ["状態不明", "unknown"];
  if (task.id === preview) return ["完了（仮）", "ready"];
  if (task.state === 3) return ["完了", "ready"];
  if (task.state === 4) return ["中止", "cancelled"];
  const { row } = task;
  if (row.raw?.paused) return ["一時停止", "waiting"];
  if (row.raw && awaitsAgentResume(row.raw)) return ["AIの再開待ち", "active"];
  if (task.state === 2) return ["あなたの回答待ち", "waiting"];
  if (task.state === 1) return row.raw?.stalled ? ["報告遅れ", "waiting"] : ["進行中", "active"];
  const remaining = task.blocked.size - Number(task.blocked.has(preview));
  if (remaining) return ["先行待ち " + remaining + "件", "neutral"];
  switch (row.readiness) {
    case "scheduled": return ["開始時刻待ち", "active"];
    case "intake": return ["振り分け待ち", "neutral"];
    case "unavailable": return ["担当待ち", "neutral"];
    case "owner": return [row.raw?.assignedToMe !== false ? "自分のタスク" : `${row.raw?.assignedUserName || "所有者"}のタスク`, "ready"];
    case "reserved":
    case "available": return ["着手可能", "ready"];
    default: return ["先行条件を満たしています", "neutral"];
  }
}
