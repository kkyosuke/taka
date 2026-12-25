import { expect, test } from "@playwright/test";
import { seedDisplay, setDarkMode } from "./contrast";
import { loginByAPI } from "./task-client";
import { capture } from "./workflow";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.233" },
});

test("コピー直後のクイック作成チップが権限許可済みフォーカス・ペーストで表示され、タスク依頼と相棒相談へ安全に引き継げる", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { __clipText: string; __clipState: string }).__clipText =
      "https://example.test/pull/108";
    (window as unknown as { __clipState: string }).__clipState = "granted";
    Object.defineProperty(navigator, "permissions", {
      configurable: true,
      value: {
        query: async () => ({
          state: (window as unknown as { __clipState: string }).__clipState,
        }),
      },
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => (window as unknown as { __clipText: string }).__clipText,
      },
    });
  });

  // Demo mode must never show the chip.
  await page.goto("/demo/preview.html");
  await expect(page.locator("#page-todo")).toBeVisible();
  await expect(page.locator(".clipboard-quick-chip")).toHaveCount(0);

  // Authenticated mobile light mode -> granted clipboard shows chip automatically.
  await loginByAPI(page.request, "clip-mobile@example.test");
  await seedDisplay(page, { theme: "light" });
  const writes: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes("/api/tasks/")) writes.push(req.url());
  });

  await page.goto("/app");
  const chip = page.locator(".clipboard-quick-chip");
  await expect(chip).toBeVisible();
  await expect(chip).toContainText("コピーした URL");
  await expect(chip).toContainText("https://example.test/pull/108");
  await capture(page, "clipboard-chip-mobile-390");

  // Dismissing remembers fingerprint and does not reopen for same text on focus.
  await chip.getByRole("button", { name: "クイック作成チップを閉じる" }).click();
  await expect(chip).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(chip).toHaveCount(0);

  // Sensitive token paste must be ignored and never shown in the chip.
  await page.evaluate(() => {
    const token = ["taka", "x".repeat(24)].join("_");
    const ev = new Event("paste", { bubbles: true, cancelable: true }) as Event & {
      clipboardData: { getData: (type: string) => string };
    };
    ev.clipboardData = { getData: () => token };
    document.dispatchEvent(ev);
  });
  await expect(chip).toHaveCount(0);

  // Paste event with new text opens chip in dark mode, then hands off to task creation.
  await setDarkMode(page);
  await page.reload();
  await expect(chip).toHaveCount(0);
  await page.evaluate(() => {
    const ev = new Event("paste", { bubbles: true, cancelable: true }) as Event & {
      clipboardData: { getData: (type: string) => string };
    };
    ev.clipboardData = {
      getData: () => "外出先で見つけたUI改善メモ\nhttps://example.test/notes/ui",
    };
    document.dispatchEvent(ev);
  });
  await expect(chip).toBeVisible();
  await expect(chip).toContainText("コピーしたテキスト");
  await capture(page, "clipboard-chip-mobile-dark-390");

  await chip.getByRole("button", { name: "タスクにする" }).click();
  await expect(chip).toHaveCount(0);
  await expect(page).toHaveURL(/#create$/);
  await expect(page.locator('#create-editor input[name="title"]')).toHaveValue(
    "外出先で見つけたUI改善メモ",
  );
  expect(writes).toEqual([]);
});

test("クリップボード権限が未許可なら自動読み取りせず、ペーストで相棒相談へ引き継げる（PC）", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.addInitScript(() => {
    let readCalls = 0;
    (window as unknown as { __clipReadCalls: () => number }).__clipReadCalls = () => readCalls;
    Object.defineProperty(navigator, "permissions", {
      configurable: true,
      value: { query: async () => ({ state: "prompt" }) },
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => {
          readCalls++;
          return "should not be read automatically";
        },
      },
    });
  });

  await loginByAPI(page.request, "clip-pc@example.test");
  await seedDisplay(page, { theme: "light" });
  await page.goto("/app");
  await page.waitForTimeout(800);
  expect(
    await page.evaluate(() => (window as unknown as { __clipReadCalls: () => number }).__clipReadCalls()),
  ).toBe(0);
  await expect(page.locator(".clipboard-quick-chip")).toHaveCount(0);

  // Explicit paste on board opens chip and hands off to Hayate consultation.
  await page.evaluate(() => {
    const ev = new Event("paste", { bubbles: true, cancelable: true }) as Event & {
      clipboardData: { getData: (type: string) => string };
    };
    ev.clipboardData = {
      getData: () => "https://example.test/spec/v2",
    };
    document.dispatchEvent(ev);
  });
  const chip = page.locator(".clipboard-quick-chip");
  await expect(chip).toBeVisible();
  await capture(page, "clipboard-chip-pc-1280");
  await chip.getByRole("button", { name: /に聞く/ }).click();
  const ask = page.locator(".hayate-ask[open]");
  await expect(ask).toBeVisible();
  await expect(ask.getByRole("textbox")).toHaveValue("https://example.test/spec/v2");
});
