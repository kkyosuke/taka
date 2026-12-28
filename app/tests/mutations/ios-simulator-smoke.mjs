export default {
  files: {
    smoke: "scripts/ios-simulator-smoke.ts",
  },
  cases: [
    ["smoke", "if (item.isAvailable === false) continue;", ""],
    ["smoke", "if (typeof item.name !== \"string\" || !/^iPhone\\b/i.test(item.name)) continue;", "if (typeof item.name !== \"string\") continue;"],
    ["smoke", "const verDiff = compareVersion(b.iosVersion, a.iosVersion);", "const verDiff = 0;"],
    ["smoke", "const bootedDiff = Number(b.state === \"Booted\") - Number(a.state === \"Booted\");", "const bootedDiff = 0;"],
    ["smoke", "\"safari:useSimulator\": true,", "\"safari:useSimulator\": false,"],
    ["smoke", "if (snapshot.login.emailFontSize < 16) {", "if (snapshot.login.emailFontSize < 12) {"],
    ["smoke", "if (!board.hasZoomLock) {", "if (false) {"],
    ["smoke", "if (board.minInputFontSize < 16) {", "if (board.minInputFontSize < 12) {"],
    ["smoke", "if (board.pushStatusLabel !== \"追加が必要\" || !board.pushStatusText.includes(\"ホーム画面に追加\")) {", "if (false) {"],
    ["smoke", "await client.deleteSession(sessionId);", ""],
    ["smoke", "document.querySelector('input[autocomplete=\"username\"], input[type=\"email\"]')", "document.querySelector('input[type=\"email\"]')"],
    ["smoke", "const transient = /session not created|timed out|RWIApplication/i.test(msg);", "const transient = false;"],
  ],
};
