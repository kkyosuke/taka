import { getSession, getTaskDatabase } from "@/lib/auth";
import { accept, consentStatus } from "@/server/legal";
import { setHayateChatConsent, validateHayateChatVersion } from "@/server/hayate-chat-consent";
import { parseBody, TaskError } from "@/server/tasks/validation";

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}
async function handle(request: Request) {
  if (
    request.headers.has("authorization") ||
    (request.method === "POST" &&
      request.headers.get("origin") !==
        new URL(process.env.BETTER_AUTH_URL!).origin)
  )
    return json({ error: "このリクエストは許可されていません。" }, 403);
  const session = await getSession();
  if (!session) return json({ error: "再ログインしてください。" }, 401);
  const db = getTaskDatabase();
  const subject = session.user.id;
  if (request.method === "GET")
    return json({ subject, documents: await consentStatus(db, subject) });
  try {
    const { hayateChatVersion, ...legal } = await parseBody(request);
    if (hayateChatVersion !== undefined) validateHayateChatVersion(hayateChatVersion);
    await accept(db, subject, legal);
    if (hayateChatVersion !== undefined) await setHayateChatConsent(db, subject, true, hayateChatVersion);
    return json({ ok: true });
  } catch (error) {
    if (error instanceof TaskError)
      return json({ error: error.message }, error.status);
    return json({ error: "同意を記録できませんでした。" }, 500);
  }
}
export { handle as GET, handle as POST };
