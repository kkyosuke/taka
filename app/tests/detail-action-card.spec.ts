import { expect, test } from "@playwright/test";
import { agentClient, loginByAPI, registerAgent } from "./task-client";

// Keep the test login separate from the mobile-optics rate-limit bucket.
test.use({ hasTouch: true, extraHTTPHeaders: { "x-forwarded-for": "198.51.100.199" } });

test("スマホのタスク操作はまとまったカード。停止・添付・まとめ・PCへの切替は従来どおり", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await loginByAPI(page.request, "task-actions-layout@example.test");
  const agent = await registerAgent(page, "確認担当");
  const api = agentClient(page, agent.token);
  const item = await api("", { title: "サンプルの作業" }, 201);
  await api("/" + item.id + "/claim", { assignedOnly: false });
  await page.goto("/app#tasks/" + item.id);
  const card = page.locator(".detail-action-card");
  const title = card.getByRole("heading", { name: "このタスクでできること" });
  const pause = card.getByRole("button", { name: "一時停止", exact: true });
  const restart = card.getByRole("button", { name: "作業を再開" });
  const cancel = card.getByRole("button", { name: "中止する" });
  const duplicate = card.getByRole("region", { name: "同じ作業のまとめ" });
  const attachments = card.getByRole("region", { name: "添付ファイル" });
  await expect(title).toBeVisible();
  await expect(pause).toBeVisible();
  await expect(card.getByRole("button", { name: /サブタスクを追加/ })).toBeVisible();
  await expect(cancel).toBeVisible();
  const add = card.getByRole("button", { name: /サブタスクを追加/ });
  const consolidate = duplicate.getByRole("button", { name: "同じ作業のタスクをまとめる" });
  for (const action of [pause, add, cancel, consolidate, attachments.getByLabel("ファイルを選ぶ")]) {
    await expect(action).toBeVisible();
    const box = await action.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);
  }
  for (const action of [pause, add, cancel]) {
    await expect(action.locator(".detail-action-label svg")).toBeVisible();
  }
  await expect(cancel.locator(".detail-action-label")).toHaveText("中止");
  expect((await consolidate.boundingBox())?.height).toBe(44);
  await expect(duplicate.getByRole("heading", { name: "同じ作業のまとめ" }).locator(".detail-action-full")).toBeHidden();
  for (const section of [duplicate, attachments]) {
    const row = section.locator(".detail-utility-head");
    const title = row.getByRole("heading");
    await expect(title).toHaveCSS("padding-bottom", "0px");
    await expect(title).toHaveCSS("border-bottom-width", "0px");
    const centers = await row.locator("h2, .detail-utility-icon, .detail-utility-count, .detail-utility-affordance").evaluateAll(
      (items) => items.map((item) => {
        const { y, height } = item.getBoundingClientRect();
        return y + height / 2;
      }),
    );
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
    await expect(row.locator(".detail-utility-affordance")).toBeVisible();
    await expect(row.locator(".detail-utility-affordance")).toHaveText("");
  }
  await expect(duplicate.locator(".detail-utility-count")).toHaveText("0件");
  await expect(duplicate.getByText("まとまっているタスクはありません。")).toBeHidden();
  await expect(attachments.locator(".detail-utility-count")).toHaveText("0件");
  await expect(attachments.getByText("添付ファイルはありません。")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const evidence = process.env.TAKA_ACTION_CARD_SCREENSHOTS;
  if (evidence) {
    await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await card.screenshot({ path: evidence + "/mobile-320.png", animations: "disabled" });
  }
  // A focus event even for a single frame can open Android's keyboard.
  await page.evaluate(() => document.addEventListener("focusin", event => {
    if (event.target instanceof HTMLElement && event.target.matches(
      "#duplicate-query, #request-editor input[name=title], #request-editor textarea",
    )) document.body.dataset.detailTextFocused = "true";
  }));
  await consolidate.tap();
  const picker = page.getByRole("dialog", { name: "代表タスクを選ぶ" });
  await expect(picker.getByRole("heading")).toBeFocused();
  await expect(page.locator("body")).not.toHaveAttribute("data-detail-text-focused", "true");
  await picker.getByRole("searchbox").tap();
  await expect(picker.getByRole("searchbox")).toBeFocused();
  await picker.getByRole("button", { name: "キャンセル", exact: true }).tap();
  await expect(consolidate).toBeFocused();
  await page.evaluate(() => delete document.body.dataset.detailTextFocused);

  await add.tap();
  const requestEditor = page.locator("#request-editor");
  await expect(requestEditor.getByRole("heading", { name: "サブタスクを追加" })).toBeFocused();
  await expect(page.locator("body")).not.toHaveAttribute("data-detail-text-focused", "true");
  await requestEditor.getByLabel("タイトル").tap();
  await expect(requestEditor.getByLabel("タイトル")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(requestEditor).toHaveCount(0);

  page.once("dialog", (dialog) => dialog.dismiss());
  await cancel.click();
  await expect(pause).toBeVisible();
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("外部処理は直接停止できません");
    await dialog.accept();
  });
  const beforeToggle = await pause.boundingBox();
  await pause.focus();
  await page.keyboard.press("Enter");
  await expect(restart).toBeVisible();
  await expect(restart).toBeFocused();
  const afterToggle = await restart.boundingBox();
  expect(afterToggle?.x).toBe(beforeToggle?.x);
  expect(afterToggle?.width).toBe(beforeToggle?.width);
  await expect(restart.locator(".detail-action-label")).toHaveText("再開");
  await expect(card.getByText("一時停止中", { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  if (evidence) {
    await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await card.screenshot({ path: evidence + "/mobile-390-paused.png", animations: "disabled" });
  }
  const hint = attachments.locator(".attachment-hint");
  await expect(hint).toBeHidden();
  const file = attachments.getByLabel("ファイルを選ぶ");
  await file.setInputFiles({ name: "検証用メモ.html", mimeType: "text/html", buffer: Buffer.from("<p>合成の資料</p>") });
  const deleteOnly = process.env.TAKA_PREVIEW_ATTACHMENT_POLICY === "1";
  await expect(attachments.locator(".attachment-hint")).toContainText(deleteOnly ? "最大 512 KiB" : "添付時に担当 AI に共有します。引き継ぎ先の AI も閲覧できます");
  await expect(attachments.locator(".attachment-hint")).toBeVisible();
  if (evidence) await attachments.screenshot({ path: evidence + "/pending-390.png" });
  // The work refresh redraws details but must keep the selected file and handler.
  await restart.click();
  await expect(pause).toBeVisible();
  await expect(attachments.locator(".attachment-selection")).toContainText("検証用メモ.html");
  await attachments.getByRole("button", { name: deleteOnly ? "担当AI・引き継ぎ先と共有して保存" : "添付する" }).click();
  await expect(attachments.locator(".detail-utility-count")).toHaveText("1件");
  await expect(attachments.getByRole("button", { name: /検証用メモ.html をプレビュー/ })).toBeVisible();
  await expect(page.locator(".taka-toast")).toContainText("ファイルを添付しました。");
  if (evidence) {
    await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await card.screenshot({ path: evidence + "/mobile-390.png", animations: "disabled" });
  }

  await page.setViewportSize({ width: 1280, height: 840 });
  await expect(title).toBeHidden();
  await expect(card).toHaveCSS("display", "contents");
  await expect(pause.locator(".detail-action-label")).toBeHidden();
  await expect(add.locator(".detail-action-full")).toBeVisible();
  await expect(attachments.locator(".attachment-pick-full")).toBeVisible();
  await expect(attachments.locator(".detail-utility-affordance")).toBeHidden();
  await expect(duplicate.locator(".detail-utility-affordance")).toBeHidden();
  await expect(pause).toBeVisible();
  await expect(hint).toBeHidden();
  if (evidence) await attachments.screenshot({ path: evidence + "/files-pc.png" });
  await file.setInputFiles({ name: "追加資料.html", mimeType: "text/html", buffer: Buffer.from("<p>架空の資料</p>") });
  await expect(hint).toBeVisible();
  await expect(hint).toContainText("PNG・JPEG・静的 HTML・Markdown・CSV・テキスト · 最大 512 KiB／PDF · 最大 5 MB");
  const confirm = attachments.getByRole("button", {name:deleteOnly ? "担当AI・引き継ぎ先と共有して保存" : "添付する"});
  await expect(confirm).toBeVisible();
  await expect(confirm).toHaveAccessibleDescription(/最大 512 KiB/);
  if (!deleteOnly) await expect(hint).toContainText("担当 AI に共有します。引き継ぎ先の AI も閲覧できます。");
  if (evidence) await attachments.screenshot({ path: evidence + "/pending-pc.png" });
  await attachments.getByRole("button", {name:"選択を解除"}).click();
  await expect(hint).toBeHidden();
  await expect(confirm).toBeHidden();
  await expect(attachments.locator(".detail-utility-count")).toHaveText("1件");
  await file.setInputFiles({ name:"制限確認.png", mimeType:"image/png", buffer:Buffer.alloc(512*1024+1) });
  await confirm.click();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("512 KiB 以下");
  await expect(attachments.locator(".detail-utility-count")).toHaveText("1件");
  await expect(duplicate.getByText("まとまっているタスクはありません。")).toBeVisible();
});
