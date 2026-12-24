import { billingEnv, getTaskDatabase } from "@/lib/auth";
import { scheduledCheck } from "@/server/alerts";
import { reconcileBillingSubscriptions } from "@/server/billing/service";
import { rejectCron } from "@/server/cron";
import { observeJob } from "@/server/health";

export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  const rejected = rejectCron(request);
  if (rejected) return rejected;
  try {
    const counts = await reconcileBillingSubscriptions(
      getTaskDatabase(),
      billingEnv(),
    );
    await observeJob(getTaskDatabase, "billing", counts.checked, counts.failed);
    return Response.json(counts, { headers });
  } catch {
    await observeJob(getTaskDatabase, "billing", 0, 1);
    return Response.json(
      { error: "課金状態の定期同期に失敗しました。" },
      { status: 500, headers },
    );
  } finally {
    await scheduledCheck(getTaskDatabase);
  }
}
