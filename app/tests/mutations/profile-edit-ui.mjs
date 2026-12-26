export default {
  files: {
    "accountStyleCss": "src/app/style.css",
    "profileIconTsx": "src/app/account/profile-icon.tsx",
    "settingsLandingCss": "public/live/settings-landing.css",
  },
  cases: [
    ["profileIconTsx", 'className="profile-icon-row"', 'className="profile-icon-legacy"'],
    ["profileIconTsx", 'className="profile-icon-badge"', 'className="profile-icon-none"'],
    ["settingsLandingCss", "grid-template-columns:minmax(0,1fr);", "grid-template-columns:44px minmax(44px,auto) minmax(0,1fr);"],
    ["settingsLandingCss", "border:1px solid var(--edge,#dce6f6);\n    border-radius:16px;", "border:1px solid var(--edge,#dce6f6);\n    border-radius:0;"],
    ["settingsLandingCss", "border-top:1px solid var(--edge,#dce6f6);", "border-top:0;"],
    ["accountStyleCss", ".profile-icon-badge {", ".profile-icon-removed {"],
  ],
};
