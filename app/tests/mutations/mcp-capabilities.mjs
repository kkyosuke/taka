export default {
  files: {
    boardTs: "src/ui/board.ts",
    settingsJs: "../docs/mockups/settings.js",
    boardCss: "public/live/board.css",
  },
  cases: [
    [
      "boardTs",
      "takaMcpCapabilities: Object.freeze({",
      "takaMcpCapabilitiesDisabled: Object.freeze({",
    ],
    [
      "settingsJs",
      "${mcpCapabilitiesSection()}",
      "",
    ],
    [
      "settingsJs",
      'data-action="copy-mcp-cap"',
      'data-action="noop"',
    ],
    [
      "settingsJs",
      'if (action === "copy-mcp-cap") {',
      'if (false && action === "copy-mcp-cap") {',
    ],
    [
      "boardCss",
      ".mcp-cap-copy {\n  flex: none;\n  display: grid;\n  place-items: center;\n  width: 44px;\n  height: 44px;\n  min-width: 44px;\n  min-height: 44px;",
      ".mcp-cap-copy {\n  flex: none;\n  display: grid;\n  place-items: center;\n  width: 24px;\n  height: 24px;\n  min-width: 24px;\n  min-height: 24px;",
    ],
  ],
};
