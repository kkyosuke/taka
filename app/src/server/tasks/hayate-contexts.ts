import {
  instructionHookById,
  instructionHooks,
  isProjectSupportedHook,
  type InstructionHook,
} from "@taka/mcp/instruction-hooks";
import { and, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { project } from "../db/schema/board.ts";
import { task, taskEvent } from "../db/schema/task.ts";
import { taskNumber } from "../db/schema/task-number.ts";
import {
  resolveProjectAccess,
  resolveTaskAccess,
  resolveUserDisplayNames,
  type ProjectAccess,
} from "./access.ts";
import { hayateDescription, isWaitingForStartTime, sanitizeWorkflowForHayate } from "./hayate-tools.ts";
import type { Actor } from "./identity.ts";
import {
  formatInstructionRead,
  formatInstructionSummary,
  formatSharedInstructionSummary,
  instructionReadQuery,
  instructionSummaryQueries,
  sharedInstructionReadQuery,
  sharedInstructionSummaryQueries,
} from "./instructions.ts";
import { hydrateListedTasks, listTasksQuery, loadAccessibleTask } from "./service.ts";
import { bad, fields, missing, value } from "./validation.ts";

export const maxHayateContexts = 5;

type InstructionContextRef = {
  kind: "instruction";
  hook: InstructionHook;
  projectId?: string;
};

type InstructionOverviewContextRef = {
  kind: "instruction_overview";
  projectId?: string;
};

type TaskContextRef = {
  kind: "task";
  taskId: string;
};

export type HayateContextRef =
  | InstructionContextRef
  | InstructionOverviewContextRef
  | TaskContextRef;

export type LiveInstructionContextRef =
  | InstructionContextRef
  | InstructionOverviewContextRef;

export type ResolvedHayateContext =
  | {
      kind: "instruction";
      hook: InstructionHook;
      label: string;
      scope: string;
      version: number;
      instructions: string;
      boardInstructions?: string;
    }
  | {
      kind: "instruction_overview";
      scope: string;
      version: number;
      hooks: {
        hook: InstructionHook;
        label: string;
        boardConfigured: boolean;
        projectConfigured?: boolean;
        instructions?: string;
      }[];
    }
  | {
      kind: "task";
      number?: number | null;
      title: string;
      status: string;
      priority: string;
      dueOn: string | null;
      project: string | null;
      agent: string | null;
      scheduledAt?: Date;
      stepStartAt?: Date;
      startAt?: Date;
      waitingForStartTime?: boolean;
      paused?: boolean;
      stalled?: boolean;
      resumeOverdue?: boolean;
      taskOrigin?: "schedule" | "workflow_step" | "task";
      flowStep?: number;
      workflow?: ReturnType<typeof sanitizeWorkflowForHayate>;
      parentNumber?: number;
      childNumbers?: number[];
      blockedByCount?: number;
      blockedByNumbers?: number[];
      description?: string;
      descriptionTruncated?: boolean;
      messages: { kind: string; text?: string; at: Date }[];
    };

function isInstructionHook(candidate: unknown): candidate is InstructionHook {
  return typeof candidate === "string" && (instructionHooks as readonly string[]).includes(candidate);
}

export function parseHayateContexts(raw: unknown): HayateContextRef[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > maxHayateContexts) bad();
  const seen = new Set<string>();
  const parsed: HayateContextRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) bad();
    const record = item as Record<string, unknown>;
    const kind = record.kind;
    if (kind === "task") {
      fields(record, "kind", "taskId");
      const taskId = value(record.taskId, 128);
      const key = `task:${taskId}`;
      if (seen.has(key)) bad();
      seen.add(key);
      parsed.push({ kind: "task", taskId });
    } else if (kind === "instruction") {
      fields(record, "kind", "hook", "projectId");
      if (!isInstructionHook(record.hook)) bad();
      const projectId = record.projectId === undefined ? undefined : value(record.projectId, 128);
      if (projectId && !isProjectSupportedHook(record.hook)) bad();
      const key = `instruction:${record.hook}:${projectId ?? ""}`;
      if (seen.has(key)) bad();
      seen.add(key);
      parsed.push({ kind: "instruction", hook: record.hook, ...(projectId ? { projectId } : {}) });
    } else if (kind === "instruction_overview") {
      fields(record, "kind", "projectId");
      const projectId = record.projectId === undefined ? undefined : value(record.projectId, 128);
      const key = `instruction_overview:${projectId ?? ""}`;
      if (seen.has(key)) bad();
      seen.add(key);
      parsed.push({ kind: "instruction_overview", ...(projectId ? { projectId } : {}) });
    } else {
      bad();
    }
  }
  return parsed;
}

export function parseLiveInstructionContexts(
  raw: unknown,
  maxCount = maxHayateContexts,
): LiveInstructionContextRef[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return undefined;
  if (raw.length === 0) return [];
  if (raw.length > maxCount) return undefined;
  try {
    const parsed = parseHayateContexts(raw);
    if (parsed.some((item) => item.kind === "task")) return undefined;
    return parsed as LiveInstructionContextRef[];
  } catch {
    return undefined;
  }
}

export async function resolveHayateContexts(
  db: TaskDatabase,
  actor: Actor,
  raw: unknown,
  now = new Date(),
): Promise<ResolvedHayateContext[]> {
  return (await resolveHayateInput(db, actor, raw, now)).attachedContexts;
}

// Only attachedContexts goes to the model. Bind replies to the same snapshot, even if
// someone answers the original question before the provider returns a suggestion.
export async function resolveHayateInput(
  db: TaskDatabase,
  actor: Actor,
  raw: unknown,
  now = new Date(),
): Promise<{
  attachedContexts: ResolvedHayateContext[];
  attachedTasks: ReturnType<typeof hydrateListedTasks>;
  questionId?: string;
}> {
  const refs = parseHayateContexts(raw);
  if (!refs.length) return { attachedContexts: [], attachedTasks: [] };

  const projectIds = [...new Set(
    refs.flatMap((ref) => (ref.kind !== "task" && ref.projectId ? [ref.projectId] : [])),
  )];
  const batch: unknown[] = [];
  const projectQueryIndex = projectIds.length
    ? batch.push(
        db
          .select({ id: project.id, name: project.name })
          .from(project)
          .where(and(inArray(project.id, projectIds), eq(project.boardId, actor.boardId), isNull(project.archivedAt))),
      ) - 1
    : -1;

  const refSlots = refs.map((ref) => {
    if (ref.kind === "task") {
      return {
        kind: "task" as const,
        index: batch.push(listTasksQuery(db, actor, new URLSearchParams(), ref.taskId, true, false, now)) - 1,
      };
    }
    if (ref.kind === "instruction") {
      return {
        kind: "instruction" as const,
        index: batch.push(instructionReadQuery(db, actor, ref.projectId, ref.hook)) - 1,
      };
    }
    const q = instructionSummaryQueries(db, actor, ref.projectId);
    const stateIndex = batch.push(q.state) - 1;
    const boardIndex = batch.push(q.boardRows) - 1;
    const projectIndex = q.projectRows ? batch.push(q.projectRows) - 1 : -1;
    return { kind: "instruction_overview" as const, stateIndex, boardIndex, projectIndex };
  });

  type BatchItem = ReturnType<typeof listTasksQuery>;
  const results: unknown[] = batch.length === 1
    ? [await (batch[0] as BatchItem)]
    : await db.batch(batch as [BatchItem, ...BatchItem[]]);

  const projectNames = new Map<string, string>();
  const sharedProjects = new Map<string, ProjectAccess>();
  if (projectQueryIndex >= 0) {
    for (const row of results[projectQueryIndex] as { id: string; name: string }[]) {
      projectNames.set(row.id, row.name);
    }
  }
  const missingProjectIds = projectIds.filter((pid) => !projectNames.has(pid));
  if (missingProjectIds.length) {
    const resolvedAccesses = await Promise.all(
      missingProjectIds.map((pid) => resolveProjectAccess(db, actor, pid)),
    );
    for (let i = 0; i < missingProjectIds.length; i++) {
      const access = resolvedAccesses[i];
      if (!access || access.boardId === actor.boardId) missing();
      sharedProjects.set(missingProjectIds[i]!, access);
    }
    const sharedProjRows = await db
      .select({ id: project.id, boardId: project.boardId, name: project.name })
      .from(project)
      .where(and(inArray(project.id, missingProjectIds), isNull(project.archivedAt)));
    for (const row of sharedProjRows) {
      const access = sharedProjects.get(row.id);
      if (access && access.boardId === row.boardId) {
        projectNames.set(row.id, row.name);
      }
    }
  }
  function projectNameFor(projectId: string) {
    const found = projectNames.get(projectId);
    if (!found) missing();
    return found;
  }

  type ListedTask = ReturnType<typeof hydrateListedTasks>[number];
  const matchedTasks = new Map<
    number,
    { task: ListedTask; shared: boolean; boardId: string; projectId: string | null }
  >();
  const eventQueries: ReturnType<typeof eventHistoryQuery>[] = [];
  const eventRefIndices: number[] = [];
  function eventHistoryQuery(taskId: string, version: number) {
    return db
      .select({ kind: taskEvent.kind, body: taskEvent.body, at: taskEvent.occurredAt })
      .from(taskEvent)
      .where(and(eq(taskEvent.taskId, taskId), lte(taskEvent.sequence, version)))
      .orderBy(desc(taskEvent.sequence))
      .limit(6);
  }

  const missingSharedTaskRefs: Array<{ index: number; taskId: string }> = [];
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i]!;
    const slot = refSlots[i]!;
    if (ref.kind === "task" && slot.kind === "task") {
      const [rawMatch] = results[slot.index] as Awaited<ReturnType<typeof listTasksQuery>>;
      const match = rawMatch ? hydrateListedTasks([rawMatch], actor, now)[0] : undefined;
      if (match) {
        matchedTasks.set(i, { task: match, shared: false, boardId: actor.boardId, projectId: null });
      } else {
        missingSharedTaskRefs.push({ index: i, taskId: ref.taskId });
      }
    } else if (ref.kind !== "task" && ref.projectId) {
      projectNameFor(ref.projectId);
    }
  }
  if (missingSharedTaskRefs.length) {
    const sharedTaskLookups = await Promise.all(
      missingSharedTaskRefs.map(async ({ index, taskId }) => {
        const access = await resolveTaskAccess(db, actor, taskId);
        if (!access || access.boardId === actor.boardId) return { index, entry: null };
        const match = await loadAccessibleTask(db, actor, taskId, access, true);
        if (!match) return { index, entry: null };
        return {
          index,
          entry: {
            task: match,
            shared: true,
            boardId: access.boardId,
            projectId: access.projectId,
          },
        };
      }),
    );
    for (const { index, entry } of sharedTaskLookups) {
      if (!entry) missing();
      matchedTasks.set(index, entry);
    }
  }
  for (let i = 0; i < refs.length; i++) {
    const entry = matchedTasks.get(i);
    if (!entry) continue;
    eventRefIndices.push(i);
    eventQueries.push(eventHistoryQuery(entry.task.id, entry.task.version));
  }

  const relatedIds = [
    ...new Set(
      [...matchedTasks.values()].flatMap(({ task: item }) =>
        [item.parentId, ...item.childIds, ...item.blockedBy].filter((id): id is string => Boolean(id)),
      ),
    ),
  ];
  const relatedBoardIds = [...new Set([...matchedTasks.values()].map((entry) => entry.boardId))];
  const relatedQuery =
    relatedIds.length && relatedBoardIds.length
      ? db
          .select({
            taskId: task.id,
            boardId: task.boardId,
            projectId: task.projectId,
            number: taskNumber.number,
          })
          .from(task)
          .innerJoin(taskNumber, eq(taskNumber.taskId, task.id))
          .where(
            and(
              inArray(task.boardId, relatedBoardIds),
              sql`${task.id} IN (SELECT value FROM json_each(${JSON.stringify(relatedIds)}))`,
            ),
          )
      : null;

  const taskEvents = new Map<number, Awaited<ReturnType<typeof eventHistoryQuery>>>();
  const relatedById = new Map<string, { boardId: string; projectId: string | null; number: number }>();
  type SharedInstructionQuery = ReturnType<typeof sharedInstructionReadQuery>;
  type SharedSummaryQueries = ReturnType<typeof sharedInstructionSummaryQueries>;
  type PostBatchItem =
    | ReturnType<typeof eventHistoryQuery>
    | NonNullable<typeof relatedQuery>
    | SharedInstructionQuery
    | SharedSummaryQueries["state"]
    | SharedSummaryQueries["projectRows"];
  const postBatch: PostBatchItem[] = [
    ...eventQueries,
    ...(relatedQuery ? [relatedQuery] : []),
  ];
  const sharedInstructionSlot = new Map<number, number>();
  const sharedOverviewSlot = new Map<number, { stateIndex: number; projectIndex: number }>();
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i]!;
    if (ref.kind === "instruction" && ref.projectId) {
      const sharedAccess = sharedProjects.get(ref.projectId);
      if (sharedAccess) {
        sharedInstructionSlot.set(i, postBatch.length);
        postBatch.push(sharedInstructionReadQuery(db, sharedAccess.boardId, ref.projectId, ref.hook));
      }
    } else if (ref.kind === "instruction_overview" && ref.projectId) {
      const sharedAccess = sharedProjects.get(ref.projectId);
      if (sharedAccess) {
        const summaryQueries = sharedInstructionSummaryQueries(db, sharedAccess.boardId, ref.projectId);
        const stateIndex = postBatch.length;
        postBatch.push(summaryQueries.state);
        const projectIndex = postBatch.length;
        postBatch.push(summaryQueries.projectRows);
        sharedOverviewSlot.set(i, { stateIndex, projectIndex });
      }
    }
  }
  const [postBatchResults, assignedNames] = await Promise.all([
    postBatch.length === 0
      ? Promise.resolve([] as unknown[])
      : postBatch.length === 1
        ? Promise.resolve(postBatch[0]!).then((row) => [row])
        : (db.batch(postBatch as [PostBatchItem, ...PostBatchItem[]]) as Promise<unknown[]>),
    resolveUserDisplayNames(
      db,
      [...matchedTasks.values()].map(({ task }) => task.assignedUserId),
    ),
  ]);
  for (let i = 0; i < eventRefIndices.length; i++) {
    taskEvents.set(eventRefIndices[i]!, postBatchResults[i] as Awaited<ReturnType<typeof eventHistoryQuery>>);
  }
  if (relatedQuery) {
    const relatedRows = postBatchResults[eventQueries.length] as Array<{
      taskId: string;
      boardId: string;
      projectId: string | null;
      number: number;
    }>;
    for (const row of relatedRows) {
      relatedById.set(row.taskId, {
        boardId: row.boardId,
        projectId: row.projectId,
        number: row.number,
      });
    }
  }

  const resolved: ResolvedHayateContext[] = [];
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i]!;
    const slot = refSlots[i]!;
    if (ref.kind === "task") {
      const { task: match, shared, boardId, projectId: scopedProjectId } = matchedTasks.get(i)!;
      const rows = taskEvents.get(i) ?? [];
      const visibleNumber = (id: string | null | undefined) => {
        if (!id) return undefined;
        const found = relatedById.get(id);
        if (!found || found.boardId !== boardId) return undefined;
        if (shared && found.projectId !== scopedProjectId) return undefined;
        return found.number;
      };
      const workflow = sanitizeWorkflowForHayate(match.runWorkflow);
      const parentNumber = visibleNumber(match.parentId);
      const childNumbers = (match.childIds as string[])
        .map((id: string) => visibleNumber(id))
        .filter((n: number | undefined): n is number => typeof n === "number");
      const blockedByNumbers = (match.blockedBy as string[])
        .map((id: string) => visibleNumber(id))
        .filter((n: number | undefined): n is number => typeof n === "number");
      const blockedByCount = match.blockedBy.length + (match.hasPrivateBlocker ? 1 : 0);
      const taskOrigin = match.scheduleId
        ? "schedule"
        : match.flowStep !== null && match.flowStep !== undefined
          ? "workflow_step"
          : "task";
      resolved.push({
        kind: "task",
        number: match.number,
        title: match.title,
        status: match.status,
        priority: match.priority,
        dueOn: match.dueOn ?? null,
        project: match.projectName ?? null,
        agent: match.assignedToOwner
          ? match.assignedUserId
            ? match.assignedToMe
              ? "自分"
              : (assignedNames.get(match.assignedUserId) ?? match.assignedUserName ?? "メンバー")
            : shared
              ? "所有者"
              : "自分"
          : (match.agentName ?? match.assignedAgentName ?? null),
        ...(match.scheduledAt ? { scheduledAt: match.scheduledAt } : {}),
        ...(match.stepStartAt ? { stepStartAt: match.stepStartAt } : {}),
        ...(match.startAt ? { startAt: match.startAt } : {}),
        ...(isWaitingForStartTime(match, now) ? { waitingForStartTime: true } : {}),
        ...(match.paused ? { paused: true } : {}),
        ...(match.stalled ? { stalled: true } : {}),
        ...(match.resumeOverdue ? { resumeOverdue: true } : {}),
        taskOrigin,
        ...(match.flowStep !== null && match.flowStep !== undefined ? { flowStep: match.flowStep } : {}),
        ...(workflow ? { workflow } : {}),
        ...(parentNumber !== undefined ? { parentNumber } : {}),
        ...(childNumbers.length ? { childNumbers } : {}),
        ...(blockedByCount ? { blockedByCount, ...(blockedByNumbers.length ? { blockedByNumbers } : {}) } : {}),
        ...hayateDescription(match.description),
        messages: [...rows].reverse().map(({ kind, body, at }) => ({
          kind,
          ...(body ? { text: body.slice(0, 500) } : {}),
          at,
        })),
      });
    } else if (ref.kind === "instruction" && slot.kind === "instruction") {
      const sharedSlotIdx = sharedInstructionSlot.get(i);
      if (sharedSlotIdx !== undefined && ref.projectId) {
        const scopeName = `プロジェクト「${projectNameFor(ref.projectId)}」`;
        const [sharedRow] = postBatchResults[sharedSlotIdx] as Awaited<SharedInstructionQuery>;
        if (!sharedRow) missing();
        resolved.push({
          kind: "instruction",
          hook: ref.hook,
          label: instructionHookById[ref.hook].label,
          scope: scopeName,
          version: sharedRow.version,
          instructions: sharedRow.instructions,
        });
      } else {
        const scopeName = ref.projectId ? `プロジェクト「${projectNameFor(ref.projectId)}」` : "ボード全体";
        const [row] = results[slot.index] as Awaited<ReturnType<typeof instructionReadQuery>>;
        const result = formatInstructionRead(row, ref.hook, ref.projectId);
        resolved.push({
          kind: "instruction",
          hook: ref.hook,
          label: instructionHookById[ref.hook].label,
          scope: scopeName,
          version: result.version,
          instructions: result.instructions,
          ...(result.board_instructions !== undefined ? { boardInstructions: result.board_instructions } : {}),
        });
      }
    } else if (ref.kind === "instruction_overview" && slot.kind === "instruction_overview") {
      const sharedSummaryIdx = sharedOverviewSlot.get(i);
      if (sharedSummaryIdx && ref.projectId) {
        const scopeName = `プロジェクト「${projectNameFor(ref.projectId)}」`;
        const [stateRow] = postBatchResults[sharedSummaryIdx.stateIndex] as Awaited<SharedSummaryQueries["state"]>;
        const projectRows = postBatchResults[sharedSummaryIdx.projectIndex] as Awaited<SharedSummaryQueries["projectRows"]>;
        const summary = formatSharedInstructionSummary(stateRow, projectRows, ref.projectId);
        const hooks: Extract<ResolvedHayateContext, { kind: "instruction_overview" }>["hooks"] = [];
        for (const item of summary.hooks) {
          const meta = instructionHookById[item.hook];
          const text = item.project_supported && item.project_instructions
            ? item.project_instructions.slice(0, 800)
            : undefined;
          hooks.push({
            hook: item.hook,
            label: meta.label,
            boardConfigured: false,
            projectConfigured: Boolean(item.project_configured),
            ...(text ? { instructions: text } : {}),
          });
        }
        resolved.push({
          kind: "instruction_overview",
          scope: scopeName,
          version: summary.version,
          hooks,
        });
      } else {
        const scopeName = ref.projectId ? `プロジェクト「${projectNameFor(ref.projectId)}」` : "ボード全体";
        const summary = formatInstructionSummary(
          results[slot.stateIndex] as { version: number; found: number; projectText: string }[],
          results[slot.boardIndex] as { hook: string; version: number; configured: number; instructions: string }[],
          slot.projectIndex >= 0
            ? (results[slot.projectIndex] as { hook: string; version: number; configured: number; instructions: string }[])
            : [],
          ref.projectId,
        );
        const hooks: Extract<ResolvedHayateContext, { kind: "instruction_overview" }>["hooks"] = [];
        for (const item of summary.hooks) {
          const meta = instructionHookById[item.hook];
          const useProject = Boolean(ref.projectId && item.project_supported);
          const hasText = useProject
            ? Boolean(item.project_configured || item.board_configured)
            : item.board_configured;
          let text: string | undefined;
          if (hasText) {
            const combined = useProject
              ? [
                  item.project_instructions ?? "",
                  item.board_instructions ? `（ボード全体）${item.board_instructions}` : "",
                ]
                  .filter(Boolean)
                  .join("\n")
              : item.board_instructions;
            if (combined) text = combined.slice(0, 800);
          }
          hooks.push({
            hook: item.hook,
            label: meta.label,
            boardConfigured: item.board_configured,
            ...(ref.projectId ? { projectConfigured: Boolean(item.project_configured) } : {}),
            ...(text ? { instructions: text } : {}),
          });
        }
        resolved.push({
          kind: "instruction_overview",
          scope: scopeName,
          version: summary.version,
          hooks,
        });
      }
    }
  }
  const attachedTasks = [...matchedTasks.values()].map((entry) => entry.task);
  const single = matchedTasks.size === 1 ? matchedTasks.values().next().value?.task : undefined;
  return {
    attachedContexts: resolved,
    attachedTasks,
    questionId:
      single &&
      single.status === "waiting_for_input" &&
      single.latestKind === "question" &&
      !single.paused &&
      single.canReply !== false
        ? (single.latestEventId ?? undefined)
        : undefined,
  };
}
