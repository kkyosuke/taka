function timelineEntries(runs) {
  return [...runs].sort((a,b) => Date.parse(a.raw.scheduledAt)-Date.parse(b.raw.scheduledAt) || a.number-b.number);
}
function scheduleTimeline(runs) {
  let panel = $("#day-timeline");
  if (!panel) {
    panel = document.createElement("details");
    panel.id = "day-timeline";
    $("#overview").after(panel);
  }
  panel.hidden = !runs.length;
  const markup = `<summary>今日のタイムライン　${runs.length}件</summary>
    <div>${timelineEntries(runs).map(r => `<a href="${link(r,"schedules")}">
      <time>${formatTime(r.raw.scheduledAt).slice(-5)}</time>
      <strong>${r.title}</strong>${statusTag(r.k)}</a>`).join("")}</div>`;
  if (panel.dataset.last !== markup) {
    panel.dataset.last = markup;
    panel.innerHTML = markup;
  }
}
