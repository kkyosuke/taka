import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.223" }, reducedMotion: "reduce" });

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { release, wait };
}

for (const width of [320, 390, 1280]) {
  test("確認した0件だけにねぎらいのカードを表示する：" + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await login(page, "todo-empty-" + width + "@example.test");
    const cards = page.locator("#cards");
    const empty = cards.getByRole("article", { name: "おつかれさま。" });
    const banner = page.locator("#page-todo > .hero");
    const expectSeparated = async () => {
      await expect(banner).toBeVisible();
      await expect(empty).toBeVisible();
      const top = (await empty.boundingBox())!.y;
      const { y, height } = (await banner.boundingBox())!;
      expect(top - (y + height)).toBeGreaterThanOrEqual(12);
      if (width <= 800) {
        expect(top - (y + height)).toBeCloseTo(12, 0);
      } else {
        await expect(page.getByRole("group", { name: "返信状況" })).toBeVisible();
        await expect(empty).toHaveCSS("margin-block-start", "0px");
      }
    };
    await expect(empty.getByRole("link", { name: "AI エージェントを登録する" })).toBeVisible();
    await expectSeparated();
    const agent = await registerAgent(page, "確認担当");
    const delay = gate();
    await page.route("**/api/tasks/board", async (route) => {
      await delay.wait;
      await route.continue();
    }, { times: 1 });
    await page.goto("/?todo-empty=1#todo");
    try {
      await expect(cards.locator(".todo-skeleton").first()).toBeVisible();
      await expect(empty).toHaveCount(0);
      const nav = page.getByRole("navigation", { name: "メイン" });
      const before = await nav.boundingBox();
      delay.release();
      await expect(empty).toBeVisible();
      await expectSeparated();
      await expect(empty).toContainText("いま返信が必要なタスクはありません。");
      expect(await nav.boundingBox()).toEqual(before);
      expect(await empty.evaluate((element) => element.scrollWidth === element.clientWidth)).toBe(true);
      await expect(empty.getByRole("link", { name: "タスク一覧を見る" })).toBeVisible();
      await expect(page.locator("#todo-empty-status")).toHaveText("いま返信が必要なタスクはありません。");
    } finally {
      delay.release();
    }

    await page.route("**/api/tasks/board", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator("#load-state")).toContainText("タスクを更新できませんでした");
    await expect(empty).toHaveCount(0);
    await page.locator("#load-state").getByRole("button", { name: "再読み込み" }).click();
    await expect(empty).toBeVisible();
    await expect(page.locator("#load-state")).toBeHidden();

    const origin = new URL(page.url()).origin;
    const quiet = await page.request.patch("/api/tasks/notifications", {
      headers: { origin }, data: { topic: "question", enabled: false },
    });
    expect(quiet.ok()).toBe(true);
    const api = agentClient(page, agent.token);
    const { id } = await api("", { title: "最後の確認" }, 201);
    await api("/" + id + "/claim", {});
    await api("/" + id + "/questions", { version: 1, message: "一件だけ確認をお願いします。" });
    await page.reload();
    const reply = cards.getByRole("textbox");
    await expect(reply).toBeVisible();
    await expect(empty).toHaveCount(0);
    if (width === 320) {
      await cards.getByRole("button", { name: "スキップ" }).click();
      await expect(cards.getByText("返信待ちに残っています。")).toBeVisible();
      await expect(empty).toHaveCount(0);
      await cards.getByRole("button", { name: "もう一度表示" }).click();
    }

    await page.route("**/api/tasks/board", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator("#load-state")).toContainText("タスクを更新できませんでした");
    await expect(reply).toBeVisible();
    await expect(empty).toHaveCount(0);
    await page.locator("#load-state").getByRole("button", { name: "再読み込み" }).click();
    await expect(page.locator("#load-state")).toBeHidden();

    await reply.fill("確認しました。");
    const pending = gate();
    await page.route("**/api/tasks/*/replies", async (route) => {
      await pending.wait;
      await route.continue();
    }, { times: 1 });
    try {
      await cards.locator('button[type="submit"]').click();
      await expect(cards.locator('button[type="submit"]')).toBeDisabled();
      await expect(empty).toHaveCount(0);
      pending.release();
      await expectSeparated();
      await expect(cards.locator(".todo-skeleton")).toHaveCount(0);
    } finally {
      pending.release();
    }
  });
}
