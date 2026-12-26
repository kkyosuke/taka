export default {
  files: {
    "instructionLearning": "src/server/tasks/instruction-learning.ts",
    "notices": "src/server/tasks/todo-notices.ts",
  },
  cases: [
    ["instructionLearning", "if (!eligible) {\n      throw new TaskError(403, \"修正依頼からの自動学習は Premium・Apex プランで利用できます。\");\n    }", "if (false) {\n      throw new TaskError(403, \"修正依頼からの自動学習は Premium・Apex プランで利用できます。\");\n    }"],
    ["instructionLearning", "if (!supportsInstructionLearning(plan.id)) return \"ineligible\";", "if (false) return \"ineligible\";"],
    ["instructionLearning", "eq(taskEvent.reviewDecision, \"request_changes\"),", "undefined,"],
    ["instructionLearning", "isNull(taskEvent.actedByUserId),", "undefined,"],
    ["instructionLearning", "if (!claimedRun) return \"already_ran\";", "if (false) return \"already_ran\";"],
    ["instructionLearning", "if (item.scope === \"project\" && !context.projectId) continue;", "if (false) continue;"],
    ["instructionLearning", "if (targetProjectId && !isProjectSupportedHook(item.hook)) continue;", "if (false) continue;"],
    ["instructionLearning", "if (!reason || !policy || policy.length > instructionLearningPolicyLimit) continue;", "if (!reason || !policy) continue;"],
    ["instructionLearning", "if (!trimmed || trimmed.length > maxLen) return null;", "if (!trimmed) return null;"],
    ["instructionLearning", "setWhere: lte(instructionLearningLock.expiresAt, new Date(ts)),", "setWhere: sql`1 = 1`,"],
    ["instructionLearning", "if (fresh.instructions !== params.previousInstructions) throw error;", "if (false) throw error;"],
    ["instructionLearning", "if ((latestHook?.latest ?? 0) > row.appliedVersion)", "if (false)"],
    ["instructionLearning", "        params.source,\n        params.atomic,", "        params.source,\n        undefined,"],
    ["notices", "if (kind !== \"dependency\" && kind !== \"stalled\" && kind !== \"instruction_auto_applied\") bad();", "if (false) bad();"],
  ],
};
