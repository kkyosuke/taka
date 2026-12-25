export default {
  files: {
    "projectChoice": "public/live/project-choice.js",
  },
  cases: [
    ["projectChoice", "if (key === \"theme\") return \"theme\";", "if (false) return \"theme\";"],
    ["projectChoice", "if (key === \"handedness\") return \"handedness\";", "if (false) return \"handedness\";"],
    ["projectChoice", "if (key === \"sky\") return \"sky\";", "if (false) return \"sky\";"],
    ["projectChoice", "if (v === \"dark\") return CHOICE_ICON_PATHS.moon;", "if (v === \"dark\") return CHOICE_ICON_PATHS.sun;"],
    ["projectChoice", "return v === \"left\" ? CHOICE_ICON_PATHS.handLeft : CHOICE_ICON_PATHS.handRight;", "return CHOICE_ICON_PATHS.handRight;"],
    ["projectChoice", "if (v === \"viewer\" || v === \"閲覧者\") return CHOICE_ICON_PATHS.eye;", "if (false) return CHOICE_ICON_PATHS.eye;"],
  ],
};
