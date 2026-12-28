import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { setDarkMode } from "./contrast";
import { agentClient, localOrigin, loginByAPI, registerAgent } from "./task-client";

const evidenceDir = resolve(process.cwd(), "../docs/pr-evidence/team-memo-mentions");
const captureEvidence = process.env.TAKA_CAPTURE_MEMO_EVIDENCE === "1";

async function saveShot(page: Page, name: string) {
  if (!captureEvidence) return;
  const target = resolve(evidenceDir, name);
  mkdirSync(dirname(target), { recursive: true });
  await page.screenshot({ path: target, fullPage: false });
}

async function installClsObserver(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __cls?: number }).__cls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
          if (!shift.hadRecentInput) {
            (window as unknown as { __cls: number }).__cls += shift.value || 0;
          }
        }
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      /* ignore unsupported browsers */
    }
  });
}

async function readCls(page: Page): Promise<number> {
  return page.evaluate(() => Number((window as unknown as { __cls?: number }).__cls ?? 0));
}

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.94" } });

test("共有プロジェクトで閲覧者が@メンション付きチームメモを投稿し、所有者が確認・AI返信下書きへ引用・通知設定を操作できる（CLSゼロ・昼夜対応）", async ({
  browser,
  playwright,
}) => {
  const origin = localOrigin();
  const headers = { origin };
  const ownerCtx = await browser.newContext({
    baseURL: origin,
    viewport: { width: 1280, height: 860 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.94" },
  });
  const viewerCtx = await browser.newContext({
    baseURL: origin,
    viewport: { width: 1280, height: 860 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.94" },
  });
  const ownerPage = await ownerCtx.newPage();
  const viewerPage = await viewerCtx.newPage();
  await installClsObserver(ownerPage);

  try {
    await loginByAPI(ownerCtx.request, "memo-e2e-owner@example.test");
    await ownerCtx.request.post("/api/auth/update-user", {
      headers,
      data: { name: "佐藤 オーナー" },
    });
    await loginByAPI(viewerCtx.request, "memo-e2e-viewer@example.test");
    await viewerCtx.request.post("/api/auth/update-user", {
      headers,
      data: { name: "鈴木 閲覧者" },
    });

    const { token } = await registerAgent({ request: ownerCtx.request }, "Codex");
    const ai = agentClient({ request: ownerCtx.request }, token);

    // Create shared project + invite viewer
    const sharedProjRes = await ownerCtx.request.post("/api/tasks/projects", {
      headers,
      data: { name: "デザイン共有チーム", color: "#205bda" },
    });
    expect(sharedProjRes.status()).toBe(200);
    const sharedProj = (await sharedProjRes.json()) as { id: string };

    const personalProjRes = await ownerCtx.request.post("/api/tasks/projects", {
      headers,
      data: { name: "個人用メモなし", color: "#09977d" },
    });
    expect(personalProjRes.status()).toBe(200);
    const personalProj = (await personalProjRes.json()) as { id: string };

    const linkRes = await ownerCtx.request.post(`/api/tasks/projects/${sharedProj.id}/invite-links`, {
      headers,
      data: { role: "viewer", expiresInDays: 7, maxUses: 1 },
    });
    expect(linkRes.status()).toBe(201);
    const { url: inviteUrl } = (await linkRes.json()) as { url: string };
    const inviteToken = inviteUrl.split("/invite/")[1]!;
    const acceptRes = await viewerCtx.request.post("/api/tasks/invitations/accept", {
      headers,
      data: { token: inviteToken },
    });
    expect(acceptRes.status()).toBe(200);

    // Create shared task in waiting_for_input (AI asked a question) + personal task
    const sharedTask = await ai(
      "",
      {
        title: "トップページの価格表コピー見直し",
        description: "無料プランと Pro プランの訴求文を整理してください。",
        projectId: sharedProj.id,
      },
      201,
    );
    await ai(`/${sharedTask.id}/claim`, { assignedOnly: false });
    await ai(`/${sharedTask.id}/questions`, {
      version: 1,
      message: "年額割引の注記は価格表の下部に載せますか、それとも脚注にまとめますか？",
    });

    const personalTask = await ai(
      "",
      {
        title: "個人タスク（メモタブ非表示確認）",
        description: "共有されていないタスク",
        projectId: personalProj.id,
      },
      201,
    );

    // Verify AI Bearer token cannot access team memos API
    const aiApiCtx = await playwright.request.newContext({
      baseURL: origin,
      extraHTTPHeaders: { authorization: `Bearer ${token}` },
    });
    try {
      const aiGetMemos = await aiApiCtx.get(`/api/tasks/${sharedTask.id}/memos`);
      expect(aiGetMemos.status()).toBe(403);
      const aiPostMemos = await aiApiCtx.post(`/api/tasks/${sharedTask.id}/memos`, {
        data: { body: "AI投稿テスト" },
      });
      expect(aiPostMemos.status()).toBe(403);
    } finally {
      await aiApiCtx.dispose();
    }

    // 1. Personal task must NOT show the Team Memo tab bar
    await ownerPage.goto(`/app#tasks/${personalTask.id}`);
    await expect(ownerPage.locator("#w02 #w-title")).toContainText("個人タスク");
    await expect(ownerPage.locator("#w02 .detail-activity-tabs")).toHaveCount(0);

    // 2. Viewer opens shared task, switches to Team Memo tab, uses @mention picker, and posts a memo
    await viewerPage.goto(`/app#tasks/${sharedTask.id}`);
    await expect(viewerPage.locator("#w02 .detail-readonly-note")).toContainText("閲覧者");
    await expect(viewerPage.locator("#w02 #detail-tab-memos")).toBeVisible();
    await viewerPage.locator("#w02 #detail-tab-memos").click();
    await expect(viewerPage.locator("#w02 .memo-isolation-banner")).toContainText("AI には共有・送信されません");

    const viewerTextarea = viewerPage.locator("#w02 .memo-textarea");
    await expect(viewerTextarea).toBeVisible();
    await viewerPage.locator("#w02 [data-memo-at-trigger]").click();
    const mentionList = viewerPage.locator("#w02 .memo-mention-menu");
    await expect(mentionList).toBeVisible();
    await expect(mentionList.getByRole("option", { name: /@全員/ })).toBeVisible();
    await mentionList.getByRole("option", { name: /@佐藤 オーナー/ }).click();
    await expect(viewerTextarea).toHaveValue(/@佐藤 オーナー /);
    await viewerTextarea.fill(
      "@佐藤 オーナー 法務確認の結果、注記は価格表のすぐ下に1行で置く方が分かりやすそうです。AIへはその方針で返信しましょうか？",
    );
    await viewerPage.locator("#w02 .memo-submit-btn").click();
    await expect(viewerPage.locator("#w02 .memo-item")).toHaveCount(1);
    await expect(viewerPage.locator("#w02 .memo-item .memo-role-chip")).toContainText("閲覧者");
    // Viewer cannot quote into AI reply (no reply permission)
    await expect(viewerPage.locator("#w02 [data-memo-quote]")).toHaveCount(0);

    // 3. Owner opens shared task -> sees unread @1 mention badge, zero CLS, opens Team Memo tab
    await ownerPage.goto(`/app#tasks/${sharedTask.id}`);
    await expect(ownerPage.locator("#w02 #detail-tab-memos")).toBeVisible();
    const memoBadge = ownerPage.locator("#w02 [data-memo-badge]");
    await expect(memoBadge).toBeVisible();
    await expect(memoBadge).toHaveText("@1");
    await expect(memoBadge).toHaveAttribute("data-mention-unread", "true");
    expect(await readCls(ownerPage)).toBeLessThan(0.001);

    await ownerPage.locator("#w02 #detail-tab-memos").click();
    await expect(ownerPage.locator("#w02 .memo-item[data-mentions-me='true']")).toHaveCount(1);
    await expect(ownerPage.locator("#w02 .memo-mention-me-badge")).toContainText("@あなた宛て");
    await expect(ownerPage.locator("#w02 .memo-mention-token")).toContainText("@佐藤 オーナー");
    // Badge switches from unread @1 to muted count 1 after reading
    await expect(memoBadge).toHaveText("1");
    await expect(memoBadge).toHaveAttribute("data-muted", "true");
    await saveShot(ownerPage, "memos-pc-1280.png");

    // 4. Owner clicks "この内容を AI 返信の下書きに引用" -> switches to AI tab & fills textarea WITHOUT sending
    const quoteBtn = ownerPage.locator("#w02 [data-memo-quote='0']");
    await expect(quoteBtn).toBeVisible();
    await quoteBtn.click();
    await expect(ownerPage.locator("#w02 #detail-tab-ai")).toHaveAttribute("aria-selected", "true");
    await expect(ownerPage.locator("#w02 #detail-panel-ai")).toBeVisible();
    const aiReplyBox = ownerPage.locator("#w02 #detail-panel-ai form.reply textarea");
    await expect(aiReplyBox).toHaveValue(/鈴木 閲覧者 のメモ/);
    await expect(aiReplyBox).toHaveValue(/価格表のすぐ下に1行/);
    await expect(ownerPage.locator("#w02 [data-memo-quote-status]")).toContainText("まだ送信されていません");
    // Verify task is still waiting_for_input (was NOT auto-sent to AI!)
    const afterQuoteTask = await ai(`/${sharedTask.id}`);
    expect(afterQuoteTask.status).toBe("waiting_for_input");
    expect(JSON.stringify(afterQuoteTask)).not.toContain("法務確認の結果");
    await saveShot(ownerPage, "quote-to-ai-pc-1280.png");

    // 5. Mobile 390px Day & Night screenshots on Team Memo tab
    await ownerPage.setViewportSize({ width: 390, height: 844 });
    await ownerPage.locator("#w02 #detail-tab-memos").click();
    await expect(ownerPage.locator("#w02 .memo-item")).toHaveCount(1);
    expect(await ownerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await saveShot(ownerPage, "memos-mobile-day-390.png");

    await setDarkMode(ownerPage);
    await ownerPage.goto(`/app?memo-night#tasks/${sharedTask.id}`);
    await expect(ownerPage.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
    await ownerPage.locator("#w02 #detail-tab-memos").click();
    await expect(ownerPage.locator("#w02 .memo-item")).toHaveCount(1);
    expect(await ownerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await saveShot(ownerPage, "memos-mobile-night-390.png");

    // 6. W13 Notification Settings shows "チームメモの @メンション" toggle & saves preference
    await ownerPage.setViewportSize({ width: 1280, height: 860 });
    await ownerPage.goto("/app#notifications");
    const mentionEmailToggle = ownerPage.getByRole("switch", {
      name: "チームメモの @メンションのメール通知",
      exact: true,
    });
    const mentionPushToggle = ownerPage.getByRole("switch", {
      name: "チームメモの @メンションのプッシュ通知",
      exact: true,
    });
    await expect(mentionEmailToggle).toBeChecked();
    await expect(mentionPushToggle).toBeChecked();
    await saveShot(ownerPage, "settings-mention-pc-1280.png");

    await mentionEmailToggle.click();
    await expect(ownerPage.locator("#notice-status")).toContainText("オフにしました");
    await ownerPage.reload();
    await expect(mentionEmailToggle).not.toBeChecked();
    await expect(mentionPushToggle).toBeChecked();
  } finally {
    await ownerCtx.close();
    await viewerCtx.close();
  }
});
