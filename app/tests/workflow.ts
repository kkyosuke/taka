import { expect, type Page } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

export async function setup(page: Page, name: string) {
  // Isolate auth throttling from other scenarios without disabling rate limits.
  const ip = [...name].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 250, 0) + 1;
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113." + ip });
  await login(page, name + "@example.test");
  const agent = await registerAgent(page, "Codex");
  const api = agentClient(page, agent.token);
  const ask = async (title: string, priority = "normal") => {
    const { id } = await api("", { title, priority }, 201);
    await api("/" + id + "/claim", {});
    await api("/" + id + "/questions", { version: 1, message: "この内容で公開してもよいですか？" });
    return id;
  };
  return { ask, api, agent };
}

// Use "allow" for frames already paused by the test. Disabling animations
// would otherwise jump to the end of a finite flight before the screenshot.
export async function capture(page: Page, name: string, animations: "allow" | "disabled" = "disabled") {
  if (process.env.TAKA_SCREENSHOTS) {
    await expect(page.locator("body")).toBeVisible();
    await page.screenshot({ path: process.env.TAKA_SCREENSHOTS + "/" + name + ".png", animations });
  }
}
