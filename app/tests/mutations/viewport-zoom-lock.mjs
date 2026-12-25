export default {
  files: {
    "mockupIndex": "../docs/mockups/index.html",
    "viewportZoomLock": "public/live/viewport-zoom-lock.js",
  },
  cases: [
    ["viewportZoomLock", "if (opts.inCalendar || opts.inImageEditor) return false;", "if (opts.inImageEditor) return false;"],
    ["viewportZoomLock", "if (opts.inCalendar || opts.inImageEditor) return false;", "if (opts.inCalendar) return false;"],
    ["viewportZoomLock", "if (typeof opts.touchesLength === \"number\" && opts.touchesLength > 1) return true;", "if (typeof opts.touchesLength === \"number\" && opts.touchesLength >= 1) return true;"],
    ["viewportZoomLock", "if (typeof opts.scale === \"number\" && Number.isFinite(opts.scale) && opts.scale !== 1) return true;", "if (false) return true;"],
    ["viewportZoomLock", "if (opts.inImageEditor) return false;", "if (false) return false;"],
    ["mockupIndex", "maximum-scale=1,user-scalable=no,", ""],
  ],
};
