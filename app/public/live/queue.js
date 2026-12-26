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
  function sortTime(t) {
    const updated = Date.parse(t.updatedAt);
    const scheduled = t.scheduledAt ? Date.parse(t.scheduledAt) : -Infinity;
    const stepStart = t.stepStartAt ? Date.parse(t.stepStartAt) : -Infinity;
    return Math.max(Number.isFinite(updated) ? updated : 0, Number.isFinite(scheduled) ? scheduled : -Infinity, Number.isFinite(stepStart) ? stepStart : -Infinity);
  }
  return waiting.sort(({ raw: a }, { raw: b }) =>
    rank(a) - rank(b) ||
    buckets[a.priority] - buckets[b.priority] ||
    sortTime(a) - sortTime(b) ||
    a.number - b.number
  );
}
