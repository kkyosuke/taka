export default {
  files: { guide: "src/ui/agent-guide.ts" },
  cases: [
    ["guide", "!agents.some(agent => agent.connected)", "agents.length === 0"],
    ["guide", "agents.some", "agents.every"],
    ["guide", 'origin + "/mcp"', '"https://taka.kyosuke.dev/mcp"'],
    ["guide", "https://claude.ai/new", "https://chatgpt.com/"],
    ["guide", "カスタムコネクタ", "カスタムアプリ"],
    ["guide", "codex mcp login taka", "codex mcp login other"],
  ],
};
