export default {
  files: {
    "contextUI": "public/live/hayate-contexts.js",
    "diagnostic": "src/server/tasks/ask.ts",
    "hayateContexts": "src/server/tasks/hayate-contexts.ts",
    "hayateCss": "public/live/hayate.css",
  },
  cases: [
    ["contextUI", "triggerBtn.dataset.count =", "triggerBtn.append(String(count)); triggerBtn.dataset.count ="],
    ["contextUI", "コンテキストを追加（現在${count}件）", "コンテキストを追加"],
    ["diagnostic", "(input.images !== undefined || input.contexts !== undefined) && input.boardId !== actor.boardId", "input.images !== undefined && input.boardId !== actor.boardId"],
    ["diagnostic", "value(input.question, 10000, input.images !== undefined || input.contexts !== undefined)", "value(input.question, 10000, input.images !== undefined)"],
    ["diagnostic", "includeAttached && attachedContexts.length", "attachedContexts.length"],
    ["hayateContexts", "raw.length === 0 || raw.length > maxHayateContexts", "raw.length > maxHayateContexts"],
    ["hayateContexts", "if (seen.has(key)) bad();", ""],
    ["hayateContexts", "if (projectId && !isProjectSupportedHook(record.hook)) bad();", ""],
    ["hayateContexts", "Boolean(ref.projectId && item.project_supported)", "Boolean(ref.projectId)"],
    ["hayateContexts", "if (!entry) missing();", "if (!entry) continue;"],
    ["hayateCss", "grid-template-columns:var(--ask-leading-size) calc(var(--ask-leading-size) - var(--ask-gap)) minmax(0,1fr) var(--ask-control-size) var(--ask-control-size);", "grid-template-columns:var(--ask-control-size) var(--ask-control-size) minmax(0,1fr) var(--ask-control-size) var(--ask-control-size);"],
    ["hayateCss", "margin-inline-start:calc(var(--ask-gap) * -1);", ""],
  ],
};
