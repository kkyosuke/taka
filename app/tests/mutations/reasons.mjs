export default {
  files: {
    "reasons": "public/live/reasons.js",
  },
  cases: [
    ["reasons", "timed ? waiting : regular", "timed ? regular : waiting"],
    ["reasons", ".repeat(done)", ".repeat(1)"],
    ["reasons", ".repeat(total - done)", ".repeat(total)"],
    ["reasons", "if (t.assignedToOwner) {", "if (false) {"],
  ],
};
