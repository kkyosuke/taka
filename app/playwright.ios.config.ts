import { defineConfig, devices } from "@playwright/test";
import { IOS_SAFARI_E2E_SPECS } from "./playwright.ios-suite.ts";
import { createPlaywrightBase } from "./playwright.shared.ts";

const parsedPort = Number(process.env.TAKA_E2E_IOS_PORT);
const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort < 65536 ? parsedPort : 3143;
const base = createPlaywrightBase({ port });
const iphone = devices["iPhone 15"];

export default defineConfig({
  workers: base.workers,
  reporter: base.reporter,
  testDir: base.testDir,
  testIgnore: base.testIgnore,
  timeout: base.timeout,
  expect: base.expect,
  use: {
    ...base.captureUse,
  },
  projects: [
    {
      name: "mobile-safari",
      use: {
        ...iphone,
        browserName: "webkit",
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
      testMatch:
        process.env.TAKA_IOS_ALL_SPECS === "1"
          ? "**/*.spec.ts"
          : IOS_SAFARI_E2E_SPECS.map((spec) => spec.replace(/^tests\//, "")),
    },
  ],
  webServer: base.webServer,
});
