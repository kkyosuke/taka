import { report } from "@/lib/operations";
import { listSchedules, saveSchedule } from "@/server/schedules/service";
import { handleMcp } from "@taka/mcp";
import { getTaskDatabase } from "@/lib/auth";
import { resolveActor } from "@/server/tasks/identity";
import {
  detail,
  listProjects,
  listTasks,
  recordEvent,
  writeTask,
} from "@/server/tasks/service";
import { taskErrorStatus } from "@/server/tasks/validation";

export const runtime = "nodejs";

function rejectRequest(status: number) {
  return new Response(null, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      ...(status === 401 ? { "WWW-Authenticate": 'Bearer realm="taka"' } : {}),
    },
  });
}

export async function POST(request: Request) {
  return report("mcp", await respond(request));
}
async function respond(request: Request) {
  const origin = request.headers.get("origin");
  if (
    origin !== null &&
    origin !== new URL(process.env.BETTER_AUTH_URL!).origin
  )
    return rejectRequest(403);
  const authorization = request.headers.get("authorization");
  if (!authorization) return rejectRequest(401);
  try {
    const db = getTaskDatabase();
    // Never use the browser's session as an MCP identity.
    const actor = await resolveActor(db, authorization, async () => undefined);
    return await handleMcp(request, {
      schedules: (enabled) => listSchedules(db, actor, enabled),
      saveSchedule: (change) => saveSchedule(db, actor, change),
      projects: () => listProjects(db, actor),
      list: (params) => listTasks(db, actor, params),
      get: (id) => detail(db, actor, id),
      write: (change, id) => writeTask(db, actor, change, id),
      record: (id, action, body) => recordEvent(db, actor, id, action, body),
      errorStatus: taskErrorStatus,
    });
  } catch (error) {
    return rejectRequest(taskErrorStatus(error));
  }
}
