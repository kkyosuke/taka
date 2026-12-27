export default {
  files: { work: "public/live/collaboration.js" },
  cases: [
    ["work", "r.raw?.canEdit !== false && liveBoard.inTodoScope(r)", "liveBoard.inTodoScope(r)"],
    ["work", "r.raw?.canEdit !== false && liveBoard.inTodoScope(r)", "r.raw?.canEdit !== false"],
    ["work", "(r.raw?.pendingProposal || r.raw?.pendingFollowup)", "r.raw?.pendingProposal"],
    ["work", "source.raw.pendingFollowup ?", "false ?"],
    ["work", '"followup-" + source.id', '"work-" + source.id'],
    ["work", "!task.paused &&", "true &&"],
    ["work", "task.agentId === p.agentId &&", "true &&"],
    ["work", 'target && task.status === "in_progress"', 'task.status === "in_progress"'],
    ["work", 'kind === "followups" ? { decision }', 'false ? { decision }'],
  ],
};
