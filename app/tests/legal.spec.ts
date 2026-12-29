import { test, expect, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { authenticate, loginByAPI, registerAgent, confirmPolicies } from "./task-client";
import { capture } from "./workflow";

async function headerGeometry(page: Page, selector: string) {
  return page.locator(selector).evaluate((header) => {
    const images = header.querySelectorAll("img");
    const box = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    return { height: box(header).height, icon: box(images[0]), wordmark: box(images[1]) };
  });
}

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.97" } });
test("利用規約第8版・プライバシーポリシー第9版・特定商取引法に基づく表記をログイン不要で公開し、過去版も閲覧できる", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/terms");
  await expect(page.locator(".edition")).toContainText("第8版");
  await expect(page.getByText(/7か月目から通常料金で自動更新.*割引終了の30日前/)).toBeVisible();
  await expect(page.getByText(/必要な同意手続きを経て、適用日以降/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /有料プランと利用料金/ })).toBeVisible();
  await expect(page.getByText(/通常価格 Standard：月額500円（税込）、Pro：月額2,000円（税込）、Apex：月額6,000円（税込）/)).toBeVisible();
  await expect(page.getByText(/30%OFFの特別割引（Standard：月額350円（税込）、Pro：月額1,400円（税込）、Apex：月額4,200円（税込））/)).toBeVisible();
  await expect(page.getByText(/ログイン後の「プラン・お支払い」画面から手続きできます/)).toBeVisible();
  await expect(page.getByText(/同画面の「カードを変更」（Stripe Customer Portal）/)).toBeVisible();
  await expect(page.getByText(/返金には原則として応じられません/)).toBeVisible();
  await expect(page.getByText(/契約期間途中の解約・未利用期間・更新後の解約手続き・プランの誤選択・退会に伴う返金/)).toBeVisible();
  await expect(page.getByText(/Stripe Checkout/)).toBeVisible();
  await expect(page.getByText(/退会処理にあわせて定期課金を終了/)).toBeVisible();
  await expect(page.getByRole("link", { name: "特定商取引法に基づく表記" })).toHaveAttribute("href", "/tokushoho");
  await page.getByRole("heading", { name: /有料プランと利用料金/ }).evaluate(
    (el) => el.scrollIntoView({ block: "start", behavior: "instant" }),
  );
  await capture(page, "terms-v8-1280");

  await page.setViewportSize({ width: 390, height: 900 });
  const termsBillingHeading = page.getByRole("heading", { name: /有料プランと利用料金/ });
  await termsBillingHeading.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
  await expect(termsBillingHeading).toBeInViewport();
  await capture(page, "terms-v8-390");

  await page.goto("/terms?v=7");
  await expect(page.locator(".edition")).toContainText("第7版");
  await expect(page.getByText(/過去の版を表示中/)).toBeVisible();
  await expect(page.getByText(/通常価格 Pro：月額600円（税込）、Premium：月額2,000円（税込）、Apex：月額6,000円（税込）/)).toBeVisible();

  await page.goto("/terms?v=6");
  await expect(page.locator(".edition")).toContainText("第6版");
  await expect(page.getByText(/30%OFFの特別割引（継続適用により/)).toBeVisible();

  await page.goto("/terms?v=5");
  await expect(page.locator(".edition")).toContainText("第5版");
  await expect(page.getByText(/50%OFFの特別割引.*Apex：月額1,000円/)).toBeVisible();

  await page.goto("/terms?v=4");
  await expect(page.locator(".edition")).toContainText("第4版");
  await expect(page.getByText(/過去の版を表示中/)).toBeVisible();
  await expect(page.getByText(/通常価格 Pro：月額600円（税込）、Premium：月額1,000円（税込）/)).toBeVisible();
  await expect(page.getByText(/Apex：月額2,000円/)).toHaveCount(0);

  await page.goto("/terms?v=3");
  await expect(page.locator(".edition")).toContainText("第3版");
  await expect(page.getByText(/過去の版を表示中/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /有料プランと利用料金/ })).toBeVisible();
  await expect(page.getByText(/50%OFFの特別割引/)).toHaveCount(0);

  await page.goto("/terms?v=2");
  await expect(page.getByText(/過去の版を表示中/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /「ハヤテに聞く」の利用/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /有料プランと利用料金/ })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/privacy");
  await expect(page.locator(".edition")).toContainText("第9版");
  await expect(page.getByRole("heading", { name: /決済サービス連携（Stripe）/ })).toBeVisible();
  await expect(page.getByText(/Stripe Checkout、Stripe APIおよびStripe Customer Portal/)).toBeVisible();
  await expect(page.getByText(/TAKAのサーバーには保存しません/)).toBeVisible();
  await expect(page.getByText(/表示用のカードブランド・下4桁・有効期限や請求履歴・請求書情報/)).toBeVisible();
  await expect(page.getByText(/ログイン後の「プラン・お支払い」画面から、お支払い方法の更新は同画面の「カードを変更」/)).toBeVisible();
  await expect(page.getByText(/受信済みWebhookイベントID/)).toBeVisible();
  await expect(page.getByText(/ボードの契約プランおよびプラン上限判定のための利用数.*月間のリアルタイム音声会話時間/)).toBeVisible();
  await expect(page.getByText(/Gemini Live API/)).toBeVisible();
  await expect(page.getByText(/AIへの指示と変更履歴/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /外部サービス連携（GitHub）/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /修正依頼からの「AIへの指示」の学習/ })).toBeVisible();
  await expect(page.getByText(/利用者がProまたはApexプランで「個人設定 → AIへの指示」/)).toBeVisible();
  await expect(page.getByText(/Apple、Google、Mozilla/)).toBeVisible();
  await expect(page.getByText(/14日経過後に自動削除/)).toBeVisible();
  await expect(page.getByText(/質問に添付した画像は、送信操作/)).toBeVisible();
  await expect(page.getByText(/添付ファイル自体は送りません/)).toHaveCount(0);
  const stripeHeading = page.getByRole("heading", { name: /決済サービス連携（Stripe）/ });
  await stripeHeading.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
  await expect(stripeHeading).toBeInViewport();
  await capture(page, "privacy-v9-390");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await capture(page, "privacy-v9-1280");

  await page.goto("/privacy?v=8");
  await expect(page.locator(".edition")).toContainText("第8版");
  await expect(page.getByText(/過去の版を表示中/)).toBeVisible();
  await expect(page.getByText(/PremiumまたはApexプラン/)).toBeVisible();

  await page.goto("/privacy?v=7");
  await expect(page.locator(".edition")).toContainText("第7版");
  await expect(page.getByText(/過去の版を表示中/)).toBeVisible();
  await expect(page.getByText(/表示用のカードブランド・下4桁/)).toBeVisible();
  await expect(page.getByText(/Gemini Live API/)).toHaveCount(0);

  await page.goto("/privacy?v=6");
  await expect(page.locator(".edition")).toContainText("第6版");
  await expect(page.getByText(/過去の版を表示中/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /決済サービス連携（Stripe）/ })).toBeVisible();
  await expect(page.getByText(/表示用のカードブランド・下4桁/)).toHaveCount(0);

  await page.goto("/privacy?v=5");
  await expect(page.getByText(/過去の版を表示中/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /修正依頼からの「AIへの指示」の学習/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /決済サービス連携（Stripe）/ })).toHaveCount(0);

  await page.goto("/privacy?v=4");
  await expect(page.getByText(/過去の版を表示中/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /外部サービス連携（GitHub）/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /修正依頼からの「AIへの指示」の学習/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /決済サービス連携（Stripe）/ })).toHaveCount(0);
  await page.goto("/privacy?v=3");
  await expect(page.getByText(/過去の版を表示中/)).toBeVisible();
  await expect(page.getByText(/質問に添付した画像は、送信操作/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /外部サービス連携（GitHub）/ })).toHaveCount(0);
  await page.goto("/privacy?v=2");
  await expect(page.getByRole("heading", { name: /「ハヤテに聞く」とGemini/ })).toBeVisible();
  await expect(page.getByText(/添付ファイル自体は送りません/)).toBeVisible();
  await page.goto("/privacy?v=1");
  await expect(page.getByText(/過去の版を表示中/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /「ハヤテに聞く」とGemini/ })).toHaveCount(0);

  // Public /tokushoho page across PC (1280px), Mobile (390px), and narrow Mobile (320px).
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/tokushoho#refund-policy");
  await expect(page.getByRole("heading", { level: 1, name: "特定商取引法に基づく表記" })).toBeVisible();
  await expect(page.getByText("TAKA運営者")).toBeVisible();
  await expect(page.getByText("Standardプラン：¥350／月（税込）（初回6か月 30% OFF／通常 ¥500／月）")).toBeVisible();
  await expect(page.getByText("Proプラン：¥1,400／月（税込）（初回6か月 30% OFF／通常 ¥2,000／月）")).toBeVisible();
  await expect(page.getByText("Apexプラン：¥4,200／月（税込）（初回6か月 30% OFF／通常 ¥6,000／月）")).toBeVisible();
  const refundRow = page.locator("#refund-policy");
  await expect(refundRow).toBeVisible();
  await expect(refundRow).toContainText("返品・キャンセル・解約・返金ポリシー");
  await expect(refundRow).toContainText("返金には原則として応じられません");
  await expect(refundRow).toContainText("契約期間途中の解約");
  await expect(page.getByRole("link", { name: "kyosuke.dev のお問い合わせフォームを開く" })).toHaveAttribute(
    "href",
    "https://kyosuke.dev/about?service=taka#contact",
  );
  const priceLine = page.getByText(/Standardプラン：¥350/);
  await priceLine.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await capture(page, "tokushoho-1280");

  for (const [width, height] of [
    [390, 844],
    [320, 640],
  ] as const) {
    await page.setViewportSize({ width, height });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow, `/tokushoho overflow at ${width}px`).toBe(false);
    const navLinkBox = await page
      .locator(".tokushoho-document .legal-links a")
      .first()
      .boundingBox();
    expect(navLinkBox!.height).toBeGreaterThanOrEqual(44);
    await priceLine.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
    await capture(page, `tokushoho-${width}`);
  }
});

test("同意前のアクセス拒否、片方の改定、旧版、再同意後の復帰", async ({
  page,
}) => {
  const api = page.request;
  expect((await api.get("/api/legal")).status()).toBe(401);
  expect((await api.get("/privacy?v=0")).status()).toBe(404);
  await authenticate(page, "legal@example.test");
  await expect(page.getByRole("heading", { name: "ご利用前の確認" })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(2);
  await expect(page.getByRole("checkbox").first()).toBeEnabled();
  await page.setViewportSize({ width: 390, height: 844 });
  const header = page.getByRole("banner");
  await expect(header.getByRole("img", { name: "TAKA" })).toBeVisible();
  await expect(header.getByRole("link")).toHaveCount(0);
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.locator(".consent-header-inner img").last().evaluate((img: HTMLImageElement) => img.decode());
  const phoneHeader = await headerGeometry(page, ".consent-header");
  await capture(page, "legal-new-390");
  const origin = new URL(page.url()).origin;
  const get = async () => (await api.get("/api/legal")).json();
  const { subject, documents } = await get();
  const versions = Object.fromEntries(
    documents.map((d: { kind: string; version: number }) => [
      d.kind,
      d.version,
    ]),
  );
  const data = { subject, ...versions, confirmed: ["terms", "privacy"] };
  const send = async (body: object, from = origin) =>
    (
      await api.post("/api/legal", { headers: { origin: from }, data: body })
    ).status();
  expect(await send(data, "https://other.example")).toBe(403);
  expect(await send({ ...data, subject: "other" })).toBe(403);
  expect(await send({ ...data, confirmed: ["terms"] })).toBe(400);
  expect((await api.get("/api/tasks/board")).status()).toBe(403);
  await expect(
    page.getByRole("button", { name: "同意して続ける" }),
  ).toBeDisabled();
  await page.screenshot({
    path: test.info().outputPath("consent.png"),
    fullPage: true,
  });
  await confirmPolicies(page);
  await page.goto("/app");
  await expect(page.locator("body > header .brand")).toBeVisible();
  await page.locator("body > header .brand img").last().evaluate((img: HTMLImageElement) => img.decode());
  expect(await headerGeometry(page, "body > header")).toEqual(phoneHeader);
  await page.setViewportSize({ width: 1280, height: 900 });
  const desktopHeader = await headerGeometry(page, "body > header");
  const { token } = await registerAgent(page, "Test");
  const ai = () =>
    api.get("/api/tasks", { headers: { authorization: "Bearer " + token } });
  expect((await ai()).status()).toBe(200);
  const sqlite = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
  try {
    sqlite
      .prepare(
        "INSERT INTO legal_document VALUES ('terms',?,'2026-12-21','改定テスト','変更内容')",
      )
      .run(versions.terms + 1);
  } finally {
    sqlite.close();
  }
  expect(await send(data)).toBe(409);
  expect((await ai()).status()).toBe(403);
  const ask = await api.post("/api/tasks/ask", {
    headers: { origin },
    data: { question: "今日の予定は？", consent: true },
  });
  expect(ask.status()).toBe(403);
  expect((await ask.json()).code).toBe("CONSENT_REQUIRED");
  await page.setViewportSize({ width: 1280, height: 900 });
  // A hash-only change would reuse the already loaded board and skip the server gate.
  await page.goto("/app?reconsent#tasks");
  await expect(
    page.getByRole("heading", { name: "改定内容のご確認" }),
  ).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await page.locator(".consent-header-inner img").last().evaluate((img: HTMLImageElement) => img.decode());
  const desktopConsent = await headerGeometry(page, ".consent-header");
  // Different document shells can place the centered container at a subpixel offset.
  // The logo dimensions, vertical alignment and icon-to-wordmark gap stay exact.
  expect(desktopConsent.height).toBe(desktopHeader.height);
  for (const part of ["icon", "wordmark"] as const) {
    const { x, ...box } = desktopConsent[part];
    const { x: expectedX, ...expectedBox } = desktopHeader[part];
    expect(box).toEqual(expectedBox);
    expect(Math.abs(x - expectedX)).toBeLessThan(1);
  }
  expect(desktopConsent.wordmark.x - desktopConsent.icon.x)
    .toBe(desktopHeader.wordmark.x - desktopHeader.icon.x);
  expect(
    (
      await api.post("/api/auth/update-user", {
        headers: { origin },
        data: { name: "before consent" },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await api.post("/api/tasks/requests", {
        headers: { origin },
        data: { title: "blocked", requestId: crypto.randomUUID() },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await api.post("/mcp", {
        headers: { authorization: "Bearer " + token },
        data: {},
      })
    ).status(),
  ).toBe(403);
  await page.screenshot({
    path: test.info().outputPath("reconfirm.png"),
    fullPage: true,
  });
  await expect(page.getByText("同意済み")).toBeVisible();
  await expect(page.getByRole("checkbox")).toBeEnabled();
  await capture(page, "legal-one-1280");
  await page.getByRole("checkbox").check();
  await page.route("**/api/legal", (route) => route.abort(), { times: 1 });
  const accept = page.getByRole("button", { name: "同意して続ける" });
  await accept.click();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("再試行");
  expect((await ai()).status()).toBe(403);
  await accept.click();
  await expect(page).toHaveURL(/\/app#tasks$/);
  expect((await ai()).status()).toBe(200);
  await page.goto("/account");
  await expect(page.getByRole("link", { name: /利用規約 第/ })).toHaveCount(2);
  await page
    .getByRole("link", { name: "利用規約 第" + versions.terms + "版" })
    .click();
  await expect(page.getByText(/過去の版を表示中/)).toBeVisible();
});

test("未同意ならログアウトでき、次回ログイン時にも確認が必要", async ({
  page,
}) => {
  const email = "declined@example.test";
  await authenticate(page, email);
  await page.getByRole("button", { name: "同意せずログアウト" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get("/api/legal")).status()).toBe(401);
  await authenticate(page, email);
  await expect(page.getByRole("checkbox")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "同意して続ける" }),
  ).toBeDisabled();
});

test(
  "認証と JSON API は Cache-Control: private, no-store・ボディ上限 413・不正プロフィール入力 400 を適用する",
  { tag: "@api" },
  async ({ request, baseURL }) => {
    const origin = new URL(baseURL!).origin;

    const anonSession = await request.get("/api/auth/get-session");
    expect(anonSession.status()).toBe(200);
    expect(anonSession.headers()["cache-control"]).toBe("private, no-store");

    const hugeAuth = await request.post("/api/auth/sign-in/email", {
      headers: { origin, "content-type": "application/json" },
      data: JSON.stringify({ email: "a@example.test", password: "x".repeat(65 * 1024) }),
    });
    expect(hugeAuth.status()).toBe(413);
    expect(hugeAuth.headers()["cache-control"]).toBe("private, no-store");

    await loginByAPI(request, "auth-hardening-e2e@example.test");
    const authedSession = await request.get("/api/auth/get-session");
    expect(authedSession.status()).toBe(200);
    expect(authedSession.headers()["cache-control"]).toBe("private, no-store");

    const nullName = await request.post("/api/auth/update-user", {
      headers: { origin },
      data: { name: null },
    });
    expect(nullName.status()).toBe(400);
    expect(nullName.headers()["cache-control"]).toBe("private, no-store");

    const badImage = await request.post("/api/auth/update-user", {
      headers: { origin },
      data: { name: "検証太郎", image: "javascript:alert(1)" },
    });
    expect(badImage.status()).toBe(400);

    const okUpdate = await request.post("/api/auth/update-user", {
      headers: { origin },
      data: { name: "検証太郎" },
    });
    expect(okUpdate.status()).toBe(200);
    expect(okUpdate.headers()["cache-control"]).toBe("private, no-store");

    const hugeTask = await request.post("/api/tasks/requests", {
      headers: { origin, "content-type": "application/json" },
      data: JSON.stringify({
        title: "large",
        description: "a".repeat(260 * 1024),
        requestId: crypto.randomUUID(),
      }),
    });
    expect(hugeTask.status()).toBe(413);
  },
);
