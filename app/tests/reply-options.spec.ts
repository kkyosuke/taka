import { expect, test } from "@playwright/test";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.161" } });

test("AIの候補を詳細とTodoで下書きにし、編集後の本文だけを一度送信する", async ({
  page,
}) => {
  await login(page, "reply-options@example.test");
  const agent = await registerAgent(page, "ChatGPT");
  const api = agentClient(page, agent.token);
  const { id } = await api(
    "",
    {
      title: "TAKA MCPの接続説明に確認待ちルールを追加",
      description: "接続時にAIへ渡す案内を更新します。",
    },
    201,
  );
  const path = "/" + id;
  await api(path + "/claim", { assignedOnly: false });
  const replyOptions = [
    "マージしました。",
    "修正をお願いします。",
    "却下しました。",
  ];
  const message =
    "PRの変更内容を確認してください。確認待ちのルールと、返信を受けてから再開する手順を追記しました。";
  await api(path + "/questions", { version: 1, message, replyOptions });
  await page.reload();
  const todo = page.locator("#cards");
  const detail = page.locator("#w02");
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(todo.locator(".reply-options button")).toHaveText(
      replyOptions,
    );
    await expect(todo.locator("textarea")).toBeVisible();
    await expect(todo.locator(".review-decision + .reply-options + textarea")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: test.info().outputPath("todo-" + width + ".png"),
    });
    await todo.locator(".cardtitle").click();
    await expect(detail.locator(".reply-options button")).toHaveText(
      replyOptions,
    );
    await expect(detail.locator(".reply-options")).toBeInViewport();
    await expect(detail.locator(".review-decision + .reply-options + textarea")).toBeVisible();
    expect(await detail.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({
      path: test.info().outputPath("detail-" + width + ".png"),
    });
    if (width !== 1280) await detail.locator(".w-return").click();
  }
  const field = detail.locator("textarea");
  const select = (i: number) =>
    detail.getByRole("button", { name: replyOptions[i] }).click();
  const replies: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith(path + "/replies")) replies.push(r.url());
  });
  const keyboardCandidate = detail.getByRole("button", { name: replyOptions[0] });
  await keyboardCandidate.focus();
  await keyboardCandidate.press("Enter");
  await expect(field).toHaveValue(replyOptions[0]);
  await expect(keyboardCandidate).toBeFocused();
  await expect(field).not.toBeFocused();
  if (process.env.TAKA_REPLY_PREFILL_SCREENSHOTS) {
    await detail.locator("form.reply").screenshot({
      path: process.env.TAKA_REPLY_PREFILL_SCREENSHOTS + "/detail-desktop.png",
      animations: "disabled",
    });
  }
  await select(2);
  await expect(field).toHaveValue(replyOptions[2]);
  expect((await api(path)).version).toBe(2);
  expect(replies).toHaveLength(0);
  const final = "却下しました。内容を再検討してください。";
  await field.fill(final);
  page.once("dialog", (d) => d.dismiss());
  await select(1);
  await expect(field).toHaveValue(final);
  await detail.locator(".w-return").click();
  await expect(todo.locator(".reply-options")).toHaveCount(1);
  await expect(todo.locator("textarea")).toHaveValue(final);
  await page.route("**/api/tasks/*/replies", (route) => route.abort(), {
    times: 1,
  });
  const send = todo.locator('button[type="submit"]');
  await send.click();
  await expect(page.locator(".taka-toast[role=alert]")).toBeVisible();
  await expect(todo.locator("textarea")).toHaveValue(final);
  await send.click();
  await expect(todo.locator(".reply-options")).toHaveCount(0);
  expect(await api(path)).toMatchObject({
    version: 3,
    latestKind: "reply",
    message: final,
    replyOptions: null,
  });
  await api(path + "/resume", { version: 3, message: "再検討します。" });
  await api(path + "/questions", {
    version: 4,
    message: "ご希望を教えてください。",
  });
  await page.reload();
  await expect(todo.locator("textarea")).toHaveValue("");
  await expect(todo.locator(".reply-options")).toHaveCount(0);
  await api(path + "/replies", { version: 5, message: "AIによる返信" }, 403);
});

test("小さい画面でも長文とタグを含む候補をテキストとして選択できる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await login(page, "long-reply-options@example.test");
  const agent = await registerAgent(page, "ChatGPT");
  const api = agentClient(page, agent.token);
  const { id } = await api("", { title: "表示内容の確認" }, 201);
  await api("/" + id + "/claim", { assignedOnly: false });
  const replyOptions = [
    "<b>承認</b>",
    "あ".repeat(80),
    "a".repeat(80),
    "保留します。",
  ];
  await api("/" + id + "/questions", {
    version: 1,
    message: "どの内容で進めますか？",
    replyOptions,
  });
  await page.reload();
  const todo = page.locator("#cards");
  const buttons = todo.locator(".reply-options button");
  await expect(buttons).toHaveText(replyOptions);
  await expect(buttons.locator("b")).toHaveCount(0);
  await buttons.last().click();
  await expect(todo.locator("textarea")).toHaveValue(replyOptions[3]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await expect(todo.locator('button[type="submit"]')).toBeInViewport();
});

test.describe("スマホでは返信候補を選んでも入力欄を開かない", () => {
  test.use({ hasTouch: true, isMobile: true, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.162" } });

  test("Todoと詳細のタップは下書きだけを更新し、入力欄へのタップで編集できる", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await loginByAPI(page.request, "reply-suggestion-focus@example.test");
    const agent = await registerAgent(page, "確認担当");
    const api = agentClient(page, agent.token);
    const { id } = await api("", { title: "お知らせの文案を確認" }, 201);
    const path = "/" + id;
    await api(path + "/claim", { assignedOnly: false });
    const drafts = ["この文案で進めてください。", "見出しを少し短くしてください。"];
    await api(path + "/questions", { version: 1, message: "公開前に文案を確認してください。", replyOptions: drafts });
    const replies: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith(path + "/replies")) replies.push(request.url());
    });
    await page.goto("/app#todo");

    const evidence = process.env.TAKA_REPLY_PREFILL_SCREENSHOTS;
    const check = async (area: string, draft: string, screenshot: string) => {
      const form = page.locator(area + " form.reply");
      const field = form.locator("textarea");
      const candidate = form.getByRole("button", { name: draft, exact: true });
      const focusCount = () => field.getAttribute("data-focus-events");
      await field.evaluate((textarea) => {
        textarea.dataset.focusEvents = "0";
        textarea.addEventListener("focus", () => {
          textarea.dataset.focusEvents = String(Number(textarea.dataset.focusEvents) + 1);
        });
      });
      await candidate.scrollIntoViewIfNeeded();
      const scrollY = await page.evaluate(() => window.scrollY);
      await candidate.tap();
      await expect(field).toHaveValue(draft);
      await expect(field).not.toBeFocused();
      expect(await focusCount()).toBe("0");
      expect(Math.abs(await page.evaluate(() => window.scrollY) - scrollY)).toBeLessThanOrEqual(1);
      await expect(form.getByRole("radio", { name: "修正依頼" })).toBeChecked();
      await expect(form.getByRole("radio", { name: "承認" })).not.toBeChecked();
      expect(replies).toHaveLength(0);
      if (evidence) await form.screenshot({ path: evidence + "/" + screenshot, animations: "disabled" });
      await field.tap();
      await expect(field).toBeFocused();
      expect(await focusCount()).toBe("1");
      await expect(field).toHaveValue(draft);
    };

    await page.locator("#cards .review-decision").getByText("修正依頼", { exact: true }).tap();
    await check("#cards", drafts[0], "todo-320.png");
    await page.setViewportSize({ width: 390, height: 800 });
    await page.locator("#cards .cardtitle").tap();
    await expect(page.locator("#w02 form.reply textarea")).toHaveValue(drafts[0]);
    await check("#w02", drafts[1], "detail-390.png");
    expect((await api(path)).version).toBe(2);
    expect(replies).toHaveLength(0);
  });
});

test("質問の種類に合わせてTodoと詳細を切り替え、明示した判断だけを送る", async ({ page }) => {
  await login(page, "typed-question@example.test");
  const agent = await registerAgent(page, "担当AI");
  const api = agentClient(page, agent.token);
  const { id } = await api("", { title: "案内ページの更新" }, 201);
  const path = "/" + id;
  await api(path + "/claim", { assignedOnly: false });
  let version = 1;
  for (const [questionType, message, answer, labels] of [
    ["choice", "どちらの方針で進めますか？", "写真を使う", []],
    ["text", "見出しを教えてください。", "春のお知らせ", []],
    ["permission", "確認用サイトに公開してよいですか？", "拒否", ["拒否", "許可"]],
    ["review", "成果をご確認ください。", "承認", ["修正依頼", "承認"]],
  ] as const) {
    await api(path + "/questions", {
      version, message, questionType,
      ...(questionType === "choice" && { replyOptions: [answer, "イラストを使う"] }),
      reviewRequired: questionType === "review",
    });
    version++;
    await page.reload();
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      // The phone media-query change re-renders #cards. Let the new form mount
      // before locating it for the assertions and screenshot.
      await page.evaluate(() => new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ));
      for (const scope of ["#cards", "#w02"]) {
        if (scope === "#w02") await page.locator("#cards .cardtitle").first().click();
        const form = page.locator(scope + " form.reply").first();
        await expect(form).toBeVisible();
        await expect(form.locator(".review-decision label")).toHaveText([...labels]);
        await expect(form.locator(".reply-options button")).toHaveCount(questionType === "choice" ? 2 : 0);
        await expect(form.locator("button[type=submit]")).toBeDisabled();
        await form.screenshot({path: test.info().outputPath(questionType + scope.slice(1) + width + ".png")});
        if (scope === "#w02") await page.locator("#w02 .w-return").click();
      }
    }
    const form = page.locator("#cards form.reply").first();
    const submit = form.locator("button[type=submit]");
    if (labels.length) {
      await form.locator("textarea").fill("補足");
      await expect(submit).toBeDisabled();
      await form.locator("textarea").clear();
      await form.getByRole("radio", {name: answer}).check();
    } else if (questionType === "choice") {
      await form.getByRole("button", {name: answer}).click();
    } else await form.locator("textarea").fill(answer);
    expect((await api(path)).version).toBe(version);
    if (questionType === "permission") {
      await page.route("**/api/tasks/*/replies", route => route.abort(), { times: 1 });
      await submit.click();
      await expect(page.locator(".taka-toast[role=alert]")).toBeVisible();
      await expect(form.getByRole("radio", {name: answer})).toBeChecked();
    }
    await submit.click();
    version++;
    await expect.poll(async () => (await api(path)).version).toBe(version);
    expect(await api(path)).toMatchObject({
      message: answer,
      permissionDecision: questionType === "permission" ? "deny" : null,
      reviewDecision: questionType === "review" ? "approve" : null,
    });
    await api(path + "/resume", {version, message: "回答を確認しました。"});
    version++;
  }
});
