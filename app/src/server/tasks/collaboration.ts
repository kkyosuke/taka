import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, exists, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { taskWorkflowSchema } from "@taka/mcp/schedules";
import type { TaskWorkflow } from "@taka/mcp/schedule-values";
import { canEditProjectTasks } from "../../shared/sharing.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, board, project } from "../db/schema/board.ts";
import { proposal, template, workChange } from "../db/schema/collaboration.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { priorities } from "@taka/mcp/task-values";
import { projectMember, userTodoNoticeRead } from "../db/schema/sharing.ts";
import { projectTag, task, taskState } from "../db/schema/task.ts";
import {
  projectAccessExistsSql,
  proxyAgentActiveSql,
  proxyRowValidSql,
  resolveAgentTaskAccess,
  resolveAssignableProjectAgent,
  resolveProjectAccess,
  resolveTaskAccess,
} from "./access.ts";
import type { Actor } from "./identity.ts";
import { bad, conflict, fields, forbidden, missing, TaskError, value, type Input } from "./validation.ts";

type Snapshot = {
  id: string;
  version: number;
  agentId: string | null;
  status: string;
  latestKind: string | null;
  paused: boolean;
};

function canTransfer(item: Pick<Snapshot, "status" | "latestKind">) {
  return (
    item.status === "in_progress" || (item.status === "waiting_for_input" && item.latestKind === "reply")
  );
}

export function workDetailQueries(
  db: TaskDatabase,
  actor: Actor,
  item: Snapshot,
  allowHandoffCandidates = true,
  targetBoardId = actor.boardId,
) {
  const candidates =
    allowHandoffCandidates &&
    canTransfer(item) &&
    (actor.userId || actor.agentId === item.agentId);
  return {
    controls: db
      .select({
        kind: workChange.kind,
        sequence: workChange.sequence,
        note: workChange.note,
        fromId: workChange.fromId,
        agentId: workChange.agentId,
        occurredAt: workChange.occurredAt,
      })
      .from(workChange)
      .where(and(eq(workChange.taskId, item.id), lte(workChange.sequence, item.version)))
      .orderBy(asc(workChange.sequence)),
    proposals: db
      .select({
        id: proposal.id,
        reason: proposal.reason,
        steps: proposal.steps,
        targetId: proposal.targetId,
        decision: proposal.decision,
        agentId: proposal.agentId,
        createdAt: proposal.createdAt,
        decidedAt: proposal.decidedAt,
      })
      .from(proposal)
      .where(eq(proposal.taskId, item.id))
      .orderBy(desc(proposal.createdAt)),
    handoffCandidates: candidates
      ? db
          .select({ id: agent.id, name: agent.name })
          .from(agent)
          .where(
            and(
              eq(agent.boardId, targetBoardId),
              ne(agent.id, item.agentId!),
              isNull(agent.disabledAt),
              isNull(agent.sourceAgentId),
            ),
          )
          .orderBy(asc(agent.name))
      : undefined,
  };
}

function current(boardId: string, id: string, version: unknown) {
  if (typeof version !== "number" || !Number.isSafeInteger(version)) bad();
  return and(
    eq(taskState.boardId, boardId),
    eq(taskState.taskId, id),
    eq(taskState.version, version),
  );
}

export async function changeWork(db: TaskDatabase, actor: Actor, id: string, input: Input) {
  if (!actor.userId) forbidden();
  const { kind, version } = input;
  if (kind !== "pause" && kind !== "restart" && kind !== "handoff") bad();
  fields(input, "version", "kind", ...(kind === "handoff" ? ["targetId", "note"] : []));
  if (typeof version !== "number" || !Number.isSafeInteger(version)) bad();
  const taskAccess = await resolveTaskAccess(db, actor, id);
  if (!taskAccess) conflict();
  if (!canEditProjectTasks(taskAccess.role)) forbidden();
  const shared = taskAccess.boardId !== actor.boardId;
  const rawTargetId = kind === "handoff" ? value(input.targetId, 128) : "";
  const note = kind === "handoff" ? value(input.note, 5000) : "";
  const [state] = await db
    .select()
    .from(taskState)
    .where(current(taskAccess.boardId, id, version));
  if (
    !state?.assigneeId ||
    (kind === "handoff" ? !canTransfer(state) : state.status !== "in_progress") ||
    state.paused !== (kind === "restart")
  )
    conflict();
  let resolvedTarget: Awaited<ReturnType<typeof resolveAssignableProjectAgent>> | undefined;
  if (kind === "handoff") {
    resolvedTarget = await resolveAssignableProjectAgent(
      db,
      taskAccess.boardId,
      taskAccess.projectId,
      rawTargetId,
    );
    if (!resolvedTarget || resolvedTarget.agentId === state.assigneeId) conflict();
  }
  const nextAgentId = kind === "handoff" ? resolvedTarget!.agentId : state.assigneeId;
  const clearStalledRead = db
    .delete(userTodoNoticeRead)
    .where(
      and(
        eq(userTodoNoticeRead.taskId, id),
        eq(userTodoNoticeRead.kind, "stalled"),
        sql`changes() = 1`,
      ),
    );
  if (shared || resolvedTarget?.isProxy) {
    const changeId = randomUUID();
    const insertChange = db
      .insert(workChange)
      .select(
        db
          .select({
            id: sql<string>`${changeId}`.as("id"),
            taskId: taskState.taskId,
            sequence: sql<number>`${state.version + 1}`.as("sequence"),
            kind: sql<typeof kind>`${kind}`.as("kind"),
            fromId: sql<string>`${state.assigneeId}`.as("from_id"),
            agentId: sql<string>`${nextAgentId}`.as("agent_id"),
            note: sql<string>`${note}`.as("note"),
            ownerId: sql<string>`${taskAccess.ownerId}`.as("owner_id"),
            actedByUserId: sql<string | null>`${shared ? actor.userId : null}`.as("acted_by_user_id"),
            occurredAt: sql<Date>`${Date.now()}`.as("occurred_at"),
          })
          .from(taskState)
          .where(
            and(
              current(taskAccess.boardId, id, version),
              shared
                ? and(
                    sql`EXISTS (SELECT 1 FROM task t WHERE t.id = ${id} AND t.board_id = ${taskAccess.boardId} AND t.project_id = ${taskAccess.projectId!})`,
                    projectAccessExistsSql(actor.userId, taskAccess.boardId, taskAccess.projectId!, "edit"),
                  )
                : undefined,
              resolvedTarget?.guardSql,
              !shared && resolvedTarget?.isProxy
                ? sql`EXISTS (SELECT 1 FROM task t WHERE t.id = ${id} AND t.board_id = ${taskAccess.boardId} AND t.project_id = ${taskAccess.projectId!})`
                : undefined,
            ),
          ),
      )
      .returning({ id: workChange.id });
    const [[inserted]] = await db.batch([insertChange, clearStalledRead]);
    if (!inserted) {
      if (shared) {
        const fresh = await resolveTaskAccess(db, actor, id);
        if (!fresh || !canEditProjectTasks(fresh.role)) forbidden();
      }
      conflict();
    }
  } else {
    const insertChange = db.insert(workChange).values({
      id: randomUUID(),
      taskId: id,
      sequence: state.version + 1,
      ownerId: actor.userId,
      kind,
      fromId: state.assigneeId,
      agentId: nextAgentId,
      note,
      occurredAt: new Date(),
    });
    await db.batch([insertChange, clearStalledRead]);
  }
  return { kind, version: state.version + 1 };
}

export type Draft = { version: number; reason: string } & (
  { steps: { title: string; description: string }[] } | { targetId: string }
);
export async function proposeWork(db: TaskDatabase, actor: Actor, id: string, draft: Draft) {
  if (!actor.agentId) forbidden();
  const reason = value(draft.reason, 5000);
  const steps =
    "steps" in draft
      ? draft.steps.map((step) => ({
          id: randomUUID(),
          title: value(step.title, 160),
          description: value(step.description, 2000),
        }))
      : [];
  if ("steps" in draft && (steps.length < 2 || steps.length > 10)) bad();
  const rawTarget = "targetId" in draft ? value(draft.targetId, 128) : null;
  let targetBoardId = actor.boardId;
  let effectiveAgentId = actor.agentId;
  let targetProjectId: string | null = null;
  let proxyGuard: ReturnType<typeof proxyAgentActiveSql> | undefined;

  const [ownState] = await db
    .select({ taskId: taskState.taskId, projectId: task.projectId })
    .from(taskState)
    .innerJoin(task, eq(task.id, taskState.taskId))
    .where(and(eq(taskState.boardId, actor.boardId), eq(taskState.taskId, id)))
    .limit(1);
  if (ownState) {
    targetProjectId = ownState.projectId;
  } else {
    const sharedAccess = await resolveAgentTaskAccess(db, actor, id);
    if (!sharedAccess) conflict();
    if (!canEditProjectTasks(sharedAccess.role)) forbidden();
    targetBoardId = sharedAccess.boardId;
    effectiveAgentId = sharedAccess.effectiveAgentId;
    targetProjectId = sharedAccess.projectId;
    proxyGuard = proxyAgentActiveSql(
      effectiveAgentId,
      targetBoardId,
      sharedAccess.projectId!,
      sharedAccess.memberUserId,
      actor.agentId,
      "edit",
    );
  }

  let target = rawTarget;
  let targetGuard: ReturnType<typeof proxyAgentActiveSql> | undefined;
  if (rawTarget) {
    const resolvedTarget = await resolveAssignableProjectAgent(
      db,
      targetBoardId,
      targetProjectId,
      rawTarget,
    );
    if (!resolvedTarget || resolvedTarget.agentId === effectiveAgentId) conflict();
    target = resolvedTarget.agentId;
    if (resolvedTarget.isProxy) targetGuard = resolvedTarget.guardSql;
  }

  const proposalId = randomUUID();
  const [saved] = await db
    .insert(proposal)
    .select(
      db
        .select({
          id: sql<string>`${proposalId}`.as("id"),
          taskId: taskState.taskId,
          agentId: sql<string>`${effectiveAgentId}`.as("agent_id"),
          reason: sql<string>`${reason}`.as("reason"),
          targetId: sql`${target}`.as("target_id"),
          steps: sql`${JSON.stringify(steps)}`.as("steps"),
          createdAt: sql`${Date.now()}`.as("created_at"),
          decision: sql`NULL`.as("decision"),
          decidedBy: sql`NULL`.as("decided_by"),
          decidedByUserId: sql`NULL`.as("decided_by_user_id"),
          decidedAt: sql`NULL`.as("decided_at"),
        })
        .from(taskState)
        .where(
          and(
            current(targetBoardId, id, draft.version),
            eq(taskState.assigneeId, effectiveAgentId),
            proxyGuard
              ? sql`EXISTS (SELECT 1 FROM task t WHERE t.id = ${id} AND t.board_id = ${targetBoardId} AND t.project_id = ${targetProjectId!})`
              : undefined,
            proxyGuard,
            targetGuard,
          ),
        ),
    )
    .returning({ id: proposal.id });
  if (!saved) {
    if (proxyGuard) {
      const fresh = await resolveAgentTaskAccess(db, actor, id);
      if (!fresh || !canEditProjectTasks(fresh.role)) forbidden();
    }
    conflict();
  }
  return { id: saved.id, status: "pending" };
}

export async function decideWork(
  db: TaskDatabase,
  actor: Actor,
  id: string,
  proposalId: string,
  input: Input,
) {
  if (!actor.userId) forbidden();
  fields(input, "version", "decision");
  const { decision } = input;
  if (decision !== "approve" && decision !== "reject") bad();
  const taskAccess = await resolveTaskAccess(db, actor, id);
  if (!taskAccess) conflict();
  if (!canEditProjectTasks(taskAccess.role)) forbidden();
  const shared = taskAccess.boardId !== actor.boardId;
  const scope = and(eq(proposal.taskId, id), eq(proposal.id, proposalId));
  const projection = { id: proposal.id, decision: proposal.decision };
  const updateProposal = db
    .update(proposal)
    .set({
      decision,
      decidedAt: new Date(),
      decidedBy: taskAccess.ownerId,
      decidedByUserId: shared ? actor.userId : null,
    })
    .where(
      and(
        scope,
        isNull(proposal.decision),
        exists(
          db
            .select()
            .from(taskState)
            .where(current(taskAccess.boardId, id, input.version)),
        ),
        shared
          ? and(
              sql`EXISTS (SELECT 1 FROM task t WHERE t.id = ${id} AND t.board_id = ${taskAccess.boardId} AND t.project_id = ${taskAccess.projectId!})`,
              projectAccessExistsSql(actor.userId, taskAccess.boardId, taskAccess.projectId!, "edit"),
            )
          : undefined,
        decision === "approve"
          ? sql`(${proposal.targetId} IS NULL OR EXISTS (
              SELECT 1 FROM agent a
              JOIN task t ON t.id = ${proposal.taskId} AND t.board_id = ${taskAccess.boardId}
              WHERE a.id = ${proposal.targetId}
                AND a.board_id = ${taskAccess.boardId}
                AND a.disabled_at IS NULL
                AND ${proxyRowValidSql("a", sql`t.board_id`, sql`t.project_id`)}
            ))`
          : undefined,
      ),
    )
    .returning(projection);
  const clearStalledRead = db
    .delete(userTodoNoticeRead)
    .where(
      and(
        eq(userTodoNoticeRead.taskId, id),
        eq(userTodoNoticeRead.kind, "stalled"),
        sql`changes() = 1`,
      ),
    );
  const [[result]] = await db.batch([updateProposal, clearStalledRead]);
  if (result) return result;
  if (shared) {
    const fresh = await resolveTaskAccess(db, actor, id);
    if (!fresh || !canEditProjectTasks(fresh.role)) forbidden();
  }
  const [prior] = await db
    .select(projection)
    .from(proposal)
    .innerJoin(taskState, eq(taskState.taskId, proposal.taskId))
    .where(and(scope, eq(taskState.boardId, taskAccess.boardId)));
  if (!prior || prior.decision !== decision) conflict();
  return prior;
}

const MAX_TEMPLATES_PER_SCOPE = 50;

function isUniqueTemplateNameError(error: unknown): boolean {
  let cur: unknown = error;
  for (let i = 0; i < 4 && cur; i++) {
    const msg = cur instanceof Error ? cur.message : String(cur);
    if (msg.includes("UNIQUE constraint failed") && (msg.includes("request_template") || msg.includes("template_name"))) {
      return true;
    }
    cur = typeof cur === "object" && cur !== null && "cause" in cur ? (cur as { cause?: unknown }).cause : null;
  }
  return false;
}

async function listVisibleTemplates(db: TaskDatabase, actor: Actor) {
  const userId = actor.userId!;
  const [personalRows, sharedRows] = await db.batch([
    db
      .select({
        id: template.id,
        boardId: template.boardId,
        name: template.name,
        quick: template.quick,
        title: template.title,
        description: template.description,
        priority: template.priority,
        projectId: template.projectId,
        workflow: template.workflow,
        tagIds: template.tagIds,
        assignedAgentId: template.assignedAgentId,
        sharedProjectId: template.sharedProjectId,
        createdByUserId: template.createdByUserId,
        updatedAt: template.updatedAt,
        projectName: project.name,
      })
      .from(template)
      .leftJoin(
        project,
        and(eq(project.id, template.projectId), isNull(project.archivedAt)),
      )
      .where(and(eq(template.boardId, actor.boardId), isNull(template.sharedProjectId)))
      .orderBy(asc(template.name)),
    db
      .select({
        id: template.id,
        boardId: template.boardId,
        name: template.name,
        quick: template.quick,
        title: template.title,
        description: template.description,
        priority: template.priority,
        projectId: template.projectId,
        workflow: template.workflow,
        tagIds: template.tagIds,
        assignedAgentId: template.assignedAgentId,
        sharedProjectId: template.sharedProjectId,
        createdByUserId: template.createdByUserId,
        updatedAt: template.updatedAt,
        projectName: project.name,
        ownerId: board.ownerId,
        memberRole: projectMember.role,
      })
      .from(template)
      .innerJoin(
        project,
        and(
          eq(project.id, template.sharedProjectId),
          eq(project.boardId, template.boardId),
          isNull(project.archivedAt),
        ),
      )
      .innerJoin(board, eq(board.id, project.boardId))
      .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
      .leftJoin(
        projectMember,
        and(
          eq(projectMember.projectId, project.id),
          eq(projectMember.boardId, project.boardId),
          eq(projectMember.userId, userId),
        ),
      )
      .where(
        and(
          isNotNull(template.sharedProjectId),
          isNull(userRestriction.userId),
          or(eq(board.ownerId, userId), isNotNull(projectMember.userId)),
        ),
      )
      .orderBy(asc(template.name)),
  ]);

  const mapped = [
    ...personalRows.map((row) => ({
      ...row,
      tagIds: Array.isArray(row.tagIds) ? row.tagIds : [],
      shared: false,
      projectName: row.projectName ?? null,
      canManage: true,
    })),
    ...sharedRows.map((row) => ({
      id: row.id,
      boardId: row.boardId,
      name: row.name,
      quick: row.quick,
      title: row.title,
      description: row.description,
      priority: row.priority,
      projectId: row.projectId,
      workflow: row.workflow,
      tagIds: Array.isArray(row.tagIds) ? row.tagIds : [],
      assignedAgentId: row.assignedAgentId,
      sharedProjectId: row.sharedProjectId,
      createdByUserId: row.createdByUserId,
      updatedAt: row.updatedAt,
      projectName: row.projectName,
      shared: true,
      canManage: row.ownerId === userId || (row.memberRole !== null && canEditProjectTasks(row.memberRole)),
    })),
  ];
  mapped.sort((a, b) => a.name.localeCompare(b.name, "ja") || a.id.localeCompare(b.id));
  return mapped;
}

export async function templates(
  db: TaskDatabase,
  actor: Actor,
  input?: Input,
  removeId?: string,
  updateId?: string,
) {
  if (!actor.userId) forbidden();

  if (removeId) {
    const [existing] = await db
      .select({
        id: template.id,
        boardId: template.boardId,
        sharedProjectId: template.sharedProjectId,
      })
      .from(template)
      .where(eq(template.id, removeId))
      .limit(1);
    if (!existing) missing();
    if (existing.sharedProjectId) {
      const access = await resolveProjectAccess(db, actor, existing.sharedProjectId);
      if (!access || access.boardId !== existing.boardId) missing();
      if (!canEditProjectTasks(access.role)) forbidden();
      const [removed] = await db
        .delete(template)
        .where(
          and(
            eq(template.id, removeId),
            eq(template.boardId, access.boardId),
            eq(template.sharedProjectId, access.projectId),
            projectAccessExistsSql(actor.userId, access.boardId, access.projectId, "edit"),
          ),
        )
        .returning({ id: template.id });
      if (!removed) forbidden();
    } else {
      if (existing.boardId !== actor.boardId) missing();
      const [removed] = await db
        .delete(template)
        .where(
          and(
            eq(template.id, removeId),
            eq(template.boardId, actor.boardId),
            isNull(template.sharedProjectId),
          ),
        )
        .returning({ id: template.id });
      if (!removed) missing();
    }
  } else if (input) {
    fields(
      input,
      "name",
      "quick",
      "title",
      "description",
      "priority",
      "projectId",
      "tagIds",
      "assignedAgentId",
      "workflow",
      "shared",
    );
    const quick = input.quick === undefined ? false : input.quick;
    const priority = input.priority === undefined ? "normal" : input.priority;
    const shared = input.shared === undefined ? false : input.shared;
    if (
      typeof quick !== "boolean" ||
      typeof shared !== "boolean" ||
      !priorities.some((p) => p === priority)
    ) {
      bad();
    }
    const name = value(input.name, 60);
    const title = quick ? "" : value(input.title, 160);
    const description = value(input.description ?? "", 10000, !quick);
    const projectId =
      input.projectId === undefined || input.projectId === null || input.projectId === ""
        ? null
        : value(input.projectId, 128);

    if (shared && !projectId) {
      bad("共有テンプレートにはプロジェクトを指定してください。");
    }

    let projectAccess: Awaited<ReturnType<typeof resolveProjectAccess>> = null;
    if (projectId) {
      projectAccess = await resolveProjectAccess(db, actor, projectId);
      if (!projectAccess) missing();
      if (!canEditProjectTasks(projectAccess.role)) forbidden();
    }

    const targetBoardId = shared ? projectAccess!.boardId : actor.boardId;
    const sharedProjectId = shared ? projectAccess!.projectId : null;
    const agentBoardId = projectAccess ? projectAccess.boardId : actor.boardId;

    // Validate tagIds against target project
    let tagIds: string[] = [];
    if (input.tagIds !== undefined && input.tagIds !== null) {
      if (!Array.isArray(input.tagIds) || input.tagIds.length > 10) bad();
      const seen = new Set<string>();
      for (const rawTag of input.tagIds) {
        const tagId = value(rawTag, 128);
        if (seen.has(tagId)) bad();
        seen.add(tagId);
        tagIds.push(tagId);
      }
      if (tagIds.length > 0) {
        if (!projectId) bad("タグを指定する場合はプロジェクトを選択してください。");
        const foundTags = await db
          .select({ id: projectTag.id })
          .from(projectTag)
          .where(and(eq(projectTag.projectId, projectId), inArray(projectTag.id, tagIds)));
        if (foundTags.length !== tagIds.length) bad("選択したタグが見つかりません。");
      }
    }

    // Validate optional assignedAgentId against target project's board
    const assignedAgentId =
      input.assignedAgentId === undefined ||
      input.assignedAgentId === null ||
      input.assignedAgentId === ""
        ? null
        : value(input.assignedAgentId, 128);
    if (assignedAgentId) {
      const [foundAgent] = await db
        .select({ id: agent.id })
        .from(agent)
        .where(
          and(
            eq(agent.id, assignedAgentId),
            eq(agent.boardId, agentBoardId),
            isNull(agent.disabledAt),
            projectAccess && projectAccess.boardId !== actor.boardId
              ? proxyRowValidSql("agent", sql`${agentBoardId}`, sql`${projectId}`)
              : isNull(agent.sourceAgentId),
          ),
        )
        .limit(1);
      if (!foundAgent) bad("指定した担当 AI が見つかりません。");
    }

    // Validate optional workflow (only when !quick)
    let workflow: TaskWorkflow | null = null;
    if (input.workflow !== undefined && input.workflow !== null) {
      if (quick) bad("ざっくり依頼テンプレートにはワークフローを指定できません。");
      const parsed = taskWorkflowSchema.safeParse(input.workflow);
      if (!parsed.success) {
        bad(parsed.error.issues[0]?.message || "ワークフローの内容を確認してください。");
      }
      workflow = parsed.data;
      const stageAgentIds = (workflow.stages ?? []).flatMap((stage) =>
        stage.lanes.map((lane) => lane.agent_id),
      );
      const stepAgentIds = [
        ...new Set([...(workflow.step_agent_ids ?? []), ...stageAgentIds].filter((id): id is string => Boolean(id))),
      ];
      if (stepAgentIds.length > 0) {
        const foundStepAgents = await db
          .select({ id: agent.id })
          .from(agent)
          .where(
            and(
              eq(agent.boardId, agentBoardId),
              inArray(agent.id, stepAgentIds),
              isNull(agent.disabledAt),
              isNull(agent.sourceAgentId),
            ),
          );
        if (foundStepAgents.length !== stepAgentIds.length) {
          bad("ワークフロー工程に指定した担当 AI が見つかりません。");
        }
      }
    }

    const now = Date.now();
    if (updateId) {
      const [existing] = await db
        .select({
          id: template.id,
          boardId: template.boardId,
          sharedProjectId: template.sharedProjectId,
        })
        .from(template)
        .where(eq(template.id, updateId))
        .limit(1);
      if (!existing) missing();
      if (existing.sharedProjectId) {
        const oldAccess = await resolveProjectAccess(db, actor, existing.sharedProjectId);
        if (!oldAccess || oldAccess.boardId !== existing.boardId) missing();
        if (!canEditProjectTasks(oldAccess.role)) forbidden();
      } else if (existing.boardId !== actor.boardId) {
        missing();
      }
      try {
        const [updated] = await db
          .update(template)
          .set({
            boardId: targetBoardId,
            name,
            quick,
            title,
            description,
            priority: String(priority),
            projectId,
            workflow,
            tagIds,
            assignedAgentId,
            sharedProjectId,
            updatedAt: now,
          })
          .where(
            and(
              eq(template.id, updateId),
              existing.sharedProjectId
                ? projectAccessExistsSql(actor.userId, existing.boardId, existing.sharedProjectId, "edit")
                : eq(template.boardId, actor.boardId),
              sharedProjectId
                ? projectAccessExistsSql(actor.userId, targetBoardId, sharedProjectId, "edit")
                : undefined,
            ),
          )
          .returning({ id: template.id });
        if (!updated) forbidden();
      } catch (error) {
        if (isUniqueTemplateNameError(error)) {
          throw new TaskError(409, "同じ名前のテンプレートがすでに存在します。");
        }
        throw error;
      }
    } else {
      const [{ count }] = await db
        .select({ count: sql<number>`count(*)` })
        .from(template)
        .where(
          sharedProjectId
            ? eq(template.sharedProjectId, sharedProjectId)
            : and(eq(template.boardId, actor.boardId), isNull(template.sharedProjectId)),
        );
      if (Number(count) >= MAX_TEMPLATES_PER_SCOPE) {
        throw new TaskError(409, "テンプレートは最大 50 件まで保存できます。");
      }
      try {
        await db.insert(template).values({
          id: randomUUID(),
          boardId: targetBoardId,
          name,
          quick,
          title,
          description,
          priority: String(priority),
          projectId,
          workflow,
          tagIds,
          assignedAgentId,
          sharedProjectId,
          createdByUserId: actor.userId,
          updatedAt: now,
        });
      } catch (error) {
        if (isUniqueTemplateNameError(error)) {
          throw new TaskError(409, "同じ名前のテンプレートがすでに存在します。");
        }
        throw error;
      }
    }
  }

  return { templates: await listVisibleTemplates(db, actor) };
}
