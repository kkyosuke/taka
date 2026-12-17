import { getSession, getTaskDatabase } from "@/lib/auth";
import { manage, resolveActor } from "@/server/tasks/identity";
import {
  boardSnapshot,
  detail,
  listProjects,
  listTasks,
  recordEvent,
  writeTask,
} from "@/server/tasks/service";
import {
  forbidden,
  missing,
  parseBody,
  TaskError,
} from "@/server/tasks/validation";

export const runtime = "nodejs";
type Context = { params: Promise<{ path?: string[] }> };
function json(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}
async function handle(request: Request, context: Context) {
  try {
    const method = request.method;
    const authorization = request.headers.get("authorization");
    if (
      method !== "GET" &&
      authorization === null &&
      request.headers.get("origin") !==
        new URL(process.env.BETTER_AUTH_URL!).origin
    )
      forbidden();
    const db = getTaskDatabase();
    const actor = await resolveActor(
      db,
      authorization,
      async () => (await getSession())?.user.id,
    );
    const { path = [] } = await context.params;
    const [id, action] = path;
    if (method === "GET") {
      if (!path.length)
        return json({
          tasks: await listTasks(db, actor, new URL(request.url).searchParams),
        });
      if (path.length === 1 && id === "projects")
        return json({ projects: await listProjects(db, actor) });
      if (path.length === 1)
        return json(
          id === "board"
            ? await boardSnapshot(db, actor)
            : await detail(db, actor, id),
        );
      missing();
    }
    const input = method === "DELETE" ? {} : await parseBody(request);
    if (id === "agents" || id === "projects")
      return json(await manage(db, actor, path, method, input));
    if (method === "POST" && path.length === 0)
      return json(await writeTask(db, actor, input), 201);
    if (method === "PATCH" && path.length === 1)
      return json(await writeTask(db, actor, input, id));
    if (method === "POST" && path.length === 2)
      return json(await recordEvent(db, actor, id, action, input));
    missing();
  } catch (error) {
    if (error instanceof TaskError)
      return json({ error: error.message }, error.status);
    const reason = error instanceof Error ? String(error.cause) : "";
    if (
      reason.includes("invalid task transition") ||
      reason.includes("UNIQUE constraint failed")
    )
      return json(
        { error: "操作が競合したか、現在の状態では実行できません。" },
        409,
      );
    // Drizzle error messages can contain private task text or key hashes.
    console.error(
      "Task API failed",
      error instanceof Error ? error.name : "Unknown",
    );
    return json({ error: "タスクを処理できませんでした。" }, 500);
  }
}
export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
