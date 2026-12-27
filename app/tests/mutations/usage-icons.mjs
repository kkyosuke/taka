export default {
  files: { usagePanel: "src/app/account/plan-panel.tsx" },
  cases: [
    ["usagePanel", 'section === "usage" && (', 'section === "plan" && ('],
    ["usagePanel", "usageSymbols[row.key]", "usageSymbols.activeAgentLimit"],
    ["usagePanel", 'focusable="false"', 'focusable="true"'],
  ],
};
