export default {
  files: {
    "settingsLandingCss": "public/live/settings-landing.css",
    "settingsLandingJs": "public/live/settings-landing.js",
  },
  cases: [
    ["settingsLandingJs", "fly(start, true, 650, menu);", ""],
    ["settingsLandingJs", "fly(start, false, greetingVisible() ? 1200 : 650);", ""],
    ["settingsLandingJs", "        ? [{ translate: \"0 95dvh\" }, { translate: \"0 0\" }]", "        ? [{ translate: \"0 95dvh\" }, { translate: \"0 95dvh\", offset: .1 }, { translate: \"0 0\" }]"],
    ["settingsLandingJs", "      entering\n        ? [{ translate: \"0 95dvh\" }, { translate: \"0 0\" }]\n        : [{ translate: \"0 0\" }, { translate: \"0 95dvh\", offset: .9 }, { translate: \"0 95dvh\" }],", "      [{ translate: \"0 0\" }, { translate: \"0 95dvh\", offset: .9 }, { translate: \"0 95dvh\" }],"],
    ["settingsLandingJs", "    delete document.body.dataset.settingsScene;", ""],
    ["settingsLandingCss", "  body[data-settings-scene=in] #settings-content { pointer-events:none; }\n", ""],
  ],
};
