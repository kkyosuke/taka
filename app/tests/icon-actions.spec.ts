import { expect, test, type Page } from "@playwright/test";
import { authenticate, confirmPolicies, loginByAPI, registerAgent } from "./task-client";
import { capture } from "./workflow";

const widths = [320, 390, 800, 820, 1280];

async function checkLayout(page: Page, name: string, width: number) {
  const errors = await page.evaluate(() => {
    const issues = [];
    const root = document.documentElement;
    if (root.scrollWidth > innerWidth) issues.push("page " + root.scrollWidth);
    for (const el of document.querySelectorAll<HTMLElement>(
      ".icon-button, .row-action, [data-copy], .s-code button, .account-heading a, .task-filter-bar__toggle",
    )) {
      const { width, height } = el.getBoundingClientRect();
      if (!width || !height) continue;
      const label = el.getAttribute("aria-label") || el.innerText;
      if (!label || !el.title || !el.querySelector("svg")) issues.push(el.outerHTML.slice(0, 120));
      if (width < 44 || height < 44) issues.push(label + " " + width + "x" + height);
    }
    for (const el of document.querySelectorAll<HTMLElement>(
      ".s-page-heading, .s-list-heading, .plan-tools, .dependency-title, .voice-field, .plugin-code, .account-heading, .account-history a, #page-schedules .title",
    )) {
      if (!el.offsetWidth) continue;
      const rect = el.getBoundingClientRect();
      const children = [...el.children].map(child => child.getBoundingClientRect()).filter(r => r.width);
      if (children.some(r => r.left < rect.left - 1 || r.right > rect.right + 1))
        issues.push(el.className + " overflow");
      if (children.some((r,i) => children.slice(i+1).some(s =>
        s.left < r.right - 1 && s.right > r.left + 1 && s.top < r.bottom - 1 && s.bottom > r.top + 1)))
        issues.push(el.className + " overlap");
    }
    // These labels sit directly on the sky, sometimes over its lightest gradient stop.
    if (document.querySelector("#mobile-sky[data-light=night]") && innerWidth <= 800) {
      if (document.querySelector("#page-settings:not([hidden])")) {
        const sky = document.querySelector("#mobile-sky")!;
        if (Number(getComputedStyle(sky, "::before").opacity) > .2)
          issues.push("設定の見出しに月が重なる");
      }
      const luminance = (rgb: number[]) => {
        const [r,g,b] = rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
        return .2126 * r + .7152 * g + .0722 * b;
      };
      for (const label of document.querySelectorAll<HTMLElement>(
        `#settings-content .settings-panel > .s-line :is(strong,small), #settings-content :is(.s-back,.settings-up,.s-note),
         #settings-content .s-list-heading h2, #settings-content .s-list :is(strong,small,.s-state),
         .s-lead, #page-schedules .title time`,
      )) {
        if (!label.offsetWidth || !label.offsetHeight) continue;
        const color = getComputedStyle(label).color.match(/\d+/g)!.slice(0,3).map(Number);
        const contrast = (luminance(color) + .05) / (luminance([34,62,104]) + .05);
        if (contrast < 4.5) issues.push(label.className + " contrast " + contrast.toFixed(1));
      }
    }
    return issues;
  });
  expect.soft(errors, name + " " + width + "px").toEqual([]);
  if ([320, 390, 1280].includes(width)) await capture(page, name + "-" + width);
}

test("ログイン前と同意・設定画面はスマホから PC まで画面幅に収まる", async ({ page }) => {
  for (const path of ["/", "/terms", "/privacy", "/tokushoho", "/register", "/login"]) {
    await page.goto(path);
    await expect(page.locator("h1").first()).toBeVisible();
    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 });
      await checkLayout(page, path.slice(1) || "home", width);
      if (path === "/" && [320,390,1280].includes(width)) {
        for (const section of ["usage", "plugins", "mcp", "news", "contact"]) {
          const block = page.locator("#" + section);
          await block.evaluate(el => el.scrollIntoView({block:"start", behavior:"instant"}));
          await expect(block).toBeInViewport();
          await capture(page, "site-" + section + "-" + width);
        }
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      }
    }
  }
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.246" });
  await authenticate(page, "space-account@example.test");
  for (const name of ["consent","account"]) {
    if (name === "account") {
      await confirmPolicies(page);
      await expect(page.getByRole("switch").first()).toBeEnabled();
    } else {
      // Playwright hides the caret during capture. Wait for hydration first.
      await expect(page.getByRole("checkbox", { name: "利用規約に同意する" })).toBeEnabled();
      await expect(page.getByRole("button", { name: "同意して続ける" })).toBeVisible();
    }
    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 });
      await checkLayout(page, name, width);
      if (name === "account") {
        const history = page.locator(".account-history");
        await expect(history.locator("a small")).toHaveCount(2);
        for (const link of await history.getByRole("link").all()) {
          const rect = await link.boundingBox();
          expect(rect!.height).toBeGreaterThanOrEqual(44);
        }
        if ([320, 390, 1280].includes(width)) {
          await history.scrollIntoViewIfNeeded();
          await capture(page, "account-history-" + width);
          await page.evaluate(() => window.scrollTo(0, 0));
        }
      }
    }
  }
  await page.getByRole("link", { name: "Todo を開く" }).click();
  await expect(page.locator("#page-todo")).toBeVisible();
});

test("各タブと設定のアイコンは長い名前でも重ならず、キーボードでも操作できる", async ({ page, baseURL }) => {
  await loginByAPI(page.request, "space-board@example.test");
  const agent = await registerAgent(page, "DesignAssistantForInternationalExperiments");
  const origin = new URL(baseURL!).origin;
  const project = await page.request.post("/api/tasks/projects", {
    headers: { origin }, data: { name: "long-project-name-".repeat(2) + "abcdef", color:"#2758ca" },
  });
  expect(project.ok()).toBe(true);
  await page.clock.setFixedTime(new Date(2026,11,19,11));
  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    for (const route of ["todo", "tasks", "dependencies", "schedules", "notices", "projects", "agents", "mcp/" + agent.id, "notifications"]) {
      await page.goto("/app?space=" + width + "#" + route);
      const name = route.split("/")[0];
      const selector = ["projects", "agents", "notifications", "mcp"].includes(name)
        ? ".s-page-heading" : "#page-" + name;
      await expect(page.locator(selector)).toBeVisible();
      if (name === "agents") await expect(page.locator('#settings-content a[href^="#mcp/"]').first()).toBeVisible();
      if (name === "mcp") await expect(page.locator(".s-code button").first()).toBeVisible();
      if (name === "schedules") await expect(page.getByRole("button", {name:"定期予定を追加"})).toBeEnabled();
      if (name === "notifications") await expect(page.locator("#notices input:visible").first()).toBeVisible();
      // During the settings slide a fractional translation can turn a 44px
      // button into a 43.99994px DOMRect. Measure the final layout at full precision.
      await expect(page.locator(".settings-slide-stage")).toHaveCount(0);
      await checkLayout(page, name, width);
      if (width === 390) {
        await page.clock.setFixedTime(new Date(2026,11,19,21));
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
        await checkLayout(page, name + "-night", width);
        await page.clock.setFixedTime(new Date(2026,11,19,11));
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "day");
      }
      if (name === "tasks") {
        const mobile = width <= 800;
        const add = page.getByRole(mobile ? "link" : "button", {name: mobile ? "タスクを追加" : "依頼する", exact:true});
        // Desktop creation is disabled until the real board has hydrated.
        // Keyboard dispatch alone doesn't wait for a disabled trigger to become actionable.
        await expect(add).toBeVisible();
        await expect(add).toBeEnabled();
        await add.focus();
        await expect(add).toBeFocused();
        await page.keyboard.press("Enter");
        const editor = page.locator(mobile ? "#create-editor" : "#request-editor");
        await expect(editor).toBeVisible();
        await expect(editor.getByRole("button", {name:"音声入力"})).toBeVisible();
        await checkLayout(page, "create", width);
        if (mobile) {
          await expect(editor.getByRole("textbox", { name: /作業内容/ })).toBeVisible();
          await expect(editor.getByRole("button", {name:"音声入力"})).toBeVisible();
          await checkLayout(page, "create-detailed", width);
        } else await page.keyboard.press("Escape");
      }
      if (name === "projects" || name === "agents") {
        const action = page.getByRole("button", { name: name === "projects" ? "プロジェクトを追加" : "エージェントを追加" });
        await action.press("Enter");
        await expect(page.locator("#edit-setting")).toBeVisible();
        await checkLayout(page, "add-" + name, width);
        await page.keyboard.press("Escape");
      }
    }
  }
});
