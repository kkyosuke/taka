import { expect, test } from "@playwright/test";
import { loginByAPI } from "./task-client";
import { capture } from "./workflow";

test.use({ isMobile: true, hasTouch: true, reducedMotion: "reduce",
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.222" } });

test("下部5タブの絵と文字が4px上がり、バー・タップ範囲・バッジの間隔は維持", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark" })));
  await loginByAPI(page.request, "nav-placement@example.test");
  await page.goto("/app#tasks");
  await expect(page.getByRole("heading", { name: "タスク一覧", exact: true })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "メイン" });
  const routes = ["tasks", "create", "todo", "schedules", "notices"];
  const links = routes.map(route => nav.locator(`a[href="#${route}"]`));
  for (const link of links) await expect(link).toBeVisible();
  // Use purely visual badge fixtures to measure marker/pill positions.
  const unmaskBadges = () => nav.evaluate(el => {
    for (const badge of el.querySelectorAll<HTMLElement>("#badge, #mobile-notice-count")) {
      badge.hidden = false;
      badge.textContent = "2";
      badge.style.display = "block";
    }
  });
  const read = () => nav.evaluate(el => {
    const navRect = el.getBoundingClientRect();
    const rect = (selector: string, scope = el) => scope.querySelector(selector)!.getBoundingClientRect().toJSON();
    return {
      height: navRect.height, top: navRect.top, bottom: navRect.bottom,
      contentBottom: getComputedStyle(document.querySelector("main")!).paddingBottom,
      selectionLine: parseFloat(getComputedStyle(el, "::before").top),
      tab: [...el.querySelectorAll("a")].map(link => link.getBoundingClientRect().toJSON()),
      content: [...el.querySelectorAll("a")].flatMap(link => [
        rect(link.classList.contains("home") ? ".home-icon" : "svg", link),
        rect(link.querySelector(".nav-short-label") ? ".nav-short-label" : link.classList.contains("home") ? ".home-label" : "span", link),
      ]),
      badges: [rect("#badge"), rect("#mobile-notice-count")],
    };
  });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await unmaskBadges();
    const after = await read();
    await nav.evaluate(el => (el as HTMLElement).style.setProperty("--mobile-tab-lift", "0px"));
    const before = await read();
    if (width === 390) await capture(page, "nav-placement-before-night");
    await nav.evaluate(el => (el as HTMLElement).style.removeProperty("--mobile-tab-lift"));
    if (width === 390) await capture(page, "nav-placement-after-night");
    expect(after).toMatchObject({ height: before.height, top: before.top, bottom: 844,
      contentBottom: before.contentBottom, selectionLine: 0, tab: before.tab });
    expect(after.tab.every(b => b.width >= 44 && b.height === 70)).toBe(true);
    expect(after.content).toHaveLength(10);
    expect(after.content.filter((_, i) => i % 2 === 1).every(b => after.bottom - b.bottom >= 16)).toBe(true);
    const actual = [...after.content, ...after.badges];
    const baseline = [...before.content, ...before.badges];
    for (const [i, box] of actual.entries()) {
      expect(box.y).toBeCloseTo(baseline[i].y - 4, 0);
      expect(box.x).toBeCloseTo(baseline[i].x, 0);
      expect(box.width).toBeCloseTo(baseline[i].width, 0);
      expect(box.height).toBeCloseTo(baseline[i].height, 0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }

  const cdp = await page.context().newCDPSession(page);
  const noInset = await read();
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 24 } });
  await expect.poll(async () => (await read()).height).toBe(noInset.height + 24);
  const withInset = await read();
  expect(withInset.bottom).toBe(noInset.bottom);
  expect(withInset.content[1].bottom).toBe(noInset.content[1].bottom - 24);
  expect(parseFloat(withInset.contentBottom)).toBe(parseFloat(noInset.contentBottom) + 24);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });
  await cdp.detach();

  for (const link of [...links.slice(1), links[0]]) {
    await link.tap();
    await expect(link).toHaveAttribute("aria-current", "page");
  }
  await page.setViewportSize({ width: 1366, height: 820 });
  await expect(nav.locator(".home-icon")).toBeHidden();
  await expect(nav.locator(".home > svg")).toBeVisible();
  expect(await nav.evaluate(el => getComputedStyle(el).getPropertyValue("--mobile-tab-lift"))).toBe("");
});
