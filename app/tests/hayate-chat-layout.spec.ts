import { stubHayate, confirmAsk } from "./hayate-provider";
import { expect, test } from "@playwright/test";
import { setup } from "./workflow";

test.beforeEach(async ({page}) => { await stubHayate(page); });

test.use({ viewport: { width: 320, height: 800 }, hasTouch: true, isMobile: true });

test("最初の送信で相棒が上へ移動し、履歴だけがスクロールする", async ({ page }, info) => {
  await setup(page, "hayate-scroll-chat");
  await page.goto("/#todo");
  const launch = page.locator("#ask-hayate");
  await launch.click();
  const dialog = page.locator(".hayate-ask");
  const pane = dialog.getByRole("region", { name: "会話の履歴" });
  const input = dialog.getByRole("textbox");
  const bird = dialog.locator(".ask-sky img");
  const before = (await bird.boundingBox())!;
  await input.fill("こんにちは");
  await expect(dialog).not.toHaveAttribute("data-conversation");
  await expect(pane).toBeHidden();
  await input.dispatchEvent("compositionstart");
  await input.press("Enter");
  await expect(dialog).not.toHaveAttribute("data-conversation");
  await input.dispatchEvent("compositionend");
  await input.press("Enter");
  await confirmAsk(dialog);
  await expect(dialog).toHaveAttribute("data-conversation", "");
  await expect(pane).toBeVisible();
  await expect(dialog.locator(".hayate-answer")).toContainText("こんにちは");
  await expect.poll(async () => (await bird.boundingBox())!.height).toBeLessThan(50);
  expect((await bird.boundingBox())!.y).toBeLessThan(before.y);
  for (const text of Array.from({ length: 9 }, (_, i) => i % 2 ? "ありがとう" : "何ができるの？")) {
    await input.fill(text);
    await expect(pane.getByText("こんにちは", { exact:true })).toBeVisible();
    await input.press("Enter");
    await confirmAsk(dialog);
  }
  await expect(pane.locator(".hayate-chat-history .hayate-chat-turn")).toHaveCount(9);
  await input.fill("来週の案内を準備するタスクを作成して");
  await input.press("Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-task-snapshot")).toBeVisible();
  await input.fill("来週の資料を準備するタスクを作成して");
  await input.press("Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-task-snapshot")).toHaveCount(1);
  await expect(dialog.locator(".hayate-task-snapshot")).toHaveText("来週の資料を準備するタスクを作成して");
  await expect(pane.locator(".hayate-chat-history")).toContainText("来週の案内を準備するタスクを作成して");
  await input.fill("ありがとう");
  await input.press("Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer")).toHaveCount(1);

  expect(await pane.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await pane.evaluate(el => { el.scrollTop = 0; });
  await expect(pane.getByText("こんにちは", { exact:true })).toBeInViewport();
  expect((await input.boundingBox())!.y).toBeGreaterThan((await pane.boundingBox())!.y);
  if (process.env.TAKA_SCREENSHOTS) {
    await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.screenshot({ path: info.outputPath("hayate-chat-320.png") });
  }
  await page.setViewportSize({ width: 320, height: 410 });
  await expect.poll(async () => {
    const composer = (await input.boundingBox())!;
    return composer.y + composer.height;
  }).toBeLessThan(410);
  await dialog.getByRole("button", { name:"閉じる" }).click();
  await expect(dialog).toHaveCount(0);
  await page.emulateMedia({ reducedMotion:"reduce" });
  await launch.click();
  await expect(pane).toBeHidden();
  await input.fill("ありがとう");
  await input.press("Enter");
  await confirmAsk(dialog);
  await expect(pane).toBeVisible();
  await expect(pane.locator(".hayate-chat-history")).toBeEmpty();
  expect(await bird.evaluate(el => el.getAnimations().some(a => a.id === "hayate-chat-shift"))).toBe(false);
});
