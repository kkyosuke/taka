export default {
  files: {
    loader: "tests/planning-mutations-loader.mjs",
  },
  cases: [
    ["loader", 'if (normalized === "." || normalized === ".." || normalized.startsWith("../..")) return false;', 'if (normalized === ".") return false;'],
    ["loader", 'if (arg.startsWith("--suite=")) {', 'if (false) {'],
    ["loader", 'if (!Object.hasOwn(suiteFiles, fileRef) && !fileRef.includes("/")) {', 'if (false) {'],
    ["loader", "if (before === after) {", "if (false) {"],
    ["loader", "if (seenSuites.has(validated.suite)) {", "if (false) {"],
    ["loader", "if (unknown.length) {", "if (false) {"],
    ["loader", "if (!source.includes(item.before)) {", "if (false) {"],
  ],
};
