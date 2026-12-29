import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test, type Page } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { readable, seedDisplay, setDarkMode } from "./contrast";
import { registerAgent } from "./task-client";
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
    Object.defineProperty(window, "__wfClsEntries", { value: entries, configurable: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as unknown as { startTime: number; value: number; hadRecentInput: boolean };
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
        __wfClsEntries?: Array<{ startTime: number; value: number; hadRecentInput: boolean }>;
      }).__wfClsEntries ?? [];
    return list
      .filter((item) => item.startTime >= start && !item.hadRecentInput)
      .reduce((sum, item) => sum + item.value, 0);
  }, since);
}

test.describe("単発タスクの順次ワークフロー E2E", () => {
  test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.181" } });

  test("PC: 単発ワークフローの作成・ライブ検証・編集・MCP順次実行・詳細の実行フロー表示とCLSゼロを検証する", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.setViewportSize({ width: 1280, height: 860 });
    const { agent: devAgent } = await setup(page, "oneoff-wf-pc");
    const reviewer = await registerAgent(page, "レビューAI");

    await page.goto("/app#tasks");
    await page.locator("#new-request").click();
    const dialog = page.locator("#request-editor");
    await expect(dialog).toBeVisible();

    await dialog.getByLabel("タイトル").fill("リリース準備フロー");
    await dialog.getByLabel("作業内容").fill("チェックリストに沿って収集・確認・翌朝告知まで進めてください。");
    await chooseOption(dialog.locator("[name=assignedAgentId]"), devAgent.id);

    const wfSection = dialog.locator(".task-workflow");
    await wfSection.locator("summary").click();
    const addStep = wfSection.getByRole("button", { name: "＋ 子タスクを追加" });
    const stepInputs = wfSection.locator("[name=step]");
    for (const label of ["データ集計", "コードレビュー", "翌朝リリース共有"]) {
      await addStep.click();
      await stepInputs.last().fill(label);
    }
    await expect(wfSection.locator(".workflow-count")).toHaveText("3件");

    // Assign step 2 to reviewer AI via visible combobox
    await chooseOption(wfSection.getByRole("combobox", { name: "子タスク 2の担当" }), reviewer.id);

    // Trigger live SSOT monotonicity error (step 2 = +1d 10:00 > step 3 = +1d 09:00), then clear step 2 timing
    await chooseOption(wfSection.getByRole("combobox", { name: "子タスク 2の開始日" }), "1");
    await wfSection.getByLabel("子タスク 2の開始時刻").fill("10:00");
    await chooseOption(wfSection.getByRole("combobox", { name: "子タスク 3の開始日" }), "1");
    await wfSection.getByLabel("子タスク 3の開始時刻").fill("09:00");
    await expect(page.locator(".taka-toast[role=alert]")).toContainText("子タスク 3 の開始時刻は子タスク 2 以降");

    await chooseOption(wfSection.getByRole("combobox", { name: "子タスク 2の開始日" }), "");
    await expect(wfSection.getByLabel("子タスク 2の開始時刻")).toBeHidden();
    await expect(page.locator(".taka-toast[role=alert]")).toBeHidden();

    // Switching assignee to human hides workflow section; switching back restores entered steps
    await chooseOption(dialog.locator("[name=assignedAgentId]"), "__owner__");
    await expect(wfSection).toBeHidden();
    await chooseOption(dialog.locator("[name=assignedAgentId]"), devAgent.id);
    await expect(wfSection).toBeVisible();
    await expect(stepInputs).toHaveCount(3);
    await expect(wfSection.locator("[name=stepDay]").nth(2)).toHaveValue("1");
    await expect(wfSection.getByLabel("子タスク 3の開始時刻")).toHaveValue("09:00");

    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await readable(wfSection.locator("summary"));
    await readable(stepInputs.first());
    await wfSection.locator("[data-add-step]").scrollIntoViewIfNeeded();
    await capture(page, "composer-desktop-1280");

    await dialog.getByRole("button", { name: "依頼を登録" }).click();
    const detail = page.locator("#w02");
    await expect(detail.getByRole("heading", { name: "リリース準備フロー" })).toBeVisible();
    const flow = detail.locator(".detail-workflow");
    await expect(flow).toBeVisible();
    await expect(flow.locator(".detail-workflow-progress")).toHaveText("0/3工程");
    await expect(flow).toContainText("データ集計");
    await expect(flow).toContainText("担当 · レビューAI");
    await expect(flow).toContainText("開始 · 翌日 09:00〜");

    // Re-open pending task via #edit-request, verify workflow reloads accurately, edit step 1
    await page.locator("#edit-request").click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(".task-workflow")).toHaveAttribute("open", "");
    await expect(dialog.locator(".task-workflow [name=step]")).toHaveCount(3);
    await expect(dialog.locator(".task-workflow [name=stepAgent]").nth(1)).toHaveValue(reviewer.id);
    await expect(dialog.locator(".task-workflow [name=stepDay]").nth(2)).toHaveValue("1");
    await expect(dialog.locator(".task-workflow [name=stepClock]").nth(2)).toHaveValue("09:00");
    await dialog.locator(".task-workflow [name=step]").first().fill("事前データ収集");
    await dialog.getByRole("button", { name: "変更を保存" }).click();
    await expect(flow).toContainText("事前データ収集");

    // Progress workflow end-to-end through real MCP clients
    const parentId = new URL(page.url()).hash.split("/")[1];
    const devMcp = await connectMcp(page, devAgent.token, "dev-ai");
    const revMcp = await connectMcp(page, reviewer.token, "rev-ai");
    try {
      const claimed = await devMcp.callTool({ name: "claim_task", arguments: { task_id: parentId } });
      expect(claimed.isError).toBeFalsy();

      const afterClaim = (
        await devMcp.callTool({ name: "list_tasks", arguments: { parent_id: parentId } })
      ).structuredContent as { tasks: Array<{ id: string; title: string; flowStep?: number }> };
      const step0 = afterClaim.tasks.find((item) => item.flowStep === 0)!;
      expect(step0.title).toBe("事前データ収集");
      await devMcp.callTool({ name: "claim_task", arguments: { task_id: step0.id } });
      await devMcp.callTool({
        name: "complete_task",
        arguments: { task_id: step0.id, version: 1, summary: "事前データを集計しました。" },
      });

      const afterStep0 = (
        await revMcp.callTool({ name: "list_tasks", arguments: { parent_id: parentId } })
      ).structuredContent as { tasks: Array<{ id: string; title: string; flowStep?: number; assignedAgentId?: string }> };
      const step1 = afterStep0.tasks.find((item) => item.flowStep === 1)!;
      expect(step1.title).toBe("コードレビュー");
      expect(step1.assignedAgentId).toBe(reviewer.id);
      await revMcp.callTool({ name: "claim_task", arguments: { task_id: step1.id } });
      await revMcp.callTool({
        name: "complete_task",
        arguments: { task_id: step1.id, version: 1, summary: "レビューで問題なしを確認しました。" },
      });

      const afterStep1 = (
        await devMcp.callTool({ name: "list_tasks", arguments: { parent_id: parentId } })
      ).structuredContent as { tasks: Array<{ id: string; title: string; flowStep?: number; stepStartAt?: string | null }> };
      const step2 = afterStep1.tasks.find((item) => item.flowStep === 2)!;
      expect(step2.title).toBe("翌朝リリース共有");
      expect(step2.stepStartAt).toBeTruthy();

      // Step 2 has next-day 09:00 JST stepStartAt so early claim is rejected
      const earlyClaim = await devMcp.callTool({ name: "claim_task", arguments: { task_id: step2.id } });
      expect(earlyClaim.isError).toBe(true);
    } finally {
      await devMcp.close();
      await revMcp.close();
    }

    // Measure CLS on fresh detail load showing live workflow progress + waiting step
    await installClsObserver(page);
    let releaseDetail!: () => void;
    const holdDetail = new Promise<void>((resolve) => {
      releaseDetail = resolve;
    });
    await page.route(
      `**/api/tasks/${parentId}`,
      async (route) => {
        await holdDetail;
        await route.continue();
      },
      { times: 1 },
    );
    await page.goto(`/app?wf-detail-cls=1#tasks/${parentId}`);
    await expect(detail.locator("#w-title")).toBeVisible();
    await page.waitForTimeout(200);
    const clsSince = await page.evaluate(() => performance.now());
    releaseDetail();

    await expect(flow.locator(".detail-workflow-progress")).toHaveText("2/3工程");
    await expect(flow.locator("a")).toHaveCount(3);
    await expect(flow.locator(".stop-wait")).toHaveText("開始時刻待ち");
    await expect(detail.locator(".task-links")).toHaveCount(0);
    const cls = await measureClsSince(page, clsSince);
    expect(cls).toBeLessThan(0.001);

    await readable(flow.locator("h2"));
    await readable(flow.locator("a").first());
    await readable(flow.locator(".stop-wait"));
    await capture(page, "detail-workflow-desktop-1280");
    expect(errors).toEqual([]);
  });

  test("スマホ 390px (ライト・ダーク): #page-create の下書き保持・単発ワークフロー登録・ダーク詳細の可読性とCLSゼロを検証する", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.setViewportSize({ width: 390, height: 844 });
    await seedDisplay(page, { theme: "light" });
    const { agent: devAgent } = await setup(page, "oneoff-wf-mobile");
    const reviewer = await registerAgent(page, "検証AI");

    await page.goto("/app#create");
    const create = page.locator("#page-create");
    await expect(create).toBeVisible();
    await create.getByLabel("タイトル", { exact: true }).fill("夜間デプロイ手順");
    await create.getByLabel("作業内容").fill("ステージング検証のあと、翌朝 09:00 に公開確認を行います。");
    await chooseOption(create.locator("[name=assignedAgentId]"), devAgent.id);

    const wfSection = create.locator(".task-workflow");
    await wfSection.locator("summary").click();
    const addStep = wfSection.getByRole("button", { name: "＋ 子タスクを追加" });
    const stepInputs = wfSection.locator("[name=step]");
    await addStep.click();
    await stepInputs.last().fill("ステージング反映確認");
    await addStep.click();
    await stepInputs.last().fill("翌朝ステータス報告");
    await chooseOption(wfSection.getByRole("combobox", { name: "子タスク 2の担当" }), reviewer.id);
    await chooseOption(wfSection.getByRole("combobox", { name: "子タスク 2の開始日" }), "1");
    await wfSection.getByLabel("子タスク 2の開始時刻").fill("09:00");

    // Draft persists when leaving #create and coming back
    await page.getByRole("link", { name: "タスク一覧", exact: true }).click();
    await expect(page.locator("#page-tasks")).toBeVisible();
    await page.getByRole("link", { name: "タスクを追加" }).click();
    await expect(create).toBeVisible();
    await expect(stepInputs).toHaveCount(2);
    await expect(stepInputs.nth(0)).toHaveValue("ステージング反映確認");
    await expect(stepInputs.nth(1)).toHaveValue("翌朝ステータス報告");
    await expect(wfSection.locator("[name=stepAgent]").nth(1)).toHaveValue(reviewer.id);
    await expect(wfSection.locator("[name=stepDay]").nth(1)).toHaveValue("1");
    await expect(wfSection.getByLabel("子タスク 2の開始時刻")).toHaveValue("09:00");

    expect(await create.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await create.getByRole("button", { name: "依頼を登録" }).scrollIntoViewIfNeeded();
    await readable(wfSection.locator("summary"));
    await readable(stepInputs.first());
    await capture(page, "composer-mobile-390");

    await create.getByRole("button", { name: "依頼を登録" }).click();
    const detail = page.locator("#w02");
    await expect(detail.getByRole("heading", { name: "夜間デプロイ手順" })).toBeVisible();
    const parentId = new URL(page.url()).hash.split("/")[1];

    // Advance parent and step 0 via MCP so step 1 is waiting for next-day 09:00 JST
    const devMcp = await connectMcp(page, devAgent.token, "mobile-dev-ai");
    try {
      await devMcp.callTool({ name: "claim_task", arguments: { task_id: parentId } });
      const children = (
        await devMcp.callTool({ name: "list_tasks", arguments: { parent_id: parentId } })
      ).structuredContent as { tasks: Array<{ id: string; flowStep?: number }> };
      const step0 = children.tasks.find((item) => item.flowStep === 0)!;
      await devMcp.callTool({ name: "claim_task", arguments: { task_id: step0.id } });
      await devMcp.callTool({
        name: "complete_task",
        arguments: { task_id: step0.id, version: 1, summary: "ステージング反映を確認しました。" },
      });
    } finally {
      await devMcp.close();
    }

    // Verify mobile dark mode detail rendering, WCAG contrast, zero overflow, and CLS < 0.001
    await setDarkMode(page);
    await installClsObserver(page);
    let releaseDark!: () => void;
    const holdDark = new Promise<void>((resolve) => {
      releaseDark = resolve;
    });
    await page.route(
      `**/api/tasks/${parentId}`,
      async (route) => {
        await holdDark;
        await route.continue();
      },
      { times: 1 },
    );
    await page.goto(`/app?wf-mobile-dark=1#tasks/${parentId}`);
    await expect(detail.locator("#w-title")).toBeVisible();
    await page.waitForTimeout(200);
    const clsSince = await page.evaluate(() => performance.now());
    releaseDark();

    const flow = detail.locator(".detail-workflow");
    await expect(flow.locator(".detail-workflow-progress")).toHaveText("1/2工程");
    await expect(flow.locator(".stop-wait")).toHaveText("開始時刻待ち");
    await expect(flow).toContainText("担当 · 検証AI");
    const cls = await measureClsSince(page, clsSince);
    expect(cls).toBeLessThan(0.001);
    expect(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    await flow.scrollIntoViewIfNeeded();
    await readable(flow.locator("h2"));
    await readable(flow.locator("a").first());
    await readable(flow.locator(".stop-wait"));
    await capture(page, "detail-workflow-mobile-dark-390");
    expect(errors).toEqual([]);
  });
});
