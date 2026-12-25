import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.224" } });

test("現在の確認と短いリンクを先に表示し、前回の確認と実際の進捗だけを経緯に残す", async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 860 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page, "todo-confirmation-first@example.test");
  const agent = await registerAgent(page, "確認担当");
  const api = agentClient(page, agent.token);
  const task = await api("", { title: "資料を公開する", description: "元の作業内容" }, 201);
  const path = "/" + task.id;
  await api(path + "/claim", { assignedOnly: false });
  await api(path + "/questions", { version: 1, message: "前回は見出しを確認してください。" });
  await page.reload();

  const card = page.locator("#cards .card");
  const ask = card.locator(".question");
  const contextPanel = card.locator(".todo-context");
  const contextToggle = contextPanel.locator("summary");
  const reply = card.getByRole("textbox");
  const send = card.locator("form button[type=submit]");
  await expect(ask).toContainText("前回は見出しを確認してください。");
  await expect(contextToggle).toHaveText("作業内容・経緯");
  await expect(contextPanel.locator(".todo-context-content")).toBeHidden();
  await expect(contextPanel.locator("[data-todo-previous-question]")).toHaveCount(0);
  await card.getByRole("radio", { name: "修正依頼" }).check();
  await reply.fill("見出しを短くしてください。");
  await send.click();
  await expect(ask).toHaveCount(0);

  await api(path + "/resume", { version: 3, message: "対応します。" });
  await api(path + "/progress", { version: 4, message: "実際の変更：見出しだけ短くしました。" });
  const pr = "https://github.com/example/repo/pull/66?note=" + "long".repeat(20);
  const named = "https://example.com/review";
  const third = "https://example.org/appendix";
  const cluster = "👨‍👩‍👧‍👦";
  const current = ["修正後の見出しを確認してください。" + cluster.repeat(130),
    "[検証資料](" + named + ")", pr, third, "[実行](javascript:alert(1))", "最後まで元の文です。"].join("\n");
  await api(path + "/questions", { version: 5, message: current });
  await page.reload();

  const excerpt = card.locator(".todo-question-excerpt");
  const primary = card.locator(".todo-question-links");
  const toggle = card.getByRole("button", { name: /全文を表示/ });
  await expect(excerpt).toContainText("修正後の見出しを確認してください。");
  await expect(toggle).toHaveText("全文を表示（ほか1リンク）");
  expect(await excerpt.evaluate((el) => {
    const text = el.textContent!;
    return { length: Array.from(new Intl.Segmenter().segment(text)).length,
      partial: text.slice(0, -1).endsWith("\u200d") };
  })).toEqual({ length: 121, partial: false });
  await expect(primary.getByRole("link")).toHaveCount(2);
  const pull = primary.getByRole("link", { name: "GitHub PR #66" });
  await expect(pull).toHaveAttribute("href", pr);
  await expect(pull).toHaveText("repo #66");
  await expect(pull.locator("svg")).toBeVisible();
  const reference = primary.getByRole("link", { name: "検証資料" });
  await expect(reference).toHaveAttribute("href", named);
  await expect(reference).toHaveAttribute("target", "_blank");
  await expect(reference).toHaveAttribute("rel", "noopener noreferrer");
  await context.route(named, (route) => route.fulfill({ body: "<title>検証資料</title>" }));
  await reference.focus();
  const opened = page.waitForEvent("popup");
  await page.keyboard.press("Enter");
  const popup = await opened;
  await expect(popup).toHaveURL(named);
  await popup.close();
  await expect(primary).toBeVisible();
  await expect(card.getByRole("link", { name: "実行" })).toHaveCount(0);

  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    await expect(contextToggle).toHaveText("前回の確認・経緯");
    const choices = card.getByRole("group", { name: "確認結果" }).locator("label");
    await expect(choices).toHaveText(["修正依頼", "通常返信", "承認"]);
    // A responsive rerender may replace the labels between frames.
    await expect(async () => {
      const styles = await choices.evaluateAll((labels) => labels.map((label) => ({
        width: label.getBoundingClientRect().width,
        color: getComputedStyle(label).backgroundColor,
        marker: getComputedStyle(label.querySelector("input")!).opacity,
      })));
      expect(Math.max(...styles.map((choice) => choice.width)) - Math.min(...styles.map((choice) => choice.width))).toBeLessThan(1);
      expect(new Set(styles.map((choice) => choice.color)).size).toBe(3);
      expect(styles.every((choice) => choice.marker === "0")).toBe(true);
    }).toPass({timeout:4000});
    expect(await card.evaluate((el) => {
      const following = Node.DOCUMENT_POSITION_FOLLOWING;
      return Boolean(
        (el.querySelector(".question")!.compareDocumentPosition(el.querySelector("form")!) & following)
        && (el.querySelector("form")!.compareDocumentPosition(el.querySelector(".todo-context")!) & following),
      );
    })).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }
  await expect(contextPanel.locator(".todo-context-content")).toBeHidden();
  await contextToggle.focus();
  await page.keyboard.press("Enter");
  await expect(contextPanel).toContainText("前回は見出しを確認してください。");
  await expect(contextPanel).toContainText("見出しを短くしてください。");
  await expect(contextPanel).toContainText("実際の変更：見出しだけ短くしました。");
  await expect(contextPanel.locator(".review-badge")).toHaveText("修正依頼");
  await expect(card.getByRole("radio", { name: "通常返信" })).toBeChecked();
  await expect(reply).toHaveValue("");
  await expect(send).toBeDisabled();
  await reply.fill("下書きを維持");
  await contextToggle.focus();
  await page.evaluate(() =>
    (window as unknown as { takaBoard: { sync: (force: boolean) => Promise<boolean> } }).takaBoard.sync(true),
  );
  await expect(contextToggle).toBeFocused();
  await expect(contextPanel).toHaveAttribute("open", "");
  await expect(reply).toHaveValue("下書きを維持");

  await toggle.click();
  const full = card.locator("[data-todo-question]");
  await expect(full).toContainText("最後まで元の文です。");
  await expect(full.getByRole("link", { name: pr })).toHaveAttribute("href", pr);
  await expect(full.getByRole("link", { name: third })).toHaveAttribute("href", third);
  const unsent = await api(path);
  expect(unsent.events.at(-1).body).toBe(current);
  expect(unsent.version).toBe(6);
  await card.getByRole("radio", { name: "承認" }).check();
  await send.click();
  await expect(card.locator("form")).toHaveCount(0);
  expect((await api(path)).events.at(-1)).toMatchObject({ kind: "reply", reviewDecision: "approve", body: "下書きを維持" });
});
