export default {
  files: {
    "outboxJs": "public/live/outbox.js",
  },
  cases: [
    ["outboxJs", "if (online === false) return true;", "if (false) return true;"],
    ["outboxJs", "if (typeof err.status === \"number\" && err.status >= 400) return false;", "if (false) return false;"],
    ["outboxJs", "if (!ALLOWED_KINDS.includes(item.kind)) return null;", "if (false) return null;"],
    ["outboxJs", "if (typeof item.path !== \"string\" || !item.path || item.path.startsWith(\"http\")) return null;", "if (typeof item.path !== \"string\" || !item.path) return null;"],
    ["outboxJs", "if (current.length >= MAX_ITEMS) return { ok: false, reason: \"full\" };", "if (false) return { ok: false, reason: \"full\" };"],
    ["outboxJs", "if (typeof err?.status === \"number\" && err.status >= 400 && err.status < 500) {", "if (false) {"],
  ],
};
