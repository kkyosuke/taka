import { priorities, permissionDecisions, questionTypes, reviewDecisions, statuses } from "@taka/mcp/task-values";
import type { StructuredBrief, StructuredReport } from "@taka/mcp/authoring";
import type { TaskWorkflow } from "@taka/mcp/schedule-values";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  sqliteView,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";
import { agent, board, project } from "./board.ts";
import { schedule, scheduleRevision } from "./schedule.ts";

export type HayateDecision = {
  reserved?: true;
  gemini: "off" | "waiting" | "checking" | "skipped" | "confirmed" | "declined" | "failed" | "unavailable";
  reason: string;
};

export const deletedRequest = sqliteTable("deleted_request", {
  boardId: text("board_id").notNull().references(() => board.id, { onDelete: "cascade" }),
  requestId: text("request_id").notNull(),
}, t => [primaryKey({ columns: [t.boardId, t.requestId] })]);

export const task = sqliteTable(
  "task",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => board.id),
    projectId: text("project_id"),
    priority: text("priority", { enum: priorities })
      .notNull()
      .default("normal"),
    dueOn: text("due_on"),
    flowStep: integer("flow_step"),
    parentId: text("parent_id").references((): AnySQLiteColumn => task.id),
    dependencyIds: text("dependency_ids", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    cancelledAt: integer("cancelled_at", { mode: "timestamp_ms" }),
    retryOf: text("retry_of").references((): AnySQLiteColumn => task.id),
    title: text("title").notNull(),
    description: text("description").notNull(),
    structuredBrief: text("structured_brief", { mode: "json" }).$type<StructuredBrief>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("created_by"),
    assignedAgentId: text("assigned_agent_id").references(() => agent.id),
    assignedToOwner: integer("assigned_to_owner", { mode: "boolean" })
      .notNull()
      .default(false),
    ownerCompletedAt: integer("owner_completed_at", { mode: "timestamp_ms" }),
    ownerCompletionNote: text("owner_completion_note"),
    // Initial reservations start at creation. Later changes are stamped by the DB.
    assignedAt: integer("assigned_at", { mode: "timestamp_ms" }),
    assignmentVersion: integer("assignment_version").notNull().default(0),
    duplicateOf: text("duplicate_of").references((): AnySQLiteColumn => task.id, {
      onDelete: "set null",
    }),
    duplicateVersion: integer("duplicate_version").notNull().default(0),
    // A web request belongs to the board's immutable owner.
    requestId: text("request_id"),
    intake: integer("intake", { mode: "boolean" }).notNull().default(false),
    intakeRoutingReason: text("intake_routing_reason"),
    hayateUntil: integer("hayate_until", { mode: "timestamp_ms" }),
    hayateDecision: text("hayate_decision", { mode: "json" }).$type<HayateDecision>(),
    quickRequest: integer("quick_request", { mode: "boolean" }).notNull().default(false),
    quickProjectLocked: integer("quick_project_locked", { mode: "boolean" }).notNull().default(false),
    quickProjectReason: text("quick_project_reason"),
    requestUpdatedAt: integer("request_updated_at", { mode: "timestamp_ms" }),
    scheduleId: text("schedule_id"),
    revisionAt: integer("revision_at", { mode: "timestamp_ms" }),
    scheduledAt: integer("scheduled_at", { mode: "timestamp_ms" }),
    stepStartAt: integer("step_start_at", { mode: "timestamp_ms" }),
    requestedByUserId: text("requested_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    assignedUserId: text("assigned_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    workflow: text("workflow", { mode: "json" }).$type<TaskWorkflow>(),
    tagRevision: text("tag_revision"),
    startAt: integer("start_at", { mode: "timestamp_ms" }),
    flowStage: integer("flow_stage"),
    flowLane: integer("flow_lane"),
  },
  (t) => [
    foreignKey({
      columns: [t.boardId, t.projectId],
      foreignColumns: [project.boardId, project.id],
    }),
    foreignKey({
      columns: [t.boardId, t.createdBy],
      foreignColumns: [agent.boardId, agent.id],
    }),
    foreignKey({
      columns: [t.boardId, t.scheduleId],
      foreignColumns: [schedule.boardId, schedule.id],
    }),
    foreignKey({
      columns: [t.scheduleId, t.revisionAt],
      foreignColumns: [
        scheduleRevision.scheduleId,
        scheduleRevision.effectiveAt,
      ],
    }),
    uniqueIndex("task_flow_step_uidx").on(t.parentId,t.flowStep),
    uniqueIndex("task_flow_stage_lane_uidx")
      .on(t.parentId, t.flowStage, t.flowLane)
      .where(sql`${t.flowStage} IS NOT NULL`),
    index("task_parent_idx").on(t.parentId),
    index("task_duplicate_idx").on(t.boardId, t.duplicateOf),
    uniqueIndex("task_retry_uidx").on(t.retryOf),
    uniqueIndex("task_request_uidx").on(t.boardId, t.requestId),
    uniqueIndex("task_occurrence_uidx").on(t.scheduleId, t.scheduledAt),
    uniqueIndex("task_board_id_uidx").on(t.boardId, t.id),
    index("task_board_time_idx").on(t.boardId, t.createdAt),
    index("task_project_idx").on(t.boardId, t.projectId),
    uniqueIndex("task_project_id_uidx").on(t.projectId, t.id),
    index("task_due_idx").on(t.boardId, t.scheduledAt),
    index("task_schedule_due_idx").on(t.scheduledAt).where(sql`${t.scheduledAt} IS NOT NULL`),
    index("task_step_start_idx").on(t.stepStartAt).where(sql`${t.stepStartAt} IS NOT NULL`),
    index("task_start_at_idx").on(t.startAt).where(sql`${t.startAt} IS NOT NULL`),
    index("task_board_assigned_agent_idx")
      .on(t.boardId, t.assignedAgentId)
      .where(sql`${t.assignedAgentId} IS NOT NULL`),
    index("task_assigned_user_idx")
      .on(t.assignedUserId, t.assignedToOwner, t.ownerCompletedAt)
      .where(sql`${t.assignedUserId} IS NOT NULL`),
    index("task_board_intake_idx")
      .on(t.boardId, t.intake, t.createdAt, t.id)
      .where(sql`${t.assignedAgentId} IS NULL AND ${t.cancelledAt} IS NULL AND ${t.requestUpdatedAt} IS NOT NULL`),
    index("task_board_blockable_idx")
      .on(t.boardId, t.id)
      .where(sql`${t.dependencyIds} <> '[]' OR ${t.scheduleId} IS NOT NULL`),
    check("task_title", sql`length(trim(${t.title})) > 0`),
    check("task_assigned_to_owner", sql`${t.assignedToOwner} IN (0, 1)`),
    check(
      "task_owner_completed_at",
      sql`${t.ownerCompletedAt} IS NULL OR (${t.assignedToOwner} = 1 AND ${t.cancelledAt} IS NULL AND typeof(${t.ownerCompletedAt}) = 'integer')`,
    ),
    check(
      "task_owner_completion_note",
      sql`${t.ownerCompletionNote} IS NULL OR ${t.ownerCompletedAt} IS NOT NULL`,
    ),
    check(
      "task_source",
      sql`
    (${t.scheduleId} IS NULL AND ${t.revisionAt} IS NULL AND ${t.scheduledAt} IS NULL AND (
      (${t.createdBy} IS NOT NULL AND ${t.requestId} IS NULL AND ${t.requestUpdatedAt} IS NULL)
      OR (${t.createdBy} IS NULL AND ${t.requestId} IS NOT NULL AND ${t.requestUpdatedAt} IS NOT NULL AND ${t.requestUpdatedAt} >= ${t.createdAt})
    ))
    OR (${t.createdBy} IS NULL AND ${t.requestId} IS NULL AND ${t.requestUpdatedAt} IS NULL AND ${t.scheduleId} IS NOT NULL AND ${t.revisionAt} IS NOT NULL AND ${t.scheduledAt} IS NOT NULL AND ${t.revisionAt} <= ${t.scheduledAt})`,
    ),
  ],
);

export const projectTag = sqliteTable(
  "project_tag",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull().references(() => project.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull(),
  },
  (t) => [
    uniqueIndex("project_tag_name_uidx").on(t.projectId, sql`${t.name} COLLATE NOCASE`),
    uniqueIndex("project_tag_id_uidx").on(t.projectId, t.id),
    check("project_tag_name", sql`length(trim(${t.name})) BETWEEN 1 AND 48`),
    check("project_tag_hex", sql`length(${t.color}) = 7 AND substr(${t.color},1,1) = '#' AND substr(${t.color},2) NOT GLOB '*[^0-9a-fA-F]*'`),
  ],
);

export const taskTag = sqliteTable(
  "task_tag",
  {
    taskId: text("task_id").notNull(),
    projectId: text("project_id").notNull(),
    tagId: text("tag_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.taskId, t.tagId] }),
    // Migration 0084 defers this FK until the task move and tag cleanup commit together.
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [task.projectId, task.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.projectId, t.tagId], foreignColumns: [projectTag.projectId, projectTag.id] }).onDelete("cascade"),
    index("task_tag_tag_idx").on(t.tagId),
  ],
);

const kinds = [
  "claim",
  "progress",
  "question",
  "reply",
  "resume",
  "complete",
] as const;

// Claim records the first assignee. Work controls and events share one sequence.
export const taskEvent = sqliteTable(
  "task_event",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    sequence: integer("sequence").notNull(),
    kind: text("kind", { enum: kinds }).notNull(),
    nextUpdateMinutes: integer("next_update_minutes"),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
    agentId: text("agent_id").references(() => agent.id),
    userId: text("user_id").references(() => user.id),
    actedByUserId: text("acted_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    questionId: text("question_id").references(
      (): AnySQLiteColumn => taskEvent.id,
    ),
    body: text("body"),
    structuredReport: text("structured_report", { mode: "json" }).$type<StructuredReport>(),
    reviewRequired: integer("review_required", { mode: "boolean" }).notNull().default(false),
    reviewDecision: text("review_decision", { enum: reviewDecisions }),
    questionType: text("question_type", { enum: questionTypes }),
    permissionDecision: text("permission_decision", { enum: permissionDecisions }),
    replyOptions: text("reply_options", { mode: "json" }).$type<string[]>(),
    artifactUrl: text("artifact_url"),
  },
  (t) => [
    uniqueIndex("event_order_uidx").on(t.taskId, t.sequence),
    uniqueIndex("event_reply_uidx")
      .on(t.questionId)
      .where(sql`${t.questionId} IS NOT NULL`),
    index("event_agent_idx").on(t.agentId, t.occurredAt),
    index("event_complete_task_idx")
      .on(t.taskId)
      .where(sql`${t.kind} = 'complete'`),
    index("event_reply_task_idx")
      .on(t.taskId, sql`${t.occurredAt} DESC`)
      .where(sql`${t.kind} = 'reply'`),
    index("event_kind_time_idx")
      .on(t.kind, t.occurredAt)
      .where(sql`${t.kind} IN ('question','complete','claim')`),
    check(
      "event_kind",
      sql`${t.kind} IN ('claim','progress','question','reply','resume','complete')`,
    ),
    check(
      "event_actor",
      sql`
    (${t.kind} = 'reply' AND ${t.userId} IS NOT NULL AND ${t.agentId} IS NULL AND ${t.questionId} IS NOT NULL)
    OR (${t.kind} <> 'reply' AND ${t.agentId} IS NOT NULL AND ${t.userId} IS NULL AND ${t.questionId} IS NULL)`,
    ),
    check(
      "event_body",
      sql`
    (${t.kind} = 'claim' AND ${t.body} IS NULL) OR
    (${t.kind} <> 'claim' AND ${t.body} IS NOT NULL AND length(trim(${t.body}, char(9,10,11,12,13,32,160,12288))) > 0)`,
    ),
    check(
      "event_artifact",
      sql`${t.artifactUrl} IS NULL OR (${t.kind} = 'complete' AND ${t.artifactUrl} LIKE 'https://_%')`,
    ),
  ],
);

// Look up just the first and last events, even for a long conversation.
export const taskState = sqliteView("task_state", {
  taskId: text("task_id").notNull(),
  boardId: text("board_id").notNull(),
  assigneeId: text("assignee_id"),
  status: text("status", { enum: statuses }).notNull(),
  version: integer("version").notNull(),
  latestEventId: text("latest_event_id"),
  latestKind: text("latest_kind", { enum: kinds }),
  paused: integer("paused", { mode: "boolean" }).notNull(),
  controlKind: text("control_kind"),
  stallAt: integer("stall_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
}).as(sql`
  SELECT t.id AS task_id, t.board_id, coalesce(w.agent_id, first.agent_id) AS assignee_id,
    CASE WHEN t.cancelled_at IS NULL AND w.kind = 'pause' THEN 1 ELSE 0 END AS paused,
    CASE WHEN w.sequence > last.sequence THEN w.kind END AS control_kind,
    CASE WHEN d.decided_at > max(last.occurred_at,coalesce(w.occurred_at,0)) THEN d.decided_at + 3600000
      WHEN w.sequence > last.sequence THEN w.occurred_at + 3600000
      ELSE last.occurred_at + coalesce(last.next_update_minutes,60)*60000 END AS stall_at,
    CASE
      WHEN t.cancelled_at IS NOT NULL THEN 'cancelled'
      WHEN last.id IS NULL THEN 'pending'
      WHEN last.kind IN ('question','reply') THEN 'waiting_for_input'
      WHEN last.kind = 'complete' THEN 'completed'
      ELSE 'in_progress'
    END AS status,
    max(coalesce(w.sequence,0), coalesce(last.sequence, 0)) AS version, last.id AS latest_event_id,
    last.kind AS latest_kind, coalesce(t.cancelled_at, max(last.occurred_at,coalesce(w.occurred_at,0),coalesce(d.decided_at,0)), t.request_updated_at, t.created_at) AS updated_at
  FROM task t
  LEFT JOIN work_proposal d ON d.id=(
    SELECT id FROM work_proposal WHERE task_id=t.id AND decided_at IS NOT NULL ORDER BY decided_at DESC LIMIT 1
  )
  LEFT JOIN work_change w ON w.task_id=t.id AND w.sequence=(
    SELECT max(sequence) FROM work_change WHERE task_id=t.id
  )
  LEFT JOIN task_event first ON first.task_id = t.id AND first.sequence = 1
  LEFT JOIN task_event last ON last.task_id = t.id AND last.sequence = (
    SELECT max(sequence) FROM task_event WHERE task_id = t.id
  )
`);

// Filter by board_id and (scheduled_at IS NULL OR scheduled_at <= server_now)
// on every list and claim. Replaced future slots stay invisible until refreshed.
export const taskCandidate = sqliteView("task_candidate", {
  taskId: text("task_id").notNull(),
  boardId: text("board_id").notNull(),
  scheduledAt: integer("scheduled_at", { mode: "timestamp_ms" }),
}).as(sql`
  SELECT t.id AS task_id, t.board_id, t.scheduled_at
  FROM task t
  WHERE t.cancelled_at IS NULL AND NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = t.id)
    AND (t.schedule_id IS NULL OR (
      (SELECT enabled FROM schedule_revision r WHERE r.schedule_id=t.schedule_id
        ORDER BY effective_at DESC LIMIT 1) = 1
      AND t.revision_at = (SELECT effective_at FROM schedule_revision r
        WHERE r.schedule_id=t.schedule_id AND r.effective_at <= t.scheduled_at
        ORDER BY effective_at DESC LIMIT 1)
      AND EXISTS (SELECT 1 FROM schedule_revision r WHERE r.schedule_id=t.schedule_id
        AND r.effective_at=t.revision_at AND r.enabled=1)
    ))
`);
