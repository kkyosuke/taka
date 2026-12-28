import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.88" } });

test("MCP Prompts・Resources が HTTP /mcp で応答し、W12 MCP接続設定でスマホ（昼夜）・PC から一覧確認・コピーできる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "mcp-capabilities-e2e@example.test");
  const agent = await registerAgent(page, "Codex CLI");

  // 1. Unauthenticated /mcp rejects Prompts/Resources with 401
  const unauth = await page.request.post("/mcp", {
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    data: { jsonrpc: "2.0", id: 1, method: "prompts/list", params: {} },
  });
  expect(unauth.status()).toBe(401);

  // 2. Authenticated /mcp supports prompts/list, prompts/get, resources/list, resources/templates/list, resources/read
  const mcpHeaders = {
    Authorization: `Bearer ${agent.token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  const promptList = await page.request.post("/mcp", {
    headers: mcpHeaders,
    data: { jsonrpc: "2.0", id: 2, method: "prompts/list", params: {} },
  });
  expect(promptList.status()).toBe(200);
  const promptJson = await promptList.json();
  expect(promptJson.result.prompts.map((p: { name: string }) => p.name)).toEqual([
    "taka_patrol",
    "taka_morning_brief",
    "taka_triage_intake",
    "taka_review_ready",
  ]);

  const patrolGet = await page.request.post("/mcp", {
    headers: mcpHeaders,
    data: { jsonrpc: "2.0", id: 3, method: "prompts/get", params: { name: "taka_patrol", arguments: { focus: "replies" } } },
  });
  expect(patrolGet.status()).toBe(200);
  const patrolJson = await patrolGet.json();
  expect(patrolJson.result.messages[0].content.text).toContain("pending_reply");

  const resList = await page.request.post("/mcp", {
    headers: mcpHeaders,
    data: { jsonrpc: "2.0", id: 4, method: "resources/list", params: {} },
  });
  expect(resList.status()).toBe(200);
  const resListJson = await resList.json();
  expect(resListJson.result.resources.map((r: { uri: string }) => r.uri)).toEqual([
    "taka://instructions/active",
    "taka://pending-actions",
    "taka://projects",
    "taka://schedules/active",
  ]);

  const pendRead = await page.request.post("/mcp", {
    headers: mcpHeaders,
    data: { jsonrpc: "2.0", id: 5, method: "resources/read", params: { uri: "taka://pending-actions" } },
  });
  expect(pendRead.status()).toBe(200);
  const pendJson = await pendRead.json();
  expect(pendJson.result.contents[0].mimeType).toBe("application/json");
  expect(JSON.parse(pendJson.result.contents[0].text)).toHaveProperty("actions");

  // 3. W12 UI on mobile (390px day): expand capabilities, verify CLS < 0.001, verify copy feedback
  await page.addInitScript(() => {
    (window as unknown as { __cls?: number }).__cls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
          if (!shift.hadRecentInput) {
            (window as unknown as { __cls: number }).__cls += shift.value ?? 0;
          }
        }
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      // ignore
    }
  });

  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.goto("/app?light#agents");
  await expect(page.locator("#mobile-sky")).not.toHaveAttribute("data-light", "night");
  await page.locator(`a[href="#mcp/${agent.id}"]`).click();
  await expect(page.locator("#settings-content h1, .settings-detail-head h1").first()).toHaveText("MCP接続設定");

  // Reset CLS after initial slide-in so we specifically verify zero layout shift inside W12
  await page.evaluate(() => {
    (window as unknown as { __cls: number }).__cls = 0;
  });

  const details = page.locator("[data-mcp-capabilities]");
  await expect(details).toBeVisible();
  await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
  await expect(details.locator('[data-mcp-prompt="taka_patrol"]')).toBeVisible();
  await expect(details.locator('[data-mcp-prompt="taka_review_ready"]')).toBeVisible();
  await expect(details.locator('[data-mcp-resource="taka://pending-actions"]')).toBeVisible();
  await expect(details.locator('[data-mcp-resource="taka://tasks/{task_id}"]')).toBeVisible();

  // Mock clipboard write so copy button status updates deterministically
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async () => undefined },
    });
  });
  await details.locator('[data-mcp-prompt="taka_patrol"] button[data-action="copy-mcp-cap"]').click();
  await expect(page.locator("#mcp-cap-status")).toHaveText("/taka_patrol をコピーしました。");

  const cls = await page.evaluate(() => (window as unknown as { __cls?: number }).__cls ?? 0);
  expect(cls).toBeLessThan(0.001);

  if (process.env.CAPTURE_MCP_CAP_EVIDENCE === "1") {
    await details.scrollIntoViewIfNeeded();
    await page.screenshot({ path: "../docs/pr-evidence/mcp-prompts-resources/w12-mobile-day-390.png" });

    // Mobile night mode
    await seedDisplay(page, { theme: "dark", sky: "off" });
    await page.goto(`/app?dark#mcp/${agent.id}`);
    await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
    const nightDetails = page.locator("[data-mcp-capabilities]");
    await nightDetails.locator("summary").click();
    await nightDetails.scrollIntoViewIfNeeded();
    await page.screenshot({ path: "../docs/pr-evidence/mcp-prompts-resources/w12-mobile-night-390.png" });

    // Desktop 1280px
    await seedDisplay(page, { theme: "light", sky: "off" });
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto(`/app#mcp/${agent.id}`);
    const pcDetails = page.locator("[data-mcp-capabilities]");
    await pcDetails.locator("summary").click();
    await pcDetails.scrollIntoViewIfNeeded();
    await page.screenshot({ path: "../docs/pr-evidence/mcp-prompts-resources/w12-pc-1280.png" });
  }
});
