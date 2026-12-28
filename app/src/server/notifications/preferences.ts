import { and, eq, exists, gt, isNull, lte, ne, notExists, or, sql, type SQLWrapper } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import {
  notificationChannelPreference as setting,
  notificationChannelTopics,
  notificationPreference,
  notificationTopics,
} from "../db/schema/operations.ts";
import { mentionNotificationPreference } from "../db/schema/memo.ts";
import { projectMemberPreference } from "../db/schema/sharing.ts";
import type { Actor } from "../tasks/identity.ts";
import { bad, fields, forbidden, type Input } from "../tasks/validation.ts";

export type Topic = (typeof notificationTopics)[number];
export const defaults: Record<Topic, boolean> = {
  question: true,
  completion: true,
  schedule_start: false,
  announcement: true,
};

type ChannelTopic = (typeof notificationChannelTopics)[number];
const mentionDefault = true;
const channelDefaults: Record<"email" | "push", Record<ChannelTopic | "mention", boolean>> = {
  email: { ...defaults, schedule_overdue: false, mention: mentionDefault },
  push: {
    question: true,
    completion: false,
    schedule_start: false,
    schedule_overdue: true,
    announcement: false,
    mention: mentionDefault,
  },
};

// The account starts with mail enabled, including when every individual
// topic is off. Toggling the account switch never changes those choices.
const emailDefault = true;
function defaultEnabled(channel: "email" | "push", topic: ChannelTopic | "mention" | "all") {
  return topic === "all" ? emailDefault : channelDefaults[channel][topic];
}

export async function preferences(db: TaskDatabase, actor: Actor) {
  if (!actor.userId) forbidden();
  const rows = await db
    .select()
    .from(notificationPreference)
    .where(eq(notificationPreference.userId, actor.userId));
  const result = { ...defaults };
  for (const row of rows) result[row.topic] = row.enabled;
  return result;
}

export async function setPreference(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  now = Date.now(),
) {
  if (!actor.userId) forbidden();
  fields(input, "topic", "enabled");
  const topic = notificationTopics.find((t) => t === input.topic);
  const { enabled } = input;
  if (!topic || typeof enabled !== "boolean") bad();
  // An idempotent save must not restart the opt-in window and suppress
  // already queued reminders. Existing defaults apply since the beginning.
  const updatedAt = enabled === defaults[topic] ? 0 : now;
  await db
    .insert(notificationPreference)
    .values({ userId: actor.userId, topic, enabled, updatedAt })
    .onConflictDoUpdate({
      target: [notificationPreference.userId, notificationPreference.topic],
      set: { enabled, updatedAt: now },
      setWhere: ne(notificationPreference.enabled, enabled),
    });
  return { topic, enabled };
}

export async function channelPreferences(db: TaskDatabase, actor: Actor) {
  if (!actor.userId) forbidden();
  const [emailRows, rows, mentionRows] = await db.batch([
    db
      .select()
      .from(notificationPreference)
      .where(eq(notificationPreference.userId, actor.userId)),
    db.select().from(setting).where(eq(setting.userId, actor.userId)),
    db
      .select()
      .from(mentionNotificationPreference)
      .where(eq(mentionNotificationPreference.userId, actor.userId)),
  ]);
  const email = { ...defaults };
  for (const row of emailRows) email[row.topic] = row.enabled;
  const result = {
    emailEnabled: emailDefault,
    email: { ...channelDefaults.email, ...email },
    push: { ...channelDefaults.push },
  };
  for (const row of rows) {
    if (row.topic === "all") result.emailEnabled = row.enabled;
    else result[row.channel][row.topic] = row.enabled;
  }
  for (const row of mentionRows) {
    result[row.channel].mention = row.enabled;
  }
  return result;
}

export async function setChannelPreference(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  now = Date.now(),
) {
  if (!actor.userId) forbidden();
  fields(input, "channel", "topic", "enabled");
  const { channel, enabled } = input;
  const topic = channel === "email" && !("topic" in input)
    ? "all"
    : input.topic === "mention"
      ? "mention"
      : notificationChannelTopics.find((t) => t === input.topic);
  if (!topic || (channel !== "email" && channel !== "push") || typeof enabled !== "boolean")
    bad();
  if (topic === "mention") {
    const updatedAt = enabled === mentionDefault ? 0 : now;
    await db
      .insert(mentionNotificationPreference)
      .values({ userId: actor.userId, channel, enabled, updatedAt })
      .onConflictDoUpdate({
        target: [mentionNotificationPreference.userId, mentionNotificationPreference.channel],
        set: { enabled, updatedAt: now },
        setWhere: ne(mentionNotificationPreference.enabled, enabled),
      });
    return { channel, topic, enabled };
  }
  if (channel === "email" && topic !== "schedule_overdue" && topic !== "all") {
    await setPreference(db, actor, { topic, enabled }, now);
  } else {
    // An idempotent save must not restart the opt-in window and suppress
    // already queued reminders. Existing defaults apply since the beginning.
    const updatedAt = enabled === defaultEnabled(channel, topic) ? 0 : now;
    await db.insert(setting)
      .values({ userId: actor.userId, channel, topic, enabled, updatedAt })
      .onConflictDoUpdate({
        target: [setting.userId, setting.channel, setting.topic],
        set: { enabled, updatedAt: now },
        setWhere: ne(setting.enabled, enabled),
      });
  }
  return topic === "all" ? { channel, enabled } : { channel, topic, enabled };
}

// Check the current setting in the same statement that queues or claims a
// delivery. Enabling a channel later must never replay an earlier occurrence.
export function channelEnabled(
  db: TaskDatabase,
  userId: string | SQLWrapper,
  ...rule:
    | ["push", ChannelTopic, (number | SQLWrapper)?]
    | ["email", "all", (number | SQLWrapper)?]
    | ["push" | "email", "schedule_overdue", (number | SQLWrapper)?]
) {
  const [channel, topic, at] = rule;
  function enabled(key: ChannelTopic | "all") {
    const defaultOn = defaultEnabled(channel, key);
    const matches = db.select({ one: sql`1` }).from(setting).where(and(
      eq(setting.userId, userId),
      eq(setting.channel, channel),
      eq(setting.topic, key),
      defaultOn
        ? or(eq(setting.enabled, false), at === undefined ? undefined : gt(setting.updatedAt, at))
        : and(eq(setting.enabled, true), at === undefined ? undefined : lte(setting.updatedAt, at)),
    ));
    return defaultOn ? notExists(matches) : exists(matches);
  }
  return channel === "email" && topic !== "all"
    ? and(enabled("all"), enabled(topic))
    : enabled(topic);
}

// Shared-project team memo @mention channel check (default ON for both email and push).
// Email delivery also respects the account-wide email master switch.
export function mentionChannelEnabled(
  db: TaskDatabase,
  userId: string | SQLWrapper,
  channel: "email" | "push",
  at?: number | SQLWrapper,
) {
  const muted = db
    .select({ one: sql`1` })
    .from(mentionNotificationPreference)
    .where(
      and(
        eq(mentionNotificationPreference.userId, userId),
        eq(mentionNotificationPreference.channel, channel),
        or(
          eq(mentionNotificationPreference.enabled, false),
          at === undefined ? undefined : gt(mentionNotificationPreference.updatedAt, at),
        ),
      ),
    );
  const topicAllowed = notExists(muted);
  return channel === "email"
    ? and(channelEnabled(db, userId, "email", "all", at), topicAllowed)!
    : topicAllowed;
}

// Per-project opt-out check for email/push notifications (works for both owners and shared members).
// Tasks without a project or without a stored preference row remain enabled by default.
// Re-enabling a previously muted project channel never replays earlier occurrences.
export function projectChannelEnabled(
  db: TaskDatabase,
  userId: string | SQLWrapper,
  projectId: SQLWrapper,
  channel: "email" | "push",
  at?: number | SQLWrapper,
) {
  const col = channel === "email" ? projectMemberPreference.emailEnabled : projectMemberPreference.pushEnabled;
  const updatedCol = channel === "email" ? projectMemberPreference.emailUpdatedAt : projectMemberPreference.pushUpdatedAt;
  const muted = db
    .select({ one: sql`1` })
    .from(projectMemberPreference)
    .where(
      and(
        eq(projectMemberPreference.projectId, projectId),
        eq(projectMemberPreference.userId, userId),
        or(eq(col, false), at === undefined ? undefined : gt(updatedCol, at)),
      ),
    );
  return or(isNull(projectId), notExists(muted))!;
}

// Per-project Todo visibility check for owners (missing preference or unclassified task defaults to visible).
export function projectTodoVisible(
  db: TaskDatabase,
  userId: string | SQLWrapper,
  projectId: SQLWrapper,
) {
  const hidden = db
    .select({ one: sql`1` })
    .from(projectMemberPreference)
    .where(
      and(
        eq(projectMemberPreference.projectId, projectId),
        eq(projectMemberPreference.userId, userId),
        eq(projectMemberPreference.showInTodo, false),
      ),
    );
  return or(isNull(projectId), notExists(hidden))!;
}
