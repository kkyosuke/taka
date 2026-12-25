import { and, eq, gt, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, project } from "../db/schema/board.ts";
import { task, taskState } from "../db/schema/task.ts";
import type { Actor } from "../tasks/identity.ts";
import { classify, type Topic } from "./routing.ts";

const topicNames: Record<Topic, string> = {
  interface: "画面", testing: "テスト", integration: "連携", data: "データ", documentation: "文書",
};

type Group = {
  projectId: string | null;
  count: number;
  agents: Map<string, { count: number; evidence: string }>;
};

export type Recommendation = {
  projectId: string | null;
  projectCount: number;
  evidence: string;
  ranked: [string, number][];
  reason: string;
};

// Count all matching work on this board, paging by immutable task ID. A page
// boundary must never hide a tied competitor. Keep only counts and one example.
export async function rankHistory(
  db: TaskDatabase,
  actor: Actor,
  entry: { projectId: string | null; quickProjectOpen: boolean },
  scope: Topic[],
): Promise<Recommendation | { reason: string }> {
  const groups = new Map<string | null, Group>();
  const across = entry.quickProjectOpen && entry.projectId === null;
  let cursor = "";
  const size = 256;
  for (;;) {
    const page = await db.select({ id: task.id, assignee: agent.id, title: task.title, projectId: task.projectId })
      .from(task).innerJoin(taskState, and(eq(task.id, taskState.taskId), eq(task.boardId, taskState.boardId)))
      .innerJoin(agent, and(eq(agent.id, taskState.assigneeId), eq(agent.boardId, task.boardId)))
      .leftJoin(project, and(eq(project.id, task.projectId), eq(project.boardId, task.boardId)))
      .where(and(
        eq(task.boardId, actor.boardId), eq(taskState.status, "completed"), gt(task.id, cursor),
        across ? undefined : sql`${task.projectId} IS ${entry.projectId}`,
        or(isNull(task.projectId), and(isNotNull(project.id), isNull(project.archivedAt))),
        isNull(agent.disabledAt), isNull(agent.sourceAgentId), actor.agentId ? ne(agent.id, actor.agentId) : undefined,
      )).orderBy(task.id).limit(size);
    for (const row of page) {
      const previous = classify(row.title);
      if (!scope.every((name) => previous.includes(name))) continue;
      const group = groups.get(row.projectId) ?? {
        projectId: row.projectId, count: 0, agents: new Map<string, { count: number; evidence: string }>(),
      };
      group.count++;
      const item = group.agents.get(row.assignee) ?? { count: 0, evidence: row.id };
      item.count++;
      group.agents.set(row.assignee, item);
      groups.set(row.projectId, group);
    }
    if (page.length < size) break;
    cursor = page[page.length - 1].id;
  }
  const topic = scope.map((name) => topicNames[name]).join("・");
  const [first, second] = [...groups.values()].sort((a, b) => b.count - a.count);
  if (!first || first.count < 2)
    return { reason: `「${topic}」の関連実績は最多でも${first?.count ?? 0}件です。自動で選ぶには同じ担当の完了実績が2件以上必要です。` };
  if (first.count === second?.count)
    return { reason: `「${topic}」の完了実績が${first.count}件で並び、プロジェクトを絞れませんでした。` };
  const ranked = [...first.agents].map(([id, entry]): [string, number] => [id, entry.count])
    .sort((a, b) => b[1] - a[1]).slice(0, 5);
  const [who, count] = ranked[0];
  if (count === ranked[1]?.[1])
    return { reason: `「${topic}」の関連実績が${count}件で並び、担当 AI を絞れませんでした。` };
  const reason = first.projectId
    ? `「${topic}」の完了実績が最多のプロジェクトで、${first.count}件中${count}件を担当した AI を選びました。`
    : `「${topic}」はプロジェクト未指定の実績が最多です。${first.count}件中${count}件を担当した AI を選びました。`;
  return {
    projectId: first.projectId, projectCount: first.count, evidence: first.agents.get(who)!.evidence, ranked, reason,
  };
}

export function unchanged(previous: Recommendation, current: Awaited<ReturnType<typeof rankHistory>>) {
  return "ranked" in current && current.projectId === previous.projectId &&
    current.projectCount === previous.projectCount && current.evidence === previous.evidence &&
    current.ranked.length === previous.ranked.length && current.ranked.every(([id, count], i) =>
      id === previous.ranked[i][0] && count === previous.ranked[i][1]);
}
