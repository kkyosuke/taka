import { devices, expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

const sample = "冒頭の確認事項。";
const ending = "ここまでが全文です。";
const url = "https://example.com/" + "long-path-".repeat(20);
const question = [sample, ...Array(7).fill("日本語の長い確認事項が続きます。"), `[仕様を読む](${url})`, ending].join("\n");

test("mobile Todo limits a long question without cutting its links, draft or detail history", async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    ...devices["Pixel 7"], baseURL, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.200" },
  });
  try {
    const page = await context.newPage();
    await login(page, "todo-preview-mobile@example.test");
    const agent = await registerAgent(page, "長文確認のエージェント");
    const api = agentClient(page, agent.token);
    const row = await api("", { title: "長文の確認カード" }, 201);
    const path = "/" + row.id;
    await api(path + "/claim", { assignedOnly: false });
    await api(path + "/questions", { version: 1, message: question, replyOptions: ["確認しました"] });
    await page.reload();
    const card = page.locator("#cards .card");
    const toggle = card.getByRole("button", { name: "全文を表示" });
    const close = card.getByRole("button", { name: "閉じる" });
    const message = card.locator("[data-todo-question]");
    const excerpt = card.locator(".todo-question-excerpt");
    const field = card.getByRole("textbox");
    const decision = card.getByRole("group", { name: "確認結果" }).getByRole("radio", { name: "修正依頼" });
    await expect(excerpt).toContainText(sample);
    await expect(message).toBeHidden();
    const previewLink = card.locator(".todo-question-links").getByRole("link", { name: "仕様を読む" });
    await expect(previewLink).toBeVisible();
    await expect(previewLink).toHaveAttribute("href", url);
    await expect(previewLink).toHaveAttribute("target", "_blank");
    await expect(previewLink).toHaveAttribute("rel", /noopener/);
    expect(await excerpt.evaluate((node) => node.getBoundingClientRect().height <= 4 * parseFloat(getComputedStyle(node).lineHeight) + 1)).toBeTruthy();
    await decision.check();
    await field.fill("返信の下書き");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(message).toBeFocused();
    await expect(close).toHaveAttribute("aria-expanded", "true");
    await expect(close).toHaveAttribute("aria-controls", (await message.getAttribute("id"))!);
    await expect(card.getByRole("button", { name: "閉じる", exact: true })).toHaveCount(1);
    expect(await message.evaluate((body) => {
      const footer = body.nextElementSibling;
      return footer?.textContent === "閉じる" &&
        body.getBoundingClientRect().top >= 0 &&
        body.getBoundingClientRect().top < window.innerHeight;
    })).toBe(true);
    await expect(message).toContainText(ending);
    await page.keyboard.press("Tab");
    const link = card.getByRole("link", { name: "仕様を読む" });
    await expect(link).toBeFocused();
    await expect(link).toHaveAttribute("href", url);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

    // Force a real board refresh with an unrelated change, not a page reload.
    await close.focus();
    const previousToggle = await close.elementHandle();
    await api("", { title: "無関係の更新" }, 201);
    const updated = page.waitForResponse((res) => res.url().endsWith("/api/tasks/board"));
    await page.evaluate(() => dispatchEvent(new Event("focus")));
    await updated;
    await expect.poll(() => previousToggle!.evaluate((button) => button.isConnected)).toBe(false);
    await expect(close).toBeFocused();
    await expect(close).toHaveAttribute("aria-expanded", "true");
    await expect(field).toHaveValue("返信の下書き");
    await expect(decision).toBeChecked();
    await close.press("Space");
    await expect(toggle).toBeFocused();
    await expect(toggle).toBeInViewport();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(message).toBeHidden();
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 760 });
      await toggle.focus();
      await page.keyboard.press("Enter");
      await expect(message).toBeFocused();
      await expect(message).toBeInViewport({ ratio: 0.25 });
      await expect(card.locator("[data-todo-question] + button")).toHaveText("閉じる");
      await close.press("Enter");
      await expect(toggle).toBeFocused();
      await expect(toggle).toBeInViewport();
      await expect(field).toHaveValue("返信の下書き");
    }

    await card.getByRole("link", { name: /詳細/ }).click();
    await expect(page.locator("#w02")).toContainText(ending);
    const saved = await api(path);
    expect(saved.events.at(-1).body).toBe(question);
  } finally {
    await context.close();
  }
});

test("desktop Todo leaves short links readable and keeps independent previews with aligned cards", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.201" });
  await page.setViewportSize({ width: 1250, height: 840 });
  await login(page, "todo-preview-desktop@example.test");
  const agent = await registerAgent(page, "確認カード");
  const api = agentClient(page, agent.token);
  for (const [title, message] of [
    ["短い質問", "[資料](https://example.com/)"],
    ["長い質問A", question],
    ["長い質問B", question + "\n別の質問"],
  ]) {
    const row = await api("", { title }, 201);
    await api("/" + row.id + "/claim", { assignedOnly: false });
    await api("/" + row.id + "/questions", { version: 1, message });
  }
  await page.reload();
  const cards = page.locator("#cards .card");
  const short = cards.filter({ has: page.getByRole("link", { name: /短い質問/ }) });
  const a = cards.filter({ has: page.getByRole("link", { name: /長い質問A/ }) });
  const b = cards.filter({ has: page.getByRole("link", { name: /長い質問B/ }) });
  const open = { name: "全文を表示" };
  await expect(cards).toHaveCount(3);
  await expect(short.getByRole("button", open)).toHaveCount(0);
  await expect(short.getByRole("link", { name: "資料" })).toHaveAttribute("target", "_blank");
  const rects = await Promise.all([cards.nth(0).boundingBox(), cards.nth(1).boundingBox()]);
  expect(Math.abs(rects[0]!.y - rects[1]!.y)).toBeLessThan(6);
  expect(Math.abs(rects[0]!.height - rects[1]!.height)).toBeLessThan(6);
  await a.getByRole("button", open).click();
  const full = a.locator("[data-todo-question]");
  await expect(full).toBeFocused();
  await expect(a.locator("[data-todo-question] + button")).toHaveText("閉じる");
  await expect(a.getByRole("link", { name: "仕様を読む" })).toBeVisible();
  await expect(b.getByRole("button", open)).toBeVisible();
  await expect(b.locator("[data-todo-question]").getByRole("link", { name: "仕様を読む" })).toHaveCount(0);
  await expect(b.locator(".todo-question-links").getByRole("link", { name: "仕様を読む" })).toBeVisible();
});
