import { getSession, getTaskDatabase } from "@/lib/auth";
import { acceptedQuery, isAccepted } from "@/server/legal";
import { sendInquiry } from "@/server/support/service";
import { userRestriction } from "@/server/db/schema/operations";
import { eq } from "drizzle-orm";
import { parseBody, TaskError } from "@/server/tasks/validation";

function json(data: unknown, status: number) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  try {
    if (request.headers.has("authorization") || request.headers.get("origin") !== new URL(process.env.BETTER_AUTH_URL!).origin)
      return json({ error: "この操作は許可されていません。" }, 403);
    const session = await getSession();
    if (!session) return json({ error: "再ログインしてからお試しください。" }, 401);
    const userId = session.user.id;
    const db = getTaskDatabase();
    const [acceptedRows, restrictedRows] = await db.batch([
      acceptedQuery(db, { userId }),
      db.select({ id: userRestriction.userId }).from(userRestriction).where(eq(userRestriction.userId, userId)),
    ]);
    if (!isAccepted(acceptedRows) || restrictedRows.length)
      return json({ error: "アカウントの利用状態を確認してください。" }, 403);
    const input = await parseBody(request, undefined, {
      maxBytes: 20_000,
      badMessage: "入力を確認してください。",
      tooLargeMessage: "本文を短くして再度送信してください。",
    });
    return json(await sendInquiry(db, userId, input), 200);
  } catch (error) {
    if (error instanceof TaskError) return json({ error: error.message }, error.status);
    return json({ error: "送信を確認できませんでした。本文を保持したまま再試行できます。" }, 500);
  }
}
