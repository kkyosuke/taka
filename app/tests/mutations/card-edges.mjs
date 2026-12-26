export default {
  files: {
    chat: "public/live/hayate.css",
    notices: "public/live/board.css",
    site: "../docs/site/site.css",
    settings: "public/live/settings-landing.css",
  },
  cases: [
    ["chat", "a.hayate-result[aria-current] {", "a.hayate-result[aria-current] { box-shadow:inset 3px 0 currentColor;"],
    ["notices", "#todo-notices li {", '#todo-notices li::before { content:""; left:0; top:12px; bottom:12px; width:3.5px; background:red; }\n#todo-notices li {'],
    ["site", ".refund-policy-box {", ".refund-policy-box { border-left: 4px solid orange;"],
    ["settings", "#account-controls .plan-upgrade-callout {", "#account-controls .plan-upgrade-callout { border-inline-start:3px solid red;"],
  ],
};
