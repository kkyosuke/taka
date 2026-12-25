export default {
  files: {
    "agentIconServer": "src/server/agent-icon.ts",
    "agentIcons": "src/shared/agent-icons.ts",
    "identity": "src/server/tasks/identity.ts",
  },
  cases: [
    ["agentIcons", "if (iconPreset === \"initial\") {", "if (false) {"],
    ["agentIcons", "[\"codex\", /codex|コーデックス/i],", "[\"codex\", /^$/],"],
    ["agentIcons", "(?:^|[^a-z0-9])xai(?:$|[^a-z0-9])", "xai"],
    ["agentIconServer", ".where(and(activeAgentOnBoard(boardId, agentId), eq(agentIcon.revision, revision)))", ".where(and(eq(agent.id, agentId), eq(agentIcon.revision, revision)))"],
    ["agentIconServer", "if (width !== AGENT_ICON_SIZE || height !== AGENT_ICON_SIZE) {", "if (false) {"],
    ["agentIconServer", "if (rawType !== \"image/jpeg\" && rawType !== \"image/png\") {", "if (false) {"],
    ["agentIconServer", "if (!found) missing();", ""],
    ["identity", "db.delete(agentIcon).where(and(eq(agentIcon.agentId, id), canDelete)),", "db.delete(agentIcon).where(eq(agentIcon.agentId, '')),"],
    ["identity", "if (preset !== null && !isAgentIconPreset(preset)) bad();", "if (false) bad();"],
  ],
};
