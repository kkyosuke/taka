import { expect, test } from "@playwright/test";
import { readable, seedDisplay } from "./contrast";
import { localOrigin, loginByAPI, registerAgent } from "./task-client";
import { capture } from "./workflow";

for (const width of [320, 390, 1280]) {
  test.describe(`エージェント連携 ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width < 800 });

    test("チャットとCLIのコピー、共有、キーボード操作でタブとダイアログの座標が変わらない", async ({ page, context }) => {
      await loginByAPI(page.request, `connect-${width}@example.test`);
      await seedDisplay(page, { theme: width === 320 ? "dark" : "light" });
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      if (width === 320) {
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "share", {
            value: async ({ text }: ShareData) => { document.body.dataset.shared = text; },
          });
        });
      }
      await page.goto("/app#tasks");
      const robot = page.getByRole("button", { name: "エージェントを連携" });
      await expect(robot).toBeVisible();
      await capture(page, "guide-before-" + width);
      if (width < 800) await robot.tap();
      else await robot.press("Enter");
      const dialog = page.getByRole("dialog", { name: "連携するエージェントを選択" });
      await expect(dialog).toBeInViewport({ ratio: 1 });
      const tabs = dialog.getByRole("tab");
      await expect(tabs).toHaveText(["ChatGPT", "Claude", "Codex", "その他"]);
      await expect(tabs.first()).toBeFocused();
      const boxes = () => dialog.evaluate(d => [d, ...d.querySelectorAll('[role="tab"],.guide-text,.guide-actions')]
        .map(n => n.getBoundingClientRect().toJSON()));
      const initial = await boxes();
      const message = dialog.locator("pre:visible");
      const copy = dialog.locator(".guide-actions button");
      const link = dialog.getByRole("link");
      const checkCopy = async () => {
        await copy.click();
        await expect(copy).toHaveText("コピーしました");
        expect(await page.evaluate(() => navigator.clipboard.readText())).toEqual(await message.textContent());
        expect(await boxes()).toEqual(initial);
      };
      for (const [i, name] of ["ChatGPT", "Claude", "Codex", "その他"].entries()) {
        const tab = tabs.nth(i);
        if (width < 800) await tab.tap();
        else await tab.click();
        await expect(tab).toHaveAttribute("aria-selected", "true");
        expect(initial[i+1].width).toBeCloseTo(initial[1].width, 1);
        expect(initial[i+1].height).toEqual(initial[1].height);
        expect(await boxes()).toEqual(initial);
        await expect(message).toContainText(localOrigin() + "/mcp");
        await expect(message).toContainText(i === 3 ? "対応していれば" : name);
        await expect(copy).toHaveText("文面をコピー");
        await readable(tab);
        await readable(message);
        await readable(copy);
        if (i < 2) {
          await expect(link).toHaveText(name + "を開く");
          await expect(link).toHaveAttribute("href", i === 0 ? "https://chatgpt.com/" : "https://claude.ai/new");
          await expect(link).toHaveAttribute("rel", "noopener noreferrer");
          await readable(link);
        } else await expect(link).toHaveCount(0);
        await capture(page, `guide-${width}-${i}`);
        await checkCopy();
        if (width === 320) {
          await dialog.getByRole("button", { name: "共有" }).click();
          expect(await page.locator("body").getAttribute("data-shared")).toBe(await message.textContent());
        }
        if (i === 1 || i === 2) {
          await dialog.getByRole("button", { name: i === 1 ? /Claude Code用/ : /Codex CLI用/ }).click();
          await expect(message).toContainText(name.toLowerCase() + " plugin marketplace add kkyosuke/taka-plugin");
          await expect(link).toHaveCount(0);
          await expect(copy).toHaveText("コマンドをコピー");
          await capture(page, `guide-cli-${width}-${i}`);
          await checkCopy();
          await dialog.getByRole("button", { name: /チャット用/ }).click();
          await expect(message).toContainText(localOrigin() + "/mcp");
        }
        expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      await tabs.last().press("ArrowRight");
      await expect(tabs.first()).toBeFocused();
      await tabs.first().press("ArrowLeft");
      await expect(tabs.last()).toBeFocused();
      await tabs.last().press("Home");
      await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
      await dialog.getByRole("button", { name: "閉じる" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page).toHaveURL(/#tasks$/);
    });
  });
}

test("コピーの拒否時に手動選択でき、再試行とタブ変更で状態が戻る", async ({ page }) => {
  await loginByAPI(page.request, "guide-manual@example.test");
  await page.addInitScript(() => {
    let attempts = 0;
    Object.defineProperty(navigator, "clipboard", { value: {
      async writeText() {
        if (!attempts++) throw new Error("denied");
      },
    } });
  });
  await page.goto("/app#tasks");
  await page.locator("#connect-agent").click();
  const dialog = page.locator("#agent-guide");
  const copy = dialog.getByRole("button", { name: "文面をコピー" });
  await copy.click();
  await expect(dialog.getByRole("status")).toContainText("手動でコピー");
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(await dialog.locator("pre:visible").textContent());
  await copy.click();
  await expect(dialog.getByText("コピーしました")).toBeVisible();
  await dialog.getByRole("tab", { name: "Claude" }).click();
  await expect(copy).toBeVisible();
  await expect(dialog.getByText(/手動でコピー/)).toBeHidden();
});

test("取得中は隠し、別画面での接続と設定での失効・再発行に追従する", async ({ page }) => {
  await loginByAPI(page.request, "guide-connection@example.test");
  const gate = Promise.withResolvers<void>();
  await page.route("**/api/tasks/board", async route => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  await page.goto("/app#tasks");
  const robot = page.locator("#connect-agent");
  const profile = page.locator("#profile");
  await expect(profile).toBeVisible();
  await expect(robot).toHaveAttribute("hidden", "");
  const bounds = await profile.boundingBox();
  const headerShift = await page.evaluateHandle(() => {
    const shifts: number[] = [];
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { value: number; sources: { node?: Element }[] };
        if (shift.sources.some(s => s.node?.closest?.("header"))) shifts.push(shift.value);
      }
    });
    observer.observe({ type: "layout-shift" });
    return { shifts, observer };
  });
  gate.resolve();
  await expect(robot).toBeVisible();
  expect(await profile.boundingBox()).toEqual(bounds);
  expect(await headerShift.evaluate(async ({ shifts, observer }) => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    observer.disconnect();
    return shifts.reduce((sum, value) => sum + value, 0);
  })).toBeLessThan(0.001);
  await robot.click();
  const agent = await registerAgent(page, "接続テスト");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(robot).toBeHidden();
  await expect(page.locator("#agent-guide")).toHaveCount(0);
  await capture(page, "guide-connected");
  await profile.click();
  await page.locator('#settings-menu a[href="#agents"]').click();
  await page.locator(`a[href="#mcp/${agent.id}"]`).click();
  page.once("dialog", d => d.accept());
  const refreshed = page.waitForResponse("**/api/tasks/board");
  await page.getByRole("button", { name: "API キーを失効" }).click();
  expect((await refreshed).ok()).toBe(true);
  await expect(robot).toBeVisible();
  await expect(page.getByText("キーを失効しました。")).toBeVisible();
  await page.route("**/api/tasks/board", route => route.abort(), { times: 1 });
  await page.getByRole("button", { name: "API キーを発行" }).click();
  await expect(page.locator("#load-state")).toContainText("保存しました。表示を更新できませんでした。");
  await expect(robot).toBeHidden();
  await page.locator("#load-state button").click();
  await expect(page.locator("#load-state")).toBeHidden();
  await expect(robot).toBeHidden();
  await expect(page.locator("#key-result code")).toBeVisible();
});
