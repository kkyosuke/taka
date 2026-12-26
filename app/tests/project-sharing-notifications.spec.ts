import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { chooseOption } from "./board-choice";
import {
  agentClient,
  localOrigin,
  loginByAPI,
  registerAgent,
} from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.93" } });

const evidenceDir = resolve(process.cwd(), "../docs/pr-evidence/project-sharing-step3");
const captureEvidence = process.env.TAKA_CAPTURE_STEP3_EVIDENCE === "1";

async function saveShot(page: import("@playwright/test").Page, name: string) {
  if (!captureEvidence) return;
  const target = resolve(evidenceDir, name);
  mkdirSync(dirname(target), { recursive: true });
  await page.screenshot({ path: target, fullPage: false });
}

async function joinViaLink(
  ownerReq: { post: Function },
  memberReq: { post: Function },
  projectId: string,
  role: "admin" | "editor" | "viewer",
  headers: Record<string, string>,
) {
  const linkRes = await ownerReq.post(
    `/api/tasks/projects/${projectId}/invite-links`,
    { headers, data: { role, expiresInDays: 7, maxUses: 1 } },
  );
  expect(linkRes.status()).toBe(201);
  const { url } = (await linkRes.json()) as { url: string };
  const token = url.split("/invite/")[1]!;
  const acceptRes = await memberReq.post("/api/tasks/invitations/accept", {
    headers,
    data: { token },
  });
  expect(acceptRes.status()).toBe(200);
}

test("プロジェクト別通知・Todo 設定とバッジ反映を API で検証する @api", async ({
  playwright,
}) => {
  const origin = localOrigin();
  const headers = { origin };
  const contextOptions = {
    baseURL: origin,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.93" },
  };

  const ctxOwner = { request: await playwright.request.newContext(contextOptions) };
  const ctxEditor = { request: await playwright.request.newContext(contextOptions) };
  const ctxViewer = { request: await playwright.request.newContext(contextOptions) };
  const ctxOutsider = { request: await playwright.request.newContext(contextOptions) };

  try {
    await loginByAPI(ctxOwner.request, "step3-api-owner@example.test");
    await loginByAPI(ctxEditor.request, "step3-api-editor@example.test");
    await loginByAPI(ctxViewer.request, "step3-api-viewer@example.test");
    await loginByAPI(ctxOutsider.request, "step3-api-outsider@example.test");

    const agentA = await registerAgent(ctxOwner, "Codex-Step3");
    const aiA = agentClient(ctxOwner, agentA.token);

    const p1Res = await ctxOwner.request.post("/api/tasks/projects", {
      headers,
      data: { name: "製品リリース計画", color: "#205bda" },
    });
    expect(p1Res.status()).toBe(200);
    const p1 = (await p1Res.json()) as { id: string };

    const p2Res = await ctxOwner.request.post("/api/tasks/projects", {
      headers,
      data: { name: "非公開運用", color: "#09977d" },
    });
    expect(p2Res.status()).toBe(200);
    const p2 = (await p2Res.json()) as { id: string };

    await joinViaLink(ctxOwner.request, ctxEditor.request, p1.id, "editor", headers);
    await joinViaLink(ctxOwner.request, ctxViewer.request, p1.id, "viewer", headers);

    // Create a question in p1 and p2 so badgeCount is measurable
    const t1 = (await aiA("", { title: "リリースノート最終確認", projectId: p1.id }, 201)) as { id: string };
    const t1c = (await aiA(`/${t1.id}/claim`, { version: 0, assignedOnly: false })) as { version: number };
    await aiA(`/${t1.id}/questions`, { version: t1c.version, message: "公開時刻を確認してください" });

    const t2 = (await aiA("", { title: "非公開確認", projectId: p2.id }, 201)) as { id: string };
    const t2c = (await aiA(`/${t2.id}/claim`, { version: 0, assignedOnly: false })) as { version: number };
    await aiA(`/${t2.id}/questions`, { version: t2c.version, message: "所有者のみ確認" });

    // 1. Validation & access boundaries
    const emptyPatch = await ctxOwner.request.patch(`/api/tasks/projects/${p1.id}/preferences`, {
      headers,
      data: {},
    });
    expect(emptyPatch.status()).toBe(400);

    const outsiderPatch = await ctxOutsider.request.patch(`/api/tasks/projects/${p1.id}/preferences`, {
      headers,
      data: { emailEnabled: false },
    });
    expect(outsiderPatch.status()).toBe(404);

    const aiPatch = await ctxOwner.request.patch(`/api/tasks/projects/${p1.id}/preferences`, {
      headers: { authorization: `Bearer ${agentA.token}` },
      data: { emailEnabled: false },
    });
    expect(aiPatch.status()).toBe(403);

    // 2. Viewer cannot enable showInTodo (403) but can toggle emailEnabled/pushEnabled
    const viewerBad = await ctxViewer.request.patch(`/api/tasks/projects/${p1.id}/preferences`, {
      headers,
      data: { showInTodo: true },
    });
    expect(viewerBad.status()).toBe(403);

    const viewerOk = await ctxViewer.request.patch(`/api/tasks/projects/${p1.id}/preferences`, {
      headers,
      data: { emailEnabled: false, pushEnabled: false },
    });
    expect(viewerOk.status()).toBe(200);
    expect(await viewerOk.json()).toEqual({
      projectId: p1.id,
      preferences: { showInTodo: false, emailEnabled: false, pushEnabled: false },
    });

    // 3. Owner toggles showInTodo=false -> push/notice badgeCount drops from 2 to 1
    const ownerBadgeBefore = await ctxOwner.request.post("/api/tasks/push/notice", {
      headers,
      data: { endpoint: "https://fcm.googleapis.com/wp/owner-api-check" },
    });
    expect(ownerBadgeBefore.status()).toBe(200);
    expect((await ownerBadgeBefore.json()).badgeCount).toBe(2);

    const ownerPrefOff = await ctxOwner.request.patch(`/api/tasks/projects/${p1.id}/preferences`, {
      headers,
      data: { showInTodo: false, emailEnabled: false },
    });
    expect(ownerPrefOff.status()).toBe(200);
    expect(await ownerPrefOff.json()).toEqual({
      projectId: p1.id,
      preferences: { showInTodo: false, emailEnabled: false, pushEnabled: true },
    });

    const ownerBadgeAfter = await ctxOwner.request.post("/api/tasks/push/notice", {
      headers,
      data: { endpoint: "https://fcm.googleapis.com/wp/owner-api-check" },
    });
    expect((await ownerBadgeAfter.json()).badgeCount).toBe(1);

    // Verify owner's boardSnapshot persists preferences
    const ownerBoard = (await (await ctxOwner.request.get("/api/tasks/board")).json()) as {
      projects: { id: string; preferences?: { showInTodo: boolean; emailEnabled: boolean; pushEnabled: boolean } }[];
    };
    expect(ownerBoard.projects.find((p) => p.id === p1.id)?.preferences).toEqual({
      showInTodo: false,
      emailEnabled: false,
      pushEnabled: true,
    });

    // 4. Editor's badgeCount is independent of owner's opt-out, then drops to 0 when editor opts out
    const editorBadgeBefore = await ctxEditor.request.post("/api/tasks/push/notice", {
      headers,
      data: { endpoint: "https://fcm.googleapis.com/wp/editor-api-check" },
    });
    expect((await editorBadgeBefore.json()).badgeCount).toBe(1);

    const editorPrefOff = await ctxEditor.request.patch(`/api/tasks/projects/${p1.id}/preferences`, {
      headers,
      data: { showInTodo: false },
    });
    expect(editorPrefOff.status()).toBe(200);
    const editorBadgeAfter = await ctxEditor.request.post("/api/tasks/push/notice", {
      headers,
      data: { endpoint: "https://fcm.googleapis.com/wp/editor-api-check" },
    });
    expect((await editorBadgeAfter.json()).badgeCount).toBe(0);
  } finally {
    await ctxOwner.request.dispose();
    await ctxEditor.request.dispose();
    await ctxViewer.request.dispose();
    await ctxOutsider.request.dispose();
  }
});

test("共有プロジェクト別の通知・Todo設定とハヤテ相談導線を PC・スマホで検証する", async ({
  browser,
}) => {
  const origin = localOrigin();
  const headers = { origin };

  const ownerCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.93" },
  });
  const editorCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.93" },
  });
  const viewerMobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.93" },
  });

  try {
    await loginByAPI(ownerCtx.request, "step3-ui-owner@example.test");
    await loginByAPI(editorCtx.request, "step3-ui-editor@example.test");
    await loginByAPI(viewerMobileCtx.request, "step3-ui-viewer@example.test");

    const agentA = await registerAgent(ownerCtx, "Codex-Release");
    const aiA = agentClient(ownerCtx, agentA.token);

    const projRes = await ownerCtx.request.post("/api/tasks/projects", {
      headers,
      data: { name: "製品リリース計画", color: "#205bda" },
    });
    expect(projRes.status()).toBe(200);
    const sharedProj = (await projRes.json()) as { id: string };

    // Add a project instruction so the shared instructions consultation screen is rich
    const ownerBoard = (await (await ownerCtx.request.get("/api/tasks/board")).json()) as {
      boardId: string;
    };
    const instrRes = await ownerCtx.request.patch("/api/tasks/instructions", {
      headers,
      data: {
        boardId: ownerBoard.boardId,
        project_id: sharedProj.id,
        hook: "on_claim",
        version: 0,
        instructions: "リリース前は必ずチェックリストと影響範囲を報告すること。",
      },
    });
    expect(instrRes.status()).toBe(200);

    await joinViaLink(ownerCtx.request, editorCtx.request, sharedProj.id, "editor", headers);
    await joinViaLink(ownerCtx.request, viewerMobileCtx.request, sharedProj.id, "viewer", headers);

    // Editor creates an own project too so #notifications shows both own and shared projects
    const editorOwnRes = await editorCtx.request.post("/api/tasks/projects", {
      headers,
      data: { name: "個人メモ", color: "#09977d" },
    });
    expect(editorOwnRes.status()).toBe(200);

    // AI creates a question task in the shared project
    const task1 = (await aiA(
      "",
      {
        title: "リリースノート最終確認",
        description: "変更点サマリーと告知文のドラフトを確認してください。",
        projectId: sharedProj.id,
      },
      201,
    )) as { id: string };
    const t1Claim = (await aiA(`/${task1.id}/claim`, { version: 0, assignedOnly: false })) as { version: number };
    await aiA(`/${task1.id}/questions`, {
      version: t1Claim.version,
      message: "告知文の公開時刻は 15:00 JST で進めてよいですか？",
    });

    // --- PC 1280px: Editor flow ---
    const editorPage = await editorCtx.newPage();
    await editorPage.addInitScript(() => {
      (window as unknown as { __cls?: number }).__cls = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as (PerformanceEntry & { hadRecentInput?: boolean; value?: number })[]) {
          if (!entry.hadRecentInput) {
            (window as unknown as { __cls: number }).__cls += entry.value || 0;
          }
        }
      }).observe({ type: "layout-shift", buffered: true });
    });

    await editorPage.goto(`${origin}/app#todo`);
    await expect(editorPage.locator("#cards")).toContainText("リリースノート最終確認");
    await expect(editorPage.locator("#badge")).toHaveText("1");

    // Navigate to #notifications and inspect per-project settings
    await editorPage.evaluate(() => {
      (window as unknown as { __cls: number }).__cls = 0;
    });
    await editorPage.goto(`${origin}/app#notifications`);
    const prefSection = editorPage.locator("#project-notification-preferences");
    await expect(prefSection).toBeVisible();
    await expect(prefSection).toContainText("プロジェクト別の通知・Todo 設定");
    await expect(prefSection).toContainText("個人メモ");
    await expect(prefSection).toContainText("製品リリース計画");
    await expect(prefSection.locator(".project-shared-badge")).toHaveText("共有");

    const showSwitch = editorPage.getByRole("switch", { name: "製品リリース計画のTodo に表示" });
    const emailSwitch = editorPage.getByRole("switch", { name: "製品リリース計画のメール通知" });
    await expect(showSwitch).toBeChecked();
    await expect(emailSwitch).toBeChecked();
    await prefSection.scrollIntoViewIfNeeded();
    await saveShot(editorPage, "notifications-editor-pc.png");

    // Toggle showInTodo OFF using keyboard (Space)
    await showSwitch.focus();
    await editorPage.keyboard.press("Space");
    await expect(editorPage.locator("#project-pref-status")).toContainText(
      "「製品リリース計画」のTodo に表示をオフにしました。",
    );
    await expect(showSwitch).not.toBeChecked();

    // Check CLS stayed near zero on #notifications
    const cls = await editorPage.evaluate(
      () =>
        new Promise<number>((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              resolve((window as unknown as { __cls?: number }).__cls ?? 0),
            ),
          ),
        ),
    );
    expect(cls).toBeLessThan(0.001);

    // Reload Todo -> shared question is hidden and badge is empty
    await editorPage.goto(`${origin}/app#todo`);
    await editorPage.reload();
    await expect(editorPage.locator("#cards")).not.toContainText("リリースノート最終確認");
    await expect(editorPage.locator("#badge")).toBeHidden();

    // Re-enable showInTodo from #projects -> Project Detail -> 通知設定 tab
    await editorPage.goto(`${origin}/app#projects`);
    await editorPage.getByRole("link", { name: /製品リリース計画/ }).click();
    const detailPanel = editorPage.locator("#project-detail");
    await expect(detailPanel).toBeVisible();
    await detailPanel.getByRole("tab", { name: "通知設定" }).click();
    const notifyPanel = detailPanel.locator("#project-panel-notify");
    const detailShowSwitch = notifyPanel.getByRole("switch", {
      name: "製品リリース計画のTodo に表示",
    });
    await expect(detailShowSwitch).not.toBeChecked();
    await detailShowSwitch.click();
    await expect(notifyPanel.locator("#project-pref-status")).toContainText(
      "「製品リリース計画」のTodo に表示をオンにしました。",
    );
    await editorPage.getByRole("link", { name: "プロジェクト管理に戻る" }).click();
    await expect(editorPage).toHaveURL(/#projects$/);

    await editorPage.goto(`${origin}/app#todo`);
    await expect(editorPage.locator("#cards")).toContainText("リリースノート最終確認");
    await expect(editorPage.locator("#badge")).toHaveText("1");

    // Open shared task detail -> consult Hayate button is visible and opens Hayate locked to shared project
    await editorPage.goto(`${origin}/app#tasks/${task1.id}`);
    const consultBtn = editorPage.locator("#w02 [data-task-consult]");
    await expect(consultBtn).toBeVisible();
    await consultBtn.click();
    const hayateDialog = editorPage.locator(".hayate-ask[open]");
    await expect(hayateDialog).toBeVisible();
    await expect(hayateDialog).toContainText("製品リリース計画");
    await expect(hayateDialog).toContainText("リリースノート最終確認");
    await saveShot(editorPage, "hayate-shared-task-pc.png");
    await hayateDialog.locator(".ask-close, [data-close], button[aria-label='閉じる']").first().click();
    const discardDialog = editorPage.locator(".draft-discard[open]");
    if (await discardDialog.isVisible().catch(() => false)) {
      await discardDialog.getByRole("button", { name: /破棄/ }).click();
    }
    await expect(hayateDialog).toBeHidden();

    // Shared instructions screen -> consult button is visible for shared project
    await editorPage.goto(`${origin}/app#instructions`);
    await expect(editorPage.locator("#board-instructions")).toBeVisible();
    await chooseOption(
      editorPage.locator("#board-instructions").getByRole("combobox", { name: "適用先" }),
      sharedProj.id,
    );
    const consultOverviewBtn = editorPage.locator("#board-instructions [data-consult-overview]");
    await expect(consultOverviewBtn).toBeVisible();
    await expect(consultOverviewBtn).toBeEnabled();
    await consultOverviewBtn.scrollIntoViewIfNeeded();
    await saveShot(editorPage, "instructions-shared-consult-pc.png");

    // --- Mobile 390px: Viewer flow ---
    const viewerPage = await viewerMobileCtx.newPage();
    await viewerPage.goto(`${origin}/app#notifications`);
    const viewerPrefSection = viewerPage.locator("#project-notification-preferences");
    await expect(viewerPrefSection).toContainText("製品リリース計画");
    const viewerShowSwitch = viewerPage.getByRole("switch", {
      name: "製品リリース計画のTodo に表示",
    });
    const viewerEmailSwitch = viewerPage.getByRole("switch", {
      name: "製品リリース計画のメール通知",
    });
    await expect(viewerShowSwitch).toBeDisabled();
    await expect(viewerShowSwitch).not.toBeChecked();
    await expect(viewerPrefSection).toContainText("閲覧者は変更できません");
    await expect(viewerEmailSwitch).toBeEnabled();
    await expect(viewerEmailSwitch).toBeChecked();

    // Viewer toggles emailEnabled OFF via touch/click and persists across reload
    await viewerEmailSwitch.click();
    await expect(viewerPage.locator("#project-pref-status")).toContainText(
      "「製品リリース計画」のメール通知をオフにしました。",
    );
    await viewerPrefSection.scrollIntoViewIfNeeded();
    await saveShot(viewerPage, "notifications-viewer-mobile.png");

    await viewerPage.reload();
    await expect(
      viewerPage.getByRole("switch", { name: "製品リリース計画のメール通知" }),
    ).not.toBeChecked();

    // Viewer opens Project Detail (Notify tab) directly from #notifications and returns to #notifications
    await viewerPage.getByRole("link", { name: "製品リリース計画の詳細を開く" }).click();
    const viewerDetail = viewerPage.locator("#project-detail");
    await expect(viewerDetail).toBeVisible();
    await expect(viewerDetail.getByRole("tab", { name: "通知設定" })).toHaveAttribute("aria-selected", "true");
    await expect(
      viewerDetail.getByRole("switch", { name: "製品リリース計画のTodo に表示" }),
    ).toBeDisabled();
    await expect(
      viewerDetail.getByRole("switch", { name: "製品リリース計画のメール通知" }),
    ).not.toBeChecked();
    await saveShot(viewerPage, "project-detail-notify-viewer-mobile.png");
    await viewerPage.getByRole("link", { name: "通知設定に戻る" }).click();
    await expect(viewerPage).toHaveURL(/#notifications$/);
  } finally {
    await ownerCtx.close();
    await editorCtx.close();
    await viewerMobileCtx.close();
  }
});
