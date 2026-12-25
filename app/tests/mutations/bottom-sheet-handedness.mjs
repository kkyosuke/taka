export default {
  files: {
    "bottomSheet": "public/live/bottom-sheet.js",
    "laterJs": "public/live/later.js",
  },
  cases: [
    ["bottomSheet", "return value === \"left\" ? \"left\" : \"right\";", "return \"right\";"],
    ["bottomSheet", "if (typeof dy !== \"number\" || !Number.isFinite(dy) || dy <= 0) return false;", "if (false) return false;"],
    ["bottomSheet", "return dy >= SHEET_DISMISS_DISTANCE || (dy >= SHEET_FLING_DISTANCE && v >= SHEET_FLING_VELOCITY);", "return dy >= SHEET_DISMISS_DISTANCE;"],
    ["bottomSheet", "if (el.matches(\".image-editor, .draft-discard, .hayate-ask, .later-popup\")) return false;", "if (false) return false;"],
    ["bottomSheet", "const SHEET_DISMISS_DISTANCE = 84;", "const SHEET_DISMISS_DISTANCE = 200;"],
    ["bottomSheet", "const SHEET_FLING_VELOCITY = 0.45;", "const SHEET_FLING_VELOCITY = 2.0;"],
    ["laterJs", "return Boolean(-dy >= FLICK_OPEN_UP_PX && -dy > Math.abs(dx) * 1.1);", "return Boolean(-dy >= FLICK_OPEN_UP_PX);"],
    ["laterJs", "const rawLeft = alignRight ? triggerRect.right - popupSize.width : triggerRect.left;", "const rawLeft = triggerRect.left;"],
    ["laterJs", "triggerRect.top >= popupSize.height + 16", "true"],
    ["laterJs", "if (x >= r.left - padX && x <= r.right + padX && y >= r.top && y <= r.bottom) return i;", "if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return i;"],
  ],
};
