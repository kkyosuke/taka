export default {
  files: {
    "hayateContexts": "src/server/tasks/hayate-contexts.ts",
    "liveRelay": "src/server/live/relay.ts",
    "voiceTools": "src/server/tasks/hayate-tools.ts",
    "clientContexts": "public/live/hayate-contexts.js",
  },
  cases: [
    ["hayateContexts", "if (raw.length > maxCount) return undefined;", "if (false) return undefined;"],
    ["hayateContexts", 'if (parsed.some((item) => item.kind === "task")) return undefined;', "if (false) return undefined;"],
    ["liveRelay", "const instructions = parseLiveInstructionContexts(frame.instructions, maxHayateContexts - ids.length);", "const instructions = parseLiveInstructionContexts(frame.instructions, maxHayateContexts);"],
    ["liveRelay", "...(currentInstructions.length ? { instructions: currentInstructions } : {}),", ""],
    ["liveRelay", "if (ticket.workspace) selectedInstructions = msg.instructions ?? [];", ""],
    ["liveRelay", "if (currentShared && live.instructions.some((ref) => ref.projectId !== currentShared.projectId)) {", "if (false) {"],
    ["liveRelay", "live.instructions.some((ref) => ref.projectId !== undefined && ref.projectId !== ticket.pid)", "false"],
    ["voiceTools", "...(instructions.length ? { instructions } : {}),", ""],
    ["clientContexts", "const replaceIdx = items.findLastIndex(item => item.autoCreated);", "const replaceIdx = items.length - 1;"],
    ["clientContexts", "if (replaceIdx >= 0) {", "if (false) {"],
  ],
};
