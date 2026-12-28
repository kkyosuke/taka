export default {
  files: {
    "shared": "src/shared/duplicate-suggest.ts",
    "duplicates": "src/server/tasks/duplicates.ts",
  },
  cases: [
    ["shared", "if (qFullFeat.compact.length < MIN_DUPLICATE_QUERY_LENGTH || cFullFeat.compact.length < 2) {", "if (false) {"],
    ["shared", "if (sameProject && score >= 0.25) {", "if (false && sameProject && score >= 0.25) {"],
    ["shared", "if (excludeId && candidate.id === excludeId) continue;", ""],
    ["shared", "if (onlyRepresentatives && candidate.duplicateOf) continue;", ""],
    ["shared", "if (score >= threshold) {", "if (score >= 0) {"],
    ["shared", "return scored.slice(0, limit);", "return scored;"],
    ["duplicates", "export async function suggestDuplicates(db: TaskDatabase, actor: Actor, input: Input) {\n  if (!actor.userId) forbidden();", "export async function suggestDuplicates(db: TaskDatabase, actor: Actor, input: Input) {\n  if (!actor.userId && false) forbidden();"],
    ["duplicates", "if (excludeTaskId && targetBoardId !== projectAccess.boardId) {\n      forbidden();\n    }", ""],
    ["duplicates", "if (scopedProjectId && scopedProjectId !== projectAccess.projectId) {\n      forbidden();\n    }", ""],
    ["duplicates", "eq(task.boardId, targetBoardId),", "sql`1 = 1`,"],
    ["duplicates", "scopedProjectId ? eq(task.projectId, scopedProjectId) : undefined,", "undefined,"],
  ],
};
