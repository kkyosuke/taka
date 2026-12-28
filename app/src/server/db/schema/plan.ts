import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  stripeSubscriptionStatuses,
  type StripeSubscriptionStatus,
} from "../../../shared/billing.ts";
import { planIds } from "../../../shared/plans.ts";
import { board } from "./board.ts";

export { stripeSubscriptionStatuses, type StripeSubscriptionStatus };

// Boards without a row default to the free plan.
// `plan_id` preserves 0054's ('free', 'pro') CHECK, `tier` preserves 0055's
// ('free', 'pro', 'premium') CHECK, and `plan_tier` preserves 0073's
// ('free', 'pro', 'premium', 'apex') CHECK for additive zero-downtime rollout;
// `plan_code` (added in 0086) stores the canonical tier ('free' | 'standard' | 'pro' | 'apex')
// and falls back to normalized legacy `plan_tier` / `tier` / `plan_id` when NULL.
export const boardPlan = sqliteTable(
  "board_plan",
  {
    boardId: text("board_id")
      .primaryKey()
      .references(() => board.id),
    planId: text("plan_id", { enum: ["free", "pro"] }).notNull().default("free"),
    tier: text("tier", { enum: ["free", "pro", "premium"] }),
    planTier: text("plan_tier", { enum: ["free", "pro", "premium", "apex"] }),
    planCode: text("plan_code", { enum: planIds }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    check("board_plan_id", sql`${t.planId} IN ('free', 'pro')`),
    check("board_plan_tier", sql`${t.tier} IS NULL OR ${t.tier} IN ('free', 'pro', 'premium')`),
    check(
      "board_plan_canonical_tier",
      sql`${t.planTier} IS NULL OR ${t.planTier} IN ('free', 'pro', 'premium', 'apex')`,
    ),
    check(
      "board_plan_code",
      sql`${t.planCode} IS NULL OR ${t.planCode} IN ('free', 'standard', 'pro', 'apex')`,
    ),
  ],
);

// Per-board monthly companion AI call counter keyed by JST calendar month (YYYY-MM).
export const boardAiUsage = sqliteTable(
  "board_ai_usage",
  {
    boardId: text("board_id")
      .notNull()
      .references(() => board.id),
    month: text("month").notNull(),
    usedCount: integer("used_count").notNull().default(0),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.month] }),
    check(
      "board_ai_usage_month",
      sql`length(${t.month}) = 7 AND ${t.month} GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]' AND CAST(substr(${t.month}, 6, 2) AS INTEGER) BETWEEN 1 AND 12`,
    ),
    check(
      "board_ai_usage_count",
      sql`typeof(${t.usedCount}) = 'integer' AND ${t.usedCount} >= 0`,
    ),
  ],
);

// Per-board monthly Live Voice duration usage in seconds keyed by JST calendar month (YYYY-MM).
export const boardLiveUsage = sqliteTable(
  "board_live_usage",
  {
    boardId: text("board_id")
      .notNull()
      .references(() => board.id, { onDelete: "cascade" }),
    month: text("month").notNull(),
    usedSeconds: integer("used_seconds").notNull().default(0),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.month] }),
    check(
      "board_live_usage_month",
      sql`length(${t.month}) = 7 AND ${t.month} GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]' AND CAST(substr(${t.month}, 6, 2) AS INTEGER) BETWEEN 1 AND 12`,
    ),
    check(
      "board_live_usage_seconds",
      sql`typeof(${t.usedSeconds}) = 'integer' AND ${t.usedSeconds} >= 0`,
    ),
  ],
);

// Per-board Stripe customer and subscription state synced exclusively via verified webhooks and Checkout/Portal APIs.
export const boardBilling = sqliteTable(
  "board_billing",
  {
    boardId: text("board_id")
      .primaryKey()
      .references(() => board.id),
    stripeCustomerId: text("stripe_customer_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    stripePriceId: text("stripe_price_id"),
    subscriptionStatus: text("subscription_status", {
      enum: stripeSubscriptionStatuses,
    }),
    currentPeriodEnd: integer("current_period_end", { mode: "timestamp_ms" }),
    cancelAtPeriodEnd: integer("cancel_at_period_end", { mode: "boolean" })
      .notNull()
      .default(false),
    paidOffer: text("paid_offer", { enum: ["continuing", "intro", "regular"] }),
    introEndsAt: integer("intro_ends_at", { mode: "timestamp_ms" }),
    introNoticeSentAt: integer("intro_notice_sent_at", { mode: "timestamp_ms" }),
    introNoticeRetryAt: integer("intro_notice_retry_at", { mode: "timestamp_ms" }),
    lastEventCreated: integer("last_event_created").notNull().default(0),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("board_billing_intro_due_idx").on(t.introEndsAt)
      .where(sql`${t.paidOffer} = 'intro' AND ${t.introNoticeSentAt} IS NULL`),
    uniqueIndex("board_billing_customer_uidx")
      .on(t.stripeCustomerId)
      .where(sql`${t.stripeCustomerId} IS NOT NULL`),
    uniqueIndex("board_billing_subscription_uidx")
      .on(t.stripeSubscriptionId)
      .where(sql`${t.stripeSubscriptionId} IS NOT NULL`),
    check(
      "board_billing_status",
      sql`${t.subscriptionStatus} IS NULL OR ${t.subscriptionStatus} IN ('incomplete','incomplete_expired','trialing','active','past_due','canceled','unpaid','paused')`,
    ),
    check("board_billing_offer", sql`${t.paidOffer} IS NULL OR ${t.paidOffer} IN ('continuing','intro','regular')`),
    check("board_billing_cancel", sql`${t.cancelAtPeriodEnd} IN (0, 1)`),
    check(
      "board_billing_event_created",
      sql`typeof(${t.lastEventCreated}) = 'integer' AND ${t.lastEventCreated} >= 0`,
    ),
  ],
);

// Records processed Stripe webhook event IDs so duplicate deliveries are idempotent.
export const stripeWebhookEvent = sqliteTable("stripe_webhook_event", {
  eventId: text("event_id").primaryKey(),
  eventType: text("event_type").notNull(),
  receivedAt: integer("received_at", { mode: "timestamp_ms" }).notNull(),
});
