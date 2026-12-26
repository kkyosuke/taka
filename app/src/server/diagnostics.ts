import type { PushFailureCode } from "./notifications/push.ts";
import { lte } from "drizzle-orm";
import type { TaskDatabase } from "./db/queries.ts";
import { diagnostic } from "./db/schema/telemetry.ts";

export const diagnosticLifetime = 14 * 86400000;
export function purgeDiagnostics(db: TaskDatabase, now = Date.now()) {
  return db.delete(diagnostic).where(lte(diagnostic.at, now - diagnosticLifetime));
}

type Stage = "request" | "access" | "board" | "gateway" | "decode" | "tool";
type Fault = "AI_NOT_CONFIGURED" | "AI_USER_RATE_LIMITED" | "AI_LIMIT_UNAVAILABLE" | "AI_PLAN_LIMIT" | "LIVE_PLAN_LIMIT" | "LIVE_SESSION_CONFLICT" | "BOARD_READ_FAILED" | "AI_DEADLINE_EXCEEDED"
  | "AI_UPSTREAM_429" | "AI_UPSTREAM_HTTP" | "AI_TRANSPORT" | "AI_INVALID_JSON"
  | "AI_RESPONSE_TOO_LARGE" | "AI_INCOMPLETE" | "AI_TOOL_REJECTED" | PushFailureCode;
export type Source = "auth" | "tasks" | "admin" | "mcp";

// Mutable only for the lifetime of one request. Never copy arbitrary strings into a row.
export class Diagnostic {
  started = Date.now();
  stage: Stage = "request";
  operation: Source | "tasks.ask" | "tasks.live" | "tasks.requests" | "tasks.board" | "tasks.push";
  reason?: Fault;
  upstream?: number;
  private since = this.started;
  private boardMs?: number;
  private gatewayMs?: number;
  constructor(source: Source) { this.operation = source; }
  enter(next: Stage, now = Date.now()) {
    const elapsed = Math.max(0, now - this.since);
    if (this.stage === "board") this.boardMs = elapsed;
    if (this.stage === "gateway") this.gatewayMs = elapsed;
    this.stage = next;
    this.since = now;
  }
  finish(status: number, env?: string, now = Date.now()) {
    const stage = this.stage;
    this.enter("request", now);
    const fallback = status === 409 ? "VERSION_CONFLICT" : status === 401 || status === 403 ?
      "ACCESS_DENIED" : status < 500 ? "REQUEST_REJECTED" :
      stage === "board" ? "BOARD_READ_FAILED" : "UNCLASSIFIED";
    return {
      at: now, stage, operation: this.operation, reason: this.reason ?? fallback,
      upstream: this.upstream, elapsed: Math.max(0, now - this.started),
      boardMs: this.boardMs, gatewayMs: this.gatewayMs,
      environment: env === "prd" || env === "dev" ? env : "local",
      release: process.env.TAKA_RELEASE || "local",
    };
  }
}
