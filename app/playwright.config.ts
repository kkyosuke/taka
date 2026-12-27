import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { defineConfig, type ReporterDescription } from "@playwright/test";

const baseURL = "http://localhost:3142";
const dataDir = (process.env.TAKA_TEST_DIR ??= ".data/e2e-" + randomUUID());
const cronSecret = (process.env.TAKA_TEST_CRON_SECRET ??=
  randomBytes(32).toString("hex"));
const impact = process.env.TAKA_IMPACT_OUTPUT;
const reporters: ReporterDescription[] = process.env.GITHUB_ACTIONS
  ? [["github"], ["json", { outputFile: "test-results/results.json" }]]
  : [["list"]];
if (impact) reporters.push(["./tests/impact/reporter.ts"]);
export default defineConfig({
  workers: 1,
  tsconfig: impact ? "./tsconfig.impact.json" : undefined,
  reporter: reporters,
  testDir: "tests",
  testIgnore: "**/db/**",
  timeout: 90000,
  expect: { timeout: 12000 },
  use: {
    screenshot: process.env.TAKA_E2E_CAPTURE === "true" ? "only-on-failure" : "off",
    trace: process.env.TAKA_E2E_CAPTURE === "true" ? "retain-on-failure" : "off",
    actionTimeout: 15000,
    baseURL,
    viewport: { width: 390, height: 844 },
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
  webServer: {
    command:
      "bun run db:migrate && bun run dev --hostname 127.0.0.1 --port 3142",
    url: baseURL + "/login",
    timeout: 120000,
    env: {
      BETTER_AUTH_URL: baseURL,
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      TAKA_LOCAL_MAIL: "1",
      // Exercise authorization initiation and denial without real GitHub credentials.
      TAKA_GITHUB_CLIENT_ID: "Iv1.taka-local-test",
      TAKA_GITHUB_CLIENT_SECRET: randomBytes(32).toString("hex"),
      TAKA_GITHUB_APP_SLUG: "taka-local-test",
      TAKA_DATA_DIR: dataDir,
      TAKA_CRON_SECRET: cronSecret,
      TAKA_VAPID_JWK: JSON.stringify(generateKeyPairSync("ec", {
        namedCurve: "prime256v1",
      }).privateKey.export({ format: "jwk" })),
      TAKA_ADMIN_EMAILS: "operator@example.test",
      ...(process.env.TAKA_RELEASE_VERSION
        ? { TAKA_RELEASE_VERSION: process.env.TAKA_RELEASE_VERSION }
        : {}),
    },
  },
});
