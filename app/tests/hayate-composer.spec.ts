import { stubHayate, confirmAsk } from "./hayate-provider";
import { expect, test } from "@playwright/test";
import { setup } from "./workflow";

test.beforeEach(async ({page}) => { await stubHayate(page); });

test.use({ isMobile: true, hasTouch: true, reducedMotion: "reduce" });

for (const [width, launch] of [[320, "header"], [390, "orb"]] as const) {
  test(`質問入力の位置を保ち、変換・録音後も編集できる ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 580 });
    await page.addInitScript(() => {
      type Voice = { onresult?: (event: object) => void; onend?: () => void };
      let recognizer: Voice | undefined;
      Object.assign(window, {
        SpeechRecognition: class {
          start() { recognizer = this as Voice; }
          stop() { recognizer?.onend?.(); }
          abort() { recognizer?.onend?.(); }
        },
        synthesizeQuestion() {
          recognizer?.onresult?.({ resultIndex: 0, results: [[{ transcript: "の判断待ちは？" }]] });
          recognizer?.onend?.();
        },
      });
    });
    const { ask } = await setup(page, "hayate-alignment-" + width);
    await ask("資料の仕上がり確認");
    await page.goto("/?composer-test#todo");
    await expect(page.getByText("資料の仕上がり確認").first()).toBeVisible();

    if (launch === "orb") {
      const orb = page.locator("nav .home-icon");
      const box = (await orb.boundingBox())!;
      const session = await page.context().newCDPSession(page);
      await session.send("Input.dispatchTouchEvent", {
        type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
      });
      await expect(page.locator(".hayate-ask[open]")).toBeVisible();
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await session.detach();
    } else {
      await page.locator("#ask-hayate").tap();
    }

    const dialog = page.getByRole("dialog", { name: "ハヤテに聞く", exact: true });
    const form = dialog.locator("form");
    const field = dialog.getByRole("textbox", { name: "ハヤテへのメッセージ" });
    const send = form.getByRole("button", { name: launch === "orb" ? "送信" : "質問する" });
    const voice = form.locator(".voice-button");
    const layout = () => Promise.all([form, field, voice, send].map(async (control) => {
      const box = (await control.boundingBox())!;
      return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
    }));

    await expect(field).not.toBeFocused();
    await field.tap();
    await expect(field).toBeFocused();
    await field.fill("今日");
    if (process.env.TAKA_COMPOSER_EVIDENCE && width === 390) {
      await page.evaluate(() => document.fonts.ready);
      const area = (await form.boundingBox())!;
      await page.screenshot({
        path: process.env.TAKA_COMPOSER_EVIDENCE,
        clip: { x: 0, y: Math.floor(area.y - 36), width, height: 130 },
        animations: "disabled",
      });
    }
    await expect(field.locator("..").locator("svg")).toHaveCount(0);
    await field.fill("");
    await expect(send).toBeVisible();
    await expect(send).toBeDisabled();
    await expect(voice).toHaveCSS("display", "flex");
    const baseline = await layout();
    const [row, input, mic, action] = baseline;
    expect(input.y + input.height / 2).toBe(mic.y + mic.height / 2);
    expect(mic.y).toBe(action.y);
    expect(mic.height).toBe(action.height);
    expect(mic.width).toBeGreaterThanOrEqual(44);
    expect(action.width).toBeGreaterThanOrEqual(44);
    expect(mic.height).toBeGreaterThanOrEqual(44);
    expect(action.x + action.width).toBeLessThan(row.x + row.width);
    expect(action.x + action.width).toBeLessThanOrEqual(width);

    await field.focus();
    await field.dispatchEvent("compositionstart", { data: "" });
    await field.fill("きょう");
    await expect(send).toBeDisabled();
    await field.press("Enter");
    await expect(dialog.locator("section")).toBeHidden();
    await expect(field).toBeFocused();
    await field.dispatchEvent("compositionend", { data: "今日" });
    await field.fill("今日");
    await expect(send).toBeEnabled();
    expect(await layout()).toEqual(baseline);

    await field.press("Tab");
    await expect(voice).toBeFocused();
    page.once("dialog", (prompt) => prompt.accept());
    await voice.press("Space");
    await expect(form.getByRole("button", { name: "停止" })).toBeVisible();
    expect(await layout()).toEqual(baseline);
    await page.evaluate(() => (window as Window & { synthesizeQuestion?: () => void }).synthesizeQuestion?.());
    await expect(form.getByRole("button", { name: "音声入力" })).toBeVisible();
    await expect(field).toHaveValue("今日の判断待ちは？");
    expect(await layout()).toEqual(baseline);
    await field.fill("今日の判断待ち");
    await field.press("Enter");
    await confirmAsk(dialog);
    await expect(dialog.locator(".hayate-answer")).toContainText("資料の仕上がり確認");
    await dialog.getByRole("button", { name: "閉じる" }).tap();
    await expect(dialog).toHaveCount(0);
  });
}
