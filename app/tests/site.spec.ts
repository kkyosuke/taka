import { DatabaseSync } from "node:sqlite";
import { test, expect } from "@playwright/test";
import { readable } from "./contrast";
import { login, loginByAPI } from "./task-client";
import { expectFavicon } from "./favicon";

test("申請用デモをログインせずに開き、動画の再生とシークができる", async ({
  page,
}) => {
  const response = await page.goto("/demo");
  expect(response?.status()).toBe(200);
  await expect(page).toHaveURL(/\/demo$/);
  const video = page.locator("video");
  await expect(video).toHaveAttribute("controls");
  await expect(video).toHaveAttribute("playsinline");
  await expect(video).toHaveAttribute("poster", "/demo.webp");
  for (const format of ["mp4", "webm"]) {
    await expect(video.locator(`source[type="video/${format}"]`)).toHaveAttribute(
      "src",
      `/demo.${format}`,
    );
  }
  await expect(page.getByRole("link", { name: "MP4 を開く" })).toHaveAttribute(
    "href",
    "/demo.mp4",
  );
  await video.click();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0.5);
  await video.evaluate((v: HTMLVideoElement) => v.pause());
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1280 ? 800 : 844 });
    await expect(video).toBeInViewport({ ratio: 1 });
    expect((await video.boundingBox())!.width).toBeGreaterThan(
      Math.min(width - 48, 800),
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
      width,
    );
    await page.screenshot({
      path: test.info().outputPath(`demo-${width}.png`),
      fullPage: true,
    });
  }
  await video.evaluate((v: HTMLVideoElement) => {
    v.currentTime = v.duration - 1;
    return v.play();
  });
  await expect(video).toHaveJSProperty("ended", true);
  await page.getByText("English walkthrough").click();
  await expect(page.getByText(/agent resumes the same task/)).toBeVisible();
  const mp4 = await page.request.get("/demo.mp4", {
    headers: { Range: "bytes=0-15" },
  });
  expect(mp4.status()).toBe(206);
  expect(mp4.headers()["content-type"]).toMatch(/^video\/mp4\b/);
  expect((await mp4.body()).toString("ascii", 4, 8)).toBe("ftyp");
});

test("MP4 を読み込めない場合は WebM でデモを再生できる", async ({ page }) => {
  await page.route("**/demo.mp4", (route) => route.abort());
  await page.goto("/demo");
  const video = page.locator("video");
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentSrc))
    .toMatch(/\/demo\.webm$/);
  await video.click();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0);
});

test("公開サイトからサンプルの Todo と MCP 設定を試せる", async ({ page }) => {
  await page.goto("/");
  const demo = page.frameLocator("#preview iframe");
  await page.getByRole("banner").getByText("デモを試す").click();
  await expect(
    demo.getByText("日次コードレビュー", { exact: true }).first(),
  ).toBeVisible();
  await expect(demo.locator("body")).not.toHaveAttribute("data-authenticated");
  await page.getByRole("button", { name: "閉じる" }).click();
  await page.getByRole("button", { name: "メニューを開く" }).click();
  await page.getByRole("link", { name: "初回設定", exact: true }).click();
  await page.getByRole("tab", { name: "その他 MCP（APIキー）" }).click();
  await expect(page.locator("#client-panel-apikey")).toBeVisible();
  await page.getByRole("button", { name: "接続設定のデモを開く" }).click();
  await demo.getByRole("link", { name: /Codex/ }).click();
  await expect(demo.getByText(/Streamable HTTP/).first()).toBeVisible();
  await page.getByRole("button", { name: "閉じる" }).click();
  const contact = "https://kyosuke.dev/about#contact";
  await expect(
    page.getByRole("link", { name: "お問い合わせフォーム" }),
  ).toHaveAttribute("href", "https://kyosuke.dev/about?service=taka#contact");
  await page.getByRole("link", { name: "利用規約" }).click();
  await expect(page).toHaveURL(/\/terms$/);
  await expect(
    page.getByRole("link", { name: "kyosuke.dev のお問い合わせフォーム" }),
  ).toHaveAttribute("href", contact);
  await page.getByRole("link", { name: "プライバシーポリシー" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "プライバシーポリシー",
  );
  await expect(
    page.getByRole("link", { name: "kyosuke.dev のお問い合わせフォーム" }),
  ).toHaveAttribute("href", contact);
  await page.getByRole("link", { name: "特定商取引法に基づく表記" }).click();
  await expect(page).toHaveURL(/\/tokushoho$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "特定商取引法に基づく表記",
  );
});

test("公開サイト、デモ、認証画面で鷹のアイコンを使える", async ({ page }) => {
  for (const url of ["/", "/demo/preview.html", "/register", "/login"]) {
    await page.goto(url);
    await expectFavicon(page);
  }
  for (const [url, type] of [
    ["/favicon.ico", /^image\/(x-icon|vnd\.microsoft\.icon)/],
    ["/brand/icon.svg", /^image\/svg\+xml/],
    ["/apple-touch-icon.png", /^image\/png/],
  ] as const) {
    const response = await page.request.get(url);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(type);
  }
});

test("スマホとPCでベータ版チップと見出しを表示し、TAKAにログインできる", async ({
  page,
}) => {
  await page.goto("/");
  const banner = page.getByRole("banner");
  const chip = banner.getByText("ベータ版");
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveCSS("-webkit-text-stroke-width", "0px");
  await expect(title).toHaveCSS("font-weight", "700");
  for (const width of [320, 375, 390, 430, 768, 920, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(chip).toBeVisible();
    const logo = (await banner.locator('img[alt="taka"]').boundingBox())!;
    const tag = (await chip.boundingBox())!;
    const login = (await banner
      .getByRole("link", { name: "ログイン" })
      .boundingBox())!;
    expect(tag.x).toBeGreaterThan(logo.x + logo.width);
    expect(tag.x + tag.width).toBeLessThan(login.x);
    expect(await banner.evaluate((e) => e.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  await banner.getByRole("link", { name: "ログイン" }).click();
  await expect(
    page.getByRole("heading", { name: "TAKAにログイン" }),
  ).toBeVisible();
  await expect(page.getByRole("img", { name: "ハヤテ" })).toBeVisible();
});

test("プラグインの接続手順をスマホとPCからコピーし、拒否時は手動で選択して再試行できる", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const codexCommands = [
    "codex plugin marketplace add kkyosuke/taka-plugin",
    "codex plugin add taka@taka",
    "codex mcp login taka",
  ].join("\n");
  const claudeCommands = [
    "claude plugin marketplace add kkyosuke/taka-plugin",
    "claude plugin install taka@taka",
  ].join("\n");
  const url = "https://taka.kyosuke.dev/mcp";
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    await page.locator(".hero").getByRole("link", { name: "AIとつなぐ" }).click();
    await expect(page).toHaveURL(/#plugins$/);
    const guide = page.locator("#plugins");
    await expect(
      guide.getByRole("link", { name: "詳しい接続手順をGitHubで見る" }),
    ).toHaveAttribute("href", "https://github.com/kkyosuke/taka-plugin#readme");
    await expect(
      guide.getByRole("heading", { name: "AIとつなぐ" }),
    ).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

    // Codex CLI (default active tab)
    await guide.getByRole("button", { name: "コマンドをコピー" }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(codexCommands);

    // Claude Code tab
    await guide.getByRole("tab", { name: /Claude Code/ }).click();
    await guide.getByRole("button", { name: "Claude Code のコマンドをコピー" }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(claudeCommands);

    // ChatGPT Web tab
    await guide.getByRole("tab", { name: "ChatGPT Web" }).click();
    await guide.getByRole("button", { name: "接続URLをコピー" }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(url);

    // Switch back to Codex CLI for fallback test
    await guide.getByRole("tab", { name: "Codex CLI" }).click();
  }

  await page.evaluate(() => {
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = async () => {
      navigator.clipboard.writeText = write;
      throw new Error("denied");
    };
  });
  const copy = page.locator("#plugins").getByRole("button", { name: "コマンドをコピー" });
  await copy.click();
  await expect(
    page.getByText("上の内容を手動でコピーしてください。"),
  ).toBeVisible();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
    codexCommands,
  );
  await copy.click();
  await expect(page.locator("#client-panel-codex [role=status]")).toHaveText(
    "コピーしました。",
  );
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    codexCommands,
  );

  // Step 3 verification prompt copy
  const promptCopy = page.getByRole("button", { name: "確認プロンプトをコピー" });
  await promptCopy.click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("TAKA で今引き受けられるタスクを、変更せずに一覧にして");
  await expect(page.locator(".prompt-status")).toHaveText("コピーしました。");
});

test("公開トップで導入デモ動画・最新機能・事例・初回設定・リリース記念30%OFFプランを閲覧・操作できる", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  // HTTP 206 Range support for onboarding demo MP4.
  const rangeRes = await page.request.get("/onboarding-demo.mp4", {
    headers: { Range: "bytes=0-15" },
  });
  expect(rangeRes.status()).toBe(206);
  expect(rangeRes.headers()["content-type"]).toMatch(/^video\/mp4\b/);
  expect((await rangeRes.body()).toString("ascii", 4, 8)).toBe("ftyp");

  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto("/");

  // 1. Demo video showcase: playback, seek, tab switching pauses active video, keyboard arrow navigation.
  const onboardingTab = page.getByRole("tab", { name: /導入〜AI接続デモ/ });
  const workflowTab = page.getByRole("tab", { name: /返信→AI再開デモ/ });
  const onboardingVideo = page.locator("#video-panel-onboarding video");
  const workflowVideo = page.locator("#video-panel-workflow video");

  await expect(onboardingTab).toHaveAttribute("aria-selected", "true");
  await expect(onboardingVideo).toHaveAttribute("poster", "/onboarding-demo.webp");
  await expect(onboardingVideo.locator('source[type="video/mp4"]')).toHaveAttribute(
    "src",
    "/onboarding-demo.mp4",
  );
  await expect(onboardingVideo.locator('source[type="video/webm"]')).toHaveAttribute(
    "src",
    "/onboarding-demo.webm",
  );
  await onboardingVideo.scrollIntoViewIfNeeded();
  await onboardingVideo.evaluate((v: HTMLVideoElement) => v.play());
  await expect
    .poll(() => onboardingVideo.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0.3);

  // Keyboard navigation to second video tab pauses the first video automatically.
  await onboardingTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(workflowTab).toHaveAttribute("aria-selected", "true");
  await expect(workflowVideo).toBeVisible();
  expect(
    await onboardingVideo.evaluate((v: HTMLVideoElement) => v.paused),
  ).toBe(true);
  await expect(workflowVideo).toHaveAttribute("poster", "/demo.webp");
  await page.keyboard.press("ArrowLeft");
  await expect(onboardingTab).toHaveAttribute("aria-selected", "true");
  await expect(onboardingVideo).toBeVisible();

  // 2. Features & 3 companions artwork load cleanly.
  const features = page.locator("#features");
  await expect(features.locator(".feature-grid article")).toHaveCount(6);
  for (const name of ["ハヤテ", "ナギ", "アカネ"]) {
    const img = features.getByRole("img", { name });
    await expect(img).toBeVisible();
    expect(
      await img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
    ).toBe(true);
  }

  // 3. Use cases (6 scenarios, 3 balanced 2-column rows).
  await expect(page.locator("#cases .case-card")).toHaveCount(6);

  // 4. Direct /#mcp hash automatically activates API-key client tab.
  await page.goto("/#mcp");
  await expect(page.getByRole("tab", { name: "その他 MCP（APIキー）" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.locator("#client-panel-apikey")).toBeVisible();

  // 5. Pricing plans show all 4 tiers (Free / Standard / Pro / Apex) with リリース記念特典 30% OFF matching plans.ts SSOT.
  const plans = page.locator("#plans");
  await plans.scrollIntoViewIfNeeded();
  await expect(plans.getByText("リリース記念特典 · 初回6か月 30% OFF")).toBeVisible();
  await expect(plans.locator('[data-plan-card="free"]')).toContainText("¥0");
  await expect(plans.locator('[data-plan-card="free"]')).toContainText("3 分／月");
  await expect(plans.locator('[data-plan-card="standard"]')).toContainText("通常 ¥500／月");
  await expect(plans.locator('[data-plan-card="standard"]')).toContainText("30% OFF");
  await expect(plans.locator('[data-plan-card="standard"]')).toContainText("¥350");
  await expect(plans.locator('[data-plan-card="standard"]')).toContainText("25 体");
  await expect(plans.locator('[data-plan-card="standard"]')).toContainText("無制限");
  await expect(plans.locator('[data-plan-card="standard"]')).toContainText("5 GB");
  await expect(plans.locator('[data-plan-card="pro"]')).toContainText("通常 ¥2,000／月");
  await expect(plans.locator('[data-plan-card="pro"]')).toContainText("30% OFF");
  await expect(plans.locator('[data-plan-card="pro"]')).toContainText("¥1,400");
  await expect(plans.locator('[data-plan-card="pro"]')).toContainText("150 回／月");
  await expect(plans.locator('[data-plan-card="pro"]')).toContainText("15 分／月");
  await expect(plans.locator('[data-plan-card="pro"]')).toContainText("10 GB");
  const apexCard = plans.locator('[data-plan-card="apex"]');
  await expect(apexCard).toContainText("通常 ¥6,000／月");
  await expect(apexCard).toContainText("30% OFF");
  await expect(apexCard).toContainText("¥4,200");
  await expect(apexCard).toContainText("450 回／月");
  await expect(apexCard).toContainText("45 分／月");
  await expect(apexCard).toContainText("50 名");
  await expect(apexCard).toContainText("20 GB");
  await expect(plans.locator("[data-plan-card]")).toHaveCount(4);
  await expect(plans).not.toContainText("半額");
  await expect(plans).toContainText("7か月目から通常料金で自動更新");
  await expect(plans).toContainText("割引終了の30日前にメール");
  await expect(plans).toContainText("1 回あたり無料・Standard 最大 3 分／Pro 最大 5 分／Apex 最大 10 分");
  await expect(plans.getByRole("link", { name: "特定商取引法に基づく表記" })).toHaveAttribute(
    "href",
    "/tokushoho",
  );
  const refundBox = plans.locator("#refund-policy");
  await expect(refundBox).toBeVisible();
  await expect(refundBox.getByRole("heading", { name: "返金・解約ポリシー" })).toBeVisible();
  await expect(refundBox.getByText("原則返金不可", { exact: true })).toBeVisible();
  await expect(refundBox).toContainText("日割り精算を含む）は原則行いません");
  await expect(refundBox.getByRole("link", { name: "返金ポリシーの詳細" })).toHaveAttribute(
    "href",
    "/tokushoho#refund-policy",
  );
  await expect(
    page.locator("footer").getByRole("link", { name: "返金ポリシー" }),
  ).toHaveAttribute("href", "/tokushoho#refund-policy");
  await expect(plans.getByRole("link", { name: "無料で始める" })).toHaveAttribute(
    "href",
    "/register",
  );

  // Contrast checks on key new elements.
  for (const el of [
    page.locator("#demo-video h2"),
    onboardingTab,
    workflowTab,
    page.locator("#features h2"),
    page.locator("#cases h2"),
    page.locator("#setup h2"),
    plans.locator(".campaign-banner"),
    plans.locator('[data-plan-card="standard"] .discount-pill'),
    plans.locator('[data-plan-card="standard"] .plan-cta'),
    plans.locator('[data-plan-card="pro"] .plan-cta'),
    plans.locator('[data-plan-card="apex"] .discount-pill'),
    plans.locator('[data-plan-card="apex"] .plan-cta'),
    refundBox.locator("#refund-policy-title"),
    refundBox.locator(".refund-policy-tag"),
    refundBox.locator(".refund-policy-links a").first(),
  ]) {
    await readable(el);
  }

  // Scenario: clicking refund policy link from #plans navigates to /tokushoho#refund-policy.
  await refundBox.getByRole("link", { name: "返金ポリシーの詳細" }).click();
  await expect(page).toHaveURL(/\/tokushoho#refund-policy$/);
  await expect(page.locator("#refund-policy")).toContainText("返品・キャンセル・解約・返金ポリシー");
  await expect(page.locator("#refund-policy")).toContainText("返金には原則として応じられません");

  // Responsive overflow & tap target checks + evidence screenshots.
  await page.goto("/");
  for (const [width, height] of [
    [320, 844],
    [390, 844],
    [768, 844],
    [1280, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    for (const tab of [onboardingTab, workflowTab]) {
      const box = (await tab.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    if (process.env.TAKA_SCREENSHOTS && (width === 1280 || width === 390 || width === 320)) {
      const dir = process.env.TAKA_SCREENSHOTS;
      if (width === 1280) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: `${dir}/home-hero-1280.png` });
        await page.locator("#demo-video").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${dir}/home-video-1280.png` });
        await page.locator("#features").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${dir}/home-features-1280.png` });
        await page.locator("#cases").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${dir}/home-cases-1280.png` });
        await page.locator("#setup").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${dir}/home-setup-1280.png` });
        await plans.screenshot({ path: `${dir}/home-plans-1280.png` });
        await page.locator("#refund-policy").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${dir}/home-refund-1280.png` });
      } else if (width === 390) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: `${dir}/home-hero-390.png` });
        await page.locator("#demo-video").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${dir}/home-video-390.png` });
        await page.locator("#plugins").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${dir}/home-setup-390.png` });
        await page.locator("#plans").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${dir}/home-plans-390.png` });
        await plans.locator(".plans-grid").screenshot({ path: `${dir}/home-cards-390.png` });
        await page.locator("#refund-policy").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${dir}/home-refund-390.png` });
      } else {
        await page.locator("#plans").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${dir}/home-plans-320.png` });
      }
    }
  }
  expect(errors).toEqual([]);
});

test("MP4 を読み込めない場合は WebM で導入デモ動画を再生できる", async ({ page }) => {
  await page.route("**/onboarding-demo.mp4", (route) => route.abort());
  await page.goto("/");
  const video = page.locator("#video-panel-onboarding video");
  await video.scrollIntoViewIfNeeded();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentSrc))
    .toMatch(/\/onboarding-demo\.webm$/);
  await video.evaluate((v: HTMLVideoElement) => v.play());
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0);
});

test("ログイン中もAIエージェント管理から接続ガイドを開いて戻れる", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.93" });
  await login(page, "guide@example.test");
  await page.getByText("AI エージェントを登録する").click();
  const guide = page.getByRole("link", { name: "プラグインの接続ガイド" });
  await guide.click();
  await expect(page).toHaveURL(/\/#plugins$/);
  await expect(page.locator("#plugins")).toBeInViewport();
  const openBoard = page.getByRole("banner").getByRole("link", { name: "ボードを開く" });
  await expect(openBoard).toHaveAttribute("href", "/app");
  await page.goBack();
  await expect(page).toHaveURL(/\/app#agents$/);
  await expect(guide).toBeVisible();
  await guide.click();
  await openBoard.click();
  await expect(page).toHaveURL(/\/app$/);
});

test("公開トップでAIの仕事を一つの流れとして案内する", async ({ page }) => {
  const labels = ["依頼", "担当", "確認", "次の作業"];
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    const hero = page.locator(".hero");
    const heading = hero.getByRole("heading", { level: 1 });
    const flow = hero.getByRole("list", { name: "TAKAで仕事を進める流れ" });
    const demo = hero.getByRole("button", { name: "デモを試す" });
    await expect(heading).toHaveText(/散らばるAIの仕事を、\s*ひとつの流れに。/);
    const stages = flow.getByRole("listitem");
    await expect(stages).toHaveText(labels);
    expect(
      await stages.first().evaluate((e) => getComputedStyle(e, "::before").content),
    ).toBe("none");
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      /依頼から担当・成果の確認・次の作業まで/,
    );
    await expect(page.locator("#usage .flow-steps h3")).toHaveText([
      "依頼を置く",
      "AIが担当する",
      "確認して返す",
      "次の作業へ進む",
    ]);
    for (const element of [heading, flow, demo]) {
      await expect(element).toBeInViewport({ ratio: 1 });
      const box = (await element.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    const lineFits = await heading.evaluate((e) => {
      const range = document.createRange();
      range.selectNodeContents(e);
      const box = e.getBoundingClientRect();
      return [...range.getClientRects()].every(
        (r) => r.left >= box.left - 1 && r.right <= box.right + 1,
      );
    });
    expect(lineFits).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  const hero = page.locator(".hero");
  await hero.getByRole("button", { name: "デモを試す" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#preview")).toBeVisible();
  await page.getByRole("button", { name: "閉じる" }).click();
  await hero.getByRole("link", { name: "AIとつなぐ" }).click();
  await expect(page).toHaveURL(/#plugins$/);
});

test("公開トップで別サイトへの遷移を案内し、TAKAを指定して問い合わせる", async ({
  page,
}) => {
  const url = "https://kyosuke.dev/about?service=taka#contact";
  const note = "※ 別サイト（kyosuke.dev）のお問い合わせフォームへ移動します。";
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    const section = page.locator("#contact");
    const cta = section.getByRole("link", { name: "お問い合わせフォーム" });
    const annotation = section.getByText(note, { exact: true });
    await cta.scrollIntoViewIfNeeded();
    await expect(annotation).toBeVisible();
    await expect(cta).toHaveAccessibleDescription(note);
    await expect(cta).toHaveAttribute("href", url);
    expect(await cta.getAttribute("target")).toBeNull();
    const button = (await cta.boundingBox())!;
    const footnote = (await annotation.boundingBox())!;
    expect(footnote.y).toBeGreaterThanOrEqual(button.y + button.height);
    expect(footnote.x).toBeGreaterThanOrEqual(0);
    expect(footnote.x + footnote.width).toBeLessThanOrEqual(width);
    const fits = await annotation.evaluate((e) => {
      const text = document.createRange();
      text.selectNodeContents(e);
      const box = e.getBoundingClientRect();
      return [...text.getClientRects()].every((r) => r.left >= box.left - 1 && r.right <= box.right + 1);
    });
    expect(fits).toBe(true);
    if (width < 990) {
      await page.getByRole("button", { name: "メニューを開く" }).click();
    }
    for (const region of ["navigation", "contentinfo"] as const) {
      await expect(
        page.getByRole(region).getByRole("link", { name: "お問い合わせ", exact: true }),
      ).toHaveAttribute("href", url);
    }
  }
  // Check the actual navigation without contacting or submitting to the external website.
  await page.route("https://kyosuke.dev/about?service=taka", (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: '<main id="contact">Contact fixture</main>' }),
  );
  await page.getByRole("link", { name: "お問い合わせフォーム" }).click();
  await expect(page).toHaveURL(url);
});

test("公開ページの OGP・正規URL・構造化データと非公開ページの noindex を返す", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  const homeResponse = await page.goto("/");
  expect(homeResponse?.status()).toBe(200);
  expect(homeResponse?.headers()["x-robots-tag"]).toBeUndefined();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://taka.kyosuke.dev/",
  );
  await expect(page.locator('meta[property="og:type"]')).toHaveAttribute("content", "website");
  await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute(
    "content",
    "taka（鷹）",
  );
  await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute("content", "ja_JP");
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
    "content",
    "https://taka.kyosuke.dev/",
  );
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
    "content",
    "https://taka.kyosuke.dev/ogp.png",
  );
  await expect(page.locator('meta[property="og:image:width"]')).toHaveAttribute("content", "1200");
  await expect(page.locator('meta[property="og:image:height"]')).toHaveAttribute("content", "630");
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
    "content",
    "summary_large_image",
  );
  await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute(
    "content",
    "https://taka.kyosuke.dev/ogp.png",
  );
  await expect(page.locator('meta[name="robots"]')).toHaveCount(0);

  const ldText = await page.locator('script[type="application/ld+json"]').textContent();
  expect(ldText).toBeTruthy();
  const ld = JSON.parse(ldText!);
  expect(ld["@context"]).toBe("https://schema.org");
  expect(ld["@type"]).toBe("SoftwareApplication");
  expect(ld.url).toBe("https://taka.kyosuke.dev/");
  expect(ld.image).toBe("https://taka.kyosuke.dev/ogp.png");
  expect(errors).toEqual([]);

  if (process.env.TAKA_SCREENSHOTS) {
    for (const [name, width, height] of [
      ["ogp-site-390.png", 390, 844],
      ["ogp-site-1280.png", 1280, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.screenshot({ path: `${process.env.TAKA_SCREENSHOTS}/${name}` });
    }
  }

  const ogp = await page.request.get("/ogp.png");
  expect(ogp.status()).toBe(200);
  expect(ogp.headers()["content-type"]).toMatch(/^image\/png\b/);
  const ogpBody = await ogp.body();
  expect(ogpBody.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(ogpBody.readUInt32BE(16)).toBe(1200);
  expect(ogpBody.readUInt32BE(20)).toBe(630);

  const robots = await page.request.get("/robots.txt");
  expect(robots.status()).toBe(200);
  const robotsText = await robots.text();
  expect(robotsText).toContain("Disallow: /app");
  expect(robotsText).toContain("Disallow: /_admin");
  expect(robotsText).toContain("Disallow: /login");
  expect(robotsText).toContain("Disallow: /api/");
  expect(robotsText).toContain("Sitemap: https://taka.kyosuke.dev/sitemap.xml");

  const sitemap = await page.request.get("/sitemap.xml");
  expect(sitemap.status()).toBe(200);
  const sitemapText = await sitemap.text();
  expect(sitemapText).toContain("<loc>https://taka.kyosuke.dev/</loc>");
  expect(sitemapText).toContain("<loc>https://taka.kyosuke.dev/terms</loc>");
  expect(sitemapText).toContain("<loc>https://taka.kyosuke.dev/privacy</loc>");
  expect(sitemapText).not.toContain("/login");
  expect(sitemapText).not.toContain("/app");
  expect(sitemapText).not.toContain("/_admin");
  expect(sitemapText).not.toContain("/admin");

  for (const path of ["/terms", "/privacy"]) {
    await page.goto(path);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `https://taka.kyosuke.dev${path}`,
    );
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
      "content",
      "https://taka.kyosuke.dev/ogp.png",
    );
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
      "content",
      "summary_large_image",
    );
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
  }

  await page.goto("/privacy?v=1");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://taka.kyosuke.dev/privacy",
  );
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    "content",
    /noindex.*nofollow|nofollow.*noindex/,
  );

  for (const privatePath of ["/login", "/register", "/demo", "/demo/preview.html"]) {
    await page.goto(privatePath);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex.*nofollow|nofollow.*noindex/,
    );
  }

  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.94" });
  await loginByAPI(page.request, "seo-authed@example.test");
  const authedHome = await page.goto("/");
  expect(authedHome?.status()).toBe(200);
  expect(authedHome?.headers()["x-robots-tag"]).toBeUndefined();
  await expect(page.locator('meta[name="robots"]')).toHaveCount(0);

  const authedApp = await page.goto("/app");
  expect(authedApp?.status()).toBe(200);
  expect(authedApp?.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    "content",
    /noindex.*nofollow|nofollow.*noindex/,
  );
});

test("存在しないURLや不正な法務版で日本語の404ページを表示し、トップや認証済みボードへ戻れる", async ({
  page,
}) => {
  const probe = "missing-probe-token-999";
  const response = await page.goto(`/${probe}`);
  expect(response?.status()).toBe(404);
  await expect(page).toHaveTitle("ページが見つかりません | TAKA");
  const robotsContents = await page
    .locator('meta[name="robots"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute("content") ?? ""));
  expect(robotsContents.length).toBeGreaterThanOrEqual(1);
  expect(robotsContents.every((c) => c.includes("noindex"))).toBe(true);
  expect(robotsContents.some((c) => c.includes("nofollow"))).toBe(true);
  const heading = page.getByRole("heading", { level: 1, name: "ページが見つかりません" });
  await expect(heading).toBeVisible();
  const description = page.getByText(
    "お探しのページは移動または削除されたか、URLが間違っている可能性があります。",
  );
  await expect(description).toBeVisible();
  expect(await page.locator("main").textContent()).not.toContain(probe);

  const mascot = page.locator('main img[src="/brand/mascot.svg"]');
  await expect(mascot).toBeVisible();
  expect(
    await mascot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
  ).toBe(true);

  const primary = page.getByRole("link", { name: "トップページへ戻る" });
  const nav = page.getByRole("navigation", { name: "関連リンク" });
  const loginLink = nav.getByRole("link", { name: "ログイン" });
  const demoLink = nav.getByRole("link", { name: "デモを見る" });
  const contactLink = nav.getByRole("link", { name: "お問い合わせ" });
  await expect(primary).toHaveAttribute("href", "/");
  await expect(loginLink).toHaveAttribute("href", "/login");
  await expect(demoLink).toHaveAttribute("href", "/demo");
  await expect(contactLink).toHaveAttribute(
    "href",
    "https://kyosuke.dev/about?service=taka#contact",
  );

  for (const target of [heading, description, primary, loginLink, demoLink, contactLink]) {
    await readable(target);
  }

  for (const [width, height] of [
    [320, 640],
    [390, 844],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    for (const control of [primary, loginLink, demoLink, contactLink]) {
      const box = (await control.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    if (process.env.TAKA_SCREENSHOTS && (width === 390 || width === 1280)) {
      await page.screenshot({
        path: `${process.env.TAKA_SCREENSHOTS}/not-found-${width}.png`,
      });
    }
  }

  // Unauthenticated recovery to landing page.
  await primary.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole("heading", { level: 1, name: /散らばるAIの仕事を/ }),
  ).toBeVisible();

  // Explicit notFound() routes (invalid or nonexistent legal document versions).
  for (const badLegal of ["/terms?v=999", "/privacy?v=abc"]) {
    const res = await page.goto(badLegal);
    expect(res?.status()).toBe(404);
    await expect(
      page.getByRole("heading", { level: 1, name: "ページが見つかりません" }),
    ).toBeVisible();
  }

  // Authenticated user hitting 404 returns to LP with 「ボードを開く」, then reaches /app.
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.95" });
  await loginByAPI(page.request, "notfound-authed@example.test");
  const authedMissing = await page.goto("/missing-after-login");
  expect(authedMissing?.status()).toBe(404);
  await expect(
    page.getByRole("heading", { level: 1, name: "ページが見つかりません" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "トップページへ戻る" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole("heading", { level: 1, name: /散らばるAIの仕事を/ }),
  ).toBeVisible();
  await page.getByRole("banner").getByRole("link", { name: "ボードを開く" }).click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.locator("body")).toHaveAttribute("data-authenticated", "");
});

test("公開サイト（/）・ボード（/app）・運営管理（/_admin）のルート分離と旧リンク互換を検証する", async ({ page }) => {
  // 1. Logged-out /app redirects to /login; legacy /?launch=home forwards via /app -> /login.
  await page.goto("/app");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/?launch=home");
  await expect(page).toHaveURL(/\/login\?launch=home#todo$/);

  // 2. Logged-out legacy board hashes on / forward to /login#..., while LP hashes stay on /.
  await page.goto("/#notifications");
  await expect(page).toHaveURL(/\/login#notifications$/);
  await page.goto("/#plugins");
  await expect(page).toHaveURL(/\/#plugins$/);
  await expect(page.getByRole("banner").getByRole("link", { name: "ログイン" })).toBeVisible();

  // 3. Old /admin and /admin/* return custom 404 page.
  for (const legacyAdmin of ["/admin", "/admin/users"]) {
    const res = await page.goto(legacyAdmin);
    expect(res?.status()).toBe(404);
    await expect(
      page.getByRole("heading", { level: 1, name: "ページが見つかりません" }),
    ).toBeVisible();
  }

  // 4. Logged-in visitor on / sees the public LP with 「ボードを開く」 (/app) and no overflow on 320/390/1280px.
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.96" });
  await loginByAPI(page.request, "route-separation@example.test");
  const lpRes = await page.goto("/");
  expect(lpRes?.status()).toBe(200);
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole("heading", { level: 1, name: /散らばるAIの仕事を/ }),
  ).toBeVisible();
  const bar = page.getByRole("banner");
  const openBoard = bar.getByRole("link", { name: "ボードを開く" });
  await expect(openBoard).toBeVisible();
  await expect(openBoard).toHaveAttribute("href", "/app");
  await expect(bar.getByRole("link", { name: "ログイン" })).toHaveCount(0);
  await expect(bar.getByRole("button", { name: "デモを試す" })).toBeHidden();
  await expect(page.locator(".hero").getByRole("button", { name: "デモを試す" })).toBeVisible();
  await readable(openBoard);
  await openBoard.hover();
  await readable(openBoard);

  for (const [width, height] of [
    [320, 640],
    [390, 844],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const box = (await openBoard.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    if (process.env.TAKA_SCREENSHOTS && (width === 390 || width === 1280)) {
      await page.screenshot({
        path: `${process.env.TAKA_SCREENSHOTS}/site-logged-in-${width}.png`,
      });
    }
  }

  // 5. Logged-in LP hash stays on /, while legacy board hashes forward to /app#...
  await page.goto("/#plugins");
  await expect(page).toHaveURL(/\/#plugins$/);
  await expect(openBoard).toBeVisible();

  await page.goto("/#notifications");
  await expect(page).toHaveURL(/\/app#notifications$/);
  await expect(page.locator("body")).toHaveAttribute("data-authenticated", "");
  if (process.env.TAKA_SCREENSHOTS) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/app");
    await expect(page.locator("body")).toHaveAttribute("data-authenticated", "");
    await page.screenshot({
      path: `${process.env.TAKA_SCREENSHOTS}/app-board-1280.png`,
    });
  }

  // 6. Clicking 「ボードを開く」 from / navigates to /app cleanly, and /app carries noindex header.
  await page.goto("/");
  const [appResponse] = await Promise.all([
    page.waitForResponse((res) => new URL(res.url()).pathname === "/app"),
    openBoard.click(),
  ]);
  expect(appResponse.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.locator("body")).toHaveAttribute("data-authenticated", "");
});

test("サーバーエラー時に日本語の500ページを表示し、内部情報を漏らさず再試行で復帰できる", async ({
  page,
}) => {
  const dbPath = process.env.TAKA_TEST_DIR + "/auth.sqlite";
  const toggleLegalTable = (hide: boolean) => {
    const sqlite = new DatabaseSync(dbPath, { timeout: 15000 });
    try {
      const exists = (name: string) =>
        Boolean(
          sqlite
            .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
            .get(name),
        );
      if (hide && exists("legal_document") && !exists("legal_document_500_test")) {
        sqlite.exec("ALTER TABLE legal_document RENAME TO legal_document_500_test");
      } else if (!hide && exists("legal_document_500_test") && !exists("legal_document")) {
        sqlite.exec("ALTER TABLE legal_document_500_test RENAME TO legal_document");
      }
    } finally {
      sqlite.close();
    }
  };

  toggleLegalTable(true);
  try {
    const response = await page.goto("/terms");
    expect(response?.status()).toBe(500);
    await expect(page).toHaveTitle("エラーが発生しました | TAKA");

    const robotsContents = await page
      .locator('meta[name="robots"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute("content") ?? ""));
    expect(robotsContents.length).toBeGreaterThanOrEqual(1);
    expect(robotsContents.some((c) => c.includes("noindex") && c.includes("nofollow"))).toBe(true);

    const badge = page.locator(".server-error-badge");
    const heading = page.getByRole("heading", { level: 1, name: "エラーが発生しました" });
    const description = page.getByText(
      "ページの表示中に問題が発生しました。時間をおいて再度お試しください。",
    );
    const digest = page.locator(".server-error-digest");
    const retry = page.getByRole("button", { name: "もう一度試す" });
    const nav = page.getByRole("navigation", { name: "関連リンク" });
    const homeLink = nav.getByRole("link", { name: "トップページへ戻る" });
    const appLink = nav.getByRole("link", { name: "ボードを開く" });
    const contactLink = nav.getByRole("link", { name: "お問い合わせ" });

    await expect(badge).toHaveText("500");
    await expect(heading).toBeVisible();
    await expect(description).toBeVisible();
    await expect(digest).toHaveText(/^お問い合わせ番号：[A-Za-z0-9_-]{1,64}$/);
    await expect(retry).toBeVisible();
    await expect(homeLink).toHaveAttribute("href", "/");
    await expect(appLink).toHaveAttribute("href", "/app");
    await expect(contactLink).toHaveAttribute(
      "href",
      "https://kyosuke.dev/about?service=taka#contact",
    );

    const mainText = (await page.locator("main").textContent()) ?? "";
    expect(mainText).not.toContain("legal_document");
    expect(mainText).not.toContain("no such table");

    const mascot = page.locator('main img[src="/brand/mascot.svg"]');
    await expect(mascot).toBeVisible();
    expect(
      await mascot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
    ).toBe(true);

    for (const target of [badge, heading, description, digest, retry, homeLink, appLink, contactLink]) {
      await readable(target);
    }

    for (const [width, height] of [
      [320, 640],
      [390, 844],
      [1280, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      for (const control of [retry, homeLink, appLink, contactLink]) {
        const box = (await control.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }
      if (process.env.TAKA_SCREENSHOTS && (width === 390 || width === 1280)) {
        await page.screenshot({
          path: `${process.env.TAKA_SCREENSHOTS}/error-500-${width}.png`,
        });
      }
    }

    // Restore DB and verify in-place recovery via 「もう一度試す」.
    toggleLegalTable(false);
    await retry.click();
    await expect(
      page.getByRole("heading", { level: 1, name: "利用規約" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "エラーが発生しました" })).toHaveCount(0);

    // Verify recovery via 「トップページへ戻る」 during an active error.
    toggleLegalTable(true);
    const secondErr = await page.goto("/privacy");
    expect(secondErr?.status()).toBe(500);
    await expect(heading).toBeVisible();
    await homeLink.click();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("heading", { level: 1, name: /散らばるAIの仕事を/ }),
    ).toBeVisible();
  } finally {
    toggleLegalTable(false);
  }
});

test("公開トップページはプロジェクト共有の機能・事例・MCP範囲を PC とスマホで崩れなく表示する", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.locator("#features").getByRole("heading", { name: "複数 AI とメンバーでプロジェクト共有" }),
  ).toBeVisible();
  await expect(page.locator("#cases .case-card")).toHaveCount(6);
  await expect(
    page.locator("#cases").getByRole("heading", { name: "メール招待・リンク共有で必要なプロジェクトだけ協働" }),
  ).toBeVisible();
  await expect(
    page.locator("#cases").getByRole("heading", { name: "各自の Codex や Claude を共有プロジェクトへ持ち寄る" }),
  ).toBeVisible();
  await expect(
    page.locator("#mcp").getByText(/ボード全体および参加中の共有プロジェクト（役割に応じた範囲）/),
  ).toBeVisible();

  for (const [width, height] of [
    [1280, 900],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    if (process.env.TAKA_SCREENSHOTS) {
      await page.locator("#features").screenshot({
        path: `${process.env.TAKA_SCREENSHOTS}/site-features-${width}.png`,
      });
      await page.locator("#cases").screenshot({
        path: `${process.env.TAKA_SCREENSHOTS}/site-cases-${width}.png`,
      });
      await page.locator("#plugins").screenshot({
        path: `${process.env.TAKA_SCREENSHOTS}/site-plugins-${width}.png`,
      });
    }
  }
});
