import { accepted, consentRequired } from "@/server/legal";
import { authSchema, getSession, getTaskDatabase } from "@/lib/auth";
import { report } from "@/lib/operations";
import { change, identify } from "@/server/admin/service";
import { readPage } from "@/server/admin/read";
import { operator } from "@/server/db/schema/operations";
import { eq } from "drizzle-orm";
import { forbidden, parseBody, TaskError } from "@/server/tasks/validation";

export const runtime = "nodejs";
function json(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

async function handle(request: Request) {
  return report("admin",await respond(request));
}
async function respond(request: Request) {
  try {
    if (request.headers.has("authorization")) forbidden();
    if (
      request.method === "POST" &&
      request.headers.get("origin") !==
        new URL(process.env.BETTER_AUTH_URL!).origin
    )
      forbidden();
    const session = await getSession();
    if (!session) throw new TaskError(401, "ログインしてください。");
    const db = getTaskDatabase();
    if (!(await accepted(db, { userId: session.user.id })))
      return consentRequired();
    const actor = await identify(
      db,
      session.user.id,
      process.env.TAKA_ADMIN_EMAILS,
    );
    if (!actor) forbidden();
    if (request.method === "POST")
      return json(
        await change(db, actor, await parseBody(request), authSchema),
      );
    await db
      .update(operator)
      .set({ lastAccessedAt: new Date() })
      .where(eq(operator.userId, actor.id));
    return json({
      actor,
      data: await readPage(db, new URL(request.url).searchParams, actor.role === "admin"),
    });
  } catch (error) {
    const result =
      error instanceof TaskError
        ? json({ error: error.message }, error.status)
        : json({ error: "管理操作に失敗しました。" }, 500);
    return result;
  }
}
export { handle as GET, handle as POST };
