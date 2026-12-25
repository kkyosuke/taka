export default {
  files: {
    "boardCss": "public/live/board.css",
    "liveModel": "public/live/model.js",
    "projectChoice": "public/live/project-choice.js",
  },
  cases: [
    ["liveModel", "if (id === \"__owner__\") attachOwnerProfileIcon(badge.firstElementChild);", ""],
    ["liveModel", "image.addEventListener(\"error\", () => image.remove(), { once: true });", ""],
    ["projectChoice", "if (project.id === \"__owner__\") liveBoard.attachOwnerProfileIcon?.(target.firstElementChild);", ""],
    ["boardCss", ".assignment-avatar .agent > img {\n  position: absolute;\n  inset: 0;\n  width: 100%;\n  height: 100%;\n  border-radius: inherit;\n  object-fit: cover;\n}", ".assignment-avatar .agent > img {\n  position: static;\n}"],
  ],
};
