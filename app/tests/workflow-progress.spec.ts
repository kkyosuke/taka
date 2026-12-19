import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
import { agentClient, login, registerAgent } from "./task-client";
test("親の一覧から詳細に進んでも子の進捗がわかる", async ({page}) => {
  const {api} = await setup(page,"parent");
  const {id} = await api("",{title:"新メニューの公開"},201);
  await api("",{title:"紹介文を書く",parentId:id},201);
  const child = await api("",{title:"写真を撮る",parentId:id},201);
  await api("/"+child.id+"/claim",{});
  await api("/"+child.id+"/complete",{version:1,message:"撮影済み"});
  await api("",{title:"価格を決める",parentId:id},201);
  await page.goto("/#tasks");
  await page.reload();
  await expect(page.locator(".task-list-card:visible").filter({hasText:"新メニューの公開"})).toContainText("1/3 完了");
  const chart = page.getByRole("img",{name:"子タスク 1/3 完了（33%）。完了 1件、未着手 2件"});
  await expect(chart).toBeVisible();
  await expect(chart.locator(".child-progress-ring")).toHaveCSS("background-image",/conic-gradient/);
  await capture(page,"progress");
  await page.getByRole("link",{name:"新メニューの公開"}).click();
  await expect(page.locator(".detail-labels")).toContainText("1/3 完了");
  await page.clock.setFixedTime(new Date(2026, 11, 19, 21));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  const detail = page.locator("#w02 .child-progress");
  await expect(detail.locator("[data-child-stage=completed]")).toHaveCSS("color", "rgb(112, 220, 182)");
  await expect(detail.locator("[data-child-stage=pending]")).toHaveCSS("color", "rgb(189, 205, 228)");
  await capture(page,"progress-night");
});

test("子タスク数で外周を分け、1件や全件完了でも中心を塗らない", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.195" });
  await login(page, "segment-ring-proof@example.test");
  const api = agentClient(page, (await registerAgent(page, "確認担当")).token);
  const parents = new Map<number, string>();
  for (const n of [0, 1, 2, 5, 7]) {
    const parent = await api("", { title: "公開チェック " + n + " 件" }, 201);
    parents.set(n, parent.id);
    for (let i = 0; i < n; i++) {
      const child = await api("", { title: "確認項目 " + (i + 1), parentId: parent.id }, 201);
      if (n < 5 || i < 3) {
        await api("/" + child.id + "/claim", {});
        await api("/" + child.id + "/complete", { version: 1, message: "確認済み" });
      } else if (i < 6) {
        await api("/" + child.id + "/claim", {});
        if (i >= 4) {
          const question = await api("/" + child.id + "/questions", { version: 1, message: "成果を確認してください。" });
          if (i === 5) {
            const reply = await page.request.post("/api/tasks/" + child.id + "/replies", {
              headers: { origin: new URL(page.url()).origin },
              data: { version: 2, questionId: question.latestEventId, message: "確認しました。" },
            });
            expect(reply.ok()).toBe(true);
          }
        }
      }
    }
  }
  const png = await import("pngjs");
  const check = page.locator("#w02 .child-progress");
  const ring = check.locator(".child-progress-ring");
  const open = async (n: number) => {
    await page.goto("/#tasks/" + parents.get(n));
    await expect(page.locator("#w-title")).toHaveText("公開チェック " + n + " 件");
  };
  const verifyPixels = async (gaps: number[], colors?: number[][]) => {
    const on = png.PNG.sync.read(await ring.screenshot({ animations: "disabled", scale: "css" }));
    await ring.evaluate((el) => { el.style.opacity = "0"; });
    const off = png.PNG.sync.read(await ring.screenshot({ animations: "disabled", scale: "css" }));
    await ring.evaluate((el) => { el.style.removeProperty("opacity"); });
    const cx = (on.width - 1) / 2, cy = (on.height - 1) / 2, radius = on.width / 2 - 2.5;
    const at = (x: number, y: number) => {
      const i = 4 * (Math.round(y) * on.width + Math.round(x));
      return [0, 1, 2].reduce((out, n) => out + Math.abs(on.data[i + n] - off.data[i + n]), 0);
    };
    const edge = (degrees: number) => {
      const rads = degrees * Math.PI / 180;
      return at(cx + radius * Math.sin(rads), cy - radius * Math.cos(rads));
    };
    expect(at(cx, cy)).toBeLessThan(6);
    for (const angle of gaps) expect(edge(angle)).toBeLessThan(32);
    expect(edge(90)).toBeGreaterThan(34);
    if (!gaps.length) expect(edge(0)).toBeGreaterThan(34);
    // Check an opaque pixel inside each arc, not the antialiased boundary.
    colors?.forEach((rgb, arc) => {
      const theta = (arc + .5) * 2 * Math.PI / colors.length;
      const index = 4 * (Math.round(cy - radius * Math.cos(theta)) * on.width + Math.round(cx + radius * Math.sin(theta)));
      expect(rgb.reduce((error, expected, n) => error + Math.abs(on.data[index + n] - expected), 0)).toBeLessThan(40);
    });
  };
  await page.setViewportSize({ width: 320, height: 760 });
  await page.goto("/#tasks");
  await page.reload();
  await expect(page.getByRole("img", { name: "子タスク 2/2 完了（100%）。完了 2件" }).filter({ visible: true })).toHaveCount(1);
  await open(0);
  await expect(check).toHaveCount(0);
  await open(1);
  await expect(check).toHaveAccessibleName("子タスク 1/1 完了（100%）。完了 1件");
  await verifyPixels([]);
  await open(2);
  await expect(check).toHaveText(/2\/2 完了/);
  await expect(check).toHaveAccessibleName("子タスク 2/2 完了（100%）。完了 2件");
  await verifyPixels([0, 180]);
  const evidence = process.env.TAKA_CHILD_RING_SCREENSHOTS;
  if (evidence) await page.locator("#w02 .w-summary").screenshot({ path: evidence + "/complete-320.png", animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 820 });
  await open(5);
  await expect(check).toHaveAccessibleName("子タスク 3/5 完了（60%）。完了 3件、進行中 1件、確認待ち 1件");
  await expect(check).toHaveText(/3\/5 完了/);
  await expect(ring).toHaveCSS("mask-composite", /^intersect(?:, intersect)*$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (evidence) await page.locator("#w02 .w-summary").screenshot({ path: evidence + "/partial-390.png", animations: "disabled" });
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(check).toBeVisible();
  await verifyPixels([0, 72, 144, 216, 288], [[8,119,94],[8,119,94],[8,119,94],[32,88,219],[143,75,8]]);
  await page.setViewportSize({ width: 320, height: 780 });
  await open(7);
  await expect(check).toHaveAccessibleName("子タスク 3/7 完了（42%）。完了 3件、進行中 1件、確認待ち 1件、AIの再開待ち 1件、未着手 1件");
  await expect(check.locator(".child-progress-statuses > span")).toHaveCount(5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  if (evidence) await page.locator("#w02 .w-summary").screenshot({ path: evidence + "/all-statuses-320.png", animations: "disabled" });
  await page.goto("/#tasks");
  const five = page.locator("#list article").filter({ has: page.getByRole("link", { name: "公開チェック 5 件", exact: true }) });
  await expect(five.getByRole("img", { name: /3\/5 完了.*進行中 1件、確認待ち 1件/ })).toBeVisible();
  if (evidence) await five.screenshot({ path: evidence + "/list-320.png", animations: "disabled" });
});
