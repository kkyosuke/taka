import { getSession, getTaskDatabase } from "@/lib/auth";
import { accepted } from "@/server/legal";
import { accountData } from "@/app/account/data";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const session = request.headers.has("authorization")
    ? null
    : await getSession();
  if (!session) return new Response(null, { status: 401, headers });
  if (!(await accepted(getTaskDatabase(), { userId: session.user.id })))
    return new Response(null, { status: 403, headers });
  return Response.json(await accountData(session.user), { headers });
}
