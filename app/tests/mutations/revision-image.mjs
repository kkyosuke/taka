export default {
  files: {
    "attachments": "src/server/attachments/service.ts",
    "revisionGuard": "drizzle/0049_revision_pen.sql",
    "service": "src/server/tasks/service.ts",
  },
  cases: [
    ["revisionGuard", "a.shared=1", "1"],
    ["attachments", "total > attachmentLimits.points", "total > attachmentLimits.points + 1"],
    ["attachments", "inRange(point[1], marks.height)", "inRange(point[1], marks.width)"],
    ["attachments", "marks.width !== size.width", "false"],
    ["service", "attachmentScope(effectiveActor, id),", "undefined,"],
    ["service", "reply?.reviewDecision !== \"request_changes\"", "false"],
  ],
};
