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

test("ラジオモードの成果確認（review）は音声入力前から承認・修正依頼ボタンを表示し、送信後の完了通知を次項目でも保持する", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { api } = await setup(page, "radio-review-decision");
  const { id: followId } = await api("", { title: "次週の定例日程確認" }, 201);
  await api("/" + followId + "/claim", { assignedOnly: false });
  await api("/" + followId + "/questions", {
    version: 1,
    questionType: "text",
    message: "水曜午前の開催でよろしいでしょうか？",
  });
  const { id: reviewId } = await api("", { title: "月次資料の公開前レビュー", priority: "high" }, 201);
  await api("/" + reviewId + "/claim", { assignedOnly: false });
  await api("/" + reviewId + "/questions", {
    version: 1,
    questionType: "review",
    message: "添付した月次資料を公開して問題ないかご確認ください。",
  });

  await seedDisplay(page, { theme: "light" });
  await page.goto("/app#todo");
  await page.locator("#page-todo .radio-briefing-trigger:visible").first().click();

  const dialog = page.locator("dialog.radio-briefing-dialog[open]");
  await expect(dialog).toBeVisible();
  await dialog.locator("[data-radio-next]").click();
  await expect(dialog).toContainText("2 / 3");
  await expect(dialog).toContainText("月次資料の公開前レビュー");

  const decisionBox = dialog.locator(".radio-briefing__decision");
  const draftBox = dialog.locator(".radio-briefing__draft");
  await expect(decisionBox).toBeVisible();
  await expect(draftBox).toBeHidden();
  await expect(decisionBox.getByRole("button", { name: "承認" })).toBeVisible();
  await expect(decisionBox.getByRole("button", { name: "修正依頼" })).toBeVisible();
  await capture(page, "radio-decision-mobile-390");

  await decisionBox.getByRole("button", { name: "承認" }).click();
  await expect(draftBox).toBeVisible();
  await dialog.locator("[data-radio-send]").click();

  await expect(dialog).toContainText("3 / 3");
  await expect(dialog.locator(".radio-briefing__reply-status")).toHaveText("返信を送信しました。");
  expect((await api("/" + reviewId)).events.at(-1)).toMatchObject({
    kind: "reply",
    reviewDecision: "approve",
  });
});

