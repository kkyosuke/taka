import { expect, test, type Page } from "@playwright/test";
import { loginByAPI, submitEmailCode } from "./task-client";
import { capture, setup, fetchUnconditional } from "./workflow";

test.use({
  isMobile: true, hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.226" },
});

async function shortcuts(page: Page) {
  const response = await page.request.get("/taka.webmanifest");
  expect(response.ok()).toBe(true);
  const { shortcuts } = await response.json();
  return shortcuts.map((item: { url: string }) => item.url) as string[];
}

test("長押しの4項目は選んだ画面を一度だけ開き、送信や登録を行わない", async ({ page }) => {
  const { ask } = await setup(page, "pwa-shortcuts");
  const id = await ask("案内の公開を確認");
  const [chat, create, reply, today] = await shortcuts(page);
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().includes("/api/tasks/")) writes.push(request.url());
  });
  const modal = page.getByRole("dialog", { name: "ハヤテに聞く"});
  await page.goto(chat);
  await expect(modal.getByRole("textbox")).toBeEditable();
  await expect(page).toHaveURL("/app#todo");
  await capture(page, "shortcut-ask");
  await modal.getByRole("button", { name: "閉じる", exact: true }).click();
  await page.reload();
  await expect(page.locator("#cards .deck h1")).toHaveText("案内の公開を確認");
  await expect(modal).toBeHidden();

  await page.goto(create);
  await expect(page).toHaveURL("/app#create");
  await expect(page.locator("#create-editor").getByLabel("タイトル")).toBeEditable();
  await expect(page.locator(".pwa-startup")).toBeHidden();
  await capture(page, "shortcut-create");

  await page.goto(reply);
  await expect(page).toHaveURL("/app#todo");
  await expect(page.locator("#cards .deck h1")).toHaveText("案内の公開を確認");
  await expect(page.locator("#cards .deck").getByRole("textbox")).toBeEditable();
  await expect(modal).toBeHidden();
  await expect(page.locator(".pwa-startup")).toBeHidden();
  await capture(page, "shortcut-reply");

  await page.route("**/api/tasks/board", async route => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    const task = data.tasks.find((t: { id: string }) => t.id === id);
    Object.assign(task, { scheduleId: id, scheduledAt: data.today + "T09:30:00+09:00" });
    data.schedules = [{
      id, title: "公開前の確認", enabled: true, timeZone: "Asia/Tokyo",
      rule: { frequency: "daily", minute: 30, hour: 9 },
    }];
    await route.fulfill({ response, json: data });
  });
  await page.goto(today);
  await expect(page).toHaveURL("/app#schedules");
  const timeline = page.locator("#day-timeline");
  await expect(timeline.getByRole("link", { name: /案内の公開を確認/ })).toBeVisible();
  await expect(timeline.locator("time")).toHaveText("09:30");
  await expect(page.locator(".pwa-startup")).toBeHidden();
  await capture(page, "shortcut-today");
  await page.reload();
  await expect(timeline.locator("summary")).toContainText("1件");
  await expect(timeline).not.toHaveAttribute("open");
  expect(writes).toEqual([]);
});

test("ログイン・新規登録リンク・同意を経ても選択した相談画面に着く", async ({ page }) => {
  const [chat] = await shortcuts(page);
  await page.goto(chat);
  await expect(page).toHaveURL("/login?launch=ask");
  await page.locator('a[href="/register?launch=ask"]').click();
  await expect(page).toHaveURL("/register?launch=ask");
  await page.locator('a[href="/login?launch=ask"]').click();
  await submitEmailCode(page, "home-launch-ask@example.test");
  await expect(page).toHaveURL("/consent?launch=ask");
  await page.getByRole("checkbox", { name: "利用規約に同意する" }).check();
  await page.getByRole("checkbox", { name: "プライバシーポリシーに同意する" }).check();
  await page.getByRole("button", { name: "同意して続ける" }).click();
  await expect(page.getByRole("dialog", { name: "ハヤテに聞く"})).toBeVisible();
  await expect(page).toHaveURL("/app#todo");
});

test("通常のTodo起動・既存のリンクを優先し、0件のときも予定一覧を開く", async ({ page }) => {
  await setup(page, "shortcut-empty");
  await page.goto("/app?launch=ask#tasks");
  await expect(page).toHaveURL("/app#tasks");
  await expect(page.locator("#page-tasks")).toBeVisible();
  await expect(page.locator(".hayate-ask")).toHaveCount(0);
  await page.goto("/app?launch=today");
  await expect(page.locator("#overview")).toContainText("0 / 0");
  await expect(page.locator("#day-timeline")).toBeHidden();
  await page.goto("/app?launch=home");
  await expect(page.locator("#page-todo")).toBeVisible();
  await expect(page.locator(".pwa-startup")).toBeHidden();
  await expect(page.locator(".hayate-ask")).toHaveCount(0);
});

test.describe("PC", () => {
  test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 840 } });

  test("Chromiumが4項目を認識し、各アイコンを取得して相談を開ける", async ({ page }) => {
    await loginByAPI(page.request, "pwa-shortcut-desktop@example.test");
    await page.goto("/app");
    const client = await page.context().newCDPSession(page);
    const { manifest, data } = await client.send("Page.getAppManifest");
    await client.detach();
    const { shortcuts } = JSON.parse(data!);
    expect(manifest.shortcuts).toEqual(shortcuts.map(({ name, url }: { name: string; url: string }) =>
      ({ name, url: new URL(url, page.url()).href })));
    expect(manifest.shortcuts).toHaveLength(4);
    for (const item of shortcuts) {
      const icon = await page.request.get(item.icons[0].src);
      expect(icon.ok()).toBe(true);
      expect(icon.headers()["content-type"]).toContain("image/png");
    }
    await page.goto(manifest.shortcuts![0].url);
    await expect(page.getByRole("dialog", { name: "ハヤテに聞く" })).toBeVisible();
    await capture(page, "shortcut-desktop");
  });
});
