import { randomUUID } from "node:crypto";
import { and, asc, eq, exists, gt, gte, inArray, isNull, lt, sql, type SQL } from "drizzle-orm";
import { briefSchema, briefText, type StructuredBrief } from "@taka/mcp/authoring";
import {
  ALL_WEEKDAYS_MASK,
  WORKDAY_WEEKDAYS,
  countWorkflowLanes,
  createScheduleSchema,
  maskToWeekdays,
  normalizeWorkflowStages,
  scheduleFieldsSchema,
  updateScheduleSchema,
  validateStageStarts,
  validateStepStarts,
  weekdaysToMask,
  workflowAgentIds,
  type ScheduleChange,
  type ScheduleWorkflow,
  type TaskWorkflow,
  type WorkflowLike,
} from "@taka/mcp/schedules";
import { canEditProjectTasks, type ProjectMemberRole } from "../../shared/sharing.ts";
import { activeAgentOnBoard, activeAgentsOnBoard, inJsonArray, type TaskDatabase } from "../db/queries.ts";
import { agent, board, project } from "../db/schema/board.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { schedule, scheduleRevision } from "../db/schema/schedule.ts";
import { projectMember } from "../db/schema/sharing.ts";
import { task, taskCandidate, taskState, type HayateDecision } from "../db/schema/task.ts";
import { jstMonthBounds } from "../plans/policy.ts";
import { boardPlanLimitSql, monthlyScheduledTaskCountSql } from "../plans/service.ts";
import {
  assignableMemberExistsSql,
  ensureProxyAgent,
  hydrateAgentSharedProjects,
  hydrateSharedProjects,
  listAgentSharedProjectsQuery,
  listUserSharedProjectsQuery,
  projectAccessExistsSql,
  proxyAgentActiveSql,
  proxyRowValidSql,
  resolveAgentProjectAccess,
  resolveAssignableProjectAgent,
  resolveAssignableUser,
  resolveProjectAccess,
  resolveUserDisplayNames,
  type AgentProjectAccess,
  type ProjectAccess,
  type SharedProjectAccess,
} from "../tasks/access.ts";
import type { Actor } from "../tasks/identity.ts";
import { ensureOwnerAgent, ownerAgentId } from "../tasks/owner-agent.ts";
import { bad, conflict, fields, forbidden, missing, TaskError, value } from "../tasks/validation.ts";
import {
  DAY,
  HOUR,
  dayStart,
  jstDate,
  nextRun,
  skippedMonth,
  occurrences,
  timeZone,
  type Revision,
} from "./clock.ts";

type History = { createdBy: string; boardId: string; revisions: Revision[] };
type AssigneeOverride =
  | {
      assigneeKind: "owner";
      assigneeAgentId: null;
      assigneeUserId: string | null;
      changedBy: string;
      checkAssigneeGuard?: boolean;
    }
  | {
      assigneeKind: "agent";
      assigneeAgentId: string;
      assigneeUserId: null;
      changedBy: string;
      checkAssigneeGuard?: false;
      agentGuardSql?: SQL;
    };
const sweepPageSize = 16;

// Only the internal daily job may look up a schedule without a board filter.
export function scheduleHistoriesQuery(
  db: TaskDatabase,
  scope: { boardId: string; id?: string } | { before: Date; id?: string; ids?: string[] },
) {
  return db
    .select({ createdBy: schedule.createdBy, revision: scheduleRevision })
    .from(schedule)
    .innerJoin(scheduleRevision, eq(schedule.id, scheduleRevision.scheduleId))
    .innerJoin(board, eq(board.id, schedule.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(
      and(
        isNull(userRestriction.userId),
        "before" in scope
          ? and(
              scope.ids ? inJsonArray(schedule.id, scope.ids) : eq(schedule.id, scope.id!),
              lt(scheduleRevision.effectiveAt, scope.before),
            )
          : and(
              eq(schedule.boardId, scope.boardId),
              scope.id ? eq(schedule.id, scope.id) : undefined,
            ),
      ),
    )
    .orderBy(asc(schedule.createdAt), asc(scheduleRevision.effectiveAt));
}

export function sharedScheduleHistoriesQuery(
  db: TaskDatabase,
  shared: readonly SharedProjectAccess[],
) {
  const boardIds = [...new Set(shared.map((s) => s.boardId))];
  const projectIds = shared.map((s) => s.projectId);
  return db
    .select({ createdBy: schedule.createdBy, revision: scheduleRevision })
    .from(schedule)
    .innerJoin(scheduleRevision, eq(schedule.id, scheduleRevision.scheduleId))
    .innerJoin(board, eq(board.id, schedule.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(
      and(
        isNull(userRestriction.userId),
        inJsonArray(schedule.boardId, boardIds),
        // Only fetch schedules whose latest revision currently belongs to a joined shared project.
        sql`(SELECT sr2.project_id FROM schedule_revision sr2 WHERE sr2.schedule_id = ${schedule.id} ORDER BY sr2.effective_at DESC LIMIT 1) IN (SELECT value FROM json_each(${JSON.stringify(projectIds)}))`,
      ),
    )
    .orderBy(asc(schedule.createdAt), asc(scheduleRevision.effectiveAt));
}

type ScheduleHistoryRow = Awaited<ReturnType<typeof scheduleHistoriesQuery>>[number];

function groupHistories(rows: ScheduleHistoryRow[]) {
  const groups = new Map<string, History>();
  for (const { createdBy, revision } of rows) {
    const history = groups.get(revision.scheduleId) ?? {
      createdBy,
      boardId: revision.boardId,
      revisions: [],
    };
    history.revisions.push(revision);
    groups.set(revision.scheduleId, history);
  }
  return groups;
}

async function histories(
  db: TaskDatabase,
  scope: { boardId: string; id?: string } | { before: Date; id?: string; ids?: string[] },
) {
  return groupHistories(await scheduleHistoriesQuery(db, scope));
}
async function resolveScheduleHistoryForUser(
  db: TaskDatabase,
  actor: Actor,
  scheduleId: string,
): Promise<{ history: History; projectAccess: ProjectAccess } | null> {
  if (!actor.userId) return null;
  const [meta] = await db
    .select({ boardId: schedule.boardId })
    .from(schedule)
    .where(eq(schedule.id, scheduleId))
    .limit(1);
  if (!meta || meta.boardId === actor.boardId) return null;
  const history = (await histories(db, { boardId: meta.boardId, id: scheduleId })).get(scheduleId);
  const latest = history?.revisions.at(-1);
  if (!history || !latest?.projectId) return null;
  const projectAccess = await resolveProjectAccess(db, actor, latest.projectId);
  if (!projectAccess || projectAccess.boardId !== meta.boardId) return null;
  return { history, projectAccess };
}
async function resolveScheduleHistoryForAgent(
  db: TaskDatabase,
  actor: Actor,
  scheduleId: string,
): Promise<{ history: History; projectAccess: AgentProjectAccess } | null> {
  if (!actor.agentId) return null;
  const [meta] = await db
    .select({ boardId: schedule.boardId })
    .from(schedule)
    .where(eq(schedule.id, scheduleId))
    .limit(1);
  if (!meta || meta.boardId === actor.boardId) return null;
  const history = (await histories(db, { boardId: meta.boardId, id: scheduleId })).get(scheduleId);
  const latest = history?.revisions.at(-1);
  if (!history || !latest?.projectId) return null;
  const projectAccess = await resolveAgentProjectAccess(db, actor, latest.projectId);
  if (!projectAccess || !projectAccess.shared || projectAccess.boardId !== meta.boardId) return null;
  return { history, projectAccess };
}
async function loadVisibleScheduleDependsOn(
  db: TaskDatabase,
  historiesList: readonly History[],
  ownBoardId?: string,
): Promise<Map<string, Set<string>> | undefined> {
  if (ownBoardId === undefined) return undefined;
  const projectIds = new Set<string>();
  const boardIds = new Set<string>();
  const depIds = new Set<string>();
  for (const h of historiesList) {
    if (h.boardId === ownBoardId) continue;
    const latest = h.revisions.at(-1);
    if (!latest?.projectId || !latest.workflow?.depends_on?.length) continue;
    boardIds.add(h.boardId);
    projectIds.add(latest.projectId);
    for (const depId of latest.workflow.depends_on) depIds.add(depId);
  }
  if (!depIds.size) return undefined;
  const visibleRows = await db
    .select({ id: task.id, projectId: task.projectId })
    .from(task)
    .where(
      and(
        sql`${task.boardId} IN (SELECT value FROM json_each(${JSON.stringify([...boardIds])}))`,
        sql`${task.projectId} IN (SELECT value FROM json_each(${JSON.stringify([...projectIds])}))`,
        sql`${task.id} IN (SELECT value FROM json_each(${JSON.stringify([...depIds])}))`,
      ),
    );
  const byProject = new Map<string, Set<string>>();
  for (const row of visibleRows) {
    if (!row.projectId) continue;
    let set = byProject.get(row.projectId);
    if (!set) {
      set = new Set<string>();
      byProject.set(row.projectId, set);
    }
    set.add(row.id);
  }
  return byProject;
}

async function loadActiveScheduleMemberKeys(
  db: TaskDatabase,
  rows: readonly { revision: Pick<Revision, "boardId" | "assigneeKind" | "assigneeUserId" | "projectId"> }[],
): Promise<Set<string> | undefined> {
  const boardIds = new Set<string>();
  const projectIds = new Set<string>();
  for (const row of rows) {
    if (row.revision.assigneeKind !== "owner" || !row.revision.assigneeUserId || !row.revision.projectId) {
      continue;
    }
    boardIds.add(row.revision.boardId);
    projectIds.add(row.revision.projectId);
  }
  if (!projectIds.size) return undefined;
  const active = await db
    .select({
      boardId: projectMember.boardId,
      projectId: projectMember.projectId,
      userId: projectMember.userId,
    })
    .from(projectMember)
    .innerJoin(
      project,
      and(eq(project.id, projectMember.projectId), eq(project.boardId, projectMember.boardId)),
    )
    .leftJoin(userRestriction, eq(userRestriction.userId, projectMember.userId))
    .where(
      and(
        sql`${projectMember.boardId} IN (SELECT value FROM json_each(${JSON.stringify([...boardIds])}))`,
        sql`${projectMember.projectId} IN (SELECT value FROM json_each(${JSON.stringify([...projectIds])}))`,
        inArray(projectMember.role, ["admin", "editor"]),
        isNull(project.archivedAt),
        isNull(userRestriction.userId),
      ),
    );
  return new Set(active.map((a) => `${a.boardId}:${a.projectId}:${a.userId}`));
}

function summary(
  { createdBy, boardId, revisions }: History,
  now: Date,
  ownBoardId?: string,
  sharedRoles?: ReadonlyMap<string, ProjectMemberRole>,
  currentUserId?: string,
  assignedUserNames?: ReadonlyMap<string, string>,
  sharedOwnerNames?: ReadonlyMap<string, string>,
  visibleDependsOnByProject?: ReadonlyMap<string, ReadonlySet<string>>,
  activeMemberKeys?: ReadonlySet<string>,
) {
  const r = revisions.at(-1)!;
  const rawAssigneeKind = r.assigneeKind ?? "agent";
  const rawAssigneeUserId = rawAssigneeKind === "owner" ? (r.assigneeUserId ?? null) : null;
  const memberInvalid = Boolean(
    rawAssigneeUserId &&
      activeMemberKeys &&
      (!r.projectId || !activeMemberKeys.has(`${boardId}:${r.projectId}:${rawAssigneeUserId}`)),
  );
  const assigneeKind = memberInvalid ? "agent" : rawAssigneeKind;
  const assignedToOwner = assigneeKind === "owner";
  const assigneeAgentId = memberInvalid ? null : assignedToOwner ? null : (r.assigneeAgentId ?? createdBy);
  const assigneeUserId = assignedToOwner ? rawAssigneeUserId : null;
  const sharedProject = ownBoardId !== undefined && boardId !== ownBoardId;
  const sharedRole = sharedProject && r.projectId ? sharedRoles?.get(r.projectId) : undefined;
  const assignedToMe = Boolean(
    assignedToOwner &&
      currentUserId !== undefined &&
      (!sharedProject || (sharedRole ? canEditProjectTasks(sharedRole) : false)) &&
      (assigneeUserId ? assigneeUserId === currentUserId : !sharedProject),
  );
  const assigneeUserName = assignedToOwner
    ? assigneeUserId
      ? (assignedUserNames?.get(assigneeUserId) ?? null)
      : sharedProject
        ? ((r.projectId && sharedOwnerNames?.get(r.projectId)) || "所有者")
        : null
    : null;
  const workflow =
    r.workflow && sharedProject && r.workflow.depends_on.length
      ? {
          ...r.workflow,
          depends_on: r.workflow.depends_on.filter((depId) =>
            Boolean(r.projectId && visibleDependsOnByProject?.get(r.projectId)?.has(depId)),
          ),
        }
      : r.workflow;
  return {
    id: r.scheduleId,
    createdBy: assignedToOwner ? null : assigneeAgentId,
    assigneeKind,
    assignedToOwner,
    assigneeAgentId,
    assigneeUserId,
    assignedToMe,
    assigneeUserName,
    version: r.effectiveAt.getTime(),
    enabled: r.enabled,
    title: r.title,
    description: r.description,
    structuredBrief: r.structuredBrief,
    projectId: r.projectId,
    ...(sharedProject ? { sharedProject: true, canEdit: sharedRole ? canEditProjectTasks(sharedRole) : false } : {}),
    ...(workflow && { workflow }),
    timeZone: r.timeZone,
    rule: {
      frequency: r.weekdayMask !== null ? "weekdays" : r.monthDay === null ? r.frequency : "monthly",
      minute: r.minute,
      hour: r.hour ?? undefined,
      iso_weekday: r.isoWeekday ?? undefined,
      ...(r.weekdayMask !== null && { iso_weekdays: maskToWeekdays(r.weekdayMask) }),
      ...(r.monthDay !== null && { day_of_month: r.monthDay === 0 ? "last" : r.monthDay }),
    },
    nextRunAt: nextRun(revisions, now),
  };
}
export function summarizeScheduleRows(
  rows: ScheduleHistoryRow[],
  enabled?: boolean,
  now = new Date(),
  ownBoardId?: string,
  sharedRoles?: ReadonlyMap<string, ProjectMemberRole>,
  currentUserId?: string,
  assignedUserNames?: ReadonlyMap<string, string>,
  sharedOwnerNames?: ReadonlyMap<string, string>,
  visibleDependsOnByProject?: ReadonlyMap<string, ReadonlySet<string>>,
  activeMemberKeys?: ReadonlySet<string>,
) {
  const groups = groupHistories(rows);
  return [...groups.values()]
    .filter(
      (h) => enabled === undefined || h.revisions.at(-1)!.enabled === enabled,
    )
    .map((h) =>
      summary(
        h,
        now,
        ownBoardId,
        sharedRoles,
        currentUserId,
        assignedUserNames,
        sharedOwnerNames,
        visibleDependsOnByProject,
        activeMemberKeys,
      ),
    );
}

export function sameStepDelegations(
  prev: WorkflowLike,
  next: WorkflowLike,
): boolean {
  const prevStages = normalizeWorkflowStages(prev);
  const nextStages = normalizeWorkflowStages(next);
  if (prevStages.length !== nextStages.length) return false;
  for (let s = 0; s < prevStages.length; s++) {
    const pLanes = prevStages[s]!.lanes;
    const nLanes = nextStages[s]!.lanes;
    if (pLanes.length !== nLanes.length) return false;
    for (let l = 0; l < pLanes.length; l++) {
      if (pLanes[l]!.title !== nLanes[l]!.title) return false;
      if ((pLanes[l]!.agent_id ?? null) !== (nLanes[l]!.agent_id ?? null)) return false;
    }
  }
  return true;
}

export function stepPermission(db: TaskDatabase, boardId: string, agentId: string) {
  return db.select({ id: agent.id }).from(agent).where(and(
    activeAgentOnBoard(boardId, agentId), eq(agent.assignScheduleSteps, true),
  ));
}

// The caller is itself a native agent, so an empty query means no permission.
// Exclude it from the public list: null already means inherit the parent.
export async function listScheduleStepCandidates(db: TaskDatabase, actor: Actor) {
  if (!actor.agentId) forbidden();
  const rows = await db.select({ id: agent.id, name: agent.name }).from(agent)
    .where(and(activeAgentsOnBoard(actor.boardId), exists(stepPermission(db, actor.boardId, actor.agentId))))
    .orderBy(asc(agent.name), asc(agent.id));
  return rows.length ? rows.filter(row => row.id !== actor.agentId) : undefined;
}

export async function listSchedules(
  db: TaskDatabase,
  actor: Actor,
  enabled?: boolean,
  now = new Date(),
) {
  if (!actor.userId) {
    if (!actor.agentId) {
      const ownRows = await scheduleHistoriesQuery(db, { boardId: actor.boardId });
      const activeMemberKeys = await loadActiveScheduleMemberKeys(db, ownRows);
      return summarizeScheduleRows(ownRows, enabled, now, undefined, undefined, undefined, undefined, undefined, undefined, activeMemberKeys);
    }
    const [ownRows, sharedAgentRows] = await db.batch([
      scheduleHistoriesQuery(db, { boardId: actor.boardId }),
      listAgentSharedProjectsQuery(db, actor),
    ]);
    const shared = hydrateAgentSharedProjects(sharedAgentRows, actor.agentId)?.projects ?? [];
    if (!shared.length) {
      const activeMemberKeys = await loadActiveScheduleMemberKeys(db, ownRows);
      return summarizeScheduleRows(ownRows, enabled, now, undefined, undefined, undefined, undefined, undefined, undefined, activeMemberKeys);
    }
    const sharedRows = await sharedScheduleHistoriesQuery(db, shared);
    const sharedRoles = new Map(shared.map((s) => [s.projectId, s.role]));
    const allRows = [...ownRows, ...sharedRows];
    const [visibleDependsOn, activeMemberKeys] = await Promise.all([
      loadVisibleScheduleDependsOn(db, [...groupHistories(sharedRows).values()], actor.boardId),
      loadActiveScheduleMemberKeys(db, allRows),
    ]);
    return summarizeScheduleRows(
      allRows,
      enabled,
      now,
      actor.boardId,
      sharedRoles,
      undefined,
      undefined,
      undefined,
      visibleDependsOn,
      activeMemberKeys,
    );
  }
  const [ownRows, sharedProjectRows] = await db.batch([
    scheduleHistoriesQuery(db, { boardId: actor.boardId }),
    listUserSharedProjectsQuery(db, actor.userId),
  ]);
  const shared = hydrateSharedProjects(sharedProjectRows);
  if (!shared.length) {
    const [names, activeMemberKeys] = await Promise.all([
      resolveUserDisplayNames(
        db,
        ownRows.map((r) => r.revision.assigneeUserId),
      ),
      loadActiveScheduleMemberKeys(db, ownRows),
    ]);
    return summarizeScheduleRows(
      ownRows,
      enabled,
      now,
      actor.boardId,
      undefined,
      actor.userId,
      names,
      undefined,
      undefined,
      activeMemberKeys,
    );
  }
  const sharedRows = await sharedScheduleHistoriesQuery(db, shared);
  const sharedRoles = new Map(shared.map((s) => [s.projectId, s.role]));
  const allRows = [...ownRows, ...sharedRows];
  const [names, visibleDependsOn, activeMemberKeys] = await Promise.all([
    resolveUserDisplayNames(db, [
      ...allRows.map((r) => r.revision.assigneeUserId),
      ...shared
        .filter((s) =>
          sharedRows.some(
            (r) =>
              r.revision.projectId === s.projectId &&
              r.revision.assigneeKind === "owner" &&
              !r.revision.assigneeUserId,
          ),
        )
        .map((s) => s.ownerId),
    ]),
    loadVisibleScheduleDependsOn(db, [...groupHistories(sharedRows).values()], actor.boardId),
    loadActiveScheduleMemberKeys(db, allRows),
  ]);
  const sharedOwnerNames = new Map(
    shared.flatMap((s) => {
      const name = names.get(s.ownerId);
      return name ? [[s.projectId, name] as const] : [];
    }),
  );
  return summarizeScheduleRows(
    allRows,
    enabled,
    now,
    actor.boardId,
    sharedRoles,
    actor.userId,
    names,
    sharedOwnerNames,
    visibleDependsOn,
    activeMemberKeys,
  );
}

function children(
  db: TaskDatabase,
  { createdBy, revisions }: History,
  start: number,
  end: number,
  now: Date,
  sweeping = false,
  resuming = false,
) {
  return occurrences(revisions, start, end).map(({ at, revision: r }) => {
    const slotMonth = jstMonthBounds(new Date(at));
    const limitSql = boardPlanLimitSql(r.boardId, "monthlyScheduledTasksLimit");
    const countSql = monthlyScheduledTaskCountSql(
      r.boardId,
      slotMonth.startMs,
      slotMonth.endMs,
    );
    const idExpr = sweeping
      ? sql<string>`CASE WHEN NOT EXISTS (
          SELECT 1 FROM user_restriction x JOIN board b ON b.owner_id = x.user_id
          WHERE b.id = ${r.boardId}
        ) THEN ${randomUUID()} END`
      : sql<string>`${randomUUID()}`;
    const restrictedGuard = sweeping
      ? sql`EXISTS (SELECT 1 FROM user_restriction x JOIN board b ON b.owner_id = x.user_id WHERE b.id = ${r.boardId}) OR `
      : sql``;
    const existingCountedSql = resuming
      ? sql`AND (
          existing.cancelled_at IS NOT NULL
          OR existing.owner_completed_at IS NOT NULL
          OR EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = existing.id)
        )`
      : sql``;
    const targetOwner = r.assigneeKind === "owner";
    const targetMemberId = targetOwner ? (r.assigneeUserId ?? null) : null;
    const memberValidSql = targetMemberId
      ? assignableMemberExistsSql(targetMemberId, r.boardId, r.projectId)
      : undefined;
    const targetAgentId = targetOwner
      ? ownerAgentId(r.boardId)
      : (r.assigneeAgentId ?? createdBy);
    const assignedToOwnerExpr = !targetOwner
      ? sql<boolean>`0`
      : memberValidSql
        ? sql<boolean>`CASE WHEN ${memberValidSql} THEN 1 ELSE 0 END`
        : sql<boolean>`1`;
    const assignedUserExpr = memberValidSql
      ? sql<string | null>`CASE WHEN ${memberValidSql} THEN ${targetMemberId} ELSE NULL END`
      : sql<string | null>`NULL`;
    const assignedAgentExpr = targetOwner
      ? memberValidSql
        ? sql<string | null>`CASE WHEN ${memberValidSql} THEN (SELECT id FROM agent WHERE id = ${targetAgentId} AND board_id = ${r.boardId}) ELSE NULL END`
        : sql<string | null>`(SELECT id FROM agent WHERE id = ${targetAgentId} AND board_id = ${r.boardId})`
      : sql<string | null>`(SELECT a.id FROM agent a WHERE a.id = ${targetAgentId}
              AND a.board_id = ${r.boardId} AND a.disabled_at IS NULL
              AND ${proxyRowValidSql("a", sql`${r.boardId}`, sql`${r.projectId}`)})`;
    const keepManualAssignee = sql`${task.assignmentVersion} > 0
      AND (${task.assignedUserId} IS NULL OR ${assignableMemberExistsSql(sql`${task.assignedUserId}`, r.boardId, r.projectId)})
      AND (${task.assignedToOwner} = 1 OR ${task.assignedAgentId} IS NULL OR EXISTS (
        SELECT 1 FROM agent ma
        WHERE ma.id = ${task.assignedAgentId}
          AND ma.board_id = ${r.boardId}
          AND ma.disabled_at IS NULL
          AND ${proxyRowValidSql("ma", sql`${r.boardId}`, sql`${r.projectId}`)}
      ))`;
    return db
      .insert(task)
      .select(
        db
          .select({
            id: idExpr.as("id"),
            boardId: board.id,
            projectId: sql<string | null>`${r.projectId}`.as("project_id"),
            priority: sql<"normal">`'normal'`.as("priority"),
            dueOn: sql<string | null>`NULL`.as("due_on"),
            flowStep: sql<number | null>`NULL`.as("flow_step"),
            parentId: sql<string | null>`NULL`.as("parent_id"),
            dependencyIds: sql<string[]>`'[]'`.as("dependency_ids"),
            cancelledAt: sql<Date | null>`NULL`.as("cancelled_at"),
            retryOf: sql<string | null>`NULL`.as("retry_of"),
            title: sql<string>`${r.title}`.as("title"),
            description: sql<string>`${r.description}`.as("description"),
            structuredBrief: sql<StructuredBrief | null>`${r.structuredBrief ? JSON.stringify(r.structuredBrief) : null}`.as(
              "structured_brief",
            ),
            createdAt: sql<Date>`${now.getTime()}`.as("created_at"),
            createdBy: sql<string | null>`NULL`.as("created_by"),
            // New slots inherit the revision's assignee. Unstarted slots untouched
            // by per-run overrides (assignment_version = 0) follow revision edits.
            assignedAgentId: assignedAgentExpr.as("assigned_agent_id"),
            assignedToOwner: assignedToOwnerExpr.as("assigned_to_owner"),
            ownerCompletedAt: sql<Date | null>`NULL`.as("owner_completed_at"),
            ownerCompletionNote: sql<string | null>`NULL`.as("owner_completion_note"),
            assignedAt: sql<Date | null>`NULL`.as("assigned_at"),
            assignmentVersion: sql<number>`0`.as("assignment_version"),
            duplicateOf: sql<string | null>`NULL`.as("duplicate_of"),
            duplicateVersion: sql<number>`0`.as("duplicate_version"),
            requestId: sql<string | null>`NULL`.as("request_id"),
            intake: sql<boolean>`0`.as("intake"),
            intakeRoutingReason: sql<string | null>`NULL`.as("intake_routing_reason"),
            hayateUntil: sql<Date | null>`NULL`.as("hayate_until"),
            hayateDecision: sql<HayateDecision | null>`NULL`.as("hayate_decision"),
            quickRequest: sql<boolean>`0`.as("quick_request"),
            quickProjectLocked: sql<boolean>`0`.as("quick_project_locked"),
            quickProjectReason: sql<string | null>`NULL`.as("quick_project_reason"),
            requestUpdatedAt: sql<Date | null>`NULL`.as("request_updated_at"),
            scheduleId: sql<string | null>`${r.scheduleId}`.as("schedule_id"),
            revisionAt: sql<Date | null>`${r.effectiveAt.getTime()}`.as("revision_at"),
            scheduledAt: sql<Date | null>`${at}`.as("scheduled_at"),
            stepStartAt: sql<Date | null>`NULL`.as("step_start_at"),
            requestedByUserId: sql<string | null>`NULL`.as("requested_by_user_id"),
            assignedUserId: assignedUserExpr.as("assigned_user_id"),
            workflow: sql<TaskWorkflow | null>`NULL`.as("workflow"),
            tagRevision: sql<string | null>`NULL`.as("tag_revision"),
            startAt: sql<Date | null>`NULL`.as("start_at"),
            flowStage: sql<number | null>`NULL`.as("flow_stage"),
            flowLane: sql<number | null>`NULL`.as("flow_lane"),
          })
          .from(board)
          .where(
            and(
              eq(board.id, r.boardId),
              sql`(${restrictedGuard}EXISTS (
                SELECT 1 FROM task AS existing
                WHERE existing.schedule_id = ${r.scheduleId}
                  AND existing.scheduled_at = ${at}
                  ${existingCountedSql}
              ) OR ${limitSql} IS NULL OR ${countSql} < ${limitSql})`,
            ),
          ),
      )
      .onConflictDoUpdate({
        target: [task.scheduleId, task.scheduledAt],
        set: {
          revisionAt: r.effectiveAt,
          projectId: r.projectId,
          title: r.title,
          description: r.description,
          structuredBrief: r.structuredBrief,
          assignedToOwner: sql`CASE WHEN ${keepManualAssignee} THEN ${task.assignedToOwner} ELSE excluded.assigned_to_owner END`,
          assignedAgentId: sql`CASE WHEN ${keepManualAssignee} THEN ${task.assignedAgentId} ELSE excluded.assigned_agent_id END`,
          assignedUserId: sql`CASE WHEN ${keepManualAssignee} THEN ${task.assignedUserId} ELSE excluded.assigned_user_id END`,
        },
        // Reuse the original task id only for unstarted slots superseded by a later revision.
        setWhere: and(
          lt(task.revisionAt, r.effectiveAt),
          isNull(task.cancelledAt),
          isNull(task.ownerCompletedAt),
          sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,
        ),
      })
      .returning({ id: task.id });
  });
}

// Exact active identity uses the latest revision, not historical active rows.
function activeDuplicateId(r: Revision) {
  return sql<string | null>`(
    SELECT latest.schedule_id
    FROM schedule AS parent
    JOIN schedule_revision AS latest ON latest.schedule_id = parent.id
    WHERE parent.board_id = ${r.boardId}
      AND latest.project_id IS ${r.projectId}
      AND latest.title = ${r.title}
      AND latest.time_zone = ${r.timeZone}
      AND latest.frequency = ${r.frequency}
      AND latest.minute = ${r.minute}
      AND latest.hour IS ${r.hour}
      AND latest.iso_weekday IS ${r.isoWeekday}
      AND latest.month_day IS ${r.monthDay}
      AND latest.weekday_mask IS ${r.weekdayMask}
      AND latest.enabled = 1
      AND latest.effective_at = (
        SELECT max(revision.effective_at) FROM schedule_revision AS revision
        WHERE revision.schedule_id = latest.schedule_id
      )
    ORDER BY latest.effective_at, latest.schedule_id
    LIMIT 1
  )`;
}

function scheduleTiming(
  rule: ScheduleChange["rule"],
  prior?: Revision,
): Pick<Revision, "frequency" | "monthDay" | "weekdayMask" | "minute" | "hour" | "isoWeekday"> {
  if (!rule) {
    return {
      frequency: prior!.frequency,
      monthDay: prior!.monthDay,
      weekdayMask: prior!.weekdayMask,
      minute: prior!.minute,
      hour: prior!.hour,
      isoWeekday: prior!.isoWeekday,
    };
  }
  if (rule.frequency === "weekdays") {
    const days = rule.iso_weekdays ?? WORKDAY_WEEKDAYS;
    const mask = weekdaysToMask(days);
    if (mask === ALL_WEEKDAYS_MASK) {
      return { frequency: "daily", monthDay: null, weekdayMask: null, minute: rule.minute, hour: rule.hour, isoWeekday: null };
    }
    if ((mask & (mask - 1)) === 0) {
      return { frequency: "weekly", monthDay: null, weekdayMask: null, minute: rule.minute, hour: rule.hour, isoWeekday: days[0] };
    }
    return { frequency: "daily", monthDay: null, weekdayMask: mask, minute: rule.minute, hour: rule.hour, isoWeekday: null };
  }
  return {
    // Monthly still uses a daily wall-clock tuple, narrowed by monthDay.
    frequency: rule.frequency === "monthly" ? "daily" : rule.frequency,
    monthDay: rule.frequency === "monthly"
      ? (rule.day_of_month === "last" ? 0 : rule.day_of_month)
      : null,
    weekdayMask: null,
    minute: rule.minute,
    hour: "hour" in rule ? rule.hour : null,
    isoWeekday: "iso_weekday" in rule ? rule.iso_weekday : null,
  };
}

const previewSchema = scheduleFieldsSchema.pick({ rule: true, time_zone: true });
const ownerEditScheduleSchema = scheduleFieldsSchema.partial().extend({
  schedule_id: updateScheduleSchema.shape.schedule_id,
  version: updateScheduleSchema.shape.version,
  enabled: updateScheduleSchema.shape.enabled,
});

// Use the actual history, including the one-hour separation across revisions.
// No task, schedule, or revision is written for a preview.
export async function previewSchedule(
  db: TaskDatabase, actor: Actor, body: Record<string, unknown>, now = new Date(),
) {
  if (!actor.userId) forbidden();
  fields(body,"rule","time_zone","schedule_id","version");
  const parsed = previewSchema.safeParse({rule:body.rule,time_zone:body.time_zone});
  if (!parsed.success) bad();
  const {rule,time_zone} = parsed.data;
  let revisions: Revision[] = [];
  if ("schedule_id" in body || "version" in body) {
    const id = value(body.schedule_id,128);
    let history = (await histories(db,{boardId:actor.boardId,id})).get(id);
    if (!history) {
      const shared = await resolveScheduleHistoryForUser(db, actor, id);
      if (!shared) missing();
      if (!canEditProjectTasks(shared.projectAccess.role)) forbidden();
      history = shared.history;
    }
    revisions = history.revisions;
    const version = revisions.at(-1)!.effectiveAt.getTime();
    if (version !== body.version || version >= +now) conflict();
  }
  const draft = { ...scheduleTiming(rule), effectiveAt:now, enabled:true, timeZone:timeZone(time_zone) };
  const nextRunAt = nextRun([...revisions,draft],now);
  return {nextRunAt,skippedMonth:skippedMonth(draft,now,nextRunAt)};
}

export async function saveSchedule(
  db: TaskDatabase,
  actor: Actor,
  input: ScheduleChange,
  now = new Date(),
  ownerTarget?: string | AssigneeOverride,
  preloaded?: History,
  sharedProjectScope?: { userId: string; projectId: string; role?: ProjectMemberRole },
) {
  if (!actor.agentId && !ownerTarget) forbidden();
  let boardId = actor.boardId;
  let effectiveAgentId = actor.agentId;
  let sharedAgentAccess: AgentProjectAccess | undefined;
  let effectiveSharedScope = sharedProjectScope;
  const override: AssigneeOverride | undefined =
    typeof ownerTarget === "string"
      ? { assigneeKind: "agent", assigneeAgentId: ownerTarget, assigneeUserId: null, changedBy: ownerTarget }
      : ownerTarget;
  const edit = "schedule_id" in input;
  const id = edit ? input.schedule_id : randomUUID();
  let history: History | undefined;
  if (edit) {
    history = preloaded ?? (await histories(db, { boardId, id })).get(id);
    if (!history && actor.agentId && !override) {
      const shared = await resolveScheduleHistoryForAgent(db, actor, id);
      if (!shared) missing();
      if (!canEditProjectTasks(shared.projectAccess.role)) forbidden();
      history = shared.history;
      boardId = shared.projectAccess.boardId;
      effectiveAgentId = shared.projectAccess.effectiveAgentId;
      sharedAgentAccess = shared.projectAccess;
      effectiveSharedScope = {
        userId: shared.projectAccess.memberUserId,
        projectId: shared.projectAccess.projectId,
      };
    }
  } else {
    if (
      actor.agentId &&
      !override &&
      typeof input.project_id === "string" &&
      input.project_id.trim()
    ) {
      const projectAccess = await resolveAgentProjectAccess(db, actor, input.project_id.trim());
      if (!projectAccess) missing();
      if (projectAccess.shared) {
        if (!canEditProjectTasks(projectAccess.role)) forbidden();
        boardId = projectAccess.boardId;
        effectiveAgentId = projectAccess.effectiveAgentId;
        sharedAgentAccess = projectAccess;
        effectiveSharedScope = {
          userId: projectAccess.memberUserId,
          projectId: projectAccess.projectId,
        };
      }
    }
    history = { boardId, createdBy: effectiveAgentId ?? override!.changedBy, revisions: [] };
  }
  if (!history) missing();
  const prior = history.revisions.at(-1);
  if (effectiveAgentId) {
    const currentAgent = prior?.assigneeKind === "owner"
      ? null
      : (prior?.assigneeAgentId ?? history.createdBy);
    if (currentAgent !== effectiveAgentId) forbidden();
  }
  if (
    edit &&
    (prior?.effectiveAt.getTime() !== input.version ||
      input.version >= now.getTime())
  )
    conflict();
  const assigneeKind: "agent" | "owner" = override
    ? override.assigneeKind
    : (prior?.assigneeKind ?? "agent");
  const assigneeAgentId: string | null = assigneeKind === "owner"
    ? null
    : override
      ? override.assigneeAgentId
      : (prior?.assigneeAgentId ?? history.createdBy);
  const assigneeUserId: string | null = assigneeKind === "owner"
    ? override
      ? override.assigneeUserId
      : (prior?.assigneeUserId ?? null)
    : null;
  const changedBy = effectiveAgentId ?? override!.changedBy;
  const projectId =
    input.project_id === undefined
      ? (prior?.projectId ?? null)
      : input.project_id;
  if (effectiveSharedScope && projectId !== effectiveSharedScope.projectId) forbidden();
  if (input.project_id) {
    const [found] = await db
      .select({ id: project.id })
      .from(project)
      .where(
        and(
          eq(project.id, input.project_id),
          eq(project.boardId, boardId),
          isNull(project.archivedAt),
        ),
      );
    if (!found) {
      if (edit && !effectiveSharedScope && actor.agentId) {
        const sharedTarget = await resolveAgentProjectAccess(db, actor, input.project_id);
        if (sharedTarget?.shared) {
          throw new TaskError(
            403,
            "既存の定期予定は共有プロジェクトへ移動できません。共有プロジェクトを指定して新しく作成してください。",
          );
        }
      }
      missing();
    }
  }
  if ("description" in input)
    bad("定期予定の本文は description ではなく brief で指定してください。");
  let structuredBrief = prior?.structuredBrief ?? null;
  let description = prior?.description ?? "";
  if (!edit || input.brief !== undefined) {
    const brief = briefSchema.safeParse(input.brief);
    if (!brief.success)
      bad("目的・作業・完了条件を指定してください: " + brief.error.issues.map((issue) =>
        `${issue.path.join(".")} ${issue.message}`).join(" / "));
    structuredBrief = brief.data;
    description = briefText(brief.data);
  }
  const normalizedInputWorkflow: ScheduleWorkflow | undefined = input.workflow
    ? input.workflow.stages?.length
      ? {
          overlap: input.workflow.overlap,
          depends_on: input.workflow.depends_on,
          steps: [],
          stages: normalizeWorkflowStages(input.workflow),
        }
      : input.workflow
    : undefined;
  const effectiveWorkflow = normalizedInputWorkflow ?? prior?.workflow ?? null;
  if (assigneeKind === "owner" && countWorkflowLanes(effectiveWorkflow) > 0)
    bad("自分担当の定期タスクでは子タスクの実行順は設定できません。");
  let delegationGuard: SQL | undefined;
  let stepGuard: SQL | undefined;
  if (normalizedInputWorkflow) {
    const ids = workflowAgentIds(normalizedInputWorkflow);
    // Replacing the entire workflow can also remove an existing delegation.
    // Timing-only updates omit workflow and preserve the stored assignments.
    // Preserving the exact steps/stages and agent assignments lets an assigned agent update
    // step_starts / lane.start / overlap / depends_on without needing assignScheduleSteps permission.
    const preservesStepDelegations = Boolean(prior?.workflow && sameStepDelegations(prior.workflow, normalizedInputWorkflow));
    if (effectiveAgentId && !preservesStepDelegations && (ids.some(id => id !== effectiveAgentId) ||
      workflowAgentIds(prior?.workflow).some(id => id !== effectiveAgentId))) {
      const permission = stepPermission(db, boardId, effectiveAgentId);
      if (!(await permission).length) forbidden();
      delegationGuard = exists(permission);
    }
    if (ids.length) {
      const eligible = db.select({ id: agent.id }).from(agent).where(and(
        activeAgentsOnBoard(boardId), inArray(agent.id, ids),
      ));
      const active = await eligible;
      stepGuard = sql`(SELECT count(*) FROM (${eligible})) = ${ids.length}`;
      if (active.length !== ids.length) bad("子タスクの担当には同じボードの有効なAIを指定してください。");
    }
  }
  if (sharedAgentAccess && !edit) {
    const ensured = await ensureProxyAgent(
      db,
      sharedAgentAccess.boardId,
      sharedAgentAccess.projectId,
      actor.agentId!,
      sharedAgentAccess.memberUserId,
      now,
    );
    if (!ensured) forbidden();
  }
  const rule = input.rule;
  const timing = scheduleTiming(rule, prior);
  if (effectiveWorkflow?.stages?.length) {
    const stageStartError = validateStageStarts(effectiveWorkflow.stages, timing);
    if (stageStartError) bad(stageStartError);
  } else if (effectiveWorkflow?.step_starts) {
    if (effectiveWorkflow.step_starts.length !== effectiveWorkflow.steps.length)
      bad("子タスクの開始タイミングの件数が工程数と一致していません。");
    const stepStartError = validateStepStarts(effectiveWorkflow.step_starts, timing);
    if (stepStartError) bad(stepStartError);
  }
  const revision: Revision = {
    scheduleId: id,
    boardId,
    changedBy,
    ownerEdited: Boolean(actor.userId),
    assigneeKind,
    assigneeAgentId,
    assigneeUserId,
    workflow: effectiveWorkflow,
    effectiveAt: now,
    projectId,
    enabled: edit ? (input.enabled ?? prior!.enabled) : true,
    title: value(input.title ?? prior?.title, 160),
    description,
    structuredBrief,
    timeZone: timeZone(value(input.time_zone ?? prior?.timeZone, 100)),
    ...timing,
  };
  const resuming = Boolean(edit && !prior!.enabled && revision.enabled);
  const prerequisites = [...new Set(effectiveWorkflow?.depends_on ?? [])];
  const prerequisiteError = () =>
    bad("同じボードの中止されていない通常の親タスクを指定してください。");
  let prerequisiteGuard: SQL | undefined;
  if (prerequisites.length && (input.workflow || resuming)) {
    const eligiblePrerequisites = db.select({ id: task.id }).from(task).where(and(
      inArray(task.id, prerequisites), eq(task.boardId, boardId), isNull(task.scheduleId),
      isNull(task.cancelledAt), isNull(task.parentId), eq(task.assignedToOwner, false),
      effectiveSharedScope ? eq(task.projectId, effectiveSharedScope.projectId) : undefined,
    ));
    const found = await eligiblePrerequisites;
    if (found.length !== prerequisites.length) prerequisiteError();
    prerequisiteGuard = sql`(SELECT count(*) FROM (${eligiblePrerequisites})) = ${prerequisites.length}`;
  }
  const serialBlockSql =
    edit &&
    revision.enabled &&
    assigneeKind === "agent" &&
    effectiveWorkflow?.overlap === "serial"
      ? sql`EXISTS (
          SELECT 1
          FROM task t
          WHERE t.board_id = ${boardId}
            AND t.schedule_id = ${id}
            AND t.cancelled_at IS NULL
            AND (
              (t.scheduled_at < ${now.getTime()} AND (t.owner_completed_at IS NOT NULL OR t.assigned_to_owner = 1))
              OR (t.scheduled_at >= ${now.getTime()} AND t.assigned_to_owner = 1 AND t.assignment_version > 0 AND t.owner_completed_at IS NULL)
            )
            AND NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = t.id)
            AND t.revision_at = (
              SELECT r.effective_at
              FROM schedule_revision r
              WHERE r.schedule_id = t.schedule_id
                AND r.effective_at <= t.scheduled_at
              ORDER BY r.effective_at DESC
              LIMIT 1
            )
            AND EXISTS (
              SELECT 1
              FROM schedule_revision r
              WHERE r.schedule_id = t.schedule_id
                AND r.effective_at = t.revision_at
                AND r.enabled = 1
            )
        )`
      : undefined;
  const serialDeadlockError = () =>
    new TaskError(
      409,
      "完了済みの人担当回が残っている直列定期タスクは、そのまま AI 担当へ切り替えられません。実行順を「並行」に変更するか、新しい定期予定を作成してください。",
    );
  if (serialBlockSql) {
    const [blocked] = await db
      .select({ ok: sql<number>`1` })
      .from(board)
      .where(and(eq(board.id, boardId), serialBlockSql))
      .limit(1);
    if (blocked) throw serialDeadlockError();
  }
  const serialGuard = serialBlockSql ? sql`NOT (${serialBlockSql})` : undefined;

  const revivableDates = resuming
    ? await db
        .select({ scheduledAt: task.scheduledAt })
        .from(task)
        .where(
          and(
            eq(task.boardId, boardId),
            eq(task.scheduleId, id),
            isNull(task.cancelledAt),
            isNull(task.ownerCompletedAt),
            lt(task.scheduledAt, now),
            sql`NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = ${task.id})`,
            sql`${task.revisionAt} = (
              SELECT r.effective_at
              FROM schedule_revision r
              WHERE r.schedule_id = ${task.scheduleId}
                AND r.effective_at <= ${task.scheduledAt}
              ORDER BY r.effective_at DESC
              LIMIT 1
            )`,
            sql`EXISTS (
              SELECT 1
              FROM schedule_revision r
              WHERE r.schedule_id = ${task.scheduleId}
                AND r.effective_at = ${task.revisionAt}
                AND r.enabled = 1
            )`,
          ),
        )
    : [];
  const revivableMonths = new Map<string, { startMs: number; endMs: number }>();
  for (const row of revivableDates) {
    if (!row.scheduledAt) continue;
    const bounds = jstMonthBounds(row.scheduledAt);
    revivableMonths.set(bounds.month, { startMs: bounds.startMs, endMs: bounds.endMs });
  }
  const revivableMonthWindows = [...revivableMonths.values()].map(({ startMs, endMs }) => ({
    startMs,
    endMs,
    revivableEndMs: Math.min(endMs, now.getTime()),
  }));
  const resumeQuotaGuard = revivableMonthWindows.length
    ? (() => {
        const limitSql = boardPlanLimitSql(boardId, "monthlyScheduledTasksLimit");
        const monthStartSql = sql`CAST(json_extract(m.value, '$.startMs') AS INTEGER)`;
        const monthEndSql = sql`CAST(json_extract(m.value, '$.endMs') AS INTEGER)`;
        const revivableEndSql = sql`CAST(json_extract(m.value, '$.revivableEndMs') AS INTEGER)`;
        const countSql = monthlyScheduledTaskCountSql(boardId, monthStartSql, monthEndSql);
        const revivableInMonthSql = sql`(
          SELECT count(*)
          FROM task t
          WHERE t.board_id = ${boardId}
            AND t.schedule_id = ${id}
            AND t.cancelled_at IS NULL
            AND t.owner_completed_at IS NULL
            AND t.scheduled_at >= ${monthStartSql}
            AND t.scheduled_at < ${revivableEndSql}
            AND NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = t.id)
            AND t.revision_at = (
              SELECT r.effective_at
              FROM schedule_revision r
              WHERE r.schedule_id = t.schedule_id
                AND r.effective_at <= t.scheduled_at
              ORDER BY r.effective_at DESC
              LIMIT 1
            )
            AND EXISTS (
              SELECT 1
              FROM schedule_revision r
              WHERE r.schedule_id = t.schedule_id
                AND r.effective_at = t.revision_at
                AND r.enabled = 1
            )
        )`;
        return sql`(${limitSql} IS NULL OR NOT EXISTS (
          SELECT 1
          FROM json_each(${JSON.stringify(revivableMonthWindows)}) AS m
          WHERE ${countSql} + ${revivableInMonthSql} > ${limitSql}
        ))`;
      })()
    : undefined;
  const resumeQuotaError = () =>
    new TaskError(
      429,
      "現在のプランでは今月の定期タスク自動作成数の上限に達しているため再開できません。不要な予定を整理するか、プラン画面からプランを変更してください。",
    );
  if (resumeQuotaGuard) {
    const [allowed] = await db
      .select({ ok: sql<number>`1` })
      .from(board)
      .where(and(eq(board.id, boardId), resumeQuotaGuard))
      .limit(1);
    if (!allowed) throw resumeQuotaError();
  }

  history.revisions.push(revision);
  const end = dayStart(jstDate(now)) + DAY;
  const slots = children(db, history, now.getTime(), end, now, false, resuming);
  const sharedGuard = sharedAgentAccess
    ? proxyAgentActiveSql(
        effectiveAgentId!,
        boardId,
        sharedAgentAccess.projectId,
        sharedAgentAccess.memberUserId,
        actor.agentId!,
        "edit",
      )
    : effectiveSharedScope
      ? projectAccessExistsSql(
          effectiveSharedScope.userId,
          boardId,
          effectiveSharedScope.projectId,
          "edit",
        )
      : undefined;
  const assigneeGuard =
    override?.checkAssigneeGuard && assigneeKind === "owner" && assigneeUserId !== null
      ? assignableMemberExistsSql(assigneeUserId, boardId, projectId)
      : override?.assigneeKind === "agent" && override.agentGuardSql
        ? override.agentGuardSql
        : undefined;
  const writeGuard = and(
    sharedGuard,
    assigneeGuard,
    delegationGuard,
    stepGuard,
    prerequisiteGuard,
    serialGuard,
    resumeQuotaGuard,
  );
  // Recheck the version (and live shared edit role / assignable member / proxy agent) inside the batch.
  // On mismatch the append-only trigger or NOT NULL constraint rolls back the revision and all its children.
  const append = db.insert(scheduleRevision).values({
    ...revision,
    effectiveAt: edit
      ? writeGuard
        ? sql`CASE WHEN (SELECT max(effective_at) FROM schedule_revision WHERE schedule_id=${id})=${input.version} AND ${writeGuard} THEN ${now.getTime()} ELSE ${input.version} END`
        : sql`CASE WHEN (SELECT max(effective_at) FROM schedule_revision WHERE schedule_id=${id})=${input.version} THEN ${now.getTime()} ELSE ${input.version} END`
      : now,
  });
  const duplicate = activeDuplicateId(revision);
  const summaryBoardId = effectiveSharedScope ? "" : boardId;
  const sharedRoles = sharedAgentAccess
    ? new Map<string, ProjectMemberRole>([
        [sharedAgentAccess.projectId, sharedAgentAccess.role as ProjectMemberRole],
      ])
    : effectiveSharedScope
      ? new Map<string, ProjectMemberRole>([
          [effectiveSharedScope.projectId, effectiveSharedScope.role ?? "editor"],
        ])
      : undefined;
  try {
    if (edit) await db.batch([append, ...slots]);
    else
      await db.batch([
        db.insert(schedule).values({
          // A duplicate ID intentionally fails the first INSERT. This check lives
          // inside the atomic batch so two agents racing cannot both create slots.
          id: sql`coalesce(${duplicate}, ${id})`,
          boardId: writeGuard
            ? sql<string>`CASE WHEN ${writeGuard} THEN ${boardId} ELSE NULL END`
            : boardId,
          createdBy: changedBy,
          createdAt: now,
        }),
        append,
        ...slots,
      ]);
  } catch (error) {
    const cause =
      error instanceof Error ? String(error.cause ?? error.message) : "";
    if (
      (edit && cause.includes("invalid revision order")) ||
      (!edit && writeGuard && cause.includes("NOT NULL constraint failed"))
    ) {
      if (sharedAgentAccess) {
        const fresh = await resolveAgentProjectAccess(db, actor, sharedAgentAccess.projectId);
        if (!fresh || fresh.boardId !== boardId) missing();
        if (!canEditProjectTasks(fresh.role)) forbidden();
        const [activeProxy] = await db
          .select({ id: agent.id })
          .from(agent)
          .where(and(eq(agent.id, effectiveAgentId!), eq(agent.boardId, boardId), sharedGuard!))
          .limit(1);
        if (!activeProxy) forbidden();
      } else if (effectiveSharedScope) {
        const fresh = await resolveProjectAccess(
          db,
          { boardId: "", userId: effectiveSharedScope.userId },
          effectiveSharedScope.projectId,
        );
        if (!fresh || fresh.boardId !== boardId) missing();
        if (!canEditProjectTasks(fresh.role)) forbidden();
      }
      if (assigneeGuard && assigneeUserId) {
        const assignable = await resolveAssignableUser(db, boardId, projectId, assigneeUserId);
        if (!assignable) forbidden();
      }
      if (prerequisiteGuard) {
        const [prereqsOk] = await db
          .select({ ok: sql<number>`1` })
          .from(board)
          .where(and(eq(board.id, boardId), prerequisiteGuard))
          .limit(1);
        if (!prereqsOk) prerequisiteError();
      }
      if (serialBlockSql) {
        const [blocked] = await db
          .select({ ok: sql<number>`1` })
          .from(board)
          .where(and(eq(board.id, boardId), serialBlockSql))
          .limit(1);
        if (blocked) throw serialDeadlockError();
      }
      if (resumeQuotaGuard) {
        const [allowed] = await db
          .select({ ok: sql<number>`1` })
          .from(board)
          .where(and(eq(board.id, boardId), resumeQuotaGuard))
          .limit(1);
        if (!allowed) throw resumeQuotaError();
      }
      conflict();
    }
    if (
      !edit &&
      /UNIQUE constraint failed: schedule(?:\.board_id, schedule)?\.id(?:\b|$)/.test(cause)
    ) {
      const [match] = await db
        .select({ id: duplicate })
        .from(board)
        .where(eq(board.id, boardId));
      if (match?.id) {
        const existing = (await histories(db, { boardId, id: match.id })).get(
          match.id,
        );
        const latest = existing?.revisions.at(-1);
        // Re-read the committed record without ever overwriting its settings.
        if (
          existing &&
          latest?.enabled &&
          latest.projectId === revision.projectId &&
          latest.title === revision.title &&
          latest.timeZone === revision.timeZone &&
          latest.frequency === revision.frequency &&
          latest.minute === revision.minute &&
          latest.hour === revision.hour &&
          latest.isoWeekday === revision.isoWeekday &&
          latest.monthDay === revision.monthDay &&
          latest.weekdayMask === revision.weekdayMask
        ) {
          const sharedOwnerId =
            effectiveSharedScope && latest.assigneeKind === "owner" && !latest.assigneeUserId
              ? (await db.select({ ownerId: board.ownerId }).from(board).where(eq(board.id, boardId)).limit(1))[0]?.ownerId
              : undefined;
          const [names, visibleDependsOn, activeMemberKeys] = await Promise.all([
            resolveUserDisplayNames(db, [latest.assigneeUserId, sharedOwnerId]),
            loadVisibleScheduleDependsOn(db, [existing], summaryBoardId),
            loadActiveScheduleMemberKeys(db, [{ revision: latest }]),
          ]);
          const sharedOwnerNames =
            sharedOwnerId && latest.projectId && names.has(sharedOwnerId)
              ? new Map([[latest.projectId, names.get(sharedOwnerId)!]])
              : undefined;
          return {
            ...summary(
              existing,
              now,
              summaryBoardId,
              sharedRoles,
              actor.userId,
              names,
              sharedOwnerNames,
              visibleDependsOn,
              activeMemberKeys,
            ),
            duplicate: true as const,
          };
        }
      }
      // An intervening edit/stop may change the match. Do not retry a write here.
      conflict();
    }
    throw error;
  }
  const sharedOwnerId =
    effectiveSharedScope && assigneeKind === "owner" && !assigneeUserId
      ? (await db.select({ ownerId: board.ownerId }).from(board).where(eq(board.id, boardId)).limit(1))[0]?.ownerId
      : undefined;
  const [names, visibleDependsOn, activeMemberKeys] = await Promise.all([
    resolveUserDisplayNames(db, [assigneeUserId, sharedOwnerId]),
    loadVisibleScheduleDependsOn(db, [history], summaryBoardId),
    loadActiveScheduleMemberKeys(db, [{ revision }]),
  ]);
  const sharedOwnerNames =
    sharedOwnerId && projectId && names.has(sharedOwnerId)
      ? new Map([[projectId, names.get(sharedOwnerId)!]])
      : undefined;
  return summary(
    history,
    now,
    summaryBoardId,
    sharedRoles,
    actor.userId,
    names,
    sharedOwnerNames,
    visibleDependsOn,
    activeMemberKeys,
  );
}

export async function generateDay(
  db: TaskDatabase,
  date: string,
  now = new Date(),
  cursor?: string,
) {
  const start = dayStart(date);
  const end = start + DAY;
  const before = new Date(end);
  // Keyset paging doesn't preload every tenant's revision history, and a
  // failed schedule still consumes one position. IDs are immutable.
  const page = await db
    .select({ id: schedule.id })
    .from(schedule)
    .innerJoin(board, eq(board.id, schedule.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(and(
      isNull(userRestriction.userId),
      lt(schedule.createdAt, before),
      cursor === undefined ? undefined : gt(schedule.id, cursor),
      // Ignore schedules disabled for the entire target day, while still
      // retrying older days according to their historical revisions.
      sql`(
        (SELECT prior.enabled FROM schedule_revision prior
          WHERE prior.schedule_id = ${schedule.id} AND prior.effective_at <= ${start}
          ORDER BY prior.effective_at DESC LIMIT 1) = 1
        OR EXISTS (
          SELECT 1 FROM schedule_revision r
          WHERE r.schedule_id = ${schedule.id} AND r.enabled = 1
            AND r.effective_at > ${start} AND r.effective_at < ${end}
        )
      )`,
    ))
    .orderBy(asc(schedule.id))
    .limit(sweepPageSize + 1);
  const items = page.slice(0, sweepPageSize);
  const preloaded = items.length
    ? await histories(db, { before, ids: items.map((item) => item.id) })
    : new Map<string, History>();
  let written = 0;
  let failed = 0;
  for (const { id } of items) {
    try {
      const history = preloaded.get(id);
      if (!history) continue;
      const [first, ...rest] = children(db, history, start, end, now, true);
      if (first) {
        const results = await db.batch([first, ...rest]);
        for (const changes of results) written += changes.length;
      }
    } catch {
      // Do not leak schedule titles, task text, IDs or database errors. The
      // aggregate failure is surfaced after unrelated schedules are attempted.
      failed++;
    }
  }
  const nextCursor = page.length > sweepPageSize ? items.at(-1)!.id : null;
  return { date, written, failed, nextCursor };
}

export async function manageSchedule(
  db: TaskDatabase,
  actor: Actor,
  body: Record<string, unknown>,
  now = new Date(),
) {
  if (!actor.userId) forbidden();
  const { agentId, assignee, assigneeUserId: rawAssigneeUserId, ...rest } = body;
  if (assignee !== undefined && assignee !== "owner" && assignee !== "agent")
    bad("担当の設定を確認してください。");
  const hasRequestedUserId = rawAssigneeUserId !== undefined && rawAssigneeUserId !== null;
  const requestedUserId = hasRequestedUserId ? value(rawAssigneeUserId, 128) : null;
  if (hasRequestedUserId && assignee === "agent")
    bad("担当 AI と人の担当は同時に指定できません。");
  if ((assignee === "owner" || hasRequestedUserId) && agentId !== undefined && agentId !== null)
    bad("担当 AI と自分担当は同時に指定できません。");
  if (rawAssigneeUserId === null && assignee === undefined && agentId === undefined)
    bad("担当の設定を確認してください。");
  if (agentId === null && assignee !== "owner" && !hasRequestedUserId)
    bad("有効な担当 AI を選択してください。");
  const toHuman = assignee === "owner" || hasRequestedUserId;
  const edit = "schedule_id" in rest;
  const parsed = (edit ? ownerEditScheduleSchema : createScheduleSchema).safeParse(rest);
  if (!parsed.success) {
    const specific = parsed.error.issues.find(
      (issue) => issue.message.startsWith("子タスク") || issue.message.startsWith("開始時刻"),
    );
    bad(specific?.message ?? "予定、目的、作業、完了条件と工程の入力を確認してください。");
  }
  const input = parsed.data;
  const hasAssigneeChange =
    assignee !== undefined || agentId !== undefined || rawAssigneeUserId !== undefined;
  if (edit && Object.keys(input).length <= 2 && !hasAssigneeChange)
    bad("変更する項目を指定してください。");

  async function resolveActiveAgent(
    raw: unknown,
    targetBoardId = actor.boardId,
    effectiveProjectId: string | null = null,
  ) {
    const resolved = await resolveAssignableProjectAgent(
      db,
      targetBoardId,
      effectiveProjectId,
      value(raw, 128),
    );
    if (!resolved) missing();
    return resolved;
  }

  async function resolveHumanTarget(
    targetBoardId: string,
    effectiveProjectId: string | null,
    targetUserId: string | null,
  ): Promise<AssigneeOverride> {
    const sentinel = await ensureOwnerAgent(db, targetBoardId);
    if (!targetUserId) {
      return {
        assigneeKind: "owner",
        assigneeAgentId: null,
        assigneeUserId: null,
        changedBy: sentinel,
        checkAssigneeGuard: false,
      };
    }
    const resolved = await resolveAssignableUser(db, targetBoardId, effectiveProjectId, targetUserId);
    if (!resolved) forbidden();
    return {
      assigneeKind: "owner",
      assigneeAgentId: null,
      assigneeUserId: resolved.isBoardOwner ? null : resolved.userId,
      changedBy: sentinel,
      checkAssigneeGuard: !resolved.isBoardOwner,
    };
  }

  if ("schedule_id" in input) {
    let current = (await histories(db, { boardId: actor.boardId, id: input.schedule_id })).get(input.schedule_id);
    let targetBoardId = actor.boardId;
    let sharedProjectScope: { userId: string; projectId: string; role: ProjectMemberRole } | undefined;
    if (!current) {
      const shared = await resolveScheduleHistoryForUser(db, actor, input.schedule_id);
      if (!shared) missing();
      if (!canEditProjectTasks(shared.projectAccess.role)) forbidden();
      current = shared.history;
      targetBoardId = shared.projectAccess.boardId;
      sharedProjectScope = {
        userId: actor.userId,
        projectId: shared.projectAccess.projectId,
        role: shared.projectAccess.role as ProjectMemberRole,
      };
    }
    const prior = current.revisions.at(-1)!;
    if (sharedProjectScope && assignee === "owner" && !requestedUserId) forbidden();
    const effectiveProjectId =
      input.project_id === undefined ? (prior.projectId ?? null) : input.project_id;
    if (sharedProjectScope && effectiveProjectId !== sharedProjectScope.projectId) forbidden();
    if (!sharedProjectScope && input.project_id) {
      const targetProjectAccess = await resolveProjectAccess(db, actor, input.project_id);
      if (targetProjectAccess && targetProjectAccess.boardId !== actor.boardId) {
        throw new TaskError(
          403,
          "既存の定期予定は共有プロジェクトへ移動できません。共有プロジェクトを指定して新しく作成してください。",
        );
      }
    }
    let target: AssigneeOverride;
    if (toHuman) {
      target = await resolveHumanTarget(targetBoardId, effectiveProjectId, requestedUserId);
    } else if (agentId !== undefined && agentId !== null) {
      const resolved = await resolveActiveAgent(agentId, targetBoardId, effectiveProjectId);
      target = {
        assigneeKind: "agent",
        assigneeAgentId: resolved.agentId,
        assigneeUserId: null,
        changedBy: resolved.agentId,
        agentGuardSql: resolved.guardSql,
      };
    } else if (assignee === "agent") {
      bad("有効な担当 AI を選択してください。");
    } else if (prior.assigneeKind === "owner") {
      const sentinel = await ensureOwnerAgent(db, targetBoardId);
      const projectChanged =
        input.project_id !== undefined && input.project_id !== prior.projectId;
      if (prior.assigneeUserId && projectChanged) {
        target = await resolveHumanTarget(targetBoardId, effectiveProjectId, prior.assigneeUserId);
      } else {
        target = {
          assigneeKind: "owner",
          assigneeAgentId: null,
          assigneeUserId: prior.assigneeUserId ?? null,
          changedBy: sentinel,
          checkAssigneeGuard: false,
        };
      }
    } else {
      const id = prior.assigneeAgentId ?? current.createdBy;
      const projectChanged =
        input.project_id !== undefined && input.project_id !== prior.projectId;
      if (projectChanged) {
        const [agentRow] = await db
          .select({ sourceAgentId: agent.sourceAgentId, proxyProjectId: agent.proxyProjectId })
          .from(agent)
          .where(and(eq(agent.id, id), eq(agent.boardId, targetBoardId)))
          .limit(1);
        if (agentRow?.sourceAgentId && agentRow.proxyProjectId !== effectiveProjectId) {
          forbidden();
        }
      }
      target = { assigneeKind: "agent", assigneeAgentId: id, assigneeUserId: null, changedBy: prior.changedBy };
    }
    const saved = await saveSchedule(
      db,
      sharedProjectScope ? { boardId: targetBoardId, userId: actor.userId } : actor,
      input,
      now,
      target,
      current,
      sharedProjectScope,
    );
    return sharedProjectScope ? { ...saved, sharedProject: true, canEdit: true } : saved;
  }

  let targetBoardId = actor.boardId;
  let sharedProjectScope: { userId: string; projectId: string; role: ProjectMemberRole } | undefined;
  if (input.project_id) {
    const projectAccess = await resolveProjectAccess(db, actor, input.project_id);
    if (!projectAccess) missing();
    if (projectAccess.boardId !== actor.boardId) {
      if (!canEditProjectTasks(projectAccess.role)) forbidden();
      targetBoardId = projectAccess.boardId;
      sharedProjectScope = {
        userId: actor.userId,
        projectId: projectAccess.projectId,
        role: projectAccess.role as ProjectMemberRole,
      };
    }
  }
  if (sharedProjectScope && assignee === "owner" && !requestedUserId) forbidden();
  if (toHuman) {
    const target = await resolveHumanTarget(targetBoardId, input.project_id ?? null, requestedUserId);
    const saved = await saveSchedule(
      db,
      sharedProjectScope ? { boardId: targetBoardId, userId: actor.userId } : actor,
      input,
      now,
      target,
      undefined,
      sharedProjectScope,
    );
    return sharedProjectScope ? { ...saved, sharedProject: true, canEdit: true } : saved;
  }
  const resolved = await resolveActiveAgent(agentId, targetBoardId, input.project_id ?? null);
  const saved = await saveSchedule(
    db,
    sharedProjectScope ? { boardId: targetBoardId, userId: actor.userId } : actor,
    input,
    now,
    {
      assigneeKind: "agent",
      assigneeAgentId: resolved.agentId,
      assigneeUserId: null,
      changedBy: resolved.agentId,
      agentGuardSql: resolved.guardSql,
    },
    undefined,
    sharedProjectScope,
  );
  return sharedProjectScope ? { ...saved, sharedProject: true, canEdit: true } : saved;
}

export type ScheduleCalendarEntry = {
  kind: "task" | "planned";
  status: string;
  scheduleId: string;
  taskId: string | null;
  projectId: string | null;
  title: string;
  date: string;
  time: string;
  scheduledAt: string;
  frequency: "hourly" | "daily" | "weekdays" | "weekly" | "monthly";
  assignedToOwner: boolean;
  assignedToMe: boolean;
  assignedUserId: string | null;
  assignedUserName: string | null;
  agentName: string | null;
  sharedProject: boolean;
  canEdit: boolean;
};

function revisionFrequency(r: Revision): ScheduleCalendarEntry["frequency"] {
  if (r.weekdayMask !== null) return "weekdays";
  if (r.monthDay !== null) return "monthly";
  return r.frequency;
}

function jstParts(ms: number) {
  const iso = new Date(ms + 9 * HOUR).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

export async function scheduleCalendar(
  db: TaskDatabase,
  actor: Actor,
  query: { month?: string | null },
  now = new Date(),
) {
  if (!actor.userId) forbidden();
  const rawMonth = query.month?.trim() || jstDate(now).slice(0, 7);
  const match = /^(\d{4})-(\d{2})$/.exec(rawMonth);
  if (!match) bad("表示月は YYYY-MM 形式で指定してください。");
  const year = Number(match[1]);
  const monthNum = Number(match[2]);
  if (year < 2000 || year > 2100 || monthNum < 1 || monthNum > 12)
    bad("表示月は 2000-01 から 2100-12 の範囲で指定してください。");

  const monthStart = dayStart(`${rawMonth}-01`);
  const nextYear = monthNum === 12 ? year + 1 : year;
  const nextMonth = monthNum === 12 ? 1 : monthNum + 1;
  const nextMonthStart = dayStart(`${nextYear}-${String(nextMonth).padStart(2, "0")}-01`);
  const rangeStart = monthStart - 7 * DAY;
  const rangeEnd = nextMonthStart + 7 * DAY;

  const [ownRows, sharedProjectRows] = await db.batch([
    scheduleHistoriesQuery(db, { boardId: actor.boardId }),
    listUserSharedProjectsQuery(db, actor.userId),
  ]);
  const shared = hydrateSharedProjects(sharedProjectRows);
  const sharedRows = shared.length ? await sharedScheduleHistoriesQuery(db, shared) : [];
  const sharedProjectIds = new Set(shared.map((s) => s.projectId));
  const sharedRoleByProject = new Map(shared.map((s) => [s.projectId, s.role]));
  const groups = groupHistories([...ownRows, ...sharedRows]);
  const scheduleIds = [...groups.keys()];

  const days: Record<string, ScheduleCalendarEntry[]> = {};
  const pushEntry = (entry: ScheduleCalendarEntry) => {
    const bucket = days[entry.date] ?? [];
    bucket.push(entry);
    days[entry.date] = bucket;
  };

  if (scheduleIds.length) {
    const boardIds = [...new Set([actor.boardId, ...shared.map((s) => s.boardId)])];
    const [agentRows, taskRows] = await db.batch([
      db
        .select({
          id: agent.id,
          name: agent.name,
          proxyProjectId: agent.proxyProjectId,
          active: sql<number>`CASE WHEN ${agent.disabledAt} IS NULL AND ${proxyRowValidSql("agent", sql`agent.board_id`, sql`agent.proxy_project_id`)} THEN 1 ELSE 0 END`.as("agent_active"),
        })
        .from(agent)
        .where(inJsonArray(agent.boardId, boardIds)),
      db
        .select({
          id: task.id,
          boardId: task.boardId,
          projectId: task.projectId,
          scheduleId: task.scheduleId,
          scheduledAt: task.scheduledAt,
          title: task.title,
          assignedToOwner: task.assignedToOwner,
          assignedUserId: task.assignedUserId,
          assignedAgentId: task.assignedAgentId,
          ownerCompletedAt: task.ownerCompletedAt,
          cancelledAt: task.cancelledAt,
          status: taskState.status,
          candidateTaskId: taskCandidate.taskId,
        })
        .from(task)
        .innerJoin(taskState, eq(taskState.taskId, task.id))
        .leftJoin(taskCandidate, eq(taskCandidate.taskId, task.id))
        .where(
          and(
            inJsonArray(task.scheduleId, scheduleIds),
            gte(task.scheduledAt, new Date(rangeStart)),
            lt(task.scheduledAt, new Date(rangeEnd)),
          ),
        ),
    ]);
    const agentNames = new Map(agentRows.map((a) => [a.id, a.name]));
    const activeAgents = new Map(
      agentRows
        .filter((a) => Boolean(a.active))
        .map((a) => [a.id, { name: a.name, proxyProjectId: a.proxyProjectId }]),
    );

    const [userNames, activeMemberKeys] = await Promise.all([
      resolveUserDisplayNames(db, [
        ...taskRows.map((r) => r.assignedUserId),
        ...ownRows.map((r) => r.revision.assigneeUserId),
        ...sharedRows.map((r) => r.revision.assigneeUserId),
        ...shared
          .filter(
            (s) =>
              taskRows.some(
                (r) => r.projectId === s.projectId && r.assignedToOwner && !r.assignedUserId,
              ) ||
              sharedRows.some(
                (r) =>
                  r.revision.projectId === s.projectId &&
                  r.revision.assigneeKind === "owner" &&
                  !r.revision.assigneeUserId,
              ),
          )
          .map((s) => s.ownerId),
      ]),
      loadActiveScheduleMemberKeys(db, [...ownRows, ...sharedRows]),
    ]);
    const sharedOwnerNames = new Map(
      shared.flatMap((s) => {
        const name = userNames.get(s.ownerId);
        return name ? [[s.projectId, name] as const] : [];
      }),
    );

    const seen = new Set<string>();
    for (const row of taskRows) {
      if (!row.scheduleId || !row.scheduledAt) continue;
      const isShared = row.boardId !== actor.boardId;
      if (isShared && (!row.projectId || !sharedProjectIds.has(row.projectId))) continue;
      const history = groups.get(row.scheduleId);
      if (!history) continue;
      const latest = history.revisions.at(-1)!;
      const ms = row.scheduledAt.getTime();
      seen.add(`${row.scheduleId}:${ms}`);
      // Withdrawn pending runs are hidden from task detail and must not reappear as ghost planned entries.
      if (row.status === "pending" && !row.ownerCompletedAt && !row.cancelledAt && !row.candidateTaskId) {
        continue;
      }
      const { date, time } = jstParts(ms);
      const status = row.cancelledAt
        ? "cancelled"
        : row.ownerCompletedAt
          ? "completed"
          : row.status;
      const assignedToOwner = Boolean(row.assignedToOwner);
      const assignedUserId = assignedToOwner ? (row.assignedUserId ?? null) : null;
      const assignedToMe = Boolean(
        assignedToOwner && (assignedUserId ? assignedUserId === actor.userId : !isShared),
      );
      const assignedUserName = assignedToOwner
        ? assignedUserId
          ? (userNames.get(assignedUserId) ?? null)
          : isShared
            ? ((row.projectId && sharedOwnerNames.get(row.projectId)) || "所有者")
            : null
        : null;
      pushEntry({
        kind: "task",
        status,
        scheduleId: row.scheduleId,
        taskId: row.id,
        projectId: row.projectId,
        title: row.title,
        date,
        time,
        scheduledAt: row.scheduledAt.toISOString(),
        frequency: revisionFrequency(latest),
        assignedToOwner,
        assignedToMe,
        assignedUserId,
        assignedUserName,
        agentName: assignedToOwner ? null : (row.assignedAgentId ? (agentNames.get(row.assignedAgentId) ?? null) : null),
        sharedProject: isShared,
        canEdit: !isShared || canEditProjectTasks(sharedRoleByProject.get(row.projectId ?? "") ?? "viewer"),
      });
    }

    const futureStart = Math.max(rangeStart, dayStart(jstDate(now)));
    if (futureStart < rangeEnd) {
      for (const history of groups.values()) {
        if (!history.revisions.at(-1)!.enabled) continue;
        const isShared = history.boardId !== actor.boardId;
        for (const { at, revision: r } of occurrences(history.revisions, futureStart, rangeEnd)) {
          if (seen.has(`${r.scheduleId}:${at}`)) continue;
          if (isShared && (!r.projectId || !sharedProjectIds.has(r.projectId))) continue;
          const { date, time } = jstParts(at);
          const rawAssignedToOwner = r.assigneeKind === "owner";
          const rawAssignedUserId = rawAssignedToOwner ? (r.assigneeUserId ?? null) : null;
          const memberInvalid = Boolean(
            rawAssignedUserId &&
              activeMemberKeys &&
              (!r.projectId || !activeMemberKeys.has(`${history.boardId}:${r.projectId}:${rawAssignedUserId}`)),
          );
          const assignedToOwner = rawAssignedToOwner && !memberInvalid;
          const assignedUserId = assignedToOwner ? rawAssignedUserId : null;
          const sharedCanEdit =
            !isShared || canEditProjectTasks(sharedRoleByProject.get(r.projectId ?? "") ?? "viewer");
          const assignedToMe = Boolean(
            assignedToOwner &&
              sharedCanEdit &&
              (assignedUserId ? assignedUserId === actor.userId : !isShared),
          );
          const assignedUserName = assignedToOwner
            ? assignedUserId
              ? (userNames.get(assignedUserId) ?? null)
              : isShared
                ? ((r.projectId && sharedOwnerNames.get(r.projectId)) || "所有者")
                : null
            : null;
          const targetAgentId =
            assignedToOwner || memberInvalid ? null : (r.assigneeAgentId ?? history.createdBy);
          const activeTargetAgent = targetAgentId ? activeAgents.get(targetAgentId) : undefined;
          const resolvedAgentName =
            activeTargetAgent && (!activeTargetAgent.proxyProjectId || activeTargetAgent.proxyProjectId === r.projectId)
              ? activeTargetAgent.name
              : null;
          pushEntry({
            kind: "planned",
            status: "planned",
            scheduleId: r.scheduleId,
            taskId: null,
            projectId: r.projectId,
            title: r.title,
            date,
            time,
            scheduledAt: new Date(at).toISOString(),
            frequency: revisionFrequency(r),
            assignedToOwner,
            assignedToMe,
            assignedUserId,
            assignedUserName,
            agentName: resolvedAgentName,
            sharedProject: isShared,
            canEdit: sharedCanEdit,
          });
        }
      }
    }

    for (const bucket of Object.values(days)) {
      bucket.sort((a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title));
    }
  }

  return {
    month: rawMonth,
    today: jstDate(now),
    rangeStart: jstDate(new Date(rangeStart)),
    rangeEnd: jstDate(new Date(rangeEnd - 1)),
    days,
  };
}
