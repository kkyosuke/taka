import { test, expect, type Page } from "@playwright/test";
import { readable, seedDisplay } from "./contrast";
import { setup, capture, fetchUnconditional } from "./workflow";

test.use({ hasTouch:true });

type SpeechMock = { active:number; peak:number; spoken:SpeechSynthesisUtterance[]; mode:string };

async function openNotices(page:Page, name:string) {
  await page.addInitScript(() => {
    const spoken: SpeechSynthesisUtterance[] = [];
    const mock = {
      spoken, active: 0, peak: 0, mode: "play",
      speak(u: SpeechSynthesisUtterance) {
        if (this.mode === "throw") throw new DOMException("blocked", "NotAllowedError");
        spoken.push(u);
        this.peak = Math.max(this.peak, ++this.active);
        if (this.mode === "play") u.onstart?.(new Event("start") as SpeechSynthesisEvent);
      },
      cancel() { this.active = 0; },
    };
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: mock });
  });
  const {ask} = await setup(page,name);
  await ask("イベントの会場を確認");
  await page.clock.setFixedTime(new Date("2026-12-21T07:30:00+09:00"));
  await page.route("**/api/tasks/board", async route => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    data.today = "2026-12-21";
    data.tasks[0].createdAt = "2026-12-19T10:00Z";
    await route.fulfill({response,json:data});
  });
  await seedDisplay(page, { theme: "light" });
  await page.goto("/app");
  const panel = page.locator("#morning-report");
  await expect(page.locator("#cards h1")).toBeVisible();
  await expect(panel).toBeHidden();
  await page.locator("#mobile-notices-link").click();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("判断が必要");
  return panel;
}

test("朝の報告から判断待ちの内訳を確認し、その日は閉じたまま", async ({page}) => {
  const panel = await openNotices(page,"dawn");
  await panel.locator("summary").first().click();
  await expect(panel.locator("a")).toContainText("イベントの会場を確認");
  await expect(panel.locator(".hayate-pick")).toHaveCount(0);
  const listen = panel.getByRole("button", { name: "耳で聴く", exact: true });
  const dismiss = panel.getByRole("button", { name: "確認済みにする", exact: true });
  const dialog = page.locator(".radio-briefing-dialog");
  const play = dialog.locator("[data-radio-play]");
  const fallback = dialog.locator(".radio-briefing__fallback");
  const state = () => page.evaluate(() => {
    const { active, peak, spoken } = window.speechSynthesis as unknown as SpeechMock;
    return { active, peak, count:spoken.length, lang:spoken.at(-1)?.lang, text:spoken.at(-1)?.text };
  });
  for (const [width, theme] of [[390, "light"], [320, "dark"], [1280, "light"], [1280, "dark"]] as const) {
    if (width !== 390) {
      await page.setViewportSize({ width, height: 844 });
      await seedDisplay(page, { theme, textSize: width === 320 ? "largest" : "normal" });
      await page.reload();
    }
    if (width < 800) {
      await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", theme === "dark" ? "night" : /^(?!night).+/);
    }
    for (const button of [listen, dismiss]) {
      await readable(button);
      const icon = button.locator('svg[aria-hidden="true"]');
      await expect(icon).toBeVisible({ timeout: 3000 });
      expect(await icon.evaluate(el => getComputedStyle(el).stroke)).toBe(await button.evaluate(el => getComputedStyle(el).color));
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await expect(listen.locator("path")).toHaveAttribute("d", /^M4 13a8/);
    await expect(dismiss.locator("path")).toHaveAttribute("d", "M5 12l4 4L19 6");
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, `morning-${width}-${theme}`);
    expect((await state()).count).toBe(0);
    if (width === 1280) await listen.press("Enter");
    else await listen.tap();
    await expect(dialog).toBeVisible();
    expect(await state()).toMatchObject({active:1, peak:1, count:1, lang:"ja-JP", text:expect.stringContaining("確認待ち")});
    await expect(play).toHaveText("停止");
    await expect(fallback).toBeHidden();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, `listening-${width}-${theme}`);
    await play.click();
    expect((await state()).active).toBe(0);
    await play.click();
    await dialog.getByRole("button", {name:"閉じる"}).click();
    await expect(dialog).toHaveCount(0);
    expect(await state()).toMatchObject({active:0, peak:1, count:2});
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await listen.press("Enter");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  const badge = page.locator("#mobile-notice-count");
  const unread = Number(await badge.textContent());
  await dismiss.click();
  await expect(page.locator("#notice-heading")).toBeFocused();
  await expect(badge).toHaveText(String(unread - 1));
  await page.reload();
  await expect(page.locator("#notice-heading")).toBeVisible();
  await expect(page.locator("#notice-page-status")).toHaveText("新しいお知らせはありません");
  await page.unrouteAll({behavior:"wait"});
  await expect(panel).toBeHidden();
});

test("読み上げ拒否・中断・無応答時は自動再試行せず、停止後の通知は無視する", async ({page}) => {
  const panel = await openNotices(page,"dawn-retry");
  const listen = panel.getByRole("button", {name:"耳で聴く"});
  const dialog = page.locator("dialog.radio-briefing-dialog[open]");
  const play = dialog.locator("[data-radio-play]");
  const fallback = dialog.locator(".radio-briefing__fallback");
  const mode = (value:string) => page.evaluate(value => {
    (speechSynthesis as unknown as SpeechMock).mode = value;
  },value);
  const count = () => page.evaluate(() => (speechSynthesis as unknown as SpeechMock).spoken.length);
  await mode("throw");
  await listen.tap();
  await expect(play).toHaveText("再生");
  await expect(fallback).toContainText("再試行");
  await capture(page,"morning-retry");
  await mode("play");
  await play.tap();
  await expect(fallback).toBeHidden();
  await page.evaluate(() => {
    const u = (speechSynthesis as unknown as SpeechMock).spoken[0];
    u.onerror?.(new Event("error") as SpeechSynthesisErrorEvent);
  });
  await expect(play).toHaveText("再生");
  await expect(fallback).toBeVisible();
  expect(await count()).toBe(1);
  await mode("silent");
  await play.tap();
  await expect(play).toHaveText("停止");
  await expect(fallback).toBeVisible({ timeout:12000 });
  await expect(play).toHaveText("再生");
  expect(await count()).toBe(2);
  await mode("play");
  await play.tap();
  await page.evaluate(() => {
    const mock = speechSynthesis as unknown as SpeechMock;
    mock.spoken[1].onend?.(new Event("end") as SpeechSynthesisEvent);
    mock.spoken[1].onerror?.(new Event("error") as SpeechSynthesisErrorEvent);
  });
  await expect(play).toHaveText("停止");
  await expect(fallback).toBeHidden();
  expect(await count()).toBe(3);
  await page.keyboard.press("Escape");
  await expect(page.locator(".radio-briefing-dialog")).toHaveCount(0);
  expect(await page.evaluate(() => (speechSynthesis as unknown as SpeechMock).active)).toBe(0);
  await listen.dblclick();
  await expect(dialog).toHaveCount(1);
  expect(await count()).toBe(4);
  await page.evaluate(() => {
    const u = (speechSynthesis as unknown as SpeechMock).spoken[3];
    u.onend?.(new Event("end") as SpeechSynthesisEvent);
  });
  await expect(dialog).toContainText("2 / 2");
  expect(await count()).toBe(5);
  await dialog.getByRole("button",{name:"閉じる"}).click();
  await expect(page.locator(".radio-briefing-dialog")).toHaveCount(0);
  await page.evaluate(() => Object.defineProperty(window, "speechSynthesis", {value:undefined}));
  await listen.tap();
  await expect(fallback).toContainText("未対応");
  await expect(play).toBeDisabled();
  await dialog.locator("[data-radio-next]").tap();
  await expect(dialog).toContainText("2 / 2");
  await page.unrouteAll({behavior:"wait"});
});
