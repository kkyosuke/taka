import { expect, test, type Locator } from "@playwright/test";
import { capture, setup } from "./workflow";

// Todo text can sit on the card, the question panel, or a nested tag.
async function readable(label: Locator) {
  await expect(label).toBeVisible();
  const ratio = await label.evaluate((el) => {
    function luminance(color: string) {
      const [r, g, b] = color.match(/\d+/g)!.map(Number).map((value) => {
        const v = value / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const text = luminance(getComputedStyle(el).color);
    for (let node: Element | null = el; node; node = node.parentElement) {
      const bg = getComputedStyle(node).backgroundColor;
      if (bg === "rgba(0, 0, 0, 0)") continue;
      const surface = luminance(bg);
      return (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05);
    }
    throw Error("背景色が見つかりません");
  });
  expect.soft(ratio, label.toString()).toBeGreaterThanOrEqual(4.5);
}

test.use({ reducedMotion: "reduce", hasTouch: true, viewport: { width: 390, height: 1040 } });

test("夜のTodoはタグ、全文の開閉、後続タスクと経緯を背景から読み分けられる", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark" })));
  const { api } = await setup(page, "todo-night");
  const project = await page.request.post("/api/tasks/projects", {
    headers: { origin: new URL(page.url()).origin },
    data: { name: "taka", color: "#205bda" },
  });
  expect(project.ok()).toBe(true);
  const { id } = await api("", {
    title: "週末のイベント案内を確認する",
    description: "集合場所と受付時間を案内に追記する。",
    projectId: (await project.json()).id,
  }, 201);
  await api("/" + id + "/claim", {});
  await api("/" + id + "/progress", { version: 1, message: "会場への地図を更新しました。" });
  await api("/" + id + "/questions", {
    version: 2,
    message: [
      "会場への行き方と受付時間を追記しました。集合場所は駅の東口、受付は午前9時からです。案内をこの内容で公開してよいですか？",
      "https://github.com/example/event/pull/12",
      "```jiku",
      '[[overview #event]] "当日の案内"',
      "```",
    ].join("\n"),
    replyOptions: ["公開してください。", "修正をお願いします。"],
  });
  await api("", { title: "イベントの案内を配信する", dependencyIds: [id] }, 201);
  await page.reload();
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  const card = page.locator("#cards .deck .card");
  const toggle = card.getByRole("button", { name: "全文を表示" });
  await readable(card.locator(".project-label"));
  await readable(toggle);
  await readable(card.locator(".todo-question-links a"));
  await readable(card.locator(".todo-context summary"));
  await capture(page, "todo-night");
  await toggle.tap();
  await readable(card.getByRole("button", { name: "閉じる", exact: true }));
  await readable(card.locator("[data-todo-question] a"));
  await readable(card.locator("[data-todo-question] .jiku-fence"));
  await card.locator(".todo-downstream summary").tap();
  await readable(card.locator(".todo-downstream a"));
  await card.locator(".todo-context summary").tap();
  await readable(card.locator(".todo-context strong").first());
  await readable(card.locator("[data-todo-description]"));
  await readable(card.locator("[data-todo-report]").first());
  await readable(card.locator(".reports time").first());
  await card.locator(".todo-context").scrollIntoViewIfNeeded();
  await capture(page, "todo-night-expanded");
});
