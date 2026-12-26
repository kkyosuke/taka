export default {
  files: {
    mockupAppCss: "../docs/mockups/app.css",
    mockupDeckJs: "../docs/mockups/deck.js",
    assetsScript: "scripts/assets.mjs",
    hayateJs: "public/live/hayate.js",
    modelJs: "public/live/model.js",
    planPanel: "src/app/account/plan-panel.tsx",
  },
  cases: [
    // 1. .hero img aspect-ratio / object-fit reservation (prevents 0.0257 CLS)
    ["mockupAppCss", "  aspect-ratio: 728 / 832;", ""],
    ["mockupAppCss", "  object-fit: contain;", ""],
    // 2. Pre-rendered #ask-hayate & intrinsic mascot dimensions in assets.mjs
    [
      "assetsScript",
      'if (!board.includes(\'id="ask-hayate"\')) throw new Error("Missing ask-hayate button in board header");',
      "",
    ],
    [
      "assetsScript",
      '<img src="/brand/mascot.svg" width="728" height="832" data-companion-image="front" alt="" />',
      '<img src="/brand/mascot.svg" data-companion-image="front" alt="" />',
    ],
    // 3. hayate.js reuses pre-rendered #ask-hayate and flushes queued early click
    [
      "hayateJs",
      'const existingAsk = document.querySelector("#ask-hayate");',
      "const existingAsk = null;",
    ],
    [
      "hayateJs",
      "if (window.__takaPendingAskHayate) {",
      "if (false) {",
    ],
    // 4. model.js sets intrinsic dimensions on #overview img and queues early #ask-hayate click
    [
      "modelJs",
      'width="728" height="832" data-companion-image="front"',
      'data-companion-image="front"',
    ],
    [
      "modelJs",
      'if (event.target.closest("#ask-hayate") && typeof openHayate !== "function") {\n        window.__takaPendingAskHayate = true;\n      }',
      "",
    ],
    // 5. plan-panel.tsx resets autoSyncedKey when overdue sync aborts before settling
    [
      "planPanel",
      "settled = true;",
      "",
    ],
    [
      "planPanel",
      "if (!settled && autoSyncedKey.current === key) {\n        autoSyncedKey.current = null;\n      }",
      "if (false) {\n        autoSyncedKey.current = null;\n      }",
    ],
    // 6. deck.js cancels Todo orb long-press on touchend/touchcancel and guards released touch
    [
      "mockupDeckJs",
      "activeTouchId = null;\n        cancelHold();",
      "activeTouchId = null;",
    ],
    [
      "mockupDeckJs",
      "icon.addEventListener(\"touchend\", event => {\n    cancelHold();",
      "icon.addEventListener(\"touchend\", event => {",
    ],
    [
      "mockupDeckJs",
      "(event.pointerType === \"touch\" && activeTouchId === null) ||\n          !phone.matches",
      "!phone.matches",
    ],
  ],
};
