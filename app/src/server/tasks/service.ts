import { snooze } from "../db/schema/snooze.ts";
import { gt } from "drizzle-orm";
import { workDetail } from "./collaboration.ts";
import { briefSchema, briefText, reportSchema, reportText } from "@taka/mcp/authoring";
import { questionTypeSchema, replyOptionsSchema, validQuestion } from "@taka/mcp/reply-options";
import { listSchedules } from "../schedules/service.ts";
import { jstDate, dayStart, HOUR } from "../schedules/clock.ts";
import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNull,
  isNotNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { mcpGrant } from "../db/schema/oauth.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, agentCredential, project } from "../db/schema/board.ts";
import {
  task,
  taskState,
  taskEvent,
  taskCandidate,
  priorities,
} from "../db/schema/task.ts";
import { taskNumber } from "../db/schema/task-number.ts";
import type { Actor } from "./identity.ts";
import { readyPrerequisites } from "./dependency-readiness.ts";
import { listTodoNotices } from "./todo-notices.ts";
import { ownPendingReply } from "./inbox.ts";
import {
  artifact,
  bad,
  conflict,
  fields,
  forbidden,
  missing,
  value,
  TaskError,
  type Input,
} from "./validation.ts";

const statusNames = [
  "pending",
  "in_progress",
  "waiting_for_input",
  "completed",
  "cancelled",
] as const;

export async function listTasks(
  db: TaskDatabase,
  actor: Actor,
  params: URLSearchParams,
  id?: string,
  includeBoardCompletion = false,
) {
  const status = params.get("status");
  const assignee = params.get("agentId");
  const tag = params.get("projectId");
  const search = params.get("q")?.trim();
  const claimable = params.get("claimable_only");
  const assigned = params.get("assigned_only");
  if (assigned !== null && assigned !== "true" && assigned !== "false") bad();
  if (assigned === "true" && !actor.agentId) forbidden();
  const mine = params.get("mine_only");
  if (mine !== null && mine !== "true" && mine !== "false") bad();
  if (mine === "true" && !actor.agentId) forbidden();
  const awaiting = params.get("awaiting_agent_only");
  if (awaiting !== null && awaiting !== "true" && awaiting !== "false") bad();
  if (awaiting === "true" && !actor.agentId) forbidden();
  if (status && !statusNames.some((s) => s === status)) bad();
  if (claimable !== null && claimable !== "true" && claimable !== "false")
    bad();
  const priority = params.get("priority");
  const parentId = params.get("parentId");
  if (priority && !priorities.some((p) => p === priority)) bad();
  const reservedAgent = alias(agent, "reserved_agent");
  const eligible = and(
    sql`NOT EXISTS (SELECT 1 FROM task_blocker WHERE task_id=${task.id})`,
    sql`${taskCandidate.taskId} IS NOT NULL`,
    or(eq(task.intake, false), isNotNull(task.assignedAgentId)),
    or(isNull(task.scheduledAt), lte(task.scheduledAt, new Date())),
    actor.agentId
      ? or(
          assigned === "true" ? undefined : isNull(task.assignedAgentId),
          eq(task.assignedAgentId, actor.agentId),
        )
      : undefined,
  );
  const items = await db
    .select({
      id: task.id,
      priority: task.priority,
      dueOn: task.dueOn,
      parentId: task.parentId,
      dependencyIds: task.dependencyIds,
      cancelledAt: task.cancelledAt,
      retryOf: task.retryOf,
      blockedBy: sql<
        string[]
      >`(SELECT json_group_array(prerequisite) FROM task_blocker WHERE task_id=${task.id})`.mapWith(
        JSON.parse,
      ),
      childIds: sql<
        string[]
      >`(SELECT json_group_array(c.id) FROM task c WHERE c.parent_id=${task.id})`.mapWith(
        JSON.parse,
      ),
      retryId: sql<
        string | null
      >`(SELECT r.id FROM task r WHERE r.retry_of=${task.id})`,
      title: task.title,
      description: task.description,
      structuredBrief: task.structuredBrief,
      createdAt: task.createdAt,
      createdBy: task.createdBy,
      requestUpdatedAt: task.requestUpdatedAt,
      intake: task.intake,
      quickRequest: task.quickRequest,
      quickProjectLocked: task.quickProjectLocked,
      quickProjectReason: task.quickProjectReason,
      intakeRoutingReason: task.intakeRoutingReason,
      scheduleId: task.scheduleId,
      scheduledAt: task.scheduledAt,
      projectId: task.projectId,
      projectName: project.name,
      status: taskState.status,
      version: taskState.version,
      paused: taskState.paused,
      controlKind: taskState.controlKind,
      stallAt: taskState.stallAt,
      pendingProposal: sql<number>`EXISTS (SELECT 1 FROM work_proposal p WHERE p.task_id=${task.id} AND p.decision IS NULL)`.mapWith(Boolean),
      ...(actor.userId ? {
        hayateDecision: task.hayateDecision,
        hayate: sql<"classifying" | "manual" | null>`CASE WHEN ${task.hayateUntil} IS NOT NULL AND ${taskState.status} = 'pending'
          AND ${task.assignedAgentId} IS NULL THEN CASE WHEN ${task.hayateUntil} > ${Date.now()} THEN 'classifying' ELSE 'manual' END END`,
        pendingFollowup: sql<number>`EXISTS (SELECT 1 FROM followup_proposal f WHERE f.source_id=${task.id} AND f.decision IS NULL)`.mapWith(Boolean),
        artifactCount: sql<number>`(SELECT count(*) FROM task_attachment f WHERE f.task_id=${task.id} AND f.board_id=${task.boardId} AND f.submitted_by IS NOT NULL)`,
      } : {}),
      updatedAt: taskState.updatedAt,
      agentId: taskState.assigneeId,
      assignedAgentId: sql<string | null>`CASE WHEN ${taskState.status} = 'pending' THEN ${task.assignedAgentId} END`,
      assignedAgentName: sql<string | null>`CASE WHEN ${taskState.status} = 'pending' THEN ${reservedAgent.name} END`,
      assignmentVersion: task.assignmentVersion,
      agentName: agent.name,
      latestKind: taskState.latestKind,
      latestEventId: taskState.latestEventId,
      message: taskEvent.body,
      structuredReport: taskEvent.structuredReport,
      replyOptions: taskEvent.replyOptions,
      questionType: taskEvent.questionType,
      reviewDecision: taskEvent.reviewDecision,
      permissionDecision: taskEvent.permissionDecision,
      reviewRequired: taskEvent.reviewRequired,
      artifactUrl: taskEvent.artifactUrl,
      ...(includeBoardCompletion
        ? {
            flowStep: task.flowStep,
            // Use the revision that generated this occurrence, even after a plan edit.
            runWorkflow: sql<string | null>`(SELECT r.workflow FROM schedule_revision r
              WHERE r.schedule_id=${task.scheduleId} AND r.effective_at=${task.revisionAt})`.mapWith(JSON.parse),
            number: sql<number | null>`(SELECT ${taskNumber.number} FROM ${taskNumber} WHERE ${taskNumber.taskId} = ${task.id} AND ${taskNumber.boardId} = ${task.boardId})`,
            // The terminal event, not task creation, edits, or state timestamps.
            completedAt: sql<Date | null>`CASE WHEN ${taskEvent.kind} = 'complete' THEN ${taskEvent.occurredAt} END`.mapWith(taskEvent.occurredAt),
          }
        : {}),
    })
    .from(task)
    .innerJoin(taskState, eq(task.id, taskState.taskId))
    .leftJoin(taskCandidate, eq(taskCandidate.taskId, task.id))
    .leftJoin(taskEvent, eq(taskEvent.id, taskState.latestEventId))
    .leftJoin(agent, eq(agent.id, taskState.assigneeId))
    .leftJoin(reservedAgent, eq(reservedAgent.id, task.assignedAgentId))
    .leftJoin(project, eq(project.id, task.projectId))
    .where(
      and(
        eq(task.boardId, actor.boardId),
        id ? eq(task.id, id) : undefined,
        // Hide withdrawn pending occurrences without hiding started work or upcoming slots.
        or(
          ne(taskState.status, "pending"),
          sql`${taskCandidate.taskId} IS NOT NULL`,
        ),
        assigned === "true" || claimable === "true" ? eligible : undefined,
        mine === "true" && actor.agentId ? eq(taskState.assigneeId, actor.agentId) : undefined,
        awaiting === "true" ? ownPendingReply(actor) : undefined,
        status
          ? eq(taskState.status, status as (typeof statusNames)[number])
          : undefined,
        priority
          ? eq(task.priority, priority as (typeof priorities)[number])
          : undefined,
        parentId ? eq(task.parentId, parentId) : undefined,
        assignee
          ? or(
              eq(taskState.assigneeId, assignee),
              and(eq(taskState.status, "pending"), eq(task.assignedAgentId, assignee)),
            )
          : undefined,
        tag ? eq(task.projectId, tag) : undefined,
        search
          ? sql`(instr(lower(${task.title} || ' ' || ${task.description}),lower(${search})) > 0 or exists (
              select 1 from task_event history where history.task_id = ${task.id}
              and instr(lower(history.body),lower(${search})) > 0))`
          : undefined,
      ),
    )
    .orderBy(
      sql`CASE ${task.priority} WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`,
      sql`${task.dueOn} IS NULL`,
      asc(task.dueOn),
      desc(taskState.updatedAt),
      asc(task.id),
    );
  const now = new Date();
  const today = jstDate(now);
  return items.map((item) => ({
    ...item,
    ...(actor.agentId ? {
      isAssignee: item.agentId === actor.agentId,
      isAssignedToMe: item.assignedAgentId === actor.agentId,
    } : {}),
    resumeOverdue: item.status === "waiting_for_input" && item.latestKind === "reply" &&
      !item.pendingProposal && now.getTime() >= item.updatedAt.getTime() + HOUR,
    taskOrigin: item.scheduleId === null
      ? ("one_off" as const)
      : ("scheduled_occurrence" as const),
    overdue:
      !!item.dueOn &&
      item.dueOn < today &&
      item.status !== "completed" &&
      item.status !== "cancelled",
    stalled: isStalled(item, now),
  }));
}

export function isStalled(
  item: { status: string; latestKind: string | null; updatedAt: Date; pendingProposal?: boolean; paused?: boolean; stallAt?: Date | null },
  now: Date,
) {
  return (
    item.status === "in_progress" &&
    !item.pendingProposal && !item.paused && now.getTime() >= (item.stallAt?.getTime() ?? item.updatedAt.getTime() + HOUR)
  );
}

export async function detail(db: TaskDatabase, actor: Actor, id: string) {
  if (actor.agentId && /^#[1-9][0-9]*$/.test(id)) {
    const number = Number(id.slice(1));
    if (!Number.isSafeInteger(number)) bad();
    const [found] = await db.select({id:taskNumber.taskId}).from(taskNumber)
      .where(and(eq(taskNumber.boardId, actor.boardId), eq(taskNumber.number, number)));
    if (!found) missing();
    id = found.id;
  }
  const [item] = await listTasks(db, actor, new URLSearchParams(), id);
  if (!item) missing();
  // A concurrent event belongs to the next version, not this snapshot.
  const events = await db
    .select()
    .from(taskEvent)
    .where(and(eq(taskEvent.taskId, id), lte(taskEvent.sequence, item.version)))
    .orderBy(asc(taskEvent.sequence));
  const [prefs] = item.projectId ? await db.select({ defaults: project.defaults }).from(project)
    .where(and(eq(project.boardId, actor.boardId), eq(project.id, item.projectId))) : [];
  const defaults = prefs?.defaults;
  return { ...item, events, ...await workDetail(db, actor, item),
    ...(defaults ? {projectGuidance: {instructions: defaults.instructions}} : {}) };

}

export function listProjects(db: TaskDatabase, { boardId, userId }: Actor) {
  return db
    .select({ id: project.id, name: project.name, color: project.color, ...(userId ? {defaults:project.defaults} : {}) })
    .from(project)
    .where(and(eq(project.boardId, boardId), isNull(project.archivedAt)))
    .orderBy(asc(project.createdAt));
}

export async function searchHistory(db:TaskDatabase, actor:Actor, input:Input) {
  if (!actor.userId) forbidden();
  fields(input,"q");
  const q = value(input.q,500);
  const matches = await db.select({id:task.id}).from(task)
    .innerJoin(taskEvent,eq(taskEvent.taskId,task.id))
    .where(and(eq(task.boardId,actor.boardId),sql`instr(lower(${taskEvent.body}),lower(${q})) > 0`));
  return [...new Set(matches.map(row => row.id))];
}

export async function snoozeQuestion(db: TaskDatabase, actor: Actor, input: Input) {
  if (!actor.userId) forbidden();
  fields(input, "questionId", "until");
  const questionId = value(input.questionId, 128);
  const until = input.until;
  if (until !== null && (typeof until !== "number" || !Number.isSafeInteger(until)
    || until <= Date.now() || until > 253402300799999)) bad();
  const [current] = await db.select({ id: taskState.taskId }).from(taskState).where(and(
    eq(taskState.boardId, actor.boardId), eq(taskState.latestKind, "question"),
    eq(taskState.latestEventId, questionId), eq(taskState.status, "waiting_for_input"),
  ));
  if (!current) conflict();
  // A concurrent reply makes the old question invisible, never hiding its successor.
  if (until === null) await db.delete(snooze).where(eq(snooze.questionId, questionId));
  else await db.insert(snooze).values({ questionId, until: new Date(until) })
    .onConflictDoUpdate({ target: snooze.questionId, set: { until: new Date(until) } });
  return { questionId, until };
}

export async function boardSnapshot(db: TaskDatabase, actor: Actor) {
  if (!actor.userId) forbidden();
  const { boardId } = actor;
  const question = alias(taskEvent, "question");
  const tasks = await listTasks(db, actor, new URLSearchParams(), undefined, true);
  const agents = await db
    .select({
      id: agent.id,
      name: agent.name,
      manageProjects: agent.manageProjects,
      routeIntake: agent.routeIntake,
      lastPatrolAt: agent.lastPatrolAt,
      oauthName: mcpGrant.clientName,
      oauthExpiresAt: mcpGrant.expiresAt,
      oauthUsedAt: mcpGrant.lastUsedAt,
      lastUsedAt: agentCredential.lastUsedAt,
      expiresAt: agentCredential.expiresAt,
      revokedAt: agentCredential.revokedAt,
    })
    .from(agent)
    .leftJoin(
      mcpGrant,
      and(eq(mcpGrant.agentId, agent.id), isNotNull(mcpGrant.accessHash)),
    )
    .leftJoin(agentCredential, eq(agentCredential.id, agent.id))
    .where(and(eq(agent.boardId, boardId), isNull(agent.disabledAt)))
    .orderBy(asc(agent.createdAt), asc(agent.id));
  const projects = await listProjects(db, actor);
  const replies = await db
    .select({
      taskId: taskEvent.taskId,
      question: question.body,
      askedAt: question.occurredAt,
      body: taskEvent.body,
      reviewDecision: taskEvent.reviewDecision,
      permissionDecision: taskEvent.permissionDecision,
      reviewRequired: taskEvent.reviewRequired,
      sequence: taskEvent.sequence,
    })
    .from(taskEvent)
    .innerJoin(task, eq(task.id, taskEvent.taskId))
    .innerJoin(question, eq(question.id, taskEvent.questionId))
    .where(and(eq(task.boardId, boardId), eq(taskEvent.kind, "reply")))
    .orderBy(desc(taskEvent.occurredAt));
  const reports = await db
    .select({
      taskId: taskEvent.taskId,
      at: taskEvent.occurredAt,
      body: taskEvent.body,
      sequence: taskEvent.sequence,
    })
    .from(taskState)
    .innerJoin(taskEvent, eq(taskEvent.taskId, taskState.taskId))
    .where(
      and(
        eq(taskState.boardId, boardId),
        eq(taskState.latestKind, "question"),
        eq(taskState.status, "waiting_for_input"),
        inArray(taskEvent.kind, ["progress", "resume"]),
        sql`${taskEvent.sequence} >= ${taskState.version} - 2`,
      ),
    )
    .orderBy(asc(taskEvent.sequence));
  const now = new Date();
  const schedules = await listSchedules(db, actor, undefined, now);
  return {
    tasks,
    boardId,
    snoozed: await db.select({ questionId: snooze.questionId, until: snooze.until })
      .from(taskState).innerJoin(snooze, eq(snooze.questionId, taskState.latestEventId))
      .where(and(eq(taskState.boardId, boardId), eq(taskState.latestKind, "question"),
        eq(taskState.status, "waiting_for_input"), gt(snooze.until, now))),
    readyPrerequisites: readyPrerequisites(tasks, agents, now),
    agents: agents.map((a) => {
      const lastSeenAt = [a.lastUsedAt, a.oauthUsedAt].reduce<Date | null>(
        (last, v) => (v && (!last || v > last) ? v : last),
        null,
      );
      const connected =
        (!a.revokedAt && a.expiresAt && a.expiresAt > now) ||
        (a.oauthExpiresAt && a.oauthExpiresAt > now);
      return {
        ...a,
        lastSeenAt,
        connected: Boolean(connected),
        recentlyActive: Boolean(
          connected &&
          lastSeenAt &&
          now.getTime() - lastSeenAt.getTime() < 5 * 60_000,
        ),
      };
    }),
    projects,
    replies,
    reports,
    schedules,
    todoNotices: await listTodoNotices(db, actor, now),
    today: jstDate(now),
  };
}

const planFields = ["priority", "dueOn", "parentId", "dependencyIds"];

export async function writeTask(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  id?: string,
) {
  if (!actor.agentId) forbidden();
  fields(input, "title", "description", "brief", "projectId", ...planFields);
  const attrs = await taskFields(db, actor, input, !!id);
  if (!id) {
    const taskId = randomUUID();
    await db.insert(task).values({
      id: taskId,
      boardId: actor.boardId,
      createdBy: actor.agentId,
      createdAt: new Date(),
      title: attrs.title!,
      description: attrs.description!,
      ...attrs,
    });
    return detail(db, actor, taskId);
  }
  if (!Object.keys(attrs).length) bad();
  const [current] = await listTasks(db, actor, new URLSearchParams(), id);
  if (!current) missing();
  if (current.paused) conflict();
  if ((current.agentId ?? current.createdBy) !== actor.agentId) forbidden();
  // Scope and findings belong in progress reports; preserve the human's brief.
  if (current.intake && ("title" in attrs || "description" in attrs))
    forbidden();
  if (current.quickRequest && "projectId" in attrs)
    throw new TaskError(403, "ざっくり依頼の分類は受付の振り分け、または所有者の依頼編集から変更してください。");
  if (current.status === "completed" || current.status === "cancelled")
    conflict();
  if (
    current.status !== "pending" &&
    ("parentId" in attrs || "dependencyIds" in attrs)
  )
    conflict();
  const [updated] = await db
    .update(task)
    .set(attrs)
    .where(
      and(
        eq(task.boardId, actor.boardId),
        eq(task.id, id),
        sql`(SELECT version FROM task_state WHERE task_id = ${task.id}) = ${current.version}`,
      ),
    )
    .returning({ id: task.id });
  if (!updated) conflict();
  return detail(db, actor, id);
}

export async function assignTask(
  db: TaskDatabase,
  actor: Actor,
  id: string,
  input: Input,
) {
  if (!actor.userId) forbidden();
  fields(input, "agentId", "assignmentVersion");
  const target = input.agentId === null ? null : value(input.agentId, 128);
  const version = Number(input.assignmentVersion);
  if (typeof input.assignmentVersion !== "number" || !Number.isSafeInteger(version) || version < 0)
    bad("最新の担当設定を確認してください。");
  const current = await detail(db, actor, id);
  if (current.status !== "pending" || current.assignmentVersion !== version) conflict();
  const eligibleAgent = target
    ? db.select({ id: agent.id }).from(agent).where(and(
        eq(agent.id, target), eq(agent.boardId, actor.boardId), isNull(agent.disabledAt),
      ))
    : null;
  if (eligibleAgent && !(await eligibleAgent).length) missing();
  const [updated] = await db.update(task).set({
    assignedAgentId: target,
    hayateUntil: null,
    intakeRoutingReason: sql`CASE WHEN ${task.assignedAgentId} IS ${target} THEN ${task.intakeRoutingReason} ELSE NULL END`,
    assignmentVersion: sql`${task.assignmentVersion} + 1`,
  }).where(and(
    eq(task.id, id), eq(task.boardId, actor.boardId),
    eq(task.assignmentVersion, version), isNull(task.cancelledAt),
    exists(db.select({ id: taskCandidate.taskId }).from(taskCandidate).where(eq(taskCandidate.taskId, id))),
    sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${id})`,
    eligibleAgent ? exists(eligibleAgent) : undefined,
  )).returning({ id: task.id });
  if (!updated) conflict();
  return detail(db, actor, id);
}

const actions = {
  claim: "claim",
  progress: "progress",
  questions: "question",
  replies: "reply",
  resume: "resume",
  complete: "complete",
} as const;
export async function recordEvent(
  db: TaskDatabase,
  actor: Actor,
  id: string,
  action: string,
  input: Input,
) {
  if (!Object.hasOwn(actions, action)) missing();
  const kind = actions[action as keyof typeof actions];
  if ((kind === "reply") !== Boolean(actor.userId)) forbidden();
  fields(
    input,
    "version",
    ...(kind === "claim" ? ["assignedOnly"] : ["message"]),
    ...(!["claim", "reply"].includes(kind) ? ["report"] : []),
    ...(kind === "reply" ? ["questionId", "reviewDecision", "permissionDecision"] : []),
    ...(kind === "question" ? ["replyOptions", "reviewRequired", "questionType"] : []),
    ...(kind === "complete" ? ["artifactUrl"] : []),
    ...(kind === "progress" || kind === "resume" ? ["nextUpdateMinutes"] : []),
  );
  const [current] = await listTasks(db, actor, new URLSearchParams(), id);
  if (!current) missing();
  if (current.paused) throw new TaskError(409, "一時停止中です。");
  if (current.status === "cancelled")
    throw new TaskError(409, "このタスクは中止されました。");
  if (input.assignedOnly !== undefined && typeof input.assignedOnly !== "boolean") bad();
  if (input.assignedOnly && !current.isAssignedToMe)
    throw new TaskError(409, "自分宛ての未着手タスクではありません。担当を確認してください。");
  if (kind === "claim" && current.intake && current.status === "pending" && !current.assignedAgentId)
    throw new TaskError(409, "受付中です。先に担当 AI を指定してください。");
  if (kind === "claim" && current.assignedAgentId && current.assignedAgentId !== actor.agentId)
    throw new TaskError(409, "別の AI が担当に指定されています。");
  if (kind === "claim" && current.blockedBy.length)
    throw new TaskError(409, "先行タスクの完了を待ってください。");
  if (kind !== "claim" && actor.agentId && current.agentId !== actor.agentId)
    forbidden();
  const version = kind === "claim" ? (input.version ?? 0) : input.version;
  if (!Number.isSafeInteger(version)) bad("version を指定してください。");
  if (version !== current.version) conflict();
  if (input.reviewRequired !== undefined && typeof input.reviewRequired !== "boolean")
    bad("reviewRequired は true または false を指定してください。");
  const approvedResult = sql`SELECT question_id FROM completion_review WHERE task_id = ${id} AND version = ${current.version}`;
  const reviewed = kind === "complete" && await db.select({ id: taskEvent.id }).from(taskEvent)
    .where(and(eq(taskEvent.taskId, id), eq(taskEvent.reviewRequired, true))).limit(1).then((rows) => rows.length > 0);
  if (reviewed && !(await db.select({ id: taskEvent.id }).from(taskEvent)
      .where(sql`${taskEvent.id} = (${approvedResult})`).limit(1)).length)
    throw new TaskError(409, "現在の成果を確認依頼し、所有者の承認後に再開してください。");
  const options = replyOptionsSchema.optional().safeParse(input.replyOptions);
  if (!options.success)
    bad(
      "返信候補は重複しない1行の文章を1〜4件、各80文字以内で指定してください。",
    );
  const type = questionTypeSchema.optional().safeParse(input.questionType);
  if (!type.success || !validQuestion(type.data, options.data, input.reviewRequired === true))
    bad("質問の種類と返信候補・成果確認の組み合わせを確認してください。");
  const permission = input.permissionDecision;
  if (permission !== undefined && permission !== "allow" && permission !== "deny")
    bad("実行の判断は allow または deny を指定してください。");
  const decision = input.reviewDecision;
  if (kind === "reply") {
    if ((current.questionType === "permission") !== (permission !== undefined))
      bad("実行許可の質問には許可または拒否を選択してください。");
    if (current.questionType && (current.questionType === "review") !== (decision !== undefined))
      bad("成果確認の質問には承認または修正依頼を選択してください。");
  }
  if (decision !== undefined && decision !== "approve" && decision !== "request_changes")
    bad("確認結果は approve または request_changes を指定してください。");
  if (input.report !== undefined && input.message !== undefined)
    bad("message と report はどちらか一方を指定してください。");
  if (input.report !== undefined && input.artifactUrl !== undefined)
    bad("report を使う場合は成果物を report.links に入れてください。");
  const report = reportSchema.optional().safeParse(input.report);
  if (!report.success) bad("report: " + report.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join(" / "));
  const withoutNote = input.message === undefined ||
    (typeof input.message === "string" && !input.message.trim());
  const decisionLabel = permission === "allow" ? "許可" : permission === "deny" ? "拒否"
    : decision === "approve" ? "承認" : "修正依頼";
  const body = kind === "claim"
    ? null
    : report.data ? reportText(report.data)
    : (decision || permission) && withoutNote ? decisionLabel : value(input.message, 5000);
  const minutes = input.nextUpdateMinutes;
  if (minutes !== undefined && (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 5 || minutes > 60)) bad();
  const artifactUrl = artifact(input.artifactUrl);
  await db.insert(taskEvent).values({
    nextUpdateMinutes: minutes,
    id: randomUUID(),
    taskId: id,
    sequence: current.version + 1,
    kind,
    occurredAt: new Date(),
    // A release can race the read above. Resolve the same authenticated
    // agent inside INSERT. A miss yields NULL and validate_task_event aborts.
    agentId: input.assignedOnly
      ? sql`(SELECT assigned_agent_id FROM task WHERE id = ${id} AND assigned_agent_id = ${actor.agentId})`
      : actor.agentId,
    userId: actor.userId,
    questionId: kind === "reply" ? value(input.questionId, 128) : null,
    body: reviewed ? sql`(SELECT body FROM task_event WHERE id = (${approvedResult}))` : body,
    structuredReport: reviewed
      ? sql`(SELECT structured_report FROM task_event WHERE id = (${approvedResult}))` : report.data,
    reviewRequired: input.reviewRequired === true,
    questionType: type.data,
    permissionDecision: permission,
    replyOptions: options.data,
    reviewDecision: decision,
    artifactUrl: reviewed ? null : artifactUrl,
  });
  return detail(db, actor, id);
}

async function taskFields(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  partial: boolean,
) {
  const attrs: Partial<typeof task.$inferInsert> = {};
  if ("title" in input || !partial) attrs.title = value(input.title, 160);
  if (input.brief !== undefined && input.description !== undefined)
    bad("description と brief はどちらか一方を指定してください。");
  if (input.brief !== undefined) {
    const brief = briefSchema.safeParse(input.brief);
    if (!brief.success) bad("brief: " + brief.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join(" / "));
    attrs.structuredBrief = brief.data;
    attrs.description = briefText(brief.data);
  } else if ("description" in input || !partial) {
    attrs.description = value(input.description ?? "", 10000, true);
    attrs.structuredBrief = null;
  }
  if ("projectId" in input) {
    const tag = input.projectId === null ? null : value(input.projectId, 128);
    if (tag) {
      const [found] = await db
        .select({ id: project.id })
        .from(project)
        .where(
          and(
            eq(project.boardId, actor.boardId),
            eq(project.id, tag),
            isNull(project.archivedAt),
          ),
        );
      if (!found) missing();
    }
    attrs.projectId = tag;
  }
  if ("priority" in input) {
    const priority = priorities.find((p) => p === input.priority);
    if (!priority) bad();
    attrs.priority = priority;
  }
  if ("dueOn" in input) {
    attrs.dueOn = input.dueOn === null ? null : value(input.dueOn, 10);
    if (attrs.dueOn !== null) dayStart(attrs.dueOn);
  }
  if ("parentId" in input)
    attrs.parentId =
      input.parentId === null ? null : value(input.parentId, 128);
  if ("dependencyIds" in input) {
    if (!Array.isArray(input.dependencyIds)) bad();
    const ids = input.dependencyIds.map((x) => value(x, 128)).sort();
    if (new Set(ids).size !== ids.length) bad("先行タスクが重複しています。");
    attrs.dependencyIds = ids;
  }
  return attrs;
}

// Browser requests use their own idempotency key. Only the board owner can
// revise them, and only before the first event fixes the assignee.
export async function saveRequest(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  id?: string,
  onQuickCreated?: (id: string, useGemini: boolean) => void,
) {
  if (!actor.userId) forbidden();
  const { boardId } = actor;
  const quick = !id && Object.hasOwn(input, "quickText");
  // Legacy QUICK clients omitted the choice and still route automatically.
  const autoAssign = quick && input.autoAssign !== false && input.assignedAgentId == null;
  const useGemini = autoAssign && Object.hasOwn(input, "geminiBoardId");
  if (quick) {
    fields(input, "quickText", "requestId", "geminiBoardId", "assignedAgentId", "autoAssign");
    if ("autoAssign" in input && typeof input.autoAssign !== "boolean") bad();
    if (useGemini && input.geminiBoardId !== boardId) bad();
    const text = value(input.quickText, 10000);
    // Preserve the full brief; use only the first line as a readable title.
    const title = text.split(/\r?\n|\r|\u2028|\u2029/, 1)[0].trim()
      .slice(0, 160).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    input = { requestId: input.requestId, title, description: text, intake: autoAssign, assignedAgentId: input.assignedAgentId };
  }
  fields(
    input,
    "title",
    "description",
    "projectId",
    ...planFields,
    ...(id ? ["requestVersion", "keepUnclassified"] : ["requestId", "intake", "assignedAgentId"]),
  );
  const attrs = await taskFields(db, actor, input, !!id);
  if (!id) {
    if ("intake" in input && typeof input.intake !== "boolean") bad();
    const assignedAgentId = input.assignedAgentId == null ? null : value(input.assignedAgentId, 128);
    if (assignedAgentId) {
      if (!quick && input.intake) bad("受付方法と担当のどちらかを指定してください。");
      const [available] = await db.select({ id: agent.id }).from(agent).where(and(
        eq(agent.boardId, boardId), eq(agent.id, assignedAgentId), isNull(agent.disabledAt),
      ));
      if (!available) bad("有効な担当 AI を選択してください。");
    }
    const intake = input.intake === true;
    const requestId = value(input.requestId, 36);
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        requestId,
      )
    )
      bad();
    const now = new Date();
    const [created] = await db
      .insert(task)
      .values({
        id: randomUUID(),
        boardId,
        requestId,
        intake,
        quickRequest: quick,
        assignedAgentId,
        hayateUntil: autoAssign && onQuickCreated ? new Date(now.getTime() + 30_000) : null,
        hayateDecision: autoAssign && onQuickCreated
          ? { gemini: useGemini ? "waiting" : "off", reason: "" }
          : null,
        requestUpdatedAt: now,
        createdAt: now,
        title: attrs.title!,
        description: attrs.description!,
        ...attrs,
      })
      .onConflictDoNothing({ target: [task.boardId, task.requestId] })
      .returning({ id: task.id });
    if (created) {
      if (autoAssign) onQuickCreated?.(created.id, useGemini);
      return detail(db, actor, created.id);
    }
    const [saved] = await db
      .select()
      .from(task)
      .where(and(eq(task.boardId, boardId), eq(task.requestId, requestId)));
    if (
      !saved ||
      saved.title !== attrs.title ||
      saved.intake !== intake ||
      saved.quickRequest !== quick ||
      (assignedAgentId !== null && saved.assignedAgentId !== assignedAgentId) ||
      saved.description !== attrs.description ||
      (!quick && saved.projectId !== (attrs.projectId ?? null)) ||
      saved.priority !== (attrs.priority ?? "normal") ||
      saved.dueOn !== (attrs.dueOn ?? null) ||
      saved.parentId !== (attrs.parentId ?? null) ||
      JSON.stringify(saved.dependencyIds) !==
        JSON.stringify(attrs.dependencyIds ?? [])
    )
      throw new TaskError(
        409,
        "この依頼はすでに登録されています。タスク一覧で内容を確認してください。",
      );
    return detail(db, actor, saved.id);
  }
  if ("keepUnclassified" in input) {
    if (input.keepUnclassified !== true || ("projectId" in attrs && attrs.projectId !== null)) bad();
    const current = await detail(db, actor, id);
    if (!current.quickRequest) bad();
    attrs.projectId = null;
  }
  if ("projectId" in attrs) {
    // A user selecting or deliberately clearing a tag closes automatic categorization.
    attrs.quickProjectReason = null;
  }
  const version = input.requestVersion;
  if (
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 0 ||
    version >= 8640000000000000 ||
    !Object.keys(attrs).length
  )
    bad();
  const [updated] = await db
    .update(task)
    .set({
      ...attrs,
      hayateUntil: null,
      ...("projectId" in attrs ? {
        quickProjectLocked: sql`CASE WHEN ${task.quickRequest} = 1 THEN 1 ELSE ${task.quickProjectLocked} END`,
      } : {}),
      requestUpdatedAt: new Date(Math.max(Date.now(), version + 1)),
    })
    .where(
      and(
        eq(task.boardId, boardId),
        eq(task.id, id),
        eq(task.requestUpdatedAt, new Date(version)),
        isNull(task.cancelledAt),
        sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,
      ),
    )
    .returning({ id: task.id });
  if (!updated) {
    const [current] = await listTasks(db, actor, new URLSearchParams(), id);
    if (!current) missing();
    if (!current.requestUpdatedAt) forbidden();
    throw new TaskError(
      409,
      current.agentId
        ? "AI がすでに着手したため、編集できません。"
        : "ほかの画面で依頼が更新されました。最新の内容を確認してください。",
    );
  }
  return detail(db, actor, id);
}

// Owner actions never rewrite the original conversation or reuse the old assignee.
export async function controlTask(
  db: TaskDatabase,
  actor: Actor,
  id: string,
  action: "cancel" | "retry",
  input: Input,
) {
  if (!actor.userId) forbidden();
  fields(input, "version");
  if (!Number.isSafeInteger(input.version)) bad();
  const current = await detail(db, actor, id);
  if (input.version !== current.version) conflict();
  const now = new Date();
  if (action === "cancel") {
    if (current.status === "completed") conflict();
    if (current.status === "cancelled") return current;
    const [saved] = await db
      .update(task)
      .set({ cancelledAt: now })
      .where(
        and(
          eq(task.id, id),
          eq(task.boardId, actor.boardId),
          isNull(task.cancelledAt),
          sql`(SELECT version FROM task_state WHERE task_id=${task.id})=${current.version}`,
          sql`NOT EXISTS (SELECT 1 FROM task c JOIN task_state s ON s.task_id=c.id WHERE c.parent_id=${task.id} AND s.status NOT IN ('completed','cancelled'))`,
        ),
      )
      .returning({ id: task.id });
    if (!saved)
      throw new TaskError(
        409,
        "最新の状態を確認し、未完了のサブタスクを先に完了または中止してください。",
      );
    return detail(db, actor, id);
  }
  if (current.status !== "completed" && current.status !== "cancelled")
    conflict();
  if (current.retryId) return detail(db, actor, current.retryId);
  const parent = current.parentId
    ? await detail(db, actor, current.parentId)
    : null;
  const parentId =
    parent && !["cancelled", "completed"].includes(parent.status)
      ? parent.id
      : null;
  const next = randomUUID();
  await db
    .insert(task)
    .values({
      id: next,
      boardId: actor.boardId,
      requestId: randomUUID(),
      requestUpdatedAt: now,
      createdAt: now,
      title: current.title,
      description: current.description,
      structuredBrief: current.structuredBrief,
      projectId: current.projectId,
      priority: current.priority,
      dueOn: current.dueOn,
      parentId,
      dependencyIds: current.dependencyIds,
      retryOf: id,
    })
    .onConflictDoNothing({ target: task.retryOf });
  const [saved] = await db
    .select({ id: task.id })
    .from(task)
    .where(and(eq(task.retryOf, id), eq(task.boardId, actor.boardId)));
  if (!saved) conflict();
  return detail(db, actor, saved.id);
}
