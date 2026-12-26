export default {
  files: {
    "todoSendSwipe": "public/live/todo-send-swipe.js",
  },
  cases: [
    ["todoSendSwipe", 'if (target.nodeType === 3 && target.parentElement && typeof target.parentElement.closest === "function") {', "if (false) {"],
    ["todoSendSwipe", "return scrollTop + clientHeight >= scrollHeight - 2;", "return scrollTop + clientHeight >= scrollHeight - 1;"],
    ["todoSendSwipe", "return scrollTop + clientHeight >= scrollHeight - 2;", "return scrollTop + clientHeight >= scrollHeight - 5;"],
    ["todoSendSwipe", 'if (state === "idle") return up > 0 && up > Math.abs(dx);', 'if (state === "idle") return false;'],
    ["todoSendSwipe", 'if (state === "idle") return up > 0 && up > Math.abs(dx);', 'if (state === "idle") return true;'],
    ["todoSendSwipe", "return Boolean(stillAtEnd && scrollUnchanged);", "return false;"],
    ["todoSendSwipe", "return Boolean(stillAtEnd && scrollUnchanged);", "return Boolean(stillAtEnd);"],
  ],
};
