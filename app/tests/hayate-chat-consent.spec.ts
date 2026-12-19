import { test, expect, type Page } from "@playwright/test";
import { authenticate, confirmPolicies, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.167" } });
const permission = "ハヤテの自由質問にGeminiを使うことを許可する";
const evidence = process.env.TAKA_HAYATE_CONSENT_SCREENSHOTS;

async function enableMockProvider(page: Page) {
  await page.route("**/api/tasks/board", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), hayateUsesGemini: true } });
  });
  const asks: { boardId: string; question: string }[] = [];
  await page.route("**/api/tasks/ask", async route => {
    asks.push(route.request().postDataJSON());
    await route.fulfill({ json: { answer: "検証用の回答です。" } });
  });
  return asks;
}

async function openChat(page: Page) {
  await page.waitForFunction(() => (window as Window & { takaBoard?: { boardId: () => string } }).takaBoard?.boardId());
  await page.locator("#ask-hayate").click();
  return page.locator(".hayate-ask");
}

test("登録時の追加規約は任意で、明示したときだけ同じ版の質問を繰り返し確認しない", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await authenticate(page, "signup-hayate-consent@example.test");
  const option = page.getByRole("checkbox", { name: permission });
  await expect(option).not.toBeChecked();
  await expect(page.getByRole("link", { name: /Gemini利用に関する追加規約/ })).toHaveAttribute("href", "/terms/hayate-chat?v=1");
  const terms = await page.request.get("/terms/hayate-chat");
  expect(await terms.text()).toContain("Cloudflare AI Gateway");
  if (evidence) await page.locator(".legal-item").filter({ has: option }).screenshot({ path: evidence + "/signup-390.png" });
  await option.check();
  await confirmPolicies(page);
  const board = await (await page.request.get("/api/tasks/board")).json();
  expect(board.hayateChatConsent).toMatchObject({ enabled: true, version: 1 });
  const asks = await enableMockProvider(page);
  await page.goto("/");
  const chat = await openChat(page);
  const field = chat.getByRole("textbox");
  await field.fill("何から始めるべき？");
  await field.press("Enter");
  await expect(chat.locator(".hayate-answer")).toHaveText("検証用の回答です。");
  await expect(chat.locator("[data-gemini]")).toBeHidden();
  await expect(chat.getByRole("button", { name: "Geminiへの送信をオフにする" })).toBeVisible();
  expect(asks).toEqual([{ boardId: board.boardId, question: "何から始めるべき？" }]);
  if (evidence) await chat.locator(".hayate-chat-choice").screenshot({ path: evidence + "/enabled-390.png" });
});

test("一般同意・別ボード・旧版では共有せず、既存利用者の許可と停止をブラウザ再読込に引き継ぐ", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 820 });
  await login(page, "existing-hayate-consent@example.test");
  const board = await (await page.request.get("/api/tasks/board")).json();
  expect(board.hayateChatConsent).toMatchObject({ enabled: false, version: 1 });
  const origin = new URL(page.url()).origin;
  const headers = { origin };
  const consent = (data: object) => page.request.patch("/api/tasks/ask-consent", { headers, data });
  const initial = await page.request.post("/api/tasks/ask", { headers, data: { boardId: board.boardId, question: "外部送信前の検証" } });
  expect(initial.status()).toBe(403);
  expect(await initial.json()).toMatchObject({ code: "HAYATE_CHAT_CONSENT_REQUIRED" });
  expect((await consent({ boardId: "another-board", enabled: true, version: 1 })).status()).toBe(403);
  expect((await consent({ boardId: board.boardId, enabled: true, version: 0 })).status()).toBe(409);
  const agent = await registerAgent(page, "合成エージェント");
  expect((await page.request.patch("/api/tasks/ask-consent", {
    headers: { authorization: "Bearer " + agent.token },
    data: { boardId: board.boardId, enabled: true, version: 1 },
  })).status()).toBe(403);
  const asks = await enableMockProvider(page);
  await page.goto("/");
  const firstChat = await openChat(page);
  const first = firstChat.getByRole("textbox");
  await first.fill("いま何を優先するとよい？");
  await first.press("Enter");
  await expect(firstChat.locator("[data-gemini]")).toBeVisible();
  expect(asks).toHaveLength(0);
  if (evidence) await firstChat.locator("section").screenshot({ path: evidence + "/first-use-320.png" });
  await firstChat.locator("[data-gemini]").click();
  await expect(firstChat.locator(".hayate-answer")).toHaveText("検証用の回答です。");
  expect(asks).toHaveLength(1);

  await page.reload();
  const chat = await openChat(page);
  const input = chat.getByRole("textbox");
  await input.fill("どう進めるとよい？");
  await input.press("Enter");
  await expect(chat.locator(".hayate-answer")).toHaveText("検証用の回答です。");
  await expect(chat.locator("[data-gemini]")).toBeHidden();
  expect(asks).toHaveLength(2);
  await chat.getByRole("button", { name: "Geminiへの送信をオフにする" }).click();
  await expect(chat.getByText("Geminiへの送信をオフにしました。")).toBeVisible();
  await input.fill("今日の期限");
  await input.press("Enter");
  await expect(chat.locator(".hayate-answer")).toContainText("今日の期限");
  await input.fill("今は何を考えるべき？");
  await input.press("Enter");
  await expect(chat.locator("[data-gemini]")).toBeVisible();
  expect(asks).toHaveLength(2);

  const revoked = await page.request.post("/api/tasks/ask", { headers, data: { boardId: board.boardId, question: "外部送信停止の検証" } });
  expect((await revoked.json()).code).toBe("HAYATE_CHAT_CONSENT_REQUIRED");
});

test("許可を保存中に質問を書き換えたら旧い下書きを自動送信しない", async ({ page }) => {
  await login(page, "changed-hayate-draft@example.test");
  const asks = await enableMockProvider(page);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/ask-consent", async route => { await hold; await route.continue(); });
  await page.goto("/");
  const chat = await openChat(page);
  const input = chat.getByRole("textbox");
  await input.fill("先に何を考えるとよい？");
  await input.press("Enter");
  try {
    await chat.locator("[data-gemini]").click();
    await expect(chat.locator("[data-gemini]")).toBeDisabled();
    await input.fill("新しく書いた質問です。");
    expect(asks).toEqual([]);
  } finally { release(); }
  await expect(chat.getByRole("button", { name: "Geminiへの送信をオフにする" })).toBeVisible();
  await expect(input).toHaveValue("新しく書いた質問です。");
  expect(asks).toEqual([]);
  await input.press("Enter");
  await expect(chat.locator(".hayate-answer")).toHaveText("検証用の回答です。");
  expect(asks.map(a => a.question)).toEqual(["新しく書いた質問です。"]);
});
