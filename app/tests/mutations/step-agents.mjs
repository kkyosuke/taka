export default {
  cases: [
    ["src/server/tasks/service.ts", "coalesce(target.value, task.assigned_agent_id)", "task.assigned_agent_id", "schedules"],
    ["src/server/tasks/service.ts", "a.board_id=p.board_id AND a.disabled_at IS NULL", "a.board_id=p.board_id", "schedules"],
    ["src/server/schedules/service.ts", "ids.some(id => id !== effectiveAgentId)", "false", "schedules"],
  ],
};
