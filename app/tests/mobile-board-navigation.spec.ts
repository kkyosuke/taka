import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.237" }, reducedMotion: "reduce" });

test("320pxの常設お知らせと追加を使い、別タブで既読後も戻る・下書きが保たれる", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await login(page, "five-nav@example.test");
  const ownerOrigin = new URL(page.url()).origin;
  // Keep this board's synthetic messages out of the shared mail-dispatch test.
  for (const topic of ["question", "completion"]) {
    const quiet = await page.request.patch("/api/tasks/notifications", {
      headers: { origin: ownerOrigin }, data: { topic, enabled: false },
    });
    expect(quiet.ok()).toBe(true);
  }
  const api = agentClient(page, (await registerAgent(page, "五つのナビ")).token);
  const prep = await api("", { title: "最後の準備" }, 201);
  const first = await api("", { title: "準備完了のお知らせ1", dependencyIds: [prep.id] }, 201);
  await api("", { title: "準備完了のお知らせ2", dependencyIds: [prep.id] }, 201);
  await api("/" + prep.id + "/claim", { assignedOnly: false });
  const question = await api("", { title: "返信下書きの確認" }, 201);
  await api("/" + question.id + "/claim", { assignedOnly: false });
  await api("/" + question.id + "/questions", { version: 1, message: "下書きを記入してください。" });
  await page.reload();

  const nav = page.getByRole("navigation", { name: "メイン" });
  const notice = nav.getByRole("link", { name: /^お知らせ/ });
  const add = nav.getByRole("link", { name: "タスクを追加" });
  const deskLabel = nav.getByRole("link", { name: "タスク一覧" });
  const draft = page.locator("#cards textarea");
  const noticeHeading = page.getByRole("heading", { name: "お知らせ", exact: true });
  const create = page.locator("#page-create");
  const badge = nav.locator("#mobile-notice-count");
  const todo = nav.getByRole("link", { name: /^Todo/ });

  await expect(notice).toBeVisible();
  await expect(add).toBeEnabled();
  const boxes = await Promise.all([deskLabel, add, todo, nav.getByRole("link", { name: "定期タスク" }), notice].map((node) => node.boundingBox()));
  expect(boxes.every((b) => b && b.width >= 44)).toBe(true);
  expect((await todo.locator(".home-icon").boundingBox())!.width).toBeLessThanOrEqual(boxes[2]!.width);
  expect(boxes.map((b) => b!.x)).toEqual([...boxes].map((b) => b!.x).sort((a, b) => a - b));
  const saves: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/tasks")
      saves.push(request.url());
  });
  await draft.fill("消えない下書き");
  await notice.press("Enter");
  await expect(noticeHeading).toBeFocused();
  await expect(notice).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("新しいお知らせはありません")).toBeVisible();
  await expect(badge).toBeHidden();
  for (const destination of [notice, deskLabel, nav.getByRole("link", { name: "定期タスク" }), todo]) {
    await destination.click();
    await expect(destination).toHaveAttribute("aria-current", "page");
    const before = page.url();
    await add.press("Enter");
    await expect(create).toBeVisible();
    await expect(create.getByRole("heading", { name: "作成", exact: true })).toBeFocused();
    await expect(page).toHaveURL(/#create$/);
    await expect(add).toHaveAttribute("aria-current", "page");
    await create.getByRole("button", { name: "キャンセル" }).click();
    await expect(page).toHaveURL(before);
    await expect(add).toBeFocused();
  }
  await expect(draft).toHaveValue("消えない下書き");
  expect(saves).toEqual([]);

  await api("/" + prep.id + "/complete", { version: 1, message: "準備ができました" });
  await notice.click();
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  const panel = page.locator("#todo-notices");
  await expect(badge).toHaveText("2");
  await expect(panel.getByRole("link", { name: "準備完了のお知らせ1" })).toHaveAttribute("href", "#notices/" + first.id);
  await panel.getByRole("link", { name: "準備完了のお知らせ1" }).click();
  await expect(page.locator("#w02").getByRole("heading", { name: "準備完了のお知らせ1" })).toBeVisible();
  await page.locator("#w02").getByRole("button", { name: "お知らせに戻る" }).click();
  await expect(noticeHeading).toBeFocused();

  await panel.getByRole("button", { name: "確認済みにする：準備完了のお知らせ1" }).press("Enter");
  await expect(badge).toHaveText("1");
  await expect(noticeHeading).toBeFocused();
  await panel.getByRole("link", { name: "準備完了のお知らせ2" }).focus();
  const other = await page.context().newPage();
  try {
    await other.goto("/app#todo-notices");
    await expect(other.getByRole("heading", { name: "お知らせ", exact: true })).toBeFocused();
    await other.locator("#todo-notices").getByRole("button", { name: "確認済みにする：準備完了のお知らせ2" }).click();
    await expect(other.getByText("新しいお知らせはありません")).toBeVisible();
    await expect(other.getByRole("heading", { name: "お知らせ", exact: true })).toBeFocused();
  } finally {
    await other.close();
  }
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await expect(noticeHeading).toBeFocused();
  await expect(notice).toHaveAttribute("aria-current", "page");
  await expect(badge).toBeHidden();
  await expect(page.getByText("新しいお知らせはありません")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/#todo$/);
  await expect(draft).toHaveValue("消えない下書き");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(add).toBeVisible();
  await expect(notice).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1280, height: 844 });
  await expect(add).toBeHidden();
  await expect(notice).toBeHidden();
  await expect(deskLabel).toBeVisible();
});

test("操作デモには動作しない追加・お知らせを出さない", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/demo/preview.html#todo");
  await expect(page.locator("#mobile-new-request")).toBeHidden();
  await expect(page.locator("#mobile-notices-link")).toBeHidden();
  await expect(page.locator("nav a[href='#tasks']")).toBeVisible();
});
