import { priorities } from "@taka/mcp/task-values";
import { and, eq, isNull, sql } from "drizzle-orm";
import { canEditProjectTasks } from "../../shared/sharing.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { task } from "../db/schema/task.ts";
import { projectAccessExistsSql, resolveTaskAccess } from "./access.ts";
import type { Actor } from "./identity.ts";
import { assignTask, controlTask, loadAccessibleTask, saveRequest } from "./service.ts";
import { updateTaskTags } from "./tags.ts";
import {
  bad,
  fields,
  forbidden,
  missing,
  TaskError,
  taskErrorStatus,
  value,
  type Input,
} from "./validation.ts";

type Priority = (typeof priorities)[number];

export const MAX_BULK_TASK_IDS = 50;
export const bulkTaskActions = ["priority", "assign", "tags", "project", "cancel"] as const;
export type BulkTaskAction = (typeof bulkTaskActions)[number];

const tagModes = ["add", "remove", "replace"] as const;
type TagMode = (typeof tagModes)[number];

export interface BulkTaskItemResult {
  id: string;
  ok: boolean;
  status?: number;
  error?: string;
}

export interface BulkTaskResult {
  action: BulkTaskAction;
  total: number;
  succeeded: number;
  failed: number;
  results: BulkTaskItemResult[];
}

function parseTaskIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_BULK_TASK_IDS) {
    bad(`一括操作の対象は 1〜${MAX_BULK_TASK_IDS} 件で指定してください。`);
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const id = value(item, 128);
    if (seen.has(id)) bad("同じタスクが重複して指定されています。");
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function parseTagIds(raw: unknown, allowEmpty: boolean): string[] {
  if (!Array.isArray(raw) || raw.length > 10 || (!allowEmpty && raw.length === 0)) {
    bad(allowEmpty ? "タグは 10 件以内で指定してください。" : "対象タグを 1〜10 件で指定してください。");
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const id = value(item, 128);
    if (seen.has(id)) bad("同じタグが重複して指定されています。");
    seen.add(id);
    out.push(id);
  }
  return out;
}

function rejectDisallowedKeys(input: Input, allowed: readonly string[]) {
  const allowSet = new Set(allowed);
  for (const key of Object.keys(input)) {
    if (!allowSet.has(key)) bad();
  }
}

async function applyPriority(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  priority: Priority,
) {
  const access = await resolveTaskAccess(db, actor, taskId);
  if (!access) missing();
  if (!canEditProjectTasks(access.role)) forbidden();
  const shared = access.boardId !== actor.boardId;
  const sharedProjectId = shared ? access.projectId! : undefined;
  const [saved] = await db
    .update(task)
    .set({ priority })
    .where(
      and(
        eq(task.id, taskId),
        eq(task.boardId, access.boardId),
        shared ? eq(task.projectId, sharedProjectId!) : undefined,
        shared
          ? projectAccessExistsSql(actor.userId!, access.boardId, sharedProjectId!, "edit")
          : undefined,
        isNull(task.cancelledAt),
        isNull(task.ownerCompletedAt),
        sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id} AND kind = 'complete')`,
      ),
    )
    .returning({ id: task.id });
  if (!saved) {
    if (shared) {
      const fresh = await resolveTaskAccess(db, actor, taskId);
      if (!fresh) missing();
      if (!canEditProjectTasks(fresh.role)) forbidden();
    }
    throw new TaskError(409, "完了または中止済みのタスクの優先度は変更できません。");
  }
}

async function applyAssign(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  assignSpec: {
    agentId?: string | null;
    assignedToOwner?: boolean;
    assignedUserId?: string | null;
  },
) {
  const access = await resolveTaskAccess(db, actor, taskId);
  if (!access) missing();
  if (!canEditProjectTasks(access.role)) forbidden();
  const current = await loadAccessibleTask(db, actor, taskId, access);
  if (!current) missing();
  const shared = access.boardId !== actor.boardId;
  const payload: Input = {
    assignmentVersion: current.assignmentVersion,
  };
  if (assignSpec.assignedUserId !== undefined) {
    payload.assignedUserId = assignSpec.assignedUserId;
  } else if (assignSpec.assignedToOwner === true) {
    if (shared) {
      payload.assignedUserId = actor.userId!;
    } else {
      payload.assignedToOwner = true;
    }
  } else if (assignSpec.agentId !== undefined) {
    payload.agentId = assignSpec.agentId;
  } else if (assignSpec.assignedToOwner === false) {
    payload.agentId = null;
  }
  await assignTask(db, actor, taskId, payload);
}

async function applyTags(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  mode: TagMode,
  tagIds: string[],
) {
  const access = await resolveTaskAccess(db, actor, taskId);
  if (!access) missing();
  if (!canEditProjectTasks(access.role)) forbidden();
  if (!access.projectId) {
    bad("プロジェクトが設定されていないタスクにはタグを設定できません。");
  }
  const current = await loadAccessibleTask(db, actor, taskId, access);
  if (!current) missing();
  const currentIds = (current.tags ?? []).map((t) => t.id);
  let nextIds: string[];
  if (mode === "replace") {
    nextIds = tagIds;
  } else if (mode === "add") {
    nextIds = [...new Set([...currentIds, ...tagIds])];
    if (nextIds.length > 10) bad("タグは 10 件まで設定できます。");
  } else {
    const removeSet = new Set(tagIds);
    nextIds = currentIds.filter((id) => !removeSet.has(id));
  }
  await updateTaskTags(db, actor, taskId, {
    tagIds: nextIds,
    tagRevision: current.tagRevision,
  });
}

async function applyProject(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  projectId: string | null,
) {
  const access = await resolveTaskAccess(db, actor, taskId);
  if (!access) missing();
  if (!canEditProjectTasks(access.role)) forbidden();
  const [raw] = await db
    .select({ requestUpdatedAt: task.requestUpdatedAt, createdAt: task.createdAt })
    .from(task)
    .where(and(eq(task.id, taskId), eq(task.boardId, access.boardId)))
    .limit(1);
  if (!raw) missing();
  await saveRequest(
    db,
    actor,
    {
      projectId,
      requestVersion: (raw.requestUpdatedAt ?? raw.createdAt).getTime(),
    },
    taskId,
  );
}

async function applyCancel(db: TaskDatabase, actor: Actor, taskId: string) {
  const access = await resolveTaskAccess(db, actor, taskId);
  if (!access) missing();
  if (!canEditProjectTasks(access.role)) forbidden();
  const current = await loadAccessibleTask(db, actor, taskId, access);
  if (!current) missing();
  await controlTask(db, actor, taskId, "cancel", { version: current.version });
}

export async function bulkUpdateTasks(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
): Promise<BulkTaskResult> {
  if (!actor.userId) forbidden();
  fields(
    input,
    "action",
    "taskIds",
    "priority",
    "agentId",
    "assignedToOwner",
    "assignedUserId",
    "projectId",
    "tagIds",
    "tagMode",
  );
  const rawAction = input.action;
  if (
    typeof rawAction !== "string" ||
    !(bulkTaskActions as readonly string[]).includes(rawAction)
  ) {
    bad("一括操作の種類を確認してください。");
  }
  const action = rawAction as BulkTaskAction;
  const taskIds = parseTaskIds(input.taskIds);

  let priorityValue: Priority | undefined;
  let assignSpec:
    | { agentId?: string | null; assignedToOwner?: boolean; assignedUserId?: string | null }
    | undefined;
  let tagModeValue: TagMode | undefined;
  let tagIdsValue: string[] | undefined;
  let projectIdValue: string | null | undefined;

  if (action === "priority") {
    rejectDisallowedKeys(input, ["action", "taskIds", "priority"]);
    if (
      typeof input.priority !== "string" ||
      !(priorities as readonly string[]).includes(input.priority)
    ) {
      bad("優先度を確認してください。");
    }
    priorityValue = input.priority as Priority;
  } else if (action === "assign") {
    rejectDisallowedKeys(input, [
      "action",
      "taskIds",
      "agentId",
      "assignedToOwner",
      "assignedUserId",
    ]);
    const hasAgent = "agentId" in input;
    const hasOwner = "assignedToOwner" in input;
    const hasUser = "assignedUserId" in input;
    if (!hasAgent && !hasOwner && !hasUser) {
      bad("変更先の担当を指定してください。");
    }
    if (hasOwner && typeof input.assignedToOwner !== "boolean") {
      bad("担当の指定を確認してください。");
    }
    if (
      hasUser &&
      input.assignedUserId !== null &&
      typeof input.assignedUserId !== "string"
    ) {
      bad("担当メンバーの指定を確認してください。");
    }
    if (hasAgent && input.agentId !== null && typeof input.agentId !== "string") {
      bad("担当 AI の指定を確認してください。");
    }
    const requestedUserId =
      hasUser && input.assignedUserId !== null ? value(input.assignedUserId, 128) : null;
    const toHuman = input.assignedToOwner === true || requestedUserId !== null;
    if (input.assignedToOwner === false && requestedUserId !== null) {
      bad("担当メンバーと担当解除は同時に指定できません。");
    }
    if (toHuman && hasAgent && input.agentId !== null) {
      bad("担当 AI と人担当は同時に指定できません。");
    }
    const agentId =
      hasAgent ? (input.agentId === null ? null : value(input.agentId, 128)) : undefined;
    assignSpec = {
      ...(hasAgent ? { agentId } : {}),
      ...(hasOwner ? { assignedToOwner: input.assignedToOwner as boolean } : {}),
      ...(requestedUserId !== null ? { assignedUserId: requestedUserId } : {}),
    };
  } else if (action === "tags") {
    rejectDisallowedKeys(input, ["action", "taskIds", "tagIds", "tagMode"]);
    if (
      typeof input.tagMode !== "string" ||
      !(tagModes as readonly string[]).includes(input.tagMode)
    ) {
      bad("タグの操作方法を確認してください。");
    }
    tagModeValue = input.tagMode as TagMode;
    tagIdsValue = parseTagIds(input.tagIds, tagModeValue === "replace");
  } else if (action === "project") {
    rejectDisallowedKeys(input, ["action", "taskIds", "projectId"]);
    if (!("projectId" in input)) bad("移動先のプロジェクトを指定してください。");
    projectIdValue =
      input.projectId === null ? null : value(input.projectId, 128);
  } else {
    rejectDisallowedKeys(input, ["action", "taskIds"]);
  }

  const results: BulkTaskItemResult[] = [];
  let succeeded = 0;
  let failed = 0;

  for (const taskId of taskIds) {
    try {
      if (action === "priority") {
        await applyPriority(db, actor, taskId, priorityValue!);
      } else if (action === "assign") {
        await applyAssign(db, actor, taskId, assignSpec!);
      } else if (action === "tags") {
        await applyTags(db, actor, taskId, tagModeValue!, tagIdsValue!);
      } else if (action === "project") {
        await applyProject(db, actor, taskId, projectIdValue!);
      } else {
        await applyCancel(db, actor, taskId);
      }
      succeeded += 1;
      results.push({ id: taskId, ok: true });
    } catch (error) {
      failed += 1;
      if (error instanceof TaskError) {
        results.push({
          id: taskId,
          ok: false,
          status: error.status,
          error: error.message,
        });
      } else {
        const status = taskErrorStatus(error);
        results.push({
          id: taskId,
          ok: false,
          status: status ?? 500,
          error:
            status === 409
              ? "操作が競合したか、現在の状態では実行できません。"
              : status === 400
                ? "指定された条件では変更できません。"
                : "このタスクは一括操作できませんでした。",
        });
      }
    }
  }

  return {
    action,
    total: taskIds.length,
    succeeded,
    failed,
    results,
  };
}
