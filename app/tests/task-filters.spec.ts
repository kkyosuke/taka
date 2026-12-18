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
  const toggle = page.getByRole("button", { name: /^絞り込み(?:\s*\d+)?$/ });
  const sheet = page.getByRole("dialog", { name: "絞り込み" });
  const assignee = sheet.getByRole("combobox", { name: "担当 AI" });
  const project = sheet.getByRole("combobox", { name: "プロジェクト" });
  const stage = sheet.getByRole("combobox", { name: "ステータス" });
  const active = page.getByRole("list", { name: "適用中の絞り込み" });
  const list = page.locator("#list");
  const visibleTitle = (name: string) => list.getByRole("link", { name, exact: true });

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: width === 320 ? 355 : 840 });
    await expect(page.locator("#filters")).toBeHidden();
    await expect(list.getByRole("region", { name: /^進行中/ }).locator("h2 b")).toHaveText("3");
    await expect(list.getByRole("region", { name: /^未着手/ }).locator("h2 b")).toHaveText("1");
    await expect(list.getByRole("region", { name: /^完了/ })).toHaveCount(0);
    if (width === 390) await page.screenshot({ path: test.info().outputPath("mobile-status-groups.png") });
    await search.fill("レビュー");
    await search.focus();
    await page.keyboard.press("Tab");
    await expect(toggle).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(sheet.getByRole("heading")).toBeFocused();
    await expect(sheet.getByRole("button", { name: "適用" })).toBeInViewport();
    await project.selectOption(projectId);
    await assignee.selectOption(agent.id);
    await stage.selectOption("1");
    // Editing the draft does not mutate the real selects or the list count.
    await expect(page.locator("#project-filter")).toHaveValue("");
    await expect(list.locator("[data-mobile-task]")).toHaveCount(3);
    await page.keyboard.press("Escape");
    await expect(toggle).toBeFocused();
    await expect(sheet).toBeHidden();
    await expect(visibleTitle("レビュー 未担当")).toBeVisible();

    await toggle.click();
    await expect(project).toHaveValue("");
    await expect(assignee).toHaveValue("");
    await expect(stage).toHaveValue("");
    await project.selectOption(projectId);
    await assignee.selectOption(agent.id);
    await stage.selectOption("1");
    if (width === 390) await page.screenshot({ path: test.info().outputPath("mobile-filter-sheet.png") });
    await sheet.getByRole("button", { name: "適用" }).click();
    await expect(toggle).toBeFocused();
    await expect(sheet).toBeHidden();
    await expect(active).toContainText("長いエージェント名");
    await expect(active).toContainText("長いプロジェクト名");
    await expect(active).toContainText("進行中");
    await expect(toggle).toHaveAccessibleName(/絞り込み\s*3/);
    await expect(visibleTitle("レビュー 本命")).toBeVisible();
    await expect(list.locator("[data-mobile-task]")).toHaveCount(1);
    await expect(list.getByRole("region", { name: /^進行中/ }).locator("h2 b")).toHaveText("1");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width === 390) await page.screenshot({ path: test.info().outputPath("mobile-filter-groups.png") });

    if (width === 320) {
      const add = page.getByRole("link", { name: "タスクを追加" });
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const previousScroll = await page.evaluate(() => window.scrollY);
      expect(previousScroll).toBeGreaterThan(0);
      await add.click();
      const quick = page.locator("#page-create").getByLabel("やりたいこと");
      await expect(quick).not.toBeFocused();
      await quick.fill("絞り込みを残したまま作成");
      await page.goBack();
      await expect(active).toContainText("長いプロジェクト名");
      await expect(active).toContainText("進行中");
      await expect(list.locator("[data-mobile-task]")).toHaveCount(1);
      await expect(visibleTitle("レビュー 本命")).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(previousScroll);
      await page.goForward();
      await expect(quick).toHaveValue("絞り込みを残したまま作成");
      await expect(quick).not.toBeFocused();
      await page.goBack();
    }


    await toggle.click();
    await expect(project).toHaveValue(projectId);
    await expect(assignee).toHaveValue(agent.id);
    await expect(stage).toHaveValue("1");
    await sheet.getByRole("button", { name: "リセット" }).click();
    await expect(stage).toHaveValue("");
    await sheet.getByRole("button", { name: "キャンセル" }).click();
    await expect(toggle).toBeFocused();
    await expect(list.locator("[data-mobile-task]")).toHaveCount(1);
    await search.fill("該当しない語");
    await expect(list.getByText("該当するタスクはありません")).toBeVisible();
    await expect(list.getByRole("region")).toHaveCount(0);
    const clear = page.getByRole("button", { name: "検索と絞り込みを解除" });
    await clear.click();
    await expect(toggle).toBeFocused();
    await expect(search).toHaveValue("");
    await expect(active).toBeHidden();
    await expect(list.locator("[data-mobile-task]")).toHaveCount(4);

    await toggle.click();
    await stage.selectOption("0");
    await sheet.getByRole("button", { name: "適用" }).click();
    await expect(visibleTitle("レビュー 未担当")).toBeVisible();
    await toggle.click();
    await sheet.getByRole("button", { name: "リセット" }).click();
    await sheet.getByRole("button", { name: "適用" }).click();
    await expect(list.locator("[data-mobile-task]")).toHaveCount(4);
  }

  await page.setViewportSize({ width: 1280, height: 840 });
  const desktop = page.locator("#task-filter-options");
  const desktopAssignee = desktop.getByRole("combobox", { name: "担当 AI" });
  const desktopProject = desktop.getByRole("combobox", { name: "プロジェクト" });
  await expect(toggle).toBeHidden();
  await expect(desktopAssignee).toBeVisible();
  await expect(desktopProject).toBeVisible();
  const a = (await desktopAssignee.boundingBox())!;
  const p = (await desktopProject.boundingBox())!;
  expect(a.y).toBe(p.y);
  expect(a.x + a.width).toBeLessThan(p.x);
  await search.focus();
  await page.keyboard.press("Tab");
  await expect(desktopAssignee).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(desktopProject).toBeFocused();
  await search.fill("レビュー");
  await desktopAssignee.selectOption(agent.id);
  await desktopProject.selectOption(projectId);
  await page.locator("#filters").getByRole("button", { name: "進行中", exact: true }).click();
  await expect(page.locator("#board .task-list-detail")).toHaveText("レビュー 本命");
});
