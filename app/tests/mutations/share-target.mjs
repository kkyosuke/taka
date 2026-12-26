export default {
  files: {
    "shareTarget": "public/live/share-target.js",
  },
  cases: [
    ["shareTarget", "if (parsed.protocol !== \"https:\" && parsed.protocol !== \"http:\") return \"\";", "if (false) return \"\";"],
    ["shareTarget", "if (parsed.username || parsed.password) return \"\";", "if (false) return \"\";"],
    ["shareTarget", "if (!rawTitle && !text && !url) return null;", "if (false) return null;"],
    ["shareTarget", "if (shared.url && !shared.text.includes(shared.url)) bodyParts.push(shared.url);", "if (shared.url) bodyParts.push(shared.url);"],
    ["shareTarget", "if (shared.url && !shared.text.includes(shared.url)) lines.push(shared.url);", "if (shared.url) lines.push(shared.url);"],
    ["shareTarget", ".slice(0, limit);", ".slice(0, limit + 100);"],
  ],
};
