import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";

test.use({ reducedMotion: "reduce" });

test("登録応答が消えても別の依頼は別のIDで登録できる", async ({ page }) => {
  const { api } = await setup(page, "lost-different-request");
  await page.goto("/app?different-request#tasks");
  const add = page.getByRole("link", { name: "タスクを追加" });
  const form = page.locator("#page-create");
  const title = form.getByLabel("タイトル", { exact: true });
  const submit = form.getByRole("button", { name: "依頼を登録" });
  const ids: string[] = [];
  await page.route("**/api/tasks/requests", async route => {
    ids.push(route.request().postDataJSON().requestId);
    if (ids.length > 1) return route.continue();
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("failed");
  });
  await add.click();
  await title.fill("最初の依頼");
  await submit.click();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("通信に失敗");
  await form.getByRole("button", { name: "キャンセル" }).click();
  await add.click();
  await expect(title).toHaveValue("最初の依頼");
  await title.fill("別の依頼");
  await submit.click();
  await expect.poll(() => ids.length).toBe(2);
  expect(ids[1]).not.toEqual(ids[0]);
  await expect(page.locator("#w02")).toContainText("別の依頼");
  expect((await api("")).tasks).toHaveLength(2);
});

for (const width of [390, 1280]) {
  test(`登録後の取得失敗で別のTodo下書きが消えず、読み直しても二重に登録しない ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { ask, api } = await setup(page, "keep-draft-" + width);
    await ask("資料を確認する");
    await page.goto("/app?save-recovery#todo");
    const draft = page.locator("#cards textarea").first();
    await draft.fill("確認中のメモ");
    await draft.blur();
    if (width === 390) await page.getByRole("link", { name: "タスクを追加" }).click();
    else {
      await page.locator('nav a[href="#tasks"]').click();
      await page.getByRole("button", { name: "依頼する", exact: true }).click();
    }
    const editor = page.locator(width === 390 ? "#page-create" : "#request-editor");
    await editor.getByLabel("タイトル", { exact: true }).fill("追加する依頼");
    let posts = 0;
    let fail = true;
    page.on("request", r => { if (r.url().endsWith("/api/tasks/requests")) posts++; });
    await page.route("**/api/tasks/board", route => fail
      ? route.fulfill({ status: 503, json: { error: "test" } })
      : route.continue());
    await editor.getByRole("button", { name: "依頼を登録" }).click();
    const alert = page.locator("#load-state");
    await expect(alert).toContainText("保存しました", { timeout: 4000 });
    await expect(editor).toBeHidden();
    await capture(page, "saved-" + width);
    fail = false;
    await alert.getByRole("button", { name: "再読み込み" }).click();
    await expect(alert).toBeHidden();
    await expect(page.locator(width === 390 ? "#list" : "#board")).toContainText("追加する依頼");
    await page.locator('nav a[href="#todo"]').click();
    await expect(draft).toHaveValue("確認中のメモ");
    expect(posts).toBe(1);
    expect((await api("")).tasks).toHaveLength(2);
  });
}
