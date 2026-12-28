import { and, asc, desc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import {
  MAX_DUPLICATE_SUGGESTIONS,
  MIN_DUPLICATE_QUERY_LENGTH,
  normalizeDuplicateText,
  rankDuplicateCandidates,
} from "../../shared/duplicate-suggest.ts";
import { canEditProjectTasks } from "../../shared/sharing.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { task, taskCandidate, taskState } from "../db/schema/task.ts";
import { taskNumber } from "../db/schema/task-number.ts";
import { projectAccessExistsSql, resolveProjectAccess, resolveTaskAccess } from "./access.ts";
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

export async function duplicateGroup(db: TaskDatabase, actor: Actor, id: string, projectId?: string) {
  if (!actor.userId) forbidden();
  const [[current], members] = await db.batch([lookup(db, actor, id, projectId), membersQuery(db, actor, id, projectId)]);
  if (!current) missing();
  const [representative] = current.duplicateOf
    ? await lookup(db, actor, current.duplicateOf, projectId)
    : [];
  return {
    version: current.version,
    representativeId: representative ? representative.id : projectId ? null : current.duplicateOf,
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
  const taskAccess = await resolveTaskAccess(db, actor, id);
  if (!taskAccess) missing();
  if (!canEditProjectTasks(taskAccess.role)) forbidden();
  const shared = taskAccess.boardId !== actor.boardId;
  const effectiveActor: Actor = shared ? { boardId: taskAccess.boardId, userId: actor.userId } : actor;
  const projectScope = shared ? taskAccess.projectId! : undefined;
  const [current, targetRow] = target
    ? await db
        .batch([lookup(db, effectiveActor, id, projectScope), lookup(db, effectiveActor, target, projectScope)])
        .then(([a, b]) => [a[0], b[0]])
    : [(await lookup(db, effectiveActor, id, projectScope))[0], undefined];
  if (!current) missing();
  if (current.version !== version) conflict();
  if (target && !targetRow) missing();
  // The version predicate and the trigger are checked in one write. Linking
  // cannot race with an undo, moving another root, or linking another member.
  const idVisible = sql`EXISTS (
    SELECT 1 FROM task_state ts
    LEFT JOIN task_candidate tc ON tc.task_id = ts.task_id
    WHERE ts.task_id = ${task.id}
      AND (ts.status <> 'pending' OR ${task.ownerCompletedAt} IS NOT NULL OR tc.task_id IS NOT NULL)
  )`;
  const targetValid = target
    ? sql`EXISTS (
        SELECT 1 FROM task tgt
        JOIN task_state tts ON tts.task_id = tgt.id
        LEFT JOIN task_candidate ttc ON ttc.task_id = tgt.id
        WHERE tgt.id = ${target}
          AND tgt.board_id = ${effectiveActor.boardId}
          AND (tts.status <> 'pending' OR tgt.owner_completed_at IS NOT NULL OR ttc.task_id IS NOT NULL)
      )`
    : undefined;
  try {
    const [saved] = await db
      .update(task)
      .set({ duplicateOf: target, duplicateVersion: sql`${task.duplicateVersion} + 1` })
      .where(
        and(
          eq(task.id, id),
          eq(task.boardId, effectiveActor.boardId),
          eq(task.duplicateVersion, version),
          shared ? eq(task.projectId, projectScope!) : undefined,
          shared && target
            ? sql`EXISTS (SELECT 1 FROM task r WHERE r.id = ${target} AND r.board_id = ${effectiveActor.boardId} AND r.project_id = ${projectScope!})`
            : undefined,
          shared ? projectAccessExistsSql(actor.userId, taskAccess.boardId, projectScope!, "edit") : undefined,
          idVisible,
          targetValid,
        ),
      )
      .returning({ id: task.id });
    if (!saved) {
      if (shared) {
        const fresh = await resolveTaskAccess(db, actor, id);
        if (!fresh) missing();
        if (!canEditProjectTasks(fresh.role)) forbidden();
      }
      conflict();
    }
  } catch (error) {
    if (!(error instanceof TaskError) && taskErrorStatus(error) === 409)
      throw new TaskError(409, "別のまとめに入っているタスクを代表にはできません。代表タスクを移す場合は、先にまとめを解除してください。");
    throw error;
  }
  return duplicateGroup(db, effectiveActor, id, projectScope);
}

const MAX_DUPLICATE_SCAN_ROWS = 250;

export async function suggestDuplicates(db: TaskDatabase, actor: Actor, input: Input) {
  if (!actor.userId) forbidden();
  fields(input, "title", "description", "projectId", "excludeTaskId", "onlyRepresentatives");
  const rawTitle = input.title === undefined || input.title === null ? "" : input.title;
  const rawDescription =
    input.description === undefined || input.description === null ? "" : input.description;
  if (typeof rawTitle !== "string" || rawTitle.length > 160) {
    bad("タイトルを確認してください。");
  }
  if (typeof rawDescription !== "string" || rawDescription.length > 10000) {
    bad("作業内容を確認してください。");
  }
  if (
    "onlyRepresentatives" in input &&
    typeof input.onlyRepresentatives !== "boolean"
  ) {
    bad();
  }
  const onlyRepresentatives = input.onlyRepresentatives === true;
  const projectId =
    input.projectId === undefined || input.projectId === null
      ? null
      : value(input.projectId, 128);
  const excludeTaskId =
    input.excludeTaskId === undefined || input.excludeTaskId === null
      ? null
      : value(input.excludeTaskId, 128);

  let targetBoardId = actor.boardId;
  let scopedProjectId: string | undefined;

  if (excludeTaskId) {
    const taskAccess = await resolveTaskAccess(db, actor, excludeTaskId);
    if (!taskAccess) missing();
    if (taskAccess.boardId !== actor.boardId) {
      targetBoardId = taskAccess.boardId;
      scopedProjectId = taskAccess.projectId!;
    }
  }

  if (projectId) {
    const projectAccess = await resolveProjectAccess(db, actor, projectId);
    if (!projectAccess) missing();
    if (excludeTaskId && targetBoardId !== projectAccess.boardId) {
      forbidden();
    }
    if (scopedProjectId && scopedProjectId !== projectAccess.projectId) {
      forbidden();
    }
    if (projectAccess.boardId !== actor.boardId) {
      targetBoardId = projectAccess.boardId;
      scopedProjectId = projectAccess.projectId;
    }
  }

  const compact = normalizeDuplicateText(`${rawTitle} ${rawDescription}`).replace(/\s+/g, "");
  if (compact.length < MIN_DUPLICATE_QUERY_LENGTH) {
    return { suggestions: [] };
  }

  const rows = await db
    .select({
      id: task.id,
      number: sql<number | null>`(SELECT ${taskNumber.number} FROM ${taskNumber} WHERE ${taskNumber.taskId} = ${task.id} AND ${taskNumber.boardId} = ${task.boardId})`.as("task_number"),
      title: task.title,
      description: task.description,
      projectId: task.projectId,
      duplicateOf: task.duplicateOf,
      status: summary.status,
      updatedAt: sql<number>`coalesce(${taskState.updatedAt}, ${task.createdAt})`.as("effective_updated_at"),
    })
    .from(task)
    .innerJoin(taskState, eq(task.id, taskState.taskId))
    .leftJoin(taskCandidate, eq(task.id, taskCandidate.taskId))
    .where(
      and(
        eq(task.boardId, targetBoardId),
        scopedProjectId ? eq(task.projectId, scopedProjectId) : undefined,
        excludeTaskId ? ne(task.id, excludeTaskId) : undefined,
        onlyRepresentatives ? isNull(task.duplicateOf) : undefined,
        visible,
      ),
    )
    .orderBy(desc(task.createdAt), asc(task.id))
    .limit(MAX_DUPLICATE_SCAN_ROWS);

  const ranked = rankDuplicateCandidates(
    {
      title: rawTitle,
      description: rawDescription,
      projectId: scopedProjectId ?? projectId,
    },
    rows,
    {
      excludeId: excludeTaskId,
      onlyRepresentatives,
      limit: MAX_DUPLICATE_SUGGESTIONS,
    },
  );

  return {
    suggestions: ranked.map(({ candidate, score, reason }) => ({
      id: candidate.id,
      number: candidate.number ?? null,
      title: candidate.title,
      status: candidate.status,
      projectId: candidate.projectId ?? null,
      score,
      reason,
    })),
  };
}
