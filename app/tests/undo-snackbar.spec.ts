import { expect, test } from "@playwright/test";
import { seedDisplay, setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.234" },
});

test("スマホでは確認ダイアログなしで候補上書き・スキップ・あとで確認・一時停止・遅延中止を下部 Undo スナックバーから取り消せる", async ({
  page,
}) => {
  const { api } = await setup(page, "undo-mobile");
  const makeQuestion = async (title: string, message: string, replyOptions: string[]) => {
    const { id } = await api("", { title }, 201);
    await api("/" + id + "/claim", { assignedOnly: false });
    await api("/" + id + "/questions", { version: 1, message, replyOptions });
    return id as string;
  };
  await makeQuestion(
    "公開ページの文言確認",
    "文言はこの案でよろしいですか？",
    ["はい、進めてください", "見出しだけ修正してください"],
  );
  await makeQuestion(
    "レポート集計の確認",
    "PDF と CSV の両方を出力しますか？",
    ["両方出力する", "PDF のみ"],
  );

  await seedDisplay(page, { theme: "light" });
  const dialogs: string[] = [];
  page.on("dialog", async (d) => {
    dialogs.push(d.message());
    await d.dismiss();
  });

  await page.goto("/app");
  const bar = page.locator(".undo-snackbar");
  const firstHeading = page.locator("#cards .deck:not(.outgoing) h1");
  await expect(firstHeading).toHaveText("公開ページの文言確認");

  // 1. Reply candidate overwrite without confirm dialog + Undo restores custom text.
  const textarea = page.locator("#cards form.reply textarea");
  await textarea.fill("独自の補足メモ");
  await page.locator("#cards .reply-options button").first().click();
  await expect(textarea).toHaveValue("はい、進めてください");
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("入力中の返信を候補に置き換えました");
  await capture(page, "undo-snackbar-mobile-390");
  await bar.getByRole("button", { name: "元に戻す" }).click();
  await expect(bar).toHaveCount(0);
  await expect(textarea).toHaveValue("独自の補足メモ");

  // 2. Skip card + Undo brings skipped card right back to front.
  await page.locator("#cards .skip").click();
  await expect(firstHeading).toHaveText("レポート集計の確認");
  await expect(bar).toContainText("スキップしました");
  await bar.getByRole("button", { name: "元に戻す" }).click();
  await expect(firstHeading).toHaveText("公開ページの文言確認");

  // 3. Snooze ("あとで") + Undo returns task to Todo.
  await page.locator("#cards .later-trigger").click();
  await page.locator("dialog.later-popup[open] .hayate-choices button").first().click();
  await expect(firstHeading).toHaveText("レポート集計の確認");
  await expect(bar).toContainText("「あとで確認」に移動しました");
  await bar.getByRole("button", { name: "元に戻す" }).click();
  await expect(firstHeading).toHaveText("公開ページの文言確認");

  // 4. Dark mode task detail: pause Undo & delayed-commit cancel Undo on an in_progress task.
  const { id: progressId } = await api("", { title: "ダーク画面での進行中タスク" }, 201);
  await api("/" + progressId + "/claim", { assignedOnly: false });

  await setDarkMode(page);
  const cancelCalls: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/cancel")) cancelCalls.push(req.url());
  });
  await page.goto("/app?dark#tasks/" + progressId);
  const detail = page.locator("#w02");
  await expect(detail.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();

  await detail.getByRole("button", { name: "一時停止", exact: true }).click();
  await expect(detail.getByRole("button", { name: "作業を再開", exact: true })).toBeVisible();
  await expect(bar).toContainText("作業を一時停止しました");
  await bar.getByRole("button", { name: "元に戻す" }).click();
  await expect(detail.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();

  // Delayed-commit cancel -> Undo before commit sends zero /cancel requests.
  await detail.getByRole("button", { name: "中止する" }).click();
  await expect(bar).toContainText("タスクを中止します…");
  await capture(page, "undo-snackbar-mobile-dark-390");
  expect(cancelCalls).toHaveLength(0);
  await bar.getByRole("button", { name: "元に戻す" }).click();
  await expect(bar).toHaveCount(0);
  expect(cancelCalls).toHaveLength(0);
  await expect(detail.getByRole("button", { name: "中止する" })).toBeVisible();

  // Closing the snackbar commits the delayed cancel immediately.
  await detail.getByRole("button", { name: "中止する" }).click();
  await expect(bar).toContainText("タスクを中止します…");
  await bar.getByRole("button", { name: "閉じる" }).click();
  await expect(detail).toContainText("中止日時");
  expect(cancelCalls).toHaveLength(1);
  expect(dialogs).toEqual([]);
});

test("PC でも「あとで確認」の移動を下部 Undo スナックバーから取り消せる", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 });
  const { ask } = await setup(page, "undo-pc");
  await ask("PC スヌーズ取り消し確認");

  await seedDisplay(page, { theme: "light" });
  await page.goto("/app");
  await page.locator("#cards .later-trigger").click();
  await page.locator("dialog.later-popup[open] .hayate-choices button").first().click();

  const bar = page.locator(".undo-snackbar");
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("「あとで確認」に移動しました");
  await capture(page, "undo-snackbar-pc-1280");
  await bar.getByRole("button", { name: "元に戻す" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.locator("#cards")).toContainText("PC スヌーズ取り消し確認");
});
