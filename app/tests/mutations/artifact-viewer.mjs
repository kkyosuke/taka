export default {
  files: {
    "boardCss": "public/live/board.css",
    "collaborationJs": "public/live/collaboration.js",
    "workflowCss": "public/live/workflow.css",
  },
  cases: [
    ["collaborationJs", "const sub = count >= 2 ? \"プレビュー確認・比較・赤入れ\" : \"プレビュー確認・赤入れ\";", "const sub = \"プレビュー確認・比較・赤入れ\";"],
    ["collaborationJs", "data-artifacts=\"${escapeHtml(task.id)}\"", "data-artifacts=\"${task.id}\""],
    ["collaborationJs", "box.classList.add(\"artifact-viewer\");", ""],
    ["collaborationJs", "list.syncChoice?.();", ""],
    ["collaborationJs", "media.className = \"artifact-thumb-media artifact-thumb-html\";", "media.className = \"artifact-thumb-media\";"],
    ["workflowCss", ".work-dialog.artifact-viewer[open],\n  .work-dialog.artifact-viewer.comparing[open] {", ".work-dialog.disabled-viewer[open] {"],
    ["boardCss", "  cursor: pointer;\n  transition: transform .12s ease;\n}", "  cursor: pointer;\n  transition: background-color .14s ease, transform .12s ease;\n}"],
    ["workflowCss", "  cursor:pointer;\n  transition:transform .12s ease;\n}", "  cursor:pointer;\n  transition:background-color .14s ease, transform .12s ease;\n}"],
  ],
};
