import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, exists, isNull, lte, ne, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, project } from "../db/schema/board.ts";
import { proposal, template, workChange } from "../db/schema/collaboration.ts";
import { priorities } from "@taka/mcp/task-values";
import { taskState } from "../db/schema/task.ts";
import type { Actor } from "./identity.ts";
import { bad, conflict, fields, forbidden, missing, value, type Input } from "./validation.ts";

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
            and(eq(agent.boardId, actor.boardId), ne(agent.id, item.agentId!), isNull(agent.disabledAt)),
          )
          .orderBy(asc(agent.name))
      : undefined,
  };
}

export async function workDetail(db: TaskDatabase, actor: Actor, item: Snapshot) {
  const queries = workDetailQueries(db, actor, item);
  if (queries.handoffCandidates) {
    const [controls, proposals, handoffCandidates] = await db.batch([
      queries.controls,
      queries.proposals,
      queries.handoffCandidates,
    ]);
    return { controls, proposals, handoffCandidates };
  }
  const [controls, proposals] = await db.batch([queries.controls, queries.proposals]);
  return { controls, proposals, handoffCandidates: [] };
}

function current(actor: Actor, id: string, version: unknown) {
  if (typeof version !== "number" || !Number.isSafeInteger(version)) bad();
  return and(
    eq(taskState.boardId, actor.boardId),
    eq(taskState.taskId, id),
    eq(taskState.version, version),
  );
}

export async function changeWork(db: TaskDatabase, actor: Actor, id: string, input: Input) {
  if (!actor.userId) forbidden();
  const { kind, version } = input;
  if (kind !== "pause" && kind !== "restart" && kind !== "handoff") bad();
  fields(input, "version", "kind", ...(kind === "handoff" ? ["targetId", "note"] : []));
  const [state] = await db
    .select()
    .from(taskState)
    .where(current(actor, id, version));
  if (
    !state?.assigneeId ||
    (kind === "handoff" ? !canTransfer(state) : state.status !== "in_progress") ||
    state.paused !== (kind === "restart")
  )
    conflict();
  await db.insert(workChange).values({
    id: randomUUID(),
    taskId: id,
    sequence: state.version + 1,
    ownerId: actor.userId,
    kind,
    fromId: state.assigneeId,
    agentId: kind === "handoff" ? value(input.targetId, 128) : state.assigneeId,
    note: kind === "handoff" ? value(input.note, 5000) : "",
    occurredAt: new Date(),
  });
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
  const target = "targetId" in draft ? value(draft.targetId, 128) : null;
  const proposalId = randomUUID();
  const [saved] = await db
    .insert(proposal)
    .select(
      db
        .select({
          id: sql<string>`${proposalId}`.as("id"),
          taskId: taskState.taskId,
          agentId: sql<string>`${actor.agentId}`.as("agent_id"),
          reason: sql<string>`${reason}`.as("reason"),
          targetId: sql`${target}`.as("target_id"),
          steps: sql`${JSON.stringify(steps)}`.as("steps"),
          createdAt: sql`${Date.now()}`.as("created_at"),
          decision: sql`NULL`.as("decision"),
          decidedBy: sql`NULL`.as("decided_by"),
          decidedAt: sql`NULL`.as("decided_at"),
        })
        .from(taskState)
        .where(and(current(actor, id, draft.version), eq(taskState.assigneeId, actor.agentId))),
    )
    .returning({ id: proposal.id });
  if (!saved) conflict();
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
  const scope = and(eq(proposal.taskId, id), eq(proposal.id, proposalId));
  const projection = { id: proposal.id, decision: proposal.decision };
  const [result] = await db
    .update(proposal)
    .set({ decision, decidedAt: new Date(), decidedBy: actor.userId })
    .where(
      and(
        scope,
        isNull(proposal.decision),
        exists(
          db
            .select()
            .from(taskState)
            .where(current(actor, id, input.version)),
        ),
      ),
    )
    .returning(projection);
  if (result) return result;
  const [prior] = await db
    .select(projection)
    .from(proposal)
    .innerJoin(taskState, eq(taskState.taskId, proposal.taskId))
    .where(and(scope, eq(taskState.boardId, actor.boardId)));
  if (!prior || prior.decision !== decision) conflict();
  return prior;
}

export async function templates(db: TaskDatabase, actor: Actor, input?: Input, removeId?: string) {
  if (!actor.userId) forbidden();
  const scoped = eq(template.boardId, actor.boardId);
  if (removeId) {
    const [saved] = await db
      .delete(template)
      .where(and(scoped, eq(template.id, removeId)))
      .returning({ id: template.id });
    if (!saved) missing();
  } else if (input) {
    fields(input, "name", "quick", "title", "description", "priority", "projectId");
    const { quick, priority } = input;
    if (typeof quick !== "boolean" || !priorities.some((p) => p === priority)) bad();
    const projectId = input.projectId ? value(input.projectId, 128) : null;
    if (
      projectId &&
      !(
        await db
          .select()
          .from(project)
          .where(
            and(
              eq(project.boardId, actor.boardId),
              eq(project.id, projectId),
              isNull(project.archivedAt),
            ),
          )
      ).length
    )
      missing();
    await db
      .insert(template)
      .values({
        id: randomUUID(),
        boardId: actor.boardId,
        name: value(input.name, 60),
        quick,
        title: quick ? "" : value(input.title, 160),
        description: value(input.description, 10000, !quick),
        priority: String(priority),
        projectId,
      });
  }
  return { templates: await db.select().from(template).where(scoped).orderBy(asc(template.name)) };
}
