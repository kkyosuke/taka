export default {
  files: {
    "clipboardChip": "public/live/clipboard-chip.js",
  },
  cases: [
    ["clipboardChip", "if (cleaned.length < MIN_LEN) return null;", "if (false) return null;"],
    ["clipboardChip", "if (looksSensitive(cleaned)) return null;", "if (false) return null;"],
    ["clipboardChip", "if (directUrl) {\n      kind = \"url\";", "if (false) {\n      kind = \"url\";"],
    ["clipboardChip", "if (match) url = sanitizeUrl(match[0]);", "if (false) url = sanitizeUrl(match[0]);"],
    ["clipboardChip", "const preview = compact.length > 56 ? compact.slice(0, 56) + \"…\" : compact;", "const preview = compact;"],
    ["clipboardChip", "return SENSITIVE_PATTERNS.some((pattern) => pattern.test(text));", "return false;"],
  ],
};
