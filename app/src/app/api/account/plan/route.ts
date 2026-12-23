import { billingEnv, getSession, getTaskDatabase } from "@/lib/auth";
import { resolveBillingConfig } from "@/server/billing/config";
import { getBoardBillingSummary } from "@/server/billing/service";
import { accepted, consentRequired } from "@/server/legal";
import { boardPlanOverview, updateBoardPlan } from "@/server/plans/service";
import { resolveActor } from "@/server/tasks/identity";
import { forbidden, parseBody, TaskError } from "@/server/tasks/validation";

export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store" };

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers });
}

async function handle(request: Request) {
  try {
    if (request.headers.has("authorization")) forbidden();
    if (
      request.method !== "GET" &&
      request.headers.get("origin") !==
        new URL(process.env.BETTER_AUTH_URL!).origin
    )
      forbidden();
    const session = await getSession();
    if (!session) return json({ error: "認証が必要です。" }, 401);
    const db = getTaskDatabase();
    if (!(await accepted(db, { userId: session.user.id })))
      return consentRequired();
    const actor = await resolveActor(db, null, async () => session.user.id);
    const env = billingEnv();
    if (request.method === "GET") {
      const [overview, billing] = await Promise.all([
        boardPlanOverview(db, actor.boardId),
        getBoardBillingSummary(db, actor.boardId, env),
      ]);
      return json({
        boardId: actor.boardId,
        ...overview,
        billing,
      });
    }
    if (request.method === "PATCH") {
      const resolved = resolveBillingConfig(env);
      if (resolved.mode === "stripe") {
        return json(
          {
            error:
              "有料プランの変更はお支払いページまたは契約管理ページから行ってください。",
          },
          403,
        );
      }
      if (resolved.mode === "unavailable") {
        return json(
          { error: "有料プランのお申し込みは現在準備中です。" },
          503,
        );
      }
      const body = await parseBody(request);
      const [updated, billing] = await Promise.all([
        updateBoardPlan(db, actor, body),
        getBoardBillingSummary(db, actor.boardId, env),
      ]);
      return json({
        boardId: actor.boardId,
        ...updated,
        billing,
      });
    }
    return new Response(null, { status: 405, headers: { ...headers, Allow: "GET, PATCH" } });
  } catch (error) {
    if (error instanceof TaskError)
      return json({ error: error.message }, error.status);
    console.error(
      "Account plan API failed",
      error instanceof Error ? error.name : "Unknown",
    );
    return json({ error: "プランを更新できませんでした。" }, 500);
  }
}

export const GET = handle;
export const PATCH = handle;
