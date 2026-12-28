import { and, eq, exists, gt, isNull, lte, notExists, or, sql, type SQL } from "drizzle-orm";
import { SignJWT, importJWK } from "jose";
import type { TaskDatabase } from "../db/queries.ts";
import { pushSubscription as sub, schedulePush, userRestriction } from "../db/schema/operations.ts";
import { board } from "../db/schema/board.ts";
import { memberPushDelivery } from "../db/schema/sharing.ts";
import { task, taskEvent, taskState } from "../db/schema/task.ts";
import { snooze } from "../db/schema/snooze.ts";
import { accepted } from "../legal.ts";
import type { Actor } from "../tasks/identity.ts";
import { bad, fields, forbidden, value, TaskError, type Input } from "../tasks/validation.ts";
import { claimSchedulePush, pendingSchedulePush, pushTtlSeconds } from "./schedule-push.ts";
import { channelEnabled, projectChannelEnabled } from "./preferences.ts";
import { eventPush } from "../db/schema/event-push.ts";
import { mentionPushDelivery } from "../db/schema/memo.ts";
import { claimEventPush, pendingEventPush } from "./event-push.ts";
import { claimMemberPush, pendingMemberPush } from "./member-push.ts";
import { claimMentionPush, pendingMentionPush } from "./mention-push.ts";

export type PushFailureCode = "PUSH_ENDPOINT_UNSUPPORTED" | "PUSH_DEVICE_LIMIT" |
  "PUSH_DEVICE_IN_USE" | "PUSH_SAVE_UNAVAILABLE";

export class PushError extends TaskError {
  readonly code: PushFailureCode;
  constructor(status: number, message: string, code: PushFailureCode) {
    super(status, message);
    this.code = code;
  }
}

function hitsDeviceLimit(error: unknown) {
  // Drizzle and D1 wrap the SQLite abort, sometimes at different depths.
  for (let level = 0; level < 6 && error instanceof Error; level++, error = error.cause) {
    if (error.message.includes("push device limit")) return true;
  }
  return false;
}

async function keys(raw: string) {
  try {
    const jwk = JSON.parse(raw);
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.d) throw Error();
    const signer = await importJWK(jwk, "ES256");
    const publicKey = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x, "base64url"),
      Buffer.from(jwk.y, "base64url"),
    ]).toString("base64url");
    return { publicKey, signer };
  } catch {
    throw new TaskError(503, "端末通知の配信設定を確認してください。");
  }
}

function supportedEndpoint(url: URL) {
  // Chromium's non-stable channels can use a separate FCM send endpoint.
  if (url.hostname === "jmt17.google.com")
    return !url.search && /^\/fcm\/send\/[A-Za-z0-9_:-]+$/.test(url.pathname);
  return ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"].includes(
    url.hostname,
  ) && url.pathname.length >= 8;
}

function target(raw: unknown) {
  const url = URL.parse(value(raw, 2048));
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    !supportedEndpoint(url)
  )
    throw new PushError(400, "この通知サービスには対応していません。", "PUSH_ENDPOINT_UNSUPPORTED");
  return url;
}

export async function configurePush(
  db: TaskDatabase,
  actor: Actor,
  secret: string | undefined,
  input?: Input,
) {
  if (!actor.userId) forbidden();
  if (!input) return { publicKey: secret ? (await keys(secret)).publicKey : null };
  const endpoint = target(input.endpoint).href,
    userId = actor.userId;
  const own = and(eq(sub.endpoint, endpoint), eq(sub.userId, userId));
  if (input.check === true) {
    fields(input, "endpoint", "check");
    const [row] = await db.select({ id: sub.userId }).from(sub).where(own);
    return { enabled: !!row };
  }
  fields(input, "endpoint", "enabled");
  if (input.enabled === false) {
    await db.delete(sub).where(own);
    return { enabled: false };
  }
  if (input.enabled !== true || !secret) bad();
  try {
    await keys(secret);
    await db.insert(sub).values({ endpoint, userId, registeredAt: Date.now() }).onConflictDoNothing();
    const [row] = await db.select({ id: sub.userId }).from(sub).where(own);
    if (!row) throw new PushError(403, "この操作は許可されていません。", "PUSH_DEVICE_IN_USE");
  } catch (error) {
    if (error instanceof PushError) throw error;
    if (hitsDeviceLimit(error))
      throw new PushError(409, "通知は5台までです。ほかの端末の通知をオフにしてください。", "PUSH_DEVICE_LIMIT");
    throw new PushError(503, "TAKAの端末保存が一時的に利用できません。", "PUSH_SAVE_UNAVAILABLE");
  }
  return { enabled: true };
}

// No payload, task identifier, username or link leaves TAKA. Test sends use the
// same generic notice and never write a task or consume a queued question.
async function transmit(
  url: URL,
  credentials: Awaited<ReturnType<typeof keys>>,
  origin: string,
  send: typeof fetch,
  jwtCache?: Map<string, Promise<string>>,
) {
  const { signer, publicKey } = credentials;
  const signToken = () =>
    new SignJWT({ sub: origin })
      .setProtectedHeader({ alg: "ES256", typ: "JWT" })
      .setAudience(url.origin)
      .setExpirationTime("1h")
      .sign(signer);
  let tokenPromise = jwtCache?.get(url.origin);
  if (!tokenPromise) {
    tokenPromise = signToken();
    jwtCache?.set(url.origin, tokenPromise);
  }
  const token = await tokenPromise;
  try {
    // Workers rejects redirect:"error" with the current compatibility flags.
    // Never follow a redirect with this credential. All 3xx responses fail.
    const res = await send(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(4000),
      headers: { TTL: String(pushTtlSeconds), Authorization: `vapid t=${token}, k=${publicKey}` },
    });
    await res.body?.cancel().catch(() => {});
    return res.status;
  } catch {
    return 503; // Transport errors may include the secret endpoint. Never log them.
  }
}

export async function testPush(
  db: TaskDatabase,
  actor: Actor,
  secret: string | undefined,
  origin: string,
  input: Input,
  allow: (userId: string) => Promise<boolean>,
  send: typeof fetch = fetch,
) {
  if (!actor.userId) forbidden();
  fields(input, "endpoint");
  const url = target(input.endpoint);
  const own = and(eq(sub.endpoint, url.href), eq(sub.userId, actor.userId));
  const [row] = await db.select({ id: sub.userId }).from(sub).where(own);
  if (!row) return { enabled: false };
  if (!secret) bad();
  if (!(await allow(actor.userId)))
    throw new TaskError(429, "1分ほど待ってからもう一度お試しください。");
  const status = await transmit(url, await keys(secret), origin, send);
  if (status === 404 || status === 410) {
    await db.delete(sub).where(own);
    return { enabled: false };
  }
  if (status < 200 || status >= 300)
    throw new TaskError(502, "配信サービスが通知を受け付けませんでした。");
  return { enabled: true };
}

function retryAt(status: number, attempts: number, now: number) {
  return (status === 429 || status >= 500) && attempts < 2 ? now + 60_000 * 2 ** attempts : null;
}

type PushBatch = {
  db: TaskDatabase;
  now: number;
  credentials: () => ReturnType<typeof keys>;
  jwtCache: Map<string, Promise<string>>;
  origin: string;
  send: typeof fetch;
  counts: { sent: number; skipped: number; retry: number; failed: number };
};

export async function deliverPush(
  db: TaskDatabase,
  secret: string,
  origin: string,
  send = fetch,
  now = Date.now(),
) {
  const counts = { sent: 0, skipped: 0, retry: 0, failed: 0 };
  let key: ReturnType<typeof keys> | undefined;
  const batch: PushBatch = {
    db,
    now,
    credentials: () => key ??= keys(secret),
    jwtCache: new Map(),
    origin,
    send,
    counts,
  };
  // Each queue can make progress even if another fails.
  const results = await Promise.allSettled([
    deliverQuestions(batch),
    deliverNotices(batch, schedulePush, pendingSchedulePush, claimSchedulePush),
    deliverNotices(batch, eventPush, pendingEventPush, claimEventPush),
    deliverNotices(batch, memberPushDelivery, pendingMemberPush, claimMemberPush),
    deliverNotices(batch, mentionPushDelivery, pendingMentionPush, claimMentionPush),
  ]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
  return counts;
}

async function deliverQuestions({ db, now, credentials, jwtCache, origin, send, counts }: PushBatch) {
  // Read the current snooze before limiting the batch. A shortened or cancelled
  // snooze then takes effect on the next run without rewriting retry times.
  const jobs = await db
    .select({ job: sub })
    .from(sub)
    .leftJoin(snooze, eq(snooze.questionId, sub.eventId))
    .where(and(lte(sub.nextAt, now), or(isNull(snooze.until), lte(snooze.until, new Date(now)))))
    .orderBy(sub.nextAt)
    .limit(5);
  if (!jobs.length) return;
  const signingKeys = await credentials();
  for (const { job } of jobs) {
    if (!job.eventId) continue;
    const own = and(
      eq(sub.endpoint, job.endpoint),
      eq(sub.userId, job.userId),
      eq(sub.eventId, job.eventId),
    );
    const valid = db
      .select({ id: board.id })
      .from(board)
      .innerJoin(taskState, eq(taskState.boardId, board.id))
      .innerJoin(task, eq(task.id, taskState.taskId))
      .innerJoin(taskEvent, eq(taskEvent.id, taskState.latestEventId))
      .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
      .where(
        and(
          eq(board.ownerId, job.userId),
          isNull(userRestriction.userId),
          isNull(task.cancelledAt),
          eq(taskState.latestEventId, job.eventId),
          eq(taskState.status, "waiting_for_input"),
          eq(taskState.latestKind, "question"),
          channelEnabled(db, job.userId, "push", "question", taskEvent.occurredAt),
          projectChannelEnabled(db, job.userId, task.projectId, "push", taskEvent.occurredAt),
        ),
      );
    const notSnoozed = notExists(
      db
        .select({ id: snooze.questionId })
        .from(snooze)
        .where(and(eq(snooze.questionId, sub.eventId), gt(snooze.until, new Date(now)))),
    );
    const due = and(own, lte(sub.nextAt, now), notSnoozed);
    // Recheck the subscription and opt-in at claim time, including retries.
    const [claimed] = await accepted(db, { userId: job.userId })
      ? await db.update(sub)
          .set({ nextAt: null, attempts: sql`attempts+1` })
          .where(and(due, exists(valid)))
          .returning({ id: sub.userId })
      : [];
    if (!claimed) {
      const [skipped] = await db.update(sub).set({ nextAt: null }).where(due).returning({ id: sub.userId });
      if (skipped) counts.skipped++;
      continue;
    }
    const status = await transmit(target(job.endpoint), signingKeys, origin, send, jwtCache);
    if (status === 404 || status === 410) {
      await db.delete(sub).where(own);
      counts.skipped++;
    } else if (status >= 200 && status < 300) counts.sent++;
    else {
      const nextAt = retryAt(status, job.attempts, now);
      if (nextAt) {
        await db.update(sub).set({ nextAt }).where(own);
        counts.retry++;
      } else counts.failed++;
    }
  }
}

async function deliverNotices<T extends { job: { endpoint: string; attempts: number }; userId: string }>(
  { db, now, credentials, jwtCache, origin, send, counts }: PushBatch,
  queue: typeof schedulePush | typeof eventPush | typeof memberPushDelivery | typeof mentionPushDelivery,
  pending: (db: TaskDatabase, now: number) => Promise<T[]>,
  claim: (db: TaskDatabase, notice: T, now: number, onSkip?: () => void) => Promise<SQL | undefined>,
) {
  const notices = await pending(db, now);
  if (!notices.length) return;
  const signingKeys = await credentials();
  for (const notice of notices) {
    const { job, userId } = notice;
    let skipped = false;
    const claimed = await claim(db, notice, now, () => {
      skipped = true;
    });
    if (!claimed) {
      if (skipped) counts.skipped++;
      continue;
    }
    const status = await transmit(target(job.endpoint), signingKeys, origin, send, jwtCache);
    if (status === 404 || status === 410) {
      await db.delete(sub).where(and(eq(sub.endpoint, job.endpoint), eq(sub.userId, userId)));
      counts.skipped++;
    } else if (status >= 200 && status < 300) {
      counts.sent++;
    } else {
      const nextAt = retryAt(status, job.attempts, now);
      await db.update(queue).set({ nextAt, signalAt: null }).where(claimed);
      if (nextAt) counts.retry++;
      else counts.failed++;
    }
  }
}
