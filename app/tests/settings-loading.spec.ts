import { expect, test, type Page } from "@playwright/test";
import { setup, capture } from "./workflow";

test.use({ reducedMotion: "reduce", viewport: { width: 390, height: 844 } });

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

async function openSetting(page: Page, key: string) {
  await page.locator("#profile").click();
  await page.locator(`#settings-menu a[href="#${key}"]`).click();
  await expect(page).toHaveURL(new RegExp("#" + key + "$"));
}

test("設定の一覧は枠を先に表示し、取得失敗を空にせず再試行できる", async ({ page }) => {
  const { api } = await setup(page, "settings-loading-list");
  await api("", { title: "架空の表示確認用タスク" }, 201);
  const first = gate(), retry = gate();
  let calls = 0;
  await page.route("**/api/tasks/board", async route => {
    calls++;
    if (calls === 1) {
      await first.wait;
      await route.fulfill({ status: 503, json: { error: "test" } });
    } else {
      await retry.wait;
      await route.continue();
    }
  });
  const screen = page.locator("#settings-content");
  const heading = screen.getByRole("heading", { name: "プロジェクト管理", exact: true });
  const add = screen.getByRole("button", { name: "プロジェクトを追加" });
  const pending = screen.locator("[data-settings-pending]");
  try {
    await page.goto("/app?settings-fetch#projects");
    await expect(heading).toBeVisible();
    await expect(screen.getByRole("link", { name: "元の画面に戻る" })).toBeVisible();
    await expect(pending).toBeVisible();
    const position = await heading.boundingBox();
    await expect(add).toBeDisabled();
    await expect(screen).not.toContainText("まだありません");
    await expect(screen.locator(".settings-placeholder-line")).toHaveCount(2);
    await expect(screen.getByText("読み込み中…", { exact: true })).toHaveCount(0);
    await capture(page, "settings-project-wait");
    first.release();
    await expect(screen.getByRole("alert")).toHaveText("設定を取得できませんでした。");
    await screen.getByRole("button", { name: "再読み込み" }).press("Enter");
    await expect(pending).toBeVisible();
    await expect(screen.getByRole("link", { name: "元の画面に戻る" })).toBeFocused();
    await expect(add).toBeDisabled();
    retry.release();
    await expect(pending).toHaveCount(0);
    await expect(add).toBeEnabled();
    await expect(screen.getByText("プロジェクトはまだありません。")).toBeVisible();
    expect(await heading.boundingBox()).toEqual(position);
    expect(calls).toBe(2);
  } finally {
    first.release();
    retry.release();
  }
});

test("アカウントと通知設定は画面の枠を保ち、遅い通知が別画面を上書きしない", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await setup(page, "settings-loading-switch");
  const notices = gate(), account = gate();
  // Keep both routes installed. Expiring the last one while the other is
  // paused can make Playwright resume the pending request before release().
  await page.route("**/api/tasks/notifications/channels", async route => {
    await notices.wait;
    await route.continue();
  });
  await page.route("**/api/account/settings", async route => {
    await account.wait;
    await route.continue();
  });
  const main = page.locator("#settings-content");
  try {
    await page.goto("/app?settings-fetch#notifications");
    await expect(main.getByRole("heading", { name: "通知設定", exact: true })).toBeVisible();
    const title = main.getByRole("heading", { name: "受け取る通知", exact: true });
    await expect(title).toBeVisible();
    const options = main.locator("#channel-options");
    await expect(options.locator("[data-settings-pending=notifications]")).toBeVisible();
    await expect(options.getByRole("switch")).toHaveCount(0);
    await capture(page, "settings-email-wait");
    await openSetting(page, "account");
    await expect(main.locator("[data-settings-pending=account]")).toBeVisible();
    await expect(main.getByRole("heading", { name: "アカウント設定", exact: true })).toBeVisible();
    await expect(main.getByRole("link", { name: "元の画面に戻る" })).toBeVisible();
    const notificationResponse = page.waitForResponse("**/api/tasks/notifications/channels");
    notices.release();
    expect((await notificationResponse).ok()).toBe(true);
    await expect(options).toHaveCount(0);
    await expect(main.locator("[data-settings-pending=account]")).toBeVisible();
    await capture(page, "settings-account-wait");
    account.release();
    await expect(main.locator(".profile-editor")).toBeVisible();
    await expect(main.locator("[data-settings-pending]")).toHaveCount(0);
    await openSetting(page, "notifications");
    await expect(main.locator("#channel-preferences .channel-table").getByRole("switch")).toHaveCount(10);
    await expect(main.getByRole("switch", { name: "メール通知", exact: true })).toBeChecked();
    await expect(title).toHaveCount(1);
  } finally {
    notices.release();
    account.release();
  }
});
