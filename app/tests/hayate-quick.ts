import { confirmAsk } from "./hayate-provider";
import { expect, type Locator, type Page } from "@playwright/test";

export async function openHayateShortcut(page: Page) {
  const desktop = page.locator("#ask-hayate");
  await expect(desktop).toBeAttached();
  if (await desktop.isVisible()) {
    await desktop.click();
  } else {
    await page.getByRole("button", { name: "設定を開く" }).click();
    await page.locator("#settings-menu [data-ask-companion]").click();
  }
}

export async function openHayate(page: Page, viaOrb = true, name = "ハヤテ") {
  const dialog = page.getByRole("dialog", { name: name + "に聞く" });
  if (viaOrb) {
    const orb = page.locator("nav .home-icon");
    const box = (await orb.boundingBox())!;
    const session = await page.context().newCDPSession(page);
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    try { await dialog.waitFor({ state: "visible" }); }
    finally {
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await session.detach();
    }
  } else {
    await openHayateShortcut(page);
  }
  await expect(dialog.locator("form")).not.toHaveAttribute("inert");
  return dialog;
}

export async function proposeQuick(dialog: Locator, text: string) {
  const input = dialog.getByRole("textbox");
  await input.fill(text);
  await input.press("Control+Enter");
  await confirmAsk(dialog);
  await openProposal(dialog);
}

export async function openProposal(dialog: Locator) {
  await dialog.getByRole("button", { name: /タスク案を確認/ }).click();
  await expect(dialog.getByRole("dialog", { name: "タスク案の確認" })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "この内容でタスクを作成しますか？" })).toBeVisible();
}
