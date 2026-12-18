import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.98" } });

test("タスクの検索・担当・プロジェクトをスマホとPCで組み合わせる", async ({ page }) => {
  await login(page, "task-filters@example.test");
  const agent = await registerAgent(page, "長いエージェント名のフィルター確認用");
  const origin = new URL(page.url()).origin;
  const response = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name: "長いプロジェクト名の表示確認用", color: "#205bda" },
  });
  expect(response.status()).toBe(200);
  const { id: projectId } = await response.json();
  const api = agentClient(page, agent.token);
  const chosen = await api("", { title: "レビュー 本命", projectId }, 201);
  await api("/" + chosen.id + "/claim", {});
  const untagged = await api("", { title: "レビュー タグなし" }, 201);
  await api("/" + untagged.id + "/claim", {});
  await api("", { title: "レビュー 未担当", projectId }, 201);
  const unrelated = await api("", { title: "別の作業", projectId }, 201);
  await api("/" + unrelated.id + "/claim", {});

  await page.goto("/#tasks");
  await page.reload();
  const search = page.getByRole("searchbox", { name: "タスクを検索" });
  const assignee = page.getByRole("combobox", { name: "担当 AI" });
  const project = page.getByRole("combobox", { name: "プロジェクト" });
  const toggle = page.getByRole("button", { name: /^絞り込み(?:\s+\d+)?$/ });
  await toggle.click();
  await expect(
    project.locator("option").filter({ hasText: "長いプロジェクト名" }),
  ).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 840 });
    const mobile = width <= 650;
    if (mobile) {
      if (await toggle.getAttribute("aria-expanded") === "true") await toggle.click();
      await expect(assignee).toBeHidden();
      await expect(project).toBeHidden();
      const toolbar = page.getByRole("group", { name: "タスクの検索と絞り込み" });
      expect((await toolbar.boundingBox())!.height).toBe(44);
      expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect((await search.boundingBox())!.y).toBeLessThan((await toggle.boundingBox())!.y + 44);
      await search.focus();
      await page.keyboard.press("Tab");
      await expect(toggle).toBeFocused();
      await page.keyboard.press("Enter");
    } else {
      await expect(toggle).toBeHidden();
    }
    const boxes = await Promise.all(
      [search, assignee, project].map((field) => field.boundingBox()),
    );
    const [queryBox, assigneeBox, projectBox] = boxes.map((box) => {
      expect(box).not.toBeNull();
      const bounds = box!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      return bounds;
    });
    expect(assigneeBox.y).toBe(projectBox.y);
    expect(assigneeBox.x + assigneeBox.width).toBeLessThan(projectBox.x);
    expect(assigneeBox.height).toBe(projectBox.height);
    for (const select of [assignee, project]) {
      const layout = await select.evaluate((field: HTMLSelectElement) => {
        const css = getComputedStyle(field);
        const canvas = document.createElement("canvas").getContext("2d")!;
        canvas.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
        return {
          trailingPadding: parseFloat(css.paddingInlineEnd),
          available: field.clientWidth - parseFloat(css.paddingInlineStart) - parseFloat(css.paddingInlineEnd),
          labelWidth: canvas.measureText(field.selectedOptions[0].text).width,
        };
      });
      expect(layout.trailingPadding).toBeGreaterThanOrEqual(28);
      expect(layout.available).toBeGreaterThanOrEqual(layout.labelWidth - 1);
    }
    if (mobile) {
      expect(queryBox.y + queryBox.height).toBeLessThan(assigneeBox.y);
      expect(queryBox.width).toBeGreaterThan(assigneeBox.width);
    } else {
      expect(queryBox.y).toBeLessThan(assigneeBox.y + assigneeBox.height);
      expect(queryBox.y + queryBox.height).toBeGreaterThan(assigneeBox.y);
    }
    await search.focus();
    await page.keyboard.press("Tab");
    if (mobile) await page.keyboard.press("Tab");
    await expect(assignee).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(project).toBeFocused();
    await search.fill("レビュー");
    await assignee.selectOption(agent.id);
    await project.selectOption(projectId);
    const taskLinks = page.getByRole("link", { name: /レビュー 本命/ });
    await expect(taskLinks).toBeVisible();
    await expect(
      page.getByRole("link", { name: /レビュー タグなし|レビュー 未担当|別の作業/ }),
    ).toHaveCount(0);
    if (mobile) {
      await expect(toggle).toContainText("2");
      await project.focus();
      await page.keyboard.press("Escape");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(toggle).toBeFocused();
      await expect(assignee).toBeHidden();
      await expect(taskLinks).toBeVisible();
      await toggle.click();
      await expect(assignee).toHaveValue(agent.id);
      await expect(project).toHaveValue(projectId);
      const labels = page.getByRole("list", { name: "適用中の絞り込み" });
      await expect(labels).toContainText("長いエージェント名");
      await expect(labels).toContainText("長いプロジェクト名");
      await toggle.click();
      const inProgress = page.getByRole("button", { name: "進行中", exact: true });
      await inProgress.click();
      const clear = page.getByRole("button", { name: "検索と絞り込みを解除" });
      await expect(clear).toBeVisible();
      expect((await clear.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await clear.focus();
      await page.keyboard.press("Enter");
      await expect(clear).toBeHidden();
      await expect(search).toHaveValue("");
      await expect(search).toBeFocused();
      await expect(inProgress).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "すべて", exact: true }).click();
      await toggle.click();
      await expect(assignee).toHaveValue("");
      await expect(project).toHaveValue("");
    }
    await search.fill("");
    await assignee.selectOption("");
    await project.selectOption("");
  }
});
