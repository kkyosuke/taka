import { fetchUnconditional } from "./workflow";
import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.222" } });

test("Todoでは直接依存する未終了の後続だけを数え、開閉や詳細移動で下書きが残る", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 860 });
  await login(page, "todo-downstreams@example.test");
  const agent = await registerAgent(page, "後続を確認するAI");
  const api = agentClient(page, agent.token);
  const before = await api("", { title: "公開前の確認" }, 201);
  await api("/" + before.id + "/claim", { assignedOnly: false });
  await api("/" + before.id + "/questions", { version: 1, message: "この内容で公開しますか？" });

  const next = await api("", { title: "公開する", dependencyIds: [before.id] }, 201);
  const caution = await api("", { title: "更新案内 <img src=x>", dependencyIds: [before.id] }, 201);
  await api("", { title: "間接のみの後続", dependencyIds: [next.id] }, 201);
  await api("", { title: "親子のみのタスク", parentId: before.id }, 201);
  const cancelled = await api("", { title: "中止した後続", dependencyIds: [before.id] }, 201);
  const cancel = (id: string) => page.request.post("/api/tasks/" + id + "/cancel", {
    headers: { origin: new URL(page.url()).origin }, data: { version: 0 },
  });
  expect((await cancel(cancelled.id)).status()).toBe(200);

  const done = await api("", { title: "以前完了した後続" }, 201);
  // Exercise historical completed edges; a fresh task cannot be completed
  // while its current prerequisite is waiting for a decision.
  await page.route("**/api/tasks/board", async (route) => {
    const response = await fetchUnconditional(route);
    const snapshot = await response.json();
    await route.fulfill({
      response,
      json: {
        ...snapshot,
        tasks: snapshot.tasks.map((row: { id: string }) => row.id === done.id
          ? { ...row, status: "completed", dependencyIds: [before.id] }
          : row.id === caution.id
            ? { ...row, dependencyIds: [before.id, before.id] }
            : row),
      },
    });
  });

  await page.reload();
  const card = page.locator("#cards .card");
  const summary = card.locator(".todo-downstream summary");
  const downstream = card.locator(".todo-downstream");
  const draft = card.getByRole("textbox");
  const decision = card.getByRole("radio", { name: "修正依頼" });
  await expect(summary).toHaveText("後続タスク 2件");
  await expect(downstream.getByRole("link")).toHaveCount(0);
  expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await draft.fill("まだ送信しない下書き");
  await decision.check();
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(downstream.getByRole("link")).toHaveCount(2);
  await expect(downstream.getByRole("link", { name: "更新案内 <img src=x>" })).toBeVisible();
  await expect(downstream.locator("img")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await downstream.getByRole("link", { name: "公開する" }).click();
  const detail = page.locator("#w02");
  await expect(detail.getByRole("heading", { name: "公開する", exact: true })).toBeVisible();
  await detail.getByRole("button", { name: "Todoに戻る" }).click();
  await expect(downstream.getByRole("link", { name: "公開する" })).toBeFocused();
  await expect(downstream.getByRole("link")).toHaveCount(2);
  await expect(draft).toHaveValue("まだ送信しない下書き");
  await expect(decision).toBeChecked();

  await page.setViewportSize({ width: 1280, height: 900 });
  const sync = () => page.evaluate(() =>
    (window as unknown as { takaBoard: { sync: (force: boolean) => Promise<boolean> } }).takaBoard.sync(true),
  );
  const survivingLink = downstream.getByRole("link", { name: "公開する" });
  await survivingLink.focus();
  expect((await cancel(caution.id)).status()).toBe(200);
  await sync();
  await expect(summary).toHaveText("後続タスク 1件");
  await expect(survivingLink).toBeFocused();
  await expect(draft).toHaveValue("まだ送信しない下書き");
  await expect(decision).toBeChecked();
  expect((await cancel(next.id)).status()).toBe(200);
  await sync();
  await expect(summary).toHaveCount(0);
  await expect(draft).toHaveValue("まだ送信しない下書き");
  expect((await api("/" + before.id)).version).toBe(2);
});
