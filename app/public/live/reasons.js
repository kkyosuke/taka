function waitingReason(t, now = Date.now()) {
  if (t.status === "pending") {
    if (t.blockedBy.length) return [`先行タスク待ち ${t.blockedBy.length}件`, `先行${t.blockedBy.length}件の完了が必要です`];
    if (t.hasPrivateBlocker) return ["先行タスク待ち", "先行タスクの完了が必要です"];
    const waitUntil = Math.max(
      t.scheduledAt ? Date.parse(t.scheduledAt) : -Infinity,
      t.stepStartAt ? Date.parse(t.stepStartAt) : -Infinity,
      t.startAt ? Date.parse(t.startAt) : -Infinity,
    );
    if (waitUntil > now) return ["開始時刻待ち","予定時刻になると着手できます"];
    if (t.assignedToOwner) {
      if (t.assignedToMe !== false) return ["自分のタスク", "Todo またはタスク詳細から完了できます"];
      const name = t.assignedUserName || "所有者";
      return [`${name}のタスク`, `${name}が Todo またはタスク詳細から完了できます`];
    }
    if (t.hayate === "classifying") return null;
    if (!t.assignedAgentId) return t.hayate === "manual" ? ["担当待ち","担当 AI を指定できます"] : null;
    return ["引き受け待ち","指定した AI の次の巡回をお待ちください"];
  }
  if (t.status === "waiting_for_input" && t.latestKind === "reply" && t.resumeOverdue)
    return ["再開が遅れています","担当 AI の巡回状況を確認してください"];
  if (t.status === "in_progress" && t.stalled) return ["報告遅れ","最終報告と担当 AI の通信を確認してください"];
  return null;
}

// Classify the filtered rows at one instant, preserving order and blocker precedence.
function splitStartWait(items, now = Date.now()) {
  const regular = [], waiting = [];
  for (const row of items) {
    const timed = waitingReason(row.raw, now)?.[0] === "開始時刻待ち";
    (timed ? waiting : regular).push(row);
  }
  return { regular, waiting };
}

// Each level counts its direct children once. A cancelled child no longer blocks completion.
const childProgressStages = [
  ["completed", "完了"],
  ["in_progress", "進行中"],
  ["waiting_for_input", "確認待ち"],
  ["ai_resume", "AIの再開待ち"],
  ["pending", "未着手"],
];

function childProgress(tasks) {
  const counts = new Map();
  for (const {parentId, status, latestKind} of tasks) {
    if (!parentId || status === "cancelled") continue;
    const group = counts.get(parentId) ?? {
      total: 0, completed: 0, in_progress: 0, waiting_for_input: 0, ai_resume: 0, pending: 0,
    };
    const stage = status === "waiting_for_input" && latestKind === "reply" ? "ai_resume" : status;
    if (!childProgressStages.some(([key]) => key === stage)) continue;
    group.total++;
    group[stage]++;
    counts.set(parentId, group);
  }
  return counts;
}

function progressChart(progress, shape = "ring") {
  if (!progress?.total) return "";
  const {completed: done, total} = progress;
  const percent = Math.floor(done * 100 / total);
  const stages = childProgressStages.filter(([key]) => progress[key] > 0);
  const breakdown = stages.map(([key, name]) => name + " " + progress[key] + "件").join("、");
  const label = `子タスク ${done}/${total} 完了（${percent}%）。${breakdown}`;
  if (shape === "border") {
    const segments = '<i class="finished"></i>'.repeat(done) + "<i></i>".repeat(total - done);
    return `<span class="child-progress" role="img" aria-label="${label}" title="${breakdown}">
      <span aria-hidden="true">子タスク <b>${done}/${total}</b></span>
      <span class="child-progress-bar" aria-hidden="true" style="--count:${total}">${segments}</span>
    </span>`;
  }
  const gap = total === 1 ? 0 : Math.min(12, 100 / total);
  let start = 0;
  const colors = stages.map(([key]) => {
    const end = start + progress[key];
    const stops = `var(--child-${key}) ${360 * start / total}deg ${360 * end / total}deg`;
    start = end;
    return stops;
  }).join(",");
  return `<span class="child-progress" role="img" aria-label="${label}">
    <span class="child-progress-ring" aria-hidden="true" style="--slice:${360 / total}deg;--gap:${gap}deg;--child-colors:${colors}"></span>
    <span class="child-progress-copy" aria-hidden="true">
      <span class="child-progress-total">${done}/${total} 完了</span>
      <span class="child-progress-statuses">${stages.map(([key, name]) => `<span data-child-stage="${key}">${name} ${progress[key]}</span>`).join("")}</span>
    </span>
  </span>`;
}
