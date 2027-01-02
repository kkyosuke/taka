import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { agentClient, localOrigin, loginByAPI, registerAgent } from "./task-client";

const title = "新年の投稿案をまとめる";

async function create(page: Page, name: string) {
  const response = await page.request.post("/api/tasks/requests", {
    headers: { origin: localOrigin() },
    data: { title: name, description: "写真と原稿を整理して、公開前に確認する。", requestId: randomUUID() },
  });
  expect(response.status()).toBe(201);
  return response.json();
}

for (const width of [1366, 390, 320]) {
  test.describe(width + "px", () => {
    const mobile = width < 800;
    test.use({ viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile });
    test("詳細から編集し、削除の取り消し・再試行・確定後の一覧と保存結果を確認する", async ({ page }) => {
      await loginByAPI(page.request, "delete-" + width + "@example.test");
      await page.addInitScript(theme => {
        localStorage.setItem("taka.display.v1", JSON.stringify({ theme, sky: "off" }));
      }, width === 390 ? "dark" : "light");
      const keep = await create(page, "来週の予定を確認する");
      const task = await create(page, title);
      const url = "/api/tasks/requests/" + task.id;
      const writes: string[] = [];
      page.on("request", request => {
        if (request.url().endsWith(url)) writes.push(request.method());
      });
      await page.goto("/app#tasks");
      const cards = page.locator(mobile ? "#list .row" : "#board .card");
      await cards.filter({ hasText: title }).first().click();
      await page.getByRole("button", { name: "依頼を編集" }).click();
      const editor = page.locator("#request-editor");
      const remove = editor.getByRole("button", { name: "タスクを削除", exact: true });
      const confirm = page.getByRole("dialog", { name: "タスクを削除しますか？" });
      const commit = confirm.getByRole("button", { name: "削除する", exact: true });
      const shot = async (state: string) => {
        if (process.env.TAKA_DELETE_EVIDENCE && width !== 320)
          await page.screenshot({ path: process.env.TAKA_DELETE_EVIDENCE + "/" + width + "-" + state + ".png", animations: "disabled" });
      };
      const footer = editor.locator("footer");
      const scrollToEnd = () => editor.evaluate(el => { el.scrollTop = el.scrollHeight; });
      const aboveFooter = () => editor.evaluate(el => {
        const button = el.querySelector("[data-delete-request]")!.getBoundingClientRect();
        return button.bottom <= el.querySelector("footer")!.getBoundingClientRect().top;
      });
      await expect(footer.getByRole("button")).toHaveText(["キャンセル", "変更を保存"]);
      await expect(footer).toBeInViewport();
      await expect(editor.locator("[data-detailed-fields] > [data-delete-request]:last-child")).toHaveCount(1);
      expect(await aboveFooter()).toBe(false);
      await shot("initial");
      await scrollToEnd();
      await expect(remove).toBeInViewport({ ratio: 1 });
      expect(await aboveFooter()).toBe(true);
      expect(await remove.evaluate(button => {
        const [red, , blue] = getComputedStyle(button).color.match(/\d+/g)!.map(Number);
        return red > blue;
      })).toBe(true);
      await expect(editor.getByRole("button", { name: "変更を保存" })).toBeInViewport();
      expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await shot("editor");
      const input = editor.getByLabel("タイトル", { exact: true });
      await input.fill("保存していない変更");
      await scrollToEnd();
      await remove.click();
      await expect(confirm).toContainText(title);
      await expect(confirm).not.toContainText("保存していない変更");
      await expect(confirm.getByRole("button", { name: "編集に戻る" })).toBeFocused();
      await shot("confirm");
      await confirm.getByRole("button", { name: "編集に戻る" }).click();
      await expect(input).toHaveValue("保存していない変更");
      await remove.click();
      await page.keyboard.press("Escape");
      await expect(confirm).toBeHidden();
      await expect(editor).toBeVisible();
      expect(writes).toEqual([]);
      expect((await (await page.request.get("/api/tasks/" + task.id)).json()).title).toBe(title);

      await remove.click();
      await page.route("**" + url, route => route.abort(), { times: 1 });
      await commit.click();
      await expect(page.locator(".taka-toast[role=alert]")).toContainText("通信に失敗");
      await expect(input).toHaveValue("保存していない変更");
      await remove.click();
      const pending = Promise.withResolvers<void>();
      await page.route("**" + url, async route => {
        await pending.promise;
        await route.continue();
      }, { times: 1 });
      if (width === 320) await page.route("**/api/tasks/board", route => route.abort(), { times: 1 });
      await commit.click();
      try {
        await expect(confirm.locator("[aria-busy=true]")).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(confirm).toBeVisible();
        await expect(confirm.getByRole("button", { name: "編集に戻る" })).toBeDisabled();
      } finally {
        pending.resolve();
      }
      await expect(editor).toBeHidden();
      await expect(page).toHaveURL(/#tasks$/);
      await expect(cards.filter({ hasText: keep.title }).first()).toBeVisible();
      await expect(cards.filter({ hasText: title })).toHaveCount(0);
      if (width === 320) {
        const retry = page.locator("#load-state [data-board-retry]");
        await retry.click();
        await expect(retry).toBeHidden();
        await expect(cards.filter({ hasText: title })).toHaveCount(0);
      }
      expect(writes).toEqual(["DELETE", "DELETE"]);
      expect((await page.request.get("/api/tasks/" + task.id)).status()).toBe(404);
      await page.reload();
      await expect(cards.filter({ hasText: keep.title }).first()).toBeVisible();
      await expect(cards.filter({ hasText: title })).toHaveCount(0);
    });
  });
}

test("編集中の別画面の更新・AI キー・外部サイトからの削除を拒否する", async ({ page }) => {
  await loginByAPI(page.request, "delete-stale@example.test");
  const { token } = await registerAgent(page, "編集確認");
  const task = await create(page, title);
  const path = "/requests/" + task.id;
  const url = "/api/tasks" + path;
  const requestVersion = Date.parse(task.requestUpdatedAt);
  const data = { requestVersion, assignmentVersion: task.assignmentVersion, tagRevision: task.tagRevision };
  await agentClient(page, token)(path, data, 403, "DELETE");
  expect((await page.request.delete(url, { headers: { origin: "https://other.example" }, data })).status()).toBe(403);
  await page.goto("/app#tasks/" + task.id);
  await page.getByRole("button", { name: "依頼を編集" }).click();
  const editor = page.locator("#request-editor");
  await editor.getByRole("button", { name: "タスクを削除" }).click();
  const changed = await page.request.patch(url, {
    headers: { origin: localOrigin() }, data: { title: "別画面で変更", requestVersion },
  });
  expect(changed.status()).toBe(200);
  await page.getByRole("button", { name: "削除する", exact: true }).click();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("最新");
  await expect(editor).toBeVisible();
  expect((await (await page.request.get("/api/tasks/" + task.id)).json()).title).toBe("別画面で変更");
});

test("新規作成では削除を出さず、子のある親の削除は理由を示して止める", async ({ page }) => {
  await loginByAPI(page.request, "delete-child@example.test");
  const parent = await create(page, title);
  const child = await page.request.post("/api/tasks/requests", {
    headers: { origin: localOrigin() },
    data: { requestId: randomUUID(), title: "写真を選ぶ", parentId: parent.id },
  });
  expect(child.status()).toBe(201);
  const sub = await child.json();
  await page.goto("/app#create");
  await expect(page.locator("#page-create").getByLabel("タイトル", { exact: true })).toBeVisible();
  await expect(page.locator("[data-delete-request]")).toHaveCount(0);
  await page.goto("/app#tasks/" + parent.id);
  await page.getByRole("button", { name: "依頼を編集" }).click();
  await page.getByRole("button", { name: "タスクを削除" }).click();
  await page.getByRole("button", { name: "削除する", exact: true }).click();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("サブタスク");
  await expect(page.locator("#request-editor")).toBeVisible();
  await page.locator("#request-editor").getByRole("button", { name: "キャンセル" }).click();
  expect((await (await page.request.get("/api/tasks/" + sub.id)).json()).parentId).toBe(parent.id);
});
