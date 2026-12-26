import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { localOrigin, loginByAPI, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.94" } });

const evidenceDir = resolve(process.cwd(), "../docs/pr-evidence/project-sharing-step4");
const captureEvidence = process.env.TAKA_CAPTURE_STEP4_EVIDENCE === "1";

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

test("メンバー担当の作成・割当変更・完了・定期予定・降格自動解除を API で検証する @api", async ({
  playwright,
}) => {
  const origin = localOrigin();
  const headers = { origin };
  const contextOptions = {
    baseURL: origin,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.94" },
  };

  const ctxOwner = { request: await playwright.request.newContext(contextOptions) };
  const ctxEditor = { request: await playwright.request.newContext(contextOptions) };
  const ctxAdmin = { request: await playwright.request.newContext(contextOptions) };
  const ctxViewer = { request: await playwright.request.newContext(contextOptions) };
  const ctxOutsider = { request: await playwright.request.newContext(contextOptions) };

  try {
    await loginByAPI(ctxOwner.request, "step4-api-owner@example.test");
    await loginByAPI(ctxEditor.request, "step4-api-editor@example.test");
    await loginByAPI(ctxAdmin.request, "step4-api-admin@example.test");
    await loginByAPI(ctxViewer.request, "step4-api-viewer@example.test");
    await loginByAPI(ctxOutsider.request, "step4-api-outsider@example.test");

    await registerAgent(ctxOwner, "Codex-Step4");

    const projRes = await ctxOwner.request.post("/api/tasks/projects", {
      headers,
      data: { name: "リリース共同運用", color: "#205bda" },
    });
    expect(projRes.status()).toBe(200);
    const proj = (await projRes.json()) as { id: string };

    expect((await ctxOwner.request.patch("/api/account/plan", { headers, data: { planId: "pro" } })).status()).toBe(200);
    await joinViaLink(ctxOwner.request, ctxEditor.request, proj.id, "editor", headers);
    await joinViaLink(ctxOwner.request, ctxAdmin.request, proj.id, "admin", headers);
    await joinViaLink(ctxOwner.request, ctxViewer.request, proj.id, "viewer", headers);

    const editorBoard = (await (await ctxEditor.request.get("/api/tasks/board")).json()) as {
      currentUserId: string;
      projects: { id: string; members?: { userId: string; role: string; isSelf: boolean }[] }[];
    };
    const editorId = editorBoard.currentUserId;
    const snapProj = editorBoard.projects.find((p) => p.id === proj.id);
    expect(snapProj?.members?.length).toBe(3);
    expect(snapProj?.members?.some((m) => m.role === "viewer")).toBe(false);
    const ownerMember = snapProj?.members?.find((m) => m.role === "owner");
    const adminMember = snapProj?.members?.find((m) => m.role === "admin");
    expect(ownerMember).toBeTruthy();
    expect(adminMember).toBeTruthy();
    const ownerId = ownerMember!.userId;
    const adminId = adminMember!.userId;

    const viewerBoard = (await (await ctxViewer.request.get("/api/tasks/board")).json()) as {
      currentUserId: string;
    };
    const viewerId = viewerBoard.currentUserId;
    const outsiderBoard = (await (await ctxOutsider.request.get("/api/tasks/board")).json()) as {
      currentUserId: string;
    };
    const outsiderId = outsiderBoard.currentUserId;

    // 1. Owner creates a task assigned to Editor B
    const createRes = await ctxOwner.request.post("/api/tasks/requests", {
      headers,
      data: {
        requestId: crypto.randomUUID(),
        title: "本番設定の最終チェック",
        description: "環境変数の抜け漏れを確認してください。",
        projectId: proj.id,
        assignedToOwner: true,
        assignedUserId: editorId,
      },
    });
    expect(createRes.status()).toBe(201);
    const created = (await createRes.json()) as {
      id: string;
      assignedToOwner: boolean;
      assignedUserId: string | null;
      assignedToMe: boolean;
      assignmentVersion: number;
    };
    expect(created.assignedToOwner).toBe(true);
    expect(created.assignedUserId).toBe(editorId);
    expect(created.assignedToMe).toBe(false);

    // Reject viewer, outsider, and ambiguous shared assignedToOwner without assignedUserId
    expect(
      (
        await ctxOwner.request.post("/api/tasks/requests", {
          headers,
          data: {
            requestId: crypto.randomUUID(),
            title: "閲覧者割当は不可",
            projectId: proj.id,
            assignedToOwner: true,
            assignedUserId: viewerId,
          },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await ctxOwner.request.post("/api/tasks/requests", {
          headers,
          data: {
            requestId: crypto.randomUUID(),
            title: "外部割当は不可",
            projectId: proj.id,
            assignedToOwner: true,
            assignedUserId: outsiderId,
          },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await ctxEditor.request.post("/api/tasks/requests", {
          headers,
          data: {
            requestId: crypto.randomUUID(),
            title: "曖昧な共有割当は不可",
            projectId: proj.id,
            assignedToOwner: true,
          },
        })
      ).status(),
    ).toBe(403);

    // 2. Non-assigned Owner & Admin cannot complete Editor's task (403); Editor can complete (200)
    expect(
      (
        await ctxOwner.request.post(`/api/tasks/${created.id}/owner-complete`, {
          headers,
          data: { assignmentVersion: created.assignmentVersion },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await ctxAdmin.request.post(`/api/tasks/${created.id}/owner-complete`, {
          headers,
          data: { assignmentVersion: created.assignmentVersion },
        })
      ).status(),
    ).toBe(403);
    const completeRes = await ctxEditor.request.post(`/api/tasks/${created.id}/owner-complete`, {
      headers,
      data: {
        assignmentVersion: created.assignmentVersion,
        message: "全項目の確認を完了しました。",
      },
    });
    expect(completeRes.status()).toBe(200);
    const completed = (await completeRes.json()) as { status: string; ownerCompletionNote: string };
    expect(completed.status).toBe("completed");
    expect(completed.ownerCompletionNote).toBe("全項目の確認を完了しました。");

    // 3. Editor creates a pending task & a member-assigned periodic schedule, then gets downgraded to viewer
    const pendingForEditor = (await (
      await ctxEditor.request.post("/api/tasks/requests", {
        headers,
        data: {
          requestId: crypto.randomUUID(),
          title: "降格で自動解除される作業",
          projectId: proj.id,
          assignedToOwner: true,
          assignedUserId: editorId,
        },
      })
    ).json()) as { id: string };

    // Also test assigning to board owner by explicit userId from editor
    const forOwnerRes = await ctxEditor.request.post("/api/tasks/requests", {
      headers,
      data: {
        requestId: crypto.randomUUID(),
        title: "所有者確認タスク",
        projectId: proj.id,
        assignedToOwner: true,
        assignedUserId: ownerId,
      },
    });
    expect(forOwnerRes.status()).toBe(201);
    const forOwner = (await forOwnerRes.json()) as { assignedUserId: string | null; assignedToMe: boolean };
    expect(forOwner.assignedUserId).toBe(null);
    expect(forOwner.assignedToMe).toBe(false);

    // Reassign pendingForEditor to admin and back to editor via PATCH /assignment
    const patchAdmin = await ctxEditor.request.patch(`/api/tasks/${pendingForEditor.id}/assignment`, {
      headers,
      data: { assignedToOwner: true, assignedUserId: adminId, agentId: null, assignmentVersion: 0 },
    });
    expect(patchAdmin.status()).toBe(200);
    const patchEditor = await ctxEditor.request.patch(`/api/tasks/${pendingForEditor.id}/assignment`, {
      headers,
      data: { assignedToOwner: true, assignedUserId: editorId, agentId: null, assignmentVersion: 1 },
    });
    expect(patchEditor.status()).toBe(200);

    // Editor creates a member-assigned schedule
    const schedRes = await ctxEditor.request.post("/api/tasks/schedules", {
      headers,
      data: {
        title: "編集者の定期点検",
        project_id: proj.id,
        assignee: "owner",
        assigneeUserId: editorId,
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9, minute: 0 },
        brief: { goal: "安定運用", work: "メトリクス確認", done: "異常なしを確認" },
      },
    });
    expect(schedRes.status()).toBe(200);
    const sched = (await schedRes.json()) as { assignedToOwner: boolean; assigneeUserId: string | null };
    expect(sched.assignedToOwner).toBe(true);
    expect(sched.assigneeUserId).toBe(editorId);

    const calRes = await ctxEditor.request.get("/api/tasks/schedules/calendar");
    expect(calRes.status()).toBe(200);
    const cal = (await calRes.json()) as {
      days: Record<string, { title: string; assignedToMe: boolean; assignedUserId: string | null }[]>;
    };
    const allCalEntries = Object.values(cal.days).flat();
    expect(
      allCalEntries.some((e) => e.title === "編集者の定期点検" && e.assignedToMe && e.assignedUserId === editorId),
    ).toBe(true);

    // Owner downgrades Editor B to viewer -> pending task automatically unassigned, completed task preserved
    const downgradeRes = await ctxOwner.request.patch(
      `/api/tasks/projects/${proj.id}/members/${editorId}`,
      { headers, data: { role: "viewer" } },
    );
    expect(downgradeRes.status()).toBe(200);

    const afterPending = (await (await ctxOwner.request.get(`/api/tasks/${pendingForEditor.id}`)).json()) as {
      assignedToOwner: boolean;
      assignedUserId: string | null;
    };
    expect(afterPending.assignedToOwner).toBe(false);
    expect(afterPending.assignedUserId).toBe(null);

    const afterCompleted = (await (await ctxOwner.request.get(`/api/tasks/${created.id}`)).json()) as {
      status: string;
      assignedToOwner: boolean;
      assignedUserId: string | null;
    };
    expect(afterCompleted.status).toBe("completed");
    expect(afterCompleted.assignedToOwner).toBe(true);
    expect(afterCompleted.assignedUserId).toBe(editorId);
  } finally {
    await ctxOwner.request.dispose();
    await ctxEditor.request.dispose();
    await ctxAdmin.request.dispose();
    await ctxViewer.request.dispose();
    await ctxOutsider.request.dispose();
  }
});

test("PC・スマホで共有プロジェクトのメンバー担当割当・絞込・Todo完了・定期予定とCLSゼロを検証する", async ({
  browser,
}) => {
  const origin = localOrigin();
  const headers = { origin };
  const ctxA = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.94" },
  });
  const ctxB = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.95" },
  });
  const ctxD = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.96" },
  });

  try {
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const pageD = await ctxD.newPage();

    await loginByAPI(pageA.request, "step4-ui-owner@example.test");
    await loginByAPI(pageB.request, "step4-ui-editor@example.test");
    await loginByAPI(pageD.request, "step4-ui-viewer@example.test");

    await registerAgent(pageA, "相棒Codex");

    const projRes = await pageA.request.post("/api/tasks/projects", {
      headers,
      data: { name: "新規機能リリース準備", color: "#205bda" },
    });
    expect(projRes.status()).toBe(200);
    const proj = (await projRes.json()) as { id: string };

    await joinViaLink(pageA.request, pageB.request, proj.id, "editor", headers);
    await joinViaLink(pageA.request, pageD.request, proj.id, "viewer", headers);

    const snapB = (await (await pageB.request.get("/api/tasks/board")).json()) as {
      currentUserId: string;
      projects: { id: string; members?: { userId: string; name: string; role: string }[] }[];
    };
    const editorId = snapB.currentUserId;
    const projMembers = snapB.projects.find((p) => p.id === proj.id)?.members ?? [];
    const editorName = projMembers.find((m) => m.userId === editorId)?.name ?? "step4-ui-editor";
    const ownerName = projMembers.find((m) => m.role === "owner")?.name ?? "step4-ui-owner";

    // Seed 1 owner-assigned task & 1 unassigned shared task on Owner A's board
    await pageA.request.post("/api/tasks/requests", {
      headers,
      data: {
        requestId: crypto.randomUUID(),
        title: "公開アナウンス文の承認",
        description: "所有者が最終承認するタスクです。",
        projectId: proj.id,
        assignedToOwner: true,
      },
    });
    await pageA.request.post("/api/tasks/requests", {
      headers,
      data: {
        requestId: crypto.randomUUID(),
        title: "QAチェックシート作成",
        description: "公開前の確認項目を整理します。",
        projectId: proj.id,
      },
    });

    // 1. Owner A creates a task assigned to Editor B via request composer comboboxes
    await pageA.goto("/app#tasks");
    await expect(pageA.locator("#new-request")).toBeEnabled();
    await pageA.locator("#new-request").click();
    const reqDialog = pageA.getByRole("dialog", { name: "AI にタスクを依頼" });
    await expect(reqDialog).toBeVisible();
    await chooseOption(reqDialog.getByRole("combobox", { name: /プロジェクト/ }), proj.id);

    const assigneeCombo = reqDialog.getByRole("combobox", { name: /担当/ });
    await assigneeCombo.click();
    await expect(pageA.getByRole("option", { name: editorName })).toBeVisible();
    await expect(pageA.getByRole("option", { name: /step4-ui-viewer/ })).toHaveCount(0);
    await pageA.getByRole("option", { name: editorName }).click();
    await expect(assigneeCombo).toHaveAttribute("data-value", `__user__:${editorId}`);

    await reqDialog.getByLabel("タイトル").fill("リリース手順書の最終確認");
    await reqDialog.getByLabel(/作業内容/).fill("本番デプロイ手順に抜け漏れがないか確認します。");
    await reqDialog.getByRole("button", { name: "依頼を登録" }).click();
    await expect(reqDialog).toBeHidden();

    // 2. Owner A filters task list by human member & tests assignment modal
    await pageA.goto("/app#tasks");
    const taskBoardA = pageA.locator("#board");
    await expect(taskBoardA.getByText("リリース手順書の最終確認")).toBeVisible();
    const agentFilter = pageA.locator("#task-filter-options").getByRole("combobox", { name: /担当/ });
    await chooseOption(agentFilter, `user:${editorId}`);
    await expect(taskBoardA.getByText("リリース手順書の最終確認")).toBeVisible();
    await expect(taskBoardA.getByText("公開アナウンス文の承認")).toHaveCount(0);

    await chooseOption(agentFilter, "owner");
    await expect(taskBoardA.getByText("公開アナウンス文の承認")).toBeVisible();
    await expect(taskBoardA.getByText("リリース手順書の最終確認")).toHaveCount(0);

    await chooseOption(agentFilter, "");
    await taskBoardA.getByRole("link", { name: "QAチェックシート作成" }).click();
    await pageA.locator("#w02 .assignment-button").click();
    const assignDialog = pageA.locator("dialog.assignment-dialog[open]");
    await expect(assignDialog).toBeVisible();
    await expect(assignDialog).toContainText(editorName);
    await expect(assignDialog).not.toContainText("step4-ui-viewer");
    await assignDialog.getByLabel(editorName).check();
    await saveShot(pageA, "owner-assignment-modal-1280.png");
    await assignDialog.getByRole("button", { name: "保存" }).click();
    await expect(assignDialog).toBeHidden();
    await expect(pageA.locator("#w02 .assignment-button")).toContainText(`担当予定: ${editorName}`);

    // 3. Editor B opens #todo and verifies skeleton-to-loaded CLS < 0.001 & fixed coordinates, sees ONLY own assigned tasks, and completes one
    await pageB.addInitScript(() => {
      const entries: Array<{
        startTime: number;
        value: number;
        hadRecentInput: boolean;
        sources: string[];
      }> = [];
      (window as unknown as { __clsEntries: typeof entries }).__clsEntries = entries;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const ls = entry as unknown as {
            startTime: number;
            value?: number;
            hadRecentInput?: boolean;
            sources?: Array<{ node?: Element | null }>;
          };
          entries.push({
            startTime: ls.startTime,
            value: ls.value || 0,
            hadRecentInput: Boolean(ls.hadRecentInput),
            sources: (ls.sources ?? []).map((s) =>
              s.node ? `${s.node.tagName.toLowerCase()}${s.node.id ? "#" + s.node.id : ""}` : "null",
            ),
          });
        }
      }).observe({ type: "layout-shift", buffered: true });
    });

    let releaseBoard!: () => void;
    const boardGate = new Promise<void>((resolve) => {
      releaseBoard = resolve;
    });
    await pageB.route(
      "**/api/tasks/board",
      async (route) => {
        await boardGate;
        await route.continue();
      },
      { times: 1 },
    );

    await pageB.goto("/app#todo");
    const inboxB = pageB.locator("#inbox");
    const cardsB = pageB.locator("#cards");
    await expect(cardsB.locator(".todo-skeleton")).toHaveCount(2);
    const beforeInboxBox = await inboxB.boundingBox();
    const beforeCardsBox = await cardsB.boundingBox();
    const clsStart = await pageB.evaluate(() => performance.now());
    releaseBoard();

    const todoCard = cardsB.locator(".card-owner-todo").first();
    await expect(todoCard).toBeVisible();
    await expect(cardsB).toContainText("リリース手順書の最終確認");
    await expect(cardsB).not.toContainText("公開アナウンス文の承認");
    const afterInboxBox = await inboxB.boundingBox();
    const afterCardsBox = await cardsB.boundingBox();
    expect(Math.round((afterInboxBox?.y ?? -1) * 10)).toBe(Math.round((beforeInboxBox?.y ?? -2) * 10));
    expect(Math.round((afterCardsBox?.y ?? -1) * 10)).toBe(Math.round((beforeCardsBox?.y ?? -2) * 10));
    const clsResult = await pageB.evaluate(async (since) => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const list =
        (window as unknown as {
          __clsEntries?: Array<{
            startTime: number;
            value: number;
            hadRecentInput: boolean;
            sources: string[];
          }>;
        }).__clsEntries ?? [];
      const matched = list.filter((e) => e.startTime >= since && !e.hadRecentInput);
      return { total: matched.reduce((s, e) => s + e.value, 0), matched };
    }, clsStart);
    expect(clsResult.total, JSON.stringify(clsResult.matched)).toBeLessThan(0.001);
    await saveShot(pageB, "editor-todo-1280.png");

    // Capture Mobile 390px Todo view for Editor B
    await pageB.setViewportSize({ width: 390, height: 844 });
    await expect(pageB.locator("#cards .card-owner-todo").first()).toBeVisible();
    await saveShot(pageB, "editor-todo-390.png");
    await pageB.setViewportSize({ width: 1280, height: 800 });

    // Complete "リリース手順書の最終確認" directly from Todo
    const releaseTodoCard = pageB.locator("#cards .card-owner-todo", {
      hasText: "リリース手順書の最終確認",
    });
    await releaseTodoCard.locator("textarea").fill("手順書を確認し問題ありませんでした。");
    await releaseTodoCard.getByRole("button", { name: "完了にする" }).click();
    await expect(releaseTodoCard).toHaveCount(0);

    // Check task details: Editor B sees owner name on Alice's task and NO completion button
    await pageB.goto("/app#tasks");
    await pageB.getByRole("link", { name: "公開アナウンス文の承認" }).click();
    const detail = pageB.locator("#w02");
    await expect(detail).toContainText(`${ownerName}担当のタスクです。`);
    await expect(detail.locator(".owner-complete-form")).toHaveCount(0);
    await saveShot(pageB, "editor-detail-other-owner-1280.png");

    // 4. Editor B creates a member-assigned periodic schedule for self
    await pageB.goto("/app#schedules");
    await pageB.locator("#new-plan").click();
    const planDialog = pageB.getByRole("dialog", { name: "定期予定を追加" });
    await expect(planDialog).toBeVisible();
    await chooseOption(planDialog.getByRole("combobox", { name: "プロジェクト" }), proj.id);
    await chooseOption(planDialog.getByRole("combobox", { name: "担当" }), `__user__:${editorId}`);
    await expect(planDialog.locator(".plan-steps")).toBeHidden();
    await planDialog.getByLabel("タイトル").fill("毎日のデプロイ前チェック");
    await chooseOption(planDialog.locator("[name=frequency]"), "daily");
    await planDialog.locator("[name=clock]").fill("09:30");
    await planDialog.locator("[name=goal]").fill("安全なリリース");
    await planDialog.locator("[name=work]").fill("監視ダッシュボードと変更差分を確認する");
    await planDialog.locator("[name=done]").fill("問題がないことを記録した");
    const savedPlan = pageB.waitForResponse(
      (res) => res.url().endsWith("/api/tasks/schedules") && res.request().method() === "POST",
    );
    await planDialog.getByRole("button", { name: "保存する" }).click();
    expect((await savedPlan).status()).toBe(200);
    await expect(planDialog).toBeHidden();

    await pageB.reload();
    await pageB.getByRole("link", { name: /毎日のデプロイ前チェック/ }).click();
    await expect(pageB.locator(".plan-agent-owner")).toContainText("新規実行の担当 · 自分");
    await saveShot(pageB, "editor-schedule-detail-1280.png");

    await pageB.setViewportSize({ width: 390, height: 844 });
    await expect(pageB.locator(".plan-agent-owner")).toBeVisible();
    await saveShot(pageB, "editor-schedule-detail-390.png");
  } finally {
    await ctxA.close();
    await ctxB.close();
    await ctxD.close();
  }
});

test.describe("タッチ操作のメンバー担当選択", () => {
  test.use({ isMobile: true, hasTouch: true });

  test("モバイルのタッチ操作で共有プロジェクトのメンバーを担当に選べる", async ({ browser }) => {
    const ctxA = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-for": "192.0.2.97" },
    });
    const ctxB = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      extraHTTPHeaders: { "x-forwarded-for": "192.0.2.98" },
    });
    try {
      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();
      await loginByAPI(pageA.request, "step4-touch-owner@example.test");
      await loginByAPI(pageB.request, "step4-touch-editor@example.test");
      const headers = { origin: localOrigin() };
      const proj = (await (
        await pageA.request.post("/api/tasks/projects", {
          headers,
          data: { name: "モバイル担当テスト", color: "#205bda" },
        })
      ).json()) as { id: string };
      await joinViaLink(pageA.request, pageB.request, proj.id, "editor", headers);
      const snapB = (await (await pageB.request.get("/api/tasks/board")).json()) as {
        currentUserId: string;
      };

      await pageB.goto("/app#create");
      const projCombo = pageB.getByRole("combobox", { name: /プロジェクト/ });
      await expect(projCombo).toBeVisible();
      await projCombo.tap();
      await pageB.getByRole("option", { name: "モバイル担当テスト" }).tap();

      const agentCombo = pageB.getByRole("combobox", { name: /担当/ });
      await agentCombo.tap();
      await pageB.getByRole("option", { name: /自分/ }).tap();
      await expect(agentCombo).toHaveAttribute("data-value", `__user__:${snapB.currentUserId}`);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
