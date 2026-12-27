import { expect, test } from "@playwright/test";
import { localOrigin, loginByAPI } from "./task-client";
import { seedDisplay } from "./contrast";
import { capture, fetchUnconditional } from "./workflow";

for (const width of [320, 390, 1280]) {
  test.describe("詳細のタグ " + width, () => {
    test.use({ hasTouch: width < 800, viewport: { width, height: 844 } });
    test("一覧から鉛筆で編集し、閲覧のみでは操作を表示しない", async ({ page }) => {
      await loginByAPI(page.request, "detail-tag-" + width + "@example.test");
      await seedDisplay(page, width === 320 ? { theme:"dark", textSize:"largest" } : { theme:"light" });
      const headers = { origin: localOrigin() };
      const project = await page.request.post("/api/tasks/projects", {
        headers, data: { name:"展示会", color:"#205bda" },
      });
      const { id:projectId } = await project.json();
      const names = ["要確認", "校正", "A".repeat(48)];
      const ids = [];
      for (const name of names) {
        const tag = await page.request.post("/api/tasks/projects/" + projectId + "/tags", {
          headers, data: { name, color:"#205bda" },
        });
        expect(tag.ok()).toBeTruthy();
        ids.push((await tag.json()).id);
      }
      const title = "案内状を準備";
      const task = await page.request.post("/api/tasks/requests", {
        headers, data: { title, requestId:crypto.randomUUID(), projectId, tagIds:ids.slice(0,1) },
      });
      expect(task.ok()).toBeTruthy();
      const { id } = await task.json();
      await page.goto("/app#tasks");
      await page.locator(width < 800 ? "#list" : "#board").getByRole("link", { name:title }).click();
      const row = page.locator("#w02 .detail-task-tags");
      const tags = row.locator(".task-tag");
      const edit = row.getByRole("button", { name:"タグを編集", exact:true });
      const picker = page.getByRole("dialog", { name:"タグを編集" });
      async function measure(count:number) {
        await expect(tags).toHaveCount(count);
        await expect(edit).toBeVisible();
        await row.scrollIntoViewIfNeeded();
        const box = await edit.boundingBox();
        const metrics = await row.evaluate(el => {
          const label = el.querySelector("dt")!.getBoundingClientRect();
          const prev = el.previousElementSibling!.querySelector("dt")!.getBoundingClientRect();
          const value = el.querySelector("dd")!.getBoundingClientRect();
          const project = el.previousElementSibling!.querySelector("dd")!.getBoundingClientRect();
          return { height:el.getBoundingClientRect().height, labelOffset:label.x-prev.x,
            valueOffset:value.right-project.right, gap:value.left-label.right,
            fits:[el, ...el.querySelectorAll("dd, .task-tag"), document.documentElement].every(n=>n.scrollWidth<=n.clientWidth) };
        });
        console.log(width, count, metrics, box);
        await capture(page,"tags-" + width + "-" + count);
        expect(metrics.fits).toBe(true);
        expect(metrics.labelOffset).toBe(0);
        expect(Math.abs(metrics.valueOffset)).toBeLessThan(1);
        expect(metrics.gap).toBeGreaterThanOrEqual(11);
        expect(box!.width).toBe(44);
        expect(box!.height).toBeGreaterThanOrEqual(44);
        if (count <= 1) expect(metrics.height).toBe(44);
        await expect(edit).toHaveText("");
        await expect(edit.locator("svg[aria-hidden=true]")).toHaveCount(1);
      }
      await measure(1);
      if (width < 800) await edit.tap();
      else await edit.press("Enter");
      await expect(picker.getByRole("button", {name:"閉じる"})).toBeFocused();
      await picker.getByRole("button", {name:"閉じる"}).click();
      await expect(edit).toBeFocused();
      await edit.press("Space");
      await picker.getByRole("checkbox", { name:names[0] }).uncheck();
      await picker.getByRole("button", { name:"保存" }).click();
      await expect(picker).toBeHidden();
      await measure(0);
      await edit.click();
      for (const name of names) await picker.getByRole("checkbox", { name }).check();
      await picker.getByRole("button", { name:"保存" }).click();
      await expect(picker).toBeHidden();
      await measure(3);
      await page.route("**/api/tasks/" + id, async route => {
        const response = await fetchUnconditional(route);
        await route.fulfill({ response, json:{ ...await response.json(), canEdit:false } });
      });
      await page.reload();
      await expect(tags).toHaveCount(3);
      await expect(row.getByRole("button")).toHaveCount(0);
      await expect(row.getByText(names[2])).toBeVisible();
      expect(await row.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
      await capture(page,"tags-view-" + width);
    });
  });
}
