import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { attachmentCleanup as queue, taskAttachment as files } from "../db/schema/attachment.ts";
import { TaskError } from "../tasks/validation.ts";

export interface AttachmentBucket {
  put(key: string, bytes: Uint8Array): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(key: string): Promise<void>;
}

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const retryMs = 15 * 60_000;
const abandonedMs = 24 * 60 * 60_000;
const unavailable = () =>
  new TaskError(503, "添付ファイルを確認できませんでした。時間をおいて再試行してください。");

export async function readObject(bucket: AttachmentBucket, key: string, size: number, checksum: string) {
  try {
    const object = await bucket.get(key);
    if (object) {
      const bytes = new Uint8Array(await object.arrayBuffer());
      if (bytes.length === size && digest(bytes) === checksum) return bytes;
    }
  } catch {
    // Storage diagnostics must not expose private keys or object contents.
  }
  throw unavailable();
}

// Never delete an object on an ambiguous database error. If the write committed,
// its reservation has already disappeared. Otherwise a later sweep can retry.
export async function stageObject(db: TaskDatabase, bucket: AttachmentBucket, bytes: Uint8Array) {
  const key = "attachments/" + randomUUID();
  const sha256 = digest(bytes);
  await db.insert(queue).values({ key, staged: true, dueAt: Date.now() + abandonedMs });
  try {
    await bucket.put(key, bytes);
    await readObject(bucket, key, bytes.length, sha256);
  } catch {
    throw unavailable();
  }
  return { key, sha256 };
}

export async function removeObject(db: TaskDatabase, bucket: AttachmentBucket, key: string) {
  await bucket.delete(key);
  await db.delete(queue).where(and(eq(queue.key, key), eq(queue.staged, false)));
}

// Limit the number of D1 and R2 subrequests. Fetch only one base64 payload per
// query so several 512 KiB objects cannot exceed D1's response limits.
export async function maintainAttachments(db: TaskDatabase, bucket: AttachmentBucket, now = Date.now()) {
  const counts = { migrated: 0, removed: 0, failed: 0 };
  const pending = db
    .select({ key: queue.key })
    .from(queue)
    .where(lte(queue.dueAt, now))
    .orderBy(asc(queue.dueAt))
    .limit(6);
  const garbage = await db
    .update(queue)
    .set({ staged: false, dueAt: now + retryMs })
    .where(inArray(queue.key, pending))
    .returning({ key: queue.key });
  if (garbage.length) {
    const deletedKeys: string[] = [];
    const results = await Promise.allSettled(
      garbage.map(async ({ key }) => {
        await bucket.delete(key);
        return key;
      }),
    );
    for (const result of results) {
      if (result.status === "fulfilled") deletedKeys.push(result.value);
      else counts.failed++;
    }
    if (deletedKeys.length) {
      try {
        await db.delete(queue).where(and(inArray(queue.key, deletedKeys), eq(queue.staged, false)));
        counts.removed += deletedKeys.length;
      } catch {
        counts.failed += deletedKeys.length;
      }
    }
  }
  const due = and(isNull(files.objectKey), lte(files.migrateAfter, now));
  const ids = await db
    .select({ id: files.id })
    .from(files)
    .where(due)
    .orderBy(asc(files.migrateAfter), asc(files.id))
    .limit(4);
  for (const { id } of ids) {
    // Claim with a short lease. A crash leaves the inline copy readable.
    const [row] = await db
      .update(files)
      .set({ migrateAfter: now + retryMs })
      .where(and(eq(files.id, id), due))
      .returning({ size: files.size, preview: files.preview });
    if (!row?.preview) continue;
    try {
      const bytes = Buffer.from(row.preview, "base64");
      if (bytes.length !== row.size || bytes.toString("base64") !== row.preview) throw unavailable();
      const { key, sha256 } = await stageObject(db, bucket, bytes);
      const saved = await db
        .update(files)
        .set({ objectKey: key, sha256, preview: null, migrateAfter: 0 })
        .where(and(eq(files.id, id), isNull(files.objectKey), eq(files.migrateAfter, now + retryMs)))
        .returning({ id: files.id });
      if (saved.length) counts.migrated++;
    } catch {
      counts.failed++;
    }
  }
  const [remaining] = await db
    .select({ count: sql<number>`count(*)` })
    .from(files)
    .where(isNull(files.objectKey));
  return { ...counts, remaining: remaining.count };
}
