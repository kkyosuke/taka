import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type {
  BillingInvoicesResponse,
  BillingPortalFlow,
  BoardBillingSummary,
  StripeSubscriptionStatus,
} from "../../shared/billing.ts";
import {
  isPaidPlanId,
  previousPlanList,
  regularPlanList,
  type PaidPlanId,
  type PlanId,
} from "../../shared/plans.ts";
import { appPath } from "../../shared/routes.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { board } from "../db/schema/board.ts";
import { userRestriction } from "../db/schema/operations.ts";
import {
  boardBilling,
  boardPlan,
  stripeWebhookEvent,
} from "../db/schema/plan.ts";
import {
  boardPlanOverviewQuery,
  boardPlanWriteColumns,
  formatBoardPlanOverview,
  getBoardPlan,
} from "../plans/service.ts";
import type { Actor } from "../tasks/identity.ts";
import {
  bad,
  fields,
  forbidden,
  TaskError,
  type Input,
} from "../tasks/validation.ts";
import {
  activeStripeStatuses,
  effectivePlanForSubscription,
  isActiveStripeSubscription,
  isLegacyPriceId,
  isLegacyReleaseCouponId,
  planIdForPriceId,
  priceIdForPlan,
  resolveBillingConfig,
  type BillingEnv,
  type StripeBillingConfig,
} from "./config.ts";
import {
  cancelSubscription,
  createCheckoutSession,
  createPortalSession,
  createStripeCustomer,
  listCustomerSubscriptions,
  listStripeInvoices,
  parseStripeSubscription,
  retrieveDefaultPaymentMethod,
  retrieveSubscription,
  StripeApiError,
  updateStripeSubscription,
  verifyStripeWebhookSignature,
  type StripeSubscriptionObject,
} from "./stripe-client.ts";

export type { BoardBillingSummary };

type BillingHistory = Pick<typeof boardBilling.$inferSelect,
  "paidOffer" | "stripeSubscriptionId" | "subscriptionStatus">;

function countsAsPaid(status: StripeSubscriptionStatus | null) {
  return status !== null && status !== "incomplete" && status !== "incomplete_expired";
}

function hasPaid(row: BillingHistory | undefined) {
  // Rows created before this migration have no offer marker. Creating an
  // abandoned Checkout session (customer only) never consumes the offer.
  return Boolean(row?.paidOffer || (row?.stripeSubscriptionId && countsAsPaid(row.subscriptionStatus)));
}

// Only a verified Stripe subscription establishes the offer. Price IDs alone
// cannot distinguish a pre-existing 30% forever discount from the new offer.
function offerColumns(config: StripeBillingConfig, sub: StripeSubscriptionObject):
  Pick<typeof boardBilling.$inferInsert, "paidOffer" | "introEndsAt"> {
  if (!countsAsPaid(sub.status)) return sub.checkoutOffer === "regular" ? { paidOffer: "regular" } : {};
  const end = sub.discountEnds?.[config.releaseCouponId];
  const paidOffer = sub.checkoutOffer ?? (end ? "intro" : "continuing");
  return {
    paidOffer,
    introEndsAt: paidOffer === "intro" && end ? new Date(end) : null,
  };
}

function boardBillingSummaryQuery(db: TaskDatabase, boardId: string) {
  return db
    .select({
      paidOffer: boardBilling.paidOffer,
      introEndsAt: boardBilling.introEndsAt,
      stripeCustomerId: boardBilling.stripeCustomerId,
      stripeSubscriptionId: boardBilling.stripeSubscriptionId,
      stripePriceId: boardBilling.stripePriceId,
      subscriptionStatus: boardBilling.subscriptionStatus,
      currentPeriodEnd: boardBilling.currentPeriodEnd,
      cancelAtPeriodEnd: boardBilling.cancelAtPeriodEnd,
    })
    .from(boardBilling)
    .where(eq(boardBilling.boardId, boardId));
}

function formatBoardBillingSummary(
  row: Awaited<ReturnType<typeof boardBillingSummaryQuery>>[number] | undefined,
  env: BillingEnv,
  now = new Date(),
): BoardBillingSummary {
  const { mode, config } = resolveBillingConfig(env);
  const status = row?.subscriptionStatus ?? null;
  const managedByStripe = Boolean(row?.stripeSubscriptionId && isActiveStripeSubscription(status));
  const usesPreviousPricing = managedByStripe && !!config && isLegacyPriceId(config, row?.stripePriceId);
  const introEndsAt = managedByStripe && row?.paidOffer === "intro" ? row.introEndsAt : null;
  const offer = !managedByStripe
    ? (hasPaid(row) ? "regular" : "eligible")
    : usesPreviousPricing || !row?.paidOffer || row.paidOffer === "continuing"
      ? "continuing"
      : introEndsAt && introEndsAt > now ? "intro" : "regular";
  return {
    mode,
    status,
    offer,
    introEndsAt: introEndsAt?.toISOString() ?? null,
    currentPeriodEnd: row?.currentPeriodEnd
      ? row.currentPeriodEnd.toISOString()
      : null,
    cancelAtPeriodEnd: Boolean(row?.cancelAtPeriodEnd),
    hasCustomer: Boolean(row?.stripeCustomerId),
    managedByStripe,
    usesPreviousPricing,
  };
}

export async function getBoardBillingSummary(
  db: TaskDatabase,
  boardId: string,
  env: BillingEnv,
  now = new Date(),
): Promise<BoardBillingSummary> {
  const [row] = await boardBillingSummaryQuery(db, boardId);
  return formatBoardBillingSummary(row, env, now);
}

// Use the same prices on first render, refresh, sync and subscription updates.
export async function getBoardPlanAndBilling(db: TaskDatabase, boardId: string, env: BillingEnv, now = new Date()) {
  const { month, query: overviewQuery } = boardPlanOverviewQuery(db, boardId, now);
  const [[overviewRow], [billingRow]] = await db.batch([
    overviewQuery,
    boardBillingSummaryQuery(db, boardId),
  ]);
  const overview = formatBoardPlanOverview(overviewRow, month);
  const billing = formatBoardBillingSummary(billingRow, env, now);
  const plans = billing.usesPreviousPricing ? previousPlanList
    : billing.offer === "regular" ? regularPlanList : overview.plans;
  const { monthlyPriceYen, regularMonthlyPriceYen, discount } = plans.find(p => p.id === overview.plan.id)!;
  return {
    boardId,
    ...overview,
    plan: { ...overview.plan, monthlyPriceYen, regularMonthlyPriceYen, discount },
    plans,
    billing,
  };
}

function boardOwnerCheckQuery(db: TaskDatabase, actor: Actor & { userId: string }) {
  return db
    .select({ id: board.id })
    .from(board)
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(
      and(
        eq(board.id, actor.boardId),
        eq(board.ownerId, actor.userId),
        isNull(userRestriction.userId),
      ),
    );
}

async function verifyBoardOwner(db: TaskDatabase, actor: Actor) {
  if (!actor.userId) forbidden();
  const [owned] = await boardOwnerCheckQuery(db, { ...actor, userId: actor.userId });
  if (!owned) forbidden();
}

type BillingReturnTarget = "plan" | "account";

function parseReturnTarget(value: unknown): BillingReturnTarget {
  if (value === undefined) return "plan";
  if (value === "plan" || value === "account") return value;
  bad("戻り先の指定が不正です。");
}

function billingReturnUrls(origin: string, target: BillingReturnTarget) {
  const base = target === "account" ? `${origin}/account` : `${origin}${appPath}`;
  const hash = target === "account" ? "" : "#plan";
  return {
    successUrl: `${base}?billing=success${hash}`,
    cancelUrl: `${base}?billing=cancel${hash}`,
    returnUrl: `${base}?billing=portal${hash}`,
  };
}

export async function createBoardCheckout(
  db: TaskDatabase,
  actor: Actor,
  user: { email: string; name: string },
  input: Input,
  env: BillingEnv,
  origin: string,
  now = new Date(),
  fetchImpl: typeof fetch = fetch,
): Promise<{ url: string }> {
  if (!actor.userId) forbidden();
  fields(input, "planId", "boardId", "returnTo");
  if (input.boardId !== undefined && input.boardId !== actor.boardId) {
    forbidden();
  }
  if (!isPaidPlanId(input.planId)) {
    bad("有料プラン（Standard・Pro・Apex）を選択してください。");
  }
  const returnTarget = parseReturnTarget(input.returnTo);
  const resolved = resolveBillingConfig(env);
  if (resolved.mode !== "stripe") {
    throw new TaskError(
      resolved.mode === "unavailable" ? 503 : 400,
      resolved.mode === "unavailable"
        ? "有料プランのお申し込みは現在準備中です。"
        : "この環境では決済連携が無効です。",
    );
  }
  const [[owned], [initialExisting]] = await db.batch([
    boardOwnerCheckQuery(db, { ...actor, userId: actor.userId }),
    db
      .select({
        paidOffer: boardBilling.paidOffer,
        stripeCustomerId: boardBilling.stripeCustomerId,
        stripeSubscriptionId: boardBilling.stripeSubscriptionId,
        subscriptionStatus: boardBilling.subscriptionStatus,
      })
      .from(boardBilling)
      .where(eq(boardBilling.boardId, actor.boardId)),
  ]);
  if (!owned) forbidden();
  let existing = initialExisting;

  if (
    existing?.stripeSubscriptionId &&
    isActiveStripeSubscription(existing.subscriptionStatus)
  ) {
    throw new TaskError(
      409,
      "すでに有料プランをご契約中です。プラン変更や解約は「お支払い・解約を管理」から行ってください。",
    );
  }

  let customerId = existing?.stripeCustomerId ?? null;
  if (!customerId) {
    try {
      customerId = await createStripeCustomer(
        resolved.config,
        {
          email: user.email,
          name: user.name,
          boardId: actor.boardId,
          userId: actor.userId,
        },
        fetchImpl,
      );
    } catch (error) {
      if (error instanceof StripeApiError) {
        console.error(
          "Billing Stripe customer creation failed",
          error.status,
          error.code ?? "unknown",
        );
        throw new TaskError(502, "決済サービスの準備に失敗しました。しばらくしてからもう一度お試しください。");
      }
      throw error;
    }

    const [inserted] = await db
      .insert(boardBilling)
      .select(
        db
          .select({
            boardId: board.id,
            stripeCustomerId: sql<string | null>`${customerId}`.as(
              "stripe_customer_id",
            ),
            stripeSubscriptionId: sql<string | null>`NULL`.as(
              "stripe_subscription_id",
            ),
            stripePriceId: sql<string | null>`NULL`.as("stripe_price_id"),
            subscriptionStatus: sql<StripeSubscriptionStatus | null>`NULL`.as(
              "subscription_status",
            ),
            currentPeriodEnd: sql<Date | null>`NULL`.as("current_period_end"),
            cancelAtPeriodEnd: sql<boolean>`0`.as("cancel_at_period_end"),
            paidOffer: sql`NULL`.as("paid_offer"),
            introEndsAt: sql`NULL`.as("intro_ends_at"),
            introNoticeSentAt: sql`NULL`.as("intro_notice_sent_at"),
            introNoticeRetryAt: sql`NULL`.as("intro_notice_retry_at"),
            lastEventCreated: sql<number>`0`.as("last_event_created"),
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
      .onConflictDoNothing({ target: boardBilling.boardId })
      .returning({
        paidOffer: boardBilling.paidOffer,
        stripeCustomerId: boardBilling.stripeCustomerId,
        stripeSubscriptionId: boardBilling.stripeSubscriptionId,
        subscriptionStatus: boardBilling.subscriptionStatus,
      });
    let saved = inserted;
    if (!saved) {
      const [ownerOk] = await db
        .select({ id: board.id })
        .from(board)
        .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
        .where(
          and(
            eq(board.id, actor.boardId),
            eq(board.ownerId, actor.userId),
            isNull(userRestriction.userId),
          ),
        )
        .limit(1);
      if (!ownerOk) forbidden();
      const [filled] = await db
        .update(boardBilling)
        .set({ stripeCustomerId: customerId, updatedAt: now })
        .where(
          and(
            eq(boardBilling.boardId, actor.boardId),
            isNull(boardBilling.stripeCustomerId),
          ),
        )
        .returning({
          paidOffer: boardBilling.paidOffer,
          stripeCustomerId: boardBilling.stripeCustomerId,
          stripeSubscriptionId: boardBilling.stripeSubscriptionId,
          subscriptionStatus: boardBilling.subscriptionStatus,
        });
      saved =
        filled ??
        (
          await db
            .select({
              paidOffer: boardBilling.paidOffer,
              stripeCustomerId: boardBilling.stripeCustomerId,
              stripeSubscriptionId: boardBilling.stripeSubscriptionId,
              subscriptionStatus: boardBilling.subscriptionStatus,
            })
            .from(boardBilling)
            .where(eq(boardBilling.boardId, actor.boardId))
            .limit(1)
        )[0];
    }
    if (!saved?.stripeCustomerId) forbidden();
    const conflictRecovered = !inserted;
    customerId = saved.stripeCustomerId;
    if (conflictRecovered) {
      existing = saved;
      if (
        existing.stripeSubscriptionId &&
        isActiveStripeSubscription(existing.subscriptionStatus)
      ) {
        throw new TaskError(
          409,
          "すでに有料プランをご契約中です。プラン変更や解約は「お支払い・解約を管理」から行ってください。",
        );
      }
    }
  }

  const urls = billingReturnUrls(origin, returnTarget);
  try {
    // A completed Checkout can arrive at Stripe before its webhook arrives
    // here. Do not grant a second offer or silently charge more than shown.
    if (existing?.stripeCustomerId) {
      const history = await listCustomerSubscriptions(resolved.config, customerId, 20, fetchImpl);
      if (history.some(sub => isActiveStripeSubscription(sub.status)) ||
          (!hasPaid(existing) && history.some(sub => countsAsPaid(sub.status)))) {
        throw new TaskError(409, "契約履歴が更新されています。「最新の状態に同期」してからお申し込みください。");
      }
    }
    const url = await createCheckoutSession(
      resolved.config,
      {
        customerId,
        priceId: priceIdForPlan(resolved.config, input.planId),
        couponId: hasPaid(existing) ? null : resolved.config.releaseCouponId,
        successUrl: urls.successUrl,
        cancelUrl: urls.cancelUrl,
        boardId: actor.boardId,
        userId: actor.userId,
        planId: input.planId,
      },
      fetchImpl,
    );
    return { url };
  } catch (error) {
    if (error instanceof StripeApiError) {
      console.error(
        "Billing Stripe checkout creation failed",
        error.status,
        error.code ?? "unknown",
      );
      throw new TaskError(
        502,
        "お支払いページの作成に失敗しました。しばらくしてからもう一度お試しください。",
      );
    }
    throw error;
  }
}

function parsePortalFlow(value: unknown): BillingPortalFlow | undefined {
  if (value === undefined) return undefined;
  if (value === "payment_method_update") return value;
  bad("遷移先の指定が不正です。");
}

export async function createBoardPortal(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  env: BillingEnv,
  origin: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ url: string }> {
  if (!actor.userId) forbidden();
  fields(input, "boardId", "returnTo", "flow");
  if (input.boardId !== undefined && input.boardId !== actor.boardId) {
    forbidden();
  }
  const returnTarget = parseReturnTarget(input.returnTo);
  const flow = parsePortalFlow(input.flow);
  const resolved = resolveBillingConfig(env);
  if (resolved.mode !== "stripe") {
    throw new TaskError(
      resolved.mode === "unavailable" ? 503 : 400,
      resolved.mode === "unavailable"
        ? "有料プランのお申し込みは現在準備中です。"
        : "この環境では決済連携が無効です。",
    );
  }
  const [[owned], [existing]] = await db.batch([
    boardOwnerCheckQuery(db, { ...actor, userId: actor.userId }),
    db
      .select({ stripeCustomerId: boardBilling.stripeCustomerId })
      .from(boardBilling)
      .where(eq(boardBilling.boardId, actor.boardId)),
  ]);
  if (!owned) forbidden();

  if (!existing?.stripeCustomerId) {
    bad("ご契約情報が見つかりません。先に有料プランをお申し込みください。");
  }

  const urls = billingReturnUrls(origin, returnTarget);
  try {
    const url = await createPortalSession(
      resolved.config,
      {
        customerId: existing.stripeCustomerId,
        returnUrl: urls.returnUrl,
        flow,
      },
      fetchImpl,
    );
    return { url };
  } catch (error) {
    if (error instanceof StripeApiError) {
      console.error(
        "Billing Stripe portal creation failed",
        error.status,
        error.code ?? "unknown",
      );
      throw new TaskError(
        502,
        "契約管理ページの作成に失敗しました。しばらくしてからもう一度お試しください。",
      );
    }
    throw error;
  }
}

export async function updateBoardSubscription(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  env: BillingEnv,
  now = new Date(),
  fetchImpl: typeof fetch = fetch,
) {
  if (!actor.userId) forbidden();
  fields(input, "action", "planId", "boardId");
  if (input.boardId !== undefined && input.boardId !== actor.boardId) {
    forbidden();
  }
  const action = input.action;
  if (action !== "cancel" && action !== "resume" && action !== "change_plan") {
    bad("操作の指定が不正です。");
  }
  if (action === "change_plan" && !isPaidPlanId(input.planId)) {
    bad("変更先の有料プラン（Standard・Pro・Apex）を選択してください。");
  }
  if (action !== "change_plan" && input.planId !== undefined) {
    bad("この操作ではプランを指定できません。");
  }

  const resolved = resolveBillingConfig(env);
  if (resolved.mode !== "stripe") {
    throw new TaskError(
      resolved.mode === "unavailable" ? 503 : 400,
      resolved.mode === "unavailable"
        ? "有料プランのお申し込みは現在準備中です。"
        : "この環境では決済連携が無効です。",
    );
  }
  const [[owned], [existing]] = await db.batch([
    boardOwnerCheckQuery(db, { ...actor, userId: actor.userId }),
    db
      .select({
        stripeCustomerId: boardBilling.stripeCustomerId,
        stripeSubscriptionId: boardBilling.stripeSubscriptionId,
        subscriptionStatus: boardBilling.subscriptionStatus,
      })
      .from(boardBilling)
      .where(eq(boardBilling.boardId, actor.boardId)),
  ]);
  if (!owned) forbidden();

  if (
    !existing?.stripeCustomerId ||
    !existing.stripeSubscriptionId ||
    !isActiveStripeSubscription(existing.subscriptionStatus)
  ) {
    throw new TaskError(
      409,
      "有効な有料プランの契約が見つかりません。先に有料プランをお申し込みください。",
    );
  }

  if (action === "change_plan" && existing.subscriptionStatus === "past_due") {
    throw new TaskError(
      409,
      "お支払いの確認が必要なためプランを変更できません。先にお支払い方法をご確認ください。",
    );
  }

  let updatedSub: StripeSubscriptionObject;
  try {
    if (action === "cancel") {
      updatedSub = await updateStripeSubscription(
        resolved.config,
        existing.stripeSubscriptionId,
        { cancelAtPeriodEnd: true },
        fetchImpl,
      );
    } else if (action === "resume") {
      updatedSub = await updateStripeSubscription(
        resolved.config,
        existing.stripeSubscriptionId,
        { cancelAtPeriodEnd: false },
        fetchImpl,
      );
    } else {
      const targetPlanId = input.planId as PaidPlanId;
      const liveSub = await retrieveSubscription(
        resolved.config,
        existing.stripeSubscriptionId,
        fetchImpl,
      );
      if (liveSub.customer !== existing.stripeCustomerId) {
        throw new StripeApiError(502, "Stripe subscription customer mismatch");
      }
      if (!liveSub.itemId) {
        throw new StripeApiError(502, "Stripe subscription item missing");
      }
      const currentSubPlanId = planIdForPriceId(resolved.config, liveSub.priceId);
      if (!currentSubPlanId || !isActiveStripeSubscription(liveSub.status) || liveSub.status === "past_due") {
        throw new TaskError(409, "現在の契約を確認できません。契約状態を同期してください。");
      }
      if (currentSubPlanId === targetPlanId && !liveSub.cancelAtPeriodEnd) {
        updatedSub = liveSub;
      } else if (currentSubPlanId === targetPlanId) {
        updatedSub = await updateStripeSubscription(
          resolved.config,
          existing.stripeSubscriptionId,
          { cancelAtPeriodEnd: false },
          fetchImpl,
        );
      } else {
        const previous = isLegacyPriceId(resolved.config, liveSub.priceId)
          ? resolved.config.previousPricing
          : null;
        // Updating discounts replaces the existing set. Do not guess when
        // Stripe returns an unexpanded discount ID or an unknown source.
        if (previous && liveSub.hasUnresolvedDiscount) {
          throw new TaskError(409, "現在の割引を確認できません。契約状態を同期してください。");
        }
        const upgradeLegacyReleaseCoupon =
          liveSub.couponIds.length > 0 &&
          liveSub.couponIds.every((id) =>
            isLegacyReleaseCouponId(resolved.config, id),
          );
        const attachReleaseCoupon =
          previous && (liveSub.couponIds.length === 0 || upgradeLegacyReleaseCoupon)
            ? previous.couponId
            : undefined;
        updatedSub = await updateStripeSubscription(
          resolved.config,
          existing.stripeSubscriptionId,
          {
            itemId: liveSub.itemId,
            priceId: previous?.prices[targetPlanId] ?? priceIdForPlan(resolved.config, targetPlanId),
            planId: targetPlanId,
            couponId: attachReleaseCoupon,
            cancelAtPeriodEnd: false,
          },
          fetchImpl,
        );
      }
    }
    if (updatedSub.customer !== existing.stripeCustomerId) {
      throw new StripeApiError(502, "Stripe subscription customer mismatch");
    }
  } catch (error) {
    if (error instanceof StripeApiError) {
      console.error(
        "Billing Stripe subscription update failed",
        action,
        error.status,
        error.code ?? "unknown",
      );
      throw new TaskError(
        502,
        action === "cancel"
          ? "解約手続きを完了できませんでした。しばらくしてからもう一度お試しください。"
          : action === "resume"
            ? "解約予約の取り消しに失敗しました。しばらくしてからもう一度お試しください。"
            : "プランの変更に失敗しました。しばらくしてからもう一度お試しください。",
      );
    }
    throw error;
  }

  const currentPlan = await getBoardPlan(db, actor.boardId);
  const nextPlanId = effectivePlanForSubscription(
    resolved.config,
    updatedSub.status,
    updatedSub.priceId,
    currentPlan.id,
  );
  const planCols = boardPlanWriteColumns(nextPlanId);
  const periodEndDate =
    updatedSub.currentPeriodEndMs !== null
      ? new Date(updatedSub.currentPeriodEndMs)
      : null;

  // Keep last_event_created unchanged so Stripe's asynchronous confirmation webhook is never ignored.
  await db.batch([
    db
      .update(boardBilling)
      .set({
        stripePriceId: updatedSub.priceId,
        subscriptionStatus: updatedSub.status,
        currentPeriodEnd: periodEndDate,
        cancelAtPeriodEnd: updatedSub.cancelAtPeriodEnd,
        updatedAt: now,
      })
      .where(
        and(
          eq(boardBilling.boardId, actor.boardId),
          eq(boardBilling.stripeSubscriptionId, existing.stripeSubscriptionId),
        ),
      ),
    db
      .insert(boardPlan)
      .select(
        db
          .select({
            boardId: boardBilling.boardId,
            planId: sql<typeof planCols.planId>`${planCols.planId}`.as("plan_id"),
            tier: sql<typeof planCols.tier>`${planCols.tier}`.as("tier"),
            planTier: sql<typeof planCols.planTier>`${planCols.planTier}`.as("plan_tier"),
            planCode: sql<typeof planCols.planCode>`${planCols.planCode}`.as("plan_code"),
            updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
          })
          .from(boardBilling)
          .where(
            and(
              eq(boardBilling.boardId, actor.boardId),
              eq(boardBilling.stripeSubscriptionId, existing.stripeSubscriptionId),
            ),
          ),
      )
      .onConflictDoUpdate({
        target: boardPlan.boardId,
        set: {
          planId: planCols.planId,
          tier: planCols.tier,
          planTier: planCols.planTier,
          planCode: planCols.planCode,
          updatedAt: now,
        },
      }),
  ]);

  return getBoardPlanAndBilling(db, actor.boardId, env, now);
}

export async function getBoardBillingInvoices(
  db: TaskDatabase,
  actor: Actor,
  env: BillingEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<BillingInvoicesResponse> {
  if (!actor.userId) forbidden();
  const resolved = resolveBillingConfig(env);
  if (resolved.mode !== "stripe") {
    await verifyBoardOwner(db, actor);
    return {
      mode: resolved.mode,
      paymentMethod: null,
      invoices: [],
    };
  }

  const [[owned], [row]] = await db.batch([
    boardOwnerCheckQuery(db, { ...actor, userId: actor.userId }),
    db
      .select({
        stripeCustomerId: boardBilling.stripeCustomerId,
        stripeSubscriptionId: boardBilling.stripeSubscriptionId,
      })
      .from(boardBilling)
      .where(eq(boardBilling.boardId, actor.boardId)),
  ]);
  if (!owned) forbidden();

  if (!row?.stripeCustomerId) {
    return {
      mode: "stripe",
      paymentMethod: null,
      invoices: [],
    };
  }

  try {
    const [invoices, paymentMethod] = await Promise.all([
      listStripeInvoices(resolved.config, row.stripeCustomerId, 24, fetchImpl),
      retrieveDefaultPaymentMethod(
        resolved.config,
        row.stripeCustomerId,
        row.stripeSubscriptionId,
        fetchImpl,
      ),
    ]);
    return {
      mode: "stripe",
      paymentMethod,
      invoices,
    };
  } catch (error) {
    if (error instanceof StripeApiError) {
      console.error(
        "Billing Stripe invoices fetch failed",
        error.status,
        error.code ?? "unknown",
      );
      throw new TaskError(
        502,
        "請求履歴を取得できませんでした。しばらくしてからもう一度お試しください。",
      );
    }
    throw error;
  }
}

const subscriptionStatusRank: Readonly<Record<StripeSubscriptionStatus, number>> = {
  active: 6,
  trialing: 5,
  past_due: 4,
  paused: 3,
  unpaid: 2,
  incomplete: 1,
  canceled: 0,
  incomplete_expired: 0,
};

export function selectAuthoritativeSubscription(
  subs: readonly StripeSubscriptionObject[],
  currentSubId: string | null,
): StripeSubscriptionObject | null {
  if (subs.length === 0) return null;
  let best = subs[0];
  for (let i = 1; i < subs.length; i++) {
    const candidate = subs[i];
    const rankDiff =
      subscriptionStatusRank[candidate.status] -
      subscriptionStatusRank[best.status];
    if (rankDiff !== 0) {
      if (rankDiff > 0) best = candidate;
      continue;
    }
    const createdDiff = (candidate.createdSec ?? 0) - (best.createdSec ?? 0);
    if (createdDiff !== 0) {
      if (createdDiff > 0) best = candidate;
      continue;
    }
    const currentDiff =
      Number(candidate.id === currentSubId) - Number(best.id === currentSubId);
    if (currentDiff !== 0) {
      if (currentDiff > 0) best = candidate;
      continue;
    }
    if (candidate.id > best.id) best = candidate;
  }
  return best;
}

type ReconcileBillingRow = Readonly<{
  boardId: string;
  ownerWithdrawn: boolean;
  stripeCustomerId: string;
  stripeSubscriptionId: string | null;
  stripePriceId: string | null;
  subscriptionStatus: StripeSubscriptionStatus | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  lastEventCreated: number;
  updatedAt: Date;
}>;

async function reconcileBoardWithStripe(
  db: TaskDatabase,
  config: StripeBillingConfig,
  row: ReconcileBillingRow,
  now: Date,
  fetchImpl: typeof fetch,
): Promise<{
  changed: boolean;
  planId: PlanId;
  status: StripeSubscriptionStatus | null;
}> {
  let subs: StripeSubscriptionObject[];
  try {
    subs = await listCustomerSubscriptions(
      config,
      row.stripeCustomerId,
      20,
      fetchImpl,
    );
  } catch (error) {
    if (error instanceof StripeApiError && error.status === 404) {
      subs = [];
    } else {
      throw error;
    }
  }

  if (
    row.stripeSubscriptionId &&
    !subs.some((s) => s.id === row.stripeSubscriptionId)
  ) {
    try {
      const direct = await retrieveSubscription(
        config,
        row.stripeSubscriptionId,
        fetchImpl,
      );
      if (direct.customer === row.stripeCustomerId) {
        subs = [...subs, direct];
      }
    } catch (error) {
      if (!(error instanceof StripeApiError && error.status === 404)) {
        throw error;
      }
    }
  }

  const authoritative = selectAuthoritativeSubscription(
    subs,
    row.stripeSubscriptionId,
  );
  const currentPlan = await getBoardPlan(db, row.boardId);
  const rowUnchanged = and(
    eq(boardBilling.boardId, row.boardId),
    eq(boardBilling.stripeCustomerId, row.stripeCustomerId),
    eq(boardBilling.updatedAt, row.updatedAt),
    eq(boardBilling.lastEventCreated, row.lastEventCreated),
  );
  const conditionalBoardPlanUpsert = (planId: PlanId) => {
    const cols = boardPlanWriteColumns(planId);
    return db
      .insert(boardPlan)
      .select(
        db
          .select({
            boardId: boardBilling.boardId,
            planId: sql<typeof cols.planId>`${cols.planId}`.as("plan_id"),
            tier: sql<typeof cols.tier>`${cols.tier}`.as("tier"),
            planTier: sql<typeof cols.planTier>`${cols.planTier}`.as("plan_tier"),
            planCode: sql<typeof cols.planCode>`${cols.planCode}`.as("plan_code"),
            updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
          })
          .from(boardBilling)
          .where(and(eq(boardBilling.boardId, row.boardId), sql`changes() = 1`)),
      )
      .onConflictDoUpdate({
        target: boardPlan.boardId,
        set: { ...cols, updatedAt: now },
      });
  };

  if (!authoritative) {
    if (!row.stripeSubscriptionId) {
      // Customer never completed a subscription (e.g. abandoned Checkout); preserve current plan and advance updatedAt.
      await db
        .update(boardBilling)
        .set({ updatedAt: now })
        .where(rowUnchanged);
      return {
        changed: false,
        planId: currentPlan.id,
        status: row.subscriptionStatus,
      };
    }

    const changed =
      row.subscriptionStatus !== "canceled" ||
      Boolean(row.cancelAtPeriodEnd) ||
      currentPlan.id !== "free";
    const [[applied]] = await db.batch([
      db
        .update(boardBilling)
        .set({
          subscriptionStatus: "canceled",
          cancelAtPeriodEnd: false,
          updatedAt: now,
        })
        .where(rowUnchanged)
        .returning({ boardId: boardBilling.boardId }),
      conditionalBoardPlanUpsert("free"),
    ]);
    if (!applied) {
      return {
        changed: false,
        planId: currentPlan.id,
        status: row.subscriptionStatus,
      };
    }
    return { changed, planId: "free", status: "canceled" };
  }

  if (authoritative.customer !== row.stripeCustomerId) {
    throw new StripeApiError(502, "Stripe subscription customer mismatch");
  }

  let effectiveStatus = authoritative.status;
  let effectiveCancelAtPeriodEnd = authoritative.cancelAtPeriodEnd;
  if (row.ownerWithdrawn && isActiveStripeSubscription(effectiveStatus)) {
    const activeSubs = subs.filter(
      (s) =>
        s.customer === row.stripeCustomerId &&
        isActiveStripeSubscription(s.status),
    );
    for (const activeSub of activeSubs) {
      await cancelSubscription(config, activeSub.id, fetchImpl);
    }
    effectiveStatus = "canceled";
    effectiveCancelAtPeriodEnd = false;
  }

  const nextPlanId: PlanId = row.ownerWithdrawn
    ? "free"
    : effectivePlanForSubscription(
        config,
        effectiveStatus,
        authoritative.priceId,
        currentPlan.id,
      );
  const nextPeriodEndMs = authoritative.currentPeriodEndMs;
  const periodEndDate =
    nextPeriodEndMs !== null ? new Date(nextPeriodEndMs) : null;
  const prevPeriodEndMs = row.currentPeriodEnd
    ? row.currentPeriodEnd.getTime()
    : null;

  const changed =
    row.stripeSubscriptionId !== authoritative.id ||
    row.stripePriceId !== authoritative.priceId ||
    row.subscriptionStatus !== effectiveStatus ||
    prevPeriodEndMs !== nextPeriodEndMs ||
    Boolean(row.cancelAtPeriodEnd) !== effectiveCancelAtPeriodEnd ||
    currentPlan.id !== nextPlanId;

  // The newest attempt may be incomplete even though a past subscription
  // was paid and subsequently canceled.
  const offer = !countsAsPaid(authoritative.status) && subs.some(sub => countsAsPaid(sub.status))
    ? { paidOffer: "regular" as const, introEndsAt: null }
    : offerColumns(config, authoritative);
  if (!changed) {
    await db
      .update(boardBilling)
      .set({ ...offer, updatedAt: now })
      .where(rowUnchanged);
    return { changed: false, planId: nextPlanId, status: effectiveStatus };
  }

  // Keep last_event_created unchanged so subsequent Stripe webhooks continue applying cleanly.
  const [[applied]] = await db.batch([
    db
      .update(boardBilling)
      .set({
        ...offer,
        stripeSubscriptionId: authoritative.id,
        stripePriceId: authoritative.priceId,
        subscriptionStatus: effectiveStatus,
        currentPeriodEnd: periodEndDate,
        cancelAtPeriodEnd: effectiveCancelAtPeriodEnd,
        updatedAt: now,
      })
      .where(rowUnchanged)
      .returning({ boardId: boardBilling.boardId }),
    conditionalBoardPlanUpsert(nextPlanId),
  ]);
  if (!applied) {
    return {
      changed: false,
      planId: currentPlan.id,
      status: row.subscriptionStatus,
    };
  }

  return { changed: true, planId: nextPlanId, status: effectiveStatus };
}

export async function syncBoardBilling(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  env: BillingEnv,
  now = new Date(),
  fetchImpl: typeof fetch = fetch,
) {
  if (!actor.userId) forbidden();
  fields(input, "boardId");
  if (input.boardId !== undefined && input.boardId !== actor.boardId) {
    forbidden();
  }
  const resolved = resolveBillingConfig(env);
  if (resolved.mode !== "stripe") {
    throw new TaskError(
      resolved.mode === "unavailable" ? 503 : 400,
      resolved.mode === "unavailable"
        ? "有料プランのお申し込みは現在準備中です。"
        : "この環境では決済連携が無効です。",
    );
  }
  const [[owned], [row]] = await db.batch([
    boardOwnerCheckQuery(db, { ...actor, userId: actor.userId }),
    db
      .select({
        boardId: boardBilling.boardId,
        stripeCustomerId: boardBilling.stripeCustomerId,
        stripeSubscriptionId: boardBilling.stripeSubscriptionId,
        stripePriceId: boardBilling.stripePriceId,
        subscriptionStatus: boardBilling.subscriptionStatus,
        currentPeriodEnd: boardBilling.currentPeriodEnd,
        cancelAtPeriodEnd: boardBilling.cancelAtPeriodEnd,
        lastEventCreated: boardBilling.lastEventCreated,
        updatedAt: boardBilling.updatedAt,
      })
      .from(boardBilling)
      .where(eq(boardBilling.boardId, actor.boardId)),
  ]);
  if (!owned) forbidden();

  let synced = false;
  let changed = false;
  if (row?.stripeCustomerId) {
    try {
      const outcome = await reconcileBoardWithStripe(
        db,
        resolved.config,
        {
          boardId: row.boardId,
          ownerWithdrawn: false,
          stripeCustomerId: row.stripeCustomerId,
          stripeSubscriptionId: row.stripeSubscriptionId,
          stripePriceId: row.stripePriceId,
          subscriptionStatus: row.subscriptionStatus,
          currentPeriodEnd: row.currentPeriodEnd,
          cancelAtPeriodEnd: Boolean(row.cancelAtPeriodEnd),
          lastEventCreated: row.lastEventCreated,
          updatedAt: row.updatedAt,
        },
        now,
        fetchImpl,
      );
      synced = true;
      changed = outcome.changed;
    } catch (error) {
      if (error instanceof StripeApiError) {
        console.error(
          "Billing Stripe sync failed",
          error.status,
          error.code ?? "unknown",
        );
        throw new TaskError(
          502,
          "契約状態の同期に失敗しました。しばらくしてからもう一度お試しください。",
        );
      }
      throw error;
    }
  }

  return {
    ...(await getBoardPlanAndBilling(db, actor.boardId, env, now)),
    synced,
    changed,
  };
}

export type BillingReconcileCounts = Readonly<{
  checked: number;
  updated: number;
  failed: number;
  remaining: number;
}>;

const defaultReconcileStaleMs = 6 * 3600_000;
const defaultReconcileLimit = 20;

export async function reconcileBillingSubscriptions(
  db: TaskDatabase,
  env: BillingEnv,
  options: {
    limit?: number;
    staleAfterMs?: number;
    now?: Date;
  } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<BillingReconcileCounts> {
  const resolved = resolveBillingConfig(env);
  if (resolved.mode !== "stripe") {
    return { checked: 0, updated: 0, failed: 0, remaining: 0 };
  }

  const now = options.now ?? new Date();
  const safeLimit = Math.max(
    1,
    Math.min(50, Math.trunc(options.limit ?? defaultReconcileLimit)),
  );
  const staleAfterMs = Math.max(
    60_000,
    Math.trunc(options.staleAfterMs ?? defaultReconcileStaleMs),
  );
  const staleBefore = new Date(now.getTime() - staleAfterMs);
  const urgentStaleBefore = new Date(
    now.getTime() - Math.min(staleAfterMs, 5 * 60_000),
  );

  const urgentCondition = or(
    and(
      lte(boardBilling.updatedAt, urgentStaleBefore),
      or(
        and(
          inArray(boardBilling.subscriptionStatus, activeStripeStatuses),
          or(
            isNull(boardBilling.currentPeriodEnd),
            lte(boardBilling.currentPeriodEnd, now),
          ),
        ),
        inArray(boardBilling.subscriptionStatus, ["past_due", "incomplete"]),
      ),
    ),
    and(
      eq(userRestriction.kind, "withdrawn"),
      inArray(boardBilling.subscriptionStatus, activeStripeStatuses),
    ),
  );

  const eligibleCondition = and(
    isNotNull(boardBilling.stripeCustomerId),
    or(urgentCondition, lte(boardBilling.updatedAt, staleBefore)),
  );

  const [[countRow], rows] = await db.batch([
    db
      .select({ n: sql<number>`count(*)`.as("n") })
      .from(boardBilling)
      .innerJoin(board, eq(board.id, boardBilling.boardId))
      .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
      .where(eligibleCondition),
    db
      .select({
        boardId: boardBilling.boardId,
        restrictionKind: userRestriction.kind,
        stripeCustomerId: boardBilling.stripeCustomerId,
        stripeSubscriptionId: boardBilling.stripeSubscriptionId,
        stripePriceId: boardBilling.stripePriceId,
        subscriptionStatus: boardBilling.subscriptionStatus,
        currentPeriodEnd: boardBilling.currentPeriodEnd,
        cancelAtPeriodEnd: boardBilling.cancelAtPeriodEnd,
        lastEventCreated: boardBilling.lastEventCreated,
        updatedAt: boardBilling.updatedAt,
      })
      .from(boardBilling)
      .innerJoin(board, eq(board.id, boardBilling.boardId))
      .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
      .where(eligibleCondition)
      .orderBy(
        sql`CASE WHEN ${urgentCondition} THEN 0 ELSE 1 END`,
        asc(boardBilling.updatedAt),
      )
      .limit(safeLimit),
  ]);

  const totalEligible = Number(countRow?.n ?? 0);
  if (totalEligible === 0) {
    return { checked: 0, updated: 0, failed: 0, remaining: 0 };
  }

  let checked = 0;
  let updated = 0;
  let failed = 0;

  for (const row of rows) {
    if (!row.stripeCustomerId) continue;
    try {
      const outcome = await reconcileBoardWithStripe(
        db,
        resolved.config,
        {
          boardId: row.boardId,
          ownerWithdrawn: row.restrictionKind === "withdrawn",
          stripeCustomerId: row.stripeCustomerId,
          stripeSubscriptionId: row.stripeSubscriptionId,
          stripePriceId: row.stripePriceId,
          subscriptionStatus: row.subscriptionStatus,
          currentPeriodEnd: row.currentPeriodEnd,
          cancelAtPeriodEnd: Boolean(row.cancelAtPeriodEnd),
          lastEventCreated: row.lastEventCreated,
          updatedAt: row.updatedAt,
        },
        now,
        fetchImpl,
      );
      checked++;
      if (outcome.changed) updated++;
    } catch (error) {
      failed++;
      if (error instanceof StripeApiError) {
        console.error(
          "Billing reconcile failed",
          error.status,
          error.code ?? "unknown",
        );
      } else {
        console.error(
          "Billing reconcile failed",
          error instanceof Error ? error.name : "Unknown",
        );
      }
    }
  }

  return {
    checked,
    updated,
    failed,
    remaining: Math.max(0, totalEligible - checked),
  };
}

async function resolveBoardForSubscription(
  db: TaskDatabase,
  sub: StripeSubscriptionObject,
): Promise<{ boardId: string; ownerWithdrawn: boolean } | null> {
  // Prefer existing database binding by subscription ID or customer ID so metadata cannot cross boards.
  const [bySub] = await db
    .select({
      boardId: boardBilling.boardId,
      restrictionKind: userRestriction.kind,
    })
    .from(boardBilling)
    .innerJoin(board, eq(board.id, boardBilling.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(eq(boardBilling.stripeSubscriptionId, sub.id));
  if (bySub) {
    return {
      boardId: bySub.boardId,
      ownerWithdrawn: bySub.restrictionKind === "withdrawn",
    };
  }

  const [byCustomer] = await db
    .select({
      boardId: boardBilling.boardId,
      restrictionKind: userRestriction.kind,
    })
    .from(boardBilling)
    .innerJoin(board, eq(board.id, boardBilling.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(eq(boardBilling.stripeCustomerId, sub.customer));
  if (byCustomer) {
    return {
      boardId: byCustomer.boardId,
      ownerWithdrawn: byCustomer.restrictionKind === "withdrawn",
    };
  }

  if (sub.metadataBoardId) {
    const [byBoard] = await db
      .select({
        boardId: board.id,
        existingCustomer: boardBilling.stripeCustomerId,
        restrictionKind: userRestriction.kind,
      })
      .from(board)
      .leftJoin(boardBilling, eq(boardBilling.boardId, board.id))
      .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
      .where(eq(board.id, sub.metadataBoardId));
    if (
      byBoard &&
      (!byBoard.existingCustomer || byBoard.existingCustomer === sub.customer)
    ) {
      return {
        boardId: byBoard.boardId,
        ownerWithdrawn: byBoard.restrictionKind === "withdrawn",
      };
    }
  }
  return null;
}

export async function processStripeWebhook(
  db: TaskDatabase,
  rawBody: string,
  signatureHeader: string | null | undefined,
  env: BillingEnv,
  now = new Date(),
  fetchImpl: typeof fetch = fetch,
): Promise<{
  received: true;
  duplicate?: boolean;
  ignored?: boolean;
  boardId?: string;
  planId?: PlanId;
}> {
  const resolved = resolveBillingConfig(env);
  if (resolved.mode !== "stripe") {
    throw new TaskError(503, "決済連携が有効ではありません。");
  }
  if (
    !verifyStripeWebhookSignature(
      rawBody,
      signatureHeader,
      resolved.config.webhookSecret,
      now.getTime(),
    )
  ) {
    throw new TaskError(400, "署名の検証に失敗しました。");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    bad("イベント本文が不正です。");
  }
  if (!parsed || typeof parsed !== "object") bad("イベント本文が不正です。");
  const event = parsed as Record<string, unknown>;
  const eventId = typeof event.id === "string" && event.id ? event.id : null;
  const eventType =
    typeof event.type === "string" && event.type ? event.type : null;
  const eventCreated =
    typeof event.created === "number" &&
    Number.isSafeInteger(event.created) &&
    event.created >= 0
      ? event.created
      : Math.floor(now.getTime() / 1000);
  const dataObject =
    event.data &&
    typeof event.data === "object" &&
    (event.data as Record<string, unknown>).object &&
    typeof (event.data as Record<string, unknown>).object === "object"
      ? ((event.data as Record<string, unknown>).object as Record<string, unknown>)
      : null;

  if (!eventId || !eventType || !dataObject) {
    bad("イベント形式が不正です。");
  }

  const [seen] = await db
    .select({ eventId: stripeWebhookEvent.eventId })
    .from(stripeWebhookEvent)
    .where(eq(stripeWebhookEvent.eventId, eventId));
  if (seen) {
    return { received: true, duplicate: true };
  }

  const recordOnly = async () => {
    await db
      .insert(stripeWebhookEvent)
      .values({ eventId, eventType, receivedAt: now })
      .onConflictDoNothing();
    return { received: true as const, ignored: true };
  };

  let subscription: StripeSubscriptionObject | null = null;
  let refreshFromStripe = false;
  if (
    eventType === "customer.subscription.created" ||
    eventType === "customer.subscription.updated" ||
    eventType === "customer.subscription.deleted"
  ) {
    subscription = parseStripeSubscription(dataObject);
    refreshFromStripe = true;
  } else if (eventType === "checkout.session.completed") {
    if (dataObject.mode !== "subscription") return recordOnly();
    const subId =
      typeof dataObject.subscription === "string"
        ? dataObject.subscription
        : dataObject.subscription &&
            typeof dataObject.subscription === "object" &&
            typeof (dataObject.subscription as Record<string, unknown>).id === "string"
          ? ((dataObject.subscription as Record<string, unknown>).id as string)
          : null;
    if (!subId) return recordOnly();
    subscription = await retrieveSubscription(resolved.config, subId, fetchImpl);
    if (!subscription.metadataBoardId) {
      const meta =
        dataObject.metadata && typeof dataObject.metadata === "object"
          ? (dataObject.metadata as Record<string, unknown>)
          : null;
      const fallbackBoardId =
        (typeof dataObject.client_reference_id === "string" &&
          dataObject.client_reference_id) ||
        (meta && typeof meta.board_id === "string" && meta.board_id) ||
        null;
      if (fallbackBoardId) {
        subscription = { ...subscription, metadataBoardId: fallbackBoardId };
      }
    }
  } else if (
    eventType === "invoice.paid" ||
    eventType === "invoice.payment_failed"
  ) {
    const parent =
      dataObject.parent && typeof dataObject.parent === "object"
        ? (dataObject.parent as Record<string, unknown>)
        : null;
    const subDetails =
      parent?.subscription_details &&
      typeof parent.subscription_details === "object"
        ? (parent.subscription_details as Record<string, unknown>)
        : null;
    const subId =
      typeof dataObject.subscription === "string"
        ? dataObject.subscription
        : typeof subDetails?.subscription === "string"
          ? subDetails.subscription
          : null;
    if (!subId) return recordOnly();
    subscription = await retrieveSubscription(resolved.config, subId, fetchImpl);
  } else {
    return recordOnly();
  }

  if (!subscription) return recordOnly();

  const target = await resolveBoardForSubscription(db, subscription);
  if (!target) return recordOnly();

  const [priorBilling] = await db
    .select({
      stripeSubscriptionId: boardBilling.stripeSubscriptionId,
      subscriptionStatus: boardBilling.subscriptionStatus,
      lastEventCreated: boardBilling.lastEventCreated,
    })
    .from(boardBilling)
    .where(eq(boardBilling.boardId, target.boardId));

  // Ignore stale out-of-order Stripe webhook events while still recording eventId.
  if (priorBilling && eventCreated < priorBilling.lastEventCreated) {
    return recordOnly();
  }
  // Fetch live subscription state from Stripe so same-second or out-of-order event snapshots never roll back newer state.
  if (refreshFromStripe) {
    const eventSub = subscription;
    let liveSub: StripeSubscriptionObject;
    try {
      liveSub = await retrieveSubscription(
        resolved.config,
        eventSub.id,
        fetchImpl,
      );
    } catch (error) {
      if (error instanceof StripeApiError && error.status === 404) {
        liveSub =
          eventType === "customer.subscription.deleted"
            ? { ...eventSub, status: "canceled", cancelAtPeriodEnd: false }
            : eventSub;
      } else {
        throw error;
      }
    }
    if (liveSub.customer !== eventSub.customer) {
      throw new StripeApiError(502, "Stripe subscription customer mismatch");
    }
    subscription =
      !liveSub.metadataBoardId && eventSub.metadataBoardId
        ? { ...liveSub, metadataBoardId: eventSub.metadataBoardId }
        : liveSub;
  }
  // Ignore non-active events for a superseded subscription while a newer one is active.
  if (
    priorBilling?.stripeSubscriptionId &&
    priorBilling.stripeSubscriptionId !== subscription.id &&
    isActiveStripeSubscription(priorBilling.subscriptionStatus) &&
    !isActiveStripeSubscription(subscription.status)
  ) {
    return recordOnly();
  }

  let effectiveStatus = subscription.status;
  let effectiveCancelAtPeriodEnd = subscription.cancelAtPeriodEnd;
  if (target.ownerWithdrawn && isActiveStripeSubscription(effectiveStatus)) {
    await cancelSubscription(resolved.config, subscription.id, fetchImpl);
    effectiveStatus = "canceled";
    effectiveCancelAtPeriodEnd = false;
  }

  const currentPlan = await getBoardPlan(db, target.boardId);
  const nextPlanId: PlanId = target.ownerWithdrawn
    ? "free"
    : effectivePlanForSubscription(
        resolved.config,
        effectiveStatus,
        subscription.priceId,
        currentPlan.id,
      );
  const planCols = boardPlanWriteColumns(nextPlanId);
  const periodEndDate =
    subscription.currentPeriodEndMs !== null
      ? new Date(subscription.currentPeriodEndMs)
      : null;

  const isInitialIncomplete =
    effectiveStatus === "incomplete" || effectiveStatus === "incomplete_expired";
  const currentNotActive = or(
    isNull(boardBilling.subscriptionStatus),
    sql`${boardBilling.subscriptionStatus} NOT IN (${sql.join(activeStripeStatuses.map((s) => sql`${s}`), sql`, `)})`,
  );
  const notSuperseded = isActiveStripeSubscription(effectiveStatus)
    ? sql`1 = 1`
    : isInitialIncomplete
      ? currentNotActive
      : or(
          isNull(boardBilling.stripeSubscriptionId),
          eq(boardBilling.stripeSubscriptionId, subscription.id),
          currentNotActive,
        );
  const offer = offerColumns(resolved.config, subscription);

  const [[recorded]] = await db.batch([
    db
      .insert(stripeWebhookEvent)
      .values({ eventId, eventType, receivedAt: now })
      .onConflictDoNothing()
      .returning({ eventId: stripeWebhookEvent.eventId }),
    db
      .insert(boardBilling)
      .select(
        db
          .select({
            boardId: board.id,
            stripeCustomerId: sql<string | null>`${subscription.customer}`.as(
              "stripe_customer_id",
            ),
            stripeSubscriptionId: sql<string | null>`${subscription.id}`.as(
              "stripe_subscription_id",
            ),
            stripePriceId: sql<string | null>`${subscription.priceId}`.as(
              "stripe_price_id",
            ),
            subscriptionStatus: sql<StripeSubscriptionStatus | null>`${effectiveStatus}`.as(
              "subscription_status",
            ),
            currentPeriodEnd: sql<Date | null>`${periodEndDate ? periodEndDate.getTime() : null}`.as(
              "current_period_end",
            ),
            cancelAtPeriodEnd: sql<boolean>`${effectiveCancelAtPeriodEnd ? 1 : 0}`.as(
              "cancel_at_period_end",
            ),
            paidOffer: sql<typeof boardBilling.$inferInsert.paidOffer>`${offer.paidOffer ?? null}`.as(
              "paid_offer",
            ),
            introEndsAt: sql<Date | null>`${offer.introEndsAt ? offer.introEndsAt.getTime() : null}`.as(
              "intro_ends_at",
            ),
            introNoticeSentAt: sql<Date | null>`NULL`.as("intro_notice_sent_at"),
            introNoticeRetryAt: sql<Date | null>`NULL`.as("intro_notice_retry_at"),
            lastEventCreated: sql<number>`${eventCreated}`.as("last_event_created"),
            updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
          })
          .from(board)
          .where(and(eq(board.id, target.boardId), sql`changes() = 1`)),
      )
      .onConflictDoUpdate({
        target: boardBilling.boardId,
        set: {
          stripeCustomerId: subscription.customer,
          ...offer,
          stripeSubscriptionId: subscription.id,
          stripePriceId: subscription.priceId,
          subscriptionStatus: effectiveStatus,
          currentPeriodEnd: periodEndDate,
          cancelAtPeriodEnd: effectiveCancelAtPeriodEnd,
          lastEventCreated: eventCreated,
          updatedAt: now,
        },
        setWhere: and(sql`${boardBilling.lastEventCreated} <= ${eventCreated}`, notSuperseded),
      }),
    db
      .insert(boardPlan)
      .select(
        db
          .select({
            boardId: boardBilling.boardId,
            planId: sql<typeof planCols.planId>`${planCols.planId}`.as("plan_id"),
            tier: sql<typeof planCols.tier>`${planCols.tier}`.as("tier"),
            planTier: sql<typeof planCols.planTier>`${planCols.planTier}`.as("plan_tier"),
            planCode: sql<typeof planCols.planCode>`${planCols.planCode}`.as("plan_code"),
            updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
          })
          .from(boardBilling)
          .where(
            and(
              eq(boardBilling.boardId, target.boardId),
              eq(boardBilling.stripeSubscriptionId, subscription.id),
              lte(boardBilling.lastEventCreated, eventCreated),
              sql`changes() = 1`,
            ),
          ),
      )
      .onConflictDoUpdate({
        target: boardPlan.boardId,
        set: {
          planId: planCols.planId,
          tier: planCols.tier,
          planTier: planCols.planTier,
          planCode: planCols.planCode,
          updatedAt: now,
        },
      }),
  ]);
  if (!recorded) {
    return { received: true, duplicate: true };
  }

  return {
    received: true,
    boardId: target.boardId,
    planId: nextPlanId,
  };
}

export const MAX_STRIPE_WEBHOOK_BODY_BYTES = 1_048_576;

export async function readStripeWebhookRequest(
  request: Request,
  env: BillingEnv,
  maxBytes = MAX_STRIPE_WEBHOOK_BODY_BYTES,
): Promise<{ rawBody: string; signature: string }> {
  const resolved = resolveBillingConfig(env);
  if (resolved.mode !== "stripe") {
    throw new TaskError(503, "決済連携が有効ではありません。");
  }
  const signature = request.headers.get("stripe-signature");
  if (!signature || !signature.trim()) {
    throw new TaskError(400, "署名の検証に失敗しました。");
  }
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new TaskError(413, "リクエストが大きすぎます。");
  }
  if (!request.body) {
    return { rawBody: "", signature };
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let total = 0;
  let rawBody = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new TaskError(413, "リクエストが大きすぎます。");
      }
      rawBody += decoder.decode(value, { stream: true });
    }
    rawBody += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return { rawBody, signature };
}

// Cancels any active Stripe subscription owned by a withdrawing user and resets their board to Free.
export async function cancelBoardSubscriptionForUser(
  db: TaskDatabase,
  userId: string,
  env: BillingEnv,
  now = new Date(),
  fetchImpl: typeof fetch = fetch,
): Promise<{ canceled: boolean; subscriptionId: string | null }> {
  const [row] = await db
    .select({
      boardId: board.id,
      stripeSubscriptionId: boardBilling.stripeSubscriptionId,
      subscriptionStatus: boardBilling.subscriptionStatus,
    })
    .from(board)
    .leftJoin(boardBilling, eq(boardBilling.boardId, board.id))
    .where(eq(board.ownerId, userId));

  if (!row?.stripeSubscriptionId || row.subscriptionStatus === "canceled") {
    return { canceled: false, subscriptionId: null };
  }

  const resolved = resolveBillingConfig(env);
  if (resolved.mode === "unavailable") {
    throw new TaskError(
      503,
      "決済サービスとの連携設定を確認できないため解約を完了できませんでした。しばらくしてからもう一度お試しください。",
    );
  }
  if (resolved.mode === "stripe") {
    await cancelSubscription(
      resolved.config,
      row.stripeSubscriptionId,
      fetchImpl,
    );
  }

  await db.batch([
    db
      .update(boardBilling)
      .set({
        subscriptionStatus: "canceled",
        cancelAtPeriodEnd: false,
        updatedAt: now,
      })
      .where(eq(boardBilling.boardId, row.boardId)),
    db
      .insert(boardPlan)
      .values({
        boardId: row.boardId,
        ...boardPlanWriteColumns("free"),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: boardPlan.boardId,
        set: { ...boardPlanWriteColumns("free"), updatedAt: now },
      }),
  ]);

  return { canceled: true, subscriptionId: row.stripeSubscriptionId };
}
