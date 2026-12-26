import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { task, taskEvent } from "./task.ts";
import { user } from "./auth.ts";

// The icon is private account presentation, separate from authentication and board files.
export const profileIcon = sqliteTable("profile_icon", {
  userId: text("user_id").primaryKey().notNull().references(() => user.id, { onDelete: "cascade" }),
  revision: text("revision").notNull(),
  jpeg: text("jpeg").notNull(),
}, (t) => [check("profile_icon_size", sql`length(${t.jpeg}) BETWEEN 1 AND 65536`)]);

export const notificationTopics = [
  "question",
  "completion",
  "schedule_start",
  "announcement",
] as const;
export const notificationPreference = sqliteTable(
  "notification_preference",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    topic: text("topic", {
      enum: notificationTopics,
    }).notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    updatedAt: integer("updated_at").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.topic] }),
    check(
      "notification_topic",
      sql`${t.topic} IN ('question','completion','schedule_start','announcement')`,
    ),
    check("notification_enabled", sql`${t.enabled} IN (0,1)`),
    check(
      "notification_updated_at",
      sql`typeof(${t.updatedAt}) = 'integer' AND ${t.updatedAt} >= 0`,
    ),
  ],
);

// Existing mail topics keep their original table and enqueue triggers. A
// preference for those topics must never have a second source of truth here.
// "all" stores the email switch separately from the five selectable topics.
export const notificationChannelTopics = [...notificationTopics, "schedule_overdue"] as const;
export const notificationChannelPreference = sqliteTable(
  "notification_channel_preference",
  {
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    channel: text("channel", { enum: ["push", "email"] }).notNull(),
    topic: text("topic", { enum: [...notificationChannelTopics, "all"] }).notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.channel, t.topic] }),
    check("channel_topic", sql`(${t.channel} = 'email' AND ${t.topic} IN ('schedule_overdue','all')) OR
      (${t.channel} = 'push' AND ${t.topic} IN ('question','completion','schedule_start','announcement','schedule_overdue'))`),
    check("channel_enabled", sql`${t.enabled} IN (0,1)`),
    check("channel_updated_at", sql`typeof(${t.updatedAt}) = 'integer' AND ${t.updatedAt} >= 0`),
  ],
);

// No row means active. These restrictions are independent of login credentials.
export const userRestriction = sqliteTable(
  "user_restriction",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id),
    kind: text("kind", { enum: ["suspended", "withdrawn"] }).notNull(),
    reason: text("reason"),
    since: integer("since", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    check("restriction_kind", sql`${t.kind} IN ('suspended','withdrawn')`),
  ],
);

export const operator = sqliteTable(
  "operator",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id),
    role: text("role", { enum: ["admin", "editor", "viewer"] }).notNull(),
    lastAccessedAt: integer("last_accessed_at", { mode: "timestamp_ms" }),
    grantedAt: integer("granted_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    check("operator_role", sql`${t.role} IN ('admin','editor','viewer')`),
  ],
);

export const announcement = sqliteTable(
  "announcement",
  {
    id: text("id").primaryKey(),
    authorId: text("author_id")
      .notNull()
      .references(() => user.id),
    category: text("category", {
      enum: ["maintenance", "feature", "news"],
    }).notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }),
    publishedAt: integer("published_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("announcement_published_idx").on(t.publishedAt),
    check(
      "announcement_category",
      sql`${t.category} IN ('maintenance','feature','news')`,
    ),
    check(
      "announcement_text",
      sql`length(trim(${t.title})) BETWEEN 1 AND 80 AND length(trim(${t.body})) BETWEEN 1 AND 2000`,
    ),
  ],
);

// Store action codes and opaque references only, never request bodies or tokens.
export const systemLog = sqliteTable(
  "system_log",
  {
    id: text("id").primaryKey(),
    kind: text("kind", {
      enum: ["api_error", "auth_error", "audit"],
    }).notNull(),
    code: text("code").notNull(),
    actorId: text("actor_id").references(() => user.id),
    targetType: text("target_type"),
    targetId: text("target_id"),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("log_kind_time_idx").on(t.kind, t.occurredAt),
    index("log_time_idx").on(sql`${t.occurredAt} DESC`, sql`${t.id} DESC`),
    check("log_kind", sql`${t.kind} IN ('api_error','auth_error','audit')`),
    check(
      "log_target",
      sql`(${t.targetType} IS NULL) = (${t.targetId} IS NULL)`,
    ),
    check("audit_actor", sql`${t.kind} <> 'audit' OR ${t.actorId} IS NOT NULL`),
  ],
);

// A durable delivery per source and recipient. Resolve the address only at send time.
export const notificationDelivery = sqliteTable(
  "notification_delivery",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    topic: text("topic", { enum: notificationTopics }).notNull(),
    eventId: text("event_id").references(() => taskEvent.id),
    announcementId: text("announcement_id").references(() => announcement.id, {
      onDelete: "cascade",
    }),
    status: text("status", { enum: ["pending", "sent", "skipped", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    firstAttemptAt: integer("first_attempt_at", { mode: "timestamp_ms" }),
    nextAttemptAt: integer("next_attempt_at", {
      mode: "timestamp_ms",
    }).notNull(),
  },
  (t) => [
    uniqueIndex("delivery_event_uidx").on(t.eventId),
    uniqueIndex("delivery_announcement_uidx").on(t.announcementId, t.userId),
    index("delivery_due_idx").on(t.status, t.nextAttemptAt),
    check(
      "delivery_source",
      sql`(${t.topic} = 'announcement' AND ${t.announcementId} IS NOT NULL AND ${t.eventId} IS NULL) OR
 (${t.topic} IN ('question','completion','schedule_start') AND ${t.announcementId} IS NULL AND ${t.eventId} IS NOT NULL)`,
    ),
    check(
      "delivery_status",
      sql`${t.status} IN ('pending','sent','skipped','failed')`,
    ),
    check("delivery_attempts", sql`${t.attempts} >= 0`),
  ],
);

// Completed credential intervals, without the credential or its hash.
export const connectionHistory = sqliteTable(
  "connection_history",
  {
    id: integer("id").primaryKey(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("connection_history_end_idx").on(t.endedAt),
    check("connection_duration", sql`${t.endedAt} > ${t.startedAt}`),
  ],
);

// No notification payload or client encryption keys are stored.
export const pushSubscription = sqliteTable("push_subscription",{
  endpoint:text("endpoint").primaryKey(),
  userId:text("user_id").notNull().references(()=>user.id,{onDelete:"cascade"}),
  registeredAt:integer("registered_at").notNull().default(0),
  eventId:text("event_id").references(()=>taskEvent.id,{onDelete:"set null"}),
  nextAt:integer("next_at"),
  attempts:integer("attempts").notNull().default(0),
},t=>[index("push_user_idx").on(t.userId),index("push_due_idx").on(t.nextAt)]);

// Each occurrence and device gets its own receipt, independent of the latest question.
export const schedulePush = sqliteTable("schedule_push", {
  taskId: text("task_id").notNull().references(() => task.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull().references(() => pushSubscription.endpoint, { onDelete: "cascade" }),
  dueAt: integer("due_at").notNull(),
  nextAt: integer("next_at"),
  attempts: integer("attempts").notNull().default(0),
  signalAt: integer("signal_at"),
}, (t) => [
  primaryKey({ columns: [t.taskId, t.endpoint] }),
  index("schedule_push_next_idx").on(t.nextAt),
  index("schedule_push_due_idx").on(t.dueAt),
  index("schedule_push_device_idx").on(t.endpoint, t.signalAt),
]);
