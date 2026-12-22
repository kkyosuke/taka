import { getSession, getTaskDatabase } from "@/lib/auth";
import { accepted, consentRequired } from "@/server/legal";

export const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};

export async function githubOwner(request: Request) {
  if (request.method !== "GET" &&
      request.headers.get("origin") !== new URL(process.env.BETTER_AUTH_URL!).origin)
    return new Response(null, { status: 403, headers: privateHeaders });
  const session = request.headers.has("authorization") ? null : await getSession();
  if (!session) return new Response(null, { status: 401, headers: privateHeaders });
  const db = getTaskDatabase();
  const userId = session.user.id;
  if (!(await accepted(db, { userId }))) {
    const response = consentRequired();
    for (const [name, value] of Object.entries(privateHeaders)) response.headers.set(name, value);
    return response;
  }
  return { db, userId, sessionId: session.session.id };
}
