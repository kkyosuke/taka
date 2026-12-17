import { eq } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import {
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
