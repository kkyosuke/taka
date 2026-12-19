import { priorities, statuses } from "@taka/mcp/task-values";
import type { Actor } from "./identity.ts";
import { bad, forbidden } from "./validation.ts";

const agentFilters = {
  assigned: "assigned_only",
  mine: "mine_only",
  awaiting: "awaiting_agent_only",
} as const;

export function isPatrol(params: URLSearchParams) {
  return Object.values(agentFilters).some(key => params.get(key) === "true");
}

function selection<T extends string>(raw: string | null, choices: readonly T[]) {
  if (!raw) return undefined;
  return choices.find(choice => choice === raw) ?? bad();
}

export function taskFilters(params: URLSearchParams, actor: Actor) {
  function flag(key: (typeof agentFilters)[keyof typeof agentFilters] | "claimable_only") {
    const raw = params.get(key);
    if (raw === null || raw === "false") return false;
    if (raw !== "true") bad();
    if (key !== "claimable_only" && !actor.agentId) forbidden();
    return true;
  }
  return {
    assigned: flag(agentFilters.assigned),
    mine: flag(agentFilters.mine),
    awaiting: flag(agentFilters.awaiting),
    status: selection(params.get("status"), statuses),
    claimable: flag("claimable_only"),
    priority: selection(params.get("priority"), priorities),
    assignee: params.get("agentId"),
    tag: params.get("projectId"),
    parentId: params.get("parentId"),
    search: params.get("q")?.trim(),
  };
}
