import { addGithub, beginGithub, disconnectGithub, githubConfig, githubStatus } from "@/server/integrations/github";
import { githubOwner, privateHeaders as headers } from "./access";

async function handle(request: Request) {
  const owner = await githubOwner(request);
  if (owner instanceof Response) return owner;
  const { db, userId } = owner;
  const config = githubConfig();
  if (request.method === "PUT") {
    if (!config) return new Response(null, { status: 503, headers });
    await addGithub(db, userId);
    return new Response(null, { status: 204, headers });
  }
  if (request.method === "DELETE") {
    const unlinkedOnly = new URL(request.url).searchParams.get("unlinked") === "1";
    const removed = await disconnectGithub(db, userId, unlinkedOnly);
    return new Response(null, { status: removed || !unlinkedOnly ? 204 : 409, headers });
  }
  if (request.method === "POST") {
    if (!config) return new Response(null, { status: 503, headers });
    const url = await beginGithub(db, config, owner);
    return url ? Response.json({ url }, { headers }) : new Response(null, { status: 409, headers });
  }
  return Response.json(await githubStatus(db, config, userId), { headers });
}
export const GET = handle;
export const PUT = handle;
export const POST = handle;
export const DELETE = handle;
