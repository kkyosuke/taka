import { and, eq } from "drizzle-orm";
import type { TaskDatabase } from "./db/queries.ts";
import { hayateChatConsent } from "./db/schema/legal.ts";
import { hayateChatTerms } from "../lib/hayate-chat-terms.ts";
import { bad, conflict, TaskError } from "./tasks/validation.ts";

export class HayateChatConsentRequired extends TaskError {
  constructor() { super(403, "Geminiへの送信を許可してからお試しください。"); }
}

export async function hayateChatStatus(db: TaskDatabase, userId: string) {
  const version = hayateChatTerms.version;
  const [grant] = await db.select({ version: hayateChatConsent.version }).from(hayateChatConsent)
    .where(and(eq(hayateChatConsent.userId, userId), eq(hayateChatConsent.version, version)));
  return { version, enabled: Boolean(grant) };
}

export function validateHayateChatVersion(version: unknown) {
  if (!Number.isSafeInteger(version)) bad();
  if (version !== hayateChatTerms.version) conflict();
}

export async function setHayateChatConsent(db: TaskDatabase, userId: string, enabled: boolean, version: unknown) {
  // A stale window may always withdraw; it cannot approve a new scope.
  if (enabled) {
    validateHayateChatVersion(version);
    await db.insert(hayateChatConsent)
      .values({ userId, version: hayateChatTerms.version, acceptedAt: new Date() })
      .onConflictDoUpdate({
        target: hayateChatConsent.userId,
        set: { version: hayateChatTerms.version, acceptedAt: new Date() },
      });
  } else {
    await db.delete(hayateChatConsent).where(eq(hayateChatConsent.userId, userId));
  }
  return { version: hayateChatTerms.version, enabled };
}
