import { eq } from "drizzle-orm";
import { after } from "next/server";
import { task } from "@/server/db/schema/task";
import { getInstructions, listInstructionHistory, resolveHookInstructions, updateInstructions, updateInstructionsBatch } from "@/server/tasks/instructions";
import { runInstructionLearningOnComplete } from "@/server/tasks/instruction-learning";
import { sampleServer } from "@/server/metrics";
import { getAttachmentBucket, hayateEnv } from "@/lib/runtime";
import { Buffer } from "node:buffer";
import { listAttachments, readAttachment, submitArtifact } from "@/server/attachments/service";
import { proposeWork } from "@/server/tasks/collaboration";
import { consentRequired } from "@/server/legal";
import { authenticateOAuth } from "@/server/oauth/grants";
import { issuer } from "@/server/oauth/protocol";
import { deferWork, report } from "@/lib/operations";
import { listSchedules, listScheduleStepCandidates, saveSchedule } from "@/server/schedules/service";
import { handleMcp } from "@taka/mcp";
import { getTaskDatabase } from "@/lib/auth";
import { authenticateBearer } from "@/server/tasks/identity";
import { listIntake, routeIntake } from "@/server/tasks/intake";
import { recordPatrol, agentInbox, getPendingActions, hasPendingReplies } from "@/server/tasks/inbox";
import { proposeFollowup } from "@/server/tasks/followups";
import { saveProject } from "@/server/tasks/projects";
import {
  detail,
  listProjects,
  listTasks,
  recordEvent,
  taskLatestKind,
  writeTask,
} from "@/server/tasks/service";
import { taskErrorStatus } from "@/server/tasks/validation";

export const runtime = "nodejs";

function rejectRequest(status: number) {
  return new Response(null, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      ...(status === 401
        ? {
            "WWW-Authenticate": `Bearer realm="taka", resource_metadata="${issuer()}/.well-known/oauth-protected-resource/mcp", scope="mcp"`,
          }
        : {}),
    },
  });
}

export function GET(request: Request) {
  if (!request.headers.has("authorization")) return rejectRequest(401);
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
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
    const oauth = /^Bearer (taka_mcp_[A-Za-z0-9_-]{43})$/i.exec(authorization);
    const access = oauth
      ? await authenticateOAuth(db, oauth[1])
      : await authenticateBearer(db, authorization);
    if (!access.accepted) return consentRequired();
    const { actor, touchLastUsed } = access;
    if (touchLastUsed) await deferWork(() => touchLastUsed().catch(() => undefined));
    return await handleMcp(request, {
      observeTool: async (name, failed, elapsed) => {
        await deferWork(() => sampleServer(db, { channel: "mcp", result: name + (failed ? "/error" : "/ok"), elapsed }));
      },
      inbox: () => agentInbox(db, actor),
      appliedInstructions: (hook, target) => resolveHookInstructions(db, actor, hook, target),
      pendingActions: async (page) => {
        const result = await getPendingActions(db, actor, page);
        await deferWork(() => recordPatrol(db, actor, "get_pending_actions").catch(() => undefined));
        return result;
      },
      hasPendingReplies: () => hasPendingReplies(db, actor),
      schedules: (enabled) => listSchedules(db, actor, enabled),
      scheduleStepCandidates: () => listScheduleStepCandidates(db, actor),
      saveSchedule: (change) => saveSchedule(db, actor, change),
      getInstructions: scope => getInstructions(db, actor, scope),
      updateInstructionsBatch: change => updateInstructionsBatch(db, actor, change),
      updateInstructions: change => updateInstructions(db, actor, change),
      instructionHistory: scope => listInstructionHistory(db, actor, scope),
      projects: () => listProjects(db, actor),
      saveProject: async (change, id) => {
        const tag = await saveProject(db, actor, change, id);
        return { id: tag.id, name: tag.name, color: tag.color };
      },
      list: async (params) => {
        const result = await listTasks(db, actor, params);
        // Telemetry failure cannot invalidate an otherwise usable response.
        await deferWork(() => recordPatrol(db, actor, params).catch(() => undefined));
        return result;
      },
      listIntake: (after) => listIntake(db, actor, after),
      routeIntake: (id, change) => routeIntake(db, actor, id, change),
      get: (id) => detail(db, actor, id),
      getState: (id) => taskLatestKind(db, actor, id),
      proposeWork: (id, draft) => proposeWork(db, actor, id, draft),
      attachments: (id, cursor) => listAttachments(db, actor, id, cursor ?? null),
      attachment: async (id, file) => {
        const { media, bytes } = await readAttachment(db, actor, id, file, getAttachmentBucket());
        return { media, data: Buffer.from(bytes).toString(media === "text/html" ? "utf8" : "base64") };
      },
      submitArtifact: (id, version, name, data) => submitArtifact(db, actor, id, version, name, data, getAttachmentBucket()),
      proposeFollowup: (id, input) => proposeFollowup(db, actor, id, input),
      write: (change, id) => writeTask(db, actor, change, id),
      record: async (id, action, body) => {
        const res = await recordEvent(db, actor, id, action, body);
        if (action === "complete") {
          const env = hayateEnv();
          after(async () => {
            const [row] = await db
              .select({ boardId: task.boardId })
              .from(task)
              .where(eq(task.id, id))
              .limit(1);
            if (!row) return;
            await runInstructionLearningOnComplete(db, row.boardId, id, env, {
              observe: (sample) => sampleServer(db, { channel: "instruction_learning", ...sample }),
            });
          });
        }
        return res;
      },
      errorStatus: taskErrorStatus,
    });
  } catch (error) {
    return rejectRequest(taskErrorStatus(error));
  }
}
