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
import { capture } from "./workflow";

const linkEvidenceDir = resolve(process.cwd(), "../docs/pr-evidence/shared-project-task-linking");
const captureLinkEvidence = process.env.TAKA_CAPTURE_LINK_EVIDENCE === "1";

async function saveLinkShot(page: import("@playwright/test").Page, name: string) {
  if (!captureLinkEvidence) return;
  const target = resolve(linkEvidenceDir, name);
  mkdirSync(dirname(target), { recursive: true });
  await page.screenshot({ path: target, fullPage: false });
}

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.91" } });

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

test("共有プロジェクトの共同編集・Todo返信・スケジュール・管理操作・閲覧者拒否をAPIで検証する @api", async ({
  playwright,
}) => {
  const origin = localOrigin();
  const headers = { origin };
  const contextOptions = {
    baseURL: origin,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.91" },
  };

  const ctxA = { request: await playwright.request.newContext(contextOptions) };
  const ctxB = { request: await playwright.request.newContext(contextOptions) };
  const ctxC = { request: await playwright.request.newContext(contextOptions) };
  const ctxD = { request: await playwright.request.newContext(contextOptions) };

  try {
    await loginByAPI(ctxA.request, "collab-api-owner@example.test");
    await loginByAPI(ctxB.request, "collab-api-editor@example.test");
    await loginByAPI(ctxC.request, "collab-api-admin@example.test");
    await loginByAPI(ctxD.request, "collab-api-viewer@example.test");

    const agentA = await registerAgent(ctxA, "Codex-A");
    const aiA = agentClient(ctxA, agentA.token);
    await registerAgent(ctxB, "Codex-B");
    const agentD = await registerAgent(ctxD, "Codex-D");

    const sharedProjRes = await ctxA.request.post("/api/tasks/projects", {
      headers,
      data: { name: "共同開発プロジェクト", color: "#205bda" },
    });
    expect(sharedProjRes.status()).toBe(200);
    const sharedProj = (await sharedProjRes.json()) as { id: string };

    const privProjRes = await ctxA.request.post("/api/tasks/projects", {
      headers,
      data: { name: "非公開プロジェクト", color: "#197a4b" },
    });
    expect(privProjRes.status()).toBe(200);
    const privProj = (await privProjRes.json()) as { id: string };

    const privTaskRes = await ctxA.request.post("/api/tasks/requests", {
      headers,
      data: {
        title: "非公開タスク",
        projectId: privProj.id,
        requestId: crypto.randomUUID(),
      },
    });
    expect(privTaskRes.status()).toBe(201);
    const privTask = (await privTaskRes.json()) as { id: string };

    expect((await ctxA.request.patch("/api/account/plan", { headers, data: { planId: "pro" } })).status()).toBe(200);
    await joinViaLink(ctxA.request, ctxB.request, sharedProj.id, "editor", headers);
    await joinViaLink(ctxA.request, ctxC.request, sharedProj.id, "admin", headers);
    await joinViaLink(ctxA.request, ctxD.request, sharedProj.id, "viewer", headers);

    // Editor B creates a task in shared project assigned to Owner A's AI agent
    const createdByEditor = await ctxB.request.post("/api/tasks/requests", {
      headers,
      data: {
        title: "編集者が作成した共有タスク",
        description: "確認ポイントを整理してください。",
        projectId: sharedProj.id,
        assignedAgentId: agentA.id,
        requestId: crypto.randomUUID(),
      },
    });
    expect(createdByEditor.status()).toBe(201);
    const task1 = (await createdByEditor.json()) as {
      id: string;
      requestUpdatedAt: string;
    };

    // Viewer D's AI agent cannot be assigned to Owner A's shared project
    const wrongAgentRes = await ctxB.request.post("/api/tasks/requests", {
      headers,
      data: {
        title: "閲覧者AI割当テスト",
        projectId: sharedProj.id,
        assignedAgentId: agentD.id,
        requestId: crypto.randomUUID(),
      },
    });
    expect(wrongAgentRes.status()).toBe(400);

    // Editor B edits shared task; moving out of shared project is rejected (403)
    const editedRes = await ctxB.request.patch(`/api/tasks/requests/${task1.id}`, {
      headers,
      data: {
        title: "編集者が更新した共有タスク",
        description: "確認ポイントを整理してください。",
        projectId: sharedProj.id,
        requestVersion: Date.parse(task1.requestUpdatedAt),
      },
    });
    expect(editedRes.status()).toBe(200);
    const editedTask1 = (await editedRes.json()) as { requestUpdatedAt: string };
    const moveOutRes = await ctxB.request.patch(`/api/tasks/requests/${task1.id}`, {
      headers,
      data: {
        title: "編集者が更新した共有タスク",
        projectId: "",
        requestVersion: Date.parse(editedTask1.requestUpdatedAt),
      },
    });
    expect(moveOutRes.status()).toBe(403);

    // AI-A claims task1 and asks a review_required question
    await aiA(`/${task1.id}/claim`, { assignedOnly: false });
    const questionRes = (await aiA(`/${task1.id}/questions`, {
      version: 1,
      message: "この変更内容で進めてよいでしょうか？",
      reviewRequired: true,
    })) as { latestEventId: string };
    const questionId = questionRes.latestEventId;

    // Editor B snoozes the question -> only B's board is snoozed, Owner A still sees it unsnoozed
    const snoozeUntil = Date.now() + 60 * 60 * 1000;
    const snoozeRes = await ctxB.request.post("/api/tasks/snooze", {
      headers,
      data: { questionId, until: snoozeUntil },
    });
    expect(snoozeRes.status()).toBe(200);
    const boardA = (await (await ctxA.request.get("/api/tasks/board")).json()) as {
      snoozed: { questionId: string; until: string }[];
    };
    const boardB = (await (await ctxB.request.get("/api/tasks/board")).json()) as {
      tasks: { id: string; canReply?: boolean }[];
      snoozed: { questionId: string; until: string }[];
    };
    expect(boardA.snoozed.some((s) => s.questionId === questionId)).toBe(false);
    expect(boardB.snoozed.some((s) => s.questionId === questionId)).toBe(true);
    expect(boardB.tasks.find((t) => t.id === task1.id)?.canReply).toBe(true);

    // Viewer D cannot snooze or reply (403)
    expect(
      (
        await ctxD.request.post("/api/tasks/snooze", {
          headers,
          data: { questionId, until: snoozeUntil },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await ctxD.request.post(`/api/tasks/${task1.id}/replies`, {
          headers,
          data: { message: "閲覧者からの返信", version: 2 },
        })
      ).status(),
    ).toBe(403);

    // Editor B approves the question -> actedByName recorded & AI-A can resume and complete
    const replyRes = await ctxB.request.post(`/api/tasks/${task1.id}/replies`, {
      headers,
      data: {
        message: "承認します。このまま完了してください。",
        version: 2,
        questionId,
        reviewDecision: "approve",
      },
    });
    expect(replyRes.status()).toBe(200);
    const detailAfterReply = (await (
      await ctxA.request.get(`/api/tasks/${task1.id}`)
    ).json()) as {
      events: { kind: string; actedByName?: string | null }[];
    };
    const replyEvent = detailAfterReply.events.find((e) => e.kind === "reply");
    expect(replyEvent?.actedByName).toBe("collab-api-editor");

    await aiA(`/${task1.id}/complete`, { version: 3, message: "完了しました。" });

    // Editor B tests cancel & retry + same-project duplicate + cross-project duplicate rejection
    const task2Res = await ctxB.request.post("/api/tasks/requests", {
      headers,
      data: {
        title: "中止と再試行テスト",
        projectId: sharedProj.id,
        requestId: crypto.randomUUID(),
      },
    });
    expect(task2Res.status()).toBe(201);
    const task2 = (await task2Res.json()) as { id: string };

    expect(
      (
        await ctxB.request.post(`/api/tasks/${task2.id}/cancel`, {
          headers,
          data: { version: 0 },
        })
      ).status(),
    ).toBe(200);
    const retryRes = await ctxB.request.post(`/api/tasks/${task2.id}/retry`, {
      headers,
      data: { version: 0 },
    });
    expect(retryRes.status()).toBe(200);
    const retriedTask = (await retryRes.json()) as { id: string };

    // Same-project duplicate succeeds, cross-project private duplicate is rejected
    expect(
      (
        await ctxB.request.patch(`/api/tasks/${retriedTask.id}/duplicates`, {
          headers,
          data: { representativeId: task1.id, version: 0 },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await ctxB.request.patch(`/api/tasks/${retriedTask.id}/duplicates`, {
          headers,
          data: { representativeId: privTask.id, version: 1 },
        })
      ).status(),
    ).toBe(404);

    // Editor B creates & updates shared schedule (owner assignee rejected with 403)
    const badSchedRes = await ctxB.request.post("/api/tasks/schedules", {
      headers,
      data: {
        title: "所有者担当は不可",
        project_id: sharedProj.id,
        assignee: "owner",
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9, minute: 0 },
        brief: { goal: "確認", work: "確認", done: "完了" },
      },
    });
    expect(badSchedRes.status()).toBe(403);

    const schedRes = await ctxB.request.post("/api/tasks/schedules", {
      headers,
      data: {
        title: "共有の定期レポート",
        project_id: sharedProj.id,
        agentId: agentA.id,
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9, minute: 0 },
        brief: { goal: "状況把握", work: "進捗集計", done: "共有完了" },
      },
    });
    expect(schedRes.status()).toBe(200);
    const sched = (await schedRes.json()) as { id: string; version: number };

    // Viewer D cannot update shared schedule (403)
    expect(
      (
        await ctxD.request.post("/api/tasks/schedules", {
          headers,
          data: {
            schedule_id: sched.id,
            version: sched.version,
            title: "閲覧者による改変",
          },
        })
      ).status(),
    ).toBe(403);

    // Editor B cannot edit project settings or AI instructions (403)
    expect(
      (
        await ctxB.request.patch(`/api/tasks/projects/${sharedProj.id}`, {
          headers,
          data: { name: "編集者による改名", color: "#205bda" },
        })
      ).status(),
    ).toBe(403);
    const instB = (await (
      await ctxB.request.get(
        `/api/tasks/instructions?project_id=${sharedProj.id}`,
      )
    ).json()) as { boardId: string; version: number; can_update: boolean };
    expect(instB.can_update).toBe(false);
    expect(
      (
        await ctxB.request.patch("/api/tasks/instructions", {
          headers,
          data: {
            boardId: instB.boardId,
            project_id: sharedProj.id,
            version: instB.version,
            instructions: "編集者は変更不可",
          },
        })
      ).status(),
    ).toBe(403);

    // Admin C can update shared project settings and AI instructions, but cannot delete project
    const adminProjRes = await ctxC.request.patch(
      `/api/tasks/projects/${sharedProj.id}`,
      {
        headers,
        data: {
          name: "共同開発プロジェクト改",
          color: "#197a4b",
          defaults: { agentId: agentA.id, instructions: "", icon: null },
          instructionsVersion: 0,
        },
      },
    );
    expect(adminProjRes.status()).toBe(200);
    expect([403, 404]).toContain(
      (
        await ctxC.request.delete(`/api/tasks/projects/${sharedProj.id}`, {
          headers,
        })
      ).status(),
    );

    const instC = (await (
      await ctxC.request.get(
        `/api/tasks/instructions?project_id=${sharedProj.id}`,
      )
    ).json()) as { boardId: string; version: number; can_update: boolean };
    expect(instC.can_update).toBe(true);
    const patchInstC = await ctxC.request.patch("/api/tasks/instructions", {
      headers,
      data: {
        boardId: instC.boardId,
        project_id: sharedProj.id,
        version: instC.version,
        instructions: "共有プロジェクトの規約: 変更前にテスト結果を確認する。",
      },
    });
    expect(patchInstC.status()).toBe(200);
    const verifyInst = (await (
      await ctxA.request.get(
        `/api/tasks/instructions?project_id=${sharedProj.id}`,
      )
    ).json()) as { instructions: string };
    expect(verifyInst.instructions).toContain("変更前にテスト結果を確認する");
  } finally {
    await ctxA.request.dispose();
    await ctxB.request.dispose();
    await ctxC.request.dispose();
    await ctxD.request.dispose();
  }
});

test("共有プロジェクトで編集者がTodo返信・タスク作成・担当変更・定期タスク作成を行い、管理者がプロジェクト設定を更新できる", async ({
  browser,
}) => {
  const ctxA = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.92" },
  });
  const ctxB = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.93" },
  });
  const ctxC = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.94" },
  });

  try {
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const pageC = await ctxC.newPage();

    await loginByAPI(pageA.request, "collab-owner@example.test");
    await loginByAPI(pageB.request, "collab-editor@example.test");
    await loginByAPI(pageC.request, "collab-admin@example.test");

    const origin = localOrigin();
    const headers = { origin };

    // Owner A sets up an AI agent, shared project, private project, and 2 shared tasks
    const agentA = await registerAgent(pageA, "相棒Codex");
    const aiA = agentClient(pageA, agentA.token);
    const sharedProj = (await (
      await pageA.request.post("/api/tasks/projects", {
        headers,
        data: { name: "プロダクト改善", color: "#205bda" },
      })
    ).json()) as { id: string };

    // Editor B has their own agent and private task to confirm isolation in dropdowns
    await registerAgent(pageB, "個人エージェント");
    await pageB.request.post("/api/tasks/requests", {
      headers,
      data: {
        title: "個人用チェックリスト",
        requestId: crypto.randomUUID(),
      },
    });

    // Owner A creates a shared task and AI asks a question
    const reviewTask = (await (
      await pageA.request.post("/api/tasks/requests", {
        headers,
        data: {
          title: "リリース前チェックの最終確認",
          description: "変更点とリリースノートを確認します。",
          projectId: sharedProj.id,
          assignedAgentId: agentA.id,
          requestId: crypto.randomUUID(),
        },
      })
    ).json()) as { id: string };
    await aiA(`/${reviewTask.id}/claim`, { assignedOnly: false });
    await aiA(`/${reviewTask.id}/questions`, {
      version: 1,
      message: "チェックリストをすべて確認しました。本番リリースを進めてもよいですか？",
      replyOptions: ["問題ありません。進めてください。", "一部文言を修正してください。"],
    });

    await pageA.request.post("/api/tasks/requests", {
      headers,
      data: {
        title: "公開ノートの文言調整",
        description: "利用案内ページの表現を整えます。",
        projectId: sharedProj.id,
        requestId: crypto.randomUUID(),
      },
    });

    await joinViaLink(pageA.request, pageB.request, sharedProj.id, "editor", headers);
    await joinViaLink(pageA.request, pageC.request, sharedProj.id, "admin", headers);

    // 1. Editor B opens Todo deck, sees shared AI question, and replies from card
    await pageB.goto("/app#todo");
    const card = pageB.locator("#cards > .card", {
      hasText: "リリース前チェックの最終確認",
    });
    await expect(card).toBeVisible();
    await expect(card).toContainText("本番リリースを進めてもよいですか？");
    await capture(pageB, "editor-todo-1280");

    await card.locator("textarea").fill("問題ありません。このまま進めてください。");
    await card.locator('button[type="submit"]').click();
    await expect(card).toBeHidden();

    // 2. Editor B opens task detail -> sees shared editor banner and replier display name
    await pageB.goto("/app#tasks");
    await pageB.getByRole("link", { name: "リリース前チェックの最終確認" }).click();
    const detail = pageB.locator("#w02");
    await expect(detail.locator(".detail-shared-note")).toContainText(
      "共有プロジェクト（編集者）",
    );
    await expect(detail).toContainText("collab-editor");
    await expect(detail).toContainText("問題ありません。このまま進めてください。");
    await capture(pageB, "editor-detail-1280");

    await pageB.setViewportSize({ width: 390, height: 844 });
    await expect(detail.locator(".detail-shared-note")).toBeVisible();
    await capture(pageB, "editor-detail-390");
    await pageB.setViewportSize({ width: 1280, height: 800 });

    // 3. Editor B creates a new task in the shared project via request composer comboboxes
    await pageB.goto("/app#tasks");
    await pageB.locator("#new-request").click();
    const reqDialog = pageB.getByRole("dialog", { name: "AI にタスクを依頼" });
    await expect(reqDialog).toBeVisible();
    await chooseOption(reqDialog.getByRole("combobox", { name: /プロジェクト/ }), sharedProj.id);

    // Assignee combobox must show Owner A's agent, Editor B's own AI with attribution, and editable members
    const assigneeCombo = reqDialog.getByRole("combobox", { name: /担当/ });
    await assigneeCombo.click();
    await expect(pageB.getByRole("option", { name: "相棒Codex" })).toBeVisible();
    await expect(pageB.getByRole("option", { name: "個人エージェント（自分のAI）" })).toBeVisible();
    await expect(pageB.getByRole("option", { name: /^自分（/ })).toBeVisible();
    await pageB.getByRole("option", { name: "相棒Codex" }).click();
    await expect(assigneeCombo).toHaveAttribute("data-value", agentA.id);

    // Prerequisite candidates must include shared project task and exclude B's private task
    await reqDialog.locator(".task-links summary").click();
    await expect(reqDialog.locator(".prerequisites")).toContainText("公開ノートの文言調整");
    await expect(reqDialog.locator(".prerequisites")).not.toContainText("個人用チェックリスト");

    await reqDialog.getByLabel("タイトル").fill("共有タスクを編集者から追加");
    await reqDialog
      .getByLabel(/作業内容/)
      .fill("共有プロジェクトの担当 AI へ新しい確認依頼を登録します。");
    await capture(pageB, "editor-composer-1280");
    await reqDialog.getByRole("button", { name: "依頼を登録" }).click();
    await expect(reqDialog).toBeHidden();
    await pageB.goto("/app#tasks");
    await expect(pageB.getByText("共有タスクを編集者から追加")).toBeVisible();

    // 4. Editor B edits assignment on pending shared task via assignment modal
    await pageB.getByRole("link", { name: "公開ノートの文言調整" }).click();
    await pageB.locator("#w02 .assignment-button").click();
    const assignDialog = pageB.locator("dialog.assignment-dialog[open]");
    await expect(assignDialog).toBeVisible();
    await expect(assignDialog).toContainText("相棒Codex");
    await expect(assignDialog).toContainText("個人エージェント（自分のAI）");
    await expect(assignDialog).toContainText("自分");
    await assignDialog.getByLabel("相棒Codex").check();
    await assignDialog.getByRole("button", { name: "保存" }).click();
    await expect(assignDialog).toBeHidden();

    // 5. Editor B creates a periodic schedule in the shared project
    await pageB.goto("/app#schedules");
    await pageB.locator("#new-plan").click();
    const planDialog = pageB.getByRole("dialog", { name: "定期予定を追加" });
    await expect(planDialog).toBeVisible();
    await chooseOption(planDialog.getByRole("combobox", { name: "プロジェクト" }), sharedProj.id);
    const planAssignee = planDialog.getByRole("combobox", { name: "担当" });
    await expect(planAssignee).toHaveAttribute("data-value", agentA.id);
    await planDialog.getByLabel("タイトル").fill("共有プロジェクト週次レビュー");
    await chooseOption(planDialog.locator("[name=frequency]"), "daily");
    await planDialog.locator("[name=clock]").fill("10:00");
    await planDialog.locator("[name=goal]").fill("品質維持");
    await planDialog.locator("[name=work]").fill("未解決の課題を棚卸しする");
    await planDialog.locator("[name=done]").fill("優先度を合意できた");
    const savedPlan = pageB.waitForResponse(
      (res) => res.url().endsWith("/api/tasks/schedules") && res.request().method() === "POST",
    );
    await planDialog.getByRole("button", { name: "保存する" }).click();
    expect((await savedPlan).status()).toBe(200);
    await expect(planDialog).toBeHidden();
    await pageB.reload();
    await expect(pageB.getByRole("link", { name: /共有プロジェクト週次レビュー/ })).toBeVisible();

    // 6. Admin C edits shared project settings via Project Detail (defaultAgent uses Owner A's agents, delete hidden)
    await pageC.goto("/app#projects");
    const sharedProjLink = pageC.getByRole("link", { name: /プロダクト改善/ });
    await expect(sharedProjLink).toBeVisible();
    await sharedProjLink.click();
    const editProjDetail = pageC.locator("#project-detail");
    await expect(editProjDetail).toBeVisible();
    await expect(editProjDetail.getByRole("tab", { name: /^共有/ })).toBeVisible();
    await expect(editProjDetail.getByRole("button", { name: "削除" })).toHaveCount(0);

    // Keyboard select Owner A's AI agent in defaultAgent combobox
    const defaultAgentCombo = editProjDetail.getByRole("combobox", {
      name: /既定の担当 AI/,
    });
    await defaultAgentCombo.focus();
    await pageC.keyboard.press("Enter");
    await pageC.keyboard.press("ArrowDown");
    await pageC.keyboard.press("Enter");
    await expect(defaultAgentCombo).toHaveAttribute("data-value", agentA.id);

    await editProjDetail.getByRole("textbox", { name: "プロジェクト名" }).fill("プロダクト改善 v2");
    await capture(pageC, "admin-project-edit-1280");
    await editProjDetail.getByRole("button", { name: "保存" }).click();
    await expect(editProjDetail.locator("#project-edit-status")).toHaveText("変更を保存しました。");

    await pageC.goto("/app#projects");
    await pageC.reload();
    await expect(
      pageC.getByRole("link", { name: /プロダクト改善 v2/ }),
    ).toBeVisible();
    await pageC.setViewportSize({ width: 390, height: 844 });
    await capture(pageC, "admin-projects-390");

    // Admin C opens AI instructions for shared project cleanly (Hayate consult hidden in Step 2)
    await pageC.setViewportSize({ width: 1280, height: 800 });
    await pageC.goto("/app#instructions");
    await chooseOption(pageC.locator("#board-instructions").getByRole("combobox", { name: "適用先" }), sharedProj.id);
    await expect(pageC.locator("#board-instructions [data-consult-overview]")).toBeVisible();
    await expect(pageC.locator("#board-instructions [data-learning-panel]")).toBeHidden();
    await pageC.locator('#board-instructions button[data-hook="on_claim"]').click();
    await expect(pageC.locator("#board-instructions [data-consult]")).toBeVisible();
  } finally {
    await ctxA.close();
    await ctxB.close();
    await ctxC.close();
  }
});

test.describe("タッチ操作の共有タスク作成", () => {
  test.use({ isMobile: true, hasTouch: true });

  test("タッチで共有プロジェクトと担当AIの選択欄を操作できる", async ({ browser }) => {
    const ctxA = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-for": "192.0.2.95" },
    });
    const ctxB = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      extraHTTPHeaders: { "x-forwarded-for": "192.0.2.96" },
    });
    try {
      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();
      await loginByAPI(pageA.request, "collab-touch-owner@example.test");
      await loginByAPI(pageB.request, "collab-touch-editor@example.test");
      const headers = { origin: localOrigin() };
      const agentA = await registerAgent(pageA, "タッチCodex");
      const proj = (await (
        await pageA.request.post("/api/tasks/projects", {
          headers,
          data: { name: "タッチ共有企画", color: "#205bda" },
        })
      ).json()) as { id: string };
      await joinViaLink(pageA.request, pageB.request, proj.id, "editor", headers);

      await pageB.goto("/app#create");
      const projCombo = pageB.getByRole("combobox", { name: /プロジェクト/ });
      await expect(projCombo).toBeVisible();
      await projCombo.tap();
      await pageB.getByRole("option", { name: "タッチ共有企画" }).tap();
      await expect(projCombo).toHaveAttribute("data-value", proj.id);

      const agentCombo = pageB.getByRole("combobox", { name: /担当/ });
      await agentCombo.tap();
      await pageB.getByRole("option", { name: "タッチCodex" }).tap();
      await expect(agentCombo).toHaveAttribute("data-value", agentA.id);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});

test("共有メンバーが自分の未着手タスクを編集して共有プロジェクトへ紐付けでき、不可の操作は候補から除外される", async ({
  browser,
}) => {
  const ctxA = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.97" },
  });
  const ctxB = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.98" },
  });
  const ctxD = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.99" },
  });

  try {
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const pageD = await ctxD.newPage();

    await loginByAPI(pageA.request, "link-ui-owner@example.test");
    await loginByAPI(pageB.request, "link-ui-editor@example.test");
    await loginByAPI(pageD.request, "link-ui-viewer@example.test");

    const origin = localOrigin();
    const headers = { origin };

    await registerAgent(pageA, "所有者AI");
    const agentB = await registerAgent(pageB, "個人AI");

    const sharedProj = (await (
      await pageA.request.post("/api/tasks/projects", {
        headers,
        data: { name: "共有連携プロジェクト", color: "#205bda" },
      })
    ).json()) as { id: string };

    expect(
      (
        await pageA.request.post(`/api/tasks/projects/${sharedProj.id}/tags`, {
          headers,
          data: { name: "要確認", color: "#205bda" },
        })
      ).status(),
    ).toBe(201);

    const ownProjB = (await (
      await pageB.request.post("/api/tasks/projects", {
        headers,
        data: { name: "個人プロジェクト", color: "#197a4b" },
      })
    ).json()) as { id: string };

    await joinViaLink(pageA.request, pageB.request, sharedProj.id, "editor", headers);
    await joinViaLink(pageA.request, pageD.request, sharedProj.id, "viewer", headers);

    // 1. PC (1280px): Editor B creates an unclassified own-board task assigned to their own AI,
    //    then opens task detail -> edits -> links it to the shared project and selects a shared tag.
    const ownTask = (await (
      await pageB.request.post("/api/tasks/requests", {
        headers,
        data: {
          title: "未分類の共有候補タスク",
          description: "後から共有プロジェクトへ紐付けます。",
          assignedAgentId: agentB.id,
          requestId: crypto.randomUUID(),
        },
      })
    ).json()) as { id: string };

    await pageB.goto("/app#tasks");
    await pageB.getByRole("link", { name: "未分類の共有候補タスク" }).click();
    const detailB = pageB.locator("#w02");
    await expect(detailB).toBeVisible();
    await expect(detailB.locator(".detail-shared-note")).toHaveCount(0);

    await detailB.locator("#edit-request").click();
    const editDialog = pageB.getByRole("dialog", { name: "依頼を編集" });
    await expect(editDialog).toBeVisible();
    await chooseOption(editDialog.getByRole("combobox", { name: /プロジェクト/ }), sharedProj.id);
    await editDialog.getByLabel("要確認").check();
    await saveLinkShot(pageB, "edit-link-shared-1280.png");

    const savedPatch = pageB.waitForResponse(
      (res) =>
        res.url().endsWith(`/api/tasks/requests/${ownTask.id}`) &&
        res.request().method() === "PATCH",
    );
    await editDialog.getByRole("button", { name: "変更を保存" }).click();
    expect((await savedPatch).status()).toBe(200);
    await expect(editDialog).toBeHidden();

    // Task detail refreshes seamlessly with shared banner, shared project label, and selected shared tag
    await expect(detailB.locator(".detail-shared-note")).toContainText("共有プロジェクト（編集者）");
    await expect(detailB).toContainText("共有連携プロジェクト");
    await expect(detailB).toContainText("要確認");
    await saveLinkShot(pageB, "detail-linked-shared-1280.png");

    // Owner A immediately sees the migrated task on their board and detail
    await pageA.goto("/app#tasks");
    await expect(pageA.getByRole("link", { name: "未分類の共有候補タスク" })).toBeVisible();
    await pageA.getByRole("link", { name: "未分類の共有候補タスク" }).click();
    const detailA = pageA.locator("#w02");
    await expect(detailA).toContainText("後から共有プロジェクトへ紐付けます。");
    await expect(detailA).toContainText("個人AI");
    await expect(detailA).toContainText("要確認");

    // 2. Adding a subtask under an own-board parent excludes the shared project from the combobox
    const ownParent = (await (
      await pageB.request.post("/api/tasks/requests", {
        headers,
        data: {
          title: "個人の親タスク",
          projectId: ownProjB.id,
          requestId: crypto.randomUUID(),
        },
      })
    ).json()) as { id: string };
    await pageB.goto(`/app#tasks/${ownParent.id}`);
    await pageB.reload();
    await expect(detailB).toContainText("個人の親タスク");
    await detailB.getByRole("button", { name: /サブタスクを追加/ }).click();
    const subDialog = pageB.getByRole("dialog", { name: "サブタスクを追加" });
    await expect(subDialog).toBeVisible();
    const subProjCombo = subDialog.getByRole("combobox", { name: /プロジェクト/ });
    await subProjCombo.click();
    const subProjList = subProjCombo.locator("..").getByRole("listbox");
    await expect(subProjList.getByRole("option", { name: "個人プロジェクト" })).toBeVisible();
    await expect(subProjList.getByRole("option", { name: "共有連携プロジェクト" })).toHaveCount(0);
    await saveLinkShot(pageB, "subtask-own-parent-1280.png");
    await subDialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(subDialog).toBeHidden();

    // 3. Editing an existing own-board schedule excludes shared project; creating a new schedule includes it
    const ownSchedRes = await pageB.request.post("/api/tasks/schedules", {
      headers,
      data: {
        title: "個人の定期作業",
        project_id: ownProjB.id,
        agentId: agentB.id,
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9, minute: 0 },
        brief: { goal: "個人確認", work: "棚卸し", done: "メモ更新" },
      },
    });
    expect(ownSchedRes.status()).toBe(200);
    const ownSched = (await ownSchedRes.json()) as { id: string; version: number };

    await pageB.goto("/app#schedules");
    await pageB.reload();
    await pageB.getByRole("link", { name: /個人の定期作業/ }).click();
    const editSchedBtn = pageB.locator(`[data-edit-plan="${ownSched.id}"]`);
    await expect(editSchedBtn).toBeVisible();
    await editSchedBtn.click();
    const editPlanDialog = pageB.getByRole("dialog", { name: "定期予定を編集" });
    await expect(editPlanDialog).toBeVisible();
    const editPlanProj = editPlanDialog.getByRole("combobox", { name: "プロジェクト" });
    await editPlanProj.click();
    const editPlanList = editPlanProj.locator("..").getByRole("listbox");
    await expect(editPlanList.getByRole("option", { name: "個人プロジェクト" })).toBeVisible();
    await expect(editPlanList.getByRole("option", { name: "共有連携プロジェクト" })).toHaveCount(0);
    await saveLinkShot(pageB, "schedule-edit-own-1280.png");
    await editPlanDialog.getByRole("button", { name: "閉じる" }).click();
    await expect(editPlanDialog).toBeHidden();

    await pageB.goto("/app#schedules");
    await pageB.locator("#new-plan").click();
    const newPlanDialog = pageB.getByRole("dialog", { name: "定期予定を追加" });
    await expect(newPlanDialog).toBeVisible();
    const newPlanProj = newPlanDialog.getByRole("combobox", { name: "プロジェクト" });
    await newPlanProj.click();
    const newPlanList = newPlanProj.locator("..").getByRole("listbox");
    await expect(newPlanList.getByRole("option", { name: "共有連携プロジェクト" })).toBeVisible();
    await newPlanDialog.getByRole("button", { name: "閉じる" }).click();
    await expect(newPlanDialog).toBeHidden();

    // 4. Mobile (390px): Editor B links an own-project task into the shared project via edit modal
    const mobileTask = (await (
      await pageB.request.post("/api/tasks/requests", {
        headers,
        data: {
          title: "スマホから共有へ移動",
          projectId: ownProjB.id,
          requestId: crypto.randomUUID(),
        },
      })
    ).json()) as { id: string };
    await pageB.setViewportSize({ width: 390, height: 844 });
    await pageB.goto(`/app#tasks/${mobileTask.id}`);
    await pageB.reload();
    await expect(detailB).toContainText("スマホから共有へ移動");
    await detailB.locator("#edit-request").click();
    const mobileEditDialog = pageB.getByRole("dialog", { name: "依頼を編集" });
    await expect(mobileEditDialog).toBeVisible();
    await chooseOption(mobileEditDialog.getByRole("combobox", { name: /プロジェクト/ }), sharedProj.id);
    const mobilePatch = pageB.waitForResponse(
      (res) =>
        res.url().endsWith(`/api/tasks/requests/${mobileTask.id}`) &&
        res.request().method() === "PATCH",
    );
    await mobileEditDialog.getByRole("button", { name: "変更を保存" }).click();
    expect((await mobilePatch).status()).toBe(200);
    await expect(mobileEditDialog).toBeHidden();
    await expect(detailB.locator(".detail-shared-note")).toContainText("共有プロジェクト（編集者）");
    await expect(detailB).toContainText("共有連携プロジェクト");
    await saveLinkShot(pageB, "detail-linked-shared-390.png");

    // 5. Scenario: failure -> recovery (duplicate group blocks with 409, detaching lets retry succeed),
    //    viewer linking is 403, moving existing own schedule via API is 403
    const dupRep = (await (
      await pageB.request.post("/api/tasks/requests", {
        headers,
        data: { title: "重複代表タスク", requestId: crypto.randomUUID() },
      })
    ).json()) as { id: string };
    const dupChild = (await (
      await pageB.request.post("/api/tasks/requests", {
        headers,
        data: { title: "重複メンバータスク", requestId: crypto.randomUUID() },
      })
    ).json()) as { id: string; requestUpdatedAt: string };
    expect(
      (
        await pageB.request.patch(`/api/tasks/${dupChild.id}/duplicates`, {
          headers,
          data: { representativeId: dupRep.id, version: 0 },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await pageB.request.patch(`/api/tasks/requests/${dupChild.id}`, {
          headers,
          data: {
            projectId: sharedProj.id,
            requestVersion: Date.parse(dupChild.requestUpdatedAt),
          },
        })
      ).status(),
    ).toBe(409);
    expect(
      (
        await pageB.request.patch(`/api/tasks/${dupChild.id}/duplicates`, {
          headers,
          data: { representativeId: null, version: 1 },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await pageB.request.patch(`/api/tasks/requests/${dupChild.id}`, {
          headers,
          data: {
            projectId: sharedProj.id,
            requestVersion: Date.parse(dupChild.requestUpdatedAt),
          },
        })
      ).status(),
    ).toBe(200);

    const viewerTask = (await (
      await pageD.request.post("/api/tasks/requests", {
        headers,
        data: { title: "閲覧者タスク", requestId: crypto.randomUUID() },
      })
    ).json()) as { id: string; requestUpdatedAt: string };
    expect(
      (
        await pageD.request.patch(`/api/tasks/requests/${viewerTask.id}`, {
          headers,
          data: {
            projectId: sharedProj.id,
            requestVersion: Date.parse(viewerTask.requestUpdatedAt),
          },
        })
      ).status(),
    ).toBe(403);

    expect(
      (
        await pageB.request.post("/api/tasks/schedules", {
          headers,
          data: {
            schedule_id: ownSched.id,
            version: ownSched.version,
            project_id: sharedProj.id,
          },
        })
      ).status(),
    ).toBe(403);
  } finally {
    await ctxA.close();
    await ctxB.close();
    await ctxD.close();
  }
});
