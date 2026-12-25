export default {
  files: {
    "filters": "src/server/tasks/filters.ts",
    "questions": "src/server/tasks/questions.ts",
  },
  cases: [
    ["filters", "raw !== \"true\"", "false"],
    ["filters", "&& !actor.agentId", "&& false"],
    ["questions", "type === \"permission\"", "type === \"text\""],
    ["questions", "resolveReviewRequired(type.data, input.reviewRequired)", "input.reviewRequired ?? false"],
    ["questions", "resolveReviewRequired(type.data, input.reviewRequired)", "input.reviewRequired ?? true"],
  ],
};
