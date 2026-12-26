// The board consumes JSON dates. The authenticated query returns Date objects.
type Task = {
  status: string; latestKind?: string | null; controlKind?: string | null;
  paused?: boolean; pendingProposal?: boolean; pendingFollowup?: boolean;
  stalled?: boolean; resumeOverdue?: boolean;
  canEdit?: boolean; canReply?: boolean;
  dueOn?: string | null; completedAt?: string | Date | null;
  scheduledAt?: string | Date | null; stepStartAt?: string | Date | null;
};

export function awaitsAgentResume(t: Task) {
  return !t.paused && (
    (t.status === "waiting_for_input" && t.latestKind === "reply") ||
    (t.status === "in_progress" && (t.controlKind === "restart" || t.controlKind === "handoff"))
  );
}

const hour = 3600000;
function time(at: Date | string | null | undefined) {
  return typeof at === "string" ? Date.parse(at) : at?.getTime() ?? NaN;
}

export const morningGroups = ["昨夜の完了", "判断待ち", "AIの停滞", "今日の定期タスク"] as const;

export function hayateGroups<T extends Task>({ tasks, today }: { tasks: T[]; today: string }) {
  const start = Date.parse(today + "T00:00:00+09:00");
  const tomorrow = new Date(Date.parse(today) + 24 * hour).toISOString().slice(0, 10);
  const completed = (from: number, to: number) => tasks.filter(t => {
    const at = time(t.completedAt);
    return t.status === "completed" && at >= from && at < to;
  });
  const due = (day: string) => tasks.filter(t =>
    t.dueOn === day && t.status !== "cancelled" && t.status !== "completed");
  return {
    "昨日の完了": completed(start - 24 * hour, start),
    "明日の期限": due(tomorrow),
    "昨夜の完了": completed(start - 6 * hour, start + 6 * hour),
    "判断待ち": tasks.filter(t =>
      t.status !== "cancelled" &&
      t.canEdit !== false &&
      (t.pendingProposal || t.pendingFollowup ||
        (t.status === "waiting_for_input" && t.latestKind === "question" && !t.paused && t.canReply !== false))),
    "AIの停滞": tasks.filter(t => t.stalled || t.resumeOverdue),
    "今日の期限": due(today),
    "今日の完了": completed(start, start + 24 * hour),
    "AIの再開待ち": tasks.filter(awaitsAgentResume),
    "今日の定期タスク": tasks.filter(t => {
      const at = time(t.scheduledAt ?? t.stepStartAt);
      return at >= start && at < start + 24 * hour && t.status !== "cancelled";
    }),
  };
}
