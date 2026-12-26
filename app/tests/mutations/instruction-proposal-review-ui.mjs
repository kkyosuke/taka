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
      'choices.className = "review-decision__choices review-decision__choices--buttons";',
      'choices.className = "learning-old-choices";',
    ],
    [
      "liveModel",
      'approveBtn.disabled = approveBlocked;',
      'approveBtn.disabled = false;',
    ],
    [
      "liveModel",
      'if (learningDialog.dataset.busy === "true") event.preventDefault();',
      'if (false) event.preventDefault();',
    ],
    [
      "liveModel",
      'setBusy(true, approveBtn, busyLabel);',
      'approveBtn.disabled = true;',
    ],
    [
      "liveModel",
      'setBusy(true, rejectBtn, busyLabel);',
      'rejectBtn.disabled = true;',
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
      '.instruction-learning-dialog .learning-dialog-actions button.review-decision__btn[data-learning-decision="reject"] {\n  --choice-ink: #8a470c;',
      '.instruction-learning-dialog .learning-dialog-actions button.review-decision__btn[data-learning-decision="reject"] {\n  --choice-ink: #111111;',
    ],
    [
      "ambienceCss",
      '& .reply button[type=submit]:disabled:not([data-busy="true"]) {',
      '& .reply button[type=submit]:disabled {',
    ],
  ],
};
