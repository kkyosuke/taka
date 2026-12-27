export default {
  files: {
    tags: "src/server/tasks/tags.ts",
    service: "src/server/tasks/service.ts",
    migration: "drizzle/0084_project_tags.sql",
  },
  cases: [
    ["tags", "if (!canManageProject(access.role)) forbidden();", "if (!canEditProjectTasks(access.role)) forbidden();"],
    ["tags", "if (!canEditProjectTasks(access.role)) forbidden();", ""],
    ["tags", "if (!/^#[0-9a-f]{6}$/i.test(color)) bad();", ""],
    ["tags", "if (new Set(ids).size !== ids.length)", "if (false)"],
    ["tags", "eq(projectTag.projectId, projectId), inJsonArray", "inJsonArray"],
    ["tags", "const guard = and(available,", "const guard = and(access,"],
    ["tags", "previous === null ? isNull(task.tagRevision)", "previous === null ? undefined"],
    ["tags", "AND kind = 'complete'", "AND kind = 'missing'"],
    ["tags", "IS NOT (SELECT project_id FROM task", "IS (SELECT project_id FROM task"],
    ["service", "JSON.stringify(saved.tags.map(tag => tag.id).sort()) !== JSON.stringify(tags?.ids ?? [])", "false"],
    ["migration", "FOREIGN KEY (project_id, tag_id) REFERENCES project_tag(project_id, id)", "FOREIGN KEY (tag_id) REFERENCES project_tag(id)"],
  ],
};
