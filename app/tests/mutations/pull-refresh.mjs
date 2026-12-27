export default {
  files: {
    pull: "public/live/pull-refresh.js",
    tabs: "public/live/board-tab-swipe.js",
  },
  cases: [
    ["tabs", "y >= 6 && y >= x * 1.2", "y >= 6 && y >= x"],
    ["tabs", "x > y * 1.25", "x >= y * 1.25"],
    ["tabs", "(resuming ? 2 : 4)", "4"],
    ["pull", "if (!locked) {", "{"],
    ["pull", "if (dy <= 0)", "if (dy < 0)"],
    ["pull", "dy >= pullThreshold ?", "dy > pullThreshold ?"],
  ],
};
