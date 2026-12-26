import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";
import { seedDisplay } from "./contrast";
import { call, stubHayate } from "./hayate-provider";
import { openHayate, proposeQuick } from "./hayate-quick";

for (const width of [390, 320, 1280]) {
  test("作成カードの詳細を閉じて同じ相談を続ける " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const dark = width === 320;
    if (dark) await page.emulateMedia({ reducedMotion: "reduce" });
    await seedDisplay(page, { theme: dark ? "dark" : "light" });
    const { origin } = await setup(page, "chat-return-" + width);
    const asks = await stubHayate(page);
    const project = await page.request.post("/api/tasks/projects", {
      headers: { origin }, data: { name: "展示会", color: "#2255aa" },
    });
    expect(project.ok()).toBe(true);
    await page.goto("/app#todo");
    const chat = await openHayate(page, false);
    const picker = chat.getByRole("combobox", { name: /^プロジェクト/ });
    await picker.click();
    await chat.getByRole("option", { name: "展示会" }).click();
    await proposeQuick(chat, "来週の案内を準備したい");
    await chat.getByRole("button", { name: "タスクを作成", exact: true }).click();
    const card = chat.getByRole("link", { name: /作成したタスクを見る/ });
    await expect(card).toBeVisible();
    const field = chat.locator(".ask-message textarea");
    await field.fill("日程も確認したい");
    const thread = chat.locator(":scope > section");
    const y = await thread.evaluate(el => el.scrollTop);
    const modal = page.locator("dialog.hayate-task-detail:modal");
    for (const action of ["back", "close", "escape"]) {
      await card.click();
      await expect(modal).toBeVisible();
      await expect(modal.locator("#w-title")).toHaveText("来週の案内を準備");
      await expect(modal.locator(".detail-loading")).toHaveCount(0);
      await expect(modal.locator(".task-actions")).toBeVisible();
      await expect(modal.locator(".attachment-status")).not.toContainText("読み込んでいます");
      await expect(modal.locator("[data-task-consult]")).toHaveCount(0);
      expect(await modal.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().width >= innerWidth - 16)).toBe(true);
      if (action === "back") {
        await capture(page, "detail-" + width);
        await page.goBack();
      } else if (action === "close") {
        await modal.getByRole("button", { name: "チャットに戻る" }).click();
      } else await page.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);
      await expect(page).toHaveURL(/#todo$/);
      await expect(card).toBeFocused();
      await expect(field).toHaveValue("日程も確認したい");
      await expect(chat.locator(".ask-project-context")).toHaveText("展示会");
      await expect(chat).toContainText("来週の案内を準備したい");
      expect(await thread.evaluate(el => el.scrollTop)).toBe(y);
    }
    await capture(page, "return-" + width);
    expect(asks).toHaveLength(1);
    await page.unrouteAll({ behavior: "wait" });
  });
}

test.describe("チャットのショートカット", () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 710 }, reducedMotion: "reduce" });

  test("取得失敗でもスクロール位置を復元し、一覧は通常の詳細を開く", async ({ page }) => {
    await setup(page, "created-shortcut");
    const asks = await stubHayate(page, question => question === "事前相談"
      ? { text: Array.from({ length: 42 }, (_, i) => (i + 1) + " 会場の確認").join("\n") }
      : call("propose_task", { title: "展示準備", description: "会場を確認する。" }));
    const manifest = await (await page.request.get("/taka.webmanifest")).json();
    await page.goto(manifest.shortcuts[0].url);
    const chat = page.getByRole("dialog", { name: "ハヤテに聞く" });
    const field = chat.locator(".ask-message textarea");
    await field.fill("事前相談");
    await field.press("Control+Enter");
    await expect(chat.locator(".hayate-answer")).toContainText("42 会場の確認");
    await proposeQuick(chat, "展示準備");
    await chat.getByRole("button", { name: "タスクを作成", exact: true }).click();
    const card = chat.getByRole("link", { name: /作成したタスクを見る/ });
    await card.scrollIntoViewIfNeeded();
    const thread = chat.locator(":scope > section");
    const y = await thread.evaluate(el => el.scrollTop);
    expect(y).toBeGreaterThan(0);
    const id = (await card.getAttribute("href"))!.split("/").at(-1);
    await page.route("**/api/tasks/" + id, route => route.fulfill({ status: 403, json: { error: "権限がありません" } }), { times: 1 });
    await card.tap();
    const modal = page.locator("dialog.hayate-task-detail:modal");
    await expect(modal.getByRole("alert")).toContainText("履歴を取得できませんでした");
    await page.goBack();
    await expect(card).toBeFocused();
    await expect.poll(() => thread.evaluate(el => el.scrollTop)).toBe(y);
    await card.tap();
    await expect(modal.locator(".task-actions")).toBeVisible();
    await modal.getByRole("button", { name: "チャットに戻る" }).tap();
    await expect(card).toBeFocused();
    await expect(field).not.toBeFocused();
    expect(asks).toHaveLength(2);
    await chat.getByRole("button", { name: "閉じる", exact: true }).tap();
    await page.goto("/app#tasks");
    await page.locator("#list .task-list-detail").filter({ hasText: "展示準備" }).first().tap();
    await expect(page.locator("main > #w02 #w-title")).toHaveText("展示準備");
    await expect(modal).toHaveCount(0);
    await page.unrouteAll({ behavior: "wait" });
  });
});
