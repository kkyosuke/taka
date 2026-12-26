import { billingEnv, getSession, getTaskDatabase } from "@/lib/auth";
import { updateBoardSubscription } from "@/server/billing/service";
import { consentRequired } from "@/server/legal";
import { resolveSessionAccess } from "@/server/tasks/identity";
import { forbidden, parseBody, TaskError } from "@/server/tasks/validation";

export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store" };

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers });
}

export async function PATCH(request: Request) {
  try {
    if (request.headers.has("authorization")) forbidden();
    const origin = new URL(process.env.BETTER_AUTH_URL!).origin;
    if (request.headers.get("origin") !== origin) forbidden();
    const session = await getSession();
    if (!session) return json({ error: "認証が必要です。" }, 401);
    const db = getTaskDatabase();
    const access = await resolveSessionAccess(db, session.user.id);
    if (!access.accepted) {
      return consentRequired();
    }
    const { actor } = access;
    const body = await parseBody(request);
    const result = await updateBoardSubscription(
      db,
      actor,
      body,
      billingEnv(),
    );
    return json(result);
  } catch (error) {
    if (error instanceof TaskError) {
      return json({ error: error.message }, error.status);
    }
    console.error(
      "Billing subscription API failed",
      error instanceof Error ? error.name : "Unknown",
    );
    return json({ error: "契約内容を更新できませんでした。" }, 500);
  }
}
