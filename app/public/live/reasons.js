function waitingReason(t, now = Date.now()) {
  if (t.status === "pending") {
    if (t.blockedBy.length) return [`先行タスク待ち ${t.blockedBy.length}件`, `先行${t.blockedBy.length}件の完了が必要です`];
    if (Date.parse(t.scheduledAt) > now) return ["開始時刻待ち","予定時刻になると着手できます"];
    if (t.hayate === "classifying") return null;
    if (!t.assignedAgentId) return t.hayate === "manual" ? ["担当待ち","担当 AI を指定できます"] : null;
    return ["引き受け待ち","指定した AI の次の巡回をお待ちください"];
  }
  if (t.status === "waiting_for_input" && t.latestKind === "reply" && t.resumeOverdue)
    return ["再開が遅れています","担当 AI の巡回状況を確認してください"];
  if (t.status === "in_progress" && t.stalled) return ["報告遅れ","最終報告と担当 AI の通信を確認してください"];
  return null;
}

// Each level counts its direct children once. A cancelled child no longer blocks completion.
function childProgress(tasks) {
  const counts = new Map();
  for (const {parentId,status} of tasks) {
    if (!parentId || status === "cancelled") continue;
    const group = counts.get(parentId) ?? { total:0, done:0 };
    group.total++;
    if (status === "completed") group.done++;
    counts.set(parentId, group);
  }
  return counts;
}

function progressChart({done,total}) {
  const percent = Math.floor(done * 100 / total);
  const label = `子タスク ${done}/${total} 完了（${percent}%）`;
  const gap = total === 1 ? 0 : Math.min(12, 100 / total);
  return `<span class="child-progress" role="img" aria-label="${label}" title="${label}">
    <span class="child-progress-ring" aria-hidden="true" style="--slice:${360 / total}deg;--gap:${gap}deg;--done:${done * 360 / total}deg"></span>
    ${done}/${total} 完了
  </span>`;
}
