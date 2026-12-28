export default {
  files: { turns:"public/live/hayate.js" },
  cases: [
    ["turns","!!next && next.draft === draft","!!next && true"],
    ["turns","next.draft === draft && !hasImages","next.draft === draft && true"],
    ["turns","next.keys.length === keys.length","true"],
    ["turns","key === keys[i]","true"],
    ["turns","restart.boardId === boardId","true"],
    ["turns","restart.userId === userId","true"],
    ["turns","restart.url === url","true"],
  ],
};
