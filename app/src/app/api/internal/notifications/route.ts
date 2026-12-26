import { scheduledCheck } from "@/server/alerts";
import { purgeStatsQueries } from "@/server/metrics";
import { observeJob } from "@/server/health";
import { purgeDiagnostics } from "@/server/diagnostics";
import { deliverPush } from "@/server/notifications/push";
import { notificationMailer, pushSecret } from "@/lib/runtime";
import { deliverIntroNotices } from "@/server/billing/intro-notice";
import { getTaskDatabase, authSchema, billingEnv } from "@/lib/auth";
import { rejectCron } from "@/server/cron";
import { deliverPending } from "@/server/notifications/delivery";

export const runtime = "nodejs";
export async function POST(request: Request) {
  const rejected = rejectCron(request);
  if (rejected) return rejected;
  try {
    const db = getTaskDatabase();
    const now = Date.now();
    await db.batch([...purgeStatsQueries(db, now), purgeDiagnostics(db, now)])
      .catch(() => console.error("Telemetry retention failed"));
    const origin = new URL(process.env.BETTER_AUTH_URL!).origin;
    // An unavailable mail binding must not prevent Web Push, or vice versa.
    // Wait for all queues before returning to the scheduler.
    const results = await Promise.allSettled([
      (async () => deliverIntroNotices(db, billingEnv(), {
        now: new Date(now), origin, authSchema, send: notificationMailer(),
      }))(),
      (async () => deliverPending(db, { origin, authSchema, send: notificationMailer() }))(),
      (async () => {
        const secret = pushSecret();
        if (secret) return deliverPush(db, secret, origin);
      })(),
    ]);
    const counts = { sent: 0, skipped: 0, retry: 0, failed: 0 };
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      if (result.value) {
        counts.sent += result.value.sent;
        counts.skipped += result.value.skipped;
        counts.retry += result.value.retry;
        counts.failed += result.value.failed;
      }
    }
    await observeJob(getTaskDatabase, "notifications", counts.sent + counts.skipped, counts.failed + counts.retry);
    return Response.json(counts);
  } catch {
    await observeJob(getTaskDatabase,"notifications",0,1);
    return Response.json(
      { error: "通知処理の設定と DB を確認してください。" },
      { status: 500 },
    );
  } finally {
    await scheduledCheck(getTaskDatabase);
  }
}
