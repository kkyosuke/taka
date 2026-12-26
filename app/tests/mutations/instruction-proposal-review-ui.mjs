export default {
  tests: ["instruction-proposal-review-ui", "loading-ui"],
  files: {
    "ambienceCss": "public/live/ambience.css",
    "boardCss": "public/live/board.css",
    "liveModel": "public/live/model.js",
    "loadingCss": "public/live/loading-ui.css",
    "loadingJs": "public/live/loading-ui.js",
  },
  cases: [
    [
      "liveModel",
      'const decisions = { reject: "却下", approve: "承認" };',
      'const decisions = { approve: "承認" };',
    ],
    [
      "liveModel",
      'choices.className = "review-decision";',
      'choices.className = "learning-old-choices";',
    ],
    [
      "liveModel",
      'if (learningDialog.dataset.busy === "true") event.preventDefault();',
      'if (false) event.preventDefault();',
    ],
    [
      "liveModel",
      'setButtonLoading(submitBtn, isBusy, busyLabel);',
      'submitBtn.disabled = isBusy;',
    ],
    [
      "liveModel",
      'if (submitBtn && !swipeSending) window.takaLoading?.setButtonBusy(submitBtn, true, "送信しています…");',
      'if (false && submitBtn && !swipeSending) window.takaLoading?.setButtonBusy(submitBtn, true, "送信しています…");',
    ],
    [
      "loadingJs",
      'if (button.dataset.busyPrevAriaLabel !== undefined) {',
      'if (false && button.dataset.busyPrevAriaLabel !== undefined) {',
    ],
    [
      "loadingCss",
      ".taka-busy-btn > .taka-busy-label {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: inherit;\n}",
      ".taka-busy-btn > .taka-busy-label {\n  display: inline;\n}",
    ],
    [
      "boardCss",
      '.review-decision__choices label:has(input:is([value="request_changes"],[value="deny"],[value="reject"])) {',
      '.review-decision__choices label:has(input:is([value="request_changes"],[value="deny"])) {',
    ],
    [
      "ambienceCss",
      '& .reply button[type=submit]:disabled:not([data-busy="true"]) {',
      '& .reply button[type=submit]:disabled {',
    ],
  ],
};
