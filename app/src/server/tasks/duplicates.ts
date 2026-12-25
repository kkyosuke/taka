import { and, asc, eq, isNotNull, ne, or, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { task, taskCandidate, taskState } from "../db/schema/task.ts";
import type { Actor } from "./identity.ts";
import {
  bad,
  conflict,
  fields,
  forbidden,
  missing,
  TaskError,
  taskErrorStatus,
  value,
  type Input,
} from "./validation.ts";

const visible = or(
  ne(taskState.status, "pending"),
  isNotNull(task.ownerCompletedAt),
  sql`${taskCandidate.taskId} IS NOT NULL`,
);
const summary = {
  id: task.id,
  title: task.title,
  status: sql<typeof taskState.$inferSelect.status>`CASE WHEN ${task.cancelledAt} IS NOT NULL THEN 'cancelled' WHEN ${task.ownerCompletedAt} IS NOT NULL THEN 'completed' ELSE ${taskState.status} END`.as("effective_status"),
  version: task.duplicateVersion,
};

function lookup(db: TaskDatabase, actor: Actor, id: string, projectId?: string) {
  return db
    .select({ ...summary, duplicateOf: task.duplicateOf })
    .from(task)
    .innerJoin(taskState, eq(task.id, taskState.taskId))
    .leftJoin(taskCandidate, eq(task.id, taskCandidate.taskId))
    .where(
      and(
        eq(task.boardId, actor.boardId),
        eq(task.id, id),
        projectId ? eq(task.projectId, projectId) : undefined,
        visible,
      ),
    );
}

function membersQuery(db: TaskDatabase, actor: Actor, id: string, projectId?: string) {
  return db
    .select(summary)
    .from(task)
    .innerJoin(taskState, eq(task.id, taskState.taskId))
    .leftJoin(taskCandidate, eq(task.id, taskCandidate.taskId))
    .where(
      and(
        eq(task.boardId, actor.boardId),
        eq(task.duplicateOf, id),
        projectId ? eq(task.projectId, projectId) : undefined,
        visible,
      ),
    )
    .orderBy(asc(task.createdAt), asc(task.id));
}

export function duplicateGroupQueries(
  db: TaskDatabase,
  actor: Actor,
  id: string,
  representativeId: string | null,
  projectId?: string,
) {
  if (!actor.userId) forbidden();
  return {
    representative: representativeId ? lookup(db, actor, representativeId, projectId) : undefined,
    members: membersQuery(db, actor, id, projectId),
  };
}

export async function duplicateGroup(db: TaskDatabase, actor: Actor, id: string) {
  if (!actor.userId) forbidden();
  const [[current], members] = await db.batch([lookup(db, actor, id), membersQuery(db, actor, id)]);
  if (!current) missing();
  const [representative] = current.duplicateOf
    ? await lookup(db, actor, current.duplicateOf)
    : [];
  return {
    version: current.version,
    representativeId: current.duplicateOf,
    representative: representative ?? null,
    members,
  };
}

export async function saveDuplicate(db: TaskDatabase, actor: Actor, id: string, input: Input) {
  if (!actor.userId) forbidden();
  fields(input, "representativeId", "version");
  const version = input.version;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0)
    bad("最新のまとめを確認してください。");
  const target = input.representativeId === null ? null : value(input.representativeId, 128);
  if (target === id) bad("同じタスクを代表にはできません。");
  const [current, targetRow] = target
    ? await db.batch([lookup(db, actor, id), lookup(db, actor, target)]).then(([a, b]) => [a[0], b[0]])
    : [(await lookup(db, actor, id))[0], undefined];
  if (!current) missing();
  if (current.version !== version) conflict();
  if (target && !targetRow) missing();
  // The version predicate and the trigger are checked in one write. Linking
  // cannot race with an undo, moving another root, or linking another member.
  try {
    const [saved] = await db
      .update(task)
      .set({ duplicateOf: target, duplicateVersion: sql`${task.duplicateVersion} + 1` })
      .where(and(eq(task.id, id), eq(task.boardId, actor.boardId), eq(task.duplicateVersion, version)))
      .returning({ id: task.id });
    if (!saved) conflict();
  } catch (error) {
    if (!(error instanceof TaskError) && taskErrorStatus(error) === 409)
      throw new TaskError(409, "別のまとめに入っているタスクを代表にはできません。代表タスクを移す場合は、先にまとめを解除してください。");
    throw error;
  }
  return duplicateGroup(db, actor, id);
}
