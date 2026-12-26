import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { projectMemberRoles } from "../../../shared/sharing.ts";
import { user } from "./auth.ts";
import { board, project } from "./board.ts";
import { pushSubscription } from "./operations.ts";
import { task, taskEvent } from "./task.ts";

// Non-owner members granted access to a specific project. The project owner is
// implicitly the owning board's owner and never holds a duplicate member row.
export const projectMember = sqliteTable(
  "project_member",
  {
    projectId: text("project_id").notNull(),
    boardId: text("board_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role", { enum: projectMemberRoles }).notNull(),
    invitedBy: text("invited_by").references(() => user.id, {
      onDelete: "set null",
    }),
    joinedAt: integer("joined_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    foreignKey({
      columns: [t.boardId, t.projectId],
      foreignColumns: [project.boardId, project.id],
    }),
    index("project_member_user_idx").on(t.userId, t.projectId),
    index("project_member_board_project_idx").on(t.boardId, t.projectId),
    check("project_member_role", sql`${t.role} IN ('admin','editor','viewer')`),
    check(
      "project_member_timestamps",
      sql`typeof(${t.joinedAt}) = 'integer' AND typeof(${t.updatedAt}) = 'integer' AND ${t.updatedAt} >= ${t.joinedAt}`,
    ),
  ],
);

// Email-targeted single-use invitation. Only the SHA-256 hash of the opaque token is stored.
export const projectInvitation = sqliteTable(
  "project_invitation",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id").notNull(),
    projectId: text("project_id").notNull(),
    email: text("email").notNull(),
    role: text("role", { enum: projectMemberRoles }).notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: text("invited_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    acceptedAt: integer("accepted_at", { mode: "timestamp_ms" }),
    acceptedBy: text("accepted_by").references(() => user.id, {
      onDelete: "set null",
    }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    foreignKey({
      columns: [t.boardId, t.projectId],
      foreignColumns: [project.boardId, project.id],
    }),
    index("project_invitation_project_idx").on(t.projectId, t.createdAt),
    uniqueIndex("project_invitation_active_email_uidx")
      .on(t.projectId, t.email)
      .where(sql`${t.acceptedAt} IS NULL AND ${t.revokedAt} IS NULL`),
    check("project_invitation_role", sql`${t.role} IN ('admin','editor','viewer')`),
    check(
      "project_invitation_hash",
      sql`length(${t.tokenHash}) = 64 AND ${t.tokenHash} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      "project_invitation_email",
      sql`length(trim(${t.email})) BETWEEN 3 AND 254 AND ${t.email} = lower(trim(${t.email})) AND instr(${t.email}, '@') > 1`,
    ),
    check("project_invitation_expiry", sql`${t.expiresAt} > ${t.createdAt}`),
    check(
      "project_invitation_state",
      sql`NOT (${t.acceptedAt} IS NOT NULL AND ${t.revokedAt} IS NOT NULL) AND ((${t.acceptedAt} IS NULL) = (${t.acceptedBy} IS NULL))`,
    ),
  ],
);

// Shareable role-scoped invite link with optional usage limit and expiry.
export const projectInviteLink = sqliteTable(
  "project_invite_link",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id").notNull(),
    projectId: text("project_id").notNull(),
    role: text("role", { enum: projectMemberRoles }).notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    maxUses: integer("max_uses"),
    useCount: integer("use_count").notNull().default(0),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    foreignKey({
      columns: [t.boardId, t.projectId],
      foreignColumns: [project.boardId, project.id],
    }),
    index("project_invite_link_project_idx").on(t.projectId, t.createdAt),
    check("project_invite_link_role", sql`${t.role} IN ('admin','editor','viewer')`),
    check(
      "project_invite_link_hash",
      sql`length(${t.tokenHash}) = 64 AND ${t.tokenHash} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check("project_invite_link_expiry", sql`${t.expiresAt} > ${t.createdAt}`),
    check(
      "project_invite_link_uses",
      sql`typeof(${t.useCount}) = 'integer' AND ${t.useCount} >= 0 AND (${t.maxUses} IS NULL OR (typeof(${t.maxUses}) = 'integer' AND ${t.maxUses} BETWEEN 1 AND 100 AND ${t.useCount} <= ${t.maxUses}))`,
    ),
  ],
);

// Per-user notification and Todo visibility toggles for each project.
export const projectMemberPreference = sqliteTable(
  "project_member_preference",
  {
    projectId: text("project_id").notNull(),
    boardId: text("board_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    showInTodo: integer("show_in_todo", { mode: "boolean" }).notNull().default(true),
    emailEnabled: integer("email_enabled", { mode: "boolean" }).notNull().default(true),
    pushEnabled: integer("push_enabled", { mode: "boolean" }).notNull().default(true),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    emailUpdatedAt: integer("email_updated_at").notNull().default(0),
    pushUpdatedAt: integer("push_updated_at").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    foreignKey({
      columns: [t.boardId, t.projectId],
      foreignColumns: [project.boardId, project.id],
    }),
    index("project_member_preference_user_idx").on(t.userId, t.projectId),
    check("project_pref_todo", sql`${t.showInTodo} IN (0, 1)`),
    check("project_pref_email", sql`${t.emailEnabled} IN (0, 1)`),
    check("project_pref_push", sql`${t.pushEnabled} IN (0, 1)`),
    check(
      "project_pref_updated",
      sql`typeof(${t.updatedAt}) = 'integer' AND ${t.updatedAt} >= 0`,
    ),
    check(
      "project_pref_email_updated",
      sql`typeof(${t.emailUpdatedAt}) = 'integer' AND ${t.emailUpdatedAt} >= 0`,
    ),
    check(
      "project_pref_push_updated",
      sql`typeof(${t.pushUpdatedAt}) = 'integer' AND ${t.pushUpdatedAt} >= 0`,
    ),
  ],
);

// Per-member snooze state for questions on shared projects.
export const userTaskSnooze = sqliteTable(
  "user_task_snooze",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    questionId: text("question_id")
      .notNull()
      .references(() => taskEvent.id, { onDelete: "cascade" }),
    until: integer("until", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.questionId] }),
    index("user_task_snooze_user_idx").on(t.userId, t.until),
    check("user_snooze_until", sql`typeof(${t.until}) = 'integer' AND ${t.until} >= 0`),
  ],
);

// Per-member notice read acknowledgements on shared projects.
export const userTodoNoticeRead = sqliteTable(
  "user_todo_notice_read",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["dependency", "stalled", "instruction_auto_applied"] }).notNull(),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id, { onDelete: "cascade" }),
    eventId: text("event_id").notNull(),
    readAt: integer("read_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.kind, t.taskId, t.eventId] }),
    index("user_todo_notice_read_user_idx").on(t.userId, t.taskId),
    check("user_notice_read_kind", sql`${t.kind} IN ('dependency', 'stalled', 'instruction_auto_applied')`),
    check("user_notice_read_at", sql`typeof(${t.readAt}) = 'integer' AND ${t.readAt} >= 0`),
  ],
);

export const memberDeliveryTopics = [
  "question",
  "completion",
  "schedule_start",
  "schedule_overdue",
] as const;

export const memberNotificationDelivery = sqliteTable(
  "member_notification_delivery",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    boardId: text("board_id")
      .notNull()
      .references(() => board.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    topic: text("topic", { enum: memberDeliveryTopics }).notNull(),
    eventId: text("event_id").references(() => taskEvent.id, { onDelete: "cascade" }),
    taskId: text("task_id").references(() => task.id, { onDelete: "cascade" }),
    dueAt: integer("due_at").notNull(),
    status: text("status", { enum: ["pending", "sent", "skipped", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    firstAttemptAt: integer("first_attempt_at", { mode: "timestamp_ms" }),
    nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("member_delivery_event_user_uidx")
      .on(t.eventId, t.userId)
      .where(sql`${t.eventId} IS NOT NULL`),
    uniqueIndex("member_delivery_task_user_uidx")
      .on(t.taskId, t.userId)
      .where(sql`${t.taskId} IS NOT NULL`),
    index("member_delivery_pending_idx").on(t.status, t.nextAttemptAt, t.id),
    index("member_delivery_due_at_idx").on(t.dueAt),
    check("member_delivery_topic", sql`${t.topic} IN ('question', 'completion', 'schedule_start', 'schedule_overdue')`),
    check(
      "member_delivery_source",
      sql`(${t.eventId} IS NOT NULL AND ${t.taskId} IS NULL AND ${t.topic} <> 'schedule_overdue') OR (${t.eventId} IS NULL AND ${t.taskId} IS NOT NULL AND ${t.topic} = 'schedule_overdue')`,
    ),
    check("member_delivery_status", sql`${t.status} IN ('pending', 'sent', 'skipped', 'failed')`),
    check("member_delivery_attempts", sql`typeof(${t.attempts}) = 'integer' AND ${t.attempts} >= 0`),
    check("member_delivery_due_at", sql`typeof(${t.dueAt}) = 'integer' AND ${t.dueAt} >= 0`),
  ],
);

export const memberPushDelivery = sqliteTable(
  "member_push_delivery",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    endpoint: text("endpoint")
      .notNull()
      .references(() => pushSubscription.endpoint, { onDelete: "cascade" }),
    boardId: text("board_id")
      .notNull()
      .references(() => board.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    topic: text("topic", { enum: memberDeliveryTopics }).notNull(),
    eventId: text("event_id").references(() => taskEvent.id, { onDelete: "cascade" }),
    taskId: text("task_id").references(() => task.id, { onDelete: "cascade" }),
    dueAt: integer("due_at").notNull(),
    nextAt: integer("next_at"),
    attempts: integer("attempts").notNull().default(0),
    signalAt: integer("signal_at"),
  },
  (t) => [
    uniqueIndex("member_push_event_endpoint_uidx")
      .on(t.eventId, t.endpoint)
      .where(sql`${t.eventId} IS NOT NULL`),
    uniqueIndex("member_push_task_endpoint_uidx")
      .on(t.taskId, t.endpoint)
      .where(sql`${t.taskId} IS NOT NULL`),
    index("member_push_due_idx").on(t.nextAt, t.dueAt, t.id),
    index("member_push_due_at_idx").on(t.dueAt),
    index("member_push_signal_idx").on(t.userId, t.endpoint, t.signalAt),
    check("member_push_topic", sql`${t.topic} IN ('question', 'completion', 'schedule_start', 'schedule_overdue')`),
    check(
      "member_push_source",
      sql`(${t.eventId} IS NOT NULL AND ${t.taskId} IS NULL AND ${t.topic} <> 'schedule_overdue') OR (${t.eventId} IS NULL AND ${t.taskId} IS NOT NULL AND ${t.topic} = 'schedule_overdue')`,
    ),
    check("member_push_attempts", sql`typeof(${t.attempts}) = 'integer' AND ${t.attempts} >= 0`),
    check("member_push_due_at", sql`typeof(${t.dueAt}) = 'integer' AND ${t.dueAt} >= 0`),
  ],
);

