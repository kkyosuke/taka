export default {
  files: {
    "collab": "src/server/tasks/collaboration.ts",
  },
  cases: [
    ["collab", "canManage: row.ownerId === userId || (row.memberRole !== null && canEditProjectTasks(row.memberRole)),", "canManage: true,"],
    ["collab", "if (!canEditProjectTasks(projectAccess.role)) forbidden();", "if (false) forbidden();"],
    ["collab", "if (shared && !projectId) {", "if (false && shared && !projectId) {"],
    ["collab", "if (foundTags.length !== tagIds.length) bad(\"選択したタグが見つかりません。\");", ""],
    ["collab", "if (quick) bad(\"ざっくり依頼テンプレートにはワークフローを指定できません。\");", ""],
    ["collab", "if (Number(count) >= MAX_TEMPLATES_PER_SCOPE) {", "if (false) {"],
  ],
};
