// Authenticated short-lived session tickets for bidirectional Gemini Live voice mode.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { catalog } from "../../ui/companions.ts";
import { checkAiUserLimit } from "../ai-limit.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { project } from "../db/schema/board.ts";
import { Diagnostic } from "../diagnostics.ts";
import type { BoardPlan } from "../plans/policy.ts";
import { releaseAiCall, reserveAiCall } from "../plans/service.ts";
import { githubSource } from "../tasks/github-reviews.ts";
import { linkedChatTools } from "../tasks/hayate-tools.ts";
import type { Actor } from "../tasks/identity.ts";
import { bad, fields, forbidden, missing, TaskError, value, type Input } from "../tasks/validation.ts";
import { liveGatewayAvailable, type LiveGatewayEnv } from "./gateway.ts";

export const liveWsPath = "/api/tasks/live";
export const LIVE_SESSION_TICKET_TTL_MS = 60_000;
export const LIVE_SESSION_MAX_DURATION_SEC = 180;
export const LIVE_SESSION_IDLE_TIMEOUT_SEC = 30;
export const LIVE_SCREENS = [
  "Todo",
  "タスク一覧",
  "タスク詳細",
  "依存関係",
  "定期タスク",
  "お知らせ",
  "作成",
  "設定",
] as const;

const ticketDomain = "taka-live-voice-ticket-v1\n";

export type LiveTicketPayload = Readonly<{
  sid: string;
  uid: string;
  bid: string;
  cid: string;
  vp: string;
  pid?: string;
  sc?: string;
  gh: boolean;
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
}>;

function signEncoded(encoded: string, secret: string): string {
  return createHmac("sha256", secret).update(ticketDomain).update(encoded).digest("base64url");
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
    typeof p.gh !== "boolean" ||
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
    ...(p.sc ? { sc: p.sc } : {}),
    gh: p.gh,
    exp: p.exp,
  });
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
  fields(input, "consent", "boardId", "companion", "projectId", "screen");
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
  if (input.projectId !== undefined) {
    projectId = value(input.projectId, 128);
    const [selected] = await db
      .select({ id: project.id })
      .from(project)
      .where(
        and(eq(project.id, projectId), eq(project.boardId, actor.boardId), isNull(project.archivedAt)),
      );
    if (!selected) missing();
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

  const quota = await reserveAiCall(db, actor.boardId, now, plan);
  if (!quota.ok) {
    trace.reason = "AI_PLAN_LIMIT";
    throw new TaskError(
      429,
      "今月の相棒 AI の利用上限に達しました。プラン画面からプランを変更すると上限を増やせます。",
    );
  }

  try {
    const gh = Boolean(await linkedChatTools(db, actor.userId, github));
    const sid = randomUUID();
    const ticket = signLiveTicket(
      {
        sid,
        uid: actor.userId,
        bid: actor.boardId,
        cid: companion.id,
        vp: companion.voice.preset,
        ...(projectId ? { pid: projectId } : {}),
        ...(screen ? { sc: screen } : {}),
        gh,
        exp: now.getTime() + LIVE_SESSION_TICKET_TTL_MS,
      },
      secret,
    );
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
      maxDurationSec: LIVE_SESSION_MAX_DURATION_SEC,
      idleTimeoutSec: LIVE_SESSION_IDLE_TIMEOUT_SEC,
    };
  } catch (error) {
    await releaseAiCall(db, actor.boardId, quota.month, now).catch(() => {});
    throw error;
  }
}
