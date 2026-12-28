import { defineConfig } from "@playwright/test";
import { createPlaywrightBase } from "./playwright.shared.ts";

const base = createPlaywrightBase({
  port: 3142,
  impactOutput: process.env.TAKA_IMPACT_OUTPUT,
});

export default defineConfig({
  workers: base.workers,
  tsconfig: base.tsconfig,
  reporter: base.reporter,
  testDir: base.testDir,
  testIgnore: base.testIgnore,
  timeout: base.timeout,
  expect: base.expect,
  use: {
    ...base.captureUse,
    viewport: { width: 390, height: 844 },
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
  webServer: base.webServer,
});
