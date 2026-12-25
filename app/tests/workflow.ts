import { expect, type Page, type Route } from "@playwright/test";
import { agentClient, localOrigin, login, loginByAPI, registerAgent } from "./task-client";

// Strip If-None-Match when a test intercepts an ETag-enabled JSON endpoint
// and parses response.json() to mutate the payload.
export async function fetchUnconditional(route: Route) {
  const headers = { ...route.request().headers() };
  delete headers["if-none-match"];
  return route.fetch({ headers });
}

export async function setup(page: Page, name: string, options?: { open?: boolean }) {
  if (options?.open) await login(page, name + "@example.test");
  else await loginByAPI(page.request, name + "@example.test");
  const agent = await registerAgent(page, "Codex");
  const api = agentClient(page, agent.token);
  const origin = localOrigin();
  const ask = async (title: string, priority = "normal") => {
    const { id } = await api("", { title, priority }, 201);
    await api("/" + id + "/claim", { assignedOnly: false });
    await api("/" + id + "/questions", { version: 1, message: "この内容で公開してもよいですか？" });
    return id;
  };
  return { ask, api, agent, origin };
}

// Use "allow" for frames already paused by the test. Disabling animations
// would otherwise jump to the end of a finite flight before the screenshot.
export async function capture(page: Page, name: string, animations: "allow" | "disabled" = "disabled") {
  if (process.env.TAKA_SCREENSHOTS) {
    await expect(page.locator("body")).toBeVisible();
    await page.screenshot({ path: process.env.TAKA_SCREENSHOTS + "/" + name + ".png", animations });
  }
}
