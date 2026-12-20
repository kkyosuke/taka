import { getSession, getTaskDatabase } from "@/lib/auth";
import { accepted } from "@/server/legal";
import { getProfileIcon, profileIconRevision, removeProfileIcon, saveProfileIcon } from "@/server/profile-icon";
import { TaskError } from "@/server/tasks/validation";

const headers = {
  "Cache-Control": "private, no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};
const empty = (status: number) => new Response(null, { status, headers });

async function handle(request: Request) {
  if (request.headers.has("authorization")) return empty(401);
  if (request.method !== "GET" &&
      request.headers.get("origin") !== new URL(process.env.BETTER_AUTH_URL!).origin)
    return empty(403);
  const session = await getSession();
  if (!session) return empty(401);
  const db = getTaskDatabase();
  const userId = session.user.id;
  if (!(await accepted(db, { userId }))) return empty(403);
  if (request.method === "GET") {
    const revision = new URL(request.url).searchParams.get("v") ?? "";
    if (!profileIconRevision.test(revision)) return empty(404);
    const icon = await getProfileIcon(db, userId, revision);
    return icon
      ? new Response(new Uint8Array(icon), { headers: { ...headers, "Content-Type": "image/jpeg" } })
      : empty(404);
  }
  if (request.method === "DELETE") {
    await removeProfileIcon(db, userId);
    return Response.json({ revision: null }, { headers });
  }
  if (request.headers.get("content-type") !== "image/jpeg") return empty(415);
  try {
    return Response.json({ revision: await saveProfileIcon(db, userId, request) }, { headers });
  } catch (error) {
    if (!(error instanceof TaskError)) throw error;
    return Response.json({ error: error.message }, { status: error.status, headers });
  }
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
