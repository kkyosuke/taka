import { acceptedQuery, consentRequired, isAccepted } from "@/server/legal";
import { authSchema, getSession, getTaskDatabase } from "@/lib/auth";
import { deferWork, report } from "@/lib/operations";
import { change, identifyQuery, resolveIdentify } from "@/server/admin/service";
import { readPage } from "@/server/admin/read";
import { operator } from "@/server/db/schema/operations";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { inquiryReplies, readInquiryQuery, sendInquiryReply, supportInbox } from "@/server/support/service";
import { forbidden, missing, parseBody, TaskError } from "@/server/tasks/validation";

export const runtime = "nodejs";
const adminAccessThrottleMs = 60_000;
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
    const [consentRows, [account]] = await db.batch([
      acceptedQuery(db, { userId: session.user.id }),
      identifyQuery(db, session.user.id),
    ]);
    if (!isAccepted(consentRows))
      return consentRequired();
    const actor = await resolveIdentify(
      db,
      session.user.id,
      account,
      process.env.TAKA_ADMIN_EMAILS,
    );
    if (!actor) forbidden();
    if (request.method === "POST") {
      const input = await parseBody(request);
      if (input.action === "support.reply") {
        if (actor.role !== "admin") forbidden();
        return json(await sendInquiryReply(db, actor.id, input));
      }
      return json(await change(db, actor, input, authSchema));
    }
    const params = new URL(request.url).searchParams;
    if (params.get("section") === "support" || params.get("section") === "support-detail") {
      if (actor.role !== "admin") forbidden();
      if (params.get("section") === "support") return json({ actor, data: await supportInbox(db, params) });
      const sender = params.get("sender"), id = params.get("id");
      if (!sender || !id) missing();
      const inquiryQuery = readInquiryQuery(db, sender, id);
      if (!inquiryQuery) missing();
      const [[inquiry], replies] = await db.batch([
        inquiryQuery,
        inquiryReplies(db, sender, id),
      ]);
      if (!inquiry) missing();
      return json({ actor, data: { ...inquiry, replies } });
    }
    const now = new Date();
    const staleBefore = new Date(now.getTime() - adminAccessThrottleMs);
    await deferWork(() =>
      db
        .update(operator)
        .set({ lastAccessedAt: now })
        .where(
          and(
            eq(operator.userId, actor.id),
            or(isNull(operator.lastAccessedAt), lt(operator.lastAccessedAt, staleBefore)),
          ),
        )
        .catch(() => undefined),
    );
    return json({
      actor,
      data: await readPage(db, params, actor.role === "admin"),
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
