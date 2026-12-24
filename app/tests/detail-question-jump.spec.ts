import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.238" }, hasTouch: true });

test("現在の未返信の質問にだけ移動し、入力・下書きと閲覧位置の履歴を変えない", async ({ page }) => {
  await login(page, "detail-question-jump@example.test");
  // These synthetic history events must not enqueue messages for the shared notification E2E.
  const preference = await page.request.patch("/api/tasks/notifications", {
    headers: { origin: new URL(page.url()).origin },
    data: { topic: "question", enabled: false },
  });
  expect(preference.ok()).toBe(true);
  const agent = await registerAgent(page, "質問の移動確認");
  const api = agentClient(page, agent.token);
  const { id } = await api("", {
    title: "長い履歴から現在の確認へ",
    description: "タスクの前提と作業内容です。\n".repeat(70),
  }, 201);
  const path = "/" + id;
  const url = "/app#tasks" + path;
  const detail = page.locator("#w02");
  const jump = detail.getByRole("button", { name: "質問・返信へ" });
  await page.goto(url);
  await page.reload();
  await expect(detail.getByText("報告履歴")).toBeVisible();
  await expect(jump).toHaveCount(0);

  let current = await api(path + "/claim", { assignedOnly: false });
  current = await api(path + "/questions", { version: current.version, message: "前回の質問です。" });
  const response = await page.request.post("/api/tasks" + path + "/replies", {
    headers: { origin: new URL(page.url()).origin },
    data: { version: current.version, questionId: current.latestEventId, message: "前回は確認済みです。" },
  });
  expect(response.ok()).toBe(true);
  current = await response.json();
  current = await api(path + "/resume", { version: current.version, message: "再開しました。" });
  for (let index = 0; index < 5; index++) {
    current = await api(path + "/progress", {
      version: current.version,
      message: ("作業の進捗と補足事項です。" + index + "\n").repeat(12),
    });
  }
  current = await api(path + "/questions", {
    version: current.version,
    report: { summary: "最新の構造化された質問です。", checks: ["最新の項目だけ確認してください。"] },
  });
  await page.reload();
  const heading = detail.getByRole("heading", { level: 2, name: "確認のお願い" });
  const editor = detail.getByRole("textbox");
  await expect(jump).toBeVisible();
  await expect(heading).toHaveCount(1);
  await expect(heading.locator("..")).toContainText("最新の構造化された質問です。");
  await expect(detail).toContainText("前回の質問です。");

  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => scrollTo(0, 0));
    await expect(jump).toBeInViewport();
    const before = await page.evaluate(() => ({ hash: location.hash, history: history.length, scrollY }));
    if (width < 800) {
      await jump.tap();
    } else {
      await jump.focus();
      await page.keyboard.press("Enter");
    }
    await expect(heading).toBeFocused();
    await expect(editor).not.toBeFocused();
    await expect.poll(() => page.evaluate(() => {
      const target = document.getElementById("detail-current-question");
      const header = document.querySelector("body > header") || document.querySelector("header");
      if (!target || !header) return false;
      const rect = target.getBoundingClientRect();
      return rect.top >= header.getBoundingClientRect().bottom && rect.bottom <= innerHeight;
    })).toBe(true);
    expect(await page.evaluate(() => ({ hash: location.hash, history: history.length, scrollY }))).toMatchObject({ hash: before.hash, history: before.history });
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(before.scrollY);
  }

  const revision = detail.getByRole("radio", { name: "修正依頼" });
  await revision.check();
  await editor.fill("送る前の下書きです。");
  await page.evaluate(() => scrollTo(0, 0));
  await jump.click();
  await expect(revision).toBeChecked();
  await expect(editor).toHaveValue("送る前の下書きです。");
  expect((await api(path)).version).toBe(current.version);

  await detail.getByRole("button", { name: /に戻る$/ }).click();
  await expect(detail).toBeHidden();
  await page.goto(url);
  await expect(editor).toHaveValue("送る前の下書きです。");
  await expect(revision).toBeChecked();
  await detail.getByRole("button", { name: "返信", exact: true }).click();
  await expect(jump).toHaveCount(0);
  await expect(heading).toHaveCount(0);
  await expect(detail).toContainText("最新の構造化された質問です。");
  expect((await api(path)).events.at(-1)).toMatchObject({ reviewDecision: "request_changes", body: "送る前の下書きです。" });
});
