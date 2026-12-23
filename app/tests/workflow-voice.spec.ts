import { stubHayate, confirmAsk } from "./hayate-provider";
import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
import { openHayate, openHayateShortcut, openProposal } from "./hayate-quick";

test.beforeEach(async ({page}) => { await stubHayate(page); });

test("音声を追記し、返信と依頼は送信前に編集できる", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { SpeechRecognition: class {
      start() {
        const r = this as unknown as { onresult: (e: object) => void; onend: () => void };
        r.onresult({ resultIndex: 0, results: [[{ transcript: "公開します" }]] });
        r.onend();
      }
    } });
  });
  const { ask } = await setup(page, "voice");
  await ask("新着情報の確認");
  await page.goto("/app");
  page.on("dialog", d => d.accept());
  await page.locator("#cards textarea").fill("明日");
  await page.locator("#cards .voice-button").click();
  await expect(page.locator("#cards textarea")).toHaveValue("明日公開します");
  await capture(page, "voice");
  await page.locator("#mobile-new-request").click();
  await page.locator("#create-editor .voice-button:visible").click();
  await expect(page.locator('#create-editor [name=description]')).toHaveValue("公開します");
  const hayate = await openHayate(page, false);
  await hayate.getByRole("button", { name: "音声入力" }).click();
  await expect(hayate.getByRole("textbox")).toHaveValue("公開します");
  await hayate.getByRole("textbox").fill("公開前にリンクを確認して");
  await hayate.getByRole("textbox").press("Control+Enter");
  await confirmAsk(hayate);
  await openProposal(hayate);
  await expect(hayate.getByRole("button", { name: "タスクを作成" })).toBeVisible();
});

test("マイクの停止と開始失敗で操作名が戻り、キーボード入力は失われない", async ({ page }) => {
  await setup(page, "voice-retry", { open: true });
  await page.locator("#mobile-new-request").click();
  const editor = page.locator("#create-editor");
  const requestText = editor.getByRole("textbox", { name: /やりたいこと|作業内容/ });
  const mic = editor.getByRole("button", { name: "音声入力" });
  const stop = editor.getByRole("button", { name: "停止", exact: true });
  await requestText.fill("カレンダーを追加する");
  await page.evaluate(() => {
    let attempt = 0;
    Object.assign(window, { SpeechRecognition: class {
      onend?: () => void;
      start() {
        if (attempt++ === 1) throw new Error("service unavailable");
      }
      stop() { this.onend?.(); }
    } });
  });
  const alerts: string[] = [];
  page.on("dialog", async dialog => {
    if (dialog.type() === "alert") alerts.push(dialog.message());
    await dialog.accept();
  });
  await mic.press("Enter");
  await expect(stop).toHaveAttribute("title", "音声入力を停止");
  await expect(stop.locator("svg")).toBeVisible();
  await capture(page, "voice-active");
  await stop.press("Enter");
  await mic.press("Enter");
  await expect(mic).toBeVisible();
  expect(alerts).toEqual(["マイクを開始できません。文字で入力してください。"]);
  await expect(requestText).toHaveValue("カレンダーを追加する");
  await mic.click();
  await stop.click();
  await expect(mic).toHaveText("");
  await expect(requestText).toHaveValue("カレンダーを追加する");

  await openHayateShortcut(page);
  const ask = page.locator(".hayate-ask");
  const askMic = ask.getByRole("button", { name: "音声入力" });
  await expect(askMic).toBeVisible();
  await expect(askMic.locator("svg")).toHaveCount(0);
  const mask = () => ask.locator(".voice-button").evaluate(el =>
    getComputedStyle(el, "::before").maskImage);
  expect(await mask()).toContain("ask-mic.svg");
  const before = await askMic.boundingBox();
  await askMic.click();
  const askStop = ask.getByRole("button", { name: "停止", exact: true });
  await expect(askStop).toBeVisible();
  expect(await mask()).toBe("none");
  expect(await askStop.boundingBox()).toEqual(before);
  await askStop.click();
  await expect(askMic).toBeVisible();
  expect(await mask()).toContain("ask-mic.svg");
});
