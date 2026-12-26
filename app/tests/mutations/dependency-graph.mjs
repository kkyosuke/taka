export default {
  files: {
    "graph": "../docs/mockups/dependencygraph.js",
  },
  cases: [
    ["graph", "t.blocked.size === 1", "t.blocked.size >= 1"],
    ["graph", "t.state === 0 && t.blocked.has(id)", "t.blocked.has(id)"],
    ["graph", "Number(task.blocked.has(preview))", "Number(Boolean(preview))"],
    ["graph", "if (indegree.get(id)) layers", "if (false) layers"],
  ],
};
