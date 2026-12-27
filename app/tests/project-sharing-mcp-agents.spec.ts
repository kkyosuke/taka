import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { localOrigin, loginByAPI, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.95" } });

const evidenceDir = resolve(process.cwd(), "../docs/pr-evidence/project-sharing-step5");
const captureEvidence = process.env.TAKA_CAPTURE_STEP5_EVIDENCE === "1";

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

async function connectMcp(origin: string, token: string, name: string) {
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", origin), {
      requestInit: {
        headers: {
          authorization: `Bearer ${token}`,
          "x-forwarded-for": "192.0.2.95",
        },
      },
    }),
  );
  return client;
}

async function callMcp(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
) {
  const res = await client.callTool({ name, arguments: args });
  expect(res.isError, JSON.stringify(res.content)).toBeFalsy();
  return res.structuredContent as Record<string, unknown>;
}

test("共有プロジェクトでのメンバー AI (MCP / Bearer) の権限・実行・指示更新・失効・引き継ぎを API で検証する @api", async ({
  playwright,
}) => {
  const origin = localOrigin();
  const headers = { origin };
  const contextOptions = {
    baseURL: origin,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.95" },
  };

  const ctxOwner = { request: await playwright.request.newContext(contextOptions) };
  const ctxEditor = { request: await playwright.request.newContext(contextOptions) };
  const ctxAdmin = { request: await playwright.request.newContext(contextOptions) };
  const ctxViewer = { request: await playwright.request.newContext(contextOptions) };
  const clients: Client[] = [];

  try {
    await loginByAPI(ctxOwner.request, "step5-api-owner@example.test");
    await loginByAPI(ctxEditor.request, "step5-api-editor@example.test");
    await loginByAPI(ctxAdmin.request, "step5-api-admin@example.test");
    await loginByAPI(ctxViewer.request, "step5-api-viewer@example.test");

    const ownerAgent = await registerAgent(ctxOwner, "Owner-AI");
    const editorAgent = await registerAgent(ctxEditor, "Editor-AI");
    const adminBasicAgent = await registerAgent(ctxAdmin, "Admin-Basic-AI");
    const adminMgrAgent = await registerAgent(ctxAdmin, "Admin-Mgr-AI");
    const viewerAgent = await registerAgent(ctxViewer, "Viewer-AI");

    // Grant manageInstructions + manageProjects to Editor-AI (should STILL be blocked on shared project!) and Admin-Mgr-AI
    expect(
      (
        await ctxEditor.request.patch(`/api/tasks/agents/${editorAgent.id}`, {
          headers,
          data: { manageInstructions: true, manageProjects: true },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await ctxAdmin.request.patch(`/api/tasks/agents/${adminMgrAgent.id}`, {
          headers,
          data: { manageInstructions: true, manageProjects: true },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await ctxViewer.request.patch(`/api/tasks/agents/${viewerAgent.id}`, {
          headers,
          data: { manageInstructions: true, manageProjects: true },
        })
      ).status(),
    ).toBe(200);

    const sharedProj = (await (
      await ctxOwner.request.post("/api/tasks/projects", {
        headers,
        data: { name: "MCP共有プロジェクト", color: "#205bda" },
      })
    ).json()) as { id: string };
    const privateProj = (await (
      await ctxOwner.request.post("/api/tasks/projects", {
        headers,
        data: { name: "所有者非公開プロジェクト", color: "#64748b" },
      })
    ).json()) as { id: string };

    // Set Owner board-wide secret instructions & shared project instructions
    const ownerBoardSnap = (await (await ctxOwner.request.get("/api/tasks/board")).json()) as {
      boardId: string;
    };
    expect(
      (
        await ctxOwner.request.patch("/api/tasks/instructions", {
          headers,
          data: {
            boardId: ownerBoardSnap.boardId,
            version: 0,
            instructions: "所有者の秘密ボード全体ルール",
          },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await ctxOwner.request.patch("/api/tasks/instructions", {
          headers,
          data: {
            boardId: ownerBoardSnap.boardId,
            project_id: sharedProj.id,
            version: 1,
            instructions: "共有プロジェクトの初期ルール",
          },
        })
      ).status(),
    ).toBe(200);

    expect((await ctxOwner.request.patch("/api/account/plan", { headers, data: { planId: "pro" } })).status()).toBe(200);
    await joinViaLink(ctxOwner.request, ctxEditor.request, sharedProj.id, "editor", headers);
    await joinViaLink(ctxOwner.request, ctxAdmin.request, sharedProj.id, "admin", headers);
    await joinViaLink(ctxOwner.request, ctxViewer.request, sharedProj.id, "viewer", headers);

    // Owner creates a private task and a shared task assigned to Editor-AI
    const privTask = (await (
      await ctxOwner.request.post("/api/tasks/requests", {
        headers,
        data: {
          requestId: crypto.randomUUID(),
          title: "非公開ボードタスク",
          projectId: privateProj.id,
        },
      })
    ).json()) as { id: string };

    const assignedTaskRes = await ctxOwner.request.post("/api/tasks/requests", {
      headers,
      data: {
        requestId: crypto.randomUUID(),
        title: "編集者AIへ直接割り当てた共有タスク",
        description: "MCP 経由で引き受けて進捗・確認・完了を実行する",
        projectId: sharedProj.id,
        assignedAgentId: editorAgent.id,
      },
    });
    expect(assignedTaskRes.status()).toBe(201);
    const assignedTask = (await assignedTaskRes.json()) as { id: string; assignedAgentId: string };
    const editorProxyId = `proxy:${sharedProj.id}:${editorAgent.id}`;
    expect(assignedTask.assignedAgentId).toBe(editorProxyId);

    // Connect real StreamableHTTP MCP clients for Editor, Admin (basic + mgr), and Viewer
    const mcpEditor = await connectMcp(origin, editorAgent.token, "editor-mcp");
    const mcpAdminBasic = await connectMcp(origin, adminBasicAgent.token, "admin-basic-mcp");
    const mcpAdminMgr = await connectMcp(origin, adminMgrAgent.token, "admin-mgr-mcp");
    const mcpViewer = await connectMcp(origin, viewerAgent.token, "viewer-mcp");
    clients.push(mcpEditor, mcpAdminBasic, mcpAdminMgr, mcpViewer);

    expect(mcpEditor.getInstructions()).toContain("共有プロジェクト");

    // 1. Viewer AI: read-only access, no private tasks, no target board rules, writes rejected
    const viewerProjects = await callMcp(mcpViewer, "list_projects");
    expect(
      (viewerProjects.projects as { id: string; role?: string }[]).some(
        (p) => p.id === sharedProj.id && p.role === "viewer",
      ),
    ).toBe(true);
    expect(
      (viewerProjects.projects as { id: string }[]).some((p) => p.id === privateProj.id),
    ).toBe(false);

    const viewerTasks = await callMcp(mcpViewer, "list_tasks");
    expect((viewerTasks.tasks as { id: string }[]).map((t) => t.id)).toEqual([assignedTask.id]);
    const viewerClaimable = await callMcp(mcpViewer, "list_tasks", { claimable_only: true });
    expect((viewerClaimable.tasks as unknown[]).length).toBe(0);
    const viewerPending = await callMcp(mcpViewer, "get_pending_actions");
    expect((viewerPending.actions as unknown[]).length).toBe(0);

    const viewerInst = await callMcp(mcpViewer, "get_instructions", { project_id: sharedProj.id });
    expect(viewerInst.instructions).toBe("共有プロジェクトの初期ルール");
    expect(viewerInst.board_instructions).toBe("");
    expect(viewerInst.can_update).toBe(false);
    expect(JSON.stringify(viewerInst)).not.toContain("所有者の秘密ボード全体ルール");

    expect(
      (await mcpViewer.callTool({ name: "get_task", arguments: { task_id: privTask.id } })).isError,
    ).toBe(true);
    expect(
      (
        await mcpViewer.callTool({
          name: "create_task",
          arguments: { title: "閲覧者作成不可", project_id: sharedProj.id },
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await mcpViewer.callTool({
          name: "claim_task",
          arguments: { task_id: assignedTask.id, assigned_only: false },
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await mcpViewer.callTool({
          name: "update_instructions",
          arguments: { project_id: sharedProj.id, version: 2, instructions: "不可" },
        })
      ).isError,
    ).toBe(true);

    // 2. Editor AI: pending actions -> claim -> progress -> review question -> human approval -> complete
    const editorPending = await callMcp(mcpEditor, "get_pending_actions");
    expect(editorPending.actions).toMatchObject([
      { id: assignedTask.id, reason: "assigned_ready" },
    ]);

    const claimed = await callMcp(mcpEditor, "claim_task", { task_id: assignedTask.id });
    expect(claimed.agentId).toBe(editorProxyId);
    expect(claimed.status).toBe("in_progress");

    const progressed = await callMcp(mcpEditor, "report_progress", {
      task_id: assignedTask.id,
      version: 1,
      status: "in_progress",
      message: "仕様を整理しました",
    });
    expect(progressed.version).toBe(2);

    const reviewReq = await callMcp(mcpEditor, "report_progress", {
      task_id: assignedTask.id,
      version: 2,
      status: "waiting_for_input",
      question_type: "review",
      message: "確認をお願いします",
    });
    expect(reviewReq.version).toBe(3);

    // Editor human approves from shared board
    const questionEvent = (reviewReq.events as { id: string; kind: string }[]).at(-1)!;
    const replyRes = await ctxEditor.request.post(`/api/tasks/${assignedTask.id}/replies`, {
      headers,
      data: {
        version: 3,
        questionId: questionEvent.id,
        reviewDecision: "approve",
        message: "承認します",
      },
    });
    expect(replyRes.status()).toBe(200);

    const completed = await callMcp(mcpEditor, "complete_task", {
      task_id: assignedTask.id,
      version: 4,
      summary: "完了しました",
    });
    expect(completed.status).toBe("completed");

    // Editor AI creates a shared task & schedule, but CANNOT update instructions or project even with flags!
    const createdByEditorAi = await callMcp(mcpEditor, "create_task", {
      title: "編集者AIが起票した進行中検証タスク",
      description: "降格後の失効と引き継ぎを確認する",
      project_id: sharedProj.id,
    });
    const createdId = String(createdByEditorAi.id);
    await callMcp(mcpEditor, "claim_task", { task_id: createdId, assigned_only: false });

    const createdSched = await callMcp(mcpEditor, "create_schedule", {
      title: "編集者AIの定期点検",
      project_id: sharedProj.id,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      brief: { goal: "品質維持", work: "確認", done: "報告" },
    });
    expect(createdSched.assigneeAgentId).toBe(editorProxyId);
    const editorScheds = await callMcp(mcpEditor, "list_schedules");
    expect((editorScheds.schedules as { id: string }[]).some((s) => s.id === createdSched.id)).toBe(true);

    expect(
      (
        await mcpEditor.callTool({
          name: "update_instructions",
          arguments: { project_id: sharedProj.id, version: 2, instructions: "編集者は不可" },
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await mcpEditor.callTool({
          name: "update_project",
          arguments: { project_id: sharedProj.id, name: "編集者は不可" },
        })
      ).isError,
    ).toBe(true);

    // 3. Admin AI: basic (no flags) blocked; mgr (admin + flags) updates instructions & project
    expect(
      (
        await mcpAdminBasic.callTool({
          name: "update_instructions",
          arguments: { project_id: sharedProj.id, version: 2, instructions: "権限なし" },
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await mcpAdminBasic.callTool({
          name: "update_project",
          arguments: { project_id: sharedProj.id, name: "権限なし" },
        })
      ).isError,
    ).toBe(true);

    const adminInst = await callMcp(mcpAdminMgr, "get_instructions", { project_id: sharedProj.id });
    expect(adminInst.can_update).toBe(true);
    const updatedInst = await callMcp(mcpAdminMgr, "update_instructions", {
      project_id: sharedProj.id,
      version: adminInst.version,
      instructions: "管理者AIが更新した共有ルール",
    });
    expect(updatedInst.changed).toBe(true);
    const updatedProj = await callMcp(mcpAdminMgr, "update_project", {
      project_id: sharedProj.id,
      name: "MCP共有プロジェクト改",
    });
    expect(updatedProj.name).toBe("MCP共有プロジェクト改");

    // 4. Revocation: Owner downgrades Editor B -> viewer -> Editor-AI immediately blocked on in-progress task
    const editorSnap = (await (await ctxEditor.request.get("/api/tasks/board")).json()) as {
      currentUserId: string;
    };
    expect(
      (
        await ctxOwner.request.patch(
          `/api/tasks/projects/${sharedProj.id}/members/${editorSnap.currentUserId}`,
          { headers, data: { role: "viewer" } },
        )
      ).status(),
    ).toBe(200);

    expect(
      (
        await mcpEditor.callTool({
          name: "report_progress",
          arguments: {
            task_id: createdId,
            version: 1,
            status: "in_progress",
            message: "降格後は拒否される",
          },
        })
      ).isError,
    ).toBe(true);

    // Owner sees assigneeDisabled: true and can hand off to Owner-AI
    const ownerDetail = (await (await ctxOwner.request.get(`/api/tasks/${createdId}`)).json()) as {
      assigneeDisabled: boolean;
      version: number;
    };
    expect(ownerDetail.assigneeDisabled).toBe(true);
    expect(
      (
        await ctxOwner.request.post(`/api/tasks/${createdId}/work`, {
          headers,
          data: {
            kind: "handoff",
            version: ownerDetail.version,
            targetId: ownerAgent.id,
            note: "権限変更のため所有者AIへ引き継ぎ",
          },
        })
      ).status(),
    ).toBe(200);
  } finally {
    await Promise.allSettled(clients.map((c) => c.close()));
    await ctxOwner.request.dispose();
    await ctxEditor.request.dispose();
    await ctxAdmin.request.dispose();
    await ctxViewer.request.dispose();
  }
});

test("共有プロジェクトでメンバーAIの割当・実行表示・失効時引き継ぎバナーと CLS ゼロをブラウザで検証する", async ({
  browser,
}) => {
  const ctxA = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.96" },
  });
  const ctxB = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.97" },
  });
  const ctxD = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.98" },
  });
  let mcpEditor: Client | undefined;

  try {
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const pageD = await ctxD.newPage();

    await loginByAPI(pageA.request, "step5-ui-owner@example.test");
    await loginByAPI(pageB.request, "step5-ui-editor@example.test");
    await loginByAPI(pageD.request, "step5-ui-viewer@example.test");

    const origin = localOrigin();
    const headers = { origin };

    const ownerAgent = await registerAgent(pageA, "アリスClaude");
    const editorAgent = await registerAgent(pageB, "ボブCodex");
    await registerAgent(pageD, "閲覧者AI");

    const proj = (await (
      await pageA.request.post("/api/tasks/projects", {
        headers,
        data: { name: "チームAI共同運用", color: "#205bda" },
      })
    ).json()) as { id: string };

    await joinViaLink(pageA.request, pageB.request, proj.id, "editor", headers);
    await joinViaLink(pageA.request, pageD.request, proj.id, "viewer", headers);

    const editorBoard = (await (await pageB.request.get("/api/tasks/board")).json()) as {
      currentUserId: string;
    };
    const editorId = editorBoard.currentUserId;
    const ownerBoard = (await (await pageA.request.get("/api/tasks/board")).json()) as {
      projects: {
        id: string;
        memberAgents?: { id: string; name: string; ownerName: string }[];
      }[];
    };
    const memberAgentInfo = ownerBoard.projects
      .find((p) => p.id === proj.id)
      ?.memberAgents?.find((a) => a.name === "ボブCodex");
    expect(memberAgentInfo).toBeTruthy();
    const memberAiLabel = `ボブCodex（${memberAgentInfo!.ownerName}）`;

    const pendingTask = (await (
      await pageA.request.post("/api/tasks/requests", {
        headers,
        data: {
          requestId: crypto.randomUUID(),
          title: "共有API仕様の実装レビュー",
          description: "OpenAPI 定義とレスポンス型の整合を確認してください。",
          projectId: proj.id,
        },
      })
    ).json()) as { id: string };

    // 1. Measure skeleton-to-loaded CLS < 0.001 on #tasks for Owner A
    await pageA.addInitScript(() => {
      const entries: Array<{ startTime: number; value: number; hadRecentInput: boolean }> = [];
      (window as unknown as { __clsEntries: typeof entries }).__clsEntries = entries;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const ls = entry as unknown as {
            startTime: number;
            value?: number;
            hadRecentInput?: boolean;
          };
          entries.push({
            startTime: ls.startTime,
            value: ls.value || 0,
            hadRecentInput: Boolean(ls.hadRecentInput),
          });
        }
      }).observe({ type: "layout-shift", buffered: true });
    });

    let releaseBoard!: () => void;
    const boardGate = new Promise<void>((resolve) => {
      releaseBoard = resolve;
    });
    await pageA.route(
      "**/api/tasks/board",
      async (route) => {
        await boardGate;
        await route.continue();
      },
      { times: 1 },
    );

    await pageA.goto("/app#tasks");
    const boardEl = pageA.locator("#board");
    const titleHeading = pageA.getByRole("heading", { name: "タスク一覧" });
    const mainNav = pageA.getByRole("navigation", { name: "メイン" });
    const beforeTitleBox = await titleHeading.boundingBox();
    const beforeNavBox = await mainNav.boundingBox();
    const clsStart = await pageA.evaluate(() => performance.now());
    releaseBoard();

    await expect(boardEl.getByText("共有API仕様の実装レビュー")).toBeVisible();
    const afterTitleBox = await titleHeading.boundingBox();
    const afterNavBox = await mainNav.boundingBox();
    expect(Math.round((afterTitleBox?.y ?? -1) * 10)).toBe(Math.round((beforeTitleBox?.y ?? -2) * 10));
    expect(Math.round((afterNavBox?.y ?? -1) * 10)).toBe(Math.round((beforeNavBox?.y ?? -2) * 10));
    const clsTotal = await pageA.evaluate(async (since) => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const list =
        (window as unknown as {
          __clsEntries?: Array<{ startTime: number; value: number; hadRecentInput: boolean }>;
        }).__clsEntries ?? [];
      return list
        .filter((e) => e.startTime >= since && !e.hadRecentInput)
        .reduce((sum, e) => sum + e.value, 0);
    }, clsStart);
    expect(clsTotal).toBeLessThan(0.001);

    // 2. Owner A opens assignment modal -> sees Bob's AI with attribution, NOT Viewer's AI
    await boardEl.getByRole("link", { name: "共有API仕様の実装レビュー" }).click();
    await pageA.locator("#w02 .assignment-button").click();
    const assignDialog = pageA.locator("dialog.assignment-dialog[open]");
    await expect(assignDialog).toBeVisible();
    await expect(assignDialog).toContainText(memberAiLabel);
    await expect(assignDialog).not.toContainText("閲覧者AI");
    await assignDialog.getByLabel(memberAiLabel).check();
    await saveShot(pageA, "owner-assign-member-ai-1280.png");
    await assignDialog.getByRole("button", { name: "保存" }).click();
    await expect(assignDialog).toBeHidden();
    await expect(pageA.locator("#w02 .assignment-button")).toContainText(`担当予定: ${memberAiLabel}`);

    // 3. Editor B's AI claims via MCP & reports progress -> Owner sees member AI in detail (PC & Mobile)
    mcpEditor = await connectMcp(origin, editorAgent.token, "step5-ui-editor-mcp");
    await callMcp(mcpEditor, "claim_task", { task_id: pendingTask.id });
    await callMcp(mcpEditor, "report_progress", {
      task_id: pendingTask.id,
      version: 1,
      status: "in_progress",
      message: "エンドポイントのレスポンス型とバリデーションを確認しました。",
    });

    await pageA.reload();
    const detail = pageA.locator("#w02");
    await expect(detail).toContainText(memberAiLabel);
    await expect(detail).toContainText("エンドポイントのレスポンス型とバリデーションを確認しました。");
    await saveShot(pageA, "member-ai-in-progress-1280.png");

    await pageA.setViewportSize({ width: 390, height: 844 });
    await expect(detail).toContainText(memberAiLabel);
    await saveShot(pageA, "member-ai-in-progress-390.png");
    await pageA.setViewportSize({ width: 1280, height: 800 });

    // 4. Owner A downgrades Editor B -> viewer -> task detail shows disabled-proxy handoff notice & handoff works
    expect(
      (
        await pageA.request.patch(`/api/tasks/projects/${proj.id}/members/${editorId}`, {
          headers,
          data: { role: "viewer" },
        })
      ).status(),
    ).toBe(200);

    await pageA.reload();
    await expect(detail.locator("[data-assignee-disabled-note]")).toContainText(
      "担当 AI は現在このプロジェクトで操作できません。引き継ぎまたは中止してください。",
    );
    await detail.locator("[data-work-controls] details > summary").click();
    await saveShot(pageA, "disabled-proxy-handoff-1280.png");

    await pageA.setViewportSize({ width: 390, height: 844 });
    await expect(detail.locator("[data-assignee-disabled-note]")).toBeVisible();
    await saveShot(pageA, "disabled-proxy-handoff-390.png");
    await pageA.setViewportSize({ width: 1280, height: 800 });

    // Handoff to Owner A's AI via BoardChoice combobox
    const handoffCombo = detail
      .locator("[data-work-controls]")
      .getByRole("combobox", { name: /次の担当 AI/ });
    await chooseOption(handoffCombo, ownerAgent.id);
    await detail
      .locator("[data-work-controls] textarea")
      .fill("担当メンバー変更のためアリスClaudeへ引き継ぎます。");
    pageA.once("dialog", (d) => d.accept());
    await detail.getByRole("button", { name: "引き継ぎを確定" }).click();
    await expect(detail.locator("[data-assignee-disabled-note]")).toHaveCount(0);
    await expect(detail).toContainText("アリスClaude");
  } finally {
    if (mcpEditor) await mcpEditor.close().catch(() => undefined);
    await ctxA.close();
    await ctxB.close();
    await ctxD.close();
  }
});

test.describe("タッチ操作でのメンバー AI 選択", () => {
  test.use({ isMobile: true, hasTouch: true });

  test("モバイルのタッチ操作で共有プロジェクトに自分の AI を担当指定できる", async ({ browser }) => {
    const ctxA = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-for": "192.0.2.99" },
    });
    const ctxB = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      extraHTTPHeaders: { "x-forwarded-for": "192.0.2.100" },
    });
    try {
      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();
      await loginByAPI(pageA.request, "step5-touch-owner@example.test");
      await loginByAPI(pageB.request, "step5-touch-editor@example.test");
      const headers = { origin: localOrigin() };

      const editorAgent = await registerAgent(pageB, "ボブCodex");
      const proj = (await (
        await pageA.request.post("/api/tasks/projects", {
          headers,
          data: { name: "モバイルAI共有テスト", color: "#205bda" },
        })
      ).json()) as { id: string };
      await joinViaLink(pageA.request, pageB.request, proj.id, "editor", headers);

      await pageB.goto("/app#create");
      const projCombo = pageB.getByRole("combobox", { name: /プロジェクト/ });
      await expect(projCombo).toBeVisible();
      await projCombo.tap();
      await pageB.getByRole("option", { name: "モバイルAI共有テスト" }).tap();

      const agentCombo = pageB.getByRole("combobox", { name: /担当/ });
      await agentCombo.tap();
      await expect(pageB.getByRole("option", { name: "ボブCodex（自分のAI）" })).toBeVisible();
      await saveShot(pageB, "mobile-touch-member-ai-390.png");
      await pageB.getByRole("option", { name: "ボブCodex（自分のAI）" }).tap();
      await expect(agentCombo).toHaveAttribute(
        "data-value",
        `proxy:${proj.id}:${editorAgent.id}`,
      );
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});

test("メンバー AI が MCP update_task で自分の未着手タスクを共有プロジェクトへ移動し、引き受け・進捗・完了できる @api", async ({
  playwright,
}) => {
  const origin = localOrigin();
  const headers = { origin };
  const contextOptions = {
    baseURL: origin,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.101" },
  };
  const ctxOwner = { request: await playwright.request.newContext(contextOptions) };
  const ctxEditor = { request: await playwright.request.newContext(contextOptions) };
  const ctxViewer = { request: await playwright.request.newContext(contextOptions) };
  const clients: Client[] = [];

  try {
    await loginByAPI(ctxOwner.request, "link-mcp-owner@example.test");
    await loginByAPI(ctxEditor.request, "link-mcp-editor@example.test");
    await loginByAPI(ctxViewer.request, "link-mcp-viewer@example.test");

    const editorAgent = await registerAgent(ctxEditor, "Editor-Link-AI");
    const viewerAgent = await registerAgent(ctxViewer, "Viewer-Link-AI");

    const sharedProj = (await (
      await ctxOwner.request.post("/api/tasks/projects", {
        headers,
        data: { name: "MCP紐付け共有", color: "#205bda" },
      })
    ).json()) as { id: string };

    await joinViaLink(ctxOwner.request, ctxEditor.request, sharedProj.id, "editor", headers);
    await joinViaLink(ctxOwner.request, ctxViewer.request, sharedProj.id, "viewer", headers);

    const mcpEditor = await connectMcp(origin, editorAgent.token, "link-editor-mcp");
    const mcpViewer = await connectMcp(origin, viewerAgent.token, "link-viewer-mcp");
    clients.push(mcpEditor, mcpViewer);

    // 1. Editor AI creates an own-board task, migrates it to shared project via update_task, then claims & completes it
    const ownTask = await callMcp(mcpEditor, "create_task", {
      title: "MCP個人下書きタスク",
      description: "共有プロジェクトへ後から紐付ける",
    });
    const taskId = String(ownTask.id);
    const migrated = await callMcp(mcpEditor, "update_task", {
      task_id: taskId,
      project_id: sharedProj.id,
      title: "MCP共有へ移動済みタスク",
    });
    expect(migrated.id).toBe(taskId);
    expect(migrated.projectId).toBe(sharedProj.id);
    expect(migrated.createdBy).toBe(`proxy:${sharedProj.id}:${editorAgent.id}`);

    const claimed = await callMcp(mcpEditor, "claim_task", {
      task_id: taskId,
      assigned_only: false,
    });
    expect(claimed.status).toBe("in_progress");
    await callMcp(mcpEditor, "report_progress", {
      task_id: taskId,
      version: 1,
      status: "in_progress",
      message: "共有プロジェクトで作業中",
    });
    const done = await callMcp(mcpEditor, "complete_task", {
      task_id: taskId,
      version: 2,
      summary: "共有プロジェクトで完了しました",
    });
    expect(done.status).toBe("completed");

    const ownerDetail = (await (await ctxOwner.request.get(`/api/tasks/${taskId}`)).json()) as {
      title: string;
      status: string;
      projectId: string;
    };
    expect(ownerDetail.title).toBe("MCP共有へ移動済みタスク");
    expect(ownerDetail.status).toBe("completed");
    expect(ownerDetail.projectId).toBe(sharedProj.id);

    // 2. In-progress own-board task cannot be moved to shared project
    const startedOwn = await callMcp(mcpEditor, "create_task", { title: "着手済み個人タスク" });
    await callMcp(mcpEditor, "claim_task", {
      task_id: String(startedOwn.id),
      assigned_only: false,
    });
    expect(
      (
        await mcpEditor.callTool({
          name: "update_task",
          arguments: { task_id: String(startedOwn.id), project_id: sharedProj.id },
        })
      ).isError,
    ).toBe(true);

    // 3. Viewer AI cannot migrate own-board task into shared project
    const viewerOwn = await callMcp(mcpViewer, "create_task", { title: "閲覧者個人タスク" });
    expect(
      (
        await mcpViewer.callTool({
          name: "update_task",
          arguments: { task_id: String(viewerOwn.id), project_id: sharedProj.id },
        })
      ).isError,
    ).toBe(true);

    // 4. Existing own-board schedule cannot be moved to shared project via update_schedule
    const ownSched = await callMcp(mcpEditor, "create_schedule", {
      title: "個人定期点検",
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      brief: { goal: "確認", work: "確認", done: "報告" },
    });
    const moveSchedRes = await mcpEditor.callTool({
      name: "update_schedule",
      arguments: {
        schedule_id: String(ownSched.id),
        version: ownSched.version,
        project_id: sharedProj.id,
      },
    });
    expect(moveSchedRes.isError).toBe(true);
    expect(JSON.stringify(moveSchedRes.content)).toContain("予定の担当AIと編集権限を確認してください");
    expect(JSON.stringify(moveSchedRes.content)).not.toContain("list_schedules");
  } finally {
    await Promise.allSettled(clients.map((c) => c.close()));
    await ctxOwner.request.dispose();
    await ctxEditor.request.dispose();
    await ctxViewer.request.dispose();
  }
});
