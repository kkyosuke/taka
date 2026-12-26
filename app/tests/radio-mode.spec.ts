import { expect, test } from "@playwright/test";
import { seedDisplay, setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.238" },
});

test("ラジオ／ブリーフィングモードで読み上げ・速度変更・音声返信プレビューと明示送信ができる（モバイルライト／ダーク・PC）", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const spoken: Array<{ text: string; rate: number; lang: string }> = [];
    (window as unknown as { __spoken: typeof spoken }).__spoken = spoken;
    class FakeUtterance {
      text: string;
      rate = 1;
      lang = "";
      onend?: () => void;
      onerror?: () => void;
      constructor(text: string) {
        this.text = text;
      }
    }
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      configurable: true,
      value: FakeUtterance,
    });
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speak(u: FakeUtterance & { onstart?: () => void }) {
          u.onstart?.();
          spoken.push({ text: u.text, rate: u.rate, lang: u.lang });
        },
        cancel() {},
      },
    });
    Object.defineProperty(window, "SpeechRecognition", {
      configurable: true,
      value: class {
        onresult?: (e: object) => void;
        onend?: () => void;
        start() {
          this.onresult?.({
            resultIndex: 0,
            results: [[{ transcript: "その案で進めてください" }]],
          });
          this.onend?.();
        }
        abort() {}
      },
    });
  });

  const { api } = await setup(page, "radio-mode");
  const { id: taskId } = await api("", { title: "新着案内の最終確認" }, 201);
  await api("/" + taskId + "/claim", { assignedOnly: false });
  await api("/" + taskId + "/questions", {
    version: 1,
    questionType: "text",
    message: "詳細ページ https://example.test/release を公開してもよいですか？",
  });

  await seedDisplay(page, { theme: "light" });
  const replies: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/replies")) replies.push(req.url());
  });

  await page.goto("/app#todo");
  const trigger = page.locator("#page-todo .radio-briefing-trigger:visible").first();
  await expect(trigger).toBeVisible();
  await trigger.click();

  const dialog = page.locator("dialog.radio-briefing-dialog[open]");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("1 / 2");
  await expect(dialog).toContainText("確認待ちの Todo が 1 件あります");

  expect(await page.evaluate(() => (window as unknown as { __spoken: unknown[] }).__spoken)).toHaveLength(0);
  // Play summary, change speed to 1.25x, advance to question segment.
  await dialog.locator("[data-radio-play]").click();
  await dialog.locator("[data-radio-rate]").click();
  await expect(dialog.locator("[data-radio-rate]")).toHaveText("1.25x");
  await dialog.locator("[data-radio-next]").click();
  await expect(dialog).toContainText("2 / 2");
  await expect(dialog).toContainText("新着案内の最終確認");
  await expect(dialog).toContainText("リンクあり");
  await expect(dialog).not.toContainText("https://example.test/release");
  const spoken = await page.evaluate(
    () => (window as unknown as { __spoken: Array<{ text: string; rate: number; lang: string }> }).__spoken,
  );
  expect(spoken.length).toBeGreaterThanOrEqual(2);
  expect(spoken.at(-1)?.rate).toBe(1.25);
  expect(spoken.at(-1)?.lang).toBe("ja-JP");
  await capture(page, "radio-briefing-mobile-390");

  // Dictate reply -> preview appears WITHOUT auto-submitting; explicit send posts reply.
  await dialog.locator("[data-radio-dictate]").click();
  const textarea = dialog.locator(".radio-briefing__draft textarea");
  await expect(textarea).toHaveValue("その案で進めてください");
  expect(replies).toHaveLength(0);

  // PC viewport capture before sending.
  await dialog.locator(".radio-briefing__close").click();
  await expect(dialog).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 840 });
  const pcTrigger = page.locator("#page-todo .radio-briefing-trigger--desktop");
  await expect(pcTrigger).toBeVisible();
  await pcTrigger.click();
  await expect(dialog).toBeVisible();
  await dialog.locator("[data-radio-next]").click();
  await capture(page, "radio-briefing-pc-1280");
  await dialog.locator(".radio-briefing__close").click();

  // Dark mode mobile capture with reply preview open before sending.
  await page.setViewportSize({ width: 390, height: 844 });
  await setDarkMode(page);
  await page.goto("/app?dark#todo");
  await page.locator("#page-todo .radio-briefing-trigger:visible").first().click();
  await expect(dialog).toBeVisible();
  await dialog.locator("[data-radio-next]").click();
  await dialog.locator("[data-radio-dictate]").click();
  await expect(dialog.locator(".radio-briefing__draft textarea")).toHaveValue("その案で進めてください");
  await capture(page, "radio-briefing-dark-390");

  await dialog.locator("[data-radio-send]").click();
  await expect(dialog).toContainText("すべての項目を確認しました");
  expect(replies).toHaveLength(1);
  expect((await api("/" + taskId)).events.at(-1)).toMatchObject({
    kind: "reply",
    body: "その案で進めてください",
  });
});
