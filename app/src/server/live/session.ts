// Authenticated short-lived session tickets for bidirectional Gemini Live voice mode.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { isProjectMemberRole, type ProjectMemberRole } from "../../shared/sharing.ts";
import { catalog } from "../../shared/companions.ts";
import { planList } from "../../shared/plans.ts";
import { boardScreenNames } from "../../shared/routes.ts";
import { checkAiUserLimit } from "../ai-limit.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { board, project } from "../db/schema/board.ts";
import { liveSession } from "../db/schema/live.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { Diagnostic } from "../diagnostics.ts";
import { type BoardPlan } from "../plans/policy.ts";
import {
  releaseLiveSeconds,
  reserveLiveSeconds,
  settleLiveSessionUsage,
} from "../plans/service.ts";
import { projectAccessExistsSql, resolveProjectAccess } from "../tasks/access.ts";
import { githubSource } from "../tasks/github-reviews.ts";
import { linkedChatTools } from "../tasks/hayate-tools.ts";
import type { Actor } from "../tasks/identity.ts";
import { bad, fields, forbidden, missing, TaskError, value, type Input } from "../tasks/validation.ts";
import { liveGatewayAvailable, type LiveGatewayEnv } from "./gateway.ts";

export const liveWsPath = "/api/tasks/live";
export const LIVE_WS_SUBPROTOCOL = "taka-live.v1";
export const LIVE_WS_TICKET_PREFIX = "taka-ticket.";
export const LIVE_SESSION_TICKET_TTL_MS = 20_000;
export const LIVE_SESSION_MAX_DURATION_SEC = Math.max(
  ...planList.map((plan) => plan.limits.liveSessionMaxSeconds ?? 0),
);
export const LIVE_SESSION_INITIAL_IDLE_TIMEOUT_SEC = 20;
export const LIVE_SESSION_IDLE_TIMEOUT_SEC = 30;
export const LIVE_SCREENS = boardScreenNames;

const ticketDomain = "taka-live-voice-ticket-v1\n";
const liveSessionConflictMessage =
  "すでに別の音声会話が接続中です。終了してからもう一度お試しください。";

export type LiveTicketPayload = Readonly<{
  sid: string;
  uid: string;
  bid: string;
  cid: string;
  vp: string;
  pid?: string;
  sbid?: string;
  srole?: ProjectMemberRole;
  workspace?: true;
  sc?: string;
  gh: boolean;
  dur: number;
  exp: number;
}>;

export type LiveSessionGrant = Readonly<{
  sessionId: string;
  ticket: string;
  wsPath: string;
  companion: {
    id: string;
    name: string;
    voicePreset: string;
    voiceLabel: string;
  };
  maxDurationSec: number;
  idleTimeoutSec: number;
  monthlyLimitSec: number | null;
  remainingSec: number | null;
}>;

export type ConsumeLiveSessionResult =
  | { ok: true }
  | { ok: false; reason: "invalid_ticket" | "restricted" | "conflict" | "project_unavailable" };

function signEncoded(encoded: string, secret: string): string {
  return createHmac("sha256", secret).update(ticketDomain).update(encoded).digest("base64url");
}

export function extractLiveTicket(request: Request): string | undefined {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return undefined;
  }
  // Never accept session tickets in URL query parameters (prevents proxy/browser log leakage).
  if (url.searchParams.has("ticket")) return undefined;

  const header = request.headers.get("sec-websocket-protocol");
  if (!header) return undefined;
  const tokens = header
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (tokens.length !== 2) return undefined;
  if (!tokens.includes(LIVE_WS_SUBPROTOCOL)) return undefined;
  const ticketEntry = tokens.find((token) => token.startsWith(LIVE_WS_TICKET_PREFIX));
  if (!ticketEntry) return undefined;
  const token = ticketEntry.slice(LIVE_WS_TICKET_PREFIX.length);
  return token || undefined;
}

export function signLiveTicket(payload: LiveTicketPayload, secret: string): string {
  if (!secret || secret.length < 16) {
    throw new Error("Live ticket signing secret is unavailable");
  }
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${signEncoded(encoded, secret)}`;
}

export function verifyLiveTicket(
  token: string | null | undefined,
  secret: string | undefined,
  now = Date.now(),
): LiveTicketPayload | undefined {
  if (!token || !secret || secret.length < 16 || token.length > 2048) return undefined;
  const parts = token.split(".");
  if (parts.length !== 2) return undefined;
  const [encoded, signature] = parts;
  if (!encoded || !signature) return undefined;

  const expected = signEncoded(encoded, secret);
  const actualBuf = Buffer.from(signature, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const p = parsed as Record<string, unknown>;

  if (
    typeof p.sid !== "string" || !p.sid || p.sid.length > 128 ||
    typeof p.uid !== "string" || !p.uid || p.uid.length > 128 ||
    typeof p.bid !== "string" || !p.bid || p.bid.length > 128 ||
    typeof p.cid !== "string" || !catalog.options.some((c) => c.id === p.cid) ||
    typeof p.vp !== "string" ||
    (p.workspace !== undefined && p.workspace !== true) ||
    typeof p.gh !== "boolean" ||
    typeof p.dur !== "number" || !Number.isSafeInteger(p.dur) || p.dur < 1 || p.dur > LIVE_SESSION_MAX_DURATION_SEC ||
    typeof p.exp !== "number" || !Number.isFinite(p.exp)
  ) {
    return undefined;
  }
  if (p.exp <= now || p.exp > now + LIVE_SESSION_TICKET_TTL_MS + 5_000) return undefined;

  const companion = catalog.resolve(p.cid);
  if (p.vp !== companion.voice.preset) return undefined;

  if (p.pid !== undefined && (typeof p.pid !== "string" || !p.pid || p.pid.length > 128)) {
    return undefined;
  }
  if (p.sbid !== undefined || p.srole !== undefined) {
    if (
      !p.pid ||
      typeof p.sbid !== "string" ||
      !p.sbid ||
      p.sbid.length > 128 ||
      p.sbid === p.bid ||
      !isProjectMemberRole(p.srole) ||
      p.gh !== false
    ) {
      return undefined;
    }
  }
  if (
    p.sc !== undefined &&
    (typeof p.sc !== "string" || !(LIVE_SCREENS as readonly string[]).includes(p.sc))
  ) {
    return undefined;
  }

  return Object.freeze({
    sid: p.sid,
    uid: p.uid,
    bid: p.bid,
    cid: companion.id,
    vp: companion.voice.preset,
    ...(p.pid ? { pid: p.pid } : {}),
    ...(p.sbid && p.srole ? { sbid: p.sbid as string, srole: p.srole as ProjectMemberRole } : {}),
    ...(p.sc ? { sc: p.sc } : {}),
    ...(p.workspace ? { workspace: true as const } : {}),
    gh: p.gh,
    dur: p.dur,
    exp: p.exp,
  });
}

// Single source of truth for whether a user currently holds an active Live Voice concurrency lease.
function activeLiveSessionExistsSql(userId: string, nowMs: number, excludeSessionId?: string) {
  return excludeSessionId
    ? sql`EXISTS (
        SELECT 1 FROM live_session AS active
        WHERE active.user_id = ${userId}
          AND active.id != ${excludeSessionId}
          AND active.consumed_at IS NOT NULL
          AND active.ended_at IS NULL
          AND active.lease_until > ${nowMs}
      )`
    : sql`EXISTS (
        SELECT 1 FROM live_session AS active
        WHERE active.user_id = ${userId}
          AND active.consumed_at IS NOT NULL
          AND active.ended_at IS NULL
          AND active.lease_until > ${nowMs}
      )`;
}

async function hasActiveLiveSession(
  db: TaskDatabase,
  userId: string,
  nowMs: number,
  excludeSessionId?: string,
): Promise<boolean> {
  const [active] = await db
    .select({ id: liveSession.id })
    .from(liveSession)
    .where(
      and(
        eq(liveSession.userId, userId),
        isNotNull(liveSession.consumedAt),
        isNull(liveSession.endedAt),
        gt(liveSession.leaseUntil, nowMs),
        ...(excludeSessionId ? [ne(liveSession.id, excludeSessionId)] : []),
      ),
    )
    .limit(1);
  return Boolean(active);
}

export async function consumeLiveSession(
  db: TaskDatabase,
  ticket: LiveTicketPayload,
  maxDurationMs: number,
  nowMs = Date.now(),
): Promise<ConsumeLiveSessionResult> {
  const safeNow = Math.max(0, Math.floor(nowMs));
  const leaseUntil = safeNow + Math.max(1, Math.floor(maxDurationMs));

  const [consumed] = await db
    .update(liveSession)
    .set({
      consumedAt: safeNow,
      leaseUntil,
    })
    .where(
      and(
        eq(liveSession.id, ticket.sid),
        eq(liveSession.userId, ticket.uid),
        eq(liveSession.boardId, ticket.bid),
        isNull(liveSession.consumedAt),
        isNull(liveSession.endedAt),
        gt(liveSession.expiresAt, safeNow),
        sql`EXISTS (SELECT 1 FROM board AS b WHERE b.id = ${ticket.bid} AND b.owner_id = ${ticket.uid})`,
        sql`NOT EXISTS (SELECT 1 FROM user_restriction AS r WHERE r.user_id = ${ticket.uid})`,
        sql`NOT ${activeLiveSessionExistsSql(ticket.uid, safeNow, ticket.sid)}`,
        ticket.pid
          ? and(
              eq(liveSession.projectId, ticket.pid),
              ticket.sbid
                ? projectAccessExistsSql(ticket.uid, ticket.sbid, ticket.pid, "read")
                : sql`EXISTS (
                    SELECT 1 FROM project AS p
                    WHERE p.id = ${ticket.pid}
                      AND p.board_id = ${ticket.bid}
                      AND p.archived_at IS NULL
                  )`,
            )
          : isNull(liveSession.projectId),
      ),
    )
    .returning({ id: liveSession.id });
  if (consumed) return { ok: true };

  const [restricted] = await db
    .select({ userId: userRestriction.userId })
    .from(userRestriction)
    .where(eq(userRestriction.userId, ticket.uid))
    .limit(1);
  if (restricted) {
    await settleLiveSessionUsage(db, ticket.sid, safeNow, 0).catch(() => {});
    return { ok: false, reason: "restricted" };
  }

  const [row] = await db
    .select({
      userId: liveSession.userId,
      boardId: liveSession.boardId,
      projectId: liveSession.projectId,
      expiresAt: liveSession.expiresAt,
      consumedAt: liveSession.consumedAt,
      endedAt: liveSession.endedAt,
    })
    .from(liveSession)
    .where(eq(liveSession.id, ticket.sid))
    .limit(1);

  if (
    row &&
    row.userId === ticket.uid &&
    row.boardId === ticket.bid &&
    (row.projectId ?? undefined) === ticket.pid &&
    row.consumedAt === null &&
    row.endedAt === null &&
    row.expiresAt > safeNow
  ) {
    if (await hasActiveLiveSession(db, ticket.uid, safeNow, ticket.sid)) {
      return { ok: false, reason: "conflict" };
    }
    if (ticket.pid) {
      if (ticket.sbid) {
        const access = await resolveProjectAccess(
          db,
          { userId: ticket.uid, boardId: ticket.bid },
          ticket.pid,
        );
        if (!access || access.boardId !== ticket.sbid) {
          await settleLiveSessionUsage(db, ticket.sid, safeNow, 0).catch(() => {});
          return { ok: false, reason: "project_unavailable" };
        }
      } else {
        const [selected] = await db
          .select({ id: project.id })
          .from(project)
          .where(
            and(eq(project.id, ticket.pid), eq(project.boardId, ticket.bid), isNull(project.archivedAt)),
          )
          .limit(1);
        if (!selected) {
          await settleLiveSessionUsage(db, ticket.sid, safeNow, 0).catch(() => {});
          return { ok: false, reason: "project_unavailable" };
        }
      }
    }
  }

  return { ok: false, reason: "invalid_ticket" };
}

export async function releaseLiveSession(
  db: TaskDatabase,
  sessionId: string,
  nowMs = Date.now(),
  options?: { actualSeconds?: number },
): Promise<void> {
  await settleLiveSessionUsage(db, sessionId, nowMs, options?.actualSeconds);
}

export async function createLiveSession(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  env: LiveGatewayEnv,
  secret: string | undefined,
  trace = new Diagnostic("tasks"),
  github = githubSource(),
  plan?: BoardPlan,
  now = new Date(),
): Promise<LiveSessionGrant> {
  if (!actor.userId || (input.boardId !== undefined && input.boardId !== actor.boardId)) {
    forbidden();
  }
  fields(input, "consent", "boardId", "companion", "projectId", "screen", "workspace");
  if (input.workspace !== undefined && input.workspace !== true) bad();
  if (input.consent !== true) bad();

  const screen = input.screen;
  if (
    screen !== undefined &&
    (typeof screen !== "string" || !(LIVE_SCREENS as readonly string[]).includes(screen))
  ) {
    bad();
  }

  // Always resolve the companion and voice preset server-side from the catalog.
  const companion = catalog.resolve(
    input.companion === undefined ? undefined : value(input.companion, 60),
  );

  if (!liveGatewayAvailable(env) || !secret || secret.length < 16) {
    trace.reason = "AI_NOT_CONFIGURED";
    throw new TaskError(503, "リアルタイム音声会話は現在利用できません。");
  }

  let projectId: string | undefined;
  let sharedProject: { boardId: string; role: ProjectMemberRole } | undefined;
  if (input.projectId !== undefined) {
    projectId = value(input.projectId, 128);
    const access = await resolveProjectAccess(db, actor, projectId);
    if (!access) missing();
    if (access.boardId !== actor.boardId) {
      if (!isProjectMemberRole(access.role)) forbidden();
      sharedProject = { boardId: access.boardId, role: access.role };
    }
  }

  const limit = await checkAiUserLimit(env, actor.userId);
  if (limit === "limited") {
    trace.reason = "AI_USER_RATE_LIMITED";
    throw new TaskError(
      429,
      "AI の利用回数が一時的な上限に達しました。1分ほど待ってからもう一度お試しください。",
    );
  }
  if (limit === "unavailable") {
    trace.reason = "AI_LIMIT_UNAVAILABLE";
    throw new TaskError(
      503,
      "現在 AI を利用できません。しばらくしてからもう一度お試しください。",
    );
  }

  const nowMs = now.getTime();
  if (await hasActiveLiveSession(db, actor.userId, nowMs)) {
    trace.reason = "LIVE_SESSION_CONFLICT";
    throw new TaskError(409, liveSessionConflictMessage);
  }

  const quota = await reserveLiveSeconds(db, actor.boardId, now, plan);
  if (!quota.ok) {
    trace.reason = "LIVE_PLAN_LIMIT";
    throw new TaskError(
      429,
      "今月のリアルタイム音声会話の利用上限に達しました。プラン画面からプランを変更すると利用時間を増やせます。",
    );
  }

  try {
    const gh = sharedProject ? false : Boolean(await linkedChatTools(db, actor.userId, github));
    const sid = randomUUID();
    const expiresAt = nowMs + LIVE_SESSION_TICKET_TTL_MS;
    const sessionMaxSec = Math.min(LIVE_SESSION_MAX_DURATION_SEC, quota.reservedSeconds);
    const ticket = signLiveTicket(
      {
        sid,
        uid: actor.userId,
        bid: actor.boardId,
        cid: companion.id,
        vp: companion.voice.preset,
        ...(projectId ? { pid: projectId } : {}),
        ...(sharedProject ? { sbid: sharedProject.boardId, srole: sharedProject.role } : {}),
        ...(input.workspace ? { workspace: true as const } : {}),
        ...(screen ? { sc: screen } : {}),
        gh,
        dur: sessionMaxSec,
        exp: expiresAt,
      },
      secret,
    );

    const [inserted] = await db
      .insert(liveSession)
      .select(
        db
          .select({
            id: sql<string>`${sid}`.as("id"),
            userId: sql<string>`${actor.userId}`.as("user_id"),
            boardId: board.id,
            projectId: sql<string | null>`${projectId ?? null}`.as("project_id"),
            expiresAt: sql<number>`${expiresAt}`.as("expires_at"),
            consumedAt: sql<number | null>`NULL`.as("consumed_at"),
            leaseUntil: sql<number | null>`NULL`.as("lease_until"),
            endedAt: sql<number | null>`NULL`.as("ended_at"),
            createdAt: sql<number>`${nowMs}`.as("created_at"),
            usageMonth: sql<string>`${quota.month}`.as("usage_month"),
            reservedSeconds: sql<number>`${quota.reservedSeconds}`.as("reserved_seconds"),
            actualSeconds: sql<number | null>`NULL`.as("actual_seconds"),
            settledAt: sql<number | null>`NULL`.as("settled_at"),
          })
          .from(board)
          .where(
            and(
              eq(board.id, actor.boardId),
              eq(board.ownerId, actor.userId),
              sql`NOT EXISTS (SELECT 1 FROM user_restriction AS r WHERE r.user_id = ${actor.userId})`,
              sql`NOT ${activeLiveSessionExistsSql(actor.userId, nowMs)}`,
            ),
          ),
      )
      .returning({ id: liveSession.id });
    if (!inserted) {
      if (await hasActiveLiveSession(db, actor.userId, nowMs)) {
        trace.reason = "LIVE_SESSION_CONFLICT";
        throw new TaskError(409, liveSessionConflictMessage);
      }
      forbidden();
    }

    return {
      sessionId: sid,
      ticket,
      wsPath: liveWsPath,
      companion: {
        id: companion.id,
        name: companion.name,
        voicePreset: companion.voice.preset,
        voiceLabel: companion.voice.label,
      },
      maxDurationSec: sessionMaxSec,
      idleTimeoutSec: LIVE_SESSION_IDLE_TIMEOUT_SEC,
      monthlyLimitSec: quota.monthlyLimitSec,
      remainingSec: quota.remainingBeforeSec,
    };
  } catch (error) {
    await releaseLiveSeconds(db, actor.boardId, quota.month, quota.reservedSeconds, now).catch(() => {});
    throw error;
  }
}
