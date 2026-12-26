import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { openHayate } from "./hayate-quick";
import { call, stubHayate } from "./hayate-provider";
import { capture, setup } from "./workflow";

test.use({ reducedMotion: "reduce", hasTouch: true });

for (const width of [390, 1280, 320]) {
  test("質問案を編集してから2件を選択し、担当変更で競合した1件だけ再確認する " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await seedDisplay(page, width === 320 ? { theme: "dark", textSize: "largest" } : { theme: "light" });
    const { api, origin, agent } = await setup(page, "bulk-" + width);
    const create = async (title:string) => (await page.request.post("/api/tasks/requests", {
      headers: { origin }, data: { title, requestId: crypto.randomUUID() },
    })).json();
    const a = await create("見積書の確認");
    const b = await create("契約書の作成");
    const ignored = await create("納品書の確認");
    const sent = await stubHayate(page, q => q === "一覧" ? call("search_tasks", {}) :
      call("propose_bulk", { action:"assign", agent:"Codex" }));
    await page.goto("/app");
    const chat = await openHayate(page, false);
    const field = chat.locator(".ask-message textarea");
    await field.fill("一覧");
    await field.press("Control+Enter");
    const prompt = chat.getByText("担当を相談", { exact:true });
    await prompt.tap();
    await expect(field).toHaveValue(/割り振り/);
    await expect(prompt).toBeHidden();
    await field.fill("");
    await expect(prompt).toBeVisible();
    const pick = (n:number) => chat.getByRole("button", {name:new RegExp("^タスク #" + n + " (をチャットに追加|は追加済み、チャットから解除)$")});
    await pick(1).tap();
    await pick(2).tap();
    await pick(3).tap();
    await pick(3).tap();
    await expect(pick(3)).toHaveAttribute("aria-pressed", "false");
    await expect(chat.locator(".hayate-result[aria-current]")).toHaveCount(2);
    for (const item of await chat.locator(".hayate-context-inline [data-pinned]").all())
      await expect(item).toBeInViewport({ratio:1});
    await expect(pick(1)).toHaveAccessibleName("タスク #1 は追加済み、チャットから解除");
    await expect(pick(1).locator(".pick-check")).toBeVisible();
    await expect(pick(1)).toHaveAttribute("aria-pressed", "true");
    for (const row of await chat.locator(".hayate-result[aria-current]").all()) {
      await expect(row).not.toHaveCSS("box-shadow", /inset/);
      expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    await capture(page,"selected-" + width);
    const selected = chat.locator(".hayate-result[aria-current]").first();
    await selected.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(selected).toBeFocused();
    await expect(selected).not.toHaveCSS("outline-style", "none");
    await chat.locator(".hayate-bulk").tap();
    const box = page.locator(".hayate-bulk-dialog[open]");
    const save = box.getByRole("button",{ name:"2件の担当を変更" });
    await expect(save).toBeDisabled();
    await box.getByRole("combobox").tap();
    await box.getByRole("option", {name:"Codex"}).tap();
    await expect(save).toBeEnabled();
    await box.getByRole("button", {name:"閉じる"}).click();
    expect(sent).toHaveLength(1);
    expect((await api("/" + a.id)).assignedAgentId).toBeFalsy();
    await field.fill("この2件をCodexにお願い");
    await field.press("Control+Enter");
    await chat.locator(".hayate-action-proposal").click();
    await expect(box).toContainText("契約書の作成");
    await expect(box).not.toContainText("納品書の確認");
    await expect(save).toBeEnabled();
    await capture(page,"confirm-bulk-" + width);
    let changed = 0;
    page.on("request", r => { if (r.url().endsWith("/assignment") && r.method() === "PATCH") changed++; });
    await page.route("**/api/tasks/" + b.id + "/assignment", route => route.fulfill({
      status:409, json:{ error:"競合" },
    }), { times:1 });
    await save.click();
    await expect(box).toContainText("2件中1件を保存");
    await expect(box).toContainText("競合・要確認");
    await capture(page,"partial-" + width);
    expect(changed).toBe(2);
    await box.getByText("未保存の1件を再確認").click();
    await box.getByText("1件の担当を変更").click();
    await expect(box).toContainText("2件中2件を保存");
    expect(changed).toBe(3);
    for (const id of [a.id, b.id]) expect((await api("/" + id)).assignedAgentId).toBe(agent.id);
    expect((await api("/" + ignored.id)).assignedAgentId).toBeFalsy();
    await expect(chat.locator(".hayate-action-proposal")).toHaveCount(0);
  });
}

test("状態の混在を拒否し、進行中のものだけを一括停止・再開する", async ({ page }) => {
  const { api } = await setup(page,"bulk-pause");
  const a = await api("", { title:"資料作成" }, 201);
  const b = await api("", { title:"資料確認" }, 201);
  for (const id of [a.id,b.id]) await api("/" + id + "/claim", { assignedOnly:false });
  await api("", { title:"配布準備" }, 201);
  await stubHayate(page, () => call("search_tasks", {}));
  await page.goto("/app");
  const chat = await openHayate(page, false);
  await chat.getByRole("textbox").fill("一覧");
  await chat.getByRole("textbox").press("Control+Enter");
  const picks = chat.locator(".hayate-pick");
  await expect(picks).toHaveCount(3);
  for (const pick of await picks.all()) await pick.click();
  const box = page.locator(".hayate-bulk-dialog[open]");
  const bulk = chat.locator(".hayate-bulk");
  await bulk.click();
  await expect(box).toContainText("全件に同じ操作を行えません");
  await box.getByRole("button", { name:"閉じる" }).click();
  await chat.getByRole("button", { name:"タスク #3 は追加済み、チャットから解除" }).click();
  for (const action of ["一時停止", "再開"]) {
    await bulk.click();
    await box.getByText("2件を" + action).click();
    await expect(box).toContainText("2件中2件を保存");
    await box.getByRole("button", { name:"閉じる" }).click();
    for (const id of [a.id,b.id]) expect(Boolean((await api("/" + id)).paused)).toBe(action === "一時停止");
  }
});
