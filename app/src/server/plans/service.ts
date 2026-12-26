import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { board } from "../db/schema/board.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { boardAiUsage, boardPlan } from "../db/schema/plan.ts";
import type { Actor } from "../tasks/identity.ts";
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

export type BoardUsage = Readonly<{
  attachmentStorageBytes: number;
  monthlyAiCalls: number;
  monthlyAiCallsMonth: string;
  monthlyScheduledTasks: number;
  monthlyScheduledTasksMonth: string;
  activeAgents: number;
}>;

export type BoardPlanOverview = Readonly<{
  plan: BoardPlan;
  usage: BoardUsage;
  updatedAt: string | null;
  plans: typeof planList;
}>;

export function planIdFromRow(
  row?: {
    planTier?: string | null;
    tier?: string | null;
    planId?: string | null;
  } | null,
): PlanId {
  return resolvePlanId(row?.planTier ?? row?.tier ?? row?.planId);
}

// Preserves legacy CHECK constraints on `plan_id` (0054: free|pro) and
// `tier` (0055: free|pro|premium) while writing the canonical `plan_tier` (0073).
export function boardPlanWriteColumns(planId: PlanId): Readonly<{
  planId: "free" | "pro";
  tier: "free" | "pro" | "premium";
  planTier: PlanId;
}> {
  return {
    planId: planId === "free" ? "free" : "pro",
    tier: planId === "apex" ? "premium" : planId,
    planTier: planId,
  };
}

// SQL expressions derived dynamically from planCatalog (SSOT) so atomic INSERT/UPDATE
// guards always evaluate against the board's live plan, including NULL (unlimited) tiers.
// Always bind scalar boardId (never an unqualified column reference) so correlated
// subqueries against tables that also have an `id` or `board_id` column cannot shadow it.
export function boardPlanLimitSql(
  boardId: string,
  field: keyof PlanLimits,
): SQL<number | null> {
  const whens = planIds
    .filter((id) => id !== "free")
    .map((id) => sql`WHEN ${id} THEN ${planCatalog[id].limits[field]}`);
  const fallback = planCatalog.free.limits[field];
  return sql<number | null>`CASE coalesce((SELECT coalesce(plan_tier, tier, plan_id) FROM board_plan WHERE board_id = ${boardId}), 'free') ${sql.join(whens, sql` `)} ELSE ${fallback} END`;
}

// Counts scheduled child tasks created for occurrences falling in the JST calendar month [startMs, endMs).
export function monthlyScheduledTaskCountSql(
  boardId: string,
  startMs: number,
  endMs: number,
): SQL<number> {
  return sql<number>`(
    SELECT count(*)
    FROM task AS t
    WHERE t.board_id = ${boardId}
      AND t.schedule_id IS NOT NULL
      AND t.scheduled_at >= ${startMs}
      AND t.scheduled_at < ${endMs}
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

export function boardPlanQuery(db: TaskDatabase, boardId: string) {
  return db
    .select({
      planId: boardPlan.planId,
      tier: boardPlan.tier,
      planTier: boardPlan.planTier,
    })
    .from(boardPlan)
    .where(eq(boardPlan.boardId, boardId));
}

export function ownerPlanQuery(db: TaskDatabase, userId: string) {
  return db
    .select({
      planId: boardPlan.planId,
      tier: boardPlan.tier,
      planTier: boardPlan.planTier,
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

export async function boardPlanOverview(
  db: TaskDatabase,
  boardId: string,
  now = new Date(),
): Promise<BoardPlanOverview> {
  const { month, startMs, endMs } = jstMonthBounds(now);
  const [row] = await db
    .select({
      planId: sql<string>`coalesce((SELECT coalesce(plan_tier, tier, plan_id) FROM board_plan WHERE board_id = ${boardId}), 'free')`,
      updatedAt: sql<number | null>`(SELECT updated_at FROM board_plan WHERE board_id = ${boardId})`,
      attachmentStorageBytes: sql<number>`(SELECT coalesce(sum(size), 0) FROM task_attachment WHERE board_id = ${boardId})`,
      monthlyAiCalls: sql<number>`coalesce((SELECT used_count FROM board_ai_usage WHERE board_id = ${boardId} AND month = ${month}), 0)`,
      monthlyScheduledTasks: monthlyScheduledTaskCountSql(boardId, startMs, endMs),
      activeAgents: activeAgentCountSql(boardId),
    })
    .from(board)
    .where(eq(board.id, boardId));
  const planId: PlanId = row && isPlanId(row.planId) ? row.planId : "free";
  return {
    plan: resolveBoardPlan(planId),
    usage: {
      attachmentStorageBytes: Number(row?.attachmentStorageBytes ?? 0),
      monthlyAiCalls: Number(row?.monthlyAiCalls ?? 0),
      monthlyAiCallsMonth: month,
      monthlyScheduledTasks: Number(row?.monthlyScheduledTasks ?? 0),
      monthlyScheduledTasksMonth: month,
      activeAgents: Number(row?.activeAgents ?? 0),
    },
    updatedAt:
      row?.updatedAt != null ? new Date(Number(row.updatedAt)).toISOString() : null,
    plans: planList,
  };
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
          planTier: sql<PlanId>`${cols.planTier}`.as("plan_tier"),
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
        updatedAt: now,
      },
    })
    .returning({ planTier: boardPlan.planTier });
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
