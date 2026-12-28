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
import { user } from "./auth.ts";
import { board, project } from "./board.ts";
import { pushSubscription } from "./operations.ts";
import { task } from "./task.ts";

// Human-only internal memos attached to tasks inside shared projects.
// Strictly isolated from AI / MCP / Hayate data paths.
export const taskMemo = sqliteTable(
  "task_memo",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id").notNull(),
    taskId: text("task_id").notNull(),
    projectId: text("project_id").notNull(),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    mentionUserIds: text("mention_user_ids", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    mentionAll: integer("mention_all", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.boardId, t.taskId],
      foreignColumns: [task.boardId, task.id],
    }),
    foreignKey({
      columns: [t.boardId, t.projectId],
      foreignColumns: [project.boardId, project.id],
    }),
    index("task_memo_task_idx").on(t.boardId, t.taskId, t.createdAt, t.id),
    index("task_memo_project_idx").on(t.projectId, t.createdAt),
    check(
      "task_memo_body",
      sql`length(trim(${t.body})) BETWEEN 1 AND 2000 AND instr(${t.body}, char(0)) = 0`,
    ),
    check(
      "task_memo_mentions",
      sql`json_valid(${t.mentionUserIds}) AND json_type(${t.mentionUserIds}) = 'array'`,
    ),
    check("task_memo_mention_all", sql`${t.mentionAll} IN (0, 1)`),
    check("task_memo_created_at", sql`typeof(${t.createdAt}) = 'integer' AND ${t.createdAt} >= 0`),
  ],
);

// Per-user read cursor for team memos on a task.
export const taskMemoRead = sqliteTable(
  "task_memo_read",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id, { onDelete: "cascade" }),
    readAt: integer("read_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.taskId] }),
    check("task_memo_read_at", sql`typeof(${t.readAt}) = 'integer' AND ${t.readAt} >= 0`),
  ],
);

// Per-user email/push opt-out preference for shared-project @mention alerts (default ON).
export const mentionNotificationPreference = sqliteTable(
  "mention_notification_preference",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    channel: text("channel", { enum: ["email", "push"] }).notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.channel] }),
    check("mention_pref_channel", sql`${t.channel} IN ('email', 'push')`),
    check("mention_pref_enabled", sql`${t.enabled} IN (0, 1)`),
    check(
      "mention_pref_updated_at",
      sql`typeof(${t.updatedAt}) = 'integer' AND ${t.updatedAt} >= 0`,
    ),
  ],
);

export const mentionEmailDelivery = sqliteTable(
  "mention_email_delivery",
  {
    id: text("id").primaryKey(),
    memoId: text("memo_id")
      .notNull()
      .references(() => taskMemo.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    boardId: text("board_id")
      .notNull()
      .references(() => board.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id, { onDelete: "cascade" }),
    dueAt: integer("due_at").notNull(),
    status: text("status", { enum: ["pending", "sent", "skipped", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    firstAttemptAt: integer("first_attempt_at", { mode: "timestamp_ms" }),
    nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("mention_email_memo_user_uidx").on(t.memoId, t.userId),
    index("mention_email_pending_idx").on(t.status, t.nextAttemptAt, t.id),
    index("mention_email_due_at_idx").on(t.dueAt),
    check("mention_email_status", sql`${t.status} IN ('pending', 'sent', 'skipped', 'failed')`),
    check("mention_email_attempts", sql`typeof(${t.attempts}) = 'integer' AND ${t.attempts} >= 0`),
    check("mention_email_due_at", sql`typeof(${t.dueAt}) = 'integer' AND ${t.dueAt} >= 0`),
  ],
);

export const mentionPushDelivery = sqliteTable(
  "mention_push_delivery",
  {
    id: text("id").primaryKey(),
    memoId: text("memo_id")
      .notNull()
      .references(() => taskMemo.id, { onDelete: "cascade" }),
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
    taskId: text("task_id")
      .notNull()
      .references(() => task.id, { onDelete: "cascade" }),
    dueAt: integer("due_at").notNull(),
    nextAt: integer("next_at"),
    attempts: integer("attempts").notNull().default(0),
    signalAt: integer("signal_at"),
  },
  (t) => [
    uniqueIndex("mention_push_memo_endpoint_uidx").on(t.memoId, t.endpoint),
    index("mention_push_due_idx").on(t.nextAt, t.dueAt, t.id),
    index("mention_push_due_at_idx").on(t.dueAt),
    index("mention_push_signal_idx").on(t.userId, t.endpoint, t.signalAt),
    check("mention_push_attempts", sql`typeof(${t.attempts}) = 'integer' AND ${t.attempts} >= 0`),
    check("mention_push_due_at", sql`typeof(${t.dueAt}) = 'integer' AND ${t.dueAt} >= 0`),
  ],
);
