export default {
  files: {
    "ambienceCss": "public/live/ambience.css",
    "boardCss": "public/live/board.css",
    "todoBinarySwipe": "public/live/todo-binary-swipe.js",
  },
  cases: [
    ["todoBinarySwipe", "if (ownerTodo || paused) return null;", "if (false) return null;"],
    ["todoBinarySwipe", "if (questionType === \"choice\" && Array.isArray(replyOptions) && replyOptions.length === 2) {", "if (questionType === \"choice\" && Array.isArray(replyOptions) && replyOptions.length >= 2) {"],
    ["todoBinarySwipe", "if (absX <= absY * 1.25) return { state: \"cancel\", side: null, progress: 0 };", "if (false) return { state: \"cancel\", side: null, progress: 0 };"],
    ["todoBinarySwipe", "const state = absX >= BINARY_SWIPE_THRESHOLD ? \"armed\" : \"dragging\";", "const state = \"dragging\";"],
    ["todoBinarySwipe", "if (clean.length <= MAX_COMPACT_LABEL) return clean;", "if (true) return clean;"],
    ["todoBinarySwipe", "if (!rightText || !leftText) return null;", "if (false) return null;"],
    ["todoBinarySwipe", 'stamp.className = "todo-swipe-stamp";', 'stamp.className = "todo-binary-cue";'],
    ["boardCss", "border-top: 1px solid #e5edf8;", "border-top: none;"],
    ["ambienceCss", "background:#0f1f3a; border-color:var(--edge);", "background:#ffffff; border-color:var(--edge);"],
    ["ambienceCss", "background:#1b3155; color:#dbeaff; border-color:#355484;", "background:#ffffff; color:#000000; border-color:#ffffff;"],
    ["boardCss", "background-color: #1b4ec4;\n    background-image: linear-gradient(135deg, #2b63dc, #1b4ec4);", "background: linear-gradient(135deg, #2b63dc, #1b4ec4);"],
    ["boardCss", '#cards .deck .owner-complete-form button[type="submit"].owner-complete-submit,\n.owner-complete-form .owner-complete-submit {', ".owner-complete-form .owner-complete-submit {"],
    ["ambienceCss", "background-color:#2056cf;\n        background-image:linear-gradient(135deg,#3570ec,#2056cf);", "background:linear-gradient(135deg,#3570ec,#2056cf);"],
    ["ambienceCss", "& .owner-complete-form button[type=submit].owner-complete-submit {\n        background-color:#0b7a61; background-image:none; color:#ffffff;", "& .owner-complete-form button[type=submit].owner-complete-submit {\n        background-color:#2056cf; background-image:none; color:#ffffff;"],
  ],
};
