import {
  instructionHookById,
  instructionHooks,
  isProjectSupportedHook,
  type InstructionHook,
} from "@taka/mcp/instruction-hooks";
import { and, desc, eq, isNull, lte } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { project } from "../db/schema/board.ts";
import { taskEvent } from "../db/schema/task.ts";
import type { Actor } from "./identity.ts";
import { getInstructions, listInstructionSummary } from "./instructions.ts";
import { listTasks } from "./service.ts";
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
      description?: string;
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

export async function resolveHayateContexts(
  db: TaskDatabase,
  actor: Actor,
  raw: unknown,
): Promise<ResolvedHayateContext[]> {
  const refs = parseHayateContexts(raw);
  if (!refs.length) return [];

  const projectNames = new Map<string, string>();
  async function projectNameFor(projectId: string) {
    if (projectNames.has(projectId)) return projectNames.get(projectId)!;
    const [found] = await db
      .select({ name: project.name })
      .from(project)
      .where(and(eq(project.id, projectId), eq(project.boardId, actor.boardId), isNull(project.archivedAt)));
    if (!found) missing();
    projectNames.set(projectId, found.name);
    return found.name;
  }

  let boardTasks: Awaited<ReturnType<typeof listTasks>> | undefined;
  const resolved: ResolvedHayateContext[] = [];

  for (const ref of refs) {
    if (ref.kind === "task") {
      boardTasks ??= await listTasks(db, actor, new URLSearchParams(), undefined, true);
      const match = boardTasks.find((t) => t.id === ref.taskId);
      if (!match) missing();
      const rows = await db
        .select({ kind: taskEvent.kind, body: taskEvent.body, at: taskEvent.occurredAt })
        .from(taskEvent)
        .where(and(eq(taskEvent.taskId, match.id), lte(taskEvent.sequence, match.version)))
        .orderBy(desc(taskEvent.sequence))
        .limit(6);
      resolved.push({
        kind: "task",
        number: match.number,
        title: match.title,
        status: match.status,
        priority: match.priority,
        dueOn: match.dueOn ?? null,
        project: match.projectName ?? null,
        agent: match.assignedToOwner ? "自分" : (match.agentName ?? match.assignedAgentName ?? null),
        ...(match.description ? { description: match.description.slice(0, 1600) } : {}),
        messages: rows.reverse().map(({ kind, body, at }) => ({
          kind,
          ...(body ? { text: body.slice(0, 500) } : {}),
          at,
        })),
      });
    } else if (ref.kind === "instruction") {
      const scopeName = ref.projectId ? `プロジェクト「${await projectNameFor(ref.projectId)}」` : "ボード全体";
      const result = await getInstructions(db, actor, {
        hook: ref.hook,
        ...(ref.projectId ? { project_id: ref.projectId } : {}),
      });
      resolved.push({
        kind: "instruction",
        hook: ref.hook,
        label: instructionHookById[ref.hook].label,
        scope: scopeName,
        version: result.version,
        instructions: result.instructions,
        ...(result.board_instructions !== undefined ? { boardInstructions: result.board_instructions } : {}),
      });
    } else {
      const scopeName = ref.projectId ? `プロジェクト「${await projectNameFor(ref.projectId)}」` : "ボード全体";
      const summary = await listInstructionSummary(db, actor, ref.projectId ? { project_id: ref.projectId } : {});
      const hooks: Extract<ResolvedHayateContext, { kind: "instruction_overview" }>["hooks"] = [];
      for (const item of summary.hooks) {
        const meta = instructionHookById[item.hook];
        const useProject = Boolean(ref.projectId && item.project_supported);
        const hasText = useProject
          ? Boolean(item.project_configured || item.board_configured)
          : item.board_configured;
        let text: string | undefined;
        if (hasText) {
          const detail = await getInstructions(db, actor, {
            hook: item.hook,
            ...(useProject && ref.projectId ? { project_id: ref.projectId } : {}),
          });
          const combined = useProject
            ? [detail.instructions, detail.board_instructions ? `（ボード全体）${detail.board_instructions}` : ""]
                .filter(Boolean)
                .join("\n")
            : detail.instructions;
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
  return resolved;
}
