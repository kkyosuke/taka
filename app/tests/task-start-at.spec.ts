import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test, type Page } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { readable, seedDisplay, setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

async function connectMcp(page: Page, token: string, name: string) {
  const client = new Client({ name, version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", page.url()), {
      requestInit: { headers: { authorization: "Bearer " + token } },
    }),
  );
  return client;
}

async function installClsObserver(page: Page) {
  await page.addInitScript(() => {
    const entries: Array<{ startTime: number; value: number; hadRecentInput: boolean }> = [];
    Object.defineProperty(window, "__startAtClsEntries", { value: entries, configurable: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as unknown as {
          startTime: number;
          value: number;
          hadRecentInput: boolean;
        };
        entries.push({
          startTime: shift.startTime,
          value: shift.value,
          hadRecentInput: shift.hadRecentInput,
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}

async function measureClsSince(page: Page, since: number) {
  return page.evaluate(async (start) => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const list =
      (window as unknown as {
        __startAtClsEntries?: Array<{
          startTime: number;
          value: number;
          hadRecentInput: boolean;
        }>;
      }).__startAtClsEntries ?? [];
    return list
      .filter((item) => item.startTime >= start && !item.hadRecentInput)
      .reduce((sum, item) => sum + item.value, 0);
  }, since);
}

test.describe("単発タスクの開始日時（startAt）E2E", () => {
  test.use({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.193" } });

  test("PC (1280px ライト・ダーク): 開始日時のライブ検証・登録・一覧/詳細表示・CLSゼロ・MCP着手制御・編集解除・定期画面非混在を検証する", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.setViewportSize({ width: 1280, height: 860 });
    await seedDisplay(page, { theme: "light" });
    const { agent } = await setup(page, "start-at-pc");

    await page.goto("/app#tasks");
    await page.locator("#new-request").click();
    const dialog = page.locator("#request-editor");
    await expect(dialog).toBeVisible();

    await dialog.getByLabel("タイトル").fill("朝のリリース告知");
    await dialog.getByLabel("作業内容").fill("指定した開始時刻になったら告知文を公開してください。");
    await chooseOption(dialog.locator("[name=assignedAgentId]"), agent.id);

    const startDate = dialog.locator("[name=startDate]");
    const startTime = dialog.locator("[name=startTime]");
    const dueOn = dialog.locator("[name=dueOn]");
    const alert = page.locator(".taka-toast[role=alert]");

    // Live validation: time without date is rejected
    await startTime.fill("09:30");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("開始時刻を指定する場合は開始日も入力してください");

    // Live validation: startDate after dueOn is rejected
    await startDate.fill("2030-05-15");
    await dueOn.fill("2030-05-14");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("開始日時は期限日（日本時間）以前");

    // Fix dueOn >= startDate clears the alert
    await dueOn.fill("2030-05-16");
    await expect(alert).toBeHidden();

    // Layout & contrast checks on composer
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await readable(startDate);
    await readable(startTime);
    await capture(page, "start-at-composer-pc-1280");

    await dialog.getByRole("button", { name: "依頼を登録" }).click();
    const detail = page.locator("#w02");
    await expect(detail.getByRole("heading", { name: "朝のリリース告知" })).toBeVisible();
    await expect(detail.locator("dt", { hasText: "開始予定" })).toBeVisible();
    await expect(detail).toContainText("2030/5/15 09:30（日本時間）");
    await expect(detail.locator(".plan-label.start-at")).toContainText("開始 2030/5/15 09:30");
    await expect(detail).toContainText("開始時刻になると担当 AI が引き受けられます。");
    await readable(detail.locator(".plan-label.start-at"));
    await capture(page, "start-at-detail-pc-light-1280");

    const taskId = new URL(page.url()).hash.split("/")[1]!;

    // Measure CLS < 0.001 on fresh detail reload + inspect dark mode
    await setDarkMode(page);
    await installClsObserver(page);
    let releaseDetail!: () => void;
    const holdDetail = new Promise<void>((resolve) => {
      releaseDetail = resolve;
    });
    await page.route(
      `**/api/tasks/${taskId}`,
      async (route) => {
        await holdDetail;
        await route.continue();
      },
      { times: 1 },
    );
    await page.goto(`/app?start-cls=1#tasks/${taskId}`);
    await expect(detail.locator("#w-title")).toBeVisible();
    await page.waitForTimeout(200);
    const clsSince = await page.evaluate(() => performance.now());
    releaseDetail();

    await expect(detail.locator("dt", { hasText: "開始予定" })).toBeVisible();
    await expect(detail.locator(".plan-label.start-at")).toContainText("開始 2030/5/15 09:30");
    const cls = await measureClsSince(page, clsSince);
    expect(cls).toBeLessThan(0.001);
    await readable(detail.locator(".plan-label.start-at"));
    await capture(page, "start-at-detail-pc-dark-1280");

    // Task board card shows start label and 開始時刻待ち without duplicate recurring .due badge
    await page.getByRole("button", { name: "タスク一覧に戻る" }).click();
    const card = page.locator("#board .card").filter({ hasText: "朝のリリース告知" });
    await page.getByRole("button", { name: /^開始時刻待ち/ }).click();
    await expect(card).toBeVisible();
    await expect(card.locator(".plan-label.start-at")).toContainText("開始 2030/5/15 09:30");
    await expect(card).toContainText("開始時刻待ち");
    await expect(card.locator(".due")).toHaveCount(0);
    await readable(card.locator(".plan-label.start-at"));
    await capture(page, "start-at-board-pc-1280");

    // Recurring schedules page must NOT mix one-off startAt tasks
    await page.goto("/app#schedules");
    await expect(page.locator("#page-schedules")).toBeVisible();
    await expect(page.locator("#page-schedules")).not.toContainText("朝のリリース告知");

    // Real MCP client: excluded before startAt, claim returns 409; after clearing startAt, claim succeeds
    const mcp = await connectMcp(page, agent.token, "start-at-agent");
    try {
      const beforeList = (
        await mcp.callTool({ name: "list_tasks", arguments: { assigned_only: true } })
      ).structuredContent as { tasks: Array<{ id: string }> };
      expect(beforeList.tasks.some((t) => t.id === taskId)).toBe(false);

      const earlyClaim = await mcp.callTool({
        name: "claim_task",
        arguments: { task_id: taskId },
      });
      expect(earlyClaim.isError).toBe(true);

      // Re-open detail and edit: verify JST date/time hydration, then clear startAt
      await page.goto(`/app#tasks/${taskId}`);
      await expect(detail.getByRole("heading", { name: "朝のリリース告知" })).toBeVisible();
      await page.locator("#edit-request").click();
      await expect(dialog).toBeVisible();
      await expect(dialog.locator("[name=startDate]")).toHaveValue("2030-05-15");
      await expect(dialog.locator("[name=startTime]")).toHaveValue("09:30");

      await dialog.locator("[name=startDate]").fill("");
      await dialog.locator("[name=startTime]").fill("");
      await dialog.getByRole("button", { name: "変更を保存" }).click();
      await expect(detail.locator(".plan-label.start-at")).toHaveCount(0);
      await expect(detail.locator("dt", { hasText: "開始予定" })).toHaveCount(0);

      const afterList = (
        await mcp.callTool({ name: "list_tasks", arguments: { assigned_only: true } })
      ).structuredContent as { tasks: Array<{ id: string }> };
      expect(afterList.tasks.some((t) => t.id === taskId)).toBe(true);

      const readyClaim = await mcp.callTool({
        name: "claim_task",
        arguments: { task_id: taskId },
      });
      expect(readyClaim.isError).toBeFalsy();
    } finally {
      await mcp.close();
    }

    expect(errors).toEqual([]);
  });

  test("スマホ (390px・320px ライト・ダーク): #create 下書き保持・時刻省略00:00・自分担当Todo除外/完了抑止・はみ出しなし・CLSゼロを検証する", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.setViewportSize({ width: 390, height: 844 });
    await seedDisplay(page, { theme: "light" });
    await setup(page, "start-at-mobile");

    await page.goto("/app#create");
    const create = page.locator("#page-create");
    await expect(create).toBeVisible();

    await create.getByLabel("タイトル", { exact: true }).fill("月末の確認作業");
    await create.getByLabel("作業内容").fill("開始日（時刻省略=00:00）になったら自分で完了します。");
    await chooseOption(create.locator("[name=assignedAgentId]"), "__owner__");

    const startDate = create.locator("[name=startDate]");
    const startTime = create.locator("[name=startTime]");
    await startDate.fill("2030-05-20");
    await expect(startTime).toHaveValue("");

    // Draft persistence across tab switch
    await page.getByRole("link", { name: "タスク一覧", exact: true }).click();
    await expect(page.locator("#page-tasks")).toBeVisible();
    await page.getByRole("link", { name: "タスクを追加" }).click();
    await expect(create).toBeVisible();
    await expect(create.locator("[name=startDate]")).toHaveValue("2030-05-20");
    await expect(create.locator("[name=startTime]")).toHaveValue("");

    // Check 390px layout, contrast, no horizontal overflow
    expect(await create.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await create.locator(".task-links").scrollIntoViewIfNeeded();
    await readable(create.locator("[name=startDate]"));
    await readable(create.locator("[name=startTime]"));
    await capture(page, "start-at-create-mobile-390");

    // Narrow 320px viewport check (responsive wrapping / zero overflow)
    await page.setViewportSize({ width: 320, height: 660 });
    await create.locator(".task-links").scrollIntoViewIfNeeded();
    expect(await create.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, "start-at-create-mobile-320");

    // Submit at 390px
    await page.setViewportSize({ width: 390, height: 844 });
    await create.getByRole("button", { name: "依頼を登録" }).click();
    const detail = page.locator("#w02");
    await expect(detail.getByRole("heading", { name: "月末の確認作業" })).toBeVisible();

    // Time omitted -> 00:00 JST, owner completion form hidden before start time
    await expect(detail.locator("dt", { hasText: "開始予定" })).toBeVisible();
    await expect(detail).toContainText("2030/5/20 00:00（日本時間）");
    await expect(detail.locator(".plan-label.start-at")).toContainText("開始 2030/5/20 00:00");
    await expect(detail).toContainText("開始時刻になると Todo に表示され、完了できます。");
    await expect(detail.locator(".owner-complete-form")).toHaveCount(0);

    const taskId = new URL(page.url()).hash.split("/")[1]!;

    // Future-start owner task must NOT appear in #todo
    await page.goto("/app#todo");
    await expect(page.locator("#page-todo")).toBeVisible();
    await expect(page.locator("#page-todo")).not.toContainText("月末の確認作業");

    // Dark mode mobile detail + CLS < 0.001 + contrast + zero overflow
    await setDarkMode(page);
    await installClsObserver(page);
    let releaseDark!: () => void;
    const holdDark = new Promise<void>((resolve) => {
      releaseDark = resolve;
    });
    await page.route(
      `**/api/tasks/${taskId}`,
      async (route) => {
        await holdDark;
        await route.continue();
      },
      { times: 1 },
    );
    await page.goto(`/app?start-mobile-dark=1#tasks/${taskId}`);
    await expect(detail.locator("#w-title")).toBeVisible();
    await page.waitForTimeout(200);
    const clsSince = await page.evaluate(() => performance.now());
    releaseDark();

    await expect(detail.locator(".plan-label.start-at")).toContainText("開始 2030/5/20 00:00");
    await expect(detail.locator(".owner-complete-form")).toHaveCount(0);
    const cls = await measureClsSince(page, clsSince);
    expect(cls).toBeLessThan(0.001);
    expect(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await readable(detail.locator(".plan-label.start-at"));
    await capture(page, "start-at-detail-mobile-dark-390");

    // Dark mode mobile #create screenshot
    await page.goto("/app#create");
    await expect(create).toBeVisible();
    await create.locator(".task-links").scrollIntoViewIfNeeded();
    await readable(create.locator("[name=startDate]"));
    await readable(create.locator("[name=startTime]"));
    await capture(page, "start-at-create-mobile-dark-390");

    expect(errors).toEqual([]);
  });
});
