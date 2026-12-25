import { expect, test } from "@playwright/test";
import { seedDisplay, setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.241" },
});

test("オフライン中の返信と新規依頼を Outbox に保存し、通信復帰時に自動で順次送信・競合エラー表示できる", async ({
  page,
  context,
}) => {
  const { api } = await setup(page, "offline-outbox");
  const { id: qTaskId } = await api("", { title: "地下鉄で返す確認タスク" }, 201);
  await api("/" + qTaskId + "/claim", { assignedOnly: false });
  await api("/" + qTaskId + "/questions", {
    version: 1,
    message: "このスケジュールで進めてよいですか？",
  });

  await seedDisplay(page, { theme: "light" });
  await page.goto("/app#todo");
  await expect(page.locator("#cards .deck h1")).toHaveText("地下鉄で返す確認タスク");

  // Enter offline mode (subway / tunnel).
  await context.setOffline(true);

  const deck = page.locator("#cards .deck");
  await deck.locator("textarea").fill("地下鉄から承認します");
  await deck.locator('button[type="submit"]').click();

  const banner = page.locator(".outbox-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("相棒が 1 件預かりました");
  await expect(banner).toContainText("返信：地下鉄で返す確認タスク");
  await capture(page, "offline-outbox-queued-390");

  // Also queue a new task request while still offline.
  await page.evaluate(() => {
    location.hash = "#create";
  });
  const form = page.locator("#create-editor form");
  await expect(form).toBeVisible();
  await form.locator('input[name="title"]').fill("トンネル内で思いついた改善");
  await form.getByRole("button", { name: "依頼を登録" }).click();

  await expect(banner).toContainText("相棒が 2 件預かりました");

  // Dark mode preview while 2 items are queued offline.
  await page.evaluate(() => {
    const sky = document.getElementById("mobile-sky");
    if (sky) sky.dataset.light = "night";
  });
  await capture(page, "offline-outbox-dark-390");

  // Reconnect -> Outbox automatically flushes both reply and request sequentially.
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(banner).toHaveCount(0);

  // Verify both mutations landed on the server with zero duplicates.
  const updated = await api("/" + qTaskId);
  expect(updated.events.at(-1)).toMatchObject({
    kind: "reply",
    body: "地下鉄から承認します",
  });
  const all = await api("");
  const created = all.tasks.filter(
    (t: { title: string }) => t.title === "トンネル内で思いついた改善",
  );
  expect(created).toHaveLength(1);

  // Stale 409 conflict stays failed in Outbox until cleared.
  await setDarkMode(page);
  await page.evaluate(
    (id) => {
      const ob = (window as unknown as {
        takaOutbox: {
          enqueue: (item: unknown) => void;
          flush: () => Promise<unknown>;
        };
      }).takaOutbox;
      ob.enqueue({
        kind: "reply",
        label: "古い版の返信テスト",
        path: id + "/replies",
        method: "POST",
        payload: { version: 1, questionId: "00000000-0000-0000-0000-000000000000", message: "stale" },
      });
      return ob.flush();
    },
    qTaskId,
  );
  await expect(banner).toHaveAttribute("data-state", "error");
  await expect(banner).toContainText("送信できなかった操作が 1 件あります");
  await banner.locator("[data-outbox-clear]").click();
  await expect(banner).toHaveCount(0);
});
