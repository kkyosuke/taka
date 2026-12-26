import { billingEnv, getSession, getTaskDatabase } from "@/lib/auth";
import { getBoardBillingInvoices } from "@/server/billing/service";
import { consentRequired } from "@/server/legal";
import { resolveSessionAccess } from "@/server/tasks/identity";
import { forbidden, TaskError } from "@/server/tasks/validation";

export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store" };

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers });
}

export async function GET(request: Request) {
  try {
    if (request.headers.has("authorization")) forbidden();
    const session = await getSession();
    if (!session) return json({ error: "認証が必要です。" }, 401);
    const db = getTaskDatabase();
    const access = await resolveSessionAccess(db, session.user.id);
    if (!access.accepted) {
      return consentRequired();
    }
    const { actor } = access;
    const result = await getBoardBillingInvoices(db, actor, billingEnv());
    return json(result);
  } catch (error) {
    if (error instanceof TaskError) {
      return json({ error: error.message }, error.status);
    }
    console.error(
      "Billing invoices API failed",
      error instanceof Error ? error.name : "Unknown",
    );
    return json({ error: "請求履歴を取得できませんでした。" }, 500);
  }
}
