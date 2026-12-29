export default {
  files: {
    toastCss: "public/live/toast-ui.css",
    toastJs: "public/live/toast-ui.js",
    toastTsx: "src/ui/toast-ui.tsx",
    assetsScript: "scripts/assets.mjs",
    adminJs: "../docs/admin/admin.js",
    settingsLandingCss: "public/live/settings-landing.css",
    workflowCss: "public/live/workflow.css",
    hayateCss: "public/live/hayate.css",
    loadingCss: "public/live/loading-ui.css",
    boardCss: "public/live/board.css",
    imageEditorCss: "public/live/image-editor.css",
  },
  cases: [
    ["toastJs", "bar.offsetHeight + (bird?.offsetHeight ?? 0) + 32", "bar.offsetHeight + 32"],
    ["toastJs", "delete el.dataset.aboveUndo;", "/* stale Undo offset */"],
    [
      "toastJs",
      "return Math.min(MAX_DURATION, Math.max(MIN_DURATION, Math.round(raw)));",
      "return Math.round(raw);",
    ],
    [
      "toastJs",
      "if (active) dismiss(active.id, \"replaced\");",
      "/* allow stacked toasts */",
    ],
    [
      "toastJs",
      "textEl.textContent = text;",
      "textEl.innerHTML = text;",
    ],
    [
      "toastJs",
      "trimmed.startsWith(\"https://\") ||\n      trimmed.startsWith(\"http://\")",
      "trimmed.startsWith(\"javascript:\") ||\n      trimmed.startsWith(\"http://\")",
    ],
    [
      "toastJs",
      "el.setAttribute(\"role\", tone === \"error\" ? \"alert\" : \"status\");",
      "el.setAttribute(\"role\", \"status\");",
    ],
    [
      "toastJs",
      "if (!current || current.source !== source) return;",
      "if (!current) return;",
    ],
    [
      "toastJs",
      "if (nextHost && nextHost !== targetHost) mountIn(nextHost);",
      "/* skip reparent on dialog close */",
    ],
    [
      "toastCss",
      "calc(112px + var(--mobile-nav-extra-gap, 0px) + env(safe-area-inset-bottom, 0px))",
      "24px",
    ],
    [
      "toastCss",
      "inset: auto 0 var(--taka-toast-bottom, 24px) 0;\n  margin: 0 auto;",
      "inset: auto auto var(--taka-toast-bottom, 24px) 50%;\n  margin: auto;",
    ],
    [
      "toastCss",
      ".taka-toast__action,\n.taka-toast__close {\n  pointer-events: auto;\n}",
      ".taka-toast[data-interactive=\"true\"] {\n  pointer-events: auto;\n}",
    ],
    [
      "toastCss",
      "body:has(#mobile-sky[data-light=\"night\"]) .taka-toast {",
      ".unused-night-toast {",
    ],
    [
      "assetsScript",
      "\"public/live/toast-ui.js\",",
      "/* missing toast-ui.js */",
    ],
    [
      "adminJs",
      "window.takaToast?.show(message, { source: \"admin\", ...options });",
      "console.log(message);",
    ],
    [
      "settingsLandingCss",
      "#account-controls .support-feedback { min-block-size:2lh;",
      "#account-controls .support-feedback { min-block-size:0;",
    ],
    [
      "workflowCss",
      "min-block-size:56px;",
      "min-block-size:0;",
    ],
    [
      "hayateCss",
      "min-height:76px;",
      "min-height:0;",
    ],
    [
      "loadingCss",
      "grid-template-columns: minmax(0, 1fr);\n  gap: 22px;",
      "grid-template-columns: repeat(3, minmax(0, 1fr));\n  gap: 16px;",
    ],
    [
      "boardCss",
      ".radio-briefing__controls [data-radio-rate] {\n  min-width: 62px;",
      ".radio-briefing__controls [data-radio-rate] {\n  min-width: 0;",
    ],
    [
      "imageEditorCss",
      ".image-info [data-zoom] { min-width:64px; font-variant-numeric:tabular-nums; }",
      ".image-info [data-zoom] { min-width:0; }",
    ],
  ],
};
