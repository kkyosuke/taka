export default {
  files: {
    "noteEditor": "public/live/image-editor.js",
  },
  cases: [
    ["noteEditor", "0x2460 + index", "0x2460"],
    ["noteEditor", "!owned.has(i)", "true"],
    ["noteEditor", "rows.filter(identical).length < previous.filter(identical).length", "false"],
    ["noteEditor", "histories.length > 1", "false"],
    ["noteEditor", "value.length > limit", "value.length > limit + 1"],
  ],
};
