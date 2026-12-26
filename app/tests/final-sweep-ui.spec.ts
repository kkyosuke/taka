import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { openHayate } from "./hayate-quick";
import { capture, fetchUnconditional, setup } from "./workflow";

test.use({
  reducedMotion: "reduce",
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.249" },
});

test("朝の報告から未配線の選択ボタンが出ないことをスマホ（ライト/ダーク）・PC で確認する", async ({
  page,
}) => {
  const { ask } = await setup(page, "morning-clean");
  await ask("朝のリリース確認");
  await page.clock.setFixedTime(new Date("2026-12-21T07:30:00+09:00"));
  await page.route("**/api/tasks/board", async (route) => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    data.today = "2026-12-21";
    data.tasks[0].createdAt = "2026-12-19T10:00Z";
    await route.fulfill({ response, json: data });
  });

  async function verifyMorning(
    width: number,
    theme: "light" | "dark",
    shotName: string,
  ) {
    await page.setViewportSize({ width, height: 844 });
    await seedDisplay(page, { theme });
    await page.goto(theme === "dark" ? "/app?dark#todo" : "/app#todo");
    // Open & close Hayate once so hayate.js (and hayateLinks) is loaded in the page,
    // exercising the hayateLinks(items, { pickable: false }) path in morning.js.
    const chat = await openHayate(page, false);
    await chat.press("Escape");
    await expect(chat).toBeHidden();
    await page.evaluate(() => {
      location.hash = "#notices";
    });
    const panel = page.locator("#morning-report");
    await expect(panel).toBeVisible();
    await panel.locator("summary").first().click();
    await expect(panel.locator("a[href^='#tasks/']")).toContainText("朝のリリース確認");
    await expect(panel.locator(".hayate-pick")).toHaveCount(0);
    await expect(panel.locator(".hayate-result")).toHaveCount(0);
    await capture(page, shotName);
  }

  await verifyMorning(390, "light", "morning-report-mobile-light-390");
  await verifyMorning(390, "dark", "morning-report-mobile-dark-390");
  await verifyMorning(1280, "light", "morning-report-pc-1280");

  await page.unrouteAll({ behavior: "wait" });
});

test("構造化報告の details 内リンクは一覧キャッシュ経由で詳細を開いてもクリック可能なリンクとして描画される", async ({
  page,
}) => {
  const { agent, origin } = await setup(page, "detail-rich-details");
  const client = new Client({ name: "detail-rich-test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", origin), {
      requestInit: { headers: { authorization: "Bearer " + agent.token } },
    }),
  );
  let taskId = "";
  try {
    const created = await client.callTool({
      name: "create_task",
      arguments: {
        title: "構造化詳細リンク確認",
        brief: {
          goal: "報告詳細のリンク表示を確認する",
          work: "構造化報告を送信する",
          done: "リンクが押せる状態で表示される",
        },
      },
    });
    const { id } = created.structuredContent as { id: string };
    taskId = id;
    const claimed = await client.callTool({
      name: "claim_task",
      arguments: { task_id: id, assigned_only: false },
    });
    const { version } = claimed.structuredContent as { version: number };
    await client.callTool({
      name: "report_progress",
      arguments: {
        task_id: id,
        version,
        status: "waiting_for_input",
        report: {
          summary: "設定画面の検証が完了しました",
          checks: ["表示崩れがないこと"],
          details: "詳細ログは https://example.org/details-proof を参照してください。",
        },
      },
    });
  } finally {
    await client.close();
  }

  // Visit #tasks first so renderedMessageCache warms on event.body/task.message.
  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "light" });
  await page.goto("/app#tasks");
  await expect(
    page.locator(".task-list-card:visible").filter({ hasText: "構造化詳細リンク確認" }),
  ).toBeVisible();

  await page.goto("/app#tasks/" + taskId);
  const detail = page.locator("#w02");
  await expect(detail.getByText("設定画面の検証が完了しました")).toBeVisible();
  const detailsSummary = detail
    .locator(".structured-report summary", { hasText: "詳しく見る" })
    .first();
  await detailsSummary.click();
  const detailLink = detail
    .locator(".structured-report details a[href='https://example.org/details-proof']")
    .first();
  await expect(detailLink).toBeVisible();
  await expect(detailLink).toHaveAttribute("target", "_blank");
  await capture(page, "detail-structured-report-390");

  await page.setViewportSize({ width: 1280, height: 844 });
  await expect(detailLink).toBeVisible();
  await capture(page, "detail-structured-report-1280");
});

test("非公開の先行タスクで待機中の共有タスクは一覧で「先行タスク待ち」と表示される", async ({
  page,
}) => {
  const { api } = await setup(page, "private-blocker-badge");
  await api("", { title: "共有案件の後続作業" }, 201);
  await page.route("**/api/tasks/board", async (route) => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    data.tasks[0].blockedBy = [];
    data.tasks[0].hasPrivateBlocker = true;
    data.tasks[0].assignedToOwner = true;
    data.tasks[0].assignedToMe = true;
    data.tasks[0].sharedProject = true;
    await route.fulfill({ response, json: data });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "light" });
  await page.goto("/app#tasks");
  const card = page
    .locator(".task-list-card:visible")
    .filter({ hasText: "共有案件の後続作業" })
    .first();
  await expect(card).toBeVisible();
  await expect(card).toContainText("先行タスク待ち");
  await expect(card).not.toContainText("自分のタスク");
  await capture(page, "private-blocker-badge-390");

  await page.setViewportSize({ width: 1280, height: 844 });
  await expect(card).toContainText("先行タスク待ち");
  await capture(page, "private-blocker-badge-1280");

  await page.unrouteAll({ behavior: "wait" });
});
