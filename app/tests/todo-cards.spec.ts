import { expect, test } from "@playwright/test";
import { capture } from "./workflow";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.217" } });

test("Todoの2列表示でカードの高さと返信位置を揃え、送信エラー後も再送できる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1132, height: 900 });
  await login(page, "todo-cards@example.test");
  const agent = await registerAgent(page, "ChatGPT");
  const api = agentClient(page, agent.token);
  for (const { title, message, replyOptions } of [
    {
      title: "タスク会話の本文リンクを別タブで開く",
      message:
        "外部リンクを別タブで開くようにしました。元の画面が残ることを確認しました。動作をご確認ください。",
      replyOptions: ["確認しました。", "修正をお願いします。"],
    },
    {
      title: "タスク一覧の固定ヘッダー・過去分表示・無限スクロール",
      message:
        "タスク一覧の上部に検索欄を固定しました。完了したタスクは今日の分から表示し、スクロールすると過去の分を追加で読み込みます。スマホでも追加表示したカードから担当を変更できます。表示と操作をご確認ください。",
    },
  ]) {
    const { id } = await api("", { title }, 201);
    await api("/" + id + "/claim", { assignedOnly: false });
    await api("/" + id + "/questions", { version: 1, message, replyOptions });
  }
  await page.reload();
  const cards = page.locator("#cards > .card");
  async function checkRow() {
    await expect(cards).toHaveCount(2);
    const [left, right] = await cards.evaluateAll((nodes) =>
      nodes.map((card) => {
        const rect = (selector: string) =>
          card.querySelector(selector)!.getBoundingClientRect();
        const { top, bottom } = card.getBoundingClientRect();
        return {
          top,
          bottom,
          question: rect(".question").top,
          reply: rect('button[type="submit"]').bottom,
          fits:
            card.scrollWidth <= card.clientWidth &&
            rect(".question").bottom <= rect(".reply").top,
        };
      }),
    );
    expect(left.fits).toBe(true);
    expect(right).toEqual(left);
  }
  await expect(page.locator("#cards .reply-options")).toBeVisible();
  await page
    .locator("#cards")
    .screenshot({ path: test.info().outputPath("todo-row.png") });
  await checkRow();
  await capture(page, "todo-answered-desktop");
  await page.setViewportSize({ width: 801, height: 900 });
  const card = cards.filter({ hasText: "別タブ" });
  const draft = "確認しました。\nありがとうございました。";
  await card.getByRole("textbox").fill(draft);
  await checkRow();
  await page.route("**/api/tasks/*/replies", (route) => route.abort(), {
    times: 1,
  });
  const send = card.getByRole("button", { name: "返信", exact: true });
  await expect(send).toHaveAttribute("title", "返信");
  await expect(send).toHaveText("");
  await expect(send.locator("svg")).toBeVisible();
  await send.click();
  await expect(page.locator(".taka-toast[role=alert]")).toBeVisible();
  await capture(page, "todo-failure");
  await expect(card.getByRole("textbox")).toHaveValue(draft);
  await checkRow();
  await send.click();
  await expect(cards).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("#cards .deck .card")).toHaveCount(1);
  await expect(page.locator("#cards .deck h1")).toContainText("固定ヘッダー");
});
