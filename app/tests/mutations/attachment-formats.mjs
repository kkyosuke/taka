export default {
  files: {
    "content": "src/server/attachments/content.ts",
    "service": "src/server/attachments/service.ts",
    "shared": "src/shared/attachments.ts",
    "plans": "src/server/plans/service.ts",
  },
  cases: [
    ["shared", 'return media === "application/pdf" ? attachmentLimits.pdfBytes : attachmentLimits.bytes;', "return attachmentLimits.bytes;"],
    ["content", 'if (data.length < 16 || !data.subarray(0, 5).equals(PDF_HEADER)) {', "if (false) {"],
    ["content", 'if (!tail.includes("%%EOF")) {', "if (false) {"],
    ["content", 'if (text.includes("\\0")) throw new Error("NUL byte in text attachment");', ""],
    ["content", 'if (/\\.(?:md|markdown)$/i.test(name)) return "text/markdown";', 'if (/\\.(?:md|markdown|diff)$/i.test(name)) return "text/markdown";'],
    ["service", "+ (SELECT coalesce(sum(size), 0) FROM task_document WHERE board_id = ${boardId})", ""],
    ["plans", "+ (SELECT coalesce(sum(size), 0) FROM task_document WHERE board_id = ${boardId})", ""],
  ],
};
