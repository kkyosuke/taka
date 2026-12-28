export default {
  files: { turns:"public/live/hayate.js" },
  cases: [
    ["turns","text.slice(head + gap.length - limit)", "text.slice(head, limit - gap.length)"],
    ["turns","!!next && next.draft === draft","!!next && true"],
    ["turns","next.draft === draft && !hasImages","next.draft === draft && true"],
    ["turns","next.keys.length === keys.length","true"],
    ["turns","key === keys[i]","true"],
    ["turns","restart.boardId === boardId","true"],
    ["turns","restart.userId === userId","true"],
    ["turns","restart.url === url","true"],
  ],
};
