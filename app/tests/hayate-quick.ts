import { confirmAsk } from "./hayate-provider";
import { expect, type Locator, type Page } from "@playwright/test";

export async function openHayate(page: Page, viaOrb = true) {
  const dialog = page.getByRole("dialog", { name: "ハヤテに聞く" });
  if (viaOrb) {
    const orb = page.locator("nav .home-icon");
    const box = (await orb.boundingBox())!;
    const session = await page.context().newCDPSession(page);
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    try { await expect(dialog).toBeVisible(); }
    finally {
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await session.detach();
    }
  } else {
    await page.getByRole("button", { name: "ハヤテに聞く" }).click();
  }
  await expect(dialog.locator("form")).not.toHaveAttribute("inert");
  return dialog;
}

export async function proposeQuick(dialog: Locator, text: string) {
  const input = dialog.getByRole("textbox");
  await input.fill(text);
  await input.press("Enter");
  await confirmAsk(dialog);
  await expect(dialog.getByRole("heading", { name: "この内容でタスクを作成しますか？" })).toBeVisible();
}
