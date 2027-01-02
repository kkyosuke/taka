import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  inArray,
  isNull,
  isNotNull,
  lte,
  ne,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  parseTaskStartAt,
  priorities,
  validateStartAtAgainstDueOn,
  type statuses,
} from "@taka/mcp/task-values";
import {
  briefSchema,
  briefText,
  inheritReportLinks,
  reportSchema,
  reportText,
  type StructuredBrief,
} from "@taka/mcp/authoring";
import { isReviewQuestion } from "@taka/mcp/reply-options";
import {
  countWorkflowLanes,
  normalizeWorkflowStages,
  taskWorkflowSchema,
  workflowAgentIds,
  workflowLaneStepIndex,
  type ScheduleWorkflow,
  type TaskWorkflow,
} from "@taka/mcp/schedules";
import { activeAgentOnBoard, activeAgentsOnBoard, inJsonArray, priorityOrder, readyCandidate, unblockedTaskSql, type TaskDatabase } from "../db/queries.ts";
import { user } from "../db/schema/auth.ts";
import { agent, agentCredential, agentIcon, board, project } from "../db/schema/board.ts";
import { mcpGrant } from "../db/schema/oauth.ts";
import { pushSubscription } from "../db/schema/operations.ts";
import { snooze } from "../db/schema/snooze.ts";
import { projectMemberPreference, userTaskSnooze } from "../db/schema/sharing.ts";
import { deletedRequest, task, taskState, taskEvent, taskCandidate, type HayateDecision } from "../db/schema/task.ts";
import { scheduleRevision } from "../db/schema/schedule.ts";
import { attachmentCleanup, revisionImage, taskAttachment, taskDocument } from "../db/schema/attachment.ts";
import { attachmentScope } from "../attachments/access.ts";
import type { AttachmentBucket } from "../attachments/storage.ts";
import { taskNumber } from "../db/schema/task-number.ts";
import {
  canEditProjectTasks,
  canManageProject,
  memberDisplayName,
  type ProjectAccessRole,
  type ProjectMemberRole,
} from "../../shared/sharing.ts";
import { projectTodoVisible } from "../notifications/preferences.ts";
import { allowsAttachmentStorageChange, resolveBoardPlan, resolveLiveVoicePolicy } from "../plans/policy.ts";
import { boardPlanLimitSql, boardPlanLiveUsageQuery, boardPlanQuery, planIdFromRow } from "../plans/service.ts";
import { HOUR, jstDate, dayStart, resolveStepStartAt } from "../schedules/clock.ts";
import {
  sameStepDelegations,
  scheduleHistoriesQuery,
  sharedScheduleHistoriesQuery,
  stepPermission,
  summarizeScheduleRows,
} from "../schedules/service.ts";
import {
  assignableMemberExistsSql,
  ensureProxyAgent,
  hydrateAgentSharedProjects,
  hydrateSharedProjects,
  listAgentSharedProjectsQuery,
  listAssignableAgentsByProject,
  listAssignableMembersByProject,
  listUserSharedProjectsQuery,
  projectAccessExistsSql,
  proxyAgentActiveSql,
  proxyAgentId,
  proxyAgentsForBoardsQuery,
  proxyRowValidSql,
  resolveAgentProjectAccess,
  resolveAgentTaskAccess,
  resolveAssignableProjectAgent,
  resolveAssignableUser,
  resolveProjectAccess,
  resolveTaskAccess,
  resolveUserDisplayNames,
  sharedAgentProjectExistsSql,
  type AgentSharedProjectAccess,
  type AgentTaskAccess,
  type AssignableProjectAgent,
  type AssignableProjectMember,
  type ResolvedAssignableAgent,
  type SharedProjectAccess,
} from "./access.ts";
import { workDetailQueries } from "./collaboration.ts";
import { readyPrerequisites } from "./dependency-readiness.ts";
import { duplicateGroupQueries } from "./duplicates.ts";
import { followupDetailQueries, formatFollowupDetail } from "./followups.ts";
import { pendingProposal, isStalled, resumeOverdue, waitingScheduledChild } from "./activity.ts";
export { isStalled } from "./activity.ts";
import { taskFilters } from "./filters.ts";
import { clearMovedTaskTags, prepareTaskTags, projectTags, taskTags } from "./tags.ts";
import { userRestrictionQuery, type Actor } from "./identity.ts";
import { projectInstructionVersion } from "./instructions.ts";
import { ownPendingReply } from "./inbox.ts";
import { ensureOwnerAgent } from "./owner-agent.ts";
import { questionFields, replyFields } from "./questions.ts";
import { formatTodoNotices, sharedTodoNoticeQueries, todoNoticeQueries } from "./todo-notices.ts";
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

const effectiveStatus = sql<(typeof statuses)[number]>`CASE
  WHEN ${task.cancelledAt} IS NOT NULL THEN 'cancelled'
  WHEN ${task.ownerCompletedAt} IS NOT NULL THEN 'completed'
  ELSE ${taskState.status}
END`;
const effectiveUpdatedAt = sql<Date>`CASE
  WHEN ${task.cancelledAt} IS NULL AND ${task.ownerCompletedAt} IS NOT NULL THEN ${task.ownerCompletedAt}
  ELSE ${taskState.updatedAt}
END`.mapWith(task.createdAt);

type SharedTaskScope = Readonly<{
  boardIds: string[];
  projectIds: string[];
  agentScope?: {
    ownerUserId: string;
    sourceAgentId: string;
    editProjects: readonly AgentSharedProjectAccess[];
  };
}>;

type RunWorkflow =
  | ScheduleWorkflow
  | (TaskWorkflow & { overlap?: undefined; depends_on?: undefined });

function parseRunWorkflow(raw: unknown): RunWorkflow | null {
  if (raw == null) return null;
  return (typeof raw === "string" ? JSON.parse(raw) : raw) as RunWorkflow;
}

function normalizeTaskWorkflow(parsed: TaskWorkflow): TaskWorkflow {
  if (parsed.stages?.length) {
    return {
      steps: [],
      stages: normalizeWorkflowStages(parsed),
    };
  }
  const hasAgents = parsed.step_agent_ids?.some((id) => id !== null);
  const hasStarts = parsed.step_starts?.some((s) => s !== null);
  return {
    steps: parsed.steps,
    ...(hasAgents ? { step_agent_ids: parsed.step_agent_ids } : {}),
    ...(hasStarts ? { step_starts: parsed.step_starts } : {}),
  };
}

async function resolveTaskWorkflowWrite(
  db: TaskDatabase,
  boardId: string,
  rawWorkflow: unknown,
  options: {
    agentId?: string;
    priorWorkflow?: TaskWorkflow | null;
  } = {},
): Promise<{
  workflow: TaskWorkflow | null;
  stepAgentIds: string[];
  delegationGuard?: SQL;
  stepGuard?: SQL;
}> {
  let workflow: TaskWorkflow | null;
  if (rawWorkflow === null) {
    workflow = null;
  } else {
    const parsed = taskWorkflowSchema.safeParse(rawWorkflow);
    if (!parsed.success) {
      bad(
        parsed.error.issues[0]?.message ||
          "子タスクの実行順（workflow）の入力内容を確認してください。",
      );
    }
    workflow = normalizeTaskWorkflow(parsed.data);
  }
  const stepAgentIds = workflowAgentIds(workflow);
  let delegationGuard: SQL | undefined;
  let stepGuard: SQL | undefined;
  const effectiveAgentId = options.agentId;
  const prior = options.priorWorkflow ?? null;
  const preservesStepDelegations = Boolean(
    prior && workflow && sameStepDelegations(prior, workflow),
  );
  if (
    effectiveAgentId &&
    !preservesStepDelegations &&
    (stepAgentIds.some((id) => id !== effectiveAgentId) ||
      workflowAgentIds(prior).some((id) => id !== effectiveAgentId))
  ) {
    const permission = stepPermission(db, boardId, effectiveAgentId);
    if (!(await permission).length) forbidden();
    delegationGuard = exists(permission);
  }
  if (stepAgentIds.length) {
    const eligible = db
      .select({ id: agent.id })
      .from(agent)
      .where(and(activeAgentsOnBoard(boardId), inArray(agent.id, stepAgentIds)));
    const active = await eligible;
    stepGuard = sql`(SELECT count(*) FROM (${eligible})) = ${stepAgentIds.length}`;
    if (active.length !== stepAgentIds.length) {
      bad("子タスクの担当には同じボードの有効なAIを指定してください。");
    }
  }
  return { workflow, stepAgentIds, delegationGuard, stepGuard };
}

export function listTasksQuery(
  db: TaskDatabase,
  actor: Actor,
  params: URLSearchParams,
  id?: string,
  includeBoardCompletion = false,
  includeDetailExtras = false,
  now = new Date(),
  sharedScope?: SharedTaskScope,
) {
  const { assigned, mine, awaiting, status, claimable, priority, parentId, assignee, tag, search } =
    taskFilters(params, actor);
  const reservedAgent = alias(agent, "reserved_agent");
  const scopeFilter = sharedScope
    ? and(
        sql`${task.boardId} IN (SELECT value FROM json_each(${JSON.stringify(sharedScope.boardIds)}))`,
        sql`${task.projectId} IN (SELECT value FROM json_each(${JSON.stringify(sharedScope.projectIds)}))`,
      )!
    : eq(task.boardId, actor.boardId);
  const agentShared = actor.agentId ? sharedScope?.agentScope : undefined;
  const candidateScope = and(
    scopeFilter,
    id ? eq(task.id, id) : undefined,
    actor.agentId && !agentShared
      ? or(
          assigned ? undefined : isNull(task.assignedAgentId),
          eq(task.assignedAgentId, actor.agentId),
        )
      : !actor.agentId
        ? and(
            eq(task.assignedToOwner, false),
            or(
              isNull(task.assignedAgentId),
              sql`EXISTS (SELECT 1 FROM agent a WHERE a.id = ${task.assignedAgentId} AND a.board_id = ${task.boardId} AND a.disabled_at IS NULL AND ${proxyRowValidSql("a", sql`${task.boardId}`, sql`${task.projectId}`)})`,
            ),
          )
        : undefined,
  );
  const sharedEditScope = agentShared?.editProjects.length
    ? and(
        sql`${task.boardId} IN (SELECT value FROM json_each(${JSON.stringify([...new Set(agentShared.editProjects.map((p) => p.boardId))])}))`,
        sql`${task.projectId} IN (SELECT value FROM json_each(${JSON.stringify(agentShared.editProjects.map((p) => p.projectId))}))`,
        id ? eq(task.id, id) : undefined,
      )
    : undefined;
  const eligible = agentShared
    ? sharedEditScope
      ? and(
          readyCandidate(now, sharedEditScope),
          sharedAgentProjectExistsSql(
            agentShared.ownerUserId,
            agentShared.sourceAgentId,
            task.boardId,
            task.projectId,
            task.assignedAgentId,
            !assigned,
          ),
        )
      : sql`0 = 1`
    : readyCandidate(now, candidateScope);
  const mineFilter =
    mine && actor.agentId
      ? agentShared
        ? sharedEditScope
          ? and(
              sharedEditScope,
              sharedAgentProjectExistsSql(
                agentShared.ownerUserId,
                agentShared.sourceAgentId,
                task.boardId,
                task.projectId,
                sql`${taskState.assigneeId}`,
              ),
            )
          : sql`0 = 1`
        : eq(taskState.assigneeId, actor.agentId)
      : undefined;
  const awaitingFilter = awaiting
    ? agentShared
      ? sharedEditScope
        ? and(
            sharedEditScope,
            eq(taskState.boardId, task.boardId),
            eq(taskState.status, "waiting_for_input"),
            eq(taskState.latestKind, "reply"),
            sharedAgentProjectExistsSql(
              agentShared.ownerUserId,
              agentShared.sourceAgentId,
              task.boardId,
              task.projectId,
              sql`${taskState.assigneeId}`,
            ),
          )
        : sql`0 = 1`
      : ownPendingReply(actor)
    : undefined;
  const blockerScope = id
    ? sql`b.task_id = ${id}`
    : sharedScope
      ? sql`b.task_id = ${task.id} AND b.task_id IN (SELECT id FROM task WHERE ${scopeFilter} AND (dependency_ids <> '[]' OR schedule_id IS NOT NULL))`
      : sql`b.task_id = ${task.id} AND b.task_id IN (SELECT id FROM task WHERE board_id = ${actor.boardId} AND (dependency_ids <> '[]' OR schedule_id IS NOT NULL))`;
  const childQuery = sharedScope
    ? sql<string[]>`(SELECT json_group_array(c.id) FROM task c WHERE c.parent_id=${task.id} AND c.board_id=${task.boardId} AND c.project_id=${task.projectId})`
    : sql<string[]>`(SELECT json_group_array(c.id) FROM task c WHERE c.parent_id=${task.id})`;
  const retryQuery = sharedScope
    ? sql<string | null>`(SELECT r.id FROM task r WHERE r.retry_of=${task.id} AND r.board_id=${task.boardId} AND r.project_id=${task.projectId})`
    : sql<string | null>`(SELECT r.id FROM task r WHERE r.retry_of=${task.id})`;
  const assigneeFilter = assignee
    ? assignee === "owner"
      ? actor.userId
        ? and(
            eq(task.assignedToOwner, true),
            or(
              eq(task.assignedUserId, actor.userId),
              and(isNull(task.assignedUserId), eq(task.boardId, actor.boardId)),
            ),
          )
        : eq(task.assignedToOwner, true)
      : assignee.startsWith("user:") && assignee.length > 5
        ? and(
            eq(task.assignedToOwner, true),
            or(
              eq(task.assignedUserId, assignee.slice(5)),
              and(
                isNull(task.assignedUserId),
                sql`EXISTS (SELECT 1 FROM board b WHERE b.id = ${task.boardId} AND b.owner_id = ${assignee.slice(5)})`,
              ),
            ),
          )
        : agentShared && assignee === agentShared.sourceAgentId && agentShared.editProjects.length
          ? or(
              eq(taskState.assigneeId, assignee),
              and(eq(effectiveStatus, "pending"), eq(task.assignedToOwner, false), eq(task.assignedAgentId, assignee)),
              sql`${taskState.assigneeId} IN (SELECT value FROM json_each(${JSON.stringify(agentShared.editProjects.map((p) => p.proxyAgentId))}))`,
              and(
                eq(effectiveStatus, "pending"),
                eq(task.assignedToOwner, false),
                sql`${task.assignedAgentId} IN (SELECT value FROM json_each(${JSON.stringify(agentShared.editProjects.map((p) => p.proxyAgentId))}))`,
              ),
            )
          : or(
              eq(taskState.assigneeId, assignee),
              and(eq(effectiveStatus, "pending"), eq(task.assignedToOwner, false), eq(task.assignedAgentId, assignee)),
            )
    : undefined;
  return db
    .select({
      id: task.id,
      priority: task.priority,
      dueOn: task.dueOn,
      parentId: task.parentId,
      dependencyIds: task.dependencyIds,
      cancelledAt: task.cancelledAt,
      retryOf: task.retryOf,
      blockedBy: sql<
        string[]
      >`CASE WHEN ${task.dependencyIds} = '[]' AND ${task.scheduleId} IS NULL THEN '[]' ELSE (SELECT json_group_array(b.prerequisite) FROM task_blocker b LEFT JOIN task pt ON pt.id = b.prerequisite WHERE ${blockerScope} AND pt.owner_completed_at IS NULL) END`.mapWith(
        JSON.parse,
      ).as("blocked_by"),
      childIds: childQuery.mapWith(JSON.parse).as("child_ids"),
      retryId: retryQuery.as("retry_id"),
      title: task.title,
      description: task.description,
      structuredBrief: task.structuredBrief,
      createdAt: task.createdAt,
      createdBy: task.createdBy,
      requestUpdatedAt: task.requestUpdatedAt,
      intake: task.intake,
      quickRequest: task.quickRequest,
      quickProjectLocked: task.quickProjectLocked,
      quickProjectReason: task.quickProjectReason,
      intakeRoutingReason: task.intakeRoutingReason,
      scheduleId: task.scheduleId,
      scheduledAt: task.scheduledAt,
      stepStartAt: task.stepStartAt,
      startAt: task.startAt,
      flowStep: task.flowStep,
      flowStage: task.flowStage,
      flowLane: task.flowLane,
      workflow: task.workflow,
      projectId: task.projectId,
      projectName: sql<string | null>`${project.name}`.as("project_name"),
      status: sql<(typeof statuses)[number]>`${effectiveStatus}`.as("effective_status"),
      version: taskState.version,
      paused: taskState.paused,
      controlKind: taskState.controlKind,
      stallAt: taskState.stallAt,
      pendingProposal: sql<boolean>`${pendingProposal}`.mapWith(Boolean).as("pending_proposal"),
      waitingScheduledChild: sql<boolean>`CASE WHEN ${task.cancelledAt} IS NULL AND ${task.ownerCompletedAt} IS NULL AND ${taskState.status} = 'in_progress' AND ${taskState.paused} = 0 AND coalesce(${taskState.stallAt}, ${taskState.updatedAt} + ${HOUR}) <= ${now.getTime()} THEN ${waitingScheduledChild(now)} ELSE 0 END`
        .mapWith(Boolean)
        .as("waiting_scheduled_child"),
      ...(actor.userId ? {
        tags: taskTags,
        tagRevision: task.tagRevision,
        hayateDecision: task.hayateDecision,
        hayate: sql<"classifying" | "manual" | null>`CASE WHEN ${task.hayateUntil} IS NOT NULL AND ${taskState.status} = 'pending'
          AND ${task.assignedAgentId} IS NULL THEN CASE WHEN ${task.hayateUntil} > ${now.getTime()} THEN 'classifying' ELSE 'manual' END END`.as("hayate_state"),
        pendingFollowup: sql<boolean>`EXISTS (SELECT 1 FROM followup_proposal f WHERE f.source_id=${task.id} AND f.decision IS NULL)`.mapWith(Boolean).as("pending_followup"),
        artifactCount: sql<number>`(SELECT count(*) FROM task_attachment f WHERE f.task_id=${task.id} AND f.board_id=${task.boardId} AND f.submitted_by IS NOT NULL) + (SELECT count(*) FROM task_document d WHERE d.task_id=${task.id} AND d.board_id=${task.boardId} AND d.submitted_by IS NOT NULL)`.as("artifact_count"),
        assigneeDisabled: sql<boolean>`${agent.disabledAt} IS NOT NULL`.mapWith(Boolean).as("assignee_disabled"),
      } : {}),
      updatedAt: sql<Date>`${effectiveUpdatedAt}`.mapWith(task.createdAt).as("effective_updated_at"),
      agentId: taskState.assigneeId,
      assignedToOwner: task.assignedToOwner,
      assignedUserId: task.assignedUserId,
      ownerCompletedAt: task.ownerCompletedAt,
      ownerCompletionNote: task.ownerCompletionNote,
      assignedAgentId: sql<string | null>`CASE WHEN ${effectiveStatus} = 'pending' AND ${task.assignedToOwner} = 0 THEN ${task.assignedAgentId} END`.as("assigned_agent_id"),
      assignedAgentName: sql<string | null>`CASE WHEN ${effectiveStatus} = 'pending' AND ${task.assignedToOwner} = 0 THEN ${reservedAgent.name} END`.as("assigned_agent_name"),
      assignmentVersion: task.assignmentVersion,
      agentName: sql<string | null>`${agent.name}`.as("agent_name"),
      latestKind: taskState.latestKind,
      latestEventId: taskState.latestEventId,
      message: sql<string | null>`CASE WHEN ${task.cancelledAt} IS NULL AND ${task.ownerCompletedAt} IS NOT NULL THEN coalesce(${task.ownerCompletionNote}, '完了しました') ELSE ${taskEvent.body} END`.as("latest_message"),
      structuredReport: taskEvent.structuredReport,
      replyOptions: taskEvent.replyOptions,
      questionType: taskEvent.questionType,
      reviewDecision: taskEvent.reviewDecision,
      permissionDecision: taskEvent.permissionDecision,
      reviewRequired: taskEvent.reviewRequired,
      artifactUrl: taskEvent.artifactUrl,
      ...(includeBoardCompletion || includeDetailExtras
        ? {
            // Use the revision that generated a scheduled occurrence, or the task's own one-off workflow.
            runWorkflow: sql<string | null>`coalesce((SELECT r.workflow FROM schedule_revision r
              WHERE r.schedule_id=${task.scheduleId} AND r.effective_at=${task.revisionAt}), ${task.workflow})`
              .mapWith(parseRunWorkflow)
              .as("run_workflow"),
          }
        : {}),
      ...(includeBoardCompletion
        ? {
            number: sql<number | null>`(SELECT ${taskNumber.number} FROM ${taskNumber} WHERE ${taskNumber.taskId} = ${task.id} AND ${taskNumber.boardId} = ${task.boardId})`.as("task_number"),
            isDuplicateChild: sql<number>`(${task.duplicateOf} IS NOT NULL)`.as("is_duplicate_child"),
            // The terminal event, not task creation, edits, or state timestamps.
            completedAt: sql<Date | null>`CASE WHEN ${task.cancelledAt} IS NULL AND ${task.ownerCompletedAt} IS NOT NULL THEN ${task.ownerCompletedAt} WHEN ${taskEvent.kind} = 'complete' THEN ${taskEvent.occurredAt} END`.mapWith(taskEvent.occurredAt).as("completed_at"),
          }
        : {}),
      ...(includeDetailExtras
        ? {
            projectDefaults: project.defaults,
            projectMemberCount: sql<number>`CASE WHEN ${task.projectId} IS NULL THEN 0 ELSE (SELECT count(*) FROM project_member pm WHERE pm.project_id = ${task.projectId} AND pm.board_id = ${task.boardId}) END`.as("project_member_count"),
            duplicateOf: task.duplicateOf,
            duplicateVersion: task.duplicateVersion,
          }
        : {}),
    })
    .from(task)
    .innerJoin(taskState, eq(task.id, taskState.taskId))
    .leftJoin(taskCandidate, eq(taskCandidate.taskId, task.id))
    .leftJoin(taskEvent, eq(taskEvent.id, taskState.latestEventId))
    .leftJoin(agent, eq(agent.id, taskState.assigneeId))
    .leftJoin(reservedAgent, eq(reservedAgent.id, task.assignedAgentId))
    .leftJoin(project, eq(project.id, task.projectId))
    .where(
      and(
        scopeFilter,
        id ? eq(task.id, id) : undefined,
        // Hide withdrawn pending occurrences without hiding started work, owner completions, or upcoming slots.
        or(
          ne(taskState.status, "pending"),
          isNotNull(task.ownerCompletedAt),
          sql`${taskCandidate.taskId} IS NOT NULL`,
        ),
        assigned || claimable ? eligible : undefined,
        mineFilter,
        awaitingFilter,
        status ? eq(effectiveStatus, status) : undefined,
        priority ? eq(task.priority, priority) : undefined,
        parentId ? eq(task.parentId, parentId) : undefined,
        assigneeFilter,
        tag ? eq(task.projectId, tag) : undefined,
        search
          ? sql`(instr(lower(${task.title} || ' ' || ${task.description} || ' ' || coalesce(${task.ownerCompletionNote}, '')),lower(${search})) > 0 or exists (
              select 1 from task_event history where history.task_id = ${task.id}
              and instr(lower(history.body),lower(${search})) > 0)
              or exists (select 1 from task_tag tt join project_tag pt on pt.id = tt.tag_id
                where tt.task_id = ${task.id} and instr(lower(pt.name),lower(${search})) > 0))`
          : undefined,
      ),
    )
    .orderBy(
      priorityOrder,
      sql`${task.dueOn} IS NULL`,
      asc(task.dueOn),
      desc(effectiveUpdatedAt),
      asc(task.id),
    );
}

type ListedTaskRow = Awaited<ReturnType<typeof listTasksQuery>>[number];

function priorityRank(priority: string): number {
  const index = (priorities as readonly string[]).indexOf(priority);
  return index >= 0 ? index : priorities.length;
}

function compareListedTasks(
  a: Pick<ListedTaskRow, "priority" | "dueOn" | "updatedAt" | "id">,
  b: Pick<ListedTaskRow, "priority" | "dueOn" | "updatedAt" | "id">,
) {
  const rankDiff = priorityRank(a.priority) - priorityRank(b.priority);
  if (rankDiff !== 0) return rankDiff;
  if ((a.dueOn === null) !== (b.dueOn === null)) return a.dueOn === null ? 1 : -1;
  if (a.dueOn && b.dueOn && a.dueOn !== b.dueOn) return a.dueOn < b.dueOn ? -1 : 1;
  const timeDiff = b.updatedAt.getTime() - a.updatedAt.getTime();
  if (timeDiff !== 0) return timeDiff;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function maskSharedRowLinks<T extends ListedTaskRow>(
  item: T,
  sameProjectIds: ReadonlySet<string>,
): T & { hasPrivateBlocker?: boolean } {
  const parentId = item.parentId && sameProjectIds.has(item.parentId) ? item.parentId : null;
  const retryOf = item.retryOf && sameProjectIds.has(item.retryOf) ? item.retryOf : null;
  const dependencyIds = (item.dependencyIds as string[]).filter((depId: string) => sameProjectIds.has(depId));
  const visibleBlockedBy = (item.blockedBy as string[]).filter((depId: string) => sameProjectIds.has(depId));
  const hasPrivateBlocker = visibleBlockedBy.length < (item.blockedBy as string[]).length;
  const rawWorkflow =
    "runWorkflow" in item && item.runWorkflow && typeof item.runWorkflow === "object"
      ? (item.runWorkflow as { depends_on?: unknown; [key: string]: unknown })
      : null;
  const runWorkflow =
    rawWorkflow && Array.isArray(rawWorkflow.depends_on)
      ? {
          ...rawWorkflow,
          depends_on: rawWorkflow.depends_on.filter(
            (depId): depId is string => typeof depId === "string" && sameProjectIds.has(depId),
          ),
        }
      : undefined;
  return {
    ...item,
    parentId,
    retryOf,
    dependencyIds,
    blockedBy: visibleBlockedBy,
    ...(runWorkflow !== undefined ? { runWorkflow } : {}),
    ...(hasPrivateBlocker ? { hasPrivateBlocker: true } : {}),
  };
}

export function maskSharedRows<T extends ListedTaskRow>(items: T[]): (T & { hasPrivateBlocker?: boolean })[] {
  const idsByProject = new Map<string, Set<string>>();
  for (const item of items) {
    if (!item.projectId) continue;
    let set = idsByProject.get(item.projectId);
    if (!set) {
      set = new Set();
      idsByProject.set(item.projectId, set);
    }
    set.add(item.id);
  }
  return items.map((item) =>
    maskSharedRowLinks(item, (item.projectId && idsByProject.get(item.projectId)) || new Set()),
  );
}

// Resolve referenced link IDs against the DB when a filtered query omits parents or prerequisites,
// so same-project links stay intact while cross-project / private IDs remain masked.
export async function maskSharedRowsWithDb<T extends ListedTaskRow>(
  db: TaskDatabase,
  items: T[],
): Promise<(T & { hasPrivateBlocker?: boolean })[]> {
  if (!items.length) return [];
  const idsByProject = new Map<string, Set<string>>();
  for (const item of items) {
    if (!item.projectId) continue;
    let set = idsByProject.get(item.projectId);
    if (!set) {
      set = new Set();
      idsByProject.set(item.projectId, set);
    }
    set.add(item.id);
  }
  const missingRefIds = new Set<string>();
  const targetProjectIds = new Set<string>();
  for (const item of items) {
    if (!item.projectId) continue;
    const known = idsByProject.get(item.projectId)!;
    const refs = [
      item.parentId,
      item.retryOf,
      ...(item.dependencyIds as string[]),
      ...(item.blockedBy as string[]),
      ...(item.runWorkflow?.depends_on ?? []),
    ];
    for (const ref of refs) {
      if (ref && !known.has(ref)) {
        missingRefIds.add(ref);
        targetProjectIds.add(item.projectId);
      }
    }
  }
  if (missingRefIds.size && targetProjectIds.size) {
    const projectIds = [...targetProjectIds];
    const refList = [...missingRefIds];
    const chunkQueries = [];
    for (let i = 0; i < refList.length; i += 50) {
      const chunk = refList.slice(i, i + 50);
      chunkQueries.push(
        db
          .select({ id: task.id, projectId: task.projectId })
          .from(task)
          .where(and(inJsonArray(task.projectId, projectIds), inJsonArray(task.id, chunk))),
      );
    }
    const chunkResults =
      chunkQueries.length === 1
        ? [await chunkQueries[0]!]
        : await db.batch(
            chunkQueries as [typeof chunkQueries[0], ...typeof chunkQueries[0][]],
          );
    for (const found of chunkResults) {
      for (const row of found) {
        if (!row.projectId) continue;
        idsByProject.get(row.projectId)?.add(row.id);
      }
    }
  }
  return items.map((item) =>
    maskSharedRowLinks(item, (item.projectId && idsByProject.get(item.projectId)) || new Set()),
  );
}

export function hydrateListedTasks<T extends ListedTaskRow & { hasPrivateBlocker?: boolean }>(
  items: T[],
  actor: Actor,
  now = new Date(),
  sharedRoles?: ReadonlyMap<string, ProjectAccessRole>,
  assignedUserNames?: ReadonlyMap<string, string>,
  sharedOwnerNames?: ReadonlyMap<string, string>,
  agentProxyIds?: ReadonlyMap<string, string>,
) {
  const today = jstDate(now);
  return items.map((item) => {
    const sharedRole = sharedRoles && item.projectId ? sharedRoles.get(item.projectId) : undefined;
    const isShared = sharedRole !== undefined;
    const assignedToMe = Boolean(
      actor.userId &&
        item.assignedToOwner &&
        (item.assignedUserId ? item.assignedUserId === actor.userId : !isShared),
    );
    const assignedUserName = item.assignedToOwner
      ? item.assignedUserId
        ? (assignedUserNames?.get(item.assignedUserId) ?? null)
        : isShared
          ? ((item.projectId && sharedOwnerNames?.get(item.projectId)) || "所有者")
          : null
      : null;
    const effectiveAgentId = actor.agentId
      ? ((item.projectId && agentProxyIds?.get(item.projectId)) ?? actor.agentId)
      : undefined;
    const { waitingScheduledChild: waitingChild, ...publicItem } = item;
    return {
      ...publicItem,
      assignedToMe,
      assignedUserName,
      ...(item.hasPrivateBlocker ? { hasPrivateBlocker: true as const } : {}),
      ...(effectiveAgentId ? {
        isAssignee: item.agentId === effectiveAgentId,
        isAssignedToMe: item.assignedAgentId === effectiveAgentId,
      } : {}),
      ...(isShared ? {
        sharedProject: true,
        projectRole: sharedRole,
        canEdit: canEditProjectTasks(sharedRole),
        ...(actor.userId ? { canReply: canEditProjectTasks(sharedRole) } : {}),
      } : {}),
      resumeOverdue: resumeOverdue(item, now),
      taskOrigin: item.scheduleId === null
        ? ("one_off" as const)
        : ("scheduled_occurrence" as const),
      overdue:
        !!item.dueOn &&
        item.dueOn < today &&
        item.status !== "completed" &&
        item.status !== "cancelled",
      stalled: isStalled({ ...publicItem, waitingScheduledChild: Boolean(waitingChild) }, now),
    };
  });
}

export async function listTasks(
  db: TaskDatabase,
  actor: Actor,
  params: URLSearchParams,
  id?: string,
  includeBoardCompletion = false,
  now = new Date(),
) {
  if (id) {
    const items = await listTasksQuery(db, actor, params, id, includeBoardCompletion, false, now);
    const assignedNames = await resolveUserDisplayNames(db, items.map((r) => r.assignedUserId));
    return hydrateListedTasks(items, actor, now, undefined, assignedNames);
  }
  if (actor.agentId) {
    const [ownItems, sharedAgentRows] = await db.batch([
      listTasksQuery(db, actor, params, undefined, includeBoardCompletion, false, now),
      listAgentSharedProjectsQuery(db, actor),
    ]);
    const sharedAgent = hydrateAgentSharedProjects(sharedAgentRows, actor.agentId);
    const shared = sharedAgent?.projects ?? [];
    if (!shared.length) {
      const assignedNames = await resolveUserDisplayNames(db, ownItems.map((r) => r.assignedUserId));
      return hydrateListedTasks(ownItems, actor, now, undefined, assignedNames);
    }
    const { assigned, mine, awaiting, claimable } = taskFilters(params, actor);
    const editProjects = shared.filter((s) => canEditProjectTasks(s.role));
    const visibleShared = assigned || mine || awaiting || claimable ? editProjects : shared;
    if (!visibleShared.length) {
      const assignedNames = await resolveUserDisplayNames(db, ownItems.map((r) => r.assignedUserId));
      return hydrateListedTasks(ownItems, actor, now, undefined, assignedNames);
    }
    const sharedScope: SharedTaskScope = {
      boardIds: [...new Set(visibleShared.map((s) => s.boardId))],
      projectIds: visibleShared.map((s) => s.projectId),
      agentScope: {
        ownerUserId: sharedAgent!.ownerUserId,
        sourceAgentId: actor.agentId,
        editProjects,
      },
    };
    const sharedItems = await maskSharedRowsWithDb(
      db,
      await listTasksQuery(db, actor, params, undefined, includeBoardCompletion, false, now, sharedScope),
    );
    const sharedRoles = new Map<string, ProjectAccessRole>(
      visibleShared.map((s) => [s.projectId, s.role]),
    );
    const proxyIds = new Map<string, string>(
      visibleShared.map((s) => [s.projectId, s.proxyAgentId]),
    );
    const resolvedNames = await resolveUserDisplayNames(db, [
      ...ownItems.map((r) => r.assignedUserId),
      ...sharedItems.map((r) => r.assignedUserId),
    ]);
    const merged = [
      ...hydrateListedTasks(ownItems, actor, now, undefined, resolvedNames),
      ...hydrateListedTasks(sharedItems, actor, now, sharedRoles, resolvedNames, undefined, proxyIds),
    ];
    merged.sort(compareListedTasks);
    return merged;
  }
  const [ownItems, sharedRows] = await db.batch([
    listTasksQuery(db, actor, params, undefined, includeBoardCompletion, false, now),
    listUserSharedProjectsQuery(db, actor.userId!),
  ]);
  const shared = hydrateSharedProjects(sharedRows);
  if (!shared.length) {
    const assignedNames = await resolveUserDisplayNames(db, ownItems.map((r) => r.assignedUserId));
    return hydrateListedTasks(ownItems, actor, now, undefined, assignedNames);
  }
  const sharedScope: SharedTaskScope = {
    boardIds: [...new Set(shared.map((s) => s.boardId))],
    projectIds: shared.map((s) => s.projectId),
  };
  const sharedItems = await maskSharedRowsWithDb(
    db,
    await listTasksQuery(db, actor, params, undefined, includeBoardCompletion, false, now, sharedScope),
  );
  const sharedRoles = new Map<string, ProjectAccessRole>(
    shared.map((s) => [s.projectId, s.role]),
  );
  const userIdsToResolve = [
    ...ownItems.map((r) => r.assignedUserId),
    ...sharedItems.map((r) => r.assignedUserId),
    ...shared
      .filter((s) => sharedItems.some((r) => r.projectId === s.projectId && r.assignedToOwner && !r.assignedUserId))
      .map((s) => s.ownerId),
  ];
  const resolvedNames = await resolveUserDisplayNames(db, userIdsToResolve);
  const sharedOwnerNames = new Map(
    shared.flatMap((s) => {
      const name = resolvedNames.get(s.ownerId);
      return name ? [[s.projectId, name] as const] : [];
    }),
  );
  const merged = [
    ...hydrateListedTasks(ownItems, actor, now, undefined, resolvedNames),
    ...hydrateListedTasks(sharedItems, actor, now, sharedRoles, resolvedNames, sharedOwnerNames),
  ];
  merged.sort(compareListedTasks);
  return merged;
}

export async function taskLatestKind(db: TaskDatabase, actor: Actor, id: string) {
  const query = (boardId: string, projectId?: string) =>
    db
      .select({ latestKind: taskState.latestKind })
      .from(taskState)
      .innerJoin(task, eq(task.id, taskState.taskId))
      .leftJoin(taskCandidate, eq(taskCandidate.taskId, task.id))
      .where(and(
        eq(task.boardId, boardId),
        eq(task.id, id),
        projectId ? eq(task.projectId, projectId) : undefined,
        or(
          ne(taskState.status, "pending"),
          isNotNull(task.ownerCompletedAt),
          sql`${taskCandidate.taskId} IS NOT NULL`,
        ),
      ))
      .limit(1);
  let [row] = await query(actor.boardId);
  if (!row && actor.agentId) {
    const sharedAccess = await resolveAgentTaskAccess(db, actor, id);
    if (sharedAccess?.shared && sharedAccess.projectId) {
      [row] = await query(sharedAccess.boardId, sharedAccess.projectId);
    }
  }
  if (!row) missing();
  return row;
}

async function loadDetailCore(db: TaskDatabase, actor: Actor, id: string) {
  if (actor.agentId && /^#[1-9][0-9]*$/.test(id)) {
    const number = Number(id.slice(1));
    if (!Number.isSafeInteger(number)) bad();
    const [found] = await db.select({id:taskNumber.taskId}).from(taskNumber)
      .where(and(eq(taskNumber.boardId, actor.boardId), eq(taskNumber.number, number)));
    if (!found) missing();
    id = found.id;
  }
  const now = new Date();
  let effectiveActor = actor;
  let sharedProjectId: string | undefined;
  let sharedRole: ProjectAccessRole | undefined;
  let sharedOwnerId: string | undefined;
  let sharedMemberUserId: string | undefined;
  let agentProxyIds: Map<string, string> | undefined;
  let [raw] = await listTasksQuery(db, actor, new URLSearchParams(), id, false, true, now);
  if (!raw && actor.userId) {
    const taskAccess = await resolveTaskAccess(db, actor, id);
    if (taskAccess && taskAccess.boardId !== actor.boardId && taskAccess.projectId) {
      effectiveActor = { boardId: taskAccess.boardId, userId: actor.userId };
      sharedProjectId = taskAccess.projectId;
      sharedRole = taskAccess.role;
      sharedOwnerId = taskAccess.ownerId;
      [raw] = await listTasksQuery(
        db,
        effectiveActor,
        new URLSearchParams(),
        id,
        false,
        true,
        now,
        { boardIds: [taskAccess.boardId], projectIds: [taskAccess.projectId] },
      );
    }
  } else if (!raw && actor.agentId) {
    const agentAccess = await resolveAgentTaskAccess(db, actor, id);
    if (agentAccess?.shared && agentAccess.projectId) {
      effectiveActor = { boardId: agentAccess.boardId, agentId: agentAccess.effectiveAgentId };
      sharedProjectId = agentAccess.projectId;
      sharedRole = agentAccess.role;
      sharedOwnerId = agentAccess.ownerId;
      sharedMemberUserId = agentAccess.memberUserId;
      agentProxyIds = new Map([[agentAccess.projectId, agentAccess.effectiveAgentId]]);
      [raw] = await listTasksQuery(
        db,
        effectiveActor,
        new URLSearchParams(),
        id,
        false,
        true,
        now,
        { boardIds: [agentAccess.boardId], projectIds: [agentAccess.projectId] },
      );
    }
  }
  if (!raw) missing();
  let hydratedRaw: ListedTaskRow & {
    projectDefaults?: typeof raw.projectDefaults;
    projectMemberCount?: number;
    duplicateOf?: string | null;
    duplicateVersion?: number;
    hasPrivateBlocker?: boolean;
  } = raw;
  if (sharedProjectId) {
    const rawWorkflowDeps =
      "runWorkflow" in raw &&
      raw.runWorkflow &&
      typeof raw.runWorkflow === "object" &&
      Array.isArray((raw.runWorkflow as { depends_on?: unknown }).depends_on)
        ? ((raw.runWorkflow as { depends_on: unknown[] }).depends_on.filter(
            (dep): dep is string => typeof dep === "string",
          ))
        : [];
    const refIds = [
      ...new Set(
        [raw.parentId, raw.retryOf, ...raw.dependencyIds, ...raw.blockedBy, ...rawWorkflowDeps].filter(
          (ref): ref is string => Boolean(ref),
        ),
      ),
    ];
    let sameProjectIds = new Set<string>([raw.id]);
    if (refIds.length) {
      const visibleRefs = await db
        .select({ id: task.id })
        .from(task)
        .where(
          and(
            eq(task.boardId, effectiveActor.boardId),
            eq(task.projectId, sharedProjectId),
            sql`${task.id} IN (SELECT value FROM json_each(${JSON.stringify(refIds)}))`,
          ),
        );
      sameProjectIds = new Set([raw.id, ...visibleRefs.map((r) => r.id)]);
    }
    hydratedRaw = maskSharedRowLinks(raw, sameProjectIds);
  }
  const {
    projectDefaults: defaults,
    projectMemberCount,
    duplicateOf,
    duplicateVersion,
    ...baseRow
  } = hydratedRaw;
  const sharedRoles = sharedProjectId && sharedRole
    ? new Map<string, ProjectAccessRole>([[sharedProjectId, sharedRole]])
    : undefined;
  const [item] = hydrateListedTasks(
    [baseRow as ListedTaskRow & { hasPrivateBlocker?: boolean }],
    actor,
    now,
    sharedRoles,
    undefined,
    undefined,
    agentProxyIds,
  );
  // A concurrent event belongs to the next version, not this snapshot.
  // Use the same live sharing and assignment checks as get_attachment.
  const historyQuery = db
    .select({
      event: taskEvent,
      formerAgentName: sql<string | null>`${agent.name}`.as("former_agent_name"),
      attachmentId: sql<string | null>`${taskAttachment.id}`.as("attachment_id"),
      name: sql<string | null>`${taskAttachment.name}`.as("attachment_name"),
      submittedAt: sql`${taskAttachment.submittedAt}`.mapWith(taskAttachment.submittedAt).as("attachment_submitted_at"),
      marks: revisionImage.marks,
    })
    .from(taskEvent)
    .leftJoin(agent, and(eq(agent.id, taskEvent.agentId), eq(agent.boardId, effectiveActor.boardId), isNotNull(agent.disabledAt)))
    .leftJoin(revisionImage, eq(revisionImage.replyId, taskEvent.id))
    .leftJoin(taskAttachment, and(
      eq(taskAttachment.id, revisionImage.attachmentId),
      attachmentScope(effectiveActor, id),
      actor.agentId && sharedProjectId
        ? sharedRole && canEditProjectTasks(sharedRole) && sharedMemberUserId
          ? proxyAgentActiveSql(
              effectiveActor.agentId!,
              effectiveActor.boardId,
              sharedProjectId,
              sharedMemberUserId,
              actor.agentId,
              "edit",
            )
          : sql`0`
        : undefined,
    ))
    .where(and(eq(taskEvent.taskId, id), lte(taskEvent.sequence, item.version)))
    .orderBy(asc(taskEvent.sequence));
  const canEdit = !sharedProjectId || (sharedRole ? canEditProjectTasks(sharedRole) : false);
  const work = workDetailQueries(db, effectiveActor, item, canEdit, effectiveActor.boardId);
  const assignedLookupId = item.assignedToOwner
    ? (item.assignedUserId ?? (sharedProjectId ? sharedOwnerId : undefined))
    : undefined;
  const enrichItem = (actorNames?: ReadonlyMap<string, string>) => {
    if (!item.assignedToOwner || !assignedLookupId) return item;
    const resolved = actorNames?.get(assignedLookupId);
    if (!resolved) return item;
    return { ...item, assignedUserName: resolved };
  };
  const formatHistory = (
    history: Awaited<typeof historyQuery>,
    actorNames?: ReadonlyMap<string, string>,
  ) =>
    history.map(({ event, formerAgentName, attachmentId, name, submittedAt, marks }) => ({
      ...event,
      ...(actor.userId && formerAgentName ? { formerAgentName } : {}),
      ...(actor.userId && event.actedByUserId && actorNames?.has(event.actedByUserId)
        ? { actedByName: actorNames.get(event.actedByUserId) }
        : {}),
      ...(attachmentId && marks ? { revisionImage: { attachmentId, name, submittedAt, marks } } : {}),
    }));
  const appendMemberHandoffCandidates = async (
    base: { id: string; name: string }[],
  ): Promise<{ id: string; name: string }[]> => {
    if (!item.projectId || (!sharedProjectId && !(Number(projectMemberCount ?? 0) > 0))) return base;
    const ownerUserId =
      sharedOwnerId ??
      (actor.userId && effectiveActor.boardId === actor.boardId ? actor.userId : "");
    const memberAgentsMap = await listAssignableAgentsByProject(
      db,
      [{ projectId: item.projectId, boardId: effectiveActor.boardId, ownerId: ownerUserId }],
      actor.userId ?? "",
    );
    const memberAgents = (memberAgentsMap.get(item.projectId) ?? [])
      .filter((a) => a.id !== item.agentId && !base.some((b) => b.id === a.id))
      .map((a) => ({
        id: a.id,
        name: a.isOwnAgent ? `${a.name}（自分のAI）` : `${a.name}（${a.ownerName}）`,
      }));
    return memberAgents.length ? [...base, ...memberAgents] : base;
  };
  return {
    id,
    effectiveActor,
    sharedProjectId,
    canEdit,
    item,
    assignedLookupId,
    enrichItem,
    defaults,
    duplicateOf,
    duplicateVersion,
    historyQuery,
    work,
    formatHistory,
    appendMemberHandoffCandidates,
  };
}

export async function detail(db: TaskDatabase, actor: Actor, id: string) {
  const {
    assignedLookupId,
    enrichItem,
    defaults,
    historyQuery,
    work,
    formatHistory,
    appendMemberHandoffCandidates,
  } = await loadDetailCore(db, actor, id);
  if (work.handoffCandidates) {
    const [history, controls, proposals, baseHandoffCandidates] = await db.batch([
      historyQuery, work.controls, work.proposals, work.handoffCandidates,
    ]);
    const [handoffCandidates, actorNames] = await Promise.all([
      appendMemberHandoffCandidates(baseHandoffCandidates),
      actor.userId
        ? resolveUserDisplayNames(db, [
            ...history.map((h) => h.event.actedByUserId),
            assignedLookupId,
          ])
        : Promise.resolve(undefined),
    ]);
    return {
      ...enrichItem(actorNames), events: formatHistory(history, actorNames), controls, proposals, handoffCandidates,
      ...(defaults ? { projectGuidance: { instructions: defaults.instructions } } : {}),
    };
  }
  const [history, controls, proposals] = await db.batch([
    historyQuery, work.controls, work.proposals,
  ]);
  const actorNames = actor.userId
    ? await resolveUserDisplayNames(db, [
        ...history.map((h) => h.event.actedByUserId),
        assignedLookupId,
      ])
    : undefined;
  return {
    ...enrichItem(actorNames), events: formatHistory(history, actorNames), controls, proposals, handoffCandidates: [],
    ...(defaults ? { projectGuidance: { instructions: defaults.instructions } } : {}),
  };
}

export async function ownerTaskDetail(db: TaskDatabase, actor: Actor, id: string) {
  const {
    id: resolvedId,
    effectiveActor,
    sharedProjectId,
    canEdit,
    item,
    assignedLookupId,
    enrichItem,
    defaults,
    duplicateOf,
    duplicateVersion,
    historyQuery,
    work,
    formatHistory,
    appendMemberHandoffCandidates,
  } = await loadDetailCore(db, actor, id);
  const dup = duplicateGroupQueries(db, effectiveActor, resolvedId, duplicateOf ?? null, sharedProjectId);
  const fu = followupDetailQueries(db, effectiveActor, resolvedId, sharedProjectId);
  const hasHandoff = Boolean(work.handoffCandidates);
  const hasRep = Boolean(dup.representative);
  const batchQueries = [
    historyQuery,
    work.controls,
    work.proposals,
    ...(work.handoffCandidates ? [work.handoffCandidates] : []),
    ...(dup.representative ? [dup.representative] : []),
    dup.members,
    fu.entries,
    fu.origin,
  ] as const;
  const results: unknown[] = await db.batch(batchQueries as unknown as [typeof historyQuery, ...typeof historyQuery[]]);
  let cursor = 0;
  const history = results[cursor++] as Awaited<typeof historyQuery>;
  const controls = results[cursor++] as Awaited<typeof work.controls>;
  const proposals = results[cursor++] as Awaited<typeof work.proposals>;
  const baseHandoffCandidates = hasHandoff ? (results[cursor++] as Awaited<NonNullable<typeof work.handoffCandidates>>) : [];
  const representative = hasRep ? (results[cursor++] as Awaited<NonNullable<typeof dup.representative>>)[0] : undefined;
  const members = results[cursor++] as Awaited<typeof dup.members>;
  const entries = results[cursor++] as Awaited<typeof fu.entries>;
  const origin = (results[cursor++] as Awaited<typeof fu.origin>)[0];
  const visibleRepresentative = representative ?? null;
  const [handoffCandidates, actorNames] = await Promise.all([
    hasHandoff ? appendMemberHandoffCandidates(baseHandoffCandidates) : Promise.resolve([]),
    resolveUserDisplayNames(db, [
      ...history.map((h) => h.event.actedByUserId),
      assignedLookupId,
    ]),
  ]);
  return {
    ...enrichItem(actorNames),
    events: formatHistory(history, actorNames),
    controls,
    proposals,
    handoffCandidates,
    ...(defaults ? { projectGuidance: { instructions: defaults.instructions } } : {}),
    duplicateGroup: {
      version: duplicateVersion ?? 0,
      representativeId: visibleRepresentative ? visibleRepresentative.id : sharedProjectId ? null : (duplicateOf ?? null),
      representative: visibleRepresentative,
      members,
    },
    ...formatFollowupDetail(entries, origin, item.status, canEdit, item.agentId),
  };
}

function ownProjectsQuery(db: TaskDatabase, boardId: string, userId: string) {
  return db
    .select({
      id: project.id,
      name: project.name,
      color: project.color,
      defaults: project.defaults,
      tags: projectTags,
      instructionsVersion: projectInstructionVersion.as("instructions_version"),
      memberCount: sql<number>`(SELECT count(*) FROM project_member pm WHERE pm.project_id = ${project.id} AND pm.board_id = ${project.boardId})`.as("member_count"),
      showInTodo: projectMemberPreference.showInTodo,
      emailEnabled: projectMemberPreference.emailEnabled,
      pushEnabled: projectMemberPreference.pushEnabled,
    })
    .from(project)
    .leftJoin(
      projectMemberPreference,
      and(
        eq(projectMemberPreference.projectId, project.id),
        eq(projectMemberPreference.userId, userId),
      ),
    )
    .where(and(eq(project.boardId, boardId), isNull(project.archivedAt)))
    .orderBy(asc(project.createdAt));
}

function sharedProjectsRowsQuery(db: TaskDatabase, shared: readonly SharedProjectAccess[]) {
  const projectIds = shared.map((s) => s.projectId);
  return db
    .select({
      id: project.id,
      boardId: project.boardId,
      name: project.name,
      color: project.color,
      defaults: project.defaults,
      tags: projectTags,
      ownerName: sql<string>`${user.name}`.as("shared_owner_name"),
      ownerEmail: sql<string>`${user.email}`.as("shared_owner_email"),
      instructionsVersion: projectInstructionVersion.as("instructions_version"),
      memberCount: sql<number>`(SELECT count(*) FROM project_member pm WHERE pm.project_id = ${project.id} AND pm.board_id = ${project.boardId})`.as("member_count"),
    })
    .from(project)
    .innerJoin(board, eq(board.id, project.boardId))
    .innerJoin(user, eq(user.id, board.ownerId))
    .where(and(inJsonArray(project.id, projectIds), isNull(project.archivedAt)))
    .orderBy(asc(project.createdAt));
}

type OwnProjectRow = Awaited<ReturnType<typeof ownProjectsQuery>>[number];
type SharedProjectMetaRow = Awaited<ReturnType<typeof sharedProjectsRowsQuery>>[number];

function formatBoardProjects(
  ownRows: OwnProjectRow[],
  sharedRows: SharedProjectMetaRow[],
  sharedAccess: readonly SharedProjectAccess[],
  membersByProject?: ReadonlyMap<string, AssignableProjectMember[]>,
  agentsByProject?: ReadonlyMap<string, AssignableProjectAgent[]>,
) {
  const accessById = new Map(sharedAccess.map((s) => [s.projectId, s]));
  const own = ownRows.map(({ showInTodo, emailEnabled, pushEnabled, ...p }) => {
    const members = membersByProject?.get(p.id);
    const memberAgents = agentsByProject?.get(p.id);
    return {
      ...p,
      role: "owner" as ProjectAccessRole,
      shared: false,
      canManage: true,
      canEditTasks: true,
      ...(members ? { members } : {}),
      ...(memberAgents?.length ? { memberAgents } : {}),
      preferences: {
        showInTodo: showInTodo ?? true,
        emailEnabled: emailEnabled ?? true,
        pushEnabled: pushEnabled ?? true,
      },
    };
  });
  const joined = sharedRows.flatMap((p) => {
    const info = accessById.get(p.id);
    if (!info || info.boardId !== p.boardId) return [];
    const members = membersByProject?.get(p.id);
    const memberAgents = agentsByProject?.get(p.id);
    return [
      {
        id: p.id,
        name: p.name,
        color: p.color,
        tags: p.tags,
        defaults: p.defaults,
        instructionsVersion: p.instructionsVersion,
        memberCount: p.memberCount,
        boardId: p.boardId,
        role: info.role as ProjectAccessRole,
        shared: true,
        ownerName: memberDisplayName(p.ownerName, p.ownerEmail, "所有者"),
        canManage: canManageProject(info.role),
        canEditTasks: canEditProjectTasks(info.role),
        ...(members ? { members } : {}),
        ...(memberAgents?.length ? { memberAgents } : {}),
        preferences: {
          showInTodo: info.showInTodo,
          emailEnabled: info.emailEnabled,
          pushEnabled: info.pushEnabled,
        },
      },
    ];
  });
  return [...own, ...joined];
}

export async function listProjects(db: TaskDatabase, actor: Actor) {
  if (!actor.userId) {
    const ownQuery = db
      .select({ id: project.id, name: project.name, color: project.color })
      .from(project)
      .where(and(eq(project.boardId, actor.boardId), isNull(project.archivedAt)))
      .orderBy(asc(project.createdAt));
    if (!actor.agentId) return ownQuery;
    const [ownProjects, sharedAgentRows] = await db.batch([
      ownQuery,
      listAgentSharedProjectsQuery(db, actor),
    ]);
    const sharedAccess =
      hydrateAgentSharedProjects(sharedAgentRows, actor.agentId)?.projects ?? [];
    if (!sharedAccess.length) return ownProjects;
    const sharedRows = await sharedProjectsRowsQuery(db, sharedAccess);
    const accessById = new Map(sharedAccess.map((s) => [s.projectId, s]));
    const joined = sharedRows.flatMap((p) => {
      const info = accessById.get(p.id);
      if (!info || info.boardId !== p.boardId) return [];
      return [
        {
          id: p.id,
          name: p.name,
          color: p.color,
          shared: true as const,
          role: info.role,
          ownerName: memberDisplayName(p.ownerName, p.ownerEmail, "所有者"),
        },
      ];
    });
    return [...ownProjects, ...joined];
  }
  const [ownRows, sharedAccessRows] = await db.batch([
    ownProjectsQuery(db, actor.boardId, actor.userId),
    listUserSharedProjectsQuery(db, actor.userId),
  ]);
  const sharedAccess = hydrateSharedProjects(sharedAccessRows);
  if (!sharedAccess.length) {
    return formatBoardProjects(ownRows, [], []);
  }
  const sharedRows = await sharedProjectsRowsQuery(db, sharedAccess);
  return formatBoardProjects(ownRows, sharedRows, sharedAccess);
}

export async function searchHistory(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  projectId?: string,
  ownOnly = false,
) {
  if (!actor.userId) forbidden();
  fields(input, "q");
  const q = value(input.q, 500);
  if (ownOnly) {
    const ownMatches = await db
      .select({ id: task.id })
      .from(task)
      .where(
        and(
          eq(task.boardId, actor.boardId),
          projectId ? eq(task.projectId, projectId) : undefined,
          sql`EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = ${task.id} AND instr(lower(e.body), lower(${q})) > 0)`,
        ),
      );
    return ownMatches.map((row) => row.id);
  }
  const [ownMatches, sharedRows] = await db.batch([
    db.select({ id: task.id }).from(task)
      .where(and(
        eq(task.boardId, actor.boardId),
        projectId ? eq(task.projectId, projectId) : undefined,
        sql`EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = ${task.id} AND instr(lower(e.body), lower(${q})) > 0)`,
      )),
    listUserSharedProjectsQuery(db, actor.userId),
  ]);
  const shared = hydrateSharedProjects(sharedRows);
  const filteredShared = projectId
    ? shared.filter((s) => s.projectId === projectId)
    : shared;
  if (!filteredShared.length) return ownMatches.map((row) => row.id);
  const sharedMatches = await db.select({ id: task.id }).from(task)
    .where(and(
      inJsonArray(task.boardId, [...new Set(filteredShared.map((s) => s.boardId))]),
      inJsonArray(task.projectId, filteredShared.map((s) => s.projectId)),
      sql`EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = ${task.id} AND instr(lower(e.body), lower(${q})) > 0)`,
    ));
  return [...ownMatches.map((row) => row.id), ...sharedMatches.map((row) => row.id)];
}

export async function snoozeQuestion(db: TaskDatabase, actor: Actor, input: Input) {
  if (!actor.userId) forbidden();
  fields(input, "questionId", "until");
  const questionId = value(input.questionId, 128);
  const until = input.until;
  if (until !== null && (typeof until !== "number" || !Number.isSafeInteger(until)
    || until <= Date.now() || until > 253402300799999)) bad();
  const [found] = await db.select({
    taskId: taskState.taskId,
    boardId: taskState.boardId,
  }).from(taskState).where(and(
    eq(taskState.latestKind, "question"),
    eq(taskState.latestEventId, questionId),
    eq(taskState.status, "waiting_for_input"),
  )).limit(1);
  if (!found) conflict();
  if (found.boardId === actor.boardId) {
    // A concurrent reply makes the old question invisible, never hiding its successor.
    if (until === null) await db.delete(snooze).where(eq(snooze.questionId, questionId));
    else await db.insert(snooze).values({ questionId, until: new Date(until) })
      .onConflictDoUpdate({ target: snooze.questionId, set: { until: new Date(until) } });
    return { questionId, until };
  }
  const taskAccess = await resolveTaskAccess(db, actor, found.taskId);
  if (!taskAccess || taskAccess.boardId !== found.boardId) conflict();
  if (!canEditProjectTasks(taskAccess.role)) forbidden();
  if (until === null) {
    await db.delete(userTaskSnooze).where(and(
      eq(userTaskSnooze.userId, actor.userId),
      eq(userTaskSnooze.questionId, questionId),
    ));
  } else {
    await db.insert(userTaskSnooze).values({
      userId: actor.userId,
      questionId,
      until: new Date(until),
    }).onConflictDoUpdate({
      target: [userTaskSnooze.userId, userTaskSnooze.questionId],
      set: { until: new Date(until) },
    });
  }
  return { questionId, until };
}

export async function boardSnapshot(db: TaskDatabase, actor: Actor, now = new Date()) {
  if (!actor.userId) forbidden();
  const { boardId } = actor;
  const question = alias(taskEvent, "question");
  // All board snapshot projections are independent read queries. Batch all
  // statements in one Worker→D1 round-trip without caching authenticated data.
  // D1 batch rows are keyed by SQL column names, so joined/computed columns
  // carry distinct aliases and preserve their decoders.
  const boardTasks = listTasksQuery(db, actor, new URLSearchParams(), undefined, true, false, now);
  const boardAgents = db
    .select({
      id: agent.id,
      name: agent.name,
      iconPreset: agent.iconPreset,
      iconRevision: agentIcon.revision,
      manageProjects: agent.manageProjects,
      manageInstructions: agent.manageInstructions,
      routeIntake: agent.routeIntake,
      assignScheduleSteps: agent.assignScheduleSteps,
      lastPatrolAt: agent.lastPatrolAt,
      oauthName: mcpGrant.clientName,
      oauthExpiresAt: sql`${mcpGrant.expiresAt}`.mapWith(mcpGrant.expiresAt).as("oauth_expires_at"),
      oauthUsedAt: sql`${mcpGrant.lastUsedAt}`.mapWith(mcpGrant.lastUsedAt).as("oauth_last_used_at"),
      lastUsedAt: agentCredential.lastUsedAt,
      expiresAt: agentCredential.expiresAt,
      revokedAt: agentCredential.revokedAt,
    })
    .from(agent)
    .leftJoin(agentIcon, eq(agentIcon.agentId, agent.id))
    .leftJoin(
      mcpGrant,
      and(eq(mcpGrant.agentId, agent.id), isNotNull(mcpGrant.accessHash)),
    )
    .leftJoin(agentCredential, eq(agentCredential.id, agent.id))
    .where(activeAgentsOnBoard(boardId))
    .orderBy(asc(agent.createdAt), asc(agent.id));
  const boardProjects = ownProjectsQuery(db, boardId, actor.userId);
  const boardReplies = db
    .select({
      taskId: taskEvent.taskId,
      question: sql`${question.body}`.mapWith(question.body).as("question_body"),
      askedAt: question.occurredAt,
      body: taskEvent.body,
      reviewDecision: taskEvent.reviewDecision,
      permissionDecision: taskEvent.permissionDecision,
      reviewRequired: taskEvent.reviewRequired,
      sequence: taskEvent.sequence,
      actedByUserId: taskEvent.actedByUserId,
    })
    .from(taskEvent)
    .innerJoin(task, eq(task.id, taskEvent.taskId))
    .innerJoin(question, eq(question.id, taskEvent.questionId))
    .where(and(eq(task.boardId, boardId), sql`${taskEvent.kind} = 'reply'`))
    .orderBy(desc(taskEvent.occurredAt));
  const boardReports = db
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
        eq(taskState.status, "waiting_for_input"),
        inArray(taskEvent.kind, ["progress", "resume"]),
        sql`${taskEvent.sequence} >= ${taskState.version} - 2`,
      ),
    )
    .orderBy(asc(taskEvent.sequence));
  const boardSnoozed = db.select({ questionId: snooze.questionId, until: snooze.until })
    .from(taskState).innerJoin(snooze, eq(snooze.questionId, taskState.latestEventId))
    .where(and(eq(taskState.boardId, boardId), eq(taskState.latestKind, "question"),
      eq(taskState.status, "waiting_for_input"), gt(snooze.until, now)));
  const boardSchedules = scheduleHistoriesQuery(db, { boardId });
  const notices = todoNoticeQueries(db, boardId, now, undefined, actor.userId);
  const sharedMemberships = listUserSharedProjectsQuery(db, actor.userId);
  const boardPlanRowsQuery = boardPlanLiveUsageQuery(db, boardId, now);
  const [
    taskRows,
    agents,
    ownProjectRows,
    ownReplies,
    ownReports,
    ownSnoozed,
    ownScheduleRows,
    ownStalledNotices,
    ownDependencyNotices,
    ownLearningNotices,
    sharedAccessRows,
    boardPlanRows,
  ] = await db.batch([
    boardTasks,
    boardAgents,
    boardProjects,
    boardReplies,
    boardReports,
    boardSnoozed,
    boardSchedules,
    notices.stalled,
    notices.dependencies,
    notices.learning,
    sharedMemberships,
    boardPlanRowsQuery,
  ]);
  const sharedAccess = hydrateSharedProjects(sharedAccessRows);
  let sharedTaskRows: Awaited<typeof boardTasks> = [];
  let sharedProjectRows: Awaited<ReturnType<typeof sharedProjectsRowsQuery>> = [];
  let rawReplies = ownReplies;
  let reports = ownReports;
  let snoozed = ownSnoozed;
  let scheduleRows = ownScheduleRows;
  let stalledNotices = ownStalledNotices;
  let dependencyNotices = ownDependencyNotices;
  let learningNotices = ownLearningNotices;
  type SnapshotSharedAgent = {
    id: string;
    name: string;
    boardId: string;
    iconPreset: typeof agent.$inferSelect.iconPreset;
    proxyProjectId?: string | null;
    proxyUserId?: string | null;
    ownerName?: string | null;
    disabled?: boolean;
  };
  let sharedAgents: SnapshotSharedAgent[] = [];
  let sharedRoles: Map<string, ProjectAccessRole> | undefined;
  let sharedMemberRoles: Map<string, ProjectMemberRole> | undefined;

  const collaborativeSpecs = [
    ...ownProjectRows
      .filter((p) => p.memberCount > 0)
      .map((p) => ({ projectId: p.id, boardId, ownerId: actor.userId! })),
    ...sharedAccess.map((s) => ({ projectId: s.projectId, boardId: s.boardId, ownerId: s.ownerId })),
  ];
  const visibleProjectIds = new Set([
    ...ownProjectRows.map((p) => p.id),
    ...sharedAccess.map((s) => s.projectId),
  ]);
  const collaborativeBoardIds = [...new Set(collaborativeSpecs.map((c) => c.boardId))];

  let membersByProject: Awaited<ReturnType<typeof listAssignableMembersByProject>> | undefined;
  let agentsByProject: Awaited<ReturnType<typeof listAssignableAgentsByProject>> | undefined;
  let proxyRows: Awaited<ReturnType<typeof proxyAgentsForBoardsQuery>> = [];

  if (sharedAccess.length) {
    const sharedBoardIds = [...new Set(sharedAccess.map((s) => s.boardId))];
    const sharedProjectIds = sharedAccess.map((s) => s.projectId);
    const sharedScope: SharedTaskScope = {
      boardIds: sharedBoardIds,
      projectIds: sharedProjectIds,
    };
    const sharedQuestion = alias(taskEvent, "shared_question");
    const extraNotices = sharedTodoNoticeQueries(db, actor.userId, sharedAccess, now);
    const sharedBatch = [
      listTasksQuery(db, actor, new URLSearchParams(), undefined, true, false, now, sharedScope),
      sharedProjectsRowsQuery(db, sharedAccess),
      db
        .select({
          taskId: taskEvent.taskId,
          question: sql`${sharedQuestion.body}`.mapWith(sharedQuestion.body).as("question_body"),
          askedAt: sharedQuestion.occurredAt,
          body: taskEvent.body,
          reviewDecision: taskEvent.reviewDecision,
          permissionDecision: taskEvent.permissionDecision,
          reviewRequired: taskEvent.reviewRequired,
          sequence: taskEvent.sequence,
          actedByUserId: taskEvent.actedByUserId,
        })
        .from(taskEvent)
        .innerJoin(task, eq(task.id, taskEvent.taskId))
        .innerJoin(sharedQuestion, eq(sharedQuestion.id, taskEvent.questionId))
        .where(
          and(
            inJsonArray(task.boardId, sharedBoardIds),
            inJsonArray(task.projectId, sharedProjectIds),
            sql`${taskEvent.kind} = 'reply'`,
          ),
        )
        .orderBy(desc(taskEvent.occurredAt)),
      db
        .select({
          taskId: taskState.taskId,
          at: taskEvent.occurredAt,
          body: taskEvent.body,
          sequence: taskEvent.sequence,
        })
        .from(taskState)
        .innerJoin(task, eq(task.id, taskState.taskId))
        .innerJoin(taskEvent, eq(taskEvent.taskId, taskState.taskId))
        .where(
          and(
            inJsonArray(task.boardId, sharedBoardIds),
            inJsonArray(task.projectId, sharedProjectIds),
            eq(taskState.latestKind, "question"),
            eq(taskState.status, "waiting_for_input"),
            inArray(taskEvent.kind, ["progress", "resume"]),
            sql`${taskEvent.sequence} >= ${taskState.version} - 2`,
          ),
        )
        .orderBy(asc(taskEvent.sequence)),
      sharedScheduleHistoriesQuery(db, sharedAccess),
      db
        .select({ id: agent.id, name: agent.name, boardId: agent.boardId, iconPreset: agent.iconPreset })
        .from(agent)
        .where(and(inJsonArray(agent.boardId, sharedBoardIds), isNull(agent.disabledAt), isNull(agent.sourceAgentId)))
        .orderBy(asc(agent.createdAt), asc(agent.id)),
      db
        .select({ questionId: userTaskSnooze.questionId, until: userTaskSnooze.until })
        .from(userTaskSnooze)
        .innerJoin(taskState, eq(taskState.latestEventId, userTaskSnooze.questionId))
        .innerJoin(task, eq(task.id, taskState.taskId))
        .where(
          and(
            eq(userTaskSnooze.userId, actor.userId),
            gt(userTaskSnooze.until, now),
            inJsonArray(task.boardId, sharedBoardIds),
            inJsonArray(task.projectId, sharedProjectIds),
            eq(taskState.latestKind, "question"),
            eq(taskState.status, "waiting_for_input"),
          ),
        ),
      proxyAgentsForBoardsQuery(db, collaborativeBoardIds),
      ...(extraNotices.stalled ? [extraNotices.stalled] : []),
      ...(extraNotices.dependencies ? [extraNotices.dependencies] : []),
      ...(extraNotices.learning ? [extraNotices.learning] : []),
    ] as const;
    const [batchResults, resolvedMembers, resolvedAgents] = await Promise.all([
      db.batch(sharedBatch as unknown as [typeof boardTasks, ...typeof boardTasks[]]) as Promise<unknown[]>,
      listAssignableMembersByProject(db, collaborativeSpecs, actor.userId),
      listAssignableAgentsByProject(db, collaborativeSpecs, actor.userId),
    ]);
    membersByProject = resolvedMembers;
    agentsByProject = resolvedAgents;
    let idx = 0;
    sharedTaskRows = batchResults[idx++] as Awaited<typeof boardTasks>;
    sharedProjectRows = batchResults[idx++] as Awaited<ReturnType<typeof sharedProjectsRowsQuery>>;
    const sharedReplyRows = batchResults[idx++] as Awaited<typeof boardReplies>;
    const sharedReportRows = batchResults[idx++] as Awaited<typeof boardReports>;
    const sharedScheduleRows = batchResults[idx++] as Awaited<typeof boardSchedules>;
    const sharedAgentRows = batchResults[idx++] as SnapshotSharedAgent[];
    const sharedSnoozedRows = batchResults[idx++] as Awaited<typeof boardSnoozed>;
    proxyRows = batchResults[idx++] as Awaited<ReturnType<typeof proxyAgentsForBoardsQuery>>;
    const extraStalled = extraNotices.stalled
      ? (batchResults[idx++] as Awaited<typeof notices.stalled>)
      : [];
    const extraDeps = extraNotices.dependencies
      ? (batchResults[idx++] as Awaited<typeof notices.dependencies>)
      : [];
    const extraLearning = extraNotices.learning
      ? (batchResults[idx++] as Awaited<typeof notices.learning>)
      : [];
    sharedRoles = new Map<string, ProjectAccessRole>(
      sharedAccess.map((s) => [s.projectId, s.role]),
    );
    sharedMemberRoles = new Map<string, ProjectMemberRole>(
      sharedAccess.map((s) => [s.projectId, s.role]),
    );
    rawReplies = [...ownReplies, ...sharedReplyRows].sort(
      (a, b) => b.askedAt.getTime() - a.askedAt.getTime(),
    );
    reports = [...ownReports, ...sharedReportRows];
    snoozed = [...ownSnoozed, ...sharedSnoozedRows];
    scheduleRows = [...ownScheduleRows, ...sharedScheduleRows];
    stalledNotices = [...ownStalledNotices, ...extraStalled];
    dependencyNotices = [...ownDependencyNotices, ...extraDeps];
    learningNotices = [...ownLearningNotices, ...extraLearning];
    sharedAgents = sharedAgentRows;
  } else if (collaborativeSpecs.length) {
    [membersByProject, agentsByProject, proxyRows] = await Promise.all([
      listAssignableMembersByProject(db, collaborativeSpecs, actor.userId),
      listAssignableAgentsByProject(db, collaborativeSpecs, actor.userId),
      proxyAgentsForBoardsQuery(db, collaborativeBoardIds),
    ]);
  }
  const projects = formatBoardProjects(
    ownProjectRows,
    sharedProjectRows,
    sharedAccess,
    membersByProject,
    agentsByProject,
  );
  const sharedOwnerNames = new Map<string, string>(
    sharedProjectRows.map((p) => [p.id, memberDisplayName(p.ownerName, p.ownerEmail, "所有者")]),
  );

  // Seed user names from already-loaded assignable members, then resolve any remaining IDs
  // concurrently with shared-task link masking.
  const knownNames = new Map<string, string>();
  if (membersByProject) {
    for (const members of membersByProject.values()) {
      for (const m of members) knownNames.set(m.userId, m.name);
    }
  }
  const unresolvedUserIds = [
    ...rawReplies.map((r) => r.actedByUserId),
    ...taskRows.map((t) => t.assignedUserId),
    ...sharedTaskRows.map((t) => t.assignedUserId),
    ...scheduleRows.map((s) => s.revision.assigneeUserId),
    ...dependencyNotices.map((d) => d.assignedUserId),
    ...proxyRows.map((p) => p.proxyUserId),
  ].filter((uid): uid is string => Boolean(uid && !knownNames.has(uid)));
  const [extraNames, maskedSharedTasks] = await Promise.all([
    resolveUserDisplayNames(db, unresolvedUserIds),
    sharedTaskRows.length ? maskSharedRowsWithDb(db, sharedTaskRows) : Promise.resolve(undefined),
  ]);
  for (const [uid, name] of extraNames) knownNames.set(uid, name);

  // Merge active member AI agents and persisted proxy rows (for visible projects only) into sharedAgents
  // so task cards, detail views, filters, and avatars resolve names & icons without showing them in #agents.
  if (agentsByProject || proxyRows.length) {
    const seen = new Set(sharedAgents.map((a) => a.id));
    if (agentsByProject) {
      const boardByProject = new Map(collaborativeSpecs.map((c) => [c.projectId, c.boardId]));
      for (const [projId, list] of agentsByProject) {
        const projBoardId = boardByProject.get(projId) ?? boardId;
        for (const ma of list) {
          if (seen.has(ma.id)) continue;
          seen.add(ma.id);
          sharedAgents.push({
            id: ma.id,
            name: ma.name,
            boardId: projBoardId,
            iconPreset: ma.iconPreset,
            proxyProjectId: projId,
            proxyUserId: ma.ownerUserId,
            ownerName: ma.ownerName,
            disabled: false,
          });
        }
      }
    }
    for (const row of proxyRows) {
      if (!row.proxyProjectId || !visibleProjectIds.has(row.proxyProjectId)) continue;
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      sharedAgents.push({
        id: row.id,
        name: row.name,
        boardId: row.boardId,
        iconPreset: row.iconPreset,
        proxyProjectId: row.proxyProjectId,
        proxyUserId: row.proxyUserId,
        ownerName: row.proxyUserId ? (knownNames.get(row.proxyUserId) ?? null) : null,
        disabled: row.disabledAt !== null || !row.active,
      });
    }
  }

  let tasks = hydrateListedTasks(taskRows, actor, now, undefined, knownNames);
  if (maskedSharedTasks?.length) {
    tasks = [
      ...tasks,
      ...hydrateListedTasks(maskedSharedTasks, actor, now, sharedRoles, knownNames, sharedOwnerNames),
    ];
    tasks.sort(compareListedTasks);
  }
  const replies = rawReplies.map(({ actedByUserId, ...rest }) => ({
    ...rest,
    ...(actedByUserId && knownNames.has(actedByUserId)
      ? { actedByName: knownNames.get(actedByUserId) }
      : {}),
  }));

  const visibleSharedTaskIds = new Map<string, Set<string>>();
  for (const row of sharedTaskRows) {
    if (!row.projectId) continue;
    let set = visibleSharedTaskIds.get(row.projectId);
    if (!set) {
      set = new Set<string>();
      visibleSharedTaskIds.set(row.projectId, set);
    }
    set.add(row.id);
  }
  const activeScheduleMemberKeys = new Set<string>();
  if (membersByProject) {
    const boardByProject = new Map(collaborativeSpecs.map((c) => [c.projectId, c.boardId]));
    for (const [projId, list] of membersByProject) {
      const projBoardId = boardByProject.get(projId) ?? boardId;
      for (const m of list) activeScheduleMemberKeys.add(`${projBoardId}:${projId}:${m.userId}`);
    }
  }
  const schedules = summarizeScheduleRows(
    scheduleRows,
    undefined,
    now,
    boardId,
    sharedMemberRoles,
    actor.userId,
    knownNames,
    sharedOwnerNames,
    visibleSharedTaskIds,
    activeScheduleMemberKeys,
  );
  const sharedBoardByProject = new Map(sharedAccess.map((s) => [s.projectId, s.boardId]));
  return {
    tasks,
    boardId,
    currentUserId: actor.userId,
    snoozed,
    readyPrerequisites: readyPrerequisites(
      tasks.map((t) => ({
        ...t,
        boardId: t.sharedProject && t.projectId ? (sharedBoardByProject.get(t.projectId) ?? boardId) : boardId,
      })),
      [
        ...agents.map((a) => ({ id: a.id, name: a.name, boardId, proxyProjectId: null })),
        ...sharedAgents
          .filter((a) => !a.disabled)
          .map((a) => ({
            id: a.id,
            name: a.name,
            boardId: a.boardId,
            proxyProjectId: a.proxyProjectId ?? null,
          })),
      ],
      now,
    ),
    agents: agents.map((a) => {
      const lastSeenAt = [a.lastUsedAt, a.oauthUsedAt].reduce<Date | null>(
        (last, v) => (v && (!last || v > last) ? v : last),
        null,
      );
      const connected =
        (!a.revokedAt && a.expiresAt && a.expiresAt > now) ||
        (a.oauthExpiresAt && a.oauthExpiresAt > now);
      return {
        ...a,
        lastSeenAt,
        connected: Boolean(connected),
        recentlyActive: Boolean(
          connected &&
          lastSeenAt &&
          now.getTime() - lastSeenAt.getTime() < 5 * 60_000,
        ),
      };
    }),
    sharedAgents,
    projects,
    replies,
    reports,
    schedules,
    todoNotices: formatTodoNotices(
      stalledNotices,
      dependencyNotices,
      learningNotices,
      now,
      boardId,
      actor.userId,
      knownNames,
    ),
    liveVoicePolicy: (() => {
      const planRow = boardPlanRows[0];
      const policy = resolveLiveVoicePolicy(planIdFromRow(planRow));
      const usedSec = Number(planRow?.monthlyLiveSeconds ?? 0);
      const remainingSec =
        policy.monthlySecondsLimit === null
          ? null
          : Math.max(0, policy.monthlySecondsLimit - usedSec);
      return {
        maxDurationSec: policy.maxDurationSec,
        monthlyLimitSec: policy.monthlySecondsLimit,
        usedSec,
        remainingSec,
      };
    })(),
    today: jstDate(now),
  };
}

// Match the owner board's live #badge total (non-snoozed questions, ready
// owner-assigned tasks, and pending work/followup decisions) for background
// Badging API updates without exposing any task text or identifiers.
export async function pendingTodoBadgeCount(
  db: TaskDatabase,
  actor: Actor,
  now = new Date(),
) {
  if (!actor.userId) forbidden();
  const { boardId } = actor;
  const visible = projectTodoVisible(db, actor.userId, task.projectId);
  const openQuestions = db
    .select({ n: count() })
    .from(task)
    .innerJoin(taskState, eq(taskState.taskId, task.id))
    .leftJoin(snooze, eq(snooze.questionId, taskState.latestEventId))
    .where(
      and(
        eq(task.boardId, boardId),
        isNull(task.cancelledAt),
        isNull(task.ownerCompletedAt),
        eq(taskState.status, "waiting_for_input"),
        eq(taskState.latestKind, "question"),
        or(isNull(snooze.until), lte(snooze.until, now)),
        visible,
      ),
    );
  const ownBlockerScope = sql`b.task_id = ${task.id} AND b.task_id IN (SELECT id FROM task WHERE board_id = ${boardId} AND assigned_to_owner = 1 AND owner_completed_at IS NULL AND cancelled_at IS NULL AND (dependency_ids <> '[]' OR schedule_id IS NOT NULL))`;
  const openOwnerTasks = db
    .select({ n: count() })
    .from(task)
    .innerJoin(taskState, eq(taskState.taskId, task.id))
    .innerJoin(taskCandidate, eq(taskCandidate.taskId, task.id))
    .where(
      and(
        eq(task.boardId, boardId),
        eq(task.assignedToOwner, true),
        or(isNull(task.assignedUserId), eq(task.assignedUserId, actor.userId)),
        isNull(task.cancelledAt),
        isNull(task.ownerCompletedAt),
        eq(taskState.status, "pending"),
        unblockedTaskSql(ownBlockerScope),
        or(isNull(task.scheduledAt), lte(task.scheduledAt, now)),
        or(isNull(task.stepStartAt), lte(task.stepStartAt, now)),
        or(isNull(task.startAt), lte(task.startAt, now)),
        visible,
      ),
    );
  const openDecisions = db
    .select({ n: count() })
    .from(task)
    .innerJoin(taskState, eq(taskState.taskId, task.id))
    .where(
      and(
        eq(task.boardId, boardId),
        visible,
        or(
          pendingProposal,
          sql`EXISTS (SELECT 1 FROM followup_proposal f WHERE f.source_id = ${task.id} AND f.decision IS NULL)`,
        ),
      ),
    );
  const sharedMemberships = listUserSharedProjectsQuery(db, actor.userId);
  const [[q], [o], [d], sharedAccessRows] = await db.batch([
    openQuestions,
    openOwnerTasks,
    openDecisions,
    sharedMemberships,
  ]);
  let total = (q?.n ?? 0) + (o?.n ?? 0) + (d?.n ?? 0);
  const sharedTodo = hydrateSharedProjects(sharedAccessRows).filter(
    (s) => canEditProjectTasks(s.role) && s.showInTodo,
  );
  if (sharedTodo.length) {
    const sharedBoardIds = [...new Set(sharedTodo.map((s) => s.boardId))];
    const sharedProjectIds = sharedTodo.map((s) => s.projectId);
    const sharedQuestions = db
      .select({ n: count() })
      .from(task)
      .innerJoin(taskState, eq(taskState.taskId, task.id))
      .leftJoin(
        userTaskSnooze,
        and(
          eq(userTaskSnooze.questionId, taskState.latestEventId),
          eq(userTaskSnooze.userId, actor.userId),
        ),
      )
      .where(
        and(
          inJsonArray(task.boardId, sharedBoardIds),
          inJsonArray(task.projectId, sharedProjectIds),
          isNull(task.cancelledAt),
          isNull(task.ownerCompletedAt),
          eq(taskState.status, "waiting_for_input"),
          eq(taskState.latestKind, "question"),
          or(isNull(userTaskSnooze.until), lte(userTaskSnooze.until, now)),
        ),
      );
    const sharedBlockerScope = sql`b.task_id = ${task.id} AND b.task_id IN (SELECT id FROM task WHERE ${inJsonArray(task.boardId, sharedBoardIds)} AND ${inJsonArray(task.projectId, sharedProjectIds)} AND assigned_to_owner = 1 AND assigned_user_id = ${actor.userId} AND owner_completed_at IS NULL AND cancelled_at IS NULL AND (dependency_ids <> '[]' OR schedule_id IS NOT NULL))`;
    const sharedMemberTasks = db
      .select({ n: count() })
      .from(task)
      .innerJoin(taskState, eq(taskState.taskId, task.id))
      .innerJoin(taskCandidate, eq(taskCandidate.taskId, task.id))
      .where(
        and(
          inJsonArray(task.boardId, sharedBoardIds),
          inJsonArray(task.projectId, sharedProjectIds),
          eq(task.assignedToOwner, true),
          eq(task.assignedUserId, actor.userId),
          isNull(task.cancelledAt),
          isNull(task.ownerCompletedAt),
          eq(taskState.status, "pending"),
          unblockedTaskSql(sharedBlockerScope),
          or(isNull(task.scheduledAt), lte(task.scheduledAt, now)),
          or(isNull(task.stepStartAt), lte(task.stepStartAt, now)),
          or(isNull(task.startAt), lte(task.startAt, now)),
        ),
      );
    const sharedDecisions = db
      .select({ n: count() })
      .from(task)
      .innerJoin(taskState, eq(taskState.taskId, task.id))
      .where(
        and(
          inJsonArray(task.boardId, sharedBoardIds),
          inJsonArray(task.projectId, sharedProjectIds),
          or(
            pendingProposal,
            sql`EXISTS (SELECT 1 FROM followup_proposal f WHERE f.source_id = ${task.id} AND f.decision IS NULL)`,
          ),
        ),
      );
    const [[sq], [sm], [sd]] = await db.batch([sharedQuestions, sharedMemberTasks, sharedDecisions]);
    total += (sq?.n ?? 0) + (sm?.n ?? 0) + (sd?.n ?? 0);
  }
  return total;
}

function movedProjectAssigneeUpdate(targetBoardId: string, nextProjectId: string | null) {
  const clearMovedMember = sql`${task.assignedToOwner} = 1 AND ${task.assignedUserId} IS NOT NULL AND NOT ${assignableMemberExistsSql(sql`${task.assignedUserId}`, targetBoardId, nextProjectId)}`;
  const clearMovedProxyAgent = sql`${task.assignedToOwner} = 0 AND ${task.assignedAgentId} IS NOT NULL AND EXISTS (
          SELECT 1 FROM agent a
          WHERE a.id = ${task.assignedAgentId}
            AND a.board_id = ${targetBoardId}
            AND a.source_agent_id IS NOT NULL
            AND a.proxy_project_id IS NOT ${nextProjectId}
        )`;
  return {
    assignedToOwner: sql<boolean>`CASE WHEN ${clearMovedMember} THEN 0 ELSE ${task.assignedToOwner} END`,
    assignedUserId: sql<string | null>`CASE WHEN ${clearMovedMember} THEN NULL ELSE ${task.assignedUserId} END`,
    assignedAgentId: sql<string | null>`CASE WHEN (${clearMovedMember}) OR (${clearMovedProxyAgent}) THEN NULL ELSE ${task.assignedAgentId} END`,
    assignmentVersion: sql<number>`CASE WHEN (${clearMovedMember}) OR (${clearMovedProxyAgent}) THEN ${task.assignmentVersion} + 1 ELSE ${task.assignmentVersion} END`,
  };
}

// Both moving a task to another board and deleting it remove the source row.
// Recheck history and incoming references in the DELETE, including JSON links.
function removableTaskGuard(taskId: string, sourceBoardId: string) {
  return and(
    isNull(task.cancelledAt),
    isNull(task.ownerCompletedAt),
    isNull(task.scheduleId),
    isNull(task.flowStep),
    isNull(task.duplicateOf),
    isNull(task.retryOf),
    sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${taskId})`,
    sql`NOT EXISTS (SELECT 1 FROM work_change WHERE task_id = ${taskId})`,
    sql`NOT EXISTS (SELECT 1 FROM work_proposal WHERE task_id = ${taskId})`,
    sql`NOT EXISTS (SELECT 1 FROM task c WHERE c.parent_id = ${taskId})`,
    sql`NOT EXISTS (SELECT 1 FROM task m WHERE m.duplicate_of = ${taskId})`,
    sql`NOT EXISTS (SELECT 1 FROM task r WHERE r.retry_of = ${taskId})`,
    sql`NOT EXISTS (SELECT 1 FROM task d WHERE d.board_id = ${sourceBoardId} AND EXISTS (SELECT 1 FROM json_each(d.dependency_ids) dep WHERE dep.value = ${taskId}))`,
    sql`NOT EXISTS (SELECT 1 FROM schedule_revision sr WHERE sr.board_id = ${sourceBoardId} AND sr.workflow IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(sr.workflow, '$.depends_on') dep WHERE dep.value = ${taskId}))`,
    sql`NOT EXISTS (SELECT 1 FROM followup_proposal f WHERE f.created_task_id = ${taskId} OR f.source_id = ${taskId})`,
  );
}

type OwnTaskMigrationParams = Readonly<{
  mode: "request" | "agent";
  actor: Actor;
  taskId: string;
  targetBoardId: string;
  targetProjectId: string;
  targetMemberUserId: string;
  requestVersion?: number;
  agentTaskVersion?: number;
  targetProxyAgentId?: string;
  input: Input;
  attrs: Partial<typeof task.$inferInsert>;
  hasWorkflowInput: boolean;
  tags?: Awaited<ReturnType<typeof prepareTaskTags>>;
}>;

// Atomically moves an unstarted standalone task from the actor's own board into an
// editable shared project on another board while preserving task ID, re-allocating
// board-local task numbers, converting/clearing assignees, checking owner storage
// limits for attachments, and guarding against concurrent edits or revocation.
async function migrateOwnTaskToSharedProject(
  db: TaskDatabase,
  params: OwnTaskMigrationParams,
) {
  const {
    mode,
    actor,
    taskId,
    targetBoardId,
    targetProjectId,
    targetMemberUserId,
    requestVersion,
    agentTaskVersion,
    targetProxyAgentId,
    input,
    attrs,
    hasWorkflowInput,
    tags,
  } = params;
  const sourceBoardId = actor.boardId;

  const [[rawTask], attachments, documents, [blockers], [targetPlanRow], [targetUsageRow]] = await db.batch([
    db
      .select()
      .from(task)
      .where(and(eq(task.id, taskId), eq(task.boardId, sourceBoardId)))
      .limit(1),
    db
      .select()
      .from(taskAttachment)
      .where(and(eq(taskAttachment.boardId, sourceBoardId), eq(taskAttachment.taskId, taskId)))
      .orderBy(asc(taskAttachment.id)),
    db
      .select()
      .from(taskDocument)
      .where(and(eq(taskDocument.boardId, sourceBoardId), eq(taskDocument.taskId, taskId)))
      .orderBy(asc(taskDocument.id)),
    db
      .select({
        hasEvent: sql<number>`EXISTS (SELECT 1 FROM task_event WHERE task_id = ${taskId})`.as("has_event"),
        hasChild: sql<number>`EXISTS (SELECT 1 FROM task c WHERE c.parent_id = ${taskId})`.as("has_child"),
        hasDependentTask: sql<number>`EXISTS (SELECT 1 FROM task d WHERE d.board_id = ${sourceBoardId} AND EXISTS (SELECT 1 FROM json_each(d.dependency_ids) dep WHERE dep.value = ${taskId}))`.as("has_dep_task"),
        hasDependentSchedule: sql<number>`EXISTS (SELECT 1 FROM schedule_revision sr WHERE sr.board_id = ${sourceBoardId} AND sr.workflow IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(sr.workflow, '$.depends_on') dep WHERE dep.value = ${taskId}))`.as("has_dep_schedule"),
        hasDuplicateMember: sql<number>`EXISTS (SELECT 1 FROM task m WHERE m.duplicate_of = ${taskId})`.as("has_dup_member"),
        hasRetryChild: sql<number>`EXISTS (SELECT 1 FROM task r WHERE r.retry_of = ${taskId})`.as("has_retry_child"),
        hasFollowup: sql<number>`EXISTS (SELECT 1 FROM followup_proposal f WHERE f.created_task_id = ${taskId} OR f.source_id = ${taskId})`.as("has_followup"),
      })
      .from(board)
      .where(eq(board.id, sourceBoardId))
      .limit(1),
    boardPlanQuery(db, targetBoardId),
    db
      .select({
        used: sql<number>`(SELECT coalesce(sum(size), 0) FROM task_attachment WHERE board_id = ${targetBoardId}) + (SELECT coalesce(sum(size), 0) FROM task_document WHERE board_id = ${targetBoardId})`.as("used"),
      })
      .from(board)
      .where(eq(board.id, targetBoardId)),
  ]);

  if (!rawTask) missing();
  if (rawTask.scheduleId !== null || rawTask.flowStep !== null) forbidden();
  if (mode === "request") {
    if (!rawTask.requestUpdatedAt || rawTask.createdBy !== null || !rawTask.requestId) forbidden();
    if (rawTask.ownerCompletedAt) {
      throw new TaskError(409, "すでに完了しているため、編集できません。");
    }
    if (rawTask.cancelledAt) {
      throw new TaskError(409, "すでに中止されているため、編集できません。");
    }
    if (blockers?.hasEvent) {
      throw new TaskError(409, "AI がすでに着手したため、編集できません。");
    }
    if (rawTask.requestUpdatedAt.getTime() !== requestVersion) {
      throw new TaskError(409, "ほかの画面で依頼が更新されました。最新の内容を確認してください。");
    }
  } else {
    if (rawTask.createdBy !== actor.agentId || rawTask.requestId !== null) forbidden();
    if (rawTask.quickRequest) {
      throw new TaskError(
        403,
        "ざっくり依頼の分類は受付の振り分け、または所有者の依頼編集から変更してください。",
      );
    }
    if (rawTask.cancelledAt || rawTask.ownerCompletedAt || blockers?.hasEvent) {
      throw new TaskError(409, "着手済みまたは終了済みのタスクは共有プロジェクトへ移動できません。");
    }
  }

  if (blockers?.hasChild) {
    throw new TaskError(409, "サブタスクがあるため、共有プロジェクトへ移動できません。");
  }
  if (blockers?.hasDependentTask) {
    throw new TaskError(409, "他のタスクの先行タスクになっているため、共有プロジェクトへ移動できません。");
  }
  if (blockers?.hasDependentSchedule) {
    throw new TaskError(409, "定期予定の先行タスクになっているため、共有プロジェクトへ移動できません。");
  }
  if (rawTask.duplicateOf !== null || blockers?.hasDuplicateMember) {
    throw new TaskError(
      409,
      "同じ作業のまとめに含まれているため、共有プロジェクトへ移動できません。まとめを解除してから移動してください。",
    );
  }
  if (rawTask.retryOf !== null || blockers?.hasRetryChild) {
    throw new TaskError(409, "再実行の履歴と紐付いているため、共有プロジェクトへ移動できません。");
  }
  if (blockers?.hasFollowup) {
    throw new TaskError(409, "提案から作成されたタスクのため、共有プロジェクトへ移動できません。");
  }

  if (!("parentId" in attrs) && rawTask.parentId !== null) {
    bad("親タスクを解除してから共有プロジェクトへ移動してください。");
  }
  if (!("dependencyIds" in attrs) && rawTask.dependencyIds.length > 0) {
    bad("先行タスクを解除してから共有プロジェクトへ移動してください。");
  }
  const nextParentId = "parentId" in attrs ? (attrs.parentId ?? null) : null;
  const nextDependencyIds = "dependencyIds" in attrs ? (attrs.dependencyIds ?? []) : [];
  if (nextParentId !== null && rawTask.assignedToOwner) {
    bad(
      mode === "request"
        ? "自分担当のタスクに親タスクは指定できません。"
        : "自分担当のタスクはサブタスクにできません。",
    );
  }

  let workflowWrite: Awaited<ReturnType<typeof resolveTaskWorkflowWrite>> | undefined;
  let nextWorkflow: TaskWorkflow | null = rawTask.workflow;
  if (hasWorkflowInput) {
    if (rawTask.quickRequest && input.workflow !== null) {
      bad("ざっくり依頼には子タスクの実行順を設定できません。");
    }
    if (input.workflow !== null) {
      if (rawTask.assignedToOwner) {
        bad("人担当のタスクには子タスクの実行順を設定できません。");
      }
      if (nextParentId) {
        bad("サブタスクには子タスクの実行順を設定できません。");
      }
    }
    workflowWrite = await resolveTaskWorkflowWrite(
      db,
      targetBoardId,
      input.workflow,
      mode === "agent" ? { agentId: targetProxyAgentId } : {},
    );
    nextWorkflow = workflowWrite.workflow;
  } else if (rawTask.workflow !== null) {
    if (nextParentId !== null) {
      bad("子タスクの実行順が設定されているタスクはサブタスクにできません。");
    }
    if (workflowAgentIds(rawTask.workflow).length > 0) {
      bad("子タスクの担当 AI を共有プロジェクトの AI に変更してから移動してください。");
    }
  }

  const totalAttachmentBytes =
    attachments.reduce((sum, att) => sum + att.size, 0) +
    documents.reduce((sum, doc) => sum + doc.size, 0);
  const storageLimitSql = boardPlanLimitSql(targetBoardId, "attachmentStorageLimitBytes");
  if (attachments.length > 0 || documents.length > 0) {
    const targetPlan = resolveBoardPlan(planIdFromRow(targetPlanRow));
    if (!allowsAttachmentStorageChange(targetPlan, Number(targetUsageRow?.used ?? 0), totalAttachmentBytes)) {
      throw new TaskError(
        413,
        "共有プロジェクト所有者のボードの添付ファイル保存容量を超えます。不要な添付を削除してから移動してください。",
      );
    }
  }

  let nextAssignedToOwner = false;
  let nextAssignedUserId: string | null = null;
  let nextAssignedAgentId: string | null = null;
  let nextAssignmentVersion = rawTask.assignmentVersion;
  let assigneeGuardSql: SQL | undefined;
  if (rawTask.assignedToOwner) {
    const candidateUserId = rawTask.assignedUserId ?? targetMemberUserId;
    const resolvedHuman = await resolveAssignableUser(
      db,
      targetBoardId,
      targetProjectId,
      candidateUserId,
    );
    if (resolvedHuman) {
      const ownerSentinel = await ensureOwnerAgent(db, targetBoardId);
      nextAssignedToOwner = true;
      nextAssignedUserId = resolvedHuman.isBoardOwner ? null : resolvedHuman.userId;
      nextAssignedAgentId = ownerSentinel;
      if (nextAssignedUserId) {
        assigneeGuardSql = assignableMemberExistsSql(
          nextAssignedUserId,
          targetBoardId,
          targetProjectId,
        );
      }
    } else {
      nextAssignmentVersion += 1;
    }
  } else if (rawTask.assignedAgentId) {
    const resolvedAgent = await resolveAssignableProjectAgent(
      db,
      targetBoardId,
      targetProjectId,
      rawTask.assignedAgentId,
    );
    if (resolvedAgent) {
      nextAssignedAgentId = resolvedAgent.agentId;
      assigneeGuardSql = resolvedAgent.guardSql;
      if (resolvedAgent.agentId !== rawTask.assignedAgentId) {
        nextAssignmentVersion += 1;
      }
    } else {
      nextAssignmentVersion += 1;
    }
  }

  const now = new Date();
  const nextRequestUpdatedAt =
    mode === "request"
      ? new Date(Math.max(now.getTime(), requestVersion! + 1, rawTask.createdAt.getTime()))
      : null;
  const nextRequestId = mode === "request" ? randomUUID() : null;
  const nextCreatedBy = mode === "agent" ? targetProxyAgentId! : null;
  const nextRequestedByUserId = mode === "request" ? actor.userId! : null;
  const nextAssignedAt = nextAssignedAgentId
    ? (rawTask.assignedAgentId === nextAssignedAgentId ? rawTask.assignedAt : now)
    : null;
  const nextIntakeRoutingReason =
    nextAssignedAgentId === rawTask.assignedAgentId ? rawTask.intakeRoutingReason : null;
  const nextTitle = attrs.title ?? rawTask.title;
  const nextDescription = attrs.description ?? rawTask.description;
  const nextStructuredBrief =
    "structuredBrief" in attrs ? (attrs.structuredBrief ?? null) : rawTask.structuredBrief;
  const nextPriority = attrs.priority ?? rawTask.priority;
  const nextDueOn = "dueOn" in attrs ? (attrs.dueOn ?? null) : rawTask.dueOn;
  const nextStartAt = "startAt" in attrs ? (attrs.startAt ?? null) : rawTask.startAt;
  const startRangeError = validateStartAtAgainstDueOn(nextStartAt?.getTime() ?? null, nextDueOn);
  if (startRangeError) bad(startRangeError);
  const nextQuickProjectLocked =
    mode === "request" && rawTask.quickRequest ? true : rawTask.quickProjectLocked;

  const accessGuard =
    mode === "request"
      ? projectAccessExistsSql(actor.userId!, targetBoardId, targetProjectId, "edit")
      : proxyAgentActiveSql(
          targetProxyAgentId!,
          targetBoardId,
          targetProjectId,
          targetMemberUserId,
          actor.agentId!,
          "edit",
        );

  const parentTargetGuard = nextParentId
    ? sql`EXISTS (
        SELECT 1 FROM task p
        JOIN task_state s ON s.task_id = p.id
        WHERE p.id = ${nextParentId}
          AND p.board_id = ${targetBoardId}
          AND p.project_id = ${targetProjectId}
          AND p.assigned_to_owner = 0
          AND p.owner_completed_at IS NULL
          AND p.cancelled_at IS NULL
          AND s.status NOT IN ('completed', 'cancelled')
      )`
    : undefined;

  const depTargetGuard = nextDependencyIds.length
    ? sql`(SELECT count(*) FROM task dep
        WHERE dep.board_id = ${targetBoardId}
          AND dep.project_id = ${targetProjectId}
          AND dep.assigned_to_owner = 0
          AND dep.id IN (SELECT value FROM json_each(${JSON.stringify(nextDependencyIds)}))) = ${nextDependencyIds.length}`
    : undefined;

  const attachmentSnapshots = attachments.map((att) => ({
    id: att.id,
    size: att.size,
    objectKey: att.objectKey,
    preview: att.preview,
  }));
  const documentSnapshots = documents.map((doc) => ({
    id: doc.id,
    size: doc.size,
    objectKey: doc.objectKey,
  }));
  const combinedTargetUsedSql = sql`(SELECT coalesce(sum(size), 0) FROM task_attachment WHERE board_id = ${targetBoardId}) + (SELECT coalesce(sum(size), 0) FROM task_document WHERE board_id = ${targetBoardId})`;
  const legacyAttachmentGuard =
    attachments.length === 0
      ? sql`NOT EXISTS (SELECT 1 FROM task_attachment a WHERE a.task_id = ${taskId})`
      : and(
          sql`(SELECT count(*) FROM task_attachment a WHERE a.task_id = ${taskId}) = ${attachments.length}`,
          sql`(SELECT count(*) FROM task_attachment a
            JOIN json_each(${JSON.stringify(attachmentSnapshots)}) snap
              ON a.id = json_extract(snap.value, '$.id')
             AND a.size = json_extract(snap.value, '$.size')
             AND a.object_key IS json_extract(snap.value, '$.objectKey')
             AND a.preview IS json_extract(snap.value, '$.preview')
            WHERE a.board_id = ${sourceBoardId}
              AND a.task_id = ${taskId}) = ${attachments.length}`,
        );
  const documentGuard =
    documents.length === 0
      ? sql`NOT EXISTS (SELECT 1 FROM task_document d WHERE d.task_id = ${taskId})`
      : and(
          sql`(SELECT count(*) FROM task_document d WHERE d.task_id = ${taskId}) = ${documents.length}`,
          sql`(SELECT count(*) FROM task_document d
            JOIN json_each(${JSON.stringify(documentSnapshots)}) snap
              ON d.id = json_extract(snap.value, '$.id')
             AND d.size = json_extract(snap.value, '$.size')
             AND d.object_key = json_extract(snap.value, '$.objectKey')
            WHERE d.board_id = ${sourceBoardId}
              AND d.task_id = ${taskId}) = ${documents.length}`,
        );
  const attachmentGuard = and(
    legacyAttachmentGuard,
    documentGuard,
    totalAttachmentBytes > 0
      ? sql`(${storageLimitSql} IS NULL OR (${combinedTargetUsedSql}) + ${totalAttachmentBytes} <= ${storageLimitSql})`
      : undefined,
  );

  const deleteSource = db
    .delete(task)
    .where(
      and(
        eq(task.id, taskId),
        eq(task.boardId, sourceBoardId),
        mode === "request"
          ? and(
              eq(task.requestUpdatedAt, new Date(requestVersion!)),
              isNull(task.createdBy),
              isNotNull(task.requestId),
            )
          : and(
              eq(task.createdBy, actor.agentId!),
              isNull(task.requestId),
              eq(task.quickRequest, false),
              sql`(SELECT version FROM task_state WHERE task_id = ${taskId}) = ${agentTaskVersion!}`,
            ),
        removableTaskGuard(taskId, sourceBoardId),
        accessGuard,
        assigneeGuardSql,
        workflowWrite?.delegationGuard,
        workflowWrite?.stepGuard,
        parentTargetGuard,
        depTargetGuard,
        attachmentGuard,
        tags?.guard,
      ),
    )
    .returning({ id: task.id });

  const insertTarget = db
    .insert(task)
    .select(
      db
        .select({
          id: sql<string>`${taskId}`.as("id"),
          boardId: sql<string>`${targetBoardId}`.as("board_id"),
          projectId: sql<string | null>`${targetProjectId}`.as("project_id"),
          priority: sql<typeof nextPriority>`${nextPriority}`.as("priority"),
          dueOn: sql<string | null>`${nextDueOn}`.as("due_on"),
          flowStep: sql<number | null>`NULL`.as("flow_step"),
          parentId: sql<string | null>`${nextParentId}`.as("parent_id"),
          dependencyIds: sql<string[]>`${JSON.stringify(nextDependencyIds)}`.as("dependency_ids"),
          cancelledAt: sql<Date | null>`NULL`.as("cancelled_at"),
          retryOf: sql<string | null>`NULL`.as("retry_of"),
          title: sql<string>`${nextTitle}`.as("title"),
          description: sql<string>`${nextDescription}`.as("description"),
          structuredBrief: sql<StructuredBrief | null>`${nextStructuredBrief ? JSON.stringify(nextStructuredBrief) : null}`.as("structured_brief"),
          createdAt: sql<Date>`${rawTask.createdAt.getTime()}`.as("created_at"),
          createdBy: sql<string | null>`${nextCreatedBy}`.as("created_by"),
          assignedAgentId: sql<string | null>`${nextAssignedAgentId}`.as("assigned_agent_id"),
          assignedToOwner: sql<boolean>`${nextAssignedToOwner ? 1 : 0}`.as("assigned_to_owner"),
          ownerCompletedAt: sql<Date | null>`NULL`.as("owner_completed_at"),
          ownerCompletionNote: sql<string | null>`NULL`.as("owner_completion_note"),
          assignedAt: sql<Date | null>`${nextAssignedAt ? nextAssignedAt.getTime() : null}`.as("assigned_at"),
          assignmentVersion: sql<number>`${nextAssignmentVersion}`.as("assignment_version"),
          duplicateOf: sql<string | null>`NULL`.as("duplicate_of"),
          duplicateVersion: sql<number>`${rawTask.duplicateVersion}`.as("duplicate_version"),
          requestId: sql<string | null>`${nextRequestId}`.as("request_id"),
          intake: sql<boolean>`${rawTask.intake ? 1 : 0}`.as("intake"),
          intakeRoutingReason: sql<string | null>`${nextIntakeRoutingReason}`.as("intake_routing_reason"),
          hayateUntil: sql<Date | null>`NULL`.as("hayate_until"),
          hayateDecision: sql<HayateDecision | null>`${rawTask.hayateDecision ? JSON.stringify(rawTask.hayateDecision) : null}`.as("hayate_decision"),
          quickRequest: sql<boolean>`${rawTask.quickRequest ? 1 : 0}`.as("quick_request"),
          quickProjectLocked: sql<boolean>`${nextQuickProjectLocked ? 1 : 0}`.as("quick_project_locked"),
          quickProjectReason: sql<string | null>`NULL`.as("quick_project_reason"),
          requestUpdatedAt: sql<Date | null>`${nextRequestUpdatedAt ? nextRequestUpdatedAt.getTime() : null}`.as("request_updated_at"),
          scheduleId: sql<string | null>`NULL`.as("schedule_id"),
          revisionAt: sql<Date | null>`NULL`.as("revision_at"),
          scheduledAt: sql<Date | null>`NULL`.as("scheduled_at"),
          stepStartAt: sql<Date | null>`NULL`.as("step_start_at"),
          requestedByUserId: sql<string | null>`${nextRequestedByUserId}`.as("requested_by_user_id"),
          assignedUserId: sql<string | null>`${nextAssignedUserId}`.as("assigned_user_id"),
          workflow: sql<TaskWorkflow | null>`${nextWorkflow ? JSON.stringify(nextWorkflow) : null}`.as("workflow"),
          tagRevision: sql<string | null>`${tags ? tags.revision : null}`.as("tag_revision"),
          startAt: sql<Date | null>`${nextStartAt ? nextStartAt.getTime() : null}`.as("start_at"),
          flowStage: sql<number | null>`NULL`.as("flow_stage"),
          flowLane: sql<number | null>`NULL`.as("flow_lane"),
        })
        .from(board)
        .where(and(eq(board.id, targetBoardId), sql`changes() = 1`)),
    )
    .returning({ id: task.id });

  const objectKeys = attachments
    .map((att) => att.objectKey)
    .filter((key): key is string => Boolean(key));
  const targetTaskExists = sql`EXISTS (SELECT 1 FROM task WHERE id = ${taskId} AND board_id = ${targetBoardId})`;
  const stageAttachments = objectKeys.length
    ? [
        db
          .update(attachmentCleanup)
          .set({ staged: true })
          .where(and(inJsonArray(attachmentCleanup.key, objectKeys), targetTaskExists)),
      ]
    : [];
  const restoreAttachments = attachments.map((att) =>
    db.insert(taskAttachment).select(
      db
        .select({
          id: sql<string>`${att.id}`.as("id"),
          boardId: sql<string>`${targetBoardId}`.as("board_id"),
          taskId: sql<string>`${taskId}`.as("task_id"),
          shared: sql<boolean>`${att.shared ? 1 : 0}`.as("shared"),
          deleteOnly: sql<boolean>`${att.deleteOnly ? 1 : 0}`.as("delete_only"),
          submittedBy: sql<string | null>`${att.submittedBy}`.as("submitted_by"),
          submittedAt: sql<Date | null>`${att.submittedAt ? att.submittedAt.getTime() : null}`.as("submitted_at"),
          name: sql<string>`${att.name}`.as("name"),
          media: sql<typeof att.media>`${att.media}`.as("media"),
          size: sql<number>`${att.size}`.as("size"),
          preview: sql<string | null>`${att.preview}`.as("preview"),
          objectKey: sql<string | null>`${att.objectKey}`.as("object_key"),
          sha256: sql<string | null>`${att.sha256}`.as("sha256"),
          annotations: sql`${att.annotations ? JSON.stringify(att.annotations) : null}`.as("annotations"),
          migrateAfter: sql<number>`${att.migrateAfter}`.as("migrate_after"),
        })
        .from(board)
        .where(and(eq(board.id, targetBoardId), targetTaskExists)),
    ),
  );
  const restoreDocuments = documents.map((doc) =>
    db.insert(taskDocument).select(
      db
        .select({
          id: sql<string>`${doc.id}`.as("id"),
          boardId: sql<string>`${targetBoardId}`.as("board_id"),
          taskId: sql<string>`${taskId}`.as("task_id"),
          shared: sql<boolean>`${doc.shared ? 1 : 0}`.as("shared"),
          deleteOnly: sql<boolean>`${doc.deleteOnly ? 1 : 0}`.as("delete_only"),
          submittedBy: sql<string | null>`${doc.submittedBy}`.as("submitted_by"),
          submittedAt: sql<Date | null>`${doc.submittedAt ? doc.submittedAt.getTime() : null}`.as("submitted_at"),
          name: sql<string>`${doc.name}`.as("name"),
          media: sql<typeof doc.media>`${doc.media}`.as("media"),
          size: sql<number>`${doc.size}`.as("size"),
          objectKey: sql<string>`${doc.objectKey}`.as("object_key"),
          sha256: sql<string>`${doc.sha256}`.as("sha256"),
        })
        .from(board)
        .where(and(eq(board.id, targetBoardId), targetTaskExists)),
    ),
  );
  const tagWrites = tags ? [...tags.links(taskId)] : [];

  const batchResults = await db.batch([
    deleteSource,
    insertTarget,
    ...stageAttachments,
    ...restoreAttachments,
    ...restoreDocuments,
    ...tagWrites,
  ] as [typeof deleteSource, typeof insertTarget, ...typeof stageAttachments]);
  const deleted = (batchResults[0] as { id: string }[])[0];
  const inserted = (batchResults[1] as { id: string }[])[0];
  if (deleted && inserted) return detail(db, actor, taskId);

  if (mode === "request") {
    const fresh = await resolveProjectAccess(db, actor, targetProjectId);
    if (!fresh) missing();
    if (!canEditProjectTasks(fresh.role)) forbidden();
  } else {
    const fresh = await resolveAgentProjectAccess(db, actor, targetProjectId);
    if (!fresh) missing();
    if (!canEditProjectTasks(fresh.role)) forbidden();
    const [activeProxy] = await db
      .select({ id: agent.id })
      .from(agent)
      .where(and(eq(agent.id, targetProxyAgentId!), eq(agent.boardId, targetBoardId), accessGuard))
      .limit(1);
    if (!activeProxy) forbidden();
  }
  if (tags && !(await tags.isValid())) conflict();
  if (workflowWrite?.delegationGuard && mode === "agent") {
    if (!(await stepPermission(db, targetBoardId, targetProxyAgentId!)).length) forbidden();
  }
  if (workflowWrite?.stepAgentIds.length) {
    const active = await db
      .select({ id: agent.id })
      .from(agent)
      .where(and(activeAgentsOnBoard(targetBoardId), inArray(agent.id, workflowWrite.stepAgentIds)));
    if (active.length !== workflowWrite.stepAgentIds.length) {
      bad("子タスクの担当には同じボードの有効なAIを指定してください。");
    }
  }
  if (attachments.length > 0 || documents.length > 0) {
    const [[freshPlanRow], [freshUsageRow]] = await db.batch([
      boardPlanQuery(db, targetBoardId),
      db
        .select({ used: sql<number>`${combinedTargetUsedSql}`.as("used") })
        .from(board)
        .where(eq(board.id, targetBoardId)),
    ]);
    const freshPlan = resolveBoardPlan(planIdFromRow(freshPlanRow));
    if (!allowsAttachmentStorageChange(freshPlan, Number(freshUsageRow?.used ?? 0), totalAttachmentBytes)) {
      throw new TaskError(
        413,
        "共有プロジェクト所有者のボードの添付ファイル保存容量を超えます。不要な添付を削除してから移動してください。",
      );
    }
  }
  if (mode === "request") {
    const current = await loadAccessibleTask(db, actor, taskId);
    if (!current) missing();
    if (!current.requestUpdatedAt) forbidden();
    throw new TaskError(
      409,
      current.ownerCompletedAt
        ? "すでに完了しているため、編集できません。"
        : current.agentId
          ? "AI がすでに着手したため、編集できません。"
          : "ほかの画面で依頼が更新されました。最新の内容を確認してください。",
    );
  }
  conflict();
}

const quickPlanFields = ["priority", "dueOn", "startAt"];
const planFields = [...quickPlanFields, "parentId", "dependencyIds"];

export async function writeTask(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  id?: string,
) {
  if (!actor.agentId) forbidden();
  fields(input, "title", "description", "brief", "projectId", "workflow", ...planFields);
  if (!id) {
    let targetBoardId = actor.boardId;
    let effectiveAgentId = actor.agentId;
    let sharedProjectId: string | undefined;
    let sharedAccess: Awaited<ReturnType<typeof resolveAgentProjectAccess>> | null = null;
    if (typeof input.projectId === "string" && input.projectId.trim()) {
      const projectAccess = await resolveAgentProjectAccess(db, actor, input.projectId.trim());
      if (!projectAccess) missing();
      if (projectAccess.shared) {
        if (!canEditProjectTasks(projectAccess.role)) forbidden();
        targetBoardId = projectAccess.boardId;
        effectiveAgentId = projectAccess.effectiveAgentId;
        sharedProjectId = projectAccess.projectId;
        sharedAccess = projectAccess;
      }
    }
    const effectiveActor: Actor = sharedAccess
      ? { boardId: targetBoardId, agentId: effectiveAgentId }
      : actor;
    const attrs = await taskFields(db, effectiveActor, input, false, sharedProjectId);
    let workflowWrite: Awaited<ReturnType<typeof resolveTaskWorkflowWrite>> | undefined;
    if (input.workflow !== undefined) {
      if (input.workflow !== null && attrs.parentId) {
        bad("サブタスクには子タスクの実行順を設定できません。");
      }
      workflowWrite = await resolveTaskWorkflowWrite(db, targetBoardId, input.workflow, {
        agentId: effectiveAgentId,
      });
      attrs.workflow = workflowWrite.workflow;
    }
    if (sharedAccess) {
      const ensured = await ensureProxyAgent(
        db,
        sharedAccess.boardId,
        sharedAccess.projectId,
        actor.agentId,
        sharedAccess.memberUserId,
      );
      if (!ensured) forbidden();
      effectiveAgentId = ensured;
    }
    const taskId = randomUUID();
    const proxyGuard = sharedAccess
      ? proxyAgentActiveSql(
          effectiveAgentId,
          targetBoardId,
          sharedProjectId!,
          sharedAccess.memberUserId,
          actor.agentId,
          "edit",
        )
      : undefined;
    const insertGuard = and(proxyGuard, workflowWrite?.delegationGuard, workflowWrite?.stepGuard);
    try {
      await db.insert(task).values({
        id: taskId,
        boardId: insertGuard
          ? sql<string>`CASE WHEN ${insertGuard} THEN ${targetBoardId} ELSE NULL END`
          : targetBoardId,
        createdBy: effectiveAgentId,
        createdAt: new Date(),
        title: attrs.title!,
        description: attrs.description!,
        ...attrs,
      });
    } catch (error) {
      if (sharedAccess) {
        const fresh = await resolveAgentProjectAccess(db, actor, sharedProjectId!);
        if (!fresh) missing();
        if (!canEditProjectTasks(fresh.role)) forbidden();
        const [activeProxy] = await db
          .select({ id: agent.id })
          .from(agent)
          .where(and(eq(agent.id, effectiveAgentId), eq(agent.boardId, targetBoardId), proxyGuard!))
          .limit(1);
        if (!activeProxy) forbidden();
      }
      if (workflowWrite?.delegationGuard) {
        if (!(await stepPermission(db, targetBoardId, effectiveAgentId)).length) forbidden();
      }
      if (workflowWrite?.stepAgentIds.length) {
        const active = await db
          .select({ id: agent.id })
          .from(agent)
          .where(and(activeAgentsOnBoard(targetBoardId), inArray(agent.id, workflowWrite.stepAgentIds)));
        if (active.length !== workflowWrite.stepAgentIds.length) {
          bad("子タスクの担当には同じボードの有効なAIを指定してください。");
        }
      }
      throw error;
    }
    return detail(db, actor, taskId);
  }
  if (!Object.keys(input).length) bad();
  let sharedAccess: AgentTaskAccess | undefined;
  let current: Awaited<ReturnType<typeof loadAccessibleTask>> = (
    await listTasks(db, actor, new URLSearchParams(), id)
  )[0];
  if (!current) {
    const agentAccess = await resolveAgentTaskAccess(db, actor, id);
    if (!agentAccess || !agentAccess.shared || !agentAccess.projectId) missing();
    if (!canEditProjectTasks(agentAccess.role)) forbidden();
    sharedAccess = agentAccess;
    current = await loadAccessibleTask(db, actor, id, agentAccess);
  }
  if (!current) missing();
  if (sharedAccess && "projectId" in input && input.projectId !== sharedAccess.projectId)
    forbidden();
  if (!sharedAccess && typeof input.projectId === "string" && input.projectId.trim()) {
    const migrationProject = await resolveAgentProjectAccess(db, actor, input.projectId.trim());
    if (!migrationProject) missing();
    if (migrationProject.shared) {
      if (!canEditProjectTasks(migrationProject.role)) forbidden();
      const targetActor: Actor = {
        boardId: migrationProject.boardId,
        agentId: migrationProject.effectiveAgentId,
      };
      const attrs = await taskFields(db, targetActor, input, true, migrationProject.projectId);
      const hasWorkflowInput = input.workflow !== undefined;
      if (current.paused) conflict();
      if ((current.agentId ?? current.createdBy) !== actor.agentId) forbidden();
      if (current.intake && ("title" in attrs || "description" in attrs)) forbidden();
      if (current.quickRequest) {
        throw new TaskError(
          403,
          "ざっくり依頼の分類は受付の振り分け、または所有者の依頼編集から変更してください。",
        );
      }
      if (current.status !== "pending") {
        throw new TaskError(409, "着手済みまたは終了済みのタスクは共有プロジェクトへ移動できません。");
      }
      const ensured = await ensureProxyAgent(
        db,
        migrationProject.boardId,
        migrationProject.projectId,
        actor.agentId,
        migrationProject.memberUserId,
      );
      if (!ensured) forbidden();
      return migrateOwnTaskToSharedProject(db, {
        mode: "agent",
        actor,
        taskId: id,
        targetBoardId: migrationProject.boardId,
        targetProjectId: migrationProject.projectId,
        targetMemberUserId: migrationProject.memberUserId,
        agentTaskVersion: current.version,
        targetProxyAgentId: ensured,
        input,
        attrs,
        hasWorkflowInput,
      });
    }
  }
  const targetBoardId = sharedAccess ? sharedAccess.boardId : actor.boardId;
  const effectiveAgentId = sharedAccess ? sharedAccess.effectiveAgentId : actor.agentId;
  const effectiveActor: Actor = sharedAccess
    ? { boardId: targetBoardId, agentId: effectiveAgentId }
    : actor;
  const attrs = await taskFields(
    db,
    effectiveActor,
    input,
    true,
    sharedAccess?.projectId ?? undefined,
  );
  const hasWorkflowInput = input.workflow !== undefined;
  const hasStartAtInput = "startAt" in attrs;
  const hasDueOnInput = "dueOn" in attrs;
  if (!Object.keys(attrs).length && !hasWorkflowInput) bad();
  if (current.paused) conflict();
  const [rawMeta] = await db
    .select({
      flowStep: task.flowStep,
      scheduleId: task.scheduleId,
      parentId: task.parentId,
      workflow: task.workflow,
      dueOn: task.dueOn,
      startAt: task.startAt,
    })
    .from(task)
    .where(and(eq(task.id, id), eq(task.boardId, targetBoardId)))
    .limit(1);
  if (!rawMeta) missing();
  if ((current.agentId ?? current.createdBy) !== effectiveAgentId) forbidden();
  if (rawMeta.flowStep !== null && current.status === "pending" && current.assignedAgentId && current.assignedAgentId !== effectiveAgentId)
    forbidden();
  // Scope and findings belong in progress reports; preserve the human's brief.
  if (current.intake && ("title" in attrs || "description" in attrs))
    forbidden();
  if (
    (rawMeta.scheduleId !== null || rawMeta.flowStep !== null) &&
    ("projectId" in attrs || "title" in attrs || "description" in attrs)
  )
    forbidden();
  if (hasWorkflowInput && (rawMeta.scheduleId !== null || rawMeta.flowStep !== null))
    forbidden();
  if (hasStartAtInput && (rawMeta.scheduleId !== null || rawMeta.flowStep !== null))
    forbidden();
  if (current.quickRequest && "projectId" in attrs)
    throw new TaskError(403, "ざっくり依頼の分類は受付の振り分け、または所有者の依頼編集から変更してください。");
  if (hasWorkflowInput && current.quickRequest)
    bad("ざっくり依頼には子タスクの実行順を設定できません。");
  if (current.status === "completed" || current.status === "cancelled")
    conflict();
  if (
    current.status !== "pending" &&
    ("parentId" in attrs || "dependencyIds" in attrs || hasWorkflowInput)
  )
    conflict();
  if (current.status !== "pending" && hasStartAtInput)
    conflict();
  if (hasStartAtInput || hasDueOnInput) {
    const nextStartAt = hasStartAtInput ? (attrs.startAt ?? null) : rawMeta.startAt;
    const nextDueOn = hasDueOnInput ? (attrs.dueOn ?? null) : rawMeta.dueOn;
    const rangeError = validateStartAtAgainstDueOn(nextStartAt?.getTime() ?? null, nextDueOn);
    if (rangeError) bad(rangeError);
  }
  if ("parentId" in attrs && attrs.parentId !== null && current.assignedToOwner)
    bad("自分担当のタスクはサブタスクにできません。");
  let workflowWrite: Awaited<ReturnType<typeof resolveTaskWorkflowWrite>> | undefined;
  if (hasWorkflowInput) {
    if (input.workflow !== null) {
      if (current.assignedToOwner)
        bad("人担当のタスクには子タスクの実行順を設定できません。");
      const nextParentId = "parentId" in attrs ? attrs.parentId : rawMeta.parentId;
      if (nextParentId)
        bad("サブタスクには子タスクの実行順を設定できません。");
    }
    workflowWrite = await resolveTaskWorkflowWrite(db, targetBoardId, input.workflow, {
      agentId: effectiveAgentId,
      priorWorkflow: rawMeta.workflow,
    });
    attrs.workflow = workflowWrite.workflow;
  } else if ("parentId" in attrs && attrs.parentId !== null && rawMeta.workflow !== null) {
    bad("子タスクの実行順が設定されているタスクはサブタスクにできません。");
  }
  const proxyGuard = sharedAccess
    ? proxyAgentActiveSql(
        effectiveAgentId,
        targetBoardId,
        sharedAccess.projectId!,
        sharedAccess.memberUserId,
        actor.agentId,
        "edit",
      )
    : undefined;
  const moveCleanup =
    !sharedAccess && "projectId" in attrs
      ? movedProjectAssigneeUpdate(targetBoardId, attrs.projectId ?? null)
      : undefined;
  const update = db
    .update(task)
    .set({
      ...attrs,
      ...moveCleanup,
    })
    .where(
      and(
        eq(task.boardId, targetBoardId),
        eq(task.id, id),
        isNull(task.ownerCompletedAt),
        attrs.parentId
          ? and(eq(task.assignedToOwner, false), !hasWorkflowInput ? isNull(task.workflow) : undefined)
          : undefined,
        hasStartAtInput
          ? and(
              isNull(task.scheduleId),
              isNull(task.flowStep),
              sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,
            )
          : undefined,
        hasWorkflowInput
          ? and(
              isNull(task.scheduleId),
              isNull(task.flowStep),
              eq(task.quickRequest, false),
              sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,
            )
          : undefined,
        attrs.workflow ? and(eq(task.assignedToOwner, false), isNull(task.parentId)) : undefined,
        sharedAccess ? eq(task.projectId, sharedAccess.projectId!) : undefined,
        proxyGuard,
        workflowWrite?.delegationGuard,
        workflowWrite?.stepGuard,
        sql`(SELECT version FROM task_state WHERE task_id = ${task.id}) = ${current.version}`,
      ),
    )
    .returning({ id: task.id });
  const [updated] = moveCleanup ? (await db.batch([update, clearMovedTaskTags(db, id)]))[0] : await update;
  if (!updated) {
    if (sharedAccess) {
      const fresh = await resolveAgentTaskAccess(db, actor, id);
      if (!fresh) missing();
      if (!canEditProjectTasks(fresh.role)) forbidden();
      const [activeProxy] = await db
        .select({ id: agent.id })
        .from(agent)
        .where(and(eq(agent.id, effectiveAgentId), eq(agent.boardId, targetBoardId), proxyGuard!))
        .limit(1);
      if (!activeProxy) forbidden();
    }
    if (workflowWrite?.delegationGuard) {
      if (!(await stepPermission(db, targetBoardId, effectiveAgentId)).length) forbidden();
    }
    if (workflowWrite?.stepAgentIds.length) {
      const active = await db
        .select({ id: agent.id })
        .from(agent)
        .where(and(activeAgentsOnBoard(targetBoardId), inArray(agent.id, workflowWrite.stepAgentIds)));
      if (active.length !== workflowWrite.stepAgentIds.length) {
        bad("子タスクの担当には同じボードの有効なAIを指定してください。");
      }
    }
    conflict();
  }
  return detail(db, actor, id);
}

export async function loadAccessibleTask(
  db: TaskDatabase,
  actor: Actor,
  id: string,
  taskAccess?: {
    boardId: string;
    projectId: string | null;
    role: ProjectAccessRole;
    effectiveAgentId?: string;
  },
  includeBoardCompletion = false,
) {
  if (!taskAccess || taskAccess.boardId === actor.boardId) {
    const [current] = await listTasks(db, actor, new URLSearchParams(), id, includeBoardCompletion);
    return current;
  }
  if (!taskAccess.projectId) return undefined;
  let effectiveActor: Actor;
  let agentProxyIds: Map<string, string> | undefined;
  if (actor.userId) {
    effectiveActor = { boardId: taskAccess.boardId, userId: actor.userId };
  } else if (actor.agentId) {
    const proxyId =
      taskAccess.effectiveAgentId ?? proxyAgentId(taskAccess.projectId, actor.agentId);
    effectiveActor = { boardId: taskAccess.boardId, agentId: proxyId };
    agentProxyIds = new Map([[taskAccess.projectId, proxyId]]);
  } else {
    return undefined;
  }
  const now = new Date();
  const [raw] = await listTasksQuery(
    db,
    effectiveActor,
    new URLSearchParams(),
    id,
    includeBoardCompletion,
    false,
    now,
    { boardIds: [taskAccess.boardId], projectIds: [taskAccess.projectId] },
  );
  if (!raw) return undefined;
  const refIds = [
    ...new Set(
      [
        raw.parentId,
        raw.retryOf,
        ...raw.dependencyIds,
        ...raw.blockedBy,
        ...(raw.runWorkflow?.depends_on ?? []),
      ].filter((ref): ref is string => Boolean(ref)),
    ),
  ];
  let sameProjectIds = new Set<string>([raw.id]);
  if (refIds.length) {
    const visibleRefs = await db
      .select({ id: task.id })
      .from(task)
      .where(
        and(
          eq(task.boardId, taskAccess.boardId),
          eq(task.projectId, taskAccess.projectId),
          sql`${task.id} IN (SELECT value FROM json_each(${JSON.stringify(refIds)}))`,
        ),
      );
    sameProjectIds = new Set([raw.id, ...visibleRefs.map((r) => r.id)]);
  }
  const masked = maskSharedRowLinks(raw, sameProjectIds);
  return hydrateListedTasks(
    [masked],
    actor,
    now,
    new Map([[taskAccess.projectId, taskAccess.role]]),
    undefined,
    undefined,
    agentProxyIds,
  )[0];
}

export async function assignTask(
  db: TaskDatabase,
  actor: Actor,
  id: string,
  input: Input,
) {
  if (!actor.userId) forbidden();
  fields(input, "agentId", "assignedToOwner", "assignedUserId", "assignmentVersion");
  if ("assignedToOwner" in input && typeof input.assignedToOwner !== "boolean")
    bad("最新の担当設定を確認してください。");
  if (
    "assignedUserId" in input &&
    input.assignedUserId !== null &&
    input.assignedUserId !== undefined &&
    typeof input.assignedUserId !== "string"
  ) {
    bad("最新の担当設定を確認してください。");
  }
  const requestedUserId =
    input.assignedUserId == null ? null : value(input.assignedUserId, 128);
  const toHuman = input.assignedToOwner === true || requestedUserId !== null;
  if (input.assignedToOwner === false && requestedUserId !== null)
    bad("担当メンバーと担当解除は同時に指定できません。");
  if (toHuman && input.agentId !== undefined && input.agentId !== null)
    bad("担当 AI と人担当は同時に指定できません。");
  const target = toHuman || input.agentId === null ? null : value(input.agentId, 128);
  const version = Number(input.assignmentVersion);
  if (typeof input.assignmentVersion !== "number" || !Number.isSafeInteger(version) || version < 0)
    bad("最新の担当設定を確認してください。");
  const taskAccess = await resolveTaskAccess(db, actor, id);
  if (!taskAccess) missing();
  if (!canEditProjectTasks(taskAccess.role)) forbidden();
  const shared = taskAccess.boardId !== actor.boardId;
  if (shared && toHuman && !requestedUserId) forbidden();
  const targetBoardId = taskAccess.boardId;
  const current = await loadAccessibleTask(db, actor, id, taskAccess);
  if (!current) missing();
  if (current.status !== "pending" || current.assignmentVersion !== version) conflict();
  if (toHuman) {
    if (current.parentId) bad("サブタスクは人担当にできません。");
    if (current.childIds.length)
      throw new TaskError(409, "サブタスクがあるため、人担当に変更できません。");
    if (countWorkflowLanes(current.workflow) > 0)
      throw new TaskError(409, "子タスクの実行順が設定されているため、人担当に変更できません。");
    const resolvedHuman = requestedUserId
      ? await resolveAssignableUser(db, targetBoardId, taskAccess.projectId, requestedUserId)
      : { userId: actor.userId, isBoardOwner: true };
    if (!resolvedHuman) {
      throw new TaskError(403, "このプロジェクトで担当に指定できるメンバーではありません。");
    }
    const storedUserId = resolvedHuman.isBoardOwner ? null : resolvedHuman.userId;
    const dependentTask = sql`EXISTS (
      SELECT 1 FROM task d WHERE d.board_id = ${targetBoardId}
        AND d.cancelled_at IS NULL
        AND EXISTS (SELECT 1 FROM json_each(d.dependency_ids) dep WHERE dep.value = ${id})
    )`;
    const dependentSchedule = sql`EXISTS (
      SELECT 1 FROM schedule_revision sr
      WHERE sr.board_id = ${targetBoardId}
        AND sr.enabled = 1
        AND sr.effective_at = (
          SELECT max(r2.effective_at) FROM schedule_revision r2 WHERE r2.schedule_id = sr.schedule_id
        )
        AND sr.workflow IS NOT NULL
        AND EXISTS (SELECT 1 FROM json_each(sr.workflow, '$.depends_on') dep WHERE dep.value = ${id})
    )`;
    const dependentSerial = sql`EXISTS (
      SELECT 1 FROM task self
      JOIN schedule_revision sr ON sr.schedule_id = self.schedule_id AND sr.effective_at = self.revision_at
      WHERE self.id = ${id}
        AND self.board_id = ${targetBoardId}
        AND self.schedule_id IS NOT NULL
        AND self.assigned_to_owner = 0
        AND json_extract(sr.workflow, '$.overlap') = 'serial'
    )`;
    const [blockedByLink] = await db
      .select({ id: task.id, isSerial: sql<number>`CASE WHEN ${dependentSerial} THEN 1 ELSE 0 END`.as("is_serial") })
      .from(task)
      .where(and(eq(task.id, id), eq(task.boardId, targetBoardId), or(dependentTask, dependentSchedule, dependentSerial)))
      .limit(1);
    if (blockedByLink)
      throw new TaskError(
        409,
        blockedByLink.isSerial
          ? "直列実行の定期タスクは個別に人担当へ変更できません。予定の担当を変更してください。"
          : "他のタスクの先行タスクになっているため、人担当に変更できません。",
      );
    const sentinel = await ensureOwnerAgent(db, targetBoardId);
    const [updated] = await db.update(task).set({
      assignedToOwner: true,
      assignedUserId: storedUserId,
      assignedAgentId: sentinel,
      hayateUntil: null,
      intakeRoutingReason: null,
      assignmentVersion: sql`${task.assignmentVersion} + 1`,
    }).where(and(
      eq(task.id, id), eq(task.boardId, targetBoardId),
      eq(task.assignmentVersion, version), isNull(task.cancelledAt),
      isNull(task.ownerCompletedAt), isNull(task.parentId),
      isNull(task.workflow),
      shared ? eq(task.projectId, taskAccess.projectId!) : undefined,
      shared ? projectAccessExistsSql(actor.userId, targetBoardId, taskAccess.projectId!, "edit") : undefined,
      storedUserId
        ? assignableMemberExistsSql(storedUserId, targetBoardId, sql`${task.projectId}`)
        : undefined,
      exists(db.select({ id: taskCandidate.taskId }).from(taskCandidate).where(eq(taskCandidate.taskId, id))),
      sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${id})`,
      sql`NOT EXISTS (SELECT 1 FROM task c WHERE c.parent_id = ${id})`,
      sql`NOT ${dependentTask}`,
      sql`NOT ${dependentSchedule}`,
      sql`NOT ${dependentSerial}`,
    )).returning({ id: task.id });
    if (!updated) {
      if (shared) {
        const fresh = await resolveTaskAccess(db, actor, id);
        if (!fresh) missing();
        if (!canEditProjectTasks(fresh.role)) forbidden();
      }
      if (storedUserId) {
        const freshTarget = await resolveAssignableUser(db, targetBoardId, taskAccess.projectId, storedUserId);
        if (!freshTarget) {
          throw new TaskError(403, "このプロジェクトで担当に指定できるメンバーではありません。");
        }
      }
      conflict();
    }
    return detail(db, actor, id);
  }
  const blockedByOwnerCompletedSerial = sql`EXISTS (
    SELECT 1 FROM task self
    JOIN schedule_revision sr ON sr.schedule_id = self.schedule_id AND sr.effective_at = self.revision_at
    JOIN task prior ON prior.schedule_id = self.schedule_id AND prior.scheduled_at < self.scheduled_at
    JOIN task_candidate pc ON pc.task_id = prior.id
    WHERE self.id = ${id}
      AND self.board_id = ${targetBoardId}
      AND self.schedule_id IS NOT NULL
      AND json_extract(sr.workflow, '$.overlap') = 'serial'
      AND prior.owner_completed_at IS NOT NULL
  )`;
  const [ownerSerialBlocker] = await db
    .select({ id: task.id })
    .from(task)
    .where(and(eq(task.id, id), eq(task.boardId, targetBoardId), blockedByOwnerCompletedSerial))
    .limit(1);
  if (ownerSerialBlocker) {
    throw new TaskError(
      409,
      "完了済みの人担当回が残っている直列定期タスクは AI 担当へ変更できません。予定の実行順を「並行」に変更するか、人担当のまま完了してください。",
    );
  }
  const resolvedAgent = target
    ? await resolveAssignableProjectAgent(db, targetBoardId, taskAccess.projectId, target)
    : null;
  if (target && !resolvedAgent) missing();
  const storedAgentId = resolvedAgent?.agentId ?? null;
  const [updated] = await db.update(task).set({
    assignedToOwner: false,
    assignedUserId: null,
    assignedAgentId: storedAgentId,
    hayateUntil: null,
    intakeRoutingReason: sql`CASE WHEN ${task.assignedToOwner} = 0 AND ${task.assignedAgentId} IS ${storedAgentId} THEN ${task.intakeRoutingReason} ELSE NULL END`,
    assignmentVersion: sql`${task.assignmentVersion} + 1`,
  }).where(and(
    eq(task.id, id), eq(task.boardId, targetBoardId),
    eq(task.assignmentVersion, version), isNull(task.cancelledAt),
    isNull(task.ownerCompletedAt),
    sql`NOT ${blockedByOwnerCompletedSerial}`,
    shared || resolvedAgent?.isProxy ? eq(task.projectId, taskAccess.projectId!) : undefined,
    shared ? projectAccessExistsSql(actor.userId, targetBoardId, taskAccess.projectId!, "edit") : undefined,
    exists(db.select({ id: taskCandidate.taskId }).from(taskCandidate).where(eq(taskCandidate.taskId, id))),
    sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${id})`,
    resolvedAgent ? resolvedAgent.guardSql : undefined,
  )).returning({ id: task.id });
  if (!updated) {
    if (shared) {
      const fresh = await resolveTaskAccess(db, actor, id);
      if (!fresh) missing();
      if (!canEditProjectTasks(fresh.role)) forbidden();
    }
    conflict();
  }
  return detail(db, actor, id);
}

export async function completeOwnTask(
  db: TaskDatabase,
  actor: Actor,
  id: string,
  input: Input,
  now = new Date(),
) {
  if (!actor.userId) forbidden();
  fields(input, "assignmentVersion", "message");
  const version = Number(input.assignmentVersion);
  if (typeof input.assignmentVersion !== "number" || !Number.isSafeInteger(version) || version < 0)
    bad("最新の状態を確認してください。");
  if (input.message !== undefined && input.message !== null && typeof input.message !== "string")
    bad();
  const note = typeof input.message === "string" && input.message.trim()
    ? value(input.message, 5000)
    : null;
  const taskAccess = await resolveTaskAccess(db, actor, id);
  if (!taskAccess) missing();
  if (!canEditProjectTasks(taskAccess.role)) forbidden();
  const shared = taskAccess.boardId !== actor.boardId;
  const current = await loadAccessibleTask(db, actor, id, taskAccess);
  if (!current) missing();
  if (!current.assignedToOwner)
    throw new TaskError(409, "自分担当のタスクではありません。");
  if (!current.assignedToMe)
    throw new TaskError(403, "担当メンバー本人のみ完了できます。");
  if (current.status !== "pending" || current.assignmentVersion !== version) conflict();
  if (current.stepStartAt && current.stepStartAt > now)
    throw new TaskError(409, "開始時刻になっていません。予定時刻以降に完了してください。");
  if (current.startAt && current.startAt > now)
    throw new TaskError(409, "開始時刻になっていません。予定時刻以降に完了してください。");
  if (current.blockedBy.length || ("hasPrivateBlocker" in current && current.hasPrivateBlocker))
    throw new TaskError(409, "先行タスクの完了を待ってください。");
  const [saved] = await db
    .update(task)
    .set({
      ownerCompletedAt: now,
      ownerCompletionNote: note,
    })
    .where(
      and(
        eq(task.id, id),
        eq(task.boardId, taskAccess.boardId),
        eq(task.assignedToOwner, true),
        shared
          ? eq(task.assignedUserId, actor.userId)
          : or(isNull(task.assignedUserId), eq(task.assignedUserId, actor.userId)),
        shared ? eq(task.projectId, taskAccess.projectId!) : undefined,
        shared
          ? projectAccessExistsSql(actor.userId, taskAccess.boardId, taskAccess.projectId!, "edit")
          : undefined,
        eq(task.assignmentVersion, version),
        isNull(task.cancelledAt),
        isNull(task.ownerCompletedAt),
        or(isNull(task.stepStartAt), lte(task.stepStartAt, now)),
        or(isNull(task.startAt), lte(task.startAt, now)),
        exists(
          db
            .select({ id: taskCandidate.taskId })
            .from(taskCandidate)
            .where(eq(taskCandidate.taskId, id)),
        ),
        sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${id})`,
        sql`NOT EXISTS (SELECT 1 FROM task_blocker b LEFT JOIN task pt ON pt.id = b.prerequisite WHERE b.task_id = ${id} AND pt.owner_completed_at IS NULL)`,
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
  bucket?: AttachmentBucket,
  now = new Date(),
) {
  if (!Object.hasOwn(actions, action)) missing();
  const kind = actions[action as keyof typeof actions];
  if ((kind === "reply") !== Boolean(actor.userId)) forbidden();
  fields(
    input,
    "version",
    ...(kind === "claim" ? ["assignedOnly"] : ["message"]),
    ...(!["claim", "reply"].includes(kind) ? ["report"] : []),
    ...(kind === "reply" ? ["questionId", "reviewDecision", "permissionDecision", "revisionImage"] : []),
    ...(kind === "question" ? ["replyOptions", "reviewRequired", "questionType"] : []),
    ...(kind === "complete" ? ["artifactUrl"] : []),
    ...(kind === "progress" || kind === "resume" ? ["nextUpdateMinutes"] : []),
  );
  let sharedReplyAccess: { boardId: string; ownerId: string; projectId: string; role: ProjectAccessRole } | undefined;
  let sharedAgentAccess: AgentTaskAccess | undefined;
  if (kind === "reply" && actor.userId) {
    const taskAccess = await resolveTaskAccess(db, actor, id);
    if (!taskAccess) missing();
    if (!canEditProjectTasks(taskAccess.role)) forbidden();
    if (taskAccess.boardId !== actor.boardId) {
      sharedReplyAccess = {
        boardId: taskAccess.boardId,
        ownerId: taskAccess.ownerId,
        projectId: taskAccess.projectId!,
        role: taskAccess.role,
      };
    }
  } else if (kind !== "reply" && actor.agentId) {
    const [ownTask] = await db
      .select({ id: task.id })
      .from(task)
      .where(and(eq(task.id, id), eq(task.boardId, actor.boardId)))
      .limit(1);
    if (!ownTask) {
      const agentAccess = await resolveAgentTaskAccess(db, actor, id);
      if (!agentAccess || !agentAccess.shared || !agentAccess.projectId) missing();
      if (!canEditProjectTasks(agentAccess.role)) forbidden();
      sharedAgentAccess = agentAccess;
    }
  }
  const targetBoardId = sharedReplyAccess?.boardId ?? sharedAgentAccess?.boardId ?? actor.boardId;
  const effectiveAgentId = sharedAgentAccess ? sharedAgentAccess.effectiveAgentId : actor.agentId;
  const current = await loadAccessibleTask(db, actor, id, sharedReplyAccess ?? sharedAgentAccess);
  if (!current) missing();
  if (current.paused) throw new TaskError(409, "一時停止中です。");
  if (current.status === "cancelled")
    throw new TaskError(409, "このタスクは中止されました。");
  if (input.assignedOnly !== undefined && typeof input.assignedOnly !== "boolean") bad();
  const assignedOnly = kind === "claim" ? (input.assignedOnly ?? true) : false;
  if (kind === "claim" && current.assignedToOwner)
    throw new TaskError(409, "自分担当のタスクのため AI は引き受けられません。");
  if (kind === "claim" && current.intake && current.status === "pending" && !current.assignedAgentId)
    throw new TaskError(409, "受付中です。先に担当 AI を指定してください。");
  if (kind === "claim" && current.assignedAgentId && current.assignedAgentId !== effectiveAgentId)
    throw new TaskError(409, "別の AI が担当に指定されています。");
  if (kind === "claim" && current.stepStartAt && current.stepStartAt > now)
    throw new TaskError(409, "開始時刻になっていません。予定時刻以降に引き受けてください。");
  if (kind === "claim" && current.startAt && current.startAt > now)
    throw new TaskError(409, "開始時刻になっていません。予定時刻以降に引き受けてください。");
  if (
    kind === "claim" &&
    (current.blockedBy.length || ("hasPrivateBlocker" in current && current.hasPrivateBlocker))
  )
    throw new TaskError(409, "先行タスクの完了を待ってください。");
  if (kind !== "claim" && actor.agentId && current.agentId !== effectiveAgentId)
    forbidden();
  const version = kind === "claim" ? (input.version ?? 0) : input.version;
  if (!Number.isSafeInteger(version)) bad("version を指定してください。");
  if (version !== current.version) conflict();
  if (assignedOnly && !current.isAssignedToMe)
    throw new TaskError(409, "自分宛ての未着手タスクではありません。担当を確認してください。未割当タスクを明示的に引き受ける場合のみ assignedOnly: false を指定してください。");
  const autoResume =
    kind === "complete" &&
    Boolean(actor.agentId) &&
    current.status === "waiting_for_input" &&
    current.latestKind === "reply" &&
    current.reviewDecision === "approve" &&
    !current.controlKind;
  const completionVersion = autoResume ? current.version + 1 : current.version;
  const approvedResult = sql`SELECT question_id FROM completion_review WHERE task_id = ${id} AND version = ${completionVersion}`;
  const pendingApprovedResult = sql`SELECT q.id AS question_id
    FROM task_state s
    JOIN board b ON b.id = s.board_id
    JOIN task_event reply ON reply.id = s.latest_event_id
    JOIN task_event q ON q.task_id = s.task_id AND q.sequence = s.version - 1
    WHERE s.task_id = ${id} AND s.version = ${current.version}
      AND s.control_kind IS NULL AND s.paused = 0
      AND q.agent_id = s.assignee_id AND q.agent_id = ${effectiveAgentId}
      AND reply.kind = 'reply' AND reply.sequence = s.version
      AND reply.review_decision = 'approve' AND reply.user_id = b.owner_id
      AND reply.question_id = q.id AND q.kind = 'question' AND q.review_required = 1`;
  const reviewed = kind === "complete" && await db.select({ id: taskEvent.id }).from(taskEvent)
    .where(and(eq(taskEvent.taskId, id), eq(taskEvent.reviewRequired, true))).limit(1).then((rows) => rows.length > 0);
  if (reviewed && !(await db.select({ id: taskEvent.id }).from(taskEvent)
      .where(sql`${taskEvent.id} = (${autoResume ? pendingApprovedResult : approvedResult})`).limit(1)).length)
    throw new TaskError(409, "現在の成果を確認依頼し、所有者の承認後に完了してください。");
  const question = kind === "question" ? questionFields(input) : undefined;
  let replyQuestionId: string | null = null;
  if (kind === "reply") {
    if (current.status !== "waiting_for_input" || current.latestKind !== "question") conflict();
    replyQuestionId = value(input.questionId, 128);
    if (replyQuestionId !== current.latestEventId) conflict();
  }
  const reply = kind === "reply" ? replyFields(input, current.questionType) : undefined;
  if (input.report !== undefined && input.message !== undefined)
    bad("message と report はどちらか一方を指定してください。");
  if (input.report !== undefined && input.artifactUrl !== undefined)
    bad("report を使う場合は成果物を report.links に入れてください。");
  const report = reportSchema.optional().safeParse(input.report);
  if (!report.success) bad("report: " + report.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join(" / "));
  let structuredReport = report.data;
  if (
    kind === "question" &&
    isReviewQuestion(question?.questionType, question?.reviewRequired) &&
    structuredReport &&
    structuredReport.links === undefined
  ) {
    const [previousReview] = await db
      .select({ structuredReport: taskEvent.structuredReport })
      .from(taskEvent)
      .where(
        and(
          eq(taskEvent.taskId, id),
          eq(taskEvent.kind, "question"),
          or(eq(taskEvent.reviewRequired, true), eq(taskEvent.questionType, "review")),
          lte(taskEvent.sequence, current.version),
        ),
      )
      .orderBy(desc(taskEvent.sequence))
      .limit(1);
    const inherited = inheritReportLinks(structuredReport, previousReview?.structuredReport);
    if (inherited !== structuredReport) {
      const validated = reportSchema.safeParse(inherited);
      if (!validated.success)
        bad("report: " + validated.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join(" / "));
      structuredReport = validated.data;
    }
  }
  const body = kind === "claim" ? null
    : structuredReport ? reportText(structuredReport)
    : value(reply ? reply.message : input.message, 5000);
  const minutes = input.nextUpdateMinutes;
  if (minutes !== undefined && (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 5 || minutes > 60)) bad();
  const artifactUrl = artifact(input.artifactUrl);
  let image:
    | Awaited<ReturnType<typeof import("../attachments/service.ts").validateRevisionImage>>
    | undefined;
  if (input.revisionImage !== undefined) {
    if (reply?.reviewDecision !== "request_changes" || !bucket)
      bad("画像への書き込みは修正依頼のときだけ送信できます。");
    const { validateRevisionImage } = await import("../attachments/service.ts");
    image = await validateRevisionImage(db, actor, id, input.revisionImage, bucket);
  }
  if (sharedAgentAccess && kind === "claim") {
    const ensured = await ensureProxyAgent(
      db,
      sharedAgentAccess.boardId,
      sharedAgentAccess.projectId!,
      actor.agentId!,
      sharedAgentAccess.memberUserId,
    );
    if (!ensured) forbidden();
  }
  const proxyGuard = sharedAgentAccess
    ? proxyAgentActiveSql(
        effectiveAgentId!,
        sharedAgentAccess.boardId,
        sharedAgentAccess.projectId!,
        sharedAgentAccess.memberUserId,
        actor.agentId!,
        "edit",
      )
    : undefined;
  const eventId = randomUUID();
  const occurredAt = now;
  let stepParent: string | null =
    kind === "claim" && (current.scheduleId || countWorkflowLanes(current.workflow) > 0) ? id : null;
  let currentFlowStep: number | null = stepParent ? -1 : null;
  let currentFlowStage: number | null = null;
  if (kind === "complete") {
    const [rawSelf] = await db
      .select({
        parentId: task.parentId,
        flowStep: task.flowStep,
        flowStage: task.flowStage,
      })
      .from(task)
      .where(and(eq(task.id, id), eq(task.boardId, targetBoardId)))
      .limit(1);
    if (rawSelf?.parentId && rawSelf.flowStep !== null) {
      stepParent = rawSelf.parentId;
      currentFlowStep = rawSelf.flowStep;
      currentFlowStage = rawSelf.flowStage;
    }
  }
  type StageLaneSpawn = {
    flatStepIndex: number;
    stageIndex: number;
    laneIndex: number;
    title: string;
    agentId: string | null;
    stepStartAt: Date | null;
    prevStageIndex: number | null;
    expectedPrevCount: number;
  };
  let stepStartAt: Date | null = null;
  let oneOffStepIndex: number | null = null;
  let isScheduledStep = false;
  let usesStages = false;
  const stageLaneSpawns: StageLaneSpawn[] = [];
  if (stepParent && currentFlowStep !== null) {
    const [stepMeta] = await db
      .select({
        scheduleId: task.scheduleId,
        scheduledAt: task.scheduledAt,
        taskWorkflow: task.workflow,
        timeZone: scheduleRevision.timeZone,
        revisionWorkflow: scheduleRevision.workflow,
        parentClaimedAt: taskEvent.occurredAt,
      })
      .from(task)
      .leftJoin(
        scheduleRevision,
        and(
          eq(scheduleRevision.scheduleId, task.scheduleId),
          eq(scheduleRevision.effectiveAt, task.revisionAt),
        ),
      )
      .leftJoin(
        taskEvent,
        and(eq(taskEvent.taskId, task.id), eq(taskEvent.sequence, 1)),
      )
      .where(and(eq(task.id, stepParent), eq(task.boardId, targetBoardId)))
      .limit(1);
    const effectiveWorkflow = stepMeta?.revisionWorkflow ?? stepMeta?.taskWorkflow ?? null;
    const baseTime =
      stepMeta?.scheduledAt ??
      (kind === "claim" ? occurredAt : (stepMeta?.parentClaimedAt ?? null));
    const tz = stepMeta?.timeZone ?? "Asia/Tokyo";
    isScheduledStep = Boolean(stepMeta?.scheduleId);
    if (effectiveWorkflow?.stages?.length) {
      usesStages = true;
      const stages = normalizeWorkflowStages(effectiveWorkflow);
      const targetStageIndex =
        kind === "claim" ? 0 : currentFlowStage !== null ? currentFlowStage + 1 : -1;
      if (targetStageIndex >= 0 && targetStageIndex < stages.length) {
        const prevStageIndex = kind === "claim" ? null : currentFlowStage!;
        const expectedPrevCount =
          prevStageIndex !== null ? stages[prevStageIndex]!.lanes.length : 0;
        const nextStage = stages[targetStageIndex]!;
        nextStage.lanes.forEach((lane, laneIndex) => {
          const laneStartAt =
            baseTime && lane.start
              ? resolveStepStartAt(baseTime.getTime(), tz, lane.start)
              : null;
          stageLaneSpawns.push({
            flatStepIndex: workflowLaneStepIndex(stages, targetStageIndex, laneIndex),
            stageIndex: targetStageIndex,
            laneIndex,
            title: lane.title,
            agentId: lane.agent_id ?? null,
            stepStartAt: laneStartAt,
            prevStageIndex,
            expectedPrevCount,
          });
        });
      }
    } else {
      const nextStepIndex = kind === "claim" ? 0 : currentFlowStep + 1;
      if (!isScheduledStep && stepMeta?.taskWorkflow?.steps && nextStepIndex < stepMeta.taskWorkflow.steps.length) {
        oneOffStepIndex = nextStepIndex;
      }
      if (baseTime && effectiveWorkflow?.step_starts) {
        const startSpec = effectiveWorkflow.step_starts[nextStepIndex];
        if (startSpec) {
          stepStartAt = resolveStepStartAt(baseTime.getTime(), tz, startSpec);
        }
      }
    }
  }
  const stepStartReady = sql`(step_start_at IS NULL OR step_start_at <= ${occurredAt.getTime()})`;
  const taskStartReady = sql`(start_at IS NULL OR start_at <= ${occurredAt.getTime()})`;
  const sharedTaskMatch = sharedAgentAccess
    ? sql`EXISTS (SELECT 1 FROM task t WHERE t.id = ${id} AND t.board_id = ${targetBoardId} AND t.project_id = ${sharedAgentAccess.projectId!})`
    : undefined;
  const resumeInsert = autoResume
    ? db.insert(taskEvent).values({
        id: randomUUID(),
        taskId: id,
        sequence: current.version + 1,
        kind: "resume",
        occurredAt,
        agentId: proxyGuard
          ? sql<string | null>`CASE WHEN ${proxyGuard} AND ${sharedTaskMatch!} THEN ${effectiveAgentId} ELSE NULL END`
          : effectiveAgentId,
        userId: null,
        questionId: null,
        body: "承認を確認しました。",
      })
    : undefined;
  const ownerMutedSql = sql`EXISTS (
    SELECT 1 FROM task t
    JOIN board b ON b.id = t.board_id
    JOIN project_member_preference p
      ON p.project_id = t.project_id AND p.user_id = b.owner_id
    WHERE t.id = ${id} AND t.board_id = ${targetBoardId}
      AND (p.push_enabled = 0 OR p.push_updated_at > ${occurredAt.getTime()})
  )`;
  const buildInsert = (pushSnapshotGuard?: SQL) =>
    db.insert(taskEvent).values({
      nextUpdateMinutes: minutes,
      id: eventId,
      taskId: id,
      sequence: autoResume ? current.version + 2 : current.version + 1,
      kind,
      occurredAt,
      // A release can race the read above. Resolve the same authenticated
      // agent inside INSERT. A miss yields NULL and validate_task_event aborts.
      agentId: kind === "claim"
        ? assignedOnly
          ? proxyGuard
            ? sql`(SELECT assigned_agent_id FROM task WHERE id = ${id} AND board_id = ${targetBoardId} AND project_id = ${sharedAgentAccess!.projectId!} AND assigned_agent_id = ${effectiveAgentId} AND ${stepStartReady} AND ${taskStartReady} AND ${proxyGuard})`
            : sql`(SELECT assigned_agent_id FROM task WHERE id = ${id} AND assigned_agent_id = ${effectiveAgentId} AND ${stepStartReady} AND ${taskStartReady})`
          : proxyGuard
            ? sql`(SELECT ${effectiveAgentId} FROM task WHERE id = ${id} AND board_id = ${targetBoardId} AND project_id = ${sharedAgentAccess!.projectId!} AND ${stepStartReady} AND ${taskStartReady} AND ${proxyGuard})`
            : sql`(SELECT ${effectiveAgentId} FROM task WHERE id = ${id} AND ${stepStartReady} AND ${taskStartReady})`
        : proxyGuard
          ? pushSnapshotGuard
            ? sql`CASE WHEN ${proxyGuard} AND ${sharedTaskMatch!} AND (${pushSnapshotGuard}) THEN ${effectiveAgentId} ELSE NULL END`
            : sql`CASE WHEN ${proxyGuard} AND ${sharedTaskMatch!} THEN ${effectiveAgentId} ELSE NULL END`
          : pushSnapshotGuard
            ? sql`CASE WHEN ${pushSnapshotGuard} THEN ${effectiveAgentId} ELSE NULL END`
            : effectiveAgentId,
      userId: sharedReplyAccess
        ? sql<string | null>`CASE WHEN ${projectAccessExistsSql(actor.userId!, sharedReplyAccess.boardId, sharedReplyAccess.projectId, "edit")} AND EXISTS (SELECT 1 FROM task t WHERE t.id = ${id} AND t.board_id = ${sharedReplyAccess.boardId} AND t.project_id = ${sharedReplyAccess.projectId}) THEN ${sharedReplyAccess.ownerId} ELSE NULL END`
        : actor.userId,
      actedByUserId: sharedReplyAccess ? actor.userId : null,
      questionId: replyQuestionId,
      body: reviewed ? sql`(SELECT body FROM task_event WHERE id = (${approvedResult}))` : body,
      structuredReport: reviewed
        ? sql`(SELECT structured_report FROM task_event WHERE id = (${approvedResult}))` : structuredReport,
      ...question,
      permissionDecision: reply?.permissionDecision,
      reviewDecision: reply?.reviewDecision,
      artifactUrl: reviewed ? null : artifactUrl,
    });
  // For parallel stage workflows (both one-off and scheduled with steps=[] so 0030 trigger is a no-op),
  // spawn all lanes of stage 0 on claim, and atomically verify AND-merge completion of stage S
  // before spawning all lanes of stage S+1 on complete.
  const parallelStageSpawns =
    stepParent && usesStages && stageLaneSpawns.length
      ? stageLaneSpawns.map((lane) =>
          db.insert(task).select(
            db
              .select({
                id: sql<string>`${randomUUID()}`.as("id"),
                boardId: task.boardId,
                projectId: task.projectId,
                priority: sql<"normal">`'normal'`.as("priority"),
                dueOn: sql<string | null>`NULL`.as("due_on"),
                flowStep: sql<number | null>`${lane.flatStepIndex}`.as("flow_step"),
                parentId: task.id,
                dependencyIds: sql<string[]>`'[]'`.as("dependency_ids"),
                cancelledAt: sql<Date | null>`NULL`.as("cancelled_at"),
                retryOf: sql<string | null>`NULL`.as("retry_of"),
                title: sql<string>`${lane.title}`.as("title"),
                description: task.description,
                structuredBrief: sql<StructuredBrief | null>`NULL`.as("structured_brief"),
                createdAt: sql<Date>`${occurredAt.getTime()}`.as("created_at"),
                createdBy: sql<string | null>`${effectiveAgentId}`.as("created_by"),
                assignedAgentId: lane.agentId
                  ? sql<string | null>`(
                      SELECT a.id FROM agent a
                      WHERE a.board_id = task.board_id
                        AND a.disabled_at IS NULL
                        AND a.id = ${lane.agentId}
                        AND a.source_agent_id IS NULL
                        AND ${proxyRowValidSql("a", sql`task.board_id`, sql`task.project_id`)}
                    )`.as("assigned_agent_id")
                  : sql<string | null>`(
                      SELECT a.id FROM task_event pilot
                      JOIN agent a ON a.board_id = task.board_id
                        AND a.disabled_at IS NULL
                        AND a.id = pilot.agent_id
                        AND ${proxyRowValidSql("a", sql`task.board_id`, sql`task.project_id`)}
                      WHERE pilot.task_id = task.id AND pilot.sequence = 1
                    )`.as("assigned_agent_id"),
                assignedToOwner: sql<boolean>`0`.as("assigned_to_owner"),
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
                scheduleId: sql<string | null>`NULL`.as("schedule_id"),
                revisionAt: sql<Date | null>`NULL`.as("revision_at"),
                scheduledAt: sql<Date | null>`NULL`.as("scheduled_at"),
                stepStartAt: sql<Date | null>`${lane.stepStartAt ? lane.stepStartAt.getTime() : null}`.as("step_start_at"),
                requestedByUserId: sql<string | null>`NULL`.as("requested_by_user_id"),
                assignedUserId: sql<string | null>`NULL`.as("assigned_user_id"),
                workflow: sql<TaskWorkflow | null>`NULL`.as("workflow"),
                tagRevision: sql<string | null>`NULL`.as("tag_revision"),
                startAt: sql<Date | null>`NULL`.as("start_at"),
                flowStage: sql<number | null>`${lane.stageIndex}`.as("flow_stage"),
                flowLane: sql<number | null>`${lane.laneIndex}`.as("flow_lane"),
              })
              .from(task)
              .where(
                and(
                  eq(task.id, stepParent),
                  eq(task.boardId, targetBoardId),
                  isNull(task.cancelledAt),
                  sql`NOT EXISTS (
                    SELECT 1 FROM task existing
                    WHERE existing.parent_id = task.id
                      AND existing.board_id = task.board_id
                      AND existing.flow_stage = ${lane.stageIndex}
                      AND existing.flow_lane = ${lane.laneIndex}
                  )`,
                  ...(lane.prevStageIndex !== null
                    ? [
                        sql`(
                          SELECT count(*) FROM task sibling
                          WHERE sibling.parent_id = task.id
                            AND sibling.board_id = task.board_id
                            AND sibling.flow_stage = ${lane.prevStageIndex}
                            AND sibling.cancelled_at IS NULL
                            AND EXISTS (
                              SELECT 1 FROM task_event se
                              WHERE se.task_id = sibling.id AND se.kind = 'complete'
                            )
                        ) = ${lane.expectedPrevCount}`,
                        sql`NOT EXISTS (
                          SELECT 1 FROM task sibling
                          WHERE sibling.parent_id = task.id
                            AND sibling.board_id = task.board_id
                            AND sibling.flow_stage = ${lane.prevStageIndex}
                            AND sibling.cancelled_at IS NOT NULL
                        )`,
                      ]
                    : []),
                ),
              ),
          ),
        )
      : [];
  // For sequential one-off workflows, spawn the next step atomically inside the same batch as task_event
  // (keeping D1 migration 0083 100% additive with no trigger replacement).
  // For sequential scheduled runs, schedule_step_next spawns the row and assignStep resolves overrides + step_start_at.
  const spawnOneOffStep = !usesStages && stepParent && oneOffStepIndex !== null
    ? db.insert(task).select(
        db
          .select({
            id: sql<string>`${randomUUID()}`.as("id"),
            boardId: task.boardId,
            projectId: task.projectId,
            priority: sql<"normal">`'normal'`.as("priority"),
            dueOn: sql<string | null>`NULL`.as("due_on"),
            flowStep: sql<number | null>`${oneOffStepIndex}`.as("flow_step"),
            parentId: task.id,
            dependencyIds: sql<string[]>`'[]'`.as("dependency_ids"),
            cancelledAt: sql<Date | null>`NULL`.as("cancelled_at"),
            retryOf: sql<string | null>`NULL`.as("retry_of"),
            title: sql<string>`json_extract(${task.workflow}, ${"$.steps[" + oneOffStepIndex + "]"})`.as("title"),
            description: task.description,
            structuredBrief: sql<StructuredBrief | null>`NULL`.as("structured_brief"),
            createdAt: sql<Date>`${occurredAt.getTime()}`.as("created_at"),
            createdBy: sql<string | null>`${effectiveAgentId}`.as("created_by"),
            assignedAgentId: sql<string | null>`(
              SELECT a.id FROM task_event pilot
              LEFT JOIN json_each(task.workflow, '$.step_agent_ids') target ON target.key = ${oneOffStepIndex}
              JOIN agent a ON a.board_id = task.board_id AND a.disabled_at IS NULL
                AND a.id = coalesce(target.value, pilot.agent_id)
                AND (target.value IS NULL OR a.source_agent_id IS NULL)
                AND ${proxyRowValidSql("a", sql`task.board_id`, sql`task.project_id`)}
              WHERE pilot.task_id = task.id AND pilot.sequence = 1
            )`.as("assigned_agent_id"),
            assignedToOwner: sql<boolean>`0`.as("assigned_to_owner"),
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
            scheduleId: sql<string | null>`NULL`.as("schedule_id"),
            revisionAt: sql<Date | null>`NULL`.as("revision_at"),
            scheduledAt: sql<Date | null>`NULL`.as("scheduled_at"),
            stepStartAt: sql<Date | null>`${stepStartAt ? stepStartAt.getTime() : null}`.as("step_start_at"),
            requestedByUserId: sql<string | null>`NULL`.as("requested_by_user_id"),
            assignedUserId: sql<string | null>`NULL`.as("assigned_user_id"),
            workflow: sql<TaskWorkflow | null>`NULL`.as("workflow"),
            tagRevision: sql<string | null>`NULL`.as("tag_revision"),
            startAt: sql<Date | null>`NULL`.as("start_at"),
            flowStage: sql<number | null>`NULL`.as("flow_stage"),
            flowLane: sql<number | null>`NULL`.as("flow_lane"),
          })
          .from(task)
          .where(
            and(
              eq(task.id, stepParent),
              eq(task.boardId, targetBoardId),
              isNull(task.scheduleId),
              isNull(task.cancelledAt),
              isNotNull(task.workflow),
              sql`json_extract(${task.workflow}, ${"$.steps[" + oneOffStepIndex + "]"}) IS NOT NULL`,
            ),
          ),
      )
    : undefined;
  const assignStep = spawnOneOffStep ?? (!usesStages && stepParent && isScheduledStep
    ? db.update(task).set({
        assignedAgentId: sql`(
          SELECT a.id FROM task p
          JOIN schedule_revision r ON r.schedule_id=p.schedule_id AND r.effective_at=p.revision_at
          LEFT JOIN json_each(r.workflow, '$.step_agent_ids') target ON target.key=task.flow_step
          JOIN agent a ON a.board_id=p.board_id AND a.disabled_at IS NULL
            AND a.id=coalesce(target.value, task.assigned_agent_id)
            AND (target.value IS NULL OR a.source_agent_id IS NULL)
            AND ${proxyRowValidSql("a", sql`p.board_id`, sql`p.project_id`)}
          WHERE p.id=${stepParent} AND p.board_id=${targetBoardId}
        )`,
        stepStartAt,
      }).where(and(
        eq(task.boardId, targetBoardId), eq(task.parentId, stepParent),
        eq(task.flowStep, kind === "claim" ? 0 : sql`(SELECT flow_step + 1 FROM task WHERE id = ${id})`),
      ))
    : undefined);
  const postEventSteps = parallelStageSpawns.length
    ? parallelStageSpawns
    : assignStep
      ? [assignStep]
      : [];
  // When the board owner muted push for this project, prevent the push_question
  // trigger from clobbering an unsent question push from another unmuted project.
  // Verify the mute state and subscription snapshot atomically inside INSERT and
  // retry briefly if a concurrent push update or preference change raced us.
  const runWrite = async (attempt: number) => {
    const mutedSubRows =
      kind === "question" && (current.projectId || attempt > 0)
        ? await db
            .select({
              endpoint: pushSubscription.endpoint,
              eventId: pushSubscription.eventId,
              nextAt: pushSubscription.nextAt,
              attempts: pushSubscription.attempts,
            })
            .from(task)
            .innerJoin(board, eq(board.id, task.boardId))
            .innerJoin(
              projectMemberPreference,
              and(
                eq(projectMemberPreference.projectId, task.projectId),
                eq(projectMemberPreference.userId, board.ownerId),
              ),
            )
            .leftJoin(pushSubscription, eq(pushSubscription.userId, board.ownerId))
            .where(
              and(
                eq(task.id, id),
                eq(task.boardId, targetBoardId),
                or(
                  eq(projectMemberPreference.pushEnabled, false),
                  gt(projectMemberPreference.pushUpdatedAt, occurredAt.getTime()),
                ),
              ),
            )
        : [];
    const prevSubs = mutedSubRows.filter(
      (
        prev,
      ): prev is {
        endpoint: string;
        eventId: string | null;
        nextAt: number | null;
        attempts: number;
      } => prev.endpoint !== null && prev.attempts !== null,
    );
    const pushSnapshotGuard =
      kind !== "question"
        ? undefined
        : mutedSubRows.length === 0
          ? sql`NOT (${ownerMutedSql})`
          : sql`(${ownerMutedSql}) AND (SELECT count(*) FROM push_subscription ps JOIN board b ON b.owner_id = ps.user_id WHERE b.id = ${targetBoardId}) = ${prevSubs.length}${
              prevSubs.length
                ? sql` AND ${sql.join(
                    prevSubs.map(
                      (prev) =>
                        sql`EXISTS (SELECT 1 FROM push_subscription ps JOIN board b ON b.owner_id = ps.user_id WHERE b.id = ${targetBoardId} AND ps.endpoint = ${prev.endpoint} AND ps.event_id IS ${prev.eventId} AND ps.next_at IS ${prev.nextAt} AND ps.attempts IS ${prev.attempts})`,
                    ),
                    sql` AND `,
                  )}`
                : sql``
            }`;
    const insert = buildInsert(pushSnapshotGuard);
    const restoreMutedPush = prevSubs.map((prev) =>
      db
        .update(pushSubscription)
        .set({
          eventId: prev.eventId,
          nextAt: prev.nextAt,
          attempts: prev.attempts,
        })
        .where(
          and(
            eq(pushSubscription.endpoint, prev.endpoint),
            eq(pushSubscription.eventId, eventId),
          ),
        ),
    );
    if (image) {
      await db.batch([insert, db.insert(revisionImage).values({ replyId: eventId, ...image })]);
    } else if (resumeInsert && postEventSteps.length) {
      // Atomically record resume + complete (and step spawning/assignment) so DB triggers
      // validate completion_review without requiring an extra round-trip.
      await db.batch([resumeInsert, insert, ...postEventSteps]);
    } else if (resumeInsert) {
      await db.batch([resumeInsert, insert]);
    } else if (postEventSteps.length) {
      await db.batch([insert, ...postEventSteps]);
    } else if (restoreMutedPush.length) {
      await db.batch([insert, ...restoreMutedPush]);
    } else {
      await insert;
    }
  };
  const maxAttempts = kind === "question" ? 3 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      await runWrite(attempt);
      break;
    } catch (error) {
      if (sharedReplyAccess) {
        const fresh = await resolveTaskAccess(db, actor, id);
        if (!fresh) missing();
        if (!canEditProjectTasks(fresh.role)) forbidden();
      }
      if (sharedAgentAccess) {
        const fresh = await resolveAgentTaskAccess(db, actor, id);
        if (!fresh) missing();
        if (!canEditProjectTasks(fresh.role)) forbidden();
        const [activeProxy] = await db
          .select({ id: agent.id })
          .from(agent)
          .where(
            and(
              eq(agent.id, effectiveAgentId!),
              eq(agent.boardId, sharedAgentAccess.boardId),
              proxyGuard!,
            ),
          )
          .limit(1);
        if (!activeProxy) forbidden();
      }
      if (kind === "question" && attempt + 1 < maxAttempts) {
        const [liveState] = await db
          .select({
            version: taskState.version,
            status: taskState.status,
            assigneeId: taskState.assigneeId,
            paused: taskState.paused,
          })
          .from(taskState)
          .where(eq(taskState.taskId, id))
          .limit(1);
        if (
          liveState &&
          liveState.version === current.version &&
          liveState.assigneeId === effectiveAgentId &&
          !liveState.paused &&
          liveState.status === current.status
        ) {
          continue;
        }
      }
      throw error;
    }
  }
  return detail(db, actor, id);
}

async function taskFields(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  partial: boolean,
  sharedProjectId?: string,
) {
  const attrs: Partial<typeof task.$inferInsert> = {};
  if ("title" in input || !partial) attrs.title = value(input.title, 160);
  if (input.brief !== undefined && input.description !== undefined)
    bad("description と brief はどちらか一方を指定してください。");
  if (input.brief !== undefined) {
    const brief = briefSchema.safeParse(input.brief);
    if (!brief.success) bad("brief: " + brief.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join(" / "));
    attrs.structuredBrief = brief.data;
    attrs.description = briefText(brief.data);
  } else if ("description" in input || !partial) {
    attrs.description = value(input.description ?? "", 10000, true);
    attrs.structuredBrief = null;
  }
  let projectTag: string | null | undefined;
  if ("projectId" in input) {
    projectTag = input.projectId === null ? null : value(input.projectId, 128);
    attrs.projectId = projectTag;
  }
  if ("priority" in input) {
    const priority = priorities.find((p) => p === input.priority);
    if (!priority) bad();
    attrs.priority = priority;
  }
  if ("dueOn" in input) {
    attrs.dueOn = input.dueOn === null ? null : value(input.dueOn, 10);
    if (attrs.dueOn !== null) dayStart(attrs.dueOn);
  }
  if ("startAt" in input) {
    if (input.startAt === null) {
      attrs.startAt = null;
    } else {
      const rawStartAt = value(input.startAt, 64);
      const parsedMs = parseTaskStartAt(rawStartAt);
      if (parsedMs === null) {
        bad("開始日時は日本時間の日付または日時（例: 2026-04-01T09:00+09:00）で指定してください。");
      }
      attrs.startAt = new Date(parsedMs);
    }
  }
  const startRangeError = validateStartAtAgainstDueOn(
    attrs.startAt?.getTime() ?? null,
    attrs.dueOn ?? null,
  );
  if (startRangeError) bad(startRangeError);
  if ("parentId" in input) {
    attrs.parentId =
      input.parentId === null ? null : value(input.parentId, 128);
  }
  let depIds: string[] | undefined;
  if ("dependencyIds" in input) {
    if (!Array.isArray(input.dependencyIds)) bad();
    depIds = input.dependencyIds.map((x) => value(x, 128)).sort();
    if (new Set(depIds).size !== depIds.length) bad("先行タスクが重複しています。");
    attrs.dependencyIds = depIds;
  }
  const projectQuery = projectTag
    ? db
        .select({ id: project.id })
        .from(project)
        .where(
          and(
            eq(project.boardId, actor.boardId),
            eq(project.id, projectTag),
            isNull(project.archivedAt),
          ),
        )
    : null;
  const parentQuery = attrs.parentId
    ? db
        .select({
          id: task.id,
          assignedToOwner: task.assignedToOwner,
          ownerCompletedAt: task.ownerCompletedAt,
        })
        .from(task)
        .where(
          and(
            eq(task.boardId, actor.boardId),
            eq(task.id, attrs.parentId),
            sharedProjectId ? eq(task.projectId, sharedProjectId) : undefined,
          ),
        )
    : null;
  const depQuery = depIds?.length
    ? sharedProjectId
      ? db
          .select({ id: task.id, assignedToOwner: task.assignedToOwner })
          .from(task)
          .where(
            and(
              eq(task.boardId, actor.boardId),
              eq(task.projectId, sharedProjectId),
              sql`${task.id} IN (SELECT value FROM json_each(${JSON.stringify(depIds)}))`,
            ),
          )
      : db
          .select({ id: task.id, assignedToOwner: task.assignedToOwner })
          .from(task)
          .where(
            and(
              eq(task.boardId, actor.boardId),
              sql`${task.id} IN (SELECT value FROM json_each(${JSON.stringify(depIds)}))`,
              eq(task.assignedToOwner, true),
            ),
          )
          .limit(1)
    : null;
  const checks = [
    ...(projectQuery ? [projectQuery] : []),
    ...(parentQuery ? [parentQuery] : []),
    ...(depQuery ? [depQuery] : []),
  ];
  if (checks.length) {
    const results = checks.length === 1
      ? [await checks[0]!]
      : await db.batch(checks as [typeof checks[0], ...typeof checks[0][]]);
    let idx = 0;
    if (projectQuery) {
      const [found] = results[idx++] as Awaited<typeof projectQuery>;
      if (!found) missing();
    }
    if (parentQuery) {
      const [parent] = results[idx++] as Awaited<typeof parentQuery>;
      if (sharedProjectId && !parent)
        bad("同じプロジェクト内の親タスクを指定してください。");
      if (parent?.assignedToOwner)
        bad("自分担当のタスクにサブタスクは追加できません。");
      if (parent?.ownerCompletedAt)
        bad("完了済みのタスクを親タスクには指定できません。");
    }
    if (depQuery) {
      const depRows = results[idx++] as Awaited<typeof depQuery>;
      if (sharedProjectId) {
        if (depRows.length !== depIds!.length)
          bad("同じプロジェクト内の先行タスクを指定してください。");
        if (depRows.some((r) => r.assignedToOwner))
          bad("自分担当のタスクは先行タスクに指定できません。");
      } else if (depRows.length) {
        bad("自分担当のタスクは先行タスクに指定できません。");
      }
    }
  }
  return attrs;
}

function requestVersionOf(version: unknown) {
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0 || version >= 8640000000000000)
    bad();
  return version;
}

// Browser requests use their own idempotency key. Owners and shared project
// editors/admins can create and revise them before the first event fixes the assignee.
export async function saveRequest(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  id?: string,
  onQuickCreated?: (id: string, useGemini: boolean) => void,
) {
  if (!actor.userId) forbidden();
  const { boardId } = actor;
  const quick = !id && Object.hasOwn(input, "quickText");
  const fixedQuickProject = quick && Object.hasOwn(input, "projectId");
  // Legacy QUICK clients omitted the choice and still route automatically.
  const autoAssign = quick && input.autoAssign !== false && input.assignedAgentId == null;
  const useGemini = autoAssign && Object.hasOwn(input, "geminiBoardId");
  if (quick) {
    fields(input, "quickText", "title", "requestId", "geminiBoardId", "assignedAgentId", "autoAssign", "sourceBoardId", "projectId", ...quickPlanFields);
    if ("sourceBoardId" in input && input.sourceBoardId !== boardId) forbidden();
    if ("autoAssign" in input && typeof input.autoAssign !== "boolean") bad();
    if (useGemini && input.geminiBoardId !== boardId) bad();
    const text = value(input.quickText, 10000);
    // Older quick requests supply only a brief and use its first line as the title.
    const title = "title" in input ? value(input.title, 160) : text.split(/\r?\n|\r|\u2028|\u2029/, 1)[0].trim()
      .slice(0, 160).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    input = { requestId: input.requestId, title, description: text, intake: autoAssign, assignedAgentId: input.assignedAgentId,
      ...Object.fromEntries(quickPlanFields.filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]])),
      ...(fixedQuickProject ? { projectId: input.projectId } : {}) };
  }
  fields(
    input,
    "title",
    "description",
    "projectId",
    "tagIds",
    "workflow",
    ...planFields,
    ...(id
      ? ["requestVersion", "keepUnclassified", "tagRevision"]
      : ["requestId", "intake", "assignedAgentId", "assignedToOwner", "assignedUserId"]),
  );
  let targetBoardId = boardId;
  let sharedProjectId: string | undefined;
  let shared = false;
  let existingTaskAccess: { boardId: string; projectId: string | null; role: ProjectAccessRole } | undefined;
  if (!id) {
    if (typeof input.projectId === "string" && input.projectId.trim()) {
      const projectAccess = await resolveProjectAccess(db, actor, input.projectId.trim());
      if (!projectAccess) missing();
      if (projectAccess.boardId !== boardId) {
        if (!canEditProjectTasks(projectAccess.role)) forbidden();
        targetBoardId = projectAccess.boardId;
        sharedProjectId = projectAccess.projectId;
        shared = true;
      }
    }
  } else {
    const taskAccess = await resolveTaskAccess(db, actor, id);
    if (!taskAccess) missing();
    if (!canEditProjectTasks(taskAccess.role)) forbidden();
    existingTaskAccess = taskAccess;
    if (taskAccess.boardId !== boardId) {
      targetBoardId = taskAccess.boardId;
      sharedProjectId = taskAccess.projectId!;
      shared = true;
      if ("keepUnclassified" in input) forbidden();
      if ("projectId" in input && input.projectId !== sharedProjectId) forbidden();
    } else if (typeof input.projectId === "string" && input.projectId.trim()) {
      const migrationProject = await resolveProjectAccess(db, actor, input.projectId.trim());
      if (!migrationProject) missing();
      if (migrationProject.boardId !== boardId) {
        if (!canEditProjectTasks(migrationProject.role)) forbidden();
        if ("keepUnclassified" in input) bad();
        const version = requestVersionOf(input.requestVersion);
        const targetActor: Actor = { boardId: migrationProject.boardId, userId: actor.userId };
        const attrs = await taskFields(db, targetActor, input, true, migrationProject.projectId);
        if ("tagRevision" in input && !("tagIds" in input)) bad();
        const tags =
          "tagIds" in input
            ? await prepareTaskTags(
                db,
                actor.userId,
                migrationProject.boardId,
                migrationProject.projectId,
                input,
              )
            : undefined;
        return migrateOwnTaskToSharedProject(db, {
          mode: "request",
          actor,
          taskId: id,
          targetBoardId: migrationProject.boardId,
          targetProjectId: migrationProject.projectId,
          targetMemberUserId: actor.userId,
          requestVersion: version,
          input,
          attrs,
          hasWorkflowInput: input.workflow !== undefined,
          tags,
        });
      }
    }
  }
  const effectiveActor: Actor = shared ? { boardId: targetBoardId, userId: actor.userId } : actor;
  const attrs = await taskFields(db, effectiveActor, input, !!id, sharedProjectId);
  if ("tagRevision" in input && !("tagIds" in input)) bad();
  const tagProject = "keepUnclassified" in input || "projectId" in attrs
    ? attrs.projectId ?? null
    : existingTaskAccess?.projectId ?? null;
  const tags = "tagIds" in input
    ? await prepareTaskTags(db, actor.userId, targetBoardId, tagProject, input)
    : undefined;
  if (tags) attrs.tagRevision = tags.revision;
  if (!id) {
    if ("intake" in input && typeof input.intake !== "boolean") bad();
    if ("assignedToOwner" in input && typeof input.assignedToOwner !== "boolean") bad();
    if (
      "assignedUserId" in input &&
      input.assignedUserId !== null &&
      input.assignedUserId !== undefined &&
      typeof input.assignedUserId !== "string"
    ) {
      bad();
    }
    const requestedUserId =
      input.assignedUserId == null ? null : value(input.assignedUserId, 128);
    if (input.assignedToOwner === false && requestedUserId !== null) bad();
    const assignedToOwner = input.assignedToOwner === true || requestedUserId !== null;
    const assignedAgentId = input.assignedAgentId == null ? null : value(input.assignedAgentId, 128);
    if (assignedToOwner && assignedAgentId !== null)
      bad("担当 AI と人担当は同時に指定できません。");
    if (assignedToOwner && input.intake)
      bad("受付方法と担当のどちらかを指定してください。");
    if (assignedToOwner && attrs.parentId)
      bad("サブタスクは人担当にできません。");
    if (shared && assignedToOwner && !requestedUserId) forbidden();
    let workflowWrite: Awaited<ReturnType<typeof resolveTaskWorkflowWrite>> | undefined;
    if (input.workflow !== undefined) {
      if (input.workflow !== null) {
        if (assignedToOwner)
          bad("人担当のタスクには子タスクの実行順を設定できません。");
        if (attrs.parentId)
          bad("サブタスクには子タスクの実行順を設定できません。");
      }
      workflowWrite = await resolveTaskWorkflowWrite(db, targetBoardId, input.workflow);
      attrs.workflow = workflowWrite.workflow;
    }
    let storedAssignedUserId: string | null = null;
    if (requestedUserId) {
      const resolvedHuman = await resolveAssignableUser(
        db,
        targetBoardId,
        attrs.projectId ?? null,
        requestedUserId,
      );
      if (!resolvedHuman) {
        throw new TaskError(403, "このプロジェクトで担当に指定できるメンバーではありません。");
      }
      storedAssignedUserId = resolvedHuman.isBoardOwner ? null : resolvedHuman.userId;
    }
    let resolvedAgent: ResolvedAssignableAgent | null = null;
    if (assignedAgentId) {
      if (!quick && input.intake) bad("受付方法と担当のどちらかを指定してください。");
      resolvedAgent = await resolveAssignableProjectAgent(
        db,
        targetBoardId,
        attrs.projectId ?? null,
        assignedAgentId,
      );
      if (!resolvedAgent) bad("有効な担当 AI を選択してください。");
    }
    const intake = input.intake === true;
    const requestId = value(input.requestId, 36);
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        requestId,
      )
    )
      bad();
    const now = new Date();
    const ownerSentinel = assignedToOwner ? await ensureOwnerAgent(db, targetBoardId) : null;
    const runIntakeRunner = autoAssign && !shared && Boolean(onQuickCreated);
    const ownerDepGuard = attrs.dependencyIds?.length
      ? sql`NOT EXISTS (
          SELECT 1 FROM task dep
          WHERE dep.board_id = ${targetBoardId}
            AND dep.id IN (${sql.join(attrs.dependencyIds.map((depId) => sql`${depId}`), sql`, `)})
            AND dep.assigned_to_owner = 1
        )`
      : undefined;
    const retired = db.select({ id: deletedRequest.requestId }).from(deletedRequest).where(and(
      eq(deletedRequest.boardId, targetBoardId), eq(deletedRequest.requestId, requestId),
    ));
    const boardIdGuardParts = [
      notExists(retired),
      tags?.guard,
      shared ? projectAccessExistsSql(actor.userId, targetBoardId, sharedProjectId!, "edit") : undefined,
      storedAssignedUserId
        ? assignableMemberExistsSql(storedAssignedUserId, targetBoardId, attrs.projectId ?? null)
        : undefined,
      workflowWrite?.stepGuard,
      ownerDepGuard,
    ].filter((clause): clause is SQL => Boolean(clause));
    const guardedBoardId = sql<string>`CASE WHEN ${and(...boardIdGuardParts)} THEN ${targetBoardId} ELSE NULL END`;
    let created: { id: string } | undefined;
    try {
      const taskId = randomUUID();
      const insert = db
        .insert(task)
        .values({
          id: taskId,
          boardId: guardedBoardId,
          requestId,
          intake,
          quickRequest: quick,
          quickProjectLocked: fixedQuickProject,
          requestedByUserId: shared ? actor.userId : null,
          // If deletion raced the check, keep the request without a reservation.
          ...(ownerSentinel
            ? {
                assignedToOwner: true,
                assignedUserId: storedAssignedUserId,
                assignedAgentId: ownerSentinel,
              }
            : {
                assignedAgentId: resolvedAgent
                  ? sql<string | null>`CASE WHEN ${resolvedAgent.guardSql} THEN ${resolvedAgent.agentId} ELSE NULL END`
                  : null,
              }),
          hayateUntil: runIntakeRunner ? new Date(now.getTime() + 30_000) : null,
          hayateDecision: runIntakeRunner
            ? { gemini: useGemini ? "waiting" : "off", reason: "" }
            : null,
          requestUpdatedAt: now,
          createdAt: now,
          title: attrs.title!,
          description: attrs.description!,
          ...attrs,
        })
        .onConflictDoNothing({ target: [task.boardId, task.requestId] })
        .returning({ id: task.id });
      [created] = tags ? (await db.batch([insert, ...tags.links(taskId)]))[0] : await insert;
    } catch (error) {
      if (shared) {
        const fresh = await resolveProjectAccess(db, actor, sharedProjectId!);
        if (!fresh) missing();
        if (!canEditProjectTasks(fresh.role)) forbidden();
      }
      if ((await retired).length) throw new TaskError(409, "削除済みの依頼です。新しい依頼として登録してください。");
      if (tags && !await tags.isValid()) conflict();
      if (storedAssignedUserId) {
        const freshTarget = await resolveAssignableUser(
          db,
          targetBoardId,
          attrs.projectId ?? null,
          storedAssignedUserId,
        );
        if (!freshTarget) {
          throw new TaskError(403, "このプロジェクトで担当に指定できるメンバーではありません。");
        }
      }
      if (workflowWrite?.stepAgentIds.length) {
        const active = await db
          .select({ id: agent.id })
          .from(agent)
          .where(and(activeAgentsOnBoard(targetBoardId), inArray(agent.id, workflowWrite.stepAgentIds)));
        if (active.length !== workflowWrite.stepAgentIds.length) {
          bad("子タスクの担当には同じボードの有効なAIを指定してください。");
        }
      }
      if (attrs.dependencyIds?.length) {
        const [ownerDep] = await db
          .select({ id: task.id })
          .from(task)
          .where(
            and(
              eq(task.boardId, targetBoardId),
              inArray(task.id, attrs.dependencyIds),
              eq(task.assignedToOwner, true),
            ),
          )
          .limit(1);
        if (ownerDep) bad("自分担当のタスクは先行タスクに指定できません。");
      }
      throw error;
    }
    if (created) {
      if (runIntakeRunner) onQuickCreated?.(created.id, useGemini);
      return detail(db, actor, created.id);
    }
    const [saved] = await db
      .select({ ...getTableColumns(task), tags: taskTags })
      .from(task)
      .where(
        and(
          eq(task.boardId, targetBoardId),
          eq(task.requestId, requestId),
          shared ? eq(task.projectId, sharedProjectId!) : undefined,
        ),
      );
    if (
      !saved ||
      saved.title !== attrs.title ||
      saved.intake !== intake ||
      saved.quickRequest !== quick ||
      saved.assignedToOwner !== assignedToOwner ||
      saved.assignedUserId !== storedAssignedUserId ||
      (resolvedAgent !== null && saved.assignedAgentId !== resolvedAgent.agentId) ||
      saved.description !== attrs.description ||
      JSON.stringify(saved.tags.map(tag => tag.id).sort()) !== JSON.stringify(tags?.ids ?? []) ||
      ((!quick || fixedQuickProject) && saved.projectId !== (attrs.projectId ?? null)) ||
      saved.priority !== (attrs.priority ?? "normal") ||
      saved.dueOn !== (attrs.dueOn ?? null) ||
      (saved.startAt?.getTime() ?? null) !== (attrs.startAt?.getTime() ?? null) ||
      saved.parentId !== (attrs.parentId ?? null) ||
      JSON.stringify(saved.dependencyIds) !==
        JSON.stringify(attrs.dependencyIds ?? []) ||
      JSON.stringify(saved.workflow ?? null) !== JSON.stringify(attrs.workflow ?? null)
    )
      throw new TaskError(
        409,
        "この依頼はすでに登録されています。タスク一覧で内容を確認してください。",
      );
    return detail(db, actor, saved.id);
  }
  const hasWorkflowInput = input.workflow !== undefined;
  const hasStartAtInput = "startAt" in attrs;
  const hasDueOnInput = "dueOn" in attrs;
  let workflowWrite: Awaited<ReturnType<typeof resolveTaskWorkflowWrite>> | undefined;
  if (
    hasWorkflowInput ||
    ("parentId" in attrs && attrs.parentId !== null) ||
    hasStartAtInput ||
    hasDueOnInput
  ) {
    const [rawExisting] = await db
      .select({
        workflow: task.workflow,
        parentId: task.parentId,
        assignedToOwner: task.assignedToOwner,
        quickRequest: task.quickRequest,
        scheduleId: task.scheduleId,
        flowStep: task.flowStep,
        dueOn: task.dueOn,
        startAt: task.startAt,
      })
      .from(task)
      .where(and(eq(task.id, id), eq(task.boardId, targetBoardId)))
      .limit(1);
    if (!rawExisting) missing();
    if (hasStartAtInput && (rawExisting.scheduleId !== null || rawExisting.flowStep !== null)) {
      forbidden();
    }
    if (hasStartAtInput || hasDueOnInput) {
      const nextStartAt = hasStartAtInput ? (attrs.startAt ?? null) : rawExisting.startAt;
      const nextDueOn = hasDueOnInput ? (attrs.dueOn ?? null) : rawExisting.dueOn;
      const rangeError = validateStartAtAgainstDueOn(nextStartAt?.getTime() ?? null, nextDueOn);
      if (rangeError) bad(rangeError);
    }
    if (hasWorkflowInput) {
      if (rawExisting.scheduleId !== null || rawExisting.flowStep !== null) forbidden();
      if (rawExisting.quickRequest && input.workflow !== null)
        bad("ざっくり依頼には子タスクの実行順を設定できません。");
      if (input.workflow !== null) {
        if (rawExisting.assignedToOwner)
          bad("人担当のタスクには子タスクの実行順を設定できません。");
        const nextParentId = "parentId" in attrs ? attrs.parentId : rawExisting.parentId;
        if (nextParentId)
          bad("サブタスクには子タスクの実行順を設定できません。");
      }
      workflowWrite = await resolveTaskWorkflowWrite(db, targetBoardId, input.workflow);
      attrs.workflow = workflowWrite.workflow;
    } else if ("parentId" in attrs && attrs.parentId !== null && rawExisting.workflow !== null) {
      bad("子タスクの実行順が設定されているタスクはサブタスクにできません。");
    }
  }
  if ("keepUnclassified" in input) {
    if (input.keepUnclassified !== true || ("projectId" in attrs && attrs.projectId !== null)) bad();
    const [current] = await listTasks(db, actor, new URLSearchParams(), id);
    if (!current) missing();
    if (!current.quickRequest) bad();
    attrs.projectId = null;
  }
  if ("projectId" in attrs) {
    // A user selecting or deliberately clearing a tag closes automatic categorization.
    attrs.quickProjectReason = null;
  }
  const version = requestVersionOf(input.requestVersion);
  if (!Object.keys(attrs).length) bad();
  const moveCleanup =
    "projectId" in attrs
      ? movedProjectAssigneeUpdate(targetBoardId, attrs.projectId ?? null)
      : null;
  const updateOwnerDepGuard = attrs.dependencyIds?.length
    ? sql`NOT EXISTS (
        SELECT 1 FROM task dep
        WHERE dep.board_id = ${targetBoardId}
          AND dep.id IN (${sql.join(attrs.dependencyIds.map((depId) => sql`${depId}`), sql`, `)})
          AND dep.assigned_to_owner = 1
      )`
    : undefined;
  const update = db
    .update(task)
    .set({
      ...attrs,
      hayateUntil: null,
      ...(moveCleanup
        ? {
            quickProjectLocked: sql`CASE WHEN ${task.quickRequest} = 1 THEN 1 ELSE ${task.quickProjectLocked} END`,
            ...moveCleanup,
          }
        : {}),
      requestUpdatedAt: new Date(Math.max(Date.now(), version + 1)),
    })
    .where(
      and(
        eq(task.boardId, targetBoardId),
        eq(task.id, id),
        eq(task.requestUpdatedAt, new Date(version)),
        tags?.guard,
        tags && !("projectId" in attrs)
          ? tagProject ? eq(task.projectId, tagProject) : isNull(task.projectId)
          : undefined,
        isNull(task.cancelledAt),
        isNull(task.ownerCompletedAt),
        shared ? eq(task.projectId, sharedProjectId!) : undefined,
        shared ? projectAccessExistsSql(actor.userId, targetBoardId, sharedProjectId!, "edit") : undefined,
        attrs.parentId
          ? and(eq(task.assignedToOwner, false), !hasWorkflowInput ? isNull(task.workflow) : undefined)
          : undefined,
        hasStartAtInput ? and(isNull(task.scheduleId), isNull(task.flowStep)) : undefined,
        hasWorkflowInput
          ? and(isNull(task.scheduleId), isNull(task.flowStep), eq(task.quickRequest, false))
          : undefined,
        attrs.workflow ? and(eq(task.assignedToOwner, false), isNull(task.parentId)) : undefined,
        workflowWrite?.stepGuard,
        updateOwnerDepGuard,
        sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,
      ),
    )
    .returning({ id: task.id });
  const [updated] = tags
    ? (await db.batch([update, ...tags.links(id)]))[0]
    : moveCleanup ? (await db.batch([update, clearMovedTaskTags(db, id)]))[0] : await update;
  if (!updated) {
    if (shared) {
      const fresh = await resolveTaskAccess(db, actor, id);
      if (!fresh) missing();
      if (!canEditProjectTasks(fresh.role)) forbidden();
    }
    if (workflowWrite?.stepAgentIds.length) {
      const active = await db
        .select({ id: agent.id })
        .from(agent)
        .where(and(activeAgentsOnBoard(targetBoardId), inArray(agent.id, workflowWrite.stepAgentIds)));
      if (active.length !== workflowWrite.stepAgentIds.length) {
        bad("子タスクの担当には同じボードの有効なAIを指定してください。");
      }
    }
    const current = await loadAccessibleTask(db, actor, id, existingTaskAccess);
    if (!current) missing();
    if (!current.requestUpdatedAt) forbidden();
    if (current.assignedToOwner && attrs.parentId)
      bad("自分担当のタスクに親タスクは指定できません。");
    if (attrs.dependencyIds?.length) {
      const [ownerDep] = await db
        .select({ id: task.id })
        .from(task)
        .where(
          and(
            eq(task.boardId, targetBoardId),
            inArray(task.id, attrs.dependencyIds),
            eq(task.assignedToOwner, true),
          ),
        )
        .limit(1);
      if (ownerDep) bad("自分担当のタスクは先行タスクに指定できません。");
    }
    throw new TaskError(
      409,
      current.ownerCompletedAt
        ? "すでに完了しているため、編集できません。"
        : current.agentId
          ? "AI がすでに着手したため、編集できません。"
          : "ほかの画面で依頼が更新されました。最新の内容を確認してください。",
    );
  }
  return detail(db, actor, id);
}

export async function deleteRequest(db: TaskDatabase, actor: Actor, id: string, input: Input) {
  if (!actor.userId) forbidden();
  fields(input, "requestVersion", "assignmentVersion", "tagRevision");
  const version = requestVersionOf(input.requestVersion);
  const { assignmentVersion, tagRevision } = input;
  if (typeof assignmentVersion !== "number" || !Number.isSafeInteger(assignmentVersion) || assignmentVersion < 0) bad();
  const tags = tagRevision === null ? isNull(task.tagRevision) : eq(task.tagRevision, value(tagRevision, 36));
  const access = await resolveTaskAccess(db, actor, id);
  if (!access) missing();
  if (!canEditProjectTasks(access.role)) forbidden();
  const { boardId, projectId } = access;
  const permission = projectId
    ? projectAccessExistsSql(actor.userId, boardId, projectId, "edit")
    : and(
        exists(db.select({ id: board.id }).from(board).where(and(eq(board.id, boardId), eq(board.ownerId, actor.userId)))),
        notExists(userRestrictionQuery(db, actor.userId)),
      );
  const unchanged = and(
    eq(task.id, id),
    eq(task.boardId, boardId),
    sql`${task.projectId} IS ${projectId}`,
    permission,
    eq(task.requestUpdatedAt, new Date(version)),
    eq(task.assignmentVersion, assignmentVersion),
    tags,
  );
  const noFiles = sql`NOT EXISTS (SELECT 1 FROM task_attachment WHERE task_id = ${id})
    AND NOT EXISTS (SELECT 1 FROM task_document WHERE task_id = ${id})`;
  const noMemos = sql`NOT EXISTS (SELECT 1 FROM task_memo WHERE task_id = ${id})`;
  const eligible = and(
    unchanged,
    isNull(task.createdBy),
    // Generated proposal children use reserved keys such as "plan:<id>:<step>".
    sql`instr(${task.requestId}, ':') = 0`,
    removableTaskGuard(id, boardId),
    noFiles,
    noMemos,
  );
  // Retire the original POST key atomically with the row. A late retry of
  // that POST must never recreate a deleted task, even across devices.
  const [, [deleted]] = await db.batch([
    db.insert(deletedRequest).select(sql`SELECT board_id, request_id FROM task WHERE ${eligible}`),
    db.delete(task).where(eligible).returning({ id: task.id }),
  ]);
  if (!deleted) {
    const fresh = await resolveTaskAccess(db, actor, id);
    if (!fresh) missing();
    if (!canEditProjectTasks(fresh.role)) forbidden();
    const [current] = await db.select({
      noFiles, noMemos,
      hasChildren: sql<number>`EXISTS (SELECT 1 FROM task child WHERE child.parent_id = ${id})`,
      pending: sql<number>`EXISTS (SELECT 1 FROM task_state WHERE task_id = ${id} AND status = 'pending')
        AND ${task.ownerCompletedAt} IS NULL`,
    }).from(task).where(unchanged);
    if (!current) conflict();
    if (!current.pending) throw new TaskError(409, "削除できるのは未着手の依頼だけです。最新の状態を確認してください。");
    if (current.hasChildren) throw new TaskError(409, "サブタスクがあるため削除できません。先に親子関係を解除してください。");
    if (!current.noFiles) throw new TaskError(409, "添付ファイルを削除してから、もう一度お試しください。");
    if (!current.noMemos) throw new TaskError(409, "チームメモがあるタスクは削除できません。");
    throw new TaskError(409, "他のタスクや予定、提案と関連付けられているため削除できません。");
  }
  return deleted;
}

// Keep the slot occupied so a repeated schedule sweep cannot recreate it.
export async function cancelScheduledRun(
  db: TaskDatabase,
  actor: Actor,
  id: string,
  version: number,
  assignmentVersion: number,
  now = new Date(),
) {
  if (!actor.agentId) forbidden();
  const access = await resolveAgentTaskAccess(db, actor, id);
  if (!access) missing();
  if (!canEditProjectTasks(access.role)) forbidden();
  const { boardId, effectiveAgentId, projectId } = access;
  const permission = access.shared
    ? proxyAgentActiveSql(effectiveAgentId, boardId, projectId!, access.memberUserId, actor.agentId)
    : and(
        exists(db.select({ id: agent.id }).from(agent).where(activeAgentOnBoard(boardId, actor.agentId))),
        notExists(userRestrictionQuery(db, access.ownerId)),
      );

  // Pending runs require a live schedule slot. Once claimed, the current
  // assignee (including a handoff) controls the run even if the plan changed.
  const root = db.select({ id: task.id }).from(task)
    .innerJoin(taskState, eq(taskState.taskId, task.id))
    .where(and(
      eq(task.id, id),
      eq(task.boardId, boardId),
      sql`${task.projectId} IS ${projectId}`,
      permission,
      isNotNull(task.scheduleId),
      isNull(task.parentId),
      eq(task.assignedToOwner, false),
      isNull(task.ownerCompletedAt),
      eq(taskState.version, version),
      eq(task.assignmentVersion, assignmentVersion),
      or(
        and(
          eq(task.assignedAgentId, effectiveAgentId),
          exists(db.select({ id: taskCandidate.taskId }).from(taskCandidate).where(eq(taskCandidate.taskId, id))),
        ),
        and(
          inArray(taskState.status, ["in_progress", "waiting_for_input"]),
          eq(taskState.assigneeId, effectiveAgentId),
        ),
      ),
    ));

  // Re-evaluate scope and permissions inside every write. task_stop_guard
  // requires children to finish first and aborts the entire batch if a new
  // deeper or out-of-scope child would otherwise be left behind.
  const openRun = sql`WITH RECURSIVE run(id, depth) AS (
    SELECT id, 0 FROM ${root} AS eligible
    UNION ALL
    SELECT c.id, run.depth + 1 FROM run
    JOIN task c ON c.parent_id = run.id
    JOIN task_state s ON s.task_id = c.id
    WHERE c.board_id = ${boardId} AND c.project_id IS ${projectId}
      AND c.owner_completed_at IS NULL AND s.status NOT IN ('completed', 'cancelled')
  )`;
  const [tree] = await db.select({ depth: sql<number | null>`max(depth)` })
    .from(sql`(${openRun} SELECT depth FROM run)`);
  if (tree?.depth == null) conflict();
  const cancelLevel = (depth: number) => db.update(task)
    .set({ cancelledAt: now })
    .where(sql`${task.id} IN (${openRun} SELECT id FROM run WHERE depth = ${depth})`)
    .returning({
      id: task.id,
      scheduleId: task.scheduleId,
      scheduledAt: task.scheduledAt,
      cancelledAt: task.cancelledAt,
    });
  const depth = tree.depth;
  const remaining = Array.from({ length: depth }, (_, index) => cancelLevel(depth - index - 1));
  const results = await db.batch([cancelLevel(depth), ...remaining]);
  const [cancelled] = results.pop()!;
  if (!cancelled) conflict();
  const cancelledSubtaskCount = results.reduce((count, level) => count + level.length, 0);
  return { ...cancelled, status: "cancelled" as const, cancelledSubtaskCount };
}

// Owner and shared editor actions never rewrite the original conversation or reuse the old assignee.
export async function controlTask(
  db: TaskDatabase,
  actor: Actor,
  id: string,
  action: "cancel" | "retry",
  input: Input,
) {
  if (!actor.userId) forbidden();
  fields(input, "version");
  if (!Number.isSafeInteger(input.version)) bad();
  const taskAccess = await resolveTaskAccess(db, actor, id);
  if (!taskAccess) missing();
  if (!canEditProjectTasks(taskAccess.role)) forbidden();
  const shared = taskAccess.boardId !== actor.boardId;
  const targetBoardId = taskAccess.boardId;
  const sharedProjectId = shared ? taskAccess.projectId! : undefined;
  const current = await loadAccessibleTask(db, actor, id, taskAccess);
  if (!current) missing();
  if (input.version !== current.version) conflict();
  const now = new Date();
  if (action === "cancel") {
    if (current.status === "completed") conflict();
    if (current.status === "cancelled") return detail(db, actor, id);
    const [saved] = await db
      .update(task)
      .set({ cancelledAt: now })
      .where(
        and(
          eq(task.id, id),
          eq(task.boardId, targetBoardId),
          isNull(task.cancelledAt),
          isNull(task.ownerCompletedAt),
          shared ? eq(task.projectId, sharedProjectId!) : undefined,
          shared ? projectAccessExistsSql(actor.userId, targetBoardId, sharedProjectId!, "edit") : undefined,
          sql`(SELECT version FROM task_state WHERE task_id=${task.id})=${current.version}`,
          sql`NOT EXISTS (SELECT 1 FROM task c JOIN task_state s ON s.task_id=c.id WHERE c.parent_id=${task.id} AND s.status NOT IN ('completed','cancelled'))`,
        ),
      )
      .returning({ id: task.id });
    if (!saved) {
      if (shared) {
        const fresh = await resolveTaskAccess(db, actor, id);
        if (!fresh) missing();
        if (!canEditProjectTasks(fresh.role)) forbidden();
      }
      throw new TaskError(
        409,
        "最新の状態を確認し、未完了のサブタスクを先に完了または中止してください。",
      );
    }
    return detail(db, actor, id);
  }
  if (current.status !== "completed" && current.status !== "cancelled")
    conflict();
  if (current.ownerCompletedAt)
    throw new TaskError(409, "自分担当の完了済みタスクは再実行できません。新しく依頼を作成してください。");
  const [rawRetrySource] = await db
    .select({ flowStep: task.flowStep, workflow: task.workflow, scheduleId: task.scheduleId })
    .from(task)
    .where(and(eq(task.id, id), eq(task.boardId, targetBoardId)))
    .limit(1);
  if (rawRetrySource?.flowStep !== null && rawRetrySource?.flowStep !== undefined)
    throw new TaskError(409, "ワークフローの子タスクは直接再実行できません。新しく依頼を作成するか、親タスクから実行してください。");
  if (current.retryId) return detail(db, actor, current.retryId);
  const retryOwnerDepError = () =>
    new TaskError(409, "自分担当の先行タスクが含まれているため再実行できません。新しく依頼を作成してください。");
  const retryOwnerDepGuard = current.dependencyIds.length
    ? sql`NOT EXISTS (
        SELECT 1 FROM task dep
        WHERE dep.board_id = ${targetBoardId}
          AND dep.id IN (${sql.join(current.dependencyIds.map((depId) => sql`${depId}`), sql`, `)})
          AND dep.assigned_to_owner = 1
      )`
    : undefined;
  if (current.dependencyIds.length) {
    const [ownerDep] = await db
      .select({ id: task.id })
      .from(task)
      .where(
        and(
          eq(task.boardId, targetBoardId),
          inArray(task.id, current.dependencyIds),
          eq(task.assignedToOwner, true),
        ),
      )
      .limit(1);
    if (ownerDep) throw retryOwnerDepError();
  }
  const parent = current.parentId
    ? (await loadAccessibleTask(db, actor, current.parentId, taskAccess)) ?? missing()
    : null;
  const parentId =
    parent && !["cancelled", "completed"].includes(parent.status)
      ? parent.id
      : null;
  const next = randomUUID();
  let retryAssignedUserId: string | null = null;
  let ownerSentinel: string | null = null;
  if (current.assignedToOwner && !parentId) {
    if (current.assignedUserId) {
      const stillAssignable = await resolveAssignableUser(
        db,
        targetBoardId,
        current.projectId,
        current.assignedUserId,
      );
      if (stillAssignable) {
        retryAssignedUserId = stillAssignable.isBoardOwner ? null : stillAssignable.userId;
        ownerSentinel = await ensureOwnerAgent(db, targetBoardId);
      }
    } else {
      ownerSentinel = await ensureOwnerAgent(db, targetBoardId);
    }
  }
  const retryMemberGuard =
    ownerSentinel && retryAssignedUserId
      ? assignableMemberExistsSql(retryAssignedUserId, targetBoardId, current.projectId)
      : undefined;
  const retryBoardGuardParts = [
    shared ? projectAccessExistsSql(actor.userId, targetBoardId, sharedProjectId!, "edit") : undefined,
    retryOwnerDepGuard,
  ].filter((clause): clause is ReturnType<typeof projectAccessExistsSql> => Boolean(clause));
  const retryBoardId = retryBoardGuardParts.length
    ? sql<string>`CASE WHEN ${and(...retryBoardGuardParts)} THEN ${targetBoardId} ELSE NULL END`
    : targetBoardId;
  try {
    await db
      .insert(task)
      .values({
        id: next,
        boardId: retryBoardId,
        requestId: randomUUID(),
        requestUpdatedAt: now,
        createdAt: now,
        requestedByUserId: shared ? actor.userId : null,
        title: current.title,
        description: current.description,
        structuredBrief: current.structuredBrief,
        projectId: current.projectId,
        priority: current.priority,
        dueOn: current.dueOn,
        startAt: !rawRetrySource?.scheduleId ? current.startAt : null,
        parentId,
        dependencyIds: current.dependencyIds,
        workflow:
          !parentId && !ownerSentinel && !rawRetrySource?.scheduleId
            ? (rawRetrySource?.workflow ?? null)
            : null,
        assignedToOwner: retryMemberGuard
          ? sql<boolean>`CASE WHEN ${retryMemberGuard} THEN 1 ELSE 0 END`
          : Boolean(ownerSentinel),
        assignedUserId: retryMemberGuard
          ? sql<string | null>`CASE WHEN ${retryMemberGuard} THEN ${retryAssignedUserId} ELSE NULL END`
          : retryAssignedUserId,
        assignedAgentId: retryMemberGuard
          ? sql<string | null>`CASE WHEN ${retryMemberGuard} THEN ${ownerSentinel} ELSE NULL END`
          : ownerSentinel,
        retryOf: id,
      })
      .onConflictDoNothing({ target: task.retryOf });
  } catch (error) {
    if (shared) {
      const fresh = await resolveTaskAccess(db, actor, id);
      if (!fresh) missing();
      if (!canEditProjectTasks(fresh.role)) forbidden();
    }
    if (current.dependencyIds.length) {
      const [ownerDep] = await db
        .select({ id: task.id })
        .from(task)
        .where(
          and(
            eq(task.boardId, targetBoardId),
            inArray(task.id, current.dependencyIds),
            eq(task.assignedToOwner, true),
          ),
        )
        .limit(1);
      if (ownerDep) throw retryOwnerDepError();
    }
    throw error;
  }
  const [saved] = await db
    .select({ id: task.id })
    .from(task)
    .where(and(eq(task.retryOf, id), eq(task.boardId, targetBoardId)));
  if (!saved) conflict();
  return detail(db, actor, saved.id);
}
