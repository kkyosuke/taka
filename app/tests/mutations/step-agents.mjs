export default {
  cases: [
    ["src/server/tasks/service.ts", "coalesce(target.value, task.assigned_agent_id)", "task.assigned_agent_id", "schedules"],
    ["src/server/tasks/service.ts", "a.board_id=p.board_id AND a.disabled_at IS NULL", "a.board_id=p.board_id", "schedules"],
    ["src/server/schedules/service.ts", "ids.some(id => id !== effectiveAgentId)", "false", "schedules"],
    ["src/server/schedules/service.ts", "eq(agent.assignScheduleSteps, true)", "undefined", "schedules"],
    ["src/server/schedules/service.ts", "delegationGuard = exists(permission)", "delegationGuard = undefined", "schedules"],
    ["src/server/schedules/service.ts", "prior?.workflow?.step_agent_ids?.some(id => id && id !== effectiveAgentId)", "false", "schedules"],
    ["src/server/schedules/service.ts", "activeAgentsOnBoard(actor.boardId), exists(stepPermission(db, actor.boardId, actor.agentId))", "activeAgentsOnBoard(actor.boardId)", "schedules"],
    ["src/server/db/queries.ts", "isNull(agent.disabledAt), isNull(agent.sourceAgentId)", "isNull(agent.disabledAt)", "schedules"],
  ],
};
