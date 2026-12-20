import { and, eq, exists, gt, lte, ne, notExists, or, sql, type SQLWrapper } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import {
  notificationChannelPreference as setting,
  notificationChannelTopics,
  notificationPreference,
  notificationTopics,
} from "../db/schema/operations.ts";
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
const channelDefaults: Record<"email" | "push", Record<ChannelTopic, boolean>> = {
  email: { ...defaults, schedule_overdue: false },
  push: {
    question: true,
    completion: false,
    schedule_start: false,
    schedule_overdue: true,
    announcement: false,
  },
};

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
) {
  if (!actor.userId) forbidden();
  fields(input, "topic", "enabled");
  const topic = notificationTopics.find((t) => t === input.topic);
  const { enabled } = input;
  if (!topic || typeof enabled !== "boolean") bad();
  await db
    .insert(notificationPreference)
    .values({ userId: actor.userId, topic, enabled })
    .onConflictDoUpdate({
      target: [notificationPreference.userId, notificationPreference.topic],
      set: { enabled },
    });
  return { topic, enabled };
}

export async function channelPreferences(db: TaskDatabase, actor: Actor) {
  if (!actor.userId) forbidden();
  const [email, rows] = await Promise.all([
    preferences(db, actor),
    db.select().from(setting).where(eq(setting.userId, actor.userId)),
  ]);
  const result = {
    email: { ...channelDefaults.email, ...email },
    push: { ...channelDefaults.push },
  };
  for (const row of rows) result[row.channel][row.topic] = row.enabled;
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
  const topic = notificationChannelTopics.find((t) => t === input.topic);
  const { channel, enabled } = input;
  if (!topic || (channel !== "email" && channel !== "push") || typeof enabled !== "boolean")
    bad();
  if (channel === "email" && topic !== "schedule_overdue") {
    await setPreference(db, actor, { topic, enabled });
  } else {
    // An idempotent save must not restart the opt-in window and suppress
    // already queued reminders. Existing defaults apply since the beginning.
    const updatedAt = enabled === channelDefaults[channel][topic] ? 0 : now;
    await db.insert(setting)
      .values({ userId: actor.userId, channel, topic, enabled, updatedAt })
      .onConflictDoUpdate({
        target: [setting.userId, setting.channel, setting.topic],
        set: { enabled, updatedAt: now },
        setWhere: ne(setting.enabled, enabled),
      });
  }
  return { channel, topic, enabled };
}

// Check the current setting in the same statement that queues or claims a
// delivery. Enabling a channel later must never replay an earlier occurrence.
export function channelEnabled(
  db: TaskDatabase,
  userId: string | SQLWrapper,
  ...rule:
    | ["push", ChannelTopic, (number | SQLWrapper)?]
    | ["push" | "email", "schedule_overdue", (number | SQLWrapper)?]
) {
  const [channel, topic, at] = rule;
  const defaultOn = channelDefaults[channel][topic];
  const matches = db.select({ one: sql`1` }).from(setting).where(and(
    eq(setting.userId, userId),
    eq(setting.channel, channel),
    eq(setting.topic, topic),
    defaultOn
      ? or(eq(setting.enabled, false), at === undefined ? undefined : gt(setting.updatedAt, at))
      : and(eq(setting.enabled, true), at === undefined ? undefined : lte(setting.updatedAt, at)),
  ));
  return defaultOn ? notExists(matches) : exists(matches);
}
