export default {
  files: {
    "radioMode": "public/live/radio-mode.js",
  },
  cases: [
    ["radioMode", "if (typeof raw !== \"string\") return \"\";", "if (typeof raw !== \"string\") return \"invalid\";"],
    ["radioMode", ".replace(/https?:\\/\\/[^\\s<>\"{}|\\\\^`[\\]]+/g, \"リンクあり\")", ".replace(/never-match-url/g, \"リンクあり\")"],
    ["radioMode", ".slice(0, 400);", ".slice(0, 500);"],
    ["radioMode", "return RATES[(idx + 1) % RATES.length];", "return RATES[0];"],
    ["radioMode", "!t.sharedProject &&\n        !snoozed.has(t.latestEventId ?? t.id)", "!snoozed.has(t.latestEventId ?? t.id)"],
    ["radioMode", "canReply: !t.paused && t.canReply !== false,", "canReply: true,"],
  ],
};
