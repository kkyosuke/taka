import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import type { PlaywrightTestConfig, ReporterDescription } from "@playwright/test";

export function createPlaywrightBase({
  port,
  impactOutput,
}: {
  port: number;
  impactOutput?: string;
}): Pick<
  PlaywrightTestConfig,
  "workers" | "tsconfig" | "reporter" | "testDir" | "testIgnore" | "timeout" | "expect" | "webServer"
> & {
  baseURL: string;
  captureUse: Pick<NonNullable<PlaywrightTestConfig["use"]>, "screenshot" | "trace" | "actionTimeout" | "baseURL">;
} {
  const baseURL = `http://localhost:${port}`;
  const dataDir = (process.env.TAKA_TEST_DIR ??= ".data/e2e-" + randomUUID());
  const cronSecret = (process.env.TAKA_TEST_CRON_SECRET ??=
    randomBytes(32).toString("hex"));
  const reporters: ReporterDescription[] = process.env.GITHUB_ACTIONS
    ? [["github"], ["json", { outputFile: "test-results/results.json" }]]
    : [["list"]];
  if (impactOutput) reporters.push(["./tests/impact/reporter.ts"]);

  return {
    baseURL,
    workers: 1,
    tsconfig: impactOutput ? "./tsconfig.impact.json" : undefined,
    reporter: reporters,
    testDir: "tests",
    testIgnore: "**/db/**",
    timeout: 90000,
    expect: { timeout: 12000 },
    captureUse: {
      screenshot: process.env.TAKA_E2E_CAPTURE === "true" ? "only-on-failure" : "off",
      trace: process.env.TAKA_E2E_CAPTURE === "true" ? "retain-on-failure" : "off",
      actionTimeout: 15000,
      baseURL,
    },
    webServer: {
      command: `bun run db:migrate && bun run dev --hostname 127.0.0.1 --port ${port}`,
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
        TAKA_VAPID_JWK: JSON.stringify(
          generateKeyPairSync("ec", {
            namedCurve: "prime256v1",
          }).privateKey.export({ format: "jwk" }),
        ),
        TAKA_ADMIN_EMAILS: "operator@example.test",
        ...(process.env.TAKA_RELEASE_VERSION
          ? { TAKA_RELEASE_VERSION: process.env.TAKA_RELEASE_VERSION }
          : {}),
      },
    },
  };
}
