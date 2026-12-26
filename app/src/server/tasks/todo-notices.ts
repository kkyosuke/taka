import { and, desc, eq, gte, isNotNull, isNull, lte, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { instructionHookById, type InstructionHook } from "@taka/mcp/instruction-hooks";
import { canEditProjectTasks, canManageProject } from "../../shared/sharing.ts";
import { agent, project } from "../db/schema/board.ts";
import { instructionLearningProposal } from "../db/schema/instructions.ts";
import { userTodoNoticeRead } from "../db/schema/sharing.ts";
import { task, taskCandidate, taskState } from "../db/schema/task.ts";
import { taskNumber } from "../db/schema/task-number.ts";
import { dependencyNotice, todoNoticeRead } from "../db/schema/todo-notice.ts";
import { inJsonArray, type TaskDatabase } from "../db/queries.ts";
import {
  hydrateSharedProjects,
  listUserSharedProjectsQuery,
  proxyRowValidSql,
  resolveTaskAccess,
  resolveUserDisplayNames,
  type SharedProjectAccess,
} from "./access.ts";
import type { Actor } from "./identity.ts";
import { acknowledgeInstructionProposal } from "./instruction-learning.ts";
import { bad, fields, forbidden, value, type Input } from "./validation.ts";
import { dependencyEligibility } from "../../shared/dependency-eligibility.ts";
import { HOUR } from "../schedules/clock.ts";
import { projectTodoVisible } from "../notifications/preferences.ts";
import { effectiveStallAt, stalledWork } from "./activity.ts";

const expiry = 7 * 24 * HOUR;
const maxNotices = 30;
type Key = { kind: "stalled" | "dependency"; taskId: string; eventId: string };

export function todoNoticeQueries(
  db: TaskDatabase,
  boardId: string,
  now: Date,
  key?: Key,
  userId?: string,
) {
  const from = new Date(now.getTime() - expiry);
  const visibleTask = !key && userId ? projectTodoVisible(db, userId, task.projectId) : undefined;
  const visibleLearning =
    !key && userId ? projectTodoVisible(db, userId, instructionLearningProposal.projectId) : undefined;
  const noAck = (taskId: typeof task.id | typeof dependencyNotice.taskId, eventId: typeof taskState.latestEventId | typeof dependencyNotice.eventId, kind: Key["kind"]) =>
    notExists(db.select({ id: todoNoticeRead.taskId }).from(todoNoticeRead).where(and(
      eq(todoNoticeRead.boardId, boardId), eq(todoNoticeRead.kind, kind),
      eq(todoNoticeRead.taskId, taskId), eq(todoNoticeRead.eventId, eventId),
    )));
  const stallAtExpr = effectiveStallAt(now);
  const stalled = db.select({
    taskId: task.id, eventId: taskState.latestEventId, title: task.title,
    at: stallAtExpr.as("effective_stall_at"),
    minutes: sql<number>`(${taskState.stallAt} - ${taskState.updatedAt}) / 60000`.as("minutes"),
  }).from(taskState).innerJoin(task, eq(task.id, taskState.taskId))
    .where(and(eq(taskState.boardId, boardId), stalledWork(now), isNotNull(taskState.latestEventId),
      sql`${stallAtExpr} >= ${from.getTime()}`,
      visibleTask,
      key ? and(eq(task.id, key.taskId), eq(taskState.latestEventId, key.eventId)) : noAck(task.id, taskState.latestEventId, "stalled")))
    .orderBy(desc(stallAtExpr), task.id).limit(key ? 1 : maxNotices);
  const reservation = alias(agent, "todo_reservation");
  const noticeBlockerScope = key
    ? sql`b.task_id = ${key.taskId}`
    : sql`b.task_id = ${task.id} AND b.task_id IN (SELECT task_id FROM todo_dependency_notice WHERE board_id = ${boardId} AND at >= ${from.getTime()} AND at <= ${now.getTime()})`;
  const dependencies = db.select({
    boardId: task.boardId,
    taskId: task.id, eventId: dependencyNotice.eventId, title: task.title, at: dependencyNotice.at,
    scheduledAt: task.scheduledAt, stepStartAt: task.stepStartAt, intake: task.intake, assignedAgentId: task.assignedAgentId,
    assignedToOwner: task.assignedToOwner,
    assignedUserId: task.assignedUserId,
    activeReservation: sql<string | null>`${reservation.id}`.as("active_reservation"),
    assignee: reservation.name,
    hasAgent: sql<number>`EXISTS (SELECT 1 FROM agent a WHERE a.board_id = ${task.boardId} AND a.disabled_at IS NULL AND ${proxyRowValidSql("a", sql`${task.boardId}`, sql`${task.projectId}`)})`.as("has_agent"),
    candidate: taskCandidate.taskId,
  }).from(dependencyNotice).innerJoin(task, and(eq(task.id, dependencyNotice.taskId), eq(task.boardId, dependencyNotice.boardId)))
    .innerJoin(taskState, eq(taskState.taskId, task.id))
    .leftJoin(taskCandidate, eq(taskCandidate.taskId, task.id))
    .leftJoin(
      reservation,
      and(
        eq(reservation.id, task.assignedAgentId),
        eq(reservation.boardId, task.boardId),
        isNull(reservation.disabledAt),
        proxyRowValidSql("todo_reservation", sql`${task.boardId}`, sql`${task.projectId}`),
      ),
    )
    .where(and(eq(dependencyNotice.boardId, boardId), eq(taskState.status, "pending"),
      isNull(task.ownerCompletedAt),
      gte(dependencyNotice.at, from), lte(dependencyNotice.at, now),
      visibleTask,
      sql`(${task.dependencyIds} = '[]' AND ${task.scheduleId} IS NULL OR NOT EXISTS (SELECT 1 FROM task_blocker b LEFT JOIN task pt ON pt.id = b.prerequisite WHERE ${noticeBlockerScope} AND pt.owner_completed_at IS NULL))`,
      // Withdrawn scheduled occurrences aren't visible in the task list.
      or(isNull(task.scheduleId), isNotNull(taskCandidate.taskId)),
      key ? and(eq(task.id, key.taskId), eq(dependencyNotice.eventId, key.eventId)) : noAck(dependencyNotice.taskId, dependencyNotice.eventId, "dependency")))
    .orderBy(desc(dependencyNotice.at), task.id).limit(key ? 1 : maxNotices);
  const learning = db.select({
    proposalId: instructionLearningProposal.id,
    taskId: instructionLearningProposal.taskId,
    title: task.title,
    taskNumber: taskNumber.number,
    projectId: instructionLearningProposal.projectId,
    projectName: project.name,
    hook: instructionLearningProposal.hook,
    reason: instructionLearningProposal.reason,
    policy: instructionLearningProposal.policy,
    appliedVersion: instructionLearningProposal.appliedVersion,
    fallbackReason: instructionLearningProposal.fallbackReason,
    status: instructionLearningProposal.status,
    at: instructionLearningProposal.createdAt,
  }).from(instructionLearningProposal)
    .innerJoin(task, and(eq(task.id, instructionLearningProposal.taskId), eq(task.boardId, instructionLearningProposal.boardId)))
    .leftJoin(taskNumber, and(eq(taskNumber.taskId, task.id), eq(taskNumber.boardId, task.boardId)))
    .leftJoin(project, and(eq(project.id, instructionLearningProposal.projectId), eq(project.boardId, instructionLearningProposal.boardId)))
    .where(and(
      eq(instructionLearningProposal.boardId, boardId),
      visibleLearning,
      or(
        eq(instructionLearningProposal.status, "pending"),
        and(
          eq(instructionLearningProposal.status, "auto_applied"),
          isNull(instructionLearningProposal.acknowledgedAt),
          gte(instructionLearningProposal.createdAt, from),
        ),
      ),
    ))
    .orderBy(desc(instructionLearningProposal.createdAt), instructionLearningProposal.id)
    .limit(maxNotices);
  return { stalled, dependencies, learning };
}

export function sharedTodoNoticeQueries(
  db: TaskDatabase,
  userId: string,
  shared: readonly SharedProjectAccess[],
  now: Date,
) {
  const from = new Date(now.getTime() - expiry);
  const editProjects = shared.filter((s) => canEditProjectTasks(s.role) && s.showInTodo);
  const manageProjects = shared.filter((s) => canManageProject(s.role) && s.showInTodo);
  const noUserAck = (
    taskId: typeof task.id | typeof dependencyNotice.taskId | typeof instructionLearningProposal.taskId,
    eventId: typeof taskState.latestEventId | typeof dependencyNotice.eventId | typeof instructionLearningProposal.id,
    kind: "stalled" | "dependency" | "instruction_auto_applied",
  ) =>
    notExists(
      db
        .select({ id: userTodoNoticeRead.taskId })
        .from(userTodoNoticeRead)
        .where(
          and(
            eq(userTodoNoticeRead.userId, userId),
            eq(userTodoNoticeRead.kind, kind),
            eq(userTodoNoticeRead.taskId, taskId),
            eq(userTodoNoticeRead.eventId, eventId),
          ),
        ),
    );
  const editBoardIds = [...new Set(editProjects.map((s) => s.boardId))];
  const editProjectIds = editProjects.map((s) => s.projectId);
  const stallAtExpr = effectiveStallAt(now);
  const stalled = editProjectIds.length
    ? db
        .select({
          taskId: task.id,
          eventId: taskState.latestEventId,
          title: task.title,
          at: stallAtExpr.as("effective_stall_at"),
          minutes: sql<number>`(${taskState.stallAt} - ${taskState.updatedAt}) / 60000`.as("minutes"),
        })
        .from(taskState)
        .innerJoin(task, and(eq(task.id, taskState.taskId), eq(task.boardId, taskState.boardId)))
        .where(
          and(
            inJsonArray(taskState.boardId, editBoardIds),
            inJsonArray(task.projectId, editProjectIds),
            stalledWork(now),
            isNotNull(taskState.latestEventId),
            sql`${stallAtExpr} >= ${from.getTime()}`,
            noUserAck(task.id, taskState.latestEventId, "stalled"),
          ),
        )
        .orderBy(desc(stallAtExpr), task.id)
        .limit(maxNotices)
    : undefined;
  const reservation = alias(agent, "shared_todo_reservation");
  const sharedBlockerScope = sql`b.task_id = ${task.id} AND b.task_id IN (SELECT task_id FROM todo_dependency_notice WHERE ${inJsonArray(dependencyNotice.boardId, editBoardIds)} AND at >= ${from.getTime()} AND at <= ${now.getTime()})`;
  const dependencies = editProjectIds.length
    ? db
        .select({
          boardId: task.boardId,
          taskId: task.id,
          eventId: dependencyNotice.eventId,
          title: task.title,
          at: dependencyNotice.at,
          scheduledAt: task.scheduledAt,
          stepStartAt: task.stepStartAt,
          intake: task.intake,
          assignedAgentId: task.assignedAgentId,
          assignedToOwner: task.assignedToOwner,
          assignedUserId: task.assignedUserId,
          activeReservation: sql<string | null>`${reservation.id}`.as("active_reservation"),
          assignee: reservation.name,
          hasAgent: sql<number>`EXISTS (SELECT 1 FROM agent a WHERE a.board_id = ${task.boardId} AND a.disabled_at IS NULL AND ${proxyRowValidSql("a", sql`${task.boardId}`, sql`${task.projectId}`)})`.as("has_agent"),
          candidate: taskCandidate.taskId,
        })
        .from(dependencyNotice)
        .innerJoin(task, and(eq(task.id, dependencyNotice.taskId), eq(task.boardId, dependencyNotice.boardId)))
        .innerJoin(taskState, eq(taskState.taskId, task.id))
        .leftJoin(taskCandidate, eq(taskCandidate.taskId, task.id))
        .leftJoin(
          reservation,
          and(
            eq(reservation.id, task.assignedAgentId),
            eq(reservation.boardId, task.boardId),
            isNull(reservation.disabledAt),
            proxyRowValidSql("shared_todo_reservation", sql`${task.boardId}`, sql`${task.projectId}`),
          ),
        )
        .where(
          and(
            inJsonArray(dependencyNotice.boardId, editBoardIds),
            inJsonArray(task.projectId, editProjectIds),
            eq(taskState.status, "pending"),
            isNull(task.ownerCompletedAt),
            gte(dependencyNotice.at, from),
            lte(dependencyNotice.at, now),
            sql`(${task.dependencyIds} = '[]' AND ${task.scheduleId} IS NULL OR NOT EXISTS (SELECT 1 FROM task_blocker b LEFT JOIN task pt ON pt.id = b.prerequisite WHERE ${sharedBlockerScope} AND pt.owner_completed_at IS NULL))`,
            or(isNull(task.scheduleId), isNotNull(taskCandidate.taskId)),
            noUserAck(dependencyNotice.taskId, dependencyNotice.eventId, "dependency"),
          ),
        )
        .orderBy(desc(dependencyNotice.at), task.id)
        .limit(maxNotices)
    : undefined;
  const manageBoardIds = [...new Set(manageProjects.map((s) => s.boardId))];
  const manageProjectIds = manageProjects.map((s) => s.projectId);
  const learning = manageProjectIds.length
    ? db
        .select({
          proposalId: instructionLearningProposal.id,
          taskId: instructionLearningProposal.taskId,
          title: task.title,
          taskNumber: taskNumber.number,
          projectId: instructionLearningProposal.projectId,
          projectName: project.name,
          hook: instructionLearningProposal.hook,
          reason: instructionLearningProposal.reason,
          policy: instructionLearningProposal.policy,
          appliedVersion: instructionLearningProposal.appliedVersion,
          fallbackReason: instructionLearningProposal.fallbackReason,
          status: instructionLearningProposal.status,
          at: instructionLearningProposal.createdAt,
        })
        .from(instructionLearningProposal)
        .innerJoin(task, and(eq(task.id, instructionLearningProposal.taskId), eq(task.boardId, instructionLearningProposal.boardId)))
        .leftJoin(taskNumber, and(eq(taskNumber.taskId, task.id), eq(taskNumber.boardId, task.boardId)))
        .leftJoin(project, and(eq(project.id, instructionLearningProposal.projectId), eq(project.boardId, instructionLearningProposal.boardId)))
        .where(
          and(
            inJsonArray(instructionLearningProposal.boardId, manageBoardIds),
            inJsonArray(instructionLearningProposal.projectId, manageProjectIds),
            or(
              eq(instructionLearningProposal.status, "pending"),
              and(
                eq(instructionLearningProposal.status, "auto_applied"),
                gte(instructionLearningProposal.createdAt, from),
                noUserAck(
                  instructionLearningProposal.taskId,
                  instructionLearningProposal.id,
                  "instruction_auto_applied",
                ),
              ),
            ),
          ),
        )
        .orderBy(desc(instructionLearningProposal.createdAt), instructionLearningProposal.id)
        .limit(maxNotices)
    : undefined;
  return { stalled, dependencies, learning };
}

type StalledNoticeRow = Awaited<ReturnType<typeof todoNoticeQueries>["stalled"]>[number];
type DependencyNoticeRow = Awaited<ReturnType<typeof todoNoticeQueries>["dependencies"]>[number];
type LearningNoticeRow = Awaited<ReturnType<typeof todoNoticeQueries>["learning"]>[number];

export function formatTodoNotices(
  stalls: StalledNoticeRow[],
  releases: DependencyNoticeRow[],
  proposals: LearningNoticeRow[],
  now: Date,
  actorBoardId?: string,
  currentUserId?: string,
  userNames?: ReadonlyMap<string, string>,
) {
  return [
    ...stalls.flatMap(({ eventId, at, ...item }) => eventId && at ? [{
      ...item, eventId, kind: "stalled" as const, at,
    }] : []),
    ...releases.map(({ boardId, taskId, eventId, title, at, scheduledAt, stepStartAt, intake, assignedAgentId, assignedToOwner, assignedUserId, activeReservation, hasAgent, assignee, candidate }) => ({
      taskId, eventId, title, at, kind: "dependency" as const,
      assignee: assignedToOwner
        ? assignedUserId
          ? currentUserId && assignedUserId === currentUserId
            ? "自分"
            : (userNames?.get(assignedUserId) ?? "メンバー")
          : actorBoardId && boardId !== actorBoardId
            ? "所有者"
            : "自分"
        : assignee,
      eligibility: dependencyEligibility({ scheduledAt, stepStartAt, intake, assignedAgentId, assignedToOwner, activeReservation, hasAgent, candidate }, now),
    })),
    ...proposals.map((item) => {
      const hook = item.hook as InstructionHook;
      const common = {
        proposalId: item.proposalId,
        taskId: item.taskId,
        eventId: item.proposalId,
        taskNumber: item.taskNumber ?? null,
        title: item.title,
        projectId: item.projectId,
        projectName: item.projectName ?? null,
        hook,
        hookLabel: instructionHookById[hook].label,
        reason: item.reason,
        policy: item.policy,
        appliedVersion: item.appliedVersion,
        fallbackReason: item.fallbackReason,
        at: item.at,
      };
      return item.status === "pending"
        ? { kind: "instruction_proposal" as const, ...common }
        : { kind: "instruction_auto_applied" as const, ...common };
    }),
  ].sort((a, b) => b.at.getTime() - a.at.getTime() || a.taskId.localeCompare(b.taskId) || a.eventId.localeCompare(b.eventId)).slice(0, maxNotices);
}

export async function listTodoNotices(db: TaskDatabase, actor: Actor, now: Date) {
  if (!actor.userId) forbidden();
  const { stalled, dependencies, learning } = todoNoticeQueries(db, actor.boardId, now, undefined, actor.userId);
  const [stalls, releases, proposals, sharedRows] = await db.batch([
    stalled,
    dependencies,
    learning,
    listUserSharedProjectsQuery(db, actor.userId),
  ]);
  const shared = hydrateSharedProjects(sharedRows);
  if (!shared.length) {
    const names = await resolveUserDisplayNames(db, releases.map((r) => r.assignedUserId));
    return formatTodoNotices(stalls, releases, proposals, now, actor.boardId, actor.userId, names);
  }
  const extra = sharedTodoNoticeQueries(db, actor.userId, shared, now);
  const [extraStalls, extraReleases, extraProposals] = await Promise.all([
    extra.stalled ?? Promise.resolve([]),
    extra.dependencies ?? Promise.resolve([]),
    extra.learning ?? Promise.resolve([]),
  ]);
  const allReleases = [...releases, ...extraReleases];
  const names = await resolveUserDisplayNames(db, allReleases.map((r) => r.assignedUserId));
  return formatTodoNotices(
    [...stalls, ...extraStalls],
    allReleases,
    [...proposals, ...extraProposals],
    now,
    actor.boardId,
    actor.userId,
    names,
  );
}

export async function markTodoNoticeRead(db: TaskDatabase, actor: Actor, input: Input, now = new Date()) {
  if (!actor.userId) forbidden();
  fields(input, "kind", "taskId", "eventId", "read");
  if (input.read !== undefined && typeof input.read !== "boolean") bad();
  const { kind } = input;
  if (kind !== "dependency" && kind !== "stalled" && kind !== "instruction_auto_applied") bad();
  const taskId = value(input.taskId, 128);
  const eventId = value(input.eventId, 128);
  if (kind === "instruction_auto_applied") {
    return acknowledgeInstructionProposal(db, actor, eventId, input.read !== false, now);
  }
  const taskAccess = await resolveTaskAccess(db, actor, taskId);
  // A notice may be stale, resolved, or inaccessible by the time the user clicks.
  // Treat missing tasks as an idempotent dismissal; no cross-board information leaks.
  if (!taskAccess) return { read: input.read !== false };
  if (taskAccess.boardId === actor.boardId) {
    const { dependencies, stalled } = todoNoticeQueries(db, actor.boardId, now, { taskId, eventId, kind });
    const current = kind === "dependency" ? await dependencies : await stalled;
    if (current.length) {
      if (input.read === false) {
        await db.delete(todoNoticeRead).where(and(
          eq(todoNoticeRead.boardId,actor.boardId), eq(todoNoticeRead.kind,kind),
          eq(todoNoticeRead.taskId,taskId), eq(todoNoticeRead.eventId,eventId),
        ));
      } else {
        await db.insert(todoNoticeRead).values({ boardId: actor.boardId, kind, taskId, eventId }).onConflictDoNothing();
      }
    }
    return { read: input.read !== false };
  }
  if (!canEditProjectTasks(taskAccess.role)) forbidden();
  const { dependencies, stalled } = todoNoticeQueries(db, taskAccess.boardId, now, { taskId, eventId, kind });
  const current = kind === "dependency" ? await dependencies : await stalled;
  if (current.length) {
    if (input.read === false) {
      await db.delete(userTodoNoticeRead).where(and(
        eq(userTodoNoticeRead.userId, actor.userId),
        eq(userTodoNoticeRead.kind, kind),
        eq(userTodoNoticeRead.taskId, taskId),
        eq(userTodoNoticeRead.eventId, eventId),
      ));
    } else {
      await db.insert(userTodoNoticeRead).values({
        userId: actor.userId,
        kind,
        taskId,
        eventId,
        readAt: now,
      }).onConflictDoNothing();
    }
  }
  return { read: input.read !== false };
}
