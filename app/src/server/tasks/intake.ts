import { and, asc, eq, exists, gt, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { agent } from "../db/schema/board.ts";
import { task } from "../db/schema/task.ts";
import type { Actor } from "./identity.ts";
import { detail } from "./service.ts";
import { bad, conflict, fields, forbidden, missing, value, type Input } from "./validation.ts";

function triager(db: TaskDatabase, actor: Actor) {
  if (!actor.agentId) forbidden();
  return db.select({ id: agent.id }).from(agent).where(and(
    eq(agent.id, actor.agentId), eq(agent.boardId, actor.boardId),
    eq(agent.routeIntake, true), isNull(agent.disabledAt),
  ));
}

function unassignedIntake(boardId: string) {
  return and(
    eq(task.boardId, boardId), eq(task.intake, true), isNotNull(task.requestUpdatedAt),
    isNull(task.assignedAgentId), isNull(task.cancelledAt),
    sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,
  );
}

export async function listIntake(db: TaskDatabase, actor: Actor, after?: string) {
  const permission = triager(db, actor);
  if (!(await permission).length) forbidden();
  const cursor = after ? await db.select({ id: task.id, createdAt: task.createdAt }).from(task)
    .where(and(eq(task.boardId, actor.boardId), eq(task.intake, true), eq(task.id, after))) : [];
  if (after && !cursor.length) missing();
  const previous = cursor[0];
  const [rows, candidates] = await Promise.all([
    db.select({
      id: task.id,
      title: task.title,
      description: task.description,
      projectId: task.projectId,
      dependencyIds: task.dependencyIds,
      priority: task.priority,
      dueOn: task.dueOn,
      assignmentVersion: task.assignmentVersion,
      requestVersion: sql<number>`${task.requestUpdatedAt}`,
    }).from(task).where(and(
      unassignedIntake(actor.boardId), exists(permission),
      previous ? or(gt(task.createdAt, previous.createdAt), and(eq(task.createdAt, previous.createdAt), gt(task.id, previous.id))) : undefined,
    )).orderBy(asc(task.createdAt), asc(task.id)).limit(31),
    db.select({ id: agent.id, name: agent.name }).from(agent)
      .where(and(eq(agent.boardId, actor.boardId), isNull(agent.disabledAt),
        ne(agent.id, actor.agentId!), exists(permission)))
      .orderBy(asc(agent.name), asc(agent.id)),
  ]);
  return { requests: rows.slice(0, 30), candidates, nextCursor: rows.length > 30 ? rows[29].id : null };
}

export async function routeIntake(db: TaskDatabase, actor: Actor, id: string, input: Input) {
  const permission = triager(db, actor);
  if (!(await permission).length) forbidden();
  fields(input, "agentId", "reason", "assignmentVersion", "requestVersion");
  const target = value(input.agentId, 128);
  const reason = value(input.reason, 1000);
  const { assignmentVersion, requestVersion } = input;
  if (typeof assignmentVersion !== "number" || !Number.isSafeInteger(assignmentVersion) || assignmentVersion < 0 ||
      typeof requestVersion !== "number" || !Number.isSafeInteger(requestVersion) || requestVersion < 0 || requestVersion > 8640000000000000 ||
      target === actor.agentId) bad();
  const eligible = db.select({ id: agent.id }).from(agent).where(and(
    eq(agent.id, target), eq(agent.boardId, actor.boardId), isNull(agent.disabledAt),
  ));
  // Scope probes never distinguish another board's IDs from nonexistent IDs.
  if (!(await eligible).length) missing();
  const [local] = await db.select({ id: task.id }).from(task)
    .where(and(eq(task.id, id), eq(task.boardId, actor.boardId)));
  if (!local) missing();
  const [saved] = await db.update(task).set({
    assignedAgentId: target,
    assignmentVersion: sql`${task.assignmentVersion} + 1`,
    intakeRoutingReason: reason,
  }).where(and(
    eq(task.id, id), unassignedIntake(actor.boardId),
    eq(task.assignmentVersion, assignmentVersion), eq(task.requestUpdatedAt, new Date(requestVersion)),
    exists(permission), exists(eligible),
  )).returning({ id: task.id });
  if (!saved) conflict();
  return detail(db, actor, id);
}
