import { test, expect } from "@playwright/test";
import { setup, capture, fetchUnconditional } from "./workflow";
import { agentClient, login, registerAgent } from "./task-client";
test("親の一覧から詳細に進んでも子の進捗がわかる", async ({page}) => {
  const {api} = await setup(page,"parent");
  const {id} = await api("",{title:"新メニューの公開"},201);
  await api("",{title:"紹介文を書く",parentId:id},201);
  const child = await api("",{title:"写真を撮る",parentId:id},201);
  await api("/"+child.id+"/claim",{ assignedOnly: false });
  await api("/"+child.id+"/complete",{version:1,message:"撮影済み"});
  await api("",{title:"価格を決める",parentId:id},201);
  const other = await api("", { title: "店舗情報の更新" }, 201);
  for (const task of [other.id, id]) await api("/" + task + "/claim", { assignedOnly: false });
  await page.route("**/api/tasks/board", async (route) => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    data.projects = [{ id: "cafe", name: "カフェ", defaults: { icon: "/brand/icon.svg" } }];
    for (const task of data.tasks) {
      if (task.id === id || task.id === other.id) Object.assign(task, {
        projectId: "cafe", projectName: "カフェ", scheduledAt: data.today + "T07:00:00+09:00",
      });
    }
    await route.fulfill({ response, json: data });
  });
  await page.clock.setFixedTime(new Date(2026, 11, 19, 9));
  await page.goto("/app?progress#tasks");
  const card = (title: string) => page.locator(".task-list-card:visible").filter({ hasText: title });
  const parent = card("新メニューの公開");
  const sibling = card("店舗情報の更新");
  await expect(parent).toContainText("子タスク 1/3");
  const chart = page.getByRole("img",{name:"子タスク 1/3 完了（33%）。完了 1件、未着手 2件"});
  await expect(chart).toBeVisible();
  for (const width of [320, 1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const meta = (await parent.locator(".meta").boundingBox())!;
    expect(meta.height).toBe((await sibling.locator(".meta").boundingBox())!.height);
    const bounds = (await parent.boundingBox())!;
    expect(Math.abs(bounds.height - (await sibling.boundingBox())!.height)).toBeLessThanOrEqual(1);
    const title = (await parent.locator(".task-list-detail").boundingBox())!;
    const count = (await chart.boundingBox())!;
    expect(count.x).toBeGreaterThan(title.x + title.width);
    expect(count.y).toBeLessThan(title.y + title.height);
    const segments = chart.locator(".child-progress-bar > *");
    await expect(segments).toHaveCount(3);
    const boxes = await segments.evaluateAll(items => items.map(el => el.getBoundingClientRect()));
    expect(Math.abs(boxes[0].x - bounds.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(boxes[2].right - bounds.x - bounds.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(boxes[0].bottom - bounds.y - bounds.height)).toBeLessThanOrEqual(1);
    expect(boxes[0].height).toBe(4);
    await expect(segments.first()).toHaveCSS("background-color", "rgb(8, 119, 94)");
    await expect(segments.last()).toHaveCSS("background-color", "rgb(209, 218, 231)");
    for (const [i, box] of boxes.entries()) {
      expect(box.width).toBeCloseTo(boxes[0].width, 1);
      expect(box.y).toBe(boxes[0].y);
      if (i) expect(box.x).toBeGreaterThan(boxes[i - 1].right);
    }
    expect(await parent.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, "progress-" + width);
  }
  await expect(sibling.locator(".child-progress")).toHaveCount(0);
  await page.clock.setFixedTime(new Date(2026, 11, 19, 21));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await expect(chart.locator(".child-progress-bar > i").first()).toHaveCSS("background-color", "rgb(112, 220, 182)");
  await capture(page, "progress-list-night");
  await page.getByRole("link",{name:"新メニューの公開"}).click();
  await expect(page.locator(".detail-labels")).toContainText("1/3 完了");
  await expect(page.locator("#w02 .child-progress-ring")).toHaveCSS("background-image",/conic-gradient/);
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
        await api("/" + child.id + "/claim", { assignedOnly: false });
        await api("/" + child.id + "/complete", { version: 1, message: "確認済み" });
      } else if (i < 6) {
        await api("/" + child.id + "/claim", { assignedOnly: false });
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
    await page.goto("/app#tasks/" + parents.get(n));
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
  await page.goto("/app#tasks");
  await page.reload();
  await expect(page.getByRole("img", { name: "子タスク 2/2 完了（100%）。完了 2件" }).filter({ visible: true })).toHaveCount(1);
  const complete = page.getByRole("img", { name: /子タスク 2\/2 完了/ }).locator(".child-progress-bar");
  await expect(complete.locator(".finished")).toHaveCount(2);
  expect(await complete.evaluate(el => el.children[0].getBoundingClientRect().right < el.children[1].getBoundingClientRect().left)).toBe(true);
  const mixed = page.getByRole("img", { name: /子タスク 3\/7 完了/ }).locator(".child-progress-bar");
  await expect(mixed.locator(".finished")).toHaveCount(3);
  await expect(mixed.locator("i:not(.finished)")).toHaveCount(4);
  await mixed.evaluate(el => el.closest("article")!.scrollIntoView({ block: "center" }));
  await capture(page, "progress-mixed-320");
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(await complete.evaluate(el => Math.abs(
    el.closest(".assignment-wrap")!.getBoundingClientRect().bottom - el.children[0].getBoundingClientRect().bottom,
  ))).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 320, height: 760 });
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
  await page.goto("/app#tasks");
  const five = page.locator("#list article").filter({ has: page.getByRole("link", { name: "公開チェック 5 件", exact: true }) });
  await expect(five.getByRole("img", { name: /3\/5 完了.*進行中 1件、確認待ち 1件/ })).toBeVisible();
  if (evidence) await five.screenshot({ path: evidence + "/list-320.png", animations: "disabled" });
});
