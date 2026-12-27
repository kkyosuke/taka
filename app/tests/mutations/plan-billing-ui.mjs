export default {
  files: {
    "accountStyleCss": "src/app/style.css",
    "planDialogCss": "public/live/plan-dialog.css",
    "planPanel": "src/app/account/plan-panel.tsx",
    "settingsLandingCss": "public/live/settings-landing.css",
  },
  cases: [
    ["planPanel", "const previous = plans[index - 1];", "const previous = plans[0];"],
    ["planPanel", "prior != null && (value === null || value > prior)", "prior != null && (value === null || value >= prior)"],
    ["planPanel", "!supportsInstructionLearning(previous.id)", "supportsInstructionLearning(previous.id)"],
    ["planPanel", "aria-pressed={chosen}", "aria-pressed={false}"],
    ["planPanel", "className=\"plan-dialog-actions\"", "className=\"plan-dialog-stacked\""],
    ["planPanel", "<strong className=\"plan-price-amount\">", "<span className=\"plan-price-plain\">"],
    ["planDialogCss", "grid-template-columns: repeat(4, minmax(0, 1fr));", "grid-template-columns: 1fr;"],
    ["planDialogCss", ".plan-compare-wrap {\n  position: relative;", ".plan-compare-wrap {\n  position: static;"],
    ["planDialogCss", "position: sticky;\n  left: 0;", "position: static;\n  left: auto;"],
    ["settingsLandingCss", "grid-template-columns:repeat(2,minmax(0,1fr));", "grid-template-columns:1fr;"],
    ["settingsLandingCss", "#account-controls .board-plan .plan-actions:not(:has(> button:nth-child(2))) {\n  grid-template-columns:minmax(0,1fr);\n}", "#account-controls .board-plan .plan-actions:not(:has(> button:nth-child(2))) {\n  grid-template-columns:repeat(2,minmax(0,1fr));\n}"],
    ["settingsLandingCss", "#account-controls .plan-price-amount {\n  font-size:19px;\n  font-weight:800;", "#account-controls .plan-price-amount {\n  font-size:13px;\n  font-weight:400;"],
    ["accountStyleCss", ".board-plan .plan-actions {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));", ".board-plan .plan-actions {\n  display: flex;\n  flex-direction: column;"],
    ["accountStyleCss", ".plan-discount-pill {\n  display: inline-flex;\n  align-items: center;\n  padding: 2px 8px;\n  border-radius: 999px;", ".plan-discount-pill {\n  display: inline;\n  border-radius: 0;"],
  ],
};
