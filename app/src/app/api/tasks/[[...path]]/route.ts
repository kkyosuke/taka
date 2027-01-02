import { getInstructions, listInstructionHistory, listInstructionSummary, updateInstructions } from "@/server/tasks/instructions";
import {
  decideInstructionProposal,
  getInstructionLearningSetting,
  getInstructionProposalDetail,
  runInstructionLearningForTask,
  setInstructionLearningSetting,
} from "@/server/tasks/instruction-learning";
import { readSignal, sampleServer, signal } from "@/server/metrics";
import { Diagnostic } from "@/server/diagnostics";
import { getForecast } from "@/server/forecast";
import { configurePush, PushError, testPush } from "@/server/notifications/push";
import { takeScheduleNotice } from "@/server/notifications/schedule-push";
import { takeEventNotice } from "@/server/notifications/event-push";
import { takeMemberPushNotice } from "@/server/notifications/member-push";
import { takeMentionPushNotice } from "@/server/notifications/mention-push";
import { createTaskMemo, listTaskMemos, markTaskMemosRead } from "@/server/tasks/memos";
import { allowPushTest, authSecret, getAttachmentBucket, notificationMailer, pushSecret } from "@/lib/runtime";
import { manageSchedule, previewSchedule, scheduleCalendar } from "@/server/schedules/service";
import { changeWork, decideWork, templates } from "@/server/tasks/collaboration";
import { after } from "next/server";
import { reviewAction } from "@/server/tasks/github-reviews";
import { askBoard, hayateAvailable } from "@/server/tasks/ask";
import { liveGatewayAvailable } from "@/server/live/gateway";
import { createLiveSession } from "@/server/live/session";
import { readAskBody } from "@/server/tasks/hayate-images";
import { hayateEnv, intakeAdvisor } from "@/lib/runtime";
import { runHayate } from "@/server/intake-runner/runner";
import { createHash } from "node:crypto";
import { consentRequired } from "@/server/legal";
import { deferWork, report } from "@/lib/operations";
import {
  channelPreferences,
  preferences,
  setChannelPreference,
  setPreference,
} from "@/server/notifications/preferences";
import { getSession, getTaskDatabase } from "@/lib/auth";
import {
  authenticateBearer,
  manage,
  resolveSessionAccess,
  type Actor,
} from "@/server/tasks/identity";
import { markTodoNoticeRead } from "@/server/tasks/todo-notices";
import { decideFollowup } from "@/server/tasks/followups";
import { saveDuplicate, suggestDuplicates } from "@/server/tasks/duplicates";
import { bulkUpdateTasks } from "@/server/tasks/bulk";
import { deleteProjectTag, saveProjectTag, updateTaskTags } from "@/server/tasks/tags";
import {
  acceptInviteToken,
  createEmailInvitation,
  createInviteLink,
  getProjectSharing,
  leaveProject,
  removeMember,
  revokeEmailInvitation,
  revokeInviteLink,
  updateMemberRole,
  updateProjectPreferences,
  type InviteMailSender,
} from "@/server/tasks/sharing";
import {
  snoozeQuestion,
  searchHistory,
  assignTask,
  boardSnapshot,
  completeOwnTask,
  controlTask,
  deleteRequest,
  detail,
  listProjects,
  listTasks,
  ownerTaskDetail,
  pendingTodoBadgeCount,
  recordEvent,
  saveRequest,
  writeTask,
} from "@/server/tasks/service";
import {
  getAgentIcon,
  removeAgentIcon,
  saveAgentIcon,
} from "@/server/agent-icon";
import {
  forbidden,
  missing,
  parseBody,
  TaskError,
  taskErrorStatus,
} from "@/server/tasks/validation";

export const runtime = "nodejs";
type Context = { params: Promise<{ path?: string[] }> };
const iconHeaders = {
  "Cache-Control": "private, no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};
function json(data: unknown, status = 200, extraHeaders?: Record<string, string>) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      ...extraHeaders,
    },
  });
}
async function handle(request: Request, context: Context) {
  const trace = new Diagnostic("tasks");
  return report("tasks", await respond(request, context, trace), trace);
}
async function respond(request: Request, context: Context, trace: Diagnostic) {
  try {
    const { path = [] } = await context.params;
    const [id, action] = path;
    if (path.length === 1 && (id === "ask" || id === "requests" || id === "board"))
      trace.operation = `tasks.${id}`;
    if (id === "push") trace.operation = "tasks.push";
    trace.enter("access");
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
    let actor: Actor;
    let sessionUser: { email: string; emailVerified: boolean } | undefined;
    if (authorization !== null) {
      const access = await authenticateBearer(db, authorization);
      if (!access.accepted) return consentRequired();
      if (access.touchLastUsed) {
        const touch = access.touchLastUsed;
        await deferWork(() => touch().catch(() => undefined));
      }
      actor = access.actor;
    } else {
      const session = await getSession();
      if (!session) throw new TaskError(401, "認証が必要です。");
      const access = await resolveSessionAccess(db, session.user.id);
      if (!access.accepted) return consentRequired();
      actor = access.actor;
      sessionUser = {
        email: session.user.email,
        emailVerified: Boolean(session.user.emailVerified),
      };
    }
    trace.enter("request");
    if (id === "agents" && path.length === 3 && path[2] === "icon") {
      if (authorization !== null || !actor.userId) forbidden();
      if (method === "GET") {
        const revision = new URL(request.url).searchParams.get("v") ?? "";
        const icon = await getAgentIcon(db, actor.boardId, action, revision);
        return icon
          ? new Response(new Uint8Array(icon.bytes), {
              headers: { ...iconHeaders, "Content-Type": icon.media },
            })
          : new Response(null, { status: 404, headers: iconHeaders });
      }
      if (method === "POST") {
        const revision = await saveAgentIcon(db, actor.boardId, action, request);
        return json({ revision }, 200, iconHeaders);
      }
      if (method === "DELETE") {
        await removeAgentIcon(db, actor.boardId, action);
        return json({ revision: null }, 200, iconHeaders);
      }
      missing();
    }
    if (id === "forecast" && path.length === 2 && method === "GET") {
      if (!actor.userId) forbidden();
      const forecast = await getForecast(action);
      return forecast ? json(forecast) : json({ error: "予報を取得できません" }, 503);
    }
    if (id === "push" && path.length === 1 && (method==="GET" || method==="POST"))
      return json(await configurePush(db,actor,pushSecret(),method==="POST"?await parseBody(request):undefined));
    if (id === "push" && path.length === 2 && action === "notice" && method === "POST") {
      const input = await parseBody(request);
      // Each empty push signal can consume at most one pending notification.
      const [reminder, badgeCount] = await Promise.all([
        takeScheduleNotice(db, actor, input),
        pendingTodoBadgeCount(db, actor),
      ]);
      if (reminder.taskId) return json({ ...reminder, badgeCount });
      const event = await takeEventNotice(db, actor, input);
      if (event) return json({ topic: event.topic, eventTaskId: event.taskId, badgeCount });
      const sharedNotice = await takeMemberPushNotice(db, actor, input);
      if (sharedNotice?.kind === "overdue") {
        return json({
          taskId: sharedNotice.taskId,
          ...(sharedNotice.assignedToOwner ? { assignedToOwner: true as const } : {}),
          ...(sharedNotice.oneOff ? { oneOff: true as const } : {}),
          badgeCount,
        });
      }
      if (sharedNotice?.kind === "event") {
        return json({ topic: sharedNotice.topic, eventTaskId: sharedNotice.taskId, badgeCount });
      }
      const mentionNotice = await takeMentionPushNotice(db, actor, input);
      if (mentionNotice) {
        return json({ topic: mentionNotice.topic, eventTaskId: mentionNotice.taskId, badgeCount });
      }
      // Installed legacy workers interpret any taskId as an overdue reminder.
      return json({ ...reminder, badgeCount });
    }
    if (id === "push" && path.length === 2 && action === "test" && method === "POST")
      return json(await testPush(db, actor, pushSecret(), new URL(process.env.BETTER_AUTH_URL!).origin,
        await parseBody(request), allowPushTest));
    if (id === "schedules" && action === "calendar" && path.length === 2 && method === "GET")
      return json(await scheduleCalendar(db, actor, { month: new URL(request.url).searchParams.get("month") }));
    if (id === "schedules" && action === "preview" && path.length === 2 && method === "POST")
      return json(await previewSchedule(db,actor,await parseBody(request)));
    if (id === "schedules" && path.length === 1 && method === "POST")
      return json(await manageSchedule(db,actor,await parseBody(request)));
    if (id === "signal" && path.length === 1 && method === "POST") {
      if (!actor.userId) forbidden();
      return json({counted:await signal(db,actor.userId,await readSignal(request))});
    }
    if (id === "ask" && path.length === 1 && method === "POST") {
      if (!actor.userId) forbidden();
      return json(await askBoard(db, actor, await readAskBody(request), hayateEnv(), trace));
    }
    if (id === "live" && action === "session" && path.length === 2 && method === "POST") {
      if (!actor.userId) forbidden();
      trace.operation = "tasks.live";
      return json(
        await createLiveSession(db, actor, await parseBody(request), hayateEnv(), authSecret(), trace),
      );
    }
    if (id === "github-reviews" && path.length <= 2 && method === "POST") {
      if (!actor.userId) forbidden();
      return json(await reviewAction(db, actor, await parseBody(request), action));
    }
    if (id === "instructions") {
      if (!actor.userId) forbidden();
      if (action === "learning") {
        if (path.length === 2 && method === "GET")
          return json(await getInstructionLearningSetting(db, actor));
        if (path.length === 2 && method === "PATCH")
          return json(await setInstructionLearningSetting(db, actor, await parseBody(request)));
        if (path.length === 4 && path[2] === "proposals" && method === "GET")
          return json(await getInstructionProposalDetail(db, actor, path[3]));
        if (path.length === 5 && path[2] === "proposals" && path[4] === "decision" && method === "POST")
          return json(await decideInstructionProposal(db, actor, path[3], await parseBody(request), hayateEnv(), {
            observe: (sample) => sampleServer(db, { channel: "instruction_learning", ...sample }),
          }));
        missing();
      }
      if (method === "GET") {
        const params = new URL(request.url).searchParams;
        const projectScope = params.has("project_id") ? { project_id: params.get("project_id") } : {};
        const scope = {
          ...projectScope,
          ...(params.has("hook") ? { hook: params.get("hook") } : {}),
        };
        if (path.length === 1)
          return json({ boardId: actor.boardId, ...await getInstructions(db, actor, scope) });
        if (path.length === 2 && action === "summary")
          return json({ boardId: actor.boardId, ...await listInstructionSummary(db, actor, projectScope) });
        if (path.length === 2 && action === "history")
          return json(await listInstructionHistory(db, actor, { ...scope,
            ...(params.has("before_version") && { before_version: Number(params.get("before_version")) }),
          }));
      }
      if (path.length === 1 && method === "PATCH") {
        const { boardId, ...change } = await parseBody(request);
        if (boardId !== actor.boardId) forbidden();
        return json(await updateInstructions(db, actor, change));
      }
      missing();
    }
    if (id === "templates") {
      if (path.length === 1 && method === "GET") return json(await templates(db, actor));
      if (path.length === 1 && method === "POST") return json(await templates(db, actor, await parseBody(request)), 201);
      if (path.length === 2 && method === "PATCH") return json(await templates(db, actor, await parseBody(request), undefined, action));
      if (path.length === 2 && method === "DELETE") return json(await templates(db, actor, undefined, action));
      missing();
    }
    if (id === "requests") {
      if (method === "POST" && path.length === 1) {
        const saved = await saveRequest(db, actor, await parseBody(request), undefined, (taskId, useGemini) => {
          const advisor = useGemini ? intakeAdvisor(sample=>sampleServer(db,{channel:"intake",...sample}), actor.userId) : undefined;
          after(() => runHayate(db, actor, taskId, advisor));
        });
        return json(saved, 201);
      }
      if (method === "PATCH" && path.length === 2)
        return json(
          await saveRequest(db, actor, await parseBody(request), action),
        );
      if (method === "DELETE" && path.length === 2)
        return json(await deleteRequest(db, actor, action, await parseBody(request)));
      missing();
    }
    if (id === "search" && path.length === 1 && method === "POST")
      return json(await searchHistory(db,actor,await parseBody(request)));
    if (id === "snooze" && path.length === 1 && method === "POST")
      return json(await snoozeQuestion(db, actor, await parseBody(request)));
    if (id === "todo-notices" && path.length === 1 && method === "POST")
      return json(await markTodoNoticeRead(db, actor, await parseBody(request)));
    if (id === "notifications" && action === "channels" && path.length === 2) {
      if (method === "GET") return json(await channelPreferences(db, actor));
      if (method === "PATCH")
        return json(await setChannelPreference(db, actor, await parseBody(request)));
      missing();
    }
    if (id === "notifications" && path.length === 1) {
      if (method === "GET") return json(await preferences(db, actor));
      if (method === "PATCH")
        return json(await setPreference(db, actor, await parseBody(request)));
      missing();
    }
    if (id === "invitations" && action === "accept" && path.length === 2 && method === "POST") {
      if (!actor.userId || !sessionUser) forbidden();
      return json(await acceptInviteToken(db, actor, await parseBody(request), sessionUser));
    }
    if (id === "projects" && path.length >= 3) {
      if (!actor.userId) forbidden();
      const projectId = path[1]!;
      const sub = path[2]!;
      const subId = path[3];
      if (sub === "tags") {
        if (method === "POST" && path.length === 3)
          return json(await saveProjectTag(db, actor, projectId, await parseBody(request)), 201);
        if (method === "PATCH" && path.length === 4 && subId)
          return json(await saveProjectTag(db, actor, projectId, await parseBody(request), subId));
        if (method === "DELETE" && path.length === 4 && subId)
          return json(await deleteProjectTag(db, actor, projectId, subId));
        missing();
      }
      const origin = new URL(process.env.BETTER_AUTH_URL!).origin;
      if (sub === "sharing" && path.length === 3 && method === "GET") {
        return json(await getProjectSharing(db, actor, projectId));
      }
      if (sub === "invitations" && path.length === 3 && method === "POST") {
        let sendMail: InviteMailSender | undefined;
        try {
          sendMail = notificationMailer();
        } catch {
          // Local environments without TAKA_LOCAL_MAIL still return the invite URL.
        }
        return json(
          await createEmailInvitation(db, actor, projectId, await parseBody(request), {
            origin,
            sendMail,
          }),
          201,
        );
      }
      if (sub === "invitations" && path.length === 4 && subId && method === "DELETE") {
        return json(await revokeEmailInvitation(db, actor, projectId, subId));
      }
      if (sub === "invite-links" && path.length === 3 && method === "POST") {
        return json(
          await createInviteLink(db, actor, projectId, await parseBody(request), { origin }),
          201,
        );
      }
      if (sub === "invite-links" && path.length === 4 && subId && method === "DELETE") {
        return json(await revokeInviteLink(db, actor, projectId, subId));
      }
      if (sub === "members" && path.length === 4 && subId && method === "PATCH") {
        return json(
          await updateMemberRole(db, actor, projectId, subId, await parseBody(request)),
        );
      }
      if (sub === "members" && path.length === 4 && subId && method === "DELETE") {
        return json(await removeMember(db, actor, projectId, subId));
      }
      if (sub === "leave" && path.length === 3 && method === "POST") {
        return json(await leaveProject(db, actor, projectId));
      }
      if (sub === "preferences" && path.length === 3 && method === "PATCH") {
        return json(await updateProjectPreferences(db, actor, projectId, await parseBody(request)));
      }
      missing();
    }
    if (action === "memos" && id) {
      if (!actor.userId) forbidden();
      if (path.length === 2 && method === "GET") {
        return json(await listTaskMemos(db, actor, id));
      }
      if (path.length === 2 && method === "POST") {
        return json(await createTaskMemo(db, actor, id, await parseBody(request)), 201);
      }
      if (path.length === 3 && path[2] === "read" && method === "POST") {
        return json(await markTaskMemosRead(db, actor, id));
      }
      missing();
    }
    if (method === "GET") {
      if (!path.length)
        return json({
          tasks: await listTasks(db, actor, new URL(request.url).searchParams),
        });
      if (path.length === 1 && id === "projects")
        return json({ projects: await listProjects(db, actor) });
      if (path.length === 1) {
        if (id === "board") {
          const env = hayateEnv();
          const payload = JSON.stringify({
            ...await boardSnapshot(db, actor),
            geminiBoardId: intakeAdvisor() ? actor.boardId : undefined,
            hayateUsesGemini: hayateAvailable(env),
            hayateUsesLiveVoice: liveGatewayAvailable(env),
          });
          const tagBody = `"${createHash("sha256").update(payload).digest("base64url").slice(0, 22)}"`;
          const etag = `W/${tagBody}`;
          const ifNoneMatch = request.headers.get("if-none-match");
          if (
            ifNoneMatch &&
            ifNoneMatch.split(",").some((part) => part.trim().replace(/^W\//, "") === tagBody)
          ) {
            return new Response(null, {
              status: 304,
              headers: {
                "Cache-Control": "private, no-store",
                ETag: etag,
              },
            });
          }
          return new Response(payload, {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "private, no-store",
              ETag: etag,
            },
          });
        }
        return json(
          actor.userId
            ? await ownerTaskDetail(db, actor, id)
            : await detail(db, actor, id),
        );
      }
      missing();
    }
    const input = method === "DELETE" ? {} : await parseBody(request);
    if (method === "POST" && action === "work" && path.length === 2)
      return json(await changeWork(db, actor, id, input));
    if (method === "POST" && action === "proposals" && path.length === 4 && path[3] === "decision")
      return json(await decideWork(db, actor, id, path[2], input));
    if (id === "agents" || id === "projects")
      return json(await manage(db, actor, path, method, input));
    if (method === "POST" && path.length === 4 && action === "followups" && path[3] === "decision")
      return json(await decideFollowup(db, actor, id, path[2], input));
    if (method === "POST" && path.length === 2 && id === "duplicates" && action === "suggest")
      return json(await suggestDuplicates(db, actor, input));
    if (method === "POST" && path.length === 1 && id === "bulk")
      return json(await bulkUpdateTasks(db, actor, input));
    if (method === "POST" && path.length === 0)
      return json(await writeTask(db, actor, input), 201);
    if (method === "PATCH" && path.length === 2 && action === "assignment")
      return json(await assignTask(db, actor, id, input));
    if (method === "PATCH" && path.length === 2 && action === "tags")
      return json(await updateTaskTags(db, actor, id, input));
    if (method === "PATCH" && path.length === 2 && action === "duplicates")
      return json(await saveDuplicate(db, actor, id, input));
    if (method === "PATCH" && path.length === 1)
      return json(await writeTask(db, actor, input, id));
    if (method === "POST" && path.length === 2 && action === "owner-complete")
      return json(await completeOwnTask(db, actor, id, input));
    if (
      method === "POST" &&
      path.length === 2 &&
      (action === "cancel" || action === "retry")
    )
      return json(await controlTask(db, actor, id, action, input));
    if (method === "POST" && path.length === 2) {
      const recorded = await recordEvent(db, actor, id, action, input,
        action === "replies" && input.revisionImage !== undefined ? getAttachmentBucket() : undefined);
      if (action === "complete") {
        const env = hayateEnv();
        after(async () => {
          await runInstructionLearningForTask(db, id, env, {
            observe: (sample) => sampleServer(db, { channel: "instruction_learning", ...sample }),
          });
        });
      }
      return json(recorded);
    }
    missing();
  } catch (error) {
    if (error instanceof PushError) {
      trace.reason = error.code;
      return json({ error: error.message, code: error.code }, error.status);
    }
    if (error instanceof TaskError)
      return json(
        trace.reason === "AI_USER_RATE_LIMITED"
          ? { error: error.message, code: "AI_USER_RATE_LIMITED" }
          : { error: error.message },
        error.status,
        trace.reason === "AI_USER_RATE_LIMITED" ? { "Retry-After": "60" } : undefined,
      );
    if (taskErrorStatus(error) === 400)
      return json(
        {
          error:
            "親・先行タスクを確認してください。循環する関係や無効なタスクは指定できません。",
        },
        400,
      );
    if (taskErrorStatus(error) === 409)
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
