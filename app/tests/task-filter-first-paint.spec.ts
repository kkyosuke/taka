import { chooseOption } from "./board-choice";
import { devices, expect, test, type Page } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}

async function seed(page: Page, email: string) {
  await login(page, email);
  const agent = await registerAgent(page, "長い担当名を崩さずに表示する確認");
  const origin = new URL(page.url()).origin;
  const project = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name: "長いプロジェクト名を表示する確認", color: "#205bda" },
  });
  expect(project.status()).toBe(200);
  const { id } = await project.json();
  await agentClient(page, agent.token)("", { title: "検索位置を確認", projectId: id }, 201);
  return id as string;
}

for (const width of [320, 390]) {
  test.describe(`Android ${width}px`, () => {
    test.use({
      isMobile: true,
      hasTouch: true,
      userAgent: devices["Pixel 7"].userAgent,
      deviceScaleFactor: devices["Pixel 7"].deviceScaleFactor,
      viewport: { width, height: 850 },
      extraHTTPHeaders: { "x-forwarded-for": width === 320 ? "192.0.2.230" : "192.0.2.231" },
    });

    test("直接開いた一覧で低速・失敗・再試行後も最初の絞り込み枠を変えない", async ({ page }) => {
      const projectId = await seed(page, `filter-first-${width}@example.test`);
      const initial = gate();
      const retry = gate();
      // Simulate a stale separate stylesheet that predates the mobile controls.
      // This response shouldn't be needed to paint the authenticated toolbar.
      if (width === 320) await page.route("**/demo/filters.css", async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace("(max-width: 650px)", "(max-width: 0px)");
        await route.fulfill({ response, body });
      });
      await page.route("**/api/tasks/board", async (route) => {
        await retry.wait;
        await route.continue();
      });
      await page.route("**/api/tasks/board", async (route) => {
        await initial.wait;
        await route.fulfill({ status: 503, json: { error: "確認用失敗" } });
      }, { times: 1 });

      const toolbar = page.getByRole("group", { name: "タスクの検索と絞り込み" });
      const search = toolbar.getByRole("searchbox");
      const toggle = toolbar.getByRole("button", { name: /^絞り込み(?:\s*\d+)?$/ });
      const options = page.locator("#task-filter-options");
      const list = page.locator("#list");
      const tabs = page.locator("#filters");
      const sheet = page.getByRole("dialog", { name: "絞り込み" });
      const measure = async () => {
        const boxes = await Promise.all([toolbar, search, toggle, list].map((item) => item.boundingBox()));
        expect(boxes.every(Boolean)).toBe(true);
        return boxes.map((b) => [b!.x, b!.y, b!.width, b!.height]).map((b, i) => i === 3 ? b.slice(0, 3) : b);
      };
      try {
        await page.goto("/app?filter-first=1#tasks");
        await expect(list.getByText("タスクを読み込んでいます…")).toBeVisible();
        await expect(toggle).toBeVisible();
        await expect(options).toBeHidden();
        await expect(tabs).toBeHidden();
        expect(await options.getByRole("combobox").count()).toBe(0);
        await expect(toolbar.getByRole("list", { name: "適用中の絞り込み" })).toHaveCount(0);
        await expect(toolbar.getByRole("button", { name: "検索と絞り込みを解除" })).toHaveCount(0);
        await expect(options.locator("select").first()).toHaveValue("");
        await expect(options.locator("select").last()).toHaveValue("");
        const first = await measure();
        expect(first[0][3]).toBe(44);
        await toggle.click();
        await expect(sheet.getByRole("heading")).toBeFocused();
        await expect(sheet.getByRole("combobox", { name: "プロジェクト" })).toBeDisabled();
        await expect(sheet.getByRole("combobox", { name: "担当 AI" })).toBeDisabled();
        await expect(sheet.getByRole("combobox", { name: "ステータス" })).toBeEnabled();
        await page.keyboard.press("Escape");
        await expect(toggle).toBeFocused();
        expect(await measure()).toEqual(first);
        initial.release();
        await expect(list.getByRole("alert")).toBeVisible();
        expect(await measure()).toEqual(first);
        await list.getByRole("button", { name: "再読み込み" }).click();
        await expect(list.getByText("タスクを読み込んでいます…")).toBeVisible();
        expect(await measure()).toEqual(first);

        await search.focus();
        await page.keyboard.press("Tab");
        await expect(toggle).toBeFocused();
        await search.fill("検索位置");
        await expect(search).toBeFocused();
        const typing = await measure();
        retry.release();
        await expect(list.getByText("検索位置を確認")).toBeVisible();
        expect(await measure()).toEqual(typing);
        await expect(search).toHaveValue("検索位置");
        await expect(search).toBeFocused();
        await expect(options).toBeHidden();
        await toggle.click();
        await chooseOption(sheet.getByRole("combobox", { name: "プロジェクト" }), projectId);
        await sheet.getByRole("button", { name: "適用", exact: true }).click();
        await expect(toggle).toBeFocused();
        await expect(options).toBeHidden();
        await expect(toolbar.getByRole("list", { name: "適用中の絞り込み" })).toContainText("長いプロジェクト");
        await expect(list.getByText("検索位置を確認")).toBeVisible();
      } finally {
        initial.release();
        retry.release();
      }
    });
  });
}

test("PCでは取得前から従来の横並びでフィルターの位置を確保する", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.232" });
  await seed(page, "filter-first-desktop@example.test");
  const delayed = gate();
  await page.route("**/api/tasks/board", async (route) => {
    await delayed.wait;
    await route.continue();
  }, { times: 1 });
  try {
    await page.goto("/app?filter-first=1#tasks");
    const filters = page.getByRole("group", { name: "タスクの検索と絞り込み" });
    const options = filters.getByRole("combobox");
    await expect(options).toHaveCount(2);
    await expect(options.first()).toBeDisabled();
    await expect(options.last()).toBeDisabled();
    await expect(filters.getByRole("button", { name: "絞り込み" })).toBeHidden();
    const measurements = () => options.evaluateAll((fields) => fields.map((field) => {
      const { x, y, width, height } = field.getBoundingClientRect();
      return [x, y, width, height];
    }));
    const before = await measurements();
    expect(before[0][1]).toBe(before[1][1]);
    expect(before[0][0]).toBeLessThan(before[1][0]);
    delayed.release();
    await expect(options.first()).toBeEnabled();
    await expect(options.last()).toBeEnabled();
    expect(await measurements()).toEqual(before);
  } finally {
    delayed.release();
  }
});
