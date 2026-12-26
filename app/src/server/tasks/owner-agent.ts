import type { TaskDatabase } from "../db/queries.ts";
import { agent } from "../db/schema/board.ts";

// Disabled per-board sentinel row satisfying existing FK constraints on
// schedule.created_by, schedule_revision.changed_by, and task.assigned_agent_id.
// Because disabled_at IS NOT NULL and it holds no credentials/grants, active-agent
// queries, plan limits, OAuth, and AI claims (via task_claim_reservation) all exclude it.
export function ownerAgentId(boardId: string) {
  return `owner:${boardId}`;
}

export async function ensureOwnerAgent(db: TaskDatabase, boardId: string) {
  const id = ownerAgentId(boardId);
  await db
    .insert(agent)
    .values({
      id,
      boardId,
      name: "自分",
      createdAt: new Date(0),
      disabledAt: new Date(0),
      manageProjects: false,
      manageInstructions: false,
      routeIntake: false,
      assignScheduleSteps: false,
    })
    .onConflictDoNothing({ target: agent.id });
  return id;
}
