export default {
  cases: [
    ["drizzle/0075_step_agents.sql", "ELSE selected.id END", "ELSE pilot.agent_id END", "schedules"],
    ["drizzle/0075_step_agents.sql", "selected.disabled_at IS NULL", "1=1", "schedules"],
    ["src/server/schedules/service.ts", "ids.some(id => id !== effectiveAgentId)", "false", "schedules"],
  ],
};
