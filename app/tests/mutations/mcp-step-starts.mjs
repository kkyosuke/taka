export default {
  files: {
    schedules: "src/server/schedules/service.ts",
  },
  cases: [
    [
      "schedules",
      "const preservesStepDelegations = Boolean(prior?.workflow && sameStepDelegations(prior.workflow, input.workflow));",
      "const preservesStepDelegations = false;",
      "mcp-step-starts",
    ],
    [
      "schedules",
      "if (prev.steps.length !== next.steps.length) return false;",
      "if (false && prev.steps.length !== next.steps.length) return false;",
      "mcp-step-starts",
    ],
    [
      "schedules",
      "if (prev.steps[i] !== next.steps[i]) return false;",
      "if (false && prev.steps[i] !== next.steps[i]) return false;",
      "mcp-step-starts",
    ],
    [
      "schedules",
      "if ((prev.step_agent_ids?.[i] ?? null) !== (next.step_agent_ids?.[i] ?? null)) return false;",
      "if (false && (prev.step_agent_ids?.[i] ?? null) !== (next.step_agent_ids?.[i] ?? null)) return false;",
      "mcp-step-starts",
    ],
    [
      "schedules",
      "if (effectiveAgentId && !preservesStepDelegations && (ids.some(id => id !== effectiveAgentId) ||",
      "if (effectiveAgentId && (ids.some(id => id !== effectiveAgentId) ||",
      "mcp-step-starts",
    ],
  ],
};
