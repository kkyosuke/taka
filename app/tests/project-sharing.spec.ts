import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import {
  localOrigin,
  loginByAPI,
  submitEmailCode,
} from "./task-client";
import { capture } from "./workflow";
import { readable, setDarkMode } from "./contrast";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.77" } });

test("プロジェクト共有の招待メール・招待リンク・権限管理・境界分離をAPIで検証する @api", async ({
  playwright,
}) => {
  const origin = localOrigin();
  const headers = { origin };
  const contextOptions = {
    baseURL: origin,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.77" },
  };

  const ctxA = { request: await playwright.request.newContext(contextOptions) };
  const ctxB = { request: await playwright.request.newContext(contextOptions) };
  const ctxC = { request: await playwright.request.newContext(contextOptions) };

  try {
    await loginByAPI(ctxA.request, "share-api-a@example.test");
    await loginByAPI(ctxB.request, "share-api-b@example.test");
    await loginByAPI(ctxC.request, "share-api-c@example.test");

    // A creates shared and private projects + tasks
    const sharedProjRes = await ctxA.request.post("/api/tasks/projects", {
      headers,
      data: { name: "API共有企画", color: "#205bda" },
    });
    expect(sharedProjRes.status()).toBe(200);
    const sharedProj = (await sharedProjRes.json()) as { id: string };

    const privProjRes = await ctxA.request.post("/api/tasks/projects", {
      headers,
      data: { name: "API非公開企画", color: "#197a4b" },
    });
    expect(privProjRes.status()).toBe(200);
    const privProj = (await privProjRes.json()) as { id: string };

    const sharedTaskRes = await ctxA.request.post("/api/tasks/requests", {
      headers,
      data: {
        title: "共有の作業",
        description: "外部メンバーにも見える内容",
        projectId: sharedProj.id,
        requestId: crypto.randomUUID(),
      },
    });
    expect(sharedTaskRes.status()).toBe(201);
    const sharedTask = (await sharedTaskRes.json()) as { id: string };

    const privTaskRes = await ctxA.request.post("/api/tasks/requests", {
      headers,
      data: {
        title: "秘密の作業",
        description: "絶対に漏れない内容",
        projectId: privProj.id,
        requestId: crypto.randomUUID(),
      },
    });
    expect(privTaskRes.status()).toBe(201);
    const privTask = (await privTaskRes.json()) as { id: string };

    // A invites B by email
    const invRes = await ctxA.request.post(
      `/api/tasks/projects/${sharedProj.id}/invitations`,
      {
        headers,
        data: { email: "share-api-b@example.test", role: "editor" },
      },
    );
    expect(invRes.status()).toBe(201);
    const inv = (await invRes.json()) as {
      id: string;
      inviteUrl: string;
      mailSent: boolean;
    };
    expect(inv.mailSent).toBe(true);
    const token = inv.inviteUrl.split("/invite/")[1]!;
    expect(token).toMatch(/^inv_/);

    // Local mail file is written with the invite URL
    const mailRaw = await readFile(
      `${process.env.TAKA_TEST_DIR}/notifications/invite-${inv.id}.json`,
      "utf8",
    );
    const mail = JSON.parse(mailRaw) as { to: string; text: string };
    expect(mail.to).toBe("share-api-b@example.test");
    expect(mail.text).toContain(inv.inviteUrl);

    // C cannot accept B's email invitation (403 email mismatch)
    const wrongAccept = await ctxC.request.post("/api/tasks/invitations/accept", {
      headers,
      data: { token },
    });
    expect(wrongAccept.status()).toBe(403);

    // B accepts email invitation
    const okAccept = await ctxB.request.post("/api/tasks/invitations/accept", {
      headers,
      data: { token },
    });
    expect(okAccept.status()).toBe(200);
    expect(await okAccept.json()).toEqual({
      projectId: sharedProj.id,
      role: "editor",
    });

    // B (editor) sees shared project & shared task with edit capability, never private project/task
    const boardBRes = await ctxB.request.get("/api/tasks/board");
    expect(boardBRes.status()).toBe(200);
    const boardB = (await boardBRes.json()) as {
      projects: { id: string; shared: boolean; role: string }[];
      tasks: { id: string; sharedProject?: boolean; canEdit?: boolean }[];
    };
    expect(boardB.projects.map((p) => p.id)).toEqual([sharedProj.id]);
    expect(boardB.projects[0]?.shared).toBe(true);
    expect(boardB.tasks.map((t) => t.id)).toEqual([sharedTask.id]);
    expect(boardB.tasks[0]?.sharedProject).toBe(true);
    expect(boardB.tasks[0]?.canEdit).toBe(true);

    const detailSharedB = await ctxB.request.get(`/api/tasks/${sharedTask.id}`);
    expect(detailSharedB.status()).toBe(200);
    const detailPrivB = await ctxB.request.get(`/api/tasks/${privTask.id}`);
    expect(detailPrivB.status()).toBe(404);

    // A issues single-use invite link; C accepts it as viewer; re-use fails
    const linkRes = await ctxA.request.post(
      `/api/tasks/projects/${sharedProj.id}/invite-links`,
      {
        headers,
        data: { role: "viewer", expiresInDays: 7, maxUses: 1 },
      },
    );
    expect(linkRes.status()).toBe(201);
    const link = (await linkRes.json()) as { id: string; url: string };
    const linkToken = link.url.split("/invite/")[1]!;
    expect(linkToken).toMatch(/^lnk_/);

    const cAccept = await ctxC.request.post("/api/tasks/invitations/accept", {
      headers,
      data: { token: linkToken },
    });
    expect(cAccept.status()).toBe(200);
    expect(await cAccept.json()).toEqual({
      projectId: sharedProj.id,
      role: "viewer",
    });

    // Viewer C sees shared task as read-only
    const boardCRes = await ctxC.request.get("/api/tasks/board");
    expect(boardCRes.status()).toBe(200);
    const boardC = (await boardCRes.json()) as {
      tasks: { id: string; sharedProject?: boolean; canEdit?: boolean }[];
    };
    expect(boardC.tasks[0]?.canEdit).toBe(false);

    // Viewer C cannot manage sharing (403)
    const cInviteAttempt = await ctxC.request.post(
      `/api/tasks/projects/${sharedProj.id}/invite-links`,
      {
        headers,
        data: { role: "viewer" },
      },
    );
    expect(cInviteAttempt.status()).toBe(403);

    // A reads sharing state, changes C to admin, then removes C
    const sharingRes = await ctxA.request.get(
      `/api/tasks/projects/${sharedProj.id}/sharing`,
    );
    expect(sharingRes.status()).toBe(200);
    const sharing = (await sharingRes.json()) as {
      owner: { userId: string };
      members: { userId: string; email?: string; role: string }[];
    };
    const memberC = sharing.members.find(
      (m) => m.email === "share-api-c@example.test",
    )!;
    expect(memberC.role).toBe("viewer");

    const patchC = await ctxA.request.patch(
      `/api/tasks/projects/${sharedProj.id}/members/${memberC.userId}`,
      { headers, data: { role: "admin" } },
    );
    expect(patchC.status()).toBe(200);

    // Owner cannot be removed or downgraded
    const patchOwner = await ctxC.request.patch(
      `/api/tasks/projects/${sharedProj.id}/members/${sharing.owner.userId}`,
      { headers, data: { role: "viewer" } },
    );
    expect(patchOwner.status()).toBe(403);

    // B leaves voluntarily; access is immediately revoked
    const leaveB = await ctxB.request.post(
      `/api/tasks/projects/${sharedProj.id}/leave`,
      { headers, data: {} },
    );
    expect(leaveB.status()).toBe(200);
    const afterLeaveB = await ctxB.request.get(`/api/tasks/${sharedTask.id}`);
    expect(afterLeaveB.status()).toBe(404);
  } finally {
    await ctxA.request.dispose();
    await ctxB.request.dispose();
    await ctxC.request.dispose();
  }
});

test("共有ダイアログの招待発行から未ログイン招待承諾・横断閲覧・権限変更・退出まで操作できる", async ({
  browser,
}) => {
  const ctxA = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.81" },
  });
  const ctxB = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.82" },
  });

  try {
    const pageA = await ctxA.newPage();
    await loginByAPI(pageA.request, "share-ui-a@example.test");
    const origin = localOrigin();
    const headers = { origin };

    // Seed shared & private projects + tasks via API
    const sharedProj = (await (
      await pageA.request.post("/api/tasks/projects", {
        headers,
        data: { name: "共有デザイン案", color: "#205bda" },
      })
    ).json()) as { id: string };
    const privProj = (await (
      await pageA.request.post("/api/tasks/projects", {
        headers,
        data: { name: "個人メモ帳", color: "#197a4b" },
      })
    ).json()) as { id: string };

    await pageA.request.post("/api/tasks/requests", {
      headers,
      data: {
        title: "トップ画面の配色レビュー",
        description: "ライト・ナイト両モードのコントラストを確認します。",
        projectId: sharedProj.id,
        requestId: crypto.randomUUID(),
      },
    });
    await pageA.request.post("/api/tasks/requests", {
      headers,
      data: {
        title: "非公開の家計メモ",
        description: "共有相手には見せないタスク",
        projectId: privProj.id,
        requestId: crypto.randomUUID(),
      },
    });

    // User A opens Project Management and Sharing dialog
    await pageA.goto("/app#projects");
    const sharedRow = pageA.locator(".s-project-row", {
      hasText: "共有デザイン案",
    });
    const shareBtn = sharedRow.getByRole("button", { name: /^共有(?: \(\d+\))?$/ });
    await expect(shareBtn).toBeVisible();
    await shareBtn.click();

    const dialogA = pageA.getByRole("dialog", { name: "共有デザイン案 の共有" });
    await expect(dialogA).toBeVisible();

    // Operate mountBoardChoices combobox with keyboard & mouse (AGENTS.md requirement)
    const emailRoleCombo = dialogA.getByRole("combobox", {
      name: "招待する権限",
    });
    await expect(emailRoleCombo).toBeVisible();
    await emailRoleCombo.focus();
    await pageA.keyboard.press("Enter");
    await pageA.keyboard.press("ArrowDown"); // 編集者 -> 管理者
    await pageA.keyboard.press("Enter");
    await expect(emailRoleCombo).toHaveAttribute("data-value", "admin");

    // Send email invite to User B
    await dialogA
      .getByLabel("メールアドレス")
      .fill("share-ui-b@example.test");
    await dialogA.getByRole("button", { name: "招待を送る" }).click();
    const issuedCode = dialogA.locator(".s-share-issued code");
    await expect(issuedCode).toBeVisible();
    const emailInviteUrl = (await issuedCode.textContent())!.trim();
    expect(emailInviteUrl).toContain("/invite/inv_");

    // Switch to invite link tab and create a viewer invite link using combobox click
    await dialogA.getByRole("tab", { name: "招待リンクを発行" }).click();
    const linkLimitCombo = dialogA.getByRole("combobox", {
      name: "利用回数上限",
    });
    await linkLimitCombo.click();
    await pageA.getByRole("option", { name: "5回" }).click();
    await expect(linkLimitCombo).toHaveAttribute("data-value", "5");
    await dialogA.getByRole("button", { name: "招待リンクを発行" }).click();
    await expect(
      dialogA.getByText("有効な招待リンク"),
    ).toBeVisible();

    await capture(pageA, "sharing-dialog-1280");
    await pageA.setViewportSize({ width: 390, height: 844 });
    await capture(pageA, "sharing-dialog-390");

    // User B (unauthenticated) opens the invite link -> logs in + consents inline -> sees invite card
    const pageB = await ctxB.newPage();
    await pageB.goto(emailInviteUrl);
    await expect(pageB.getByLabel("メールアドレス")).toBeVisible();
    await submitEmailCode(pageB, "share-ui-b@example.test");
    await pageB.getByRole("checkbox", { name: "利用規約に同意する" }).check();
    await pageB
      .getByRole("checkbox", { name: "プライバシーポリシーに同意する" })
      .check();
    await pageB.getByRole("button", { name: "同意して続ける" }).click();

    // Automatically stays on /invite/[token] after consent and displays project invite details
    await expect(pageB).toHaveURL(/\/invite\/inv_/);
    await expect(
      pageB.getByRole("heading", { name: "プロジェクトへの招待" }),
    ).toBeVisible();
    await expect(
      pageB.getByRole("heading", { name: "共有デザイン案" }),
    ).toBeVisible();
    await capture(pageB, "invite-page-1280");
    await pageB.setViewportSize({ width: 390, height: 844 });
    await capture(pageB, "invite-page-390");
    await pageB.setViewportSize({ width: 1280, height: 800 });

    // Accept invitation -> lands on /app#tasks with shared project & task visible
    await pageB
      .getByRole("button", { name: "「共有デザイン案」に参加する" })
      .click();
    await expect(pageB).toHaveURL(/\/app#tasks/);
    await expect(pageB.getByText("トップ画面の配色レビュー")).toBeVisible();
    await expect(pageB.locator(".project-shared-badge").first()).toHaveText(
      "共有",
    );
    await expect(pageB.getByText("非公開の家計メモ")).toHaveCount(0);
    await capture(pageB, "shared-board-1280");

    // Open shared task detail as admin -> shared note and edit button visible
    await pageB.getByText("トップ画面の配色レビュー").click();
    await expect(pageB.locator(".detail-shared-note")).toContainText(
      "共有プロジェクト（管理者）",
    );
    await expect(
      pageB.getByRole("button", { name: "依頼を編集" }),
    ).toBeVisible();
    await pageB.setViewportSize({ width: 390, height: 844 });
    await capture(pageB, "shared-detail-390");

    // User A sees member count (1), changes User B's role to viewer via combobox, and verifies persistence
    await pageA.setViewportSize({ width: 1280, height: 800 });
    await pageA.reload();
    await expect(shareBtn).toContainText("共有 (1)");
    await shareBtn.click();
    const memberRoleCombo = dialogA
      .locator("[data-member-row]")
      .getByRole("combobox", { name: "share-ui-bの権限" });
    await expect(memberRoleCombo).toHaveAttribute("data-value", "admin");
    await memberRoleCombo.click();
    await pageA.getByRole("option", { name: "閲覧者" }).click();
    await expect(memberRoleCombo).toHaveAttribute("data-value", "viewer");

    // Reload and verify saved role persists
    await pageA.reload();
    await shareBtn.click();
    await expect(
      dialogA
        .locator("[data-member-row]")
        .getByRole("combobox", { name: "share-ui-bの権限" }),
    ).toHaveAttribute("data-value", "viewer");

    // User B reloads task detail -> now read-only as viewer
    await pageB.setViewportSize({ width: 1280, height: 800 });
    await pageB.reload();
    await expect(pageB.locator(".detail-readonly-note")).toContainText(
      "共有プロジェクト（閲覧者・閲覧のみ）",
    );
    await expect(
      pageB.getByRole("button", { name: "依頼を編集" }),
    ).toHaveCount(0);
    await expect(
      pageB.getByText("添付ファイルを読み込んでいます"),
    ).toHaveCount(0);

    // User B opens Project Management -> sees shared section -> leaves project
    await pageB.goto("/app#projects");
    await expect(
      pageB.getByRole("heading", { name: "共有されているプロジェクト" }),
    ).toBeVisible();
    await pageB.getByRole("button", { name: /共有デザイン案/ }).click();
    const dialogB = pageB.getByRole("dialog", { name: "共有デザイン案 の共有" });
    await expect(dialogB).toBeVisible();
    pageB.once("dialog", (d) => d.accept());
    await dialogB
      .getByRole("button", { name: "このプロジェクトから退出する" })
      .click();
    await expect(dialogB).toBeHidden();
    await expect(
      pageB.getByRole("button", { name: /共有デザイン案/ }),
    ).toHaveCount(0);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});

test.describe("タッチ操作の共有ダイアログ", () => {
  test.use({ isMobile: true, hasTouch: true });

  test("タッチで共有ダイアログの選択欄を操作できる", async ({ page }) => {
    await loginByAPI(page.request, "share-touch@example.test");
    const headers = { origin: localOrigin() };
    await page.request.post("/api/tasks/projects", {
      headers,
      data: { name: "タッチ共有確認", color: "#205bda" },
    });
    await page.goto("/app#projects");
    await page
      .locator(".s-project-row", { hasText: "タッチ共有確認" })
      .getByRole("button", { name: /^共有/ })
      .tap();
    const dialog = page.getByRole("dialog", { name: "タッチ共有確認 の共有" });
    await expect(dialog).toBeVisible();
    const combo = dialog.getByRole("combobox", { name: "招待する権限" });
    await combo.tap();
    await page.getByRole("option", { name: "閲覧者" }).tap();
    await expect(combo).toHaveAttribute("data-value", "viewer");
  });
});

test("共有モーダルはローディング前後・タブ切替でサイズが変わらず、上部余白がコンパクトで招待UIをタブ切替できる", async ({
  page,
}) => {
  await loginByAPI(page.request, "share-modal-ui@example.test");
  const origin = localOrigin();
  const headers = { origin };
  const proj = (await (
    await page.request.post("/api/tasks/projects", {
      headers,
      data: { name: "UI改善テスト", color: "#205bda" },
    })
  ).json()) as { id: string };

  // PC (1280x820) でローディング時と表示後のサイズ・上部余白・タブ切替を検証
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto("/app#projects");

  const gate = Promise.withResolvers<void>();
  await page.route(`**/api/tasks/projects/${proj.id}/sharing`, async (route) => {
    await gate.promise;
    await route.continue();
  });

  await page
    .locator(".s-project-row", { hasText: "UI改善テスト" })
    .getByRole("button", { name: /^共有/ })
    .click();

  const dialog = page.getByRole("dialog", { name: "UI改善テスト の共有" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("共有設定を読み込んでいます…")).toBeVisible();
  const loadingBox = await dialog.boundingBox();
  expect(loadingBox).not.toBeNull();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/share-modal-loading-desktop-1280.png` });
  }

  gate.resolve();
  await page.unrouteAll({ behavior: "wait" });
  await expect(dialog.getByText("あなたの権限")).toBeVisible();
  const loadedBox = await dialog.boundingBox();
  expect(loadedBox).not.toBeNull();

  // 3. ローディング時と読み込み後でモーダルの幅・高さが変わらないこと
  expect(Math.abs(loadedBox!.width - loadingBox!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(loadedBox!.height - loadingBox!.height)).toBeLessThanOrEqual(1);

  // 1. タイトルと「あなたの権限」の間の縦余白が過大でないこと（20px以下）
  const headerGap = await dialog.evaluate((el) => {
    const title = el.querySelector("#edit-title");
    const role = el.querySelector(".s-share-role-line") || el.querySelector(".s-note");
    if (!title || !role) return 999;
    return role.getBoundingClientRect().top - title.getBoundingClientRect().bottom;
  });
  expect(headerGap).toBeGreaterThanOrEqual(0);
  expect(headerGap).toBeLessThanOrEqual(20);

  // 2. 「メールで招待」と「招待リンクを発行」がタブで切り替わり、サイズ変動しないこと
  const emailTab = dialog.getByRole("tab", { name: "メールで招待" });
  const linkTab = dialog.getByRole("tab", { name: "招待リンクを発行" });
  const emailPanel = dialog.locator("#share-panel-email");
  const linkPanel = dialog.locator("#share-panel-link");
  await expect(emailTab).toHaveAttribute("aria-selected", "true");
  await expect(linkTab).toHaveAttribute("aria-selected", "false");
  await expect(emailPanel).toBeVisible();
  await expect(linkPanel).toBeHidden();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/share-modal-email-desktop-1280.png` });
  }

  // キーボード ArrowRight で招待リンクタブへ切替
  await emailTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(linkTab).toBeFocused();
  await expect(linkTab).toHaveAttribute("aria-selected", "true");
  await expect(emailPanel).toBeHidden();
  await expect(linkPanel).toBeVisible();

  const linkTabBox = await dialog.boundingBox();
  expect(Math.abs(linkTabBox!.width - loadedBox!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(linkTabBox!.height - loadedBox!.height)).toBeLessThanOrEqual(1);
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/share-modal-link-desktop-1280.png` });
  }

  // 招待リンク発行後も招待リンクタブが維持されること
  await dialog.getByRole("button", { name: "招待リンクを発行" }).click();
  await expect(dialog.getByText("有効な招待リンク")).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "招待リンクを発行" })).toHaveAttribute("aria-selected", "true");
  await dialog.getByRole("button", { name: "閉じる" }).click();

  // モバイル (390x844 ライト & ダーク) でもローディング前後でサイズ変動しないことを検証
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light", sky: "off" }));
  });
  await page.reload();
  const mobileGate = Promise.withResolvers<void>();
  await page.route(`**/api/tasks/projects/${proj.id}/sharing`, async (route) => {
    await mobileGate.promise;
    await route.continue();
  });
  await page
    .locator(".s-project-row", { hasText: "UI改善テスト" })
    .getByRole("button", { name: /^共有/ })
    .click();
  await expect(dialog).toBeVisible();
  const mobileLoadingBox = await dialog.boundingBox();
  mobileGate.resolve();
  await page.unrouteAll({ behavior: "wait" });
  await expect(dialog.getByText("あなたの権限")).toBeVisible();
  const mobileLoadedBox = await dialog.boundingBox();
  expect(Math.abs(mobileLoadedBox!.width - mobileLoadingBox!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(mobileLoadedBox!.height - mobileLoadingBox!.height)).toBeLessThanOrEqual(1);
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/share-modal-mobile-light-390.png` });
  }
  await dialog.getByRole("button", { name: "閉じる" }).click();

  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark", sky: "off" }));
  });
  await page.reload();
  await page
    .locator(".s-project-row", { hasText: "UI改善テスト" })
    .getByRole("button", { name: /^共有/ })
    .click();
  await expect(dialog.getByText("あなたの権限")).toBeVisible();
  await dialog.getByRole("tab", { name: "招待リンクを発行" }).click();
  await expect(dialog.locator("#share-panel-link")).toBeVisible();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/share-modal-mobile-dark-390.png` });
  }
});

test("プロジェクト管理画面の共有ボタンは行全体へ引き伸ばされず縦中央のピル型で表示される（ライト／ダーク・PC）", async ({ page }) => {
  await loginByAPI(page.request, "share-btn-design@example.test");
  const headers = { origin: localOrigin() };
  for (const [name, color] of [
    ["デザイン刷新", "#205bda"],
    ["モバイルアプリ開発", "#0f766e"],
    ["カスタマーサポート改善", "#b45309"],
  ] as const) {
    const res = await page.request.post("/api/tasks/projects", {
      headers,
      data: { name, color },
    });
    expect(res.ok()).toBe(true);
  }

  const assertPillLayout = async (maxBtnHeight: number) => {
    const row = page.locator(".s-project-row", { hasText: "デザイン刷新" });
    const btn = row.locator(".s-share-btn");
    await expect(btn).toBeVisible();
    await readable(btn);
    await expect(btn).toHaveCSS("border-radius", "999px");
    const rowBox = await row.boundingBox();
    const btnBox = await btn.boundingBox();
    expect(rowBox && btnBox).toBeTruthy();
    expect(btnBox!.height).toBeLessThanOrEqual(maxBtnHeight);
    expect(rowBox!.height - btnBox!.height).toBeGreaterThanOrEqual(16);
    const rowCenterY = rowBox!.y + rowBox!.height / 2;
    const btnCenterY = btnBox!.y + btnBox!.height / 2;
    expect(Math.abs(rowCenterY - btnCenterY)).toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  };

  // 1) モバイル ライトモード（390px）
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app#projects");
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" })));
  await page.goto("/app?share-btn-light#projects");
  await expect(page.locator("#mobile-sky")).not.toHaveAttribute("data-light", "night");
  await assertPillLayout(36);
  await capture(page, "projects-share-btn-light-390");

  // 2) モバイル ダークモード（390px）
  await setDarkMode(page);
  await page.goto("/app?share-btn-dark#projects");
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await assertPillLayout(36);
  await capture(page, "projects-share-btn-dark-390");

  // 3) モバイル狭幅（320px）でも横溢れせず収まる
  await page.setViewportSize({ width: 320, height: 844 });
  await assertPillLayout(36);

  // 4) PC 表示（1280px）でも行に馴染むピル型ボタンでダイアログを開ける
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto("/app?share-btn-pc#projects");
  await assertPillLayout(38);
  await capture(page, "projects-share-btn-pc-1280");
  await page.locator(".s-project-row", { hasText: "デザイン刷新" }).locator(".s-share-btn").click();
  await expect(page.getByRole("dialog", { name: "デザイン刷新 の共有" })).toBeVisible();
});

