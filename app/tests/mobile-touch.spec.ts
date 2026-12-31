import { expect, test, type Locator, type Page } from "@playwright/test";
import { capture, setup } from "./workflow";
import { seedDisplay, setDarkMode } from "./contrast";
import { chooseOption } from "./board-choice";
import { openHayate } from "./hayate-quick";
import { stubHayate } from "./hayate-provider";

async function finger(page: Page, target: Locator, offset = 0) {
  const session = await page.context().newCDPSession(page);
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2 + offset,
    y = box.y + box.height / 2;
  const send = (
    type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
    touchPoints: { x: number; y: number }[],
  ) => session.send("Input.dispatchTouchEvent", { type, touchPoints });
  await send("touchStart", [{ x, y }]);
  return {
    move: (dx: number, dy: number) => send("touchMove", [{ x: x + dx, y: y + dy }]),
    second: () =>
      send("touchStart", [
        { x, y },
        { x: x + 40, y: y - 90 },
      ]),
    end: async (cancel = false) => {
      await send(cancel ? "touchCancel" : "touchEnd", []);
      await session.detach();
    },
  };
}

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.173" } });

async function light(page: Page) {
  await seedDisplay(page, { theme: "light" });
}

async function taps(page: Page) {
  expect(
    await page.locator("button,a,input,summary,textarea,select,[role=option],label").evaluateAll((nodes) =>
      nodes
        .filter(
          (el) => getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color") !== "rgba(0, 0, 0, 0)",
        )
        .map((el) => el.tagName)
        .slice(0, 4),
    ),
  ).toEqual([]);
}

for (const width of [320, 390, 1280]) {
  test.describe("依頼 " + width, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width < 800, isMobile: width < 800 });
    test("詳細から分類と予定を編集し、変更を保存できる", async ({ page }) => {
      const { origin } = await setup(page, "touch-edit-" + width);
      if (width === 320) await setDarkMode(page);
      else await light(page);
      const response = await page.request.post("/api/tasks/requests", {
        headers: { origin },
        data: { title: "春の展示会", quickText: "会場の配置を確認する", requestId: crypto.randomUUID() },
      });
      expect(response.status()).toBe(201);
      await page.goto("/app?edit=" + width + "#tasks/" + (await response.json()).id);
      await page.locator("#edit-request").click();
      const editor = page.locator("#request-editor");
      const choice = editor.locator("[name=keepUnclassified]");
      await expect(choice).toBeVisible();
      await expect(editor.getByRole("group", { name: "分類と予定" })).toBeVisible({ timeout: 2500 });
      if (width < 800) await taps(page);
      expect(await editor.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBeTruthy();
      await choice.check();
      await chooseOption(editor.locator("[name=priority]"), "high");
      await expect(choice).toBeChecked();
      await capture(page, "touch-edit-" + width);
      await editor.getByText("変更を保存").click();
      await expect(editor).toBeHidden();
      // Saving closes the editor before the detail GET finishes painting.
      await expect(page.locator("#w02 .detail-labels .plan-label.high")).toHaveText("優先度 高");
      await page.locator("#edit-request").click();
      await expect(editor.locator("[name=priority]")).toHaveValue("high");
      await expect(choice).toHaveCount(0);
    });
  });
}

test.describe("指で操作", () => {
  test.use({ hasTouch: true, isMobile: true });
  test("タップ時の既定の色だけを消し、キーボードのフォーカスを残す", async ({ page }) => {
    await setup(page, "touch-tap");
    for (const url of ["/app#tasks", "/app#todo", "/app#schedules", "/app#notices", "/account"]) {
      await page.goto(url);
      await expect(page.locator("body")).toBeVisible();
      await taps(page);
    }
    await page.goto("/app#tasks");
    await page.keyboard.press("Tab");
    await expect(page.locator(":focus-visible").first()).toBeVisible();
    await page.context().clearCookies();
    await page.goto("/login");
    await expect(page.locator("input").first()).toBeAttached();
    await taps(page);
  });

  test("Todoの指ぶれを許容し、横・縦ドラッグと二本指では開かない", async ({ page }) => {
    await setup(page, "touch-orb");
    await light(page);
    await page.goto("/app?orb#tasks");
    const orb = page.locator("nav .home-icon");
    const ask = page.locator(".hayate-ask");
    for (const [dx, dy] of [
      [37, 2],
      [1, -42],
      [0, 0],
    ]) {
      const f = await finger(page, orb);
      if (dx) await f.move(dx, dy);
      else await f.second();
      await page.waitForTimeout(560);
      await f.end();
      await expect(ask).toHaveCount(0);
      await expect(page).toHaveURL(/#tasks$/);
    }
    const f = await finger(page, orb);
    await f.move(10, -4);
    await capture(page, "touch-hold", "allow");
    await expect(ask).toBeVisible({ timeout: 2500 });
    await f.end();
    await expect(ask.locator("form")).not.toHaveAttribute("inert");
    await capture(page, "touch-open");
  });

  test("オーブ内の移動は長押しを維持し、外に出るかキャンセルすると中断する", async ({ page }) => {
    await setup(page, "orb-drift");
    await light(page);
    await page.goto("/app#tasks");
    const orb = page.locator("nav .home-icon");
    const ask = page.locator(".hayate-ask");
    const edge = (await orb.boundingBox())!.width / 2 - 4;
    const outside = await finger(page, orb, edge);
    await outside.move(10, 0);
    await outside.move(0, 0);
    await page.waitForTimeout(550);
    await expect(ask).toHaveCount(0);
    await outside.end();
    const cancel = await finger(page, orb);
    await cancel.move(19, 0);
    await cancel.end(true);
    await page.waitForTimeout(550);
    await expect(ask).toHaveCount(0);
    const drift = await finger(page, orb);
    await drift.move(22, -2);
    await expect(orb).toHaveClass(/asking/);
    await capture(page, "orb-drift", "allow");
    await expect(ask).toBeVisible();
    await drift.end();
    await expect(ask.locator("form")).not.toHaveAttribute("inert");
    await capture(page, "orb-chat");
    await page.keyboard.press("Escape");
    await expect(ask).toHaveCount(0);
    await orb.tap();
    await expect(page).toHaveURL(/#todo$/);
    await page.goto("/app#tasks");
    await orb.locator("..").press("Enter");
    await expect(page).toHaveURL(/#todo$/);
  });

  test("スキップも指ぶれを許容し、複数の指ではあとで確認を開かない", async ({ page }) => {
    const { ask, api } = await setup(page, "touch-skip");
    await ask("展示会の日程");
    await page.goto("/app");
    const skip = page.locator("#cards .skip");
    const later = page.getByRole("dialog", { name: "あとで確認" });
    const pair = await finger(page, skip);
    await pair.second();
    await page.waitForTimeout(600);
    await pair.end();
    await expect(later).toHaveCount(0);
    await expect(skip).toBeVisible();
    const interrupted = await finger(page, skip);
    await interrupted.move(0, 30);
    await interrupted.end(true);
    await expect(skip).not.toHaveAttribute("data-skip-hold", "");
    await api("", { title: "別の作業" }, 201);
    const hold = await finger(page, skip);
    await page.evaluate(() => (window as unknown as {
      takaBoard: { sync: (force: boolean) => Promise<boolean> }
    }).takaBoard.sync(false));
    await hold.move(9, 2);
    await expect(later).toBeVisible();
    await hold.end();
    await expect(later).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(skip).toBeFocused();
    await skip.press("Enter");
    await expect(page.locator("#cards .paused")).toBeVisible();
  });

  test("アカウントから開き、回答中・履歴・二本指・キャンセル時は閉じない", async ({ page }) => {
    await stubHayate(page);
    await setup(page, "touch-busy");
    await page.goto("/app#todo");
    const ask = await openHayate(page, false);
    const header = ask.locator("header");
    const field = ask.getByRole("textbox");
    let unblock!: () => void;
    const gate = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    await page.route("**/api/tasks/ask", async (route) => {
      await gate;
      await route.fallback();
    });
    await field.fill("来週の案内を準備したい");
    await field.press("Enter");
    await expect(field).toHaveValue("来週の案内を準備したい\n");
    await ask.getByRole("button", { name: "質問する", exact: true }).tap();
    try {
      await expect(ask.locator(".hayate-thinking")).toBeVisible();
      const drag = await finger(page, header);
      await drag.move(0, 180);
      await drag.end();
      await expect(ask.locator(".hayate-thinking")).toBeVisible();
    } finally {
      unblock();
    }
    const preview = ask.getByRole("button", { name: /タスク案を確認/ });
    await expect(preview).toBeVisible();
    for (const kind of ["history", "cancel", "second", "horizontal"]) {
      const f = await finger(page, kind === "history" ? ask.locator("section") : header);
      if (kind === "second") await f.second();
      else await f.move(kind === "horizontal" ? 112 : 0, kind === "horizontal" ? 4 : 160);
      await f.end(kind === "cancel");
      await expect.poll(() => ask.evaluate((el) => el.getBoundingClientRect().top)).toBeCloseTo(0);
      await expect(preview).toBeVisible();
    }
    await preview.click();
    const card = page.getByRole("dialog", { name: "タスク案の確認" });
    await expect(card).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(ask).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(ask).toBeHidden();
  });

  for (const width of [320, 390])
    test("上端を引いて戻す・下書き保護・閉じる " + width, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await stubHayate(page);
      await setup(page, "touch-close-" + width + "-" + test.info().repeatEachIndex);
      if (width === 320) {
        await setDarkMode(page);
        await page.emulateMedia({ reducedMotion: "reduce" });
      } else await light(page);
      await page.goto("/app?pull=" + width + "#tasks");
      const ask = await openHayate(page);
      const header = ask.locator("header");
      const top = () => ask.evaluate((el) => el.getBoundingClientRect().top);
      const start = await top();
      const f = await finger(page, header);
      await f.move(0, 58);
      await expect.poll(top, { timeout: 2000 }).toBeGreaterThan(start + 40);
      await capture(page, "touch-pull-" + width, "allow");
      await f.end();
      await expect.poll(top).toBeCloseTo(start);
      await taps(page);
      const input = ask.getByRole("textbox");
      await input.fill("会場を調べる");
      for (const area of [input, header]) {
        const drag = await finger(page, area);
        await drag.move(0, 155);
        await drag.end();
        const guard = page.getByRole("dialog", { name:"下書きを破棄しますか？" });
        if (area === header) {
          await expect(guard).toBeVisible();
          await capture(page, "touch-guard-" + width);
          await guard.getByText("編集に戻る").click();
          // The draft prompt can close while the header is still moving back.
          // Wait for its original position before measuring the next touch.
          await expect(guard).toHaveCount(0);
          await expect.poll(top).toBeCloseTo(start);
        } else await expect(guard).toHaveCount(0);
        await expect(input).toHaveValue("会場を調べる");
      }
      await input.fill("");
      if (width === 390) {
        // Hold the return animation midway so a second stroke always interrupts it.
        await ask.evaluate((el) => {
          const animate = el.animate.bind(el);
          el.animate = (frames, options) => {
            const animation = animate(frames, options);
            animation.pause();
            animation.currentTime = 40;
            delete (el as Partial<HTMLElement>).animate;
            return animation;
          };
        });
        const short = await finger(page, header);
        await short.move(0, 70);
        await expect.poll(top).toBeGreaterThan(start + 60);
        await short.end();
        await expect.poll(() => ask.evaluate(el =>
          el.getAnimations().some(a => a.playState === "paused" && !a.pending),
        )).toBe(true);
        await expect.poll(top).toBeGreaterThan(start + 1);
      }
      const offset = await top();
      const finish = await finger(page, header);
      await finish.move(0, 170);
      await expect.poll(top).toBeGreaterThan(offset + 160);
      await finish.end();
      await expect(ask).toBeHidden();
      await expect(page).toHaveURL(/#tasks$/);
      await expect(page.locator("nav .home")).toBeFocused();
      await capture(page, "touch-return-" + width);
    });
});
