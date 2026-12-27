export default {
  tests: ["tests/db/billing-notifications-forecast-regressions.test.ts"],
  files: {
    forecast: "src/server/forecast.ts",
    billingService: "src/server/billing/service.ts",
    introNotice: "src/server/billing/intro-notice.ts",
    push: "src/server/notifications/push.ts",
    preferences: "src/server/notifications/preferences.ts",
    delivery: "src/server/notifications/delivery.ts",
  },
  cases: [
    ["forecast", 'redirect: "manual"', 'redirect: "error"'],
    ["forecast", "await response.body?.cancel().catch(() => {});", ""],
    ["billingService", "boardPlanOverviewQuery(db, boardId, now);", "boardPlanOverviewQuery(db, boardId);"],
    [
      "billingService",
      "const conflictRecovered = !inserted;",
      "const conflictRecovered = false;",
    ],
    [
      "billingService",
      "      if (\n        existing.stripeSubscriptionId &&\n        isActiveStripeSubscription(existing.subscriptionStatus)\n      ) {",
      "      if (false) {",
    ],
    [
      "billingService",
      "          .from(boardBilling)\n          .where(\n            and(\n              eq(boardBilling.boardId, actor.boardId),\n              eq(boardBilling.stripeSubscriptionId, existing.stripeSubscriptionId),\n            ),\n          ),",
      "          .from(boardBilling)\n          .where(eq(boardBilling.boardId, actor.boardId)),",
    ],
    [
      "billingService",
      "  const urgentStaleBefore = new Date(\n    now.getTime() - Math.min(staleAfterMs, 5 * 60_000),\n  );",
      "  const urgentStaleBefore = now;",
    ],
    [
      "billingService",
      'inArray(boardBilling.subscriptionStatus, ["past_due", "incomplete"]),',
      'inArray(boardBilling.subscriptionStatus, ["past_due", "incomplete", "unpaid"]),',
    ],
    [
      "billingService",
      "setWhere: and(sql`${boardBilling.lastEventCreated} <= ${eventCreated}`, notSuperseded),",
      "setWhere: sql`${boardBilling.lastEventCreated} <= ${eventCreated}`,",
    ],
    [
      "billingService",
      "              eq(boardBilling.boardId, target.boardId),\n              eq(boardBilling.stripeSubscriptionId, subscription.id),\n              lte(boardBilling.lastEventCreated, eventCreated),\n              sql`changes() = 1`,",
      "              eq(boardBilling.boardId, target.boardId),\n              lte(boardBilling.lastEventCreated, eventCreated),",
    ],
    [
      "billingService",
      '  if (resolved.mode !== "stripe") {\n    throw new TaskError(503, "決済連携が有効ではありません。");\n  }\n  const signature = request.headers.get("stripe-signature");',
      '  const signature = request.headers.get("stripe-signature");',
    ],
    [
      "billingService",
      "  if (!signature || !signature.trim()) {",
      "  if (false) {",
    ],
    [
      "billingService",
      "      if (total > maxBytes) {\n        await reader.cancel().catch(() => {});",
      "      if (false) {\n        await reader.cancel().catch(() => {});",
    ],
    [
      "billingService",
      "        await reader.cancel().catch(() => {});",
      "",
    ],
    [
      "billingService",
      '  if (resolved.mode === "unavailable") {',
      "  if (false) {",
    ],
    ["introNotice", "isNotNull(billing.stripePriceId),", "undefined,"],
    [
      "push",
      "const due = and(own, lte(sub.nextAt, now), notSnoozed);",
      "const due = and(own, lte(sub.nextAt, now));",
    ],
    [
      "preferences",
      "const updatedAt = enabled === defaults[topic] ? 0 : now;",
      "const updatedAt = 0;",
    ],
    [
      "preferences",
      "setWhere: ne(notificationPreference.enabled, enabled),",
      "setWhere: undefined,",
    ],
    [
      "preferences",
      "await setPreference(db, actor, { topic, enabled }, now);",
      "await setPreference(db, actor, { topic, enabled });",
    ],
    [
      "delivery",
      "sql`coalesce(${notificationPreference.enabled}, ${Number(defaults[topic])}) = 1 AND coalesce(${notificationPreference.updatedAt}, 0) <= ${taskEvent.occurredAt}`",
      "sql`coalesce(${notificationPreference.enabled}, ${Number(defaults[topic])}) = 1`",
    ],
    [
      "delivery",
      "sql`coalesce(${notificationPreference.enabled}, ${Number(defaults[job.topic])}) = 1 AND coalesce(${notificationPreference.updatedAt}, 0) <= ${job.dueAt}`",
      "sql`coalesce(${notificationPreference.enabled}, ${Number(defaults[job.topic])}) = 1`",
    ],
  ],
};
