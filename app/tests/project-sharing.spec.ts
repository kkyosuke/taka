import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import {
  localOrigin,
  loginByAPI,
  submitEmailCode,
} from "./task-client";
import { readable } from "./contrast";
import { capture } from "./workflow";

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

    // User A opens Project Management -> Project Detail -> Share tab
    await pageA.goto("/app#projects");
    const sharedLink = pageA.getByRole("link", { name: /共有デザイン案/ });
    await expect(sharedLink).toBeVisible();
    await sharedLink.click();

    const detailA = pageA.locator("#project-detail");
    await expect(detailA).toBeVisible();
    await expect(pageA.locator(".settings-detail-head h1")).toHaveText("共有デザイン案");
    await detailA.getByRole("tab", { name: /^共有/ }).click();
    const sharePanelA = detailA.locator("#project-panel-share");
    await expect(sharePanelA.getByText("あなたの権限")).toBeVisible();

    // Operate mountBoardChoices combobox with keyboard & mouse (AGENTS.md requirement)
    const emailRoleCombo = sharePanelA.getByRole("combobox", {
      name: "招待する権限",
    });
    await expect(emailRoleCombo).toBeVisible();
    await emailRoleCombo.focus();
    await pageA.keyboard.press("Enter");
    await pageA.keyboard.press("ArrowDown"); // 編集者 -> 管理者
    await pageA.keyboard.press("Enter");
    await expect(emailRoleCombo).toHaveAttribute("data-value", "admin");

    // Send email invite to User B
    await sharePanelA
      .getByLabel("メールアドレス")
      .fill("share-ui-b@example.test");
    await sharePanelA.getByRole("button", { name: "招待を送る" }).click();
    const issuedCode = sharePanelA.locator(".s-share-issued code");
    await expect(issuedCode).toBeVisible();
    const emailInviteUrl = (await issuedCode.textContent())!.trim();
    expect(emailInviteUrl).toContain("/invite/inv_");

    // Switch to invite link tab and create a viewer invite link using combobox click
    await sharePanelA.getByRole("tab", { name: "招待リンクを発行" }).click();
    const linkLimitCombo = sharePanelA.getByRole("combobox", {
      name: "利用回数上限",
    });
    await linkLimitCombo.click();
    await pageA.getByRole("option", { name: "5回" }).click();
    await expect(linkLimitCombo).toHaveAttribute("data-value", "5");
    await sharePanelA.getByRole("button", { name: "招待リンクを発行" }).click();
    await expect(
      sharePanelA.getByText("有効な招待リンク"),
    ).toBeVisible();

    await capture(pageA, "sharing-detail-1280");
    await pageA.setViewportSize({ width: 390, height: 844 });
    await capture(pageA, "sharing-detail-390");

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

    // User A sees member count in list & detail, changes User B's role to viewer via combobox, and verifies persistence
    await pageA.setViewportSize({ width: 1280, height: 800 });
    await pageA.goto("/app#projects");
    await pageA.reload();
    await expect(sharedLink).toContainText("共有 2人");
    await sharedLink.click();
    await detailA.getByRole("tab", { name: /^共有/ }).click();
    const memberRoleCombo = sharePanelA
      .locator("[data-member-row]")
      .getByRole("combobox", { name: "share-ui-bの権限" });
    await expect(memberRoleCombo).toHaveAttribute("data-value", "admin");
    await memberRoleCombo.click();
    await pageA.getByRole("option", { name: "閲覧者" }).click();
    await expect(memberRoleCombo).toHaveAttribute("data-value", "viewer");

    // Reload directly on #project/<id>/share and verify saved role persists
    await pageA.reload();
    await expect(
      sharePanelA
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

    // User B opens Project Management -> sees shared section -> Project Detail (read-only 基本情報) -> Share tab -> leaves project
    await pageB.goto("/app#projects");
    await expect(
      pageB.getByRole("heading", { name: "共有されているプロジェクト" }),
    ).toBeVisible();
    await pageB.getByRole("link", { name: /共有デザイン案/ }).click();
    const detailB = pageB.locator("#project-detail");
    await expect(detailB).toBeVisible();
    await expect(detailB.locator(".project-readonly-card")).toBeVisible();
    await expect(detailB.getByRole("tab", { name: "基本情報" })).toHaveAttribute("aria-selected", "true");
    await detailB.getByRole("tab", { name: /^共有/ }).click();
    const sharePanelB = detailB.locator("#project-panel-share");
    await expect(sharePanelB.getByText("あなたの権限")).toBeVisible();
    pageB.once("dialog", (d) => d.accept());
    await sharePanelB
      .getByRole("button", { name: "このプロジェクトから退出する" })
      .click();
    await expect(pageB).toHaveURL(/#projects$/);
    await expect(
      pageB.getByRole("link", { name: /共有デザイン案/ }),
    ).toHaveCount(0);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});

test.describe("タッチ操作のプロジェクト詳細共有タブ", () => {
  test.use({ isMobile: true, hasTouch: true });

  test("タッチでプロジェクト詳細の共有タブと選択欄を操作できる", async ({ page }) => {
    await loginByAPI(page.request, "share-touch@example.test");
    const headers = { origin: localOrigin() };
    await page.request.post("/api/tasks/projects", {
      headers,
      data: { name: "タッチ共有確認", color: "#205bda" },
    });
    await page.goto("/app#projects");
    await page.getByRole("link", { name: /タッチ共有確認/ }).tap();
    const detail = page.locator("#project-detail");
    await expect(detail).toBeVisible();
    await detail.getByRole("tab", { name: /^共有/ }).tap();
    const combo = detail.locator("#project-panel-share").getByRole("combobox", { name: "招待する権限" });
    await expect(combo).toBeVisible();
    await combo.tap();
    await page.getByRole("option", { name: "閲覧者" }).tap();
    await expect(combo).toHaveAttribute("data-value", "viewer");
  });
});

test("プロジェクト詳細の共有タブは共通スケルトンで CLS を抑え、タブ切替と招待リンク維持が PC・モバイル両配色で動作する", async ({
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

  await page.addInitScript(() => {
    (window as unknown as { __cls?: number }).__cls = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { hadRecentInput?: boolean; value?: number })[]) {
        if (!entry.hadRecentInput) {
          (window as unknown as { __cls: number }).__cls += entry.value || 0;
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  });

  // PC (1280x820) でプロジェクト詳細の3タブと共有読み込みスケルトン・招待タブ切替を検証
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto("/app#projects");

  const gate = Promise.withResolvers<void>();
  await page.route(`**/api/tasks/projects/${proj.id}/sharing`, async (route) => {
    await gate.promise;
    await route.continue();
  });

  await page.getByRole("link", { name: /UI改善テスト/ }).click();
  const detail = page.locator("#project-detail");
  await expect(detail).toBeVisible();

  // Keyboard ArrowRight switches Project Detail tab from 編集 -> 共有
  const editTab = detail.getByRole("tab", { name: "編集" });
  const shareTab = detail.getByRole("tab", { name: /^共有/ });
  const notifyTab = detail.getByRole("tab", { name: "通知設定" });
  await expect(editTab).toHaveAttribute("aria-selected", "true");
  await editTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(shareTab).toBeFocused();
  await expect(shareTab).toHaveAttribute("aria-selected", "true");

  const sharePanel = detail.locator("#project-panel-share");
  await expect(sharePanel.getByText("共有設定を読み込んでいます…")).toBeVisible();
  await expect(sharePanel.locator(".taka-sk.s-share-skeleton-block")).toHaveCount(2);
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-detail-share-loading-desktop-1280.png` });
  }

  await page.evaluate(() => {
    (window as unknown as { __cls: number }).__cls = 0;
  });
  gate.resolve();
  await page.unrouteAll({ behavior: "wait" });
  await expect(sharePanel.getByText("あなたの権限")).toBeVisible();

  // CLS stayed below 0.001 during inline share panel hydration
  const cls = await page.evaluate(
    () =>
      new Promise<number>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => resolve((window as unknown as { __cls?: number }).__cls ?? 0)),
        ),
      ),
  );
  expect(cls).toBeLessThan(0.001);

  // 「メールで招待」と「招待リンクを発行」のタブ切替
  const emailTab = sharePanel.getByRole("tab", { name: "メールで招待" });
  const linkTab = sharePanel.getByRole("tab", { name: "招待リンクを発行" });
  const emailPanel = sharePanel.locator("#share-panel-email");
  const linkPanel = sharePanel.locator("#share-panel-link");
  await expect(emailTab).toHaveAttribute("aria-selected", "true");
  await expect(linkTab).toHaveAttribute("aria-selected", "false");
  await expect(emailPanel).toBeVisible();
  await expect(linkPanel).toBeHidden();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-detail-share-email-desktop-1280.png` });
  }

  await emailTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(linkTab).toBeFocused();
  await expect(linkTab).toHaveAttribute("aria-selected", "true");
  await expect(emailPanel).toBeHidden();
  await expect(linkPanel).toBeVisible();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-detail-share-link-desktop-1280.png` });
  }

  // 招待リンク発行後も招待リンクタブが維持されること
  await sharePanel.getByRole("button", { name: "招待リンクを発行" }).click();
  await expect(sharePanel.getByText("有効な招待リンク")).toBeVisible();
  await expect(sharePanel.getByRole("tab", { name: "招待リンクを発行" })).toHaveAttribute("aria-selected", "true");

  // 通知設定タブも同一画面内で切り替えられること
  await notifyTab.click();
  await expect(detail.locator("#project-panel-notify")).toBeVisible();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-detail-notify-desktop-1280.png` });
  }

  // モバイル (390x844 ライト & ダーク) 確認とスクリーンショット
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light", sky: "off" }));
  });
  await page.goto(`/app#project/${proj.id}/share`);
  await expect(sharePanel.getByText("あなたの権限")).toBeVisible();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-detail-share-mobile-light-390.png` });
  }

  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark", sky: "off" }));
  });
  await page.reload();
  await expect(sharePanel.getByText("あなたの権限")).toBeVisible();
  await sharePanel.getByRole("tab", { name: "招待リンクを発行" }).click();
  await expect(sharePanel.locator("#share-panel-link")).toBeVisible();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-detail-share-mobile-dark-390.png` });
  }
  await detail.getByRole("tab", { name: "通知設定" }).click();
  await expect(detail.locator("#project-panel-notify")).toBeVisible();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-detail-notify-mobile-dark-390.png` });
  }
});

test("プロジェクト詳細の共有タブにプラン利用枠が表示され、無料上限（2名・1件）到達時に上限案内バナーとプラン画面導線が動く", async ({
  playwright,
  browser,
}) => {
  const origin = localOrigin();
  const headers = { origin };
  const apiOpts = {
    baseURL: origin,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.79" },
  };
  const ownerCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.79" },
  });
  const m1Req = await playwright.request.newContext(apiOpts);
  const m2Req = await playwright.request.newContext(apiOpts);
  try {
    const page = await ownerCtx.newPage();
    await loginByAPI(page.request, "share-quota-owner@example.test");
    await loginByAPI(m1Req, "share-quota-m1@example.test");
    await loginByAPI(m2Req, "share-quota-m2@example.test");

    const proj1 = (await (
      await page.request.post("/api/tasks/projects", {
        headers,
        data: { name: "上限確認PJ1", color: "#205bda" },
      })
    ).json()) as { id: string };
    const proj2 = (await (
      await page.request.post("/api/tasks/projects", {
        headers,
        data: { name: "上限確認PJ2", color: "#0f766e" },
      })
    ).json()) as { id: string };

    // Add 2 members to proj1 to reach Free limit (2/2 members, 1/1 shared project).
    const link = (await (
      await page.request.post(`/api/tasks/projects/${proj1.id}/invite-links`, {
        headers,
        data: { role: "editor", maxUses: 5 },
      })
    ).json()) as { url: string };
    const tok = link.url.split("/invite/")[1]!;
    expect((await m1Req.post("/api/tasks/invitations/accept", { headers, data: { token: tok } })).status()).toBe(200);
    expect((await m2Req.post("/api/tasks/invitations/accept", { headers, data: { token: tok } })).status()).toBe(200);

    // 3rd invite on proj1 and 1st invite on proj2 return 429.
    expect(
      (
        await page.request.post(`/api/tasks/projects/${proj1.id}/invitations`, {
          headers,
          data: { email: "share-quota-m3@example.test", role: "viewer" },
        })
      ).status(),
    ).toBe(429);
    expect(
      (
        await page.request.post(`/api/tasks/projects/${proj2.id}/invite-links`, {
          headers,
          data: { role: "viewer" },
        })
      ).status(),
    ).toBe(429);

    // UI shows quota readout & limit banner with #plan link inside #project-panel-share on both desktop & mobile.
    await page.goto(`/app#project/${proj1.id}/share`);
    const sharePanel = page.locator("#project-panel-share");
    await expect(sharePanel).toBeVisible();
    await expect(sharePanel.locator("[data-share-quota]")).toContainText("共有メンバー 2 / 2名");
    await expect(sharePanel.locator("[data-share-quota]")).toContainText("共有プロジェクト 1 / 1件");
    const banner = sharePanel.locator(".s-share-limit-banner");
    await expect(banner).toBeVisible();
    await banner.scrollIntoViewIfNeeded();
    await readable(banner);
    if (process.env.TAKA_EVIDENCE_DIR) {
      await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/share-quota-limit-desktop-1280.png` });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await banner.scrollIntoViewIfNeeded();
    if (process.env.TAKA_EVIDENCE_DIR) {
      await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/share-quota-limit-mobile-390.png` });
    }
    await banner.getByRole("link", { name: "プランを変更" }).click();
    await expect(page).toHaveURL(/#plan$/);
  } finally {
    await ownerCtx.close();
    await m1Req.dispose();
    await m2Req.dispose();
  }
});
