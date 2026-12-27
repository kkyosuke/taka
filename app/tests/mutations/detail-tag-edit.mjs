export default {
  files: { detail: "public/live/detail.js" },
  cases: [
    ["detail", "if (!tags?.length && !editable)", "if (!tags?.length)"],
    ["detail", "${editable ? `<button", "${true ? `<button"],
    ["detail", 'id="edit-task-tags" aria-label="タグを編集"', 'id="edit-task-tags"'],
    ["detail", "tags.map(taskTagBadge)", "tags.slice(0, 1).map(taskTagBadge)"],
  ],
};
