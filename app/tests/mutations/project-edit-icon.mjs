export default {
  files: {
    "ambienceCss": "public/live/ambience.css",
    "mockupAppCss": "../docs/mockups/app.css",
    "mockupSettings": "../docs/mockups/settings.js",
    "mockupSettingsCss": "../docs/mockups/settings.css",
  },
  cases: [
    ["mockupSettings", "<button type=\"button\" class=\"project-icon-clear\" aria-label=\"アイコンを削除\" title=\"アイコンを削除\"", "<button type=\"button\" class=\"project-icon-broken\""],
    ["mockupSettings", "let icon = data.get(\"removeIcon\") === \"1\" ? null : defaults?.icon ?? null;", "let icon = defaults?.icon ?? null;"],
    ["mockupSettingsCss", ".project-picker input, .project-upload-pick input {", ".project-picker input, .project-upload input {"],
    ["mockupSettingsCss", ".project-upload .project-icon-clear[hidden] { display:none; }", ".project-upload .project-icon-clear[hidden] { display:grid; }"],
    ["mockupAppCss", "input:not([type=\"checkbox\"], [type=\"radio\"]) {\n  width: 170px;", "input {\n  width: 170px;"],
    ["ambienceCss", "& .project-upload .project-icon-clear { color:var(--soft); background:transparent; }", "& .project-upload .project-icon-clear { }"],
  ],
};
