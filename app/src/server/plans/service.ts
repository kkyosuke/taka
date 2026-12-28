import { and, eq, isNotNull, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import type { BoardUsage } from "../../shared/billing.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { board } from "../db/schema/board.ts";
import { liveSession } from "../db/schema/live.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { boardAiUsage, boardLiveUsage, boardPlan } from "../db/schema/plan.ts";
import type { Actor } from "../actor.ts";
import { bad, fields, forbidden, type Input } from "../tasks/validation.ts";
import {
  isPlanId,
  jstMonthBounds,
  planCatalog,
  planIds,
  planList,
  resolveBoardPlan,
  resolvePlanId,
  type BoardPlan,
  type PlanId,
  type PlanLimits,
} from "./policy.ts";

export type { BoardUsage };

export type BoardPlanOverview = Readonly<{
  plan: BoardPlan;
  usage: BoardUsage;
  updatedAt: string | null;
  plans: typeof planList;
}>;

function normalizeLegacyPlanTier(value: string | null | undefined): PlanId {
  switch (value) {
    case "apex":
      return "apex";
    case "premium":
      return "pro";
    case "pro":
      return "standard";
    default:
      return "free";
  }
}

export function planIdFromRow(
  row?: {
    planCode?: string | null;
    planTier?: string | null;
    tier?: string | null;
    planId?: string | null;
  } | null,
): PlanId {
  if (row?.planCode !== undefined && row.planCode !== null) {
    return resolvePlanId(row.planCode);
  }
  return normalizeLegacyPlanTier(row?.planTier ?? row?.tier ?? row?.planId);
}

// Preserves legacy CHECK constraints on `plan_id` (0054: free|pro),
// `tier` (0055: free|pro|premium), and `plan_tier` (0073: free|pro|premium|apex)
// while writing the canonical `plan_code` (0086: free|standard|pro|apex).
export function boardPlanWriteColumns(planId: PlanId): Readonly<{
  planId: "free" | "pro";
  tier: "free" | "pro" | "premium";
  planTier: "free" | "pro" | "premium" | "apex";
  planCode: PlanId;
}> {
  switch (planId) {
    case "free":
      return { planId: "free", tier: "free", planTier: "free", planCode: "free" };
    case "standard":
      return { planId: "pro", tier: "pro", planTier: "pro", planCode: "standard" };
    case "pro":
      return { planId: "pro", tier: "premium", planTier: "premium", planCode: "pro" };
    case "apex":
      return { planId: "pro", tier: "premium", planTier: "apex", planCode: "apex" };
  }
}

export function boardPlanTierSql(boardId: SQL | string) {
  return sql<string>`coalesce((SELECT coalesce(plan_code, CASE coalesce(plan_tier, tier, plan_id) WHEN 'apex' THEN 'apex' WHEN 'premium' THEN 'pro' WHEN 'pro' THEN 'standard' ELSE 'free' END) FROM board_plan WHERE board_id = ${boardId}), 'free')`;
}

// SQL expressions derived dynamically from planCatalog (SSOT) so atomic INSERT/UPDATE
// guards always evaluate against the board's live plan, including NULL (unlimited) tiers.
// Always bind scalar boardId (never an unqualified column reference) so correlated
// subqueries against tables that also have an `id` or `board_id` column cannot shadow it.
export function boardPlanLimitSql(
  boardId: string,
  field: keyof PlanLimits,
): SQL<number | null> {
  // Only static plan catalog literals are inlined; boardId stays bound to preserve D1's 100-param budget.
  const branches = sql.join(
    planIds
      .filter((id) => id !== "free")
      .map((id) => sql`WHEN ${id} THEN ${planCatalog[id].limits[field]}`),
    sql` `,
  ).inlineParams();
  const fallback = sql`${planCatalog.free.limits[field]}`.inlineParams();
  return sql<number | null>`CASE ${boardPlanTierSql(boardId)} ${branches} ELSE ${fallback} END`;
}

// Counts active or executed scheduled occurrences falling in the JST calendar month [startMs, endMs).
// Withdrawn unstarted occurrences (superseded by schedule edits or pause) do not consume quota.
export function monthlyScheduledTaskCountSql(
  boardId: string,
  startMs: number | SQL,
  endMs: number | SQL,
): SQL<number> {
  return sql<number>`(
    SELECT count(*)
    FROM task AS t
    WHERE t.board_id = ${boardId}
      AND t.schedule_id IS NOT NULL
      AND t.scheduled_at >= ${startMs}
      AND t.scheduled_at < ${endMs}
      AND (
        t.cancelled_at IS NOT NULL
        OR t.owner_completed_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = t.id)
        OR EXISTS (SELECT 1 FROM task_candidate c WHERE c.task_id = t.id)
      )
  )`;
}

// Matches active agent listing: excludes soft-deleted agents and shared-project proxy rows.
export function activeAgentCountSql(boardId: string): SQL<number> {
  return sql<number>`(
    SELECT count(*)
    FROM agent AS a
    WHERE a.board_id = ${boardId}
      AND a.disabled_at IS NULL
      AND a.source_agent_id IS NULL
  )`;
}

// Counts non-archived projects owned by `boardId` that have at least one shared member.
export function ownedSharedProjectsCountSql(boardId: string): SQL<number> {
  return sql<number>`(
    SELECT count(DISTINCT pm.project_id)
    FROM project_member AS pm
    INNER JOIN project AS p
      ON p.id = pm.project_id
     AND p.board_id = pm.board_id
    WHERE pm.board_id = ${boardId}
      AND p.archived_at IS NULL
  )`;
}

// Counts non-owner members in a specific project owned by `boardId`.
export function projectMembersCountSql(
  boardId: string,
  projectId: string,
): SQL<number> {
  return sql<number>`(
    SELECT count(*)
    FROM project_member AS pm
    WHERE pm.board_id = ${boardId}
      AND pm.project_id = ${projectId}
  )`;
}

// Atomic SQL guard ensuring adding a member to (boardId, projectId) stays within
// the owning board's live plan limits (both per-project members and owned shared projects).
export function projectSharingPlanGuardSql(
  boardId: string,
  projectId: string,
): SQL {
  const membersLimitSql = boardPlanLimitSql(boardId, "projectMembersLimit");
  const sharedProjectsLimitSql = boardPlanLimitSql(boardId, "sharedProjectsLimit");
  const membersCountSql = projectMembersCountSql(boardId, projectId);
  const sharedProjectsCountSql = ownedSharedProjectsCountSql(boardId);
  return sql`((${membersLimitSql} IS NULL OR ${membersCountSql} < ${membersLimitSql}) AND (${sharedProjectsLimitSql} IS NULL OR ${membersCountSql} > 0 OR ${sharedProjectsCountSql} < ${sharedProjectsLimitSql}))`;
}

// Pure read-side effective monthly Live Voice seconds used: subtracts expired unconsumed
// unsettled ticket reservations so GET views reflect freed quota immediately without writes.
export function effectiveMonthlyLiveSecondsSql(
  boardId: string,
  month: string,
  nowMs: number,
): SQL<number> {
  const safeNow = Math.max(0, Math.floor(nowMs));
  return sql<number>`max(0, coalesce((SELECT used_seconds FROM board_live_usage WHERE board_id = ${boardId} AND month = ${month}), 0) - coalesce((SELECT sum(ls.reserved_seconds) FROM live_session AS ls WHERE ls.board_id = ${boardId} AND ls.settled_at IS NULL AND ls.expires_at <= ${safeNow} AND ls.consumed_at IS NULL AND ls.usage_month = ${month} AND ls.reserved_seconds IS NOT NULL), 0))`;
}

export function boardPlanQuery(db: TaskDatabase, boardId: string) {
  return db
    .select({
      planId: boardPlan.planId,
      tier: boardPlan.tier,
      planTier: boardPlan.planTier,
      planCode: boardPlan.planCode,
    })
    .from(boardPlan)
    .where(eq(boardPlan.boardId, boardId));
}

export function boardPlanLiveUsageQuery(
  db: TaskDatabase,
  boardId: string,
  now = new Date(),
) {
  const { month } = jstMonthBounds(now);
  return db
    .select({
      planId: boardPlan.planId,
      tier: boardPlan.tier,
      planTier: boardPlan.planTier,
      planCode: boardPlan.planCode,
      monthlyLiveSeconds: effectiveMonthlyLiveSecondsSql(boardId, month, now.getTime()),
    })
    .from(board)
    .leftJoin(boardPlan, eq(boardPlan.boardId, board.id))
    .where(eq(board.id, boardId));
}

export function ownerPlanQuery(db: TaskDatabase, userId: string) {
  return db
    .select({
      planId: boardPlan.planId,
      tier: boardPlan.tier,
      planTier: boardPlan.planTier,
      planCode: boardPlan.planCode,
    })
    .from(board)
    .leftJoin(boardPlan, eq(boardPlan.boardId, board.id))
    .where(eq(board.ownerId, userId));
}

export async function getBoardPlan(
  db: TaskDatabase,
  boardId: string,
): Promise<BoardPlan> {
  const [row] = await boardPlanQuery(db, boardId);
  return resolveBoardPlan(planIdFromRow(row));
}

export function boardPlanOverviewQuery(
  db: TaskDatabase,
  boardId: string,
  now = new Date(),
) {
  const { month, startMs, endMs } = jstMonthBounds(now);
  const nowMs = now.getTime();
  return {
    month,
    query: db
      .select({
        planId: boardPlanTierSql(boardId),
        updatedAt: sql<number | null>`(SELECT updated_at FROM board_plan WHERE board_id = ${boardId})`,
        attachmentStorageBytes: sql<number>`(SELECT coalesce(sum(size), 0) FROM task_attachment WHERE board_id = ${boardId}) + (SELECT coalesce(sum(size), 0) FROM task_document WHERE board_id = ${boardId})`,
        monthlyAiCalls: sql<number>`coalesce((SELECT used_count FROM board_ai_usage WHERE board_id = ${boardId} AND month = ${month}), 0)`,
        monthlyLiveSeconds: effectiveMonthlyLiveSecondsSql(boardId, month, nowMs),
        monthlyScheduledTasks: monthlyScheduledTaskCountSql(boardId, startMs, endMs),
        activeAgents: activeAgentCountSql(boardId),
        sharedProjects: ownedSharedProjectsCountSql(boardId),
      })
      .from(board)
      .where(eq(board.id, boardId)),
  };
}

export function formatBoardPlanOverview(
  row: Awaited<ReturnType<typeof boardPlanOverviewQuery>["query"]>[number] | undefined,
  month: string,
): BoardPlanOverview {
  const planId: PlanId = row && isPlanId(row.planId) ? row.planId : "free";
  return {
    plan: resolveBoardPlan(planId),
    usage: {
      attachmentStorageBytes: Number(row?.attachmentStorageBytes ?? 0),
      monthlyAiCalls: Number(row?.monthlyAiCalls ?? 0),
      monthlyAiCallsMonth: month,
      monthlyLiveSeconds: Number(row?.monthlyLiveSeconds ?? 0),
      monthlyLiveSecondsMonth: month,
      monthlyScheduledTasks: Number(row?.monthlyScheduledTasks ?? 0),
      monthlyScheduledTasksMonth: month,
      activeAgents: Number(row?.activeAgents ?? 0),
      sharedProjects: Number(row?.sharedProjects ?? 0),
    },
    updatedAt:
      row?.updatedAt != null ? new Date(Number(row.updatedAt)).toISOString() : null,
    plans: planList,
  };
}

export async function boardPlanOverview(
  db: TaskDatabase,
  boardId: string,
  now = new Date(),
): Promise<BoardPlanOverview> {
  const { month, query } = boardPlanOverviewQuery(db, boardId, now);
  const [row] = await query;
  return formatBoardPlanOverview(row, month);
}

export async function updateBoardPlan(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  now = new Date(),
): Promise<BoardPlanOverview> {
  if (!actor.userId) forbidden();
  fields(input, "planId", "boardId");
  if (input.boardId !== undefined && input.boardId !== actor.boardId) forbidden();
  if (!isPlanId(input.planId)) bad("有効なプランを選択してください。");
  const planId = input.planId;
  const cols = boardPlanWriteColumns(planId);
  const [saved] = await db
    .insert(boardPlan)
    .select(
      db
        .select({
          boardId: board.id,
          planId: sql<"free" | "pro">`${cols.planId}`.as("plan_id"),
          tier: sql<"free" | "pro" | "premium">`${cols.tier}`.as("tier"),
          planTier: sql<"free" | "pro" | "premium" | "apex">`${cols.planTier}`.as("plan_tier"),
          planCode: sql<PlanId>`${cols.planCode}`.as("plan_code"),
          updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
        })
        .from(board)
        .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
        .where(
          and(
            eq(board.id, actor.boardId),
            eq(board.ownerId, actor.userId),
            isNull(userRestriction.userId),
          ),
        ),
    )
    .onConflictDoUpdate({
      target: boardPlan.boardId,
      set: {
        planId: cols.planId,
        tier: cols.tier,
        planTier: cols.planTier,
        planCode: cols.planCode,
        updatedAt: now,
      },
    })
    .returning({ planCode: boardPlan.planCode });
  if (!saved) forbidden();
  return boardPlanOverview(db, actor.boardId, now);
}

function validateAiCallCost(cost: number): number {
  if (!Number.isSafeInteger(cost) || cost < 1 || cost > 10) {
    throw new RangeError("Invalid AI call cost");
  }
  return cost;
}

// Atomically reserves `cost` monthly AI calls (default 1) against the board's live plan limit.
// Returns { ok: false } without modifying the counter when adding `cost` would exceed the limit.
export async function reserveAiCall(
  db: TaskDatabase,
  boardId: string,
  now = new Date(),
  planOverride?: BoardPlan,
  cost = 1,
): Promise<{ ok: boolean; month: string }> {
  const weight = validateAiCallCost(cost);
  const { month } = jstMonthBounds(now);
  if (planOverride && planOverride.monthlyAiCallsLimit === null) {
    return { ok: true, month };
  }
  const limitSql =
    planOverride !== undefined
      ? sql<number | null>`${planOverride.monthlyAiCallsLimit}`
      : boardPlanLimitSql(boardId, "monthlyAiCallsLimit");
  const [reserved] = await db
    .insert(boardAiUsage)
    .select(
      db
        .select({
          boardId: board.id,
          month: sql<string>`${month}`.as("month"),
          usedCount: sql<number>`${weight}`.as("used_count"),
          updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
        })
        .from(board)
        .where(
          and(
            eq(board.id, boardId),
            sql`(${limitSql} IS NULL OR ${weight} <= ${limitSql})`,
          ),
        ),
    )
    .onConflictDoUpdate({
      target: [boardAiUsage.boardId, boardAiUsage.month],
      set: {
        usedCount: sql`${boardAiUsage.usedCount} + ${weight}`,
        updatedAt: now,
      },
      setWhere: sql`(${limitSql} IS NULL OR ${boardAiUsage.usedCount} + ${weight} <= ${limitSql})`,
    })
    .returning({ usedCount: boardAiUsage.usedCount });
  return { ok: Boolean(reserved), month };
}

// Refunds previously reserved AI calls when the upstream model or session setup fails before answering.
export async function releaseAiCall(
  db: TaskDatabase,
  boardId: string,
  month: string,
  now = new Date(),
  cost = 1,
): Promise<void> {
  const weight = validateAiCallCost(cost);
  await db
    .update(boardAiUsage)
    .set({
      usedCount: sql`CASE WHEN ${boardAiUsage.usedCount} > ${weight} THEN ${boardAiUsage.usedCount} - ${weight} ELSE 0 END`,
      updatedAt: now,
    })
    .where(and(eq(boardAiUsage.boardId, boardId), eq(boardAiUsage.month, month)));
}

// Reclaims unsettled expired Live Voice tickets/leases for a board:
// - Unconsumed & expired tickets refund 100% of their reserved seconds atomically.
// - Consumed sessions whose lease expired without normal close settle at reserved_seconds.
export async function reclaimExpiredLiveSessions(
  db: TaskDatabase,
  boardId: string,
  nowMs = Date.now(),
): Promise<void> {
  const safeNow = Math.max(0, Math.floor(nowMs));
  const expired = await db
    .select({
      id: liveSession.id,
      usageMonth: liveSession.usageMonth,
      reservedSeconds: liveSession.reservedSeconds,
      consumedAt: liveSession.consumedAt,
    })
    .from(liveSession)
    .where(
      and(
        eq(liveSession.boardId, boardId),
        isNull(liveSession.settledAt),
        isNotNull(liveSession.reservedSeconds),
        or(
          and(isNull(liveSession.consumedAt), lte(liveSession.expiresAt, safeNow)),
          and(isNotNull(liveSession.consumedAt), lte(liveSession.leaseUntil, safeNow)),
        ),
      ),
    );

  if (!expired.length) return;
  const statements = [];
  for (const row of expired) {
    const reserved = row.reservedSeconds ?? 0;
    if (row.consumedAt === null) {
      statements.push(
        db
          .update(liveSession)
          .set({
            actualSeconds: 0,
            settledAt: safeNow,
            endedAt: sql`coalesce(${liveSession.endedAt}, ${liveSession.expiresAt})`,
          })
          .where(
            and(
              eq(liveSession.id, row.id),
              isNull(liveSession.settledAt),
              isNull(liveSession.consumedAt),
              lte(liveSession.expiresAt, safeNow),
            ),
          ),
      );
      if (reserved > 0 && row.usageMonth) {
        // SQLite changes() reflects the immediately preceding UPDATE in this batch.
        statements.push(
          db
            .update(boardLiveUsage)
            .set({
              usedSeconds: sql`CASE WHEN ${boardLiveUsage.usedSeconds} > ${reserved} THEN ${boardLiveUsage.usedSeconds} - ${reserved} ELSE 0 END`,
              updatedAt: new Date(safeNow),
            })
            .where(
              and(
                eq(boardLiveUsage.boardId, boardId),
                eq(boardLiveUsage.month, row.usageMonth),
                sql`changes() = 1`,
              ),
            ),
        );
      }
    } else {
      statements.push(
        db
          .update(liveSession)
          .set({
            actualSeconds: reserved,
            settledAt: safeNow,
            endedAt: sql`coalesce(${liveSession.endedAt}, ${liveSession.leaseUntil})`,
          })
          .where(
            and(
              eq(liveSession.id, row.id),
              isNull(liveSession.settledAt),
              isNotNull(liveSession.consumedAt),
              lte(liveSession.leaseUntil, safeNow),
            ),
          ),
      );
    }
  }
  await db.batch(statements as [typeof statements[0], ...typeof statements[0][]]);
}

export type ReserveLiveSecondsResult =
  | Readonly<{
      ok: true;
      month: string;
      reservedSeconds: number;
      monthlyLimitSec: number | null;
      remainingBeforeSec: number | null;
    }>
  | Readonly<{
      ok: false;
      month: string;
      monthlyLimitSec: number | null;
    }>;

// Atomically reserves up to min(liveSessionMaxSeconds, remainingMonthlySeconds) in `board_live_usage`.
export async function reserveLiveSeconds(
  db: TaskDatabase,
  boardId: string,
  now = new Date(),
  planOverride?: BoardPlan,
): Promise<ReserveLiveSecondsResult> {
  const safeNowMs = Math.max(0, Math.floor(now.getTime()));
  const { month } = jstMonthBounds(now);
  await reclaimExpiredLiveSessions(db, boardId, safeNowMs);

  for (let attempt = 0; attempt < 2; attempt++) {
    const activePlan = planOverride ?? (await getBoardPlan(db, boardId));
    const monthlyLimit = activePlan.monthlyLiveSecondsLimit;
    const sessionCap = activePlan.liveSessionMaxSeconds ?? 600;
    if (sessionCap <= 0) {
      return { ok: false, month, monthlyLimitSec: monthlyLimit };
    }

    const [current] = await db
      .select({ usedSeconds: boardLiveUsage.usedSeconds })
      .from(boardLiveUsage)
      .where(and(eq(boardLiveUsage.boardId, boardId), eq(boardLiveUsage.month, month)))
      .limit(1);
    const usedSeconds = Number(current?.usedSeconds ?? 0);
    const remaining =
      monthlyLimit === null ? null : Math.max(0, monthlyLimit - usedSeconds);
    const reserve =
      remaining === null ? sessionCap : Math.min(sessionCap, remaining);
    if (reserve <= 0) {
      return { ok: false, month, monthlyLimitSec: monthlyLimit };
    }

    const limitSql =
      planOverride !== undefined
        ? sql<number | null>`${planOverride.monthlyLiveSecondsLimit}`
        : boardPlanLimitSql(boardId, "monthlyLiveSecondsLimit");

    const [reserved] = await db
      .insert(boardLiveUsage)
      .select(
        db
          .select({
            boardId: board.id,
            month: sql<string>`${month}`.as("month"),
            usedSeconds: sql<number>`${reserve}`.as("used_seconds"),
            updatedAt: sql<Date>`${safeNowMs}`.as("updated_at"),
          })
          .from(board)
          .where(
            and(
              eq(board.id, boardId),
              sql`(${limitSql} IS NULL OR ${reserve} <= ${limitSql})`,
            ),
          ),
      )
      .onConflictDoUpdate({
        target: [boardLiveUsage.boardId, boardLiveUsage.month],
        set: {
          usedSeconds: sql`${boardLiveUsage.usedSeconds} + ${reserve}`,
          updatedAt: now,
        },
        setWhere: sql`(${limitSql} IS NULL OR ${boardLiveUsage.usedSeconds} + ${reserve} <= ${limitSql})`,
      })
      .returning({ usedSeconds: boardLiveUsage.usedSeconds });

    if (reserved) {
      const beforeUsed = Math.max(0, Number(reserved.usedSeconds) - reserve);
      return {
        ok: true,
        month,
        reservedSeconds: reserve,
        monthlyLimitSec: monthlyLimit,
        remainingBeforeSec:
          monthlyLimit === null ? null : Math.max(0, monthlyLimit - beforeUsed),
      };
    }
  }

  const finalPlan = planOverride ?? (await getBoardPlan(db, boardId));
  return {
    ok: false,
    month,
    monthlyLimitSec: finalPlan.monthlyLiveSecondsLimit,
  };
}

// Refunds reserved Live Voice seconds when ticket insertion fails before persistence.
export async function releaseLiveSeconds(
  db: TaskDatabase,
  boardId: string,
  month: string,
  seconds: number,
  now = new Date(),
): Promise<void> {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe <= 0) return;
  await db
    .update(boardLiveUsage)
    .set({
      usedSeconds: sql`CASE WHEN ${boardLiveUsage.usedSeconds} > ${safe} THEN ${boardLiveUsage.usedSeconds} - ${safe} ELSE 0 END`,
      updatedAt: now,
    })
    .where(and(eq(boardLiveUsage.boardId, boardId), eq(boardLiveUsage.month, month)));
}

// Atomically marks a Live Voice session ended & settled at `actualSeconds` (clamped to
// [0, reservedSeconds]) and refunds `reservedSeconds - actualSeconds` at most once.
export async function settleLiveSessionUsage(
  db: TaskDatabase,
  sessionId: string,
  nowMs = Date.now(),
  actualSeconds?: number,
): Promise<void> {
  const safeNow = Math.max(0, Math.floor(nowMs));
  const [row] = await db
    .select({
      boardId: liveSession.boardId,
      usageMonth: liveSession.usageMonth,
      reservedSeconds: liveSession.reservedSeconds,
      settledAt: liveSession.settledAt,
      endedAt: liveSession.endedAt,
    })
    .from(liveSession)
    .where(eq(liveSession.id, sessionId))
    .limit(1);

  if (!row) return;

  if (row.reservedSeconds === null || !row.usageMonth) {
    if (row.endedAt === null) {
      await db
        .update(liveSession)
        .set({ endedAt: safeNow })
        .where(and(eq(liveSession.id, sessionId), isNull(liveSession.endedAt)));
    }
    return;
  }

  if (row.settledAt !== null) {
    if (row.endedAt === null) {
      await db
        .update(liveSession)
        .set({ endedAt: safeNow })
        .where(and(eq(liveSession.id, sessionId), isNull(liveSession.endedAt)));
    }
    return;
  }

  const clampedActual =
    actualSeconds === undefined
      ? row.reservedSeconds
      : Math.min(row.reservedSeconds, Math.max(0, Math.floor(actualSeconds)));
  const refund = row.reservedSeconds - clampedActual;

  if (refund > 0) {
    await db.batch([
      db
        .update(liveSession)
        .set({
          endedAt: sql`coalesce(${liveSession.endedAt}, ${safeNow})`,
          actualSeconds: clampedActual,
          settledAt: safeNow,
        })
        .where(and(eq(liveSession.id, sessionId), isNull(liveSession.settledAt))),
      db
        .update(boardLiveUsage)
        .set({
          usedSeconds: sql`CASE WHEN ${boardLiveUsage.usedSeconds} > ${refund} THEN ${boardLiveUsage.usedSeconds} - ${refund} ELSE 0 END`,
          updatedAt: new Date(safeNow),
        })
        .where(
          and(
            eq(boardLiveUsage.boardId, row.boardId),
            eq(boardLiveUsage.month, row.usageMonth),
            sql`changes() = 1`,
          ),
        ),
    ]);
  } else {
    await db
      .update(liveSession)
      .set({
        endedAt: sql`coalesce(${liveSession.endedAt}, ${safeNow})`,
        actualSeconds: clampedActual,
        settledAt: safeNow,
      })
      .where(and(eq(liveSession.id, sessionId), isNull(liveSession.settledAt)));
  }
}
