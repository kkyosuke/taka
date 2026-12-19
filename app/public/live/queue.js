// Todo and the companion both include work pending after a handoff or restart.
// The task list's reply-only lane still reflects the underlying task status.
function awaitsAgentResume(task) {
  return !task.paused && (
    (task.status === "waiting_for_input" && task.latestKind === "reply") ||
    (task.status === "in_progress" && ["restart", "handoff"].includes(task.controlKind))
  );
}

// Rank open questions only. Explicit skips are applied afterwards by the deck.
function rankQuestions(waiting, downstream, today) {
  const buckets = { urgent: 0, high: 1, normal: 2, low: 3 };
  function rank(t) {
    if (t.priority === "urgent") return 0;
    if (t.overdue) return 1;
    if (downstream.get(t.id)?.length >= 2) return 2;
    if (t.dueOn === today) return 3;
    return 4;
  }
  return waiting.sort(({ raw: a }, { raw: b }) =>
    rank(a) - rank(b) ||
    buckets[a.priority] - buckets[b.priority] ||
    Date.parse(a.updatedAt) - Date.parse(b.updatedAt) ||
    a.number - b.number
  );
}
