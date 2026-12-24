import { capture } from "./workflow";
import { chooseOption } from "./board-choice";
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
  await api("/" + chosen.id + "/claim", { assignedOnly: false });
  const untagged = await api("", { title: "レビュー タグなし" }, 201);
  await api("/" + untagged.id + "/claim", { assignedOnly: false });
  await api("", { title: "レビュー 未担当", projectId }, 201);
  const unrelated = await api("", { title: "別の作業", projectId }, 201);
  await api("/" + unrelated.id + "/claim", { assignedOnly: false });

  await page.goto("/app#tasks");
  await page.reload();
  const search = page.getByRole("searchbox", { name: "タスクを検索" });
  const toggle = page.getByRole("button", { name: /^絞り込み(?:\s*\d+)?$/ });
  const sheet = page.getByRole("dialog", { name: "絞り込み" });
  const assignee = sheet.getByRole("combobox", { name: "担当" });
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
    await project.click();
    // A history result or search update can re-read filters while the menu is open.
    await search.evaluate(input => input.dispatchEvent(new Event("input", { bubbles:true })));
    const choice = sheet.getByRole("option", {name:"長いプロジェクト名の表示確認用"});
    await expect(choice).toBeVisible();
    await choice.click();
    await chooseOption(assignee, agent.id);
    await chooseOption(stage, "1");
    // Editing the draft does not mutate the real selects or the list count.
    await expect(page.locator("#project-filter")).toHaveValue("");
    await expect(list.locator("[data-mobile-task]")).toHaveCount(3);
    await page.keyboard.press("Escape");
    await expect(toggle).toBeFocused();
    await expect(sheet).toBeHidden();
    await expect(visibleTitle("レビュー 未担当")).toBeVisible();

    await toggle.click();
    await expect(project).toHaveAttribute("data-value", "");
    await expect(assignee).toHaveAttribute("data-value", "");
    await expect(stage).toHaveAttribute("data-value", "");
    await chooseOption(project, projectId);
    await chooseOption(assignee, agent.id);
    await chooseOption(stage, "1");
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
      const title = page.locator("#page-create").getByLabel("タイトル");
      await expect(title).not.toBeFocused();
      await title.fill("絞り込みを残したまま作成");
      await page.goBack();
      await expect(active).toContainText("長いプロジェクト名");
      await expect(active).toContainText("進行中");
      await expect(list.locator("[data-mobile-task]")).toHaveCount(1);
      await expect(visibleTitle("レビュー 本命")).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(previousScroll);
      await page.goForward();
      await expect(title).toHaveValue("絞り込みを残したまま作成");
      await expect(title).not.toBeFocused();
      await page.goBack();
    }


    await toggle.click();
    await expect(project).toHaveAttribute("data-value", projectId);
    await expect(assignee).toHaveAttribute("data-value", agent.id);
    await expect(stage).toHaveAttribute("data-value", "1");
    await sheet.getByRole("button", { name: "リセット" }).click();
    await expect(stage).toHaveAttribute("data-value", "");
    await sheet.getByRole("button", { name: "キャンセル" }).click();
    await expect(toggle).toBeFocused();
    if (width===390) await capture(page,"filters-active-390");
    await active.getByRole("button",{name:/プロジェクト.*解除/}).click();
    await expect(search).toHaveValue("レビュー");
    await expect(list.locator("[data-mobile-task]")).toHaveCount(2);
    await expect(toggle).toHaveAccessibleName(/絞り込み\s*2/);
    await toggle.click();
    await expect(project).toHaveAttribute("data-value","");
    await chooseOption(project,projectId);
    await sheet.getByRole("button",{name:"適用"}).click();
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
    await chooseOption(stage, "0");
    await sheet.getByRole("button", { name: "適用" }).click();
    await expect(visibleTitle("レビュー 未担当")).toBeVisible();
    await toggle.click();
    await sheet.getByRole("button", { name: "リセット" }).click();
    await sheet.getByRole("button", { name: "適用" }).click();
    await expect(list.locator("[data-mobile-task]")).toHaveCount(4);
  }

  await page.setViewportSize({ width: 1280, height: 840 });
  const desktop = page.locator("#task-filter-options");
  const desktopAssignee = desktop.getByRole("combobox", { name: "担当" });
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
  await chooseOption(desktopAssignee, agent.id);
  await chooseOption(desktopProject, projectId);
  await page.locator("#filters").getByRole("button", { name: "進行中", exact: true }).click();
  await expect(page.locator("#board .task-list-detail")).toHaveText("レビュー 本命");
});

test("中止済みタスクは過去分の表示か中止の絞り込みで確認でき、開閉ボタンは移動しない", async ({ page }) => {
  await login(page, "cancelled-filter@example.test");
  const agent = await registerAgent(page, "一覧確認");
  const api = agentClient(page, agent.token);
  const cancelled = await api("", { title: "調査 旧案" }, 201);
  await api("", { title: "調査 新案" }, 201);
  const result = await page.request.post("/api/tasks/" + cancelled.id + "/cancel", {
    headers: { origin: new URL(page.url()).origin },
    data: { version: 0 },
  });
  expect(result.status()).toBe(200);
  await page.goto("/app?cancelled-filter#tasks");
  const search = page.getByRole("searchbox", { name: "タスクを検索" });
  const tabs = page.locator("#filters");
  for (const mobile of [true, false]) {
    await page.setViewportSize({ width: mobile ? 390 : 1280, height: 844 });
    const list = page.locator(mobile ? "#list" : "#board");
    const titles = list.locator(".task-list-detail");
    const heading = list.getByRole("heading", { name: /^中止/ });
    await expect(titles).toHaveText(["調査 新案"]);
    await expect(heading).toHaveCount(0);
    const toggle = list.locator("[data-board-history]");
    await expect(toggle).toHaveText("過去分を表示");
    const position = await toggle.boundingBox();
    await toggle.click();
    await expect(heading.locator("b")).toHaveText("1");
    await expect(titles).toHaveText(["調査 新案", "調査 旧案"]);
    await expect(toggle).toHaveText("本日分のみ表示");
    await expect(toggle).toBeFocused();
    expect(await toggle.boundingBox()).toEqual(position);
    await toggle.click();
    await expect(heading).toHaveCount(0);
    expect(await toggle.boundingBox()).toEqual(position);
    await search.fill("調査");
    await expect(titles).toHaveText(["調査 新案"]);
    await search.fill("#1");
    await expect(titles).toHaveCount(0);
    if (mobile) {
      await page.getByRole("button", { name: /^絞り込み/ }).click();
      const sheet = page.getByRole("dialog", { name: "絞り込み" });
      await chooseOption(sheet.getByLabel("ステータス"), { label: "中止" });
      await sheet.getByRole("button", { name: "適用" }).click();
    } else {
      await tabs.getByRole("button", { name: "中止" }).click();
    }
    await expect(titles).toHaveText(["調査 旧案"]);
    await search.clear();
    await expect(heading.locator("b")).toHaveText("1");
    await expect(titles).toHaveText(["調査 旧案"]);
    if (mobile) {
      await page.getByRole("button", { name: "検索と絞り込みを解除" }).click();
    } else {
      await tabs.getByRole("button", { name: "すべて" }).click();
    }
    await expect(titles).toHaveText(["調査 新案"]);
    await expect(heading).toHaveCount(0);
  }
});
