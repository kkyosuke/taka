import { and, asc, eq, exists, gt, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { formatBillingDate } from "../../shared/billing.ts";
import { formatPlanPriceYen, introNoticeDays, planCatalog } from "../../shared/plans.ts";
import { appPath } from "../../shared/routes.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { user } from "../db/schema/auth.ts";
import { board } from "../db/schema/board.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { boardBilling as billing } from "../db/schema/plan.ts";
import type { Mail } from "../notifications/delivery.ts";
import { activeStripeStatuses, planIdForPriceId, resolveBillingConfig, type BillingEnv } from "./config.ts";

// Billing mail is a transactional notice. Never send it to project members
// or to the address stored on a payment method.
export async function deliverIntroNotices(
  db: TaskDatabase,
  env: BillingEnv,
  options: {
    now: Date;
    authSchema: "local" | "d1";
    origin: string;
    send: (mail: Mail) => Promise<void>;
  },
) {
  const counts = { sent: 0, skipped: 0, retry: 0, failed: 0 };
  const { config } = resolveBillingConfig(env);
  if (!config) return counts;
  const { now } = options;
  const deadline = new Date(now.getTime() + introNoticeDays * 86_400_000);
  const verified = options.authSchema === "local"
    ? sql`"user"."emailVerified" = 1` : eq(user.emailVerified, true);
  const canReceive = and(verified, isNull(userRestriction.userId));
  const due = and(
    eq(billing.paidOffer, "intro"),
    isNotNull(billing.stripeSubscriptionId),
    isNotNull(billing.stripePriceId),
    inArray(billing.subscriptionStatus, activeStripeStatuses),
    eq(billing.cancelAtPeriodEnd, false),
    isNull(billing.introNoticeSentAt),
    gt(billing.introEndsAt, now),
    lte(billing.introEndsAt, deadline),
    or(isNull(billing.introNoticeRetryAt), lte(billing.introNoticeRetryAt, now)),
  );
  const jobs = await db.select({
    id: billing.boardId, sub: billing.stripeSubscriptionId, price: billing.stripePriceId,
    expiry: billing.introEndsAt, email: user.email,
  }).from(billing)
    .innerJoin(board, eq(board.id, billing.boardId))
    .innerJoin(user, eq(user.id, board.ownerId))
    .leftJoin(userRestriction, eq(userRestriction.userId, user.id))
    .where(and(due, canReceive))
    .orderBy(asc(billing.introEndsAt), asc(billing.boardId)).limit(5);

  for (const job of jobs) {
    if (!job.sub || !job.expiry || !job.price) continue;
    const plan = planIdForPriceId(config, job.price);
    const sameSubscription = and(
      eq(billing.boardId, job.id), eq(billing.stripeSubscriptionId, job.sub),
      eq(billing.introEndsAt, job.expiry),
    );
    // Recheck the verified address and subscription when acquiring the lease.
    // The lease also delays retries after a failure or an interrupted worker.
    const sameRecipient = db.select({ id: board.id }).from(board)
      .innerJoin(user, eq(user.id, board.ownerId))
      .leftJoin(userRestriction, eq(userRestriction.userId, user.id))
      .where(and(eq(board.id, job.id), eq(user.email, job.email), canReceive));
    const retryAt = new Date(now.getTime() + 60 * 60_000);
    const [claim] = await db.update(billing).set({ introNoticeRetryAt: retryAt })
      .where(and(due, sameSubscription, eq(billing.stripePriceId, job.price), exists(sameRecipient)))
      .returning({ id: billing.boardId });
    if (!claim) continue;
    if (!plan) {
      counts.failed++;
      continue;
    }
    const tier = planCatalog[plan];
    const end = formatBillingDate(job.expiry.toISOString());
    try {
      await options.send({
        id: `intro-${job.id}-${job.expiry.getTime()}`,
        to: job.email,
        subject: "【TAKA】初回割引の終了と次回以降の月額料金のお知らせ",
        text: [
          `${tier.name} の初回割引は${end}（日本時間）に終了します。`,
          `その日以降の更新から、現在のプランの通常料金 ${formatPlanPriceYen(tier.regularMonthlyPriceYen)}（税込）が適用されます。`,
          "プランの変更や解約予約は「プラン・お支払い」から行えます。更新を停止する場合は、次回更新日の前日までに解約予約を完了してください。",
          `${options.origin}${appPath}#plan`,
        ].join("\n"),
      });
    } catch {
      counts.retry++;
      continue;
    }
    await db.update(billing).set({ introNoticeSentAt: now, introNoticeRetryAt: null })
      .where(and(sameSubscription, eq(billing.introNoticeRetryAt, retryAt)));
    counts.sent++;
  }
  return counts;
}
