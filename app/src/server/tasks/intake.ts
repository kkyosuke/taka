import { and, asc, eq, exists, gt, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, project } from "../db/schema/board.ts";
import { task, taskState } from "../db/schema/task.ts";
import type { Actor } from "./identity.ts";
import { detail } from "./service.ts";
import { bad, conflict, fields, forbidden, missing, value, type Input } from "./validation.ts";

function triager(db: TaskDatabase, actor: Actor) {
  if (!actor.agentId) forbidden();
  return db.select({ id: agent.id }).from(agent).where(and(
    eq(agent.id, actor.agentId), eq(agent.boardId, actor.boardId),
    eq(agent.routeIntake, true), isNull(agent.disabledAt), isNull(agent.sourceAgentId),
  ));
}

function unassignedIntake(boardId: string) {
  return and(
    eq(task.boardId, boardId), eq(task.intake, true), isNotNull(task.requestUpdatedAt),
    or(isNull(task.hayateUntil), sql`${task.hayateUntil} <= ${Date.now()}`),
    isNull(task.assignedAgentId), isNull(task.cancelledAt),
    sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,
  );
}

export async function listIntake(db: TaskDatabase, actor: Actor, after?: string) {
  const permission = triager(db, actor);
  const candidatesQuery = db.select({ id: agent.id, name: agent.name }).from(agent)
    .where(and(eq(agent.boardId, actor.boardId), isNull(agent.disabledAt), isNull(agent.sourceAgentId),
      ne(agent.id, actor.agentId!), exists(permission)))
    .orderBy(asc(agent.name), asc(agent.id));
  const projectsQuery = db.select({ id: project.id, name: project.name }).from(project)
    .where(and(eq(project.boardId, actor.boardId), isNull(project.archivedAt), exists(permission)))
    .orderBy(asc(project.name), asc(project.id));
  const rowsQuery = (previous?: { id: string; createdAt: Date }) => db.select({
    id: task.id,
    title: task.title,
    description: task.description,
    projectId: task.projectId,
    quickProjectOpen: sql<boolean>`(${task.quickRequest} = 1 AND ${task.quickProjectLocked} = 0 AND ${task.projectId} IS NULL)`.mapWith(Boolean).as("quick_project_open"),
    dependencyIds: task.dependencyIds,
    priority: task.priority,
    dueOn: task.dueOn,
    assignmentVersion: task.assignmentVersion,
    requestVersion: sql<number>`${task.requestUpdatedAt}`.as("request_version"),
  }).from(task).where(and(
    unassignedIntake(actor.boardId), exists(permission),
    previous ? or(gt(task.createdAt, previous.createdAt), and(eq(task.createdAt, previous.createdAt), gt(task.id, previous.id))) : undefined,
  )).orderBy(asc(task.createdAt), asc(task.id)).limit(31);

  if (!after) {
    const [allowed, rows, candidates, projects] = await db.batch([
      permission,
      rowsQuery(),
      candidatesQuery,
      projectsQuery,
    ]);
    if (!allowed.length) forbidden();
    return { requests: rows.slice(0, 30), candidates, projects, nextCursor: rows.length > 30 ? rows[29].id : null };
  }

  const [allowed, cursor] = await db.batch([
    permission,
    db.select({ id: task.id, createdAt: task.createdAt }).from(task)
      .where(and(eq(task.boardId, actor.boardId), eq(task.intake, true), eq(task.id, after))),
  ]);
  if (!allowed.length) forbidden();
  if (!cursor.length) missing();
  const [rows, candidates, projects] = await db.batch([
    rowsQuery(cursor[0]),
    candidatesQuery,
    projectsQuery,
  ]);
  return { requests: rows.slice(0, 30), candidates, projects, nextCursor: rows.length > 30 ? rows[29].id : null };
}

export async function routeIntake(db: TaskDatabase, actor: Actor, id: string, input: Input) {
  const permission = triager(db, actor);
  if (!(await permission).length) forbidden();
  fields(input, "agentId", "reason", "assignmentVersion", "requestVersion", "projectId", "projectEvidenceTaskId", "projectConfidence");
  const target = input.agentId === undefined ? undefined : value(input.agentId, 128);
  const projectId = input.projectId === undefined ? undefined : value(input.projectId, 128);
  const evidenceId = input.projectEvidenceTaskId === undefined ? undefined : value(input.projectEvidenceTaskId, 128);
  if ((!target && !projectId) ||
      (projectId && (!evidenceId || input.projectConfidence !== "high")) ||
      (!projectId && (evidenceId || input.projectConfidence !== undefined)))
    bad("プロジェクトを指定する場合は、関連する完了タスクと高い確信が必要です。");
  const reason = value(input.reason, 1000);
  const { assignmentVersion, requestVersion } = input;
  if (typeof assignmentVersion !== "number" || !Number.isSafeInteger(assignmentVersion) || assignmentVersion < 0 ||
      typeof requestVersion !== "number" || !Number.isSafeInteger(requestVersion) || requestVersion < 0 || requestVersion >= 8640000000000000 ||
      target === actor.agentId) bad();
  const eligible = target ? db.select({ id: agent.id }).from(agent).where(and(
    eq(agent.id, target), eq(agent.boardId, actor.boardId), isNull(agent.disabledAt), isNull(agent.sourceAgentId),
  )) : undefined;
  const targetProject = projectId ? db.select({ id: project.id }).from(project).where(and(
    eq(project.id, projectId), eq(project.boardId, actor.boardId), isNull(project.archivedAt),
  )) : undefined;
  const evidenceTask = alias(task, "quick_evidence");
  const evidence = projectId && evidenceId
    ? db.select({ id: evidenceTask.id }).from(evidenceTask)
      .innerJoin(taskState, eq(taskState.taskId, evidenceTask.id))
      .where(and(
        eq(evidenceTask.id, evidenceId),
        eq(evidenceTask.boardId, actor.boardId),
        eq(evidenceTask.projectId, projectId),
        or(
          eq(taskState.status, "completed"),
          and(isNull(evidenceTask.cancelledAt), isNotNull(evidenceTask.ownerCompletedAt)),
        ),
      ))
    : undefined;
  const localQuery = db.select({ id: task.id }).from(task)
    .where(and(eq(task.id, id), eq(task.boardId, actor.boardId)));
  // Scope probes never distinguish another board's IDs from nonexistent IDs.
  const checks = [
    ...(eligible ? [eligible] : []),
    ...(targetProject ? [targetProject] : []),
    ...(evidence ? [evidence] : []),
    localQuery,
  ];
  const checked = checks.length === 1
    ? [await checks[0]!]
    : await db.batch(checks as [typeof localQuery, ...typeof localQuery[]]);
  if (checked.some((rows) => !rows.length)) missing();
  const [saved] = await db.update(task).set({
    hayateUntil: null,
    ...(target ? { assignedAgentId: target, intakeRoutingReason: reason } : {}),
    ...(projectId ? {
      projectId, quickProjectLocked: true, quickProjectReason: reason,
      // Invalidate a stale owner's draft so it cannot unknowingly edit the new tag.
      requestUpdatedAt: new Date(Math.max(Date.now(), requestVersion + 1)),
    } : {}),
    assignmentVersion: sql`${task.assignmentVersion} + 1`,
  }).where(and(
    eq(task.id, id), unassignedIntake(actor.boardId),
    eq(task.assignmentVersion, assignmentVersion), eq(task.requestUpdatedAt, new Date(requestVersion)),
    exists(permission), eligible ? exists(eligible) : undefined,
    projectId ? and(eq(task.quickRequest, true), eq(task.quickProjectLocked, false),
      isNull(task.projectId), targetProject ? exists(targetProject) : undefined,
      evidence ? exists(evidence) : undefined) : undefined,
  )).returning({ id: task.id });
  if (!saved) conflict();
  return detail(db, actor, id);
}
