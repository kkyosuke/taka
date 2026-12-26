export default {
  files: {
    "ambienceCss": "public/live/ambience.css",
    "boardCss": "public/live/board.css",
    "inviteAcceptForm": "src/app/invite/[token]/accept-form.tsx",
    "mockupSettings": "../docs/mockups/settings.js",
  },
  cases: [
    ["boardCss", ".s-share-panel {\n  min-height: 240px;\n}", ".s-share-panel {\n  min-height: 0;\n}"],
    ["boardCss", ".s-share-panel :is(#share-issued-url, #share-status, #share-error):empty {\n  display: none;\n}", ".s-share-panel :is(#share-issued-url, #share-status, #share-error):empty {\n  display: block;\n}"],
    ["mockupSettings", 'role="tablist" aria-label="プロジェクト詳細の切替"', 'class="no-project-tabs"'],
    ["mockupSettings", 'class="taka-sk s-share-skeleton-block"', 'class="plain-skeleton"'],
    ["mockupSettings", 'role="tablist" aria-label="招待方法"', 'class="no-tabs"'],
    ["mockupSettings", 'showIssued(res.url, "招待リンクを発行しました。URL は一度だけ表示されます。"),\n            "link",', 'showIssued(res.url, "招待リンクを発行しました。URL は一度だけ表示されます。"),'],
    ["ambienceCss", "& #project-detail { --tint:var(--header-shortcut-tint); color-scheme:dark; }", "& #project-detail { }"],
    ["inviteAcceptForm", "disabled={!ready}", "disabled={false}"],
    ["mockupSettings", "data-share-quota", "data-no-quota"],
    ["mockupSettings", "s-share-limit-banner", "s-no-limit-banner"],
    ["boardCss", ".s-share-quota {", ".s-no-quota {"],
  ],
};
