import { Buffer } from "node:buffer";
import { eq } from "drizzle-orm";
import type { TaskDatabase } from "./db/queries.ts";
import { profileIcon } from "./db/schema/operations.ts";
import { jpegDimensions, prepareAttachment, readAttachmentBody } from "./attachments/content.ts";
import { agentIconRevisionPattern } from "../shared/agent-icons.ts";
import { TaskError } from "./tasks/validation.ts";

export const PROFILE_ICON_MAX_BYTES = 48 * 1024;
export const profileIconRevision = agentIconRevisionPattern;

export function profileIconRevisionQuery(db: TaskDatabase, userId: string) {
  return db.select({ revision: profileIcon.revision }).from(profileIcon)
    .where(eq(profileIcon.userId, userId)).limit(1);
}

export async function getProfileIconRevision(db: TaskDatabase, userId: string) {
  const [row] = await profileIconRevisionQuery(db, userId);
  return row?.revision ?? null;
}

export function profileIconQuery(db: TaskDatabase, userId: string) {
  return db.select().from(profileIcon).where(eq(profileIcon.userId, userId)).limit(1);
}

export function decodeProfileIcon(
  row: { revision: string; jpeg: string } | undefined,
  revision: string,
) {
  return row?.revision === revision ? Buffer.from(row.jpeg, "base64") : null;
}

export async function getProfileIcon(db: TaskDatabase, userId: string, revision: string) {
  const [row] = await profileIconQuery(db, userId);
  return decodeProfileIcon(row, revision);
}

export async function saveProfileIcon(db: TaskDatabase, userId: string, request: Request) {
  const bytes = await readAttachmentBody(request, PROFILE_ICON_MAX_BYTES, () => {
    throw new TaskError(413, "アイコン画像を小さくしてもう一度お試しください。");
  });
  let normalized: Buffer;
  try {
    const { width, height } = jpegDimensions(bytes);
    if (width !== 128 || height !== 128) throw Error("Icon dimensions");
    normalized = prepareAttachment(bytes, "image/jpeg");
  } catch {
    throw new TaskError(415, "JPEG または PNG の画像を選び直してください。");
  }
  if (normalized.length > PROFILE_ICON_MAX_BYTES)
    throw new TaskError(413, "アイコン画像を小さくしてもう一度お試しください。");
  const revision = crypto.randomUUID();
  const jpeg = normalized.toString("base64");
  await db.insert(profileIcon).values({ userId, revision, jpeg })
    .onConflictDoUpdate({ target: profileIcon.userId, set: { revision, jpeg } });
  return revision;
}

export async function removeProfileIcon(db: TaskDatabase, userId: string) {
  await db.delete(profileIcon).where(eq(profileIcon.userId, userId));
}
