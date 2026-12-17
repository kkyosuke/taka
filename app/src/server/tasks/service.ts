import { listSchedules } from "../schedules/service.ts";
import { jstDate } from "../schedules/clock.ts";
import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  isNotNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { mcpGrant } from "../db/schema/oauth.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, agentCredential, project } from "../db/schema/board.ts";
import {
  task,
  taskState,
  taskEvent,
  taskCandidate,
} from "../db/schema/task.ts";
import type { Actor } from "./identity.ts";
import {
  artifact,
  bad,
  conflict,
  fields,
  forbidden,
  missing,
  value,
  TaskError,
  type Input,
} from "./validation.ts";

const statusNames = [
  "pending",
  "in_progress",
  "waiting_for_input",
  "completed",
] as const;

export async function listTasks(
  db: TaskDatabase,
  actor: Actor,
  params: URLSearchParams,
  id?: string,
) {
  const status = params.get("status");
  const assignee = params.get("agentId");
  const tag = params.get("projectId");
  const search = params.get("q")?.trim();
  const claimable = params.get("claimable_only");
  if (status && !statusNames.some((s) => s === status)) bad();
  if (claimable !== null && claimable !== "true" && claimable !== "false")
    bad();
  const eligible = and(
    sql`${taskCandidate.taskId} IS NOT NULL`,
    or(isNull(task.scheduledAt), lte(task.scheduledAt, new Date())),
  );
  return db
    .select({
      id: task.id,
      title: task.title,
      description: task.description,
      createdAt: task.createdAt,
      createdBy: task.createdBy,
      requestUpdatedAt: task.requestUpdatedAt,
      scheduleId: task.scheduleId,
      scheduledAt: task.scheduledAt,
      projectId: task.projectId,
      projectName: project.name,
      status: taskState.status,
      version: taskState.version,
      updatedAt: taskState.updatedAt,
      agentId: taskState.assigneeId,
      agentName: agent.name,
      latestKind: taskState.latestKind,
      latestEventId: taskState.latestEventId,
      message: taskEvent.body,
      artifactUrl: taskEvent.artifactUrl,
    })
    .from(task)
    .innerJoin(taskState, eq(task.id, taskState.taskId))
    .leftJoin(taskCandidate, eq(taskCandidate.taskId, task.id))
    .leftJoin(taskEvent, eq(taskEvent.id, taskState.latestEventId))
    .leftJoin(agent, eq(agent.id, taskState.assigneeId))
    .leftJoin(project, eq(project.id, task.projectId))
    .where(
      and(
        eq(task.boardId, actor.boardId),
        id ? eq(task.id, id) : undefined,
        // Hide withdrawn pending occurrences without hiding started work or upcoming slots.
        or(
          ne(taskState.status, "pending"),
          sql`${taskCandidate.taskId} IS NOT NULL`,
        ),
        claimable === "true" ? eligible : undefined,
        status
          ? eq(taskState.status, status as (typeof statusNames)[number])
          : undefined,
        assignee ? eq(taskState.assigneeId, assignee) : undefined,
        tag ? eq(task.projectId, tag) : undefined,
        search
          ? sql`instr(lower(${task.title} || ' ' || ${task.description} || ' ' || coalesce(${taskEvent.body},'')),lower(${search})) > 0`
          : undefined,
      ),
    )
    .orderBy(desc(taskState.updatedAt), asc(task.id));
}

export async function detail(db: TaskDatabase, actor: Actor, id: string) {
  const [item] = await listTasks(db, actor, new URLSearchParams(), id);
  if (!item) missing();
  // A concurrent event belongs to the next version, not this snapshot.
  const events = await db
    .select()
    .from(taskEvent)
    .where(and(eq(taskEvent.taskId, id), lte(taskEvent.sequence, item.version)))
    .orderBy(asc(taskEvent.sequence));
  return { ...item, events };
}

export function listProjects(db: TaskDatabase, { boardId }: Actor) {
  return db
    .select({ id: project.id, name: project.name, color: project.color })
    .from(project)
    .where(and(eq(project.boardId, boardId), isNull(project.archivedAt)))
    .orderBy(asc(project.createdAt));
}

export async function boardSnapshot(db: TaskDatabase, actor: Actor) {
  if (!actor.userId) forbidden();
  const { boardId } = actor;
  const question = alias(taskEvent, "question");
  const tasks = await listTasks(db, actor, new URLSearchParams());
  const agents = await db
    .select({
      id: agent.id,
      name: agent.name,
      oauthName: mcpGrant.clientName,
      oauthExpiresAt: mcpGrant.expiresAt,
      oauthUsedAt: mcpGrant.lastUsedAt,
      lastUsedAt: agentCredential.lastUsedAt,
      expiresAt: agentCredential.expiresAt,
      revokedAt: agentCredential.revokedAt,
    })
    .from(agent)
    .leftJoin(
      mcpGrant,
      and(
        eq(mcpGrant.agentId, agent.id),
        isNotNull(mcpGrant.accessHash),
      ),
    )
    .leftJoin(agentCredential, eq(agentCredential.id, agent.id))
    .where(and(eq(agent.boardId, boardId), isNull(agent.disabledAt)))
    .orderBy(asc(agent.createdAt), asc(agent.id));
  const projects = await listProjects(db, actor);
  const replies = await db
    .select({
      taskId: taskEvent.taskId,
      question: question.body,
      askedAt: question.occurredAt,
      body: taskEvent.body,
      sequence: taskEvent.sequence,
    })
    .from(taskEvent)
    .innerJoin(task, eq(task.id, taskEvent.taskId))
    .innerJoin(question, eq(question.id, taskEvent.questionId))
    .where(and(eq(task.boardId, boardId), eq(taskEvent.kind, "reply")))
    .orderBy(desc(taskEvent.occurredAt));
  const reports = await db
    .select({
      taskId: taskEvent.taskId,
      at: taskEvent.occurredAt,
      body: taskEvent.body,
      sequence: taskEvent.sequence,
    })
    .from(taskState)
    .innerJoin(taskEvent, eq(taskEvent.taskId, taskState.taskId))
    .where(
      and(
        eq(taskState.boardId, boardId),
        eq(taskState.latestKind, "question"),
        inArray(taskEvent.kind, ["progress", "resume"]),
        sql`${taskEvent.sequence} >= ${taskState.version} - 2`,
      ),
    )
    .orderBy(asc(taskEvent.sequence));
  const now = new Date();
  const schedules = await listSchedules(db, actor, undefined, now);
  return {
    tasks,
    agents,
    projects,
    replies,
    reports,
    schedules,
    today: jstDate(now),
  };
}

export async function writeTask(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  id?: string,
) {
  if (!actor.agentId) forbidden();
  fields(input, "title", "description", "projectId");
  const attrs = await taskFields(db, actor, input, !!id);
  if (!id) {
    const taskId = randomUUID();
    await db.insert(task).values({
      id: taskId,
      boardId: actor.boardId,
      createdBy: actor.agentId,
      createdAt: new Date(),
      title: attrs.title!,
      description: attrs.description!,
      projectId: attrs.projectId,
    });
    return detail(db, actor, taskId);
  }
  if (!Object.keys(attrs).length) bad();
  const [current] = await listTasks(db, actor, new URLSearchParams(), id);
  if (!current) missing();
  if ((current.agentId ?? current.createdBy) !== actor.agentId) forbidden();
  if (current.status === "completed") conflict();
  const [updated] = await db
    .update(task)
    .set(attrs)
    .where(
      and(
        eq(task.boardId, actor.boardId),
        eq(task.id, id),
        sql`(SELECT version FROM task_state WHERE task_id = ${task.id}) = ${current.version}`,
      ),
    )
    .returning({ id: task.id });
  if (!updated) conflict();
  return detail(db, actor, id);
}

const actions = {
  claim: "claim",
  progress: "progress",
  questions: "question",
  replies: "reply",
  resume: "resume",
  complete: "complete",
} as const;
export async function recordEvent(
  db: TaskDatabase,
  actor: Actor,
  id: string,
  action: string,
  input: Input,
) {
  if (!Object.hasOwn(actions, action)) missing();
  const kind = actions[action as keyof typeof actions];
  if ((kind === "reply") !== Boolean(actor.userId)) forbidden();
  fields(
    input,
    "version",
    ...(kind === "claim" ? [] : ["message"]),
    ...(kind === "reply" ? ["questionId"] : []),
    ...(kind === "complete" ? ["artifactUrl"] : []),
  );
  const [current] = await listTasks(db, actor, new URLSearchParams(), id);
  if (!current) missing();
  if (kind !== "claim" && actor.agentId && current.agentId !== actor.agentId)
    forbidden();
  const version = kind === "claim" ? (input.version ?? 0) : input.version;
  if (!Number.isSafeInteger(version)) bad("version を指定してください。");
  if (version !== current.version) conflict();
  await db.insert(taskEvent).values({
    id: randomUUID(),
    taskId: id,
    sequence: current.version + 1,
    kind,
    occurredAt: new Date(),
    agentId: actor.agentId,
    userId: actor.userId,
    questionId: kind === "reply" ? value(input.questionId, 128) : null,
    body: kind === "claim" ? null : value(input.message, 5000),
    artifactUrl: artifact(input.artifactUrl),
  });
  return detail(db, actor, id);
}

async function taskFields(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  partial: boolean,
) {
  const attrs: Partial<typeof task.$inferInsert> = {};
  if ("title" in input || !partial) attrs.title = value(input.title, 160);
  if ("description" in input || !partial)
    attrs.description = value(input.description ?? "", 10000, true);
  if ("projectId" in input) {
    const tag = input.projectId === null ? null : value(input.projectId, 128);
    if (tag) {
      const [found] = await db
        .select({ id: project.id })
        .from(project)
        .where(
          and(
            eq(project.boardId, actor.boardId),
            eq(project.id, tag),
            isNull(project.archivedAt),
          ),
        );
      if (!found) missing();
    }
    attrs.projectId = tag;
  }
  return attrs;
}

// Browser requests use their own idempotency key. Only the board owner can
// revise them, and only before the first event fixes the assignee.
export async function saveRequest(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  id?: string,
) {
  if (!actor.userId) forbidden();
  const { boardId } = actor;
  fields(
    input,
    "title",
    "description",
    "projectId",
    id ? "requestVersion" : "requestId",
  );
  const attrs = await taskFields(db, actor, input, !!id);
  if (!id) {
    const requestId = value(input.requestId, 36);
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        requestId,
      )
    )
      bad();
    const now = new Date();
    const [created] = await db
      .insert(task)
      .values({
        id: randomUUID(),
        boardId,
        requestId,
        requestUpdatedAt: now,
        createdAt: now,
        title: attrs.title!,
        description: attrs.description!,
        projectId: attrs.projectId,
      })
      .onConflictDoNothing({ target: [task.boardId, task.requestId] })
      .returning({ id: task.id });
    if (created) return detail(db, actor, created.id);
    const [saved] = await db
      .select()
      .from(task)
      .where(and(eq(task.boardId, boardId), eq(task.requestId, requestId)));
    if (
      !saved ||
      saved.title !== attrs.title ||
      saved.description !== attrs.description ||
      saved.projectId !== (attrs.projectId ?? null)
    )
      throw new TaskError(
        409,
        "この依頼はすでに登録されています。タスク一覧で内容を確認してください。",
      );
    return detail(db, actor, saved.id);
  }
  const version = input.requestVersion;
  if (
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 0 ||
    version >= 8640000000000000 ||
    !Object.keys(attrs).length
  )
    bad();
  const [updated] = await db
    .update(task)
    .set({
      ...attrs,
      requestUpdatedAt: new Date(Math.max(Date.now(), version + 1)),
    })
    .where(
      and(
        eq(task.boardId, boardId),
        eq(task.id, id),
        eq(task.requestUpdatedAt, new Date(version)),
        sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,
      ),
    )
    .returning({ id: task.id });
  if (!updated) {
    const [current] = await listTasks(db, actor, new URLSearchParams(), id);
    if (!current) missing();
    if (!current.requestUpdatedAt) forbidden();
    throw new TaskError(
      409,
      current.agentId
        ? "AI がすでに着手したため、編集できません。"
        : "ほかの画面で依頼が更新されました。最新の内容を確認してください。",
    );
  }
  return detail(db, actor, id);
}
