import { getSession, getTaskDatabase } from "@/lib/auth";
import { accepted } from "@/server/legal";
import { sendInquiry } from "@/server/support/service";
import { userRestriction } from "@/server/db/schema/operations";
import { eq } from "drizzle-orm";
import { TaskError } from "@/server/tasks/validation";

function json(data: unknown, status: number) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function boundedBody(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json" || !request.body)
    throw new TaskError(400, "入力を確認してください。");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, data = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 20_000) {
        await reader.cancel();
        throw new TaskError(413, "本文を短くして再度送信してください。");
      }
      data += decoder.decode(value, { stream: true });
    }
    const input = JSON.parse(data + decoder.decode());
    if (!input || Array.isArray(input) || typeof input !== "object") throw Error();
    return input;
  } catch (error) {
    if (error instanceof TaskError) throw error;
    throw new TaskError(400, "入力を確認してください。");
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: Request) {
  try {
    if (request.headers.has("authorization") || request.headers.get("origin") !== new URL(process.env.BETTER_AUTH_URL!).origin)
      return json({ error: "この操作は許可されていません。" }, 403);
    const session = await getSession();
    if (!session) return json({ error: "再ログインしてからお試しください。" }, 401);
    const userId = session.user.id;
    const db = getTaskDatabase();
    if (!(await accepted(db, { userId })) ||
      (await db.select({ id: userRestriction.userId }).from(userRestriction).where(eq(userRestriction.userId, userId))).length)
      return json({ error: "アカウントの利用状態を確認してください。" }, 403);
    return json(await sendInquiry(db, userId, await boundedBody(request)), 200);
  } catch (error) {
    if (error instanceof TaskError) return json({ error: error.message }, error.status);
    return json({ error: "送信を確認できませんでした。本文を保持したまま再試行できます。" }, 500);
  }
}
