export default {
  files: {
    "annotateJs": "public/live/annotate.js",
  },
  cases: [
    ["annotateJs", "const MAX_IMAGE_BYTES = 12_000_000;", "const MAX_IMAGE_BYTES = 1_000_000;"],
    ["annotateJs", "if (!SUPPORTED_MIME_TYPES.includes(file.type)) return false;", "if (false) return false;"],
    ["annotateJs", "file.size > 0 &&", "file.size >= 0 &&"],
    ["annotateJs", "file.size <= MAX_IMAGE_BYTES", "file.size <= MAX_IMAGE_BYTES + 100"],
    ["annotateJs", "return sourceKind === \"camera\";", "return false;"],
  ],
};
