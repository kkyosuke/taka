import { expect, test } from "@playwright/test";
import { seedDisplay, setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.236" },
});

test("承認・許可・2択の Todo カードを左右スワイプで判断し、Undo 取り消しと確定送信ができる（ライト／ダーク）", async ({
  page,
}) => {
  const { api } = await setup(page, "binary-swipe");
  const createQuestion = async (
    title: string,
    questionType: "review" | "permission" | "choice",
    message: string,
    replyOptions?: string[],
  ) => {
    const { id } = await api("", { title }, 201);
    await api("/" + id + "/claim", { assignedOnly: false });
    await api("/" + id + "/questions", {
      version: 1,
      questionType,
      message,
      ...(replyOptions ? { replyOptions } : {}),
    });
    return id as string;
  };

  const reviewId = await createQuestion("リリースノートの成果確認", "review", "内容をご確認のうえ承認をお願いします。");
  const permId = await createQuestion("本番デプロイの実行許可", "permission", "本番環境へデプロイしてよろしいですか？");
  const choiceId = await createQuestion("通知文面の2択確認", "choice", "どちらの文面で案内しますか？", [
    "簡潔版で案内する",
    "詳細版で案内する",
  ]);

  await seedDisplay(page, { theme: "light" });
  await page.goto("/app");

  const activeDeck = () => page.locator("#cards .deck:not(.outgoing)");
  await expect(activeDeck().locator("h1")).toHaveText("リリースノートの成果確認");
  await expect(activeDeck()).toHaveAttribute("data-binary-swipe", "review");
  await expect(activeDeck().locator(".todo-binary-cue")).toHaveCount(0);
  const skipBox = (await activeDeck().locator(".reply .skip").boundingBox())!;
  const sendBox = (await activeDeck().locator('.reply button[type="submit"]').boundingBox())!;
  expect(skipBox.height).toBeGreaterThanOrEqual(44);
  expect(sendBox.height).toBeGreaterThanOrEqual(44);
  expect(Math.abs(skipBox.y - sendBox.y)).toBeLessThanOrEqual(2);
  await capture(page, "todo-card-clean-light-390");

  // Drag right past threshold -> stamp shows "承認", does NOT trigger tab swipe.
  const card = activeDeck().locator("article.card");
  const box = (await card.boundingBox())!;
  const sx = box.x + box.width * 0.45;
  const sy = box.y + 120;

  await card.dispatchEvent("pointerdown", {
    pointerId: 21,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: sx,
    clientY: sy,
  });
  await page.evaluate(
    ({ x, y }) => {
      document.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 21,
          pointerType: "touch",
          isPrimary: true,
          clientX: x,
          clientY: y,
        }),
      );
    },
    { x: sx + 104, y: sy + 4 },
  );
  await expect(activeDeck()).toHaveAttribute("data-binary-swipe-state", "armed");
  await expect(activeDeck()).toHaveAttribute("data-binary-swipe-side", "right");
  await expect(activeDeck().locator(".todo-swipe-stamp")).toHaveText("承認");
  await expect(page).toHaveURL(/\/app(?:#todo)?$/);
  await capture(page, "todo-binary-swipe-approve-390");

  // Release -> Undo snackbar appears; undo cancels without sending reply.
  const replies: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/replies")) replies.push(req.url());
  });
  await page.evaluate(
    ({ x, y }) => {
      document.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 21,
          pointerType: "touch",
          isPrimary: true,
          clientX: x,
          clientY: y,
        }),
      );
    },
    { x: sx + 104, y: sy + 4 },
  );
  const bar = page.locator(".undo-snackbar");
  await expect(bar).toContainText("「承認」で送信します…");
  expect(replies).toHaveLength(0);
  await bar.getByRole("button", { name: "元に戻す" }).click();
  await expect(bar).toHaveCount(0);
  expect(replies).toHaveLength(0);

  // Swipe right again and commit immediately via close button -> sends reviewDecision=approve.
  await card.dispatchEvent("pointerdown", {
    pointerId: 22,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: sx,
    clientY: sy,
  });
  await page.evaluate(
    ({ x, y }) => {
      document.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 22,
          pointerType: "touch",
          isPrimary: true,
          clientX: x,
          clientY: y,
        }),
      );
      document.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 22,
          pointerType: "touch",
          isPrimary: true,
          clientX: x,
          clientY: y,
        }),
      );
    },
    { x: sx + 108, y: sy },
  );
  await expect(bar).toContainText("「承認」で送信します…");
  await bar.getByRole("button", { name: "閉じる" }).click();
  await expect(page.locator("#cards [data-binary-pending]")).toHaveCount(0);
  await expect(activeDeck().locator("h1")).toHaveText("本番デプロイの実行許可");
  expect((await api("/" + reviewId)).events.at(-1)).toMatchObject({
    kind: "reply",
    reviewDecision: "approve",
  });

  // Dark mode: swipe left on permission card -> shows "拒否" stamp, commits permissionDecision=deny.
  await setDarkMode(page);
  await page.goto("/app?dark#todo");
  await expect(activeDeck().locator("h1")).toHaveText("本番デプロイの実行許可");
  await expect(activeDeck()).toHaveAttribute("data-binary-swipe", "permission");
  await expect(activeDeck().locator(".todo-binary-cue")).toHaveCount(0);
  const darkSkipBg = await activeDeck().locator(".reply .skip").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(darkSkipBg).toBe("rgb(27, 49, 85)");
  await capture(page, "todo-card-clean-dark-390");
  const darkCard = activeDeck().locator("article.card");
  const dbox = (await darkCard.boundingBox())!;
  const dx0 = dbox.x + dbox.width * 0.6;
  const dy0 = dbox.y + 120;

  await darkCard.dispatchEvent("pointerdown", {
    pointerId: 23,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: dx0,
    clientY: dy0,
  });
  await page.evaluate(
    ({ x, y }) => {
      document.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 23,
          pointerType: "touch",
          isPrimary: true,
          clientX: x,
          clientY: y,
        }),
      );
    },
    { x: dx0 - 104, y: dy0 + 2 },
  );
  await expect(activeDeck().locator(".todo-swipe-stamp")).toHaveText("拒否");
  await capture(page, "todo-binary-swipe-deny-dark-390");

  await page.evaluate(
    ({ x, y }) => {
      document.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 23,
          pointerType: "touch",
          isPrimary: true,
          clientX: x,
          clientY: y,
        }),
      );
    },
    { x: dx0 - 104, y: dy0 + 2 },
  );
  await expect(bar).toContainText("「拒否」で送信します…");
  await expect(bar.locator(".undo-snackbar__flight")).toHaveCount(0);
  await bar.getByRole("button", { name: "閉じる" }).click();
  await expect(page.locator("#cards [data-binary-pending]")).toHaveCount(0);
  await expect(activeDeck().locator("h1")).toHaveText("通知文面の2択確認");
  expect((await api("/" + permId)).events.at(-1)).toMatchObject({
    kind: "reply",
    permissionDecision: "deny",
  });

  // 2-choice card: swipe left commits option 2 ("詳細版で案内する").
  await expect(page.locator("#cards .outgoing")).toHaveCount(0);
  await expect(activeDeck()).toHaveAttribute("data-binary-swipe", "choice");
  const choiceCard = activeDeck().locator("article.card");
  const cbox = (await choiceCard.boundingBox())!;
  const cx0 = cbox.x + cbox.width * 0.6;
  const cy0 = cbox.y + 120;
  await choiceCard.dispatchEvent("pointerdown", {
    pointerId: 24,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: cx0,
    clientY: cy0,
  });
  await page.evaluate(
    ({ x, y }) => {
      document.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 24,
          pointerType: "touch",
          isPrimary: true,
          clientX: x,
          clientY: y,
        }),
      );
      document.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 24,
          pointerType: "touch",
          isPrimary: true,
          clientX: x,
          clientY: y,
        }),
      );
    },
    { x: cx0 - 104, y: cy0 },
  );
  await expect(bar).toContainText("「詳細版で案内する」で送信します…");
  await bar.getByRole("button", { name: "閉じる" }).click();
  await expect(page.locator("#cards [data-binary-pending]")).toHaveCount(0);
  await expect(page.locator("#todo-greeting-count")).toContainText("0");
  expect((await api("/" + choiceId)).events.at(-1)).toMatchObject({
    kind: "reply",
    body: "詳細版で案内する",
  });
});
