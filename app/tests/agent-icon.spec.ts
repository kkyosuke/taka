import { expect, test } from "@playwright/test";
import { PNG } from "pngjs";
import { readable, seedDisplay } from "./contrast";
import { agentClient, localOrigin, loginByAPI } from "./task-client";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.199" } });

function makeSamplePng(rgb: [number, number, number], transparentCorner = true) {
  const png = new PNG({ width: 32, height: 32 });
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const idx = (y * 32 + x) * 4;
      const transparent = transparentCorner && x < 4 && y < 4;
      png.data[idx] = rgb[0];
      png.data[idx + 1] = rgb[1];
      png.data[idx + 2] = rgb[2];
      png.data[idx + 3] = transparent ? 0 : 255;
    }
  }
  return PNG.sync.write(png);
}

test("エージェント名からの自動アイコン推測・プリセット選択・カスタム画像アップロードとボード全体の表示を検証する", async ({
  page,
  browser,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loginByAPI(page.request, "agent-icon-flow@example.test");
  const headers = { origin: localOrigin() };

  // Create a project so project defaultAgent selector can also be verified.
  const projectRes = await page.request.post("/api/tasks/projects", {
    headers,
    data: { name: "アイコン確認PJ", color: "#205bda" },
  });
  expect(projectRes.ok()).toBe(true);

  // 1) Add first agent via UI on 390px: type "Claude Code" -> live auto-inference -> save.
  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "light" });
  await page.goto("/app#agents");
  await page.getByRole("button", { name: "エージェントを追加" }).click();
  const addDialog = page.getByRole("dialog", { name: "エージェントを追加" });
  await expect(addDialog).toBeVisible();
  const nameField = addDialog.getByLabel("エージェント名");
  await nameField.fill("Claude Code");
  await expect(addDialog.locator("[data-agent-icon-caption]")).toHaveText("自動（Claude）");
  await expect(addDialog.locator("[data-agent-preview] .agent")).toHaveAttribute("data-agent-icon", "claude");
  await capture(page, "agent-add-auto-390");
  await addDialog.getByRole("button", { name: "追加", exact: true }).click();
  await expect(page).toHaveURL(/#mcp\/[^/]+$/);
  const claudeId = new URL(page.url()).hash.slice("#mcp/".length);
  await expect(page.locator(".mcp-agent .agent")).toHaveAttribute("data-agent-icon", "claude");
  await expect(page.locator(".mcp-agent .agent svg")).toBeVisible();

  // Issue API key for Claude agent so it can create a task, ask a question, and create a schedule.
  await page.getByRole("button", { name: "API キーを発行" }).click();
  const claudeToken = (await page.locator("#key-result code").textContent())!.trim();
  const claudeApi = agentClient(page, claudeToken);

  // 2) Add second agent on 320px dark + largest text: type custom name and pick Grok preset explicitly.
  await page.setViewportSize({ width: 320, height: 844 });
  await seedDisplay(page, { theme: "dark", textSize: "largest" });
  await page.goto("/app?dark#agents");
  await page.getByRole("button", { name: "エージェントを追加" }).click();
  await expect(addDialog).toBeVisible();
  await addDialog.getByLabel("エージェント名").fill("社内レビュー担当");
  await expect(addDialog.locator("[data-agent-icon-caption]")).toHaveText("自動（頭文字）");
  const grokChoice = addDialog.getByRole("radio", { name: "Grok", exact: true });
  await grokChoice.check();
  await expect(addDialog.locator("[data-agent-icon-caption]")).toHaveText("Grok");
  await expect(addDialog.locator("[data-agent-preview] .agent")).toHaveAttribute("data-agent-icon", "grok");
  expect(await addDialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await capture(page, "agent-add-dark-320");
  await addDialog.getByRole("button", { name: "追加", exact: true }).click();
  await expect(page).toHaveURL(/#mcp\/[^/]+$/);
  const grokAgentId = new URL(page.url()).hash.slice("#mcp/".length);
  await expect(page.locator(".mcp-agent .agent")).toHaveAttribute("data-agent-icon", "grok");

  // 3) Edit existing agent icon on MCP settings: test invalid file error, then upload transparent PNG.
  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "light" });
  await page.goto("/app?edit#mcp/" + grokAgentId);
  const editButton = page.getByRole("button", { name: "アイコンを変更" });
  await expect(editButton).toBeVisible();
  const editBox = (await editButton.boundingBox())!;
  expect(Math.min(editBox.width, editBox.height)).toBeGreaterThanOrEqual(44);
  await editButton.click();

  const iconDialog = page.getByRole("dialog", { name: "アイコンを変更" });
  await expect(iconDialog).toBeVisible();
  await readable(iconDialog.locator("[data-agent-icon-caption]"));

  // Invalid file shows error alert without closing dialog.
  await iconDialog.locator('input[type="file"]').setInputFiles({
    name: "bad.png",
    mimeType: "image/png",
    buffer: Buffer.from("not-a-valid-png"),
  });
  await expect(iconDialog.getByRole("alert")).not.toBeEmpty();

  // Valid transparent PNG previews and saves.
  await iconDialog.locator('input[type="file"]').setInputFiles({
    name: "custom-logo.png",
    mimeType: "image/png",
    buffer: makeSamplePng([24, 148, 196], true),
  });
  await expect(iconDialog.locator("[data-agent-icon-caption]")).toHaveText("選択した画像");
  await expect(iconDialog.locator("[data-agent-preview] img.agent-icon-img")).toHaveAttribute("src", /^data:image\/png/);
  await capture(page, "agent-icon-upload-preview-390");
  await iconDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(iconDialog).toBeHidden();

  const mcpImg = page.locator(".mcp-agent .agent img.agent-icon-img");
  await expect(mcpImg).toHaveJSProperty("naturalWidth", 128);
  const iconSrc = (await mcpImg.getAttribute("src"))!;
  expect(iconSrc).toMatch(/^\/api\/tasks\/agents\/[^/]+\/icon\?v=[0-9a-f-]{36}$/);
  await capture(page, "agent-mcp-custom-390");

  // Security checks on agent icon endpoint: private no-store, 401 unauthenticated, 403 for API key / wrong origin.
  const authedFetch = await page.request.get(iconSrc);
  expect(authedFetch.status()).toBe(200);
  expect(authedFetch.headers()["cache-control"]).toBe("private, no-store");
  expect(authedFetch.headers()["content-type"]).toBe("image/png");
  const bearerFetch = await page.request.get(iconSrc, {
    headers: { authorization: "Bearer " + claudeToken },
  });
  expect(bearerFetch.status()).toBe(403);
  const wrongOriginDelete = await page.request.delete(`/api/tasks/agents/${grokAgentId}/icon`, {
    headers: { origin: "https://other.example" },
  });
  expect(wrongOriginDelete.status()).toBe(403);
  const visitor = await browser.newContext();
  try {
    const anon = await visitor.request.get(new URL(iconSrc, page.url()).href);
    expect(anon.status()).toBe(401);
  } finally {
    await visitor.close();
  }

  // Seed tasks (one waiting question for Todo, one pending assigned to custom-icon agent) and a schedule.
  const qTask = await claudeApi("", { title: "Claude からの確認" }, 201);
  await claudeApi("/" + qTask.id + "/claim", { assignedOnly: false });
  await claudeApi("/" + qTask.id + "/questions", { version: 1, message: "アイコンの表示を確認しますか？" });

  const pendingRes = await page.request.post("/api/tasks/requests", {
    headers,
    data: {
      title: "カスタムアイコン担当の依頼",
      description: "未着手タスクの担当アイコンを確認",
      assignedAgentId: grokAgentId,
      requestId: crypto.randomUUID(),
    },
  });
  expect(pendingRes.status()).toBe(201);
  const pendingTask = await pendingRes.json();

  const schedHttp = await page.request.post("/api/tasks/schedules", {
    headers,
    data: {
      title: "毎日アイコン点検",
      agentId: claudeId,
      brief: { goal: "確認", work: "点検", done: "報告" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      workflow: { overlap: "parallel", depends_on: [], steps: [] },
    },
  });
  expect(schedHttp.ok()).toBe(true);
  const schedRes = await schedHttp.json();
  expect(schedRes.id).toBeTruthy();

  // 4) Verify icons across the entire board on PC (1280px).
  await page.setViewportSize({ width: 1280, height: 860 });
  // AI agent management list
  await page.goto("/app#agents");
  await expect(page.locator(`a[href="#mcp/${claudeId}"] .agent`)).toHaveAttribute("data-agent-icon", "claude");
  await expect(page.locator(`a[href="#mcp/${grokAgentId}"] .agent img.agent-icon-img`)).toHaveJSProperty("naturalWidth", 128);
  await capture(page, "agent-list-1280");

  // Todo card
  await page.goto("/app#todo");
  await expect(page.locator("#cards .agent")).toHaveAttribute("data-agent-icon", "claude");
  await expect(page.locator("#cards .agent svg")).toBeVisible();
  await capture(page, "agent-todo-1280");

  // Task list + desktop assignee filter combobox
  await page.goto("/app#tasks");
  await expect(page.locator('#board .task-list-card:has-text("Claude からの確認") .agent')).toHaveAttribute("data-agent-icon", "claude");
  await expect(page.locator('#board .task-list-card:has-text("カスタムアイコン担当の依頼") .agent img.agent-icon-img')).toHaveJSProperty("naturalWidth", 128);
  const filterAssignee = page.locator("#task-filter-options").getByRole("combobox", { name: "担当" });
  await filterAssignee.click();
  const filterList = page.locator("#task-filter-options").getByRole("listbox");
  await expect(filterList.getByRole("option", { name: "Claude Code" }).locator(".agent")).toHaveAttribute("data-agent-icon", "claude");
  await expect(filterList.getByRole("option", { name: "社内レビュー担当" }).locator(".agent img.agent-icon-img")).toHaveJSProperty("naturalWidth", 128);
  await capture(page, "agent-tasks-filter-1280");
  await filterList.getByRole("option", { name: "社内レビュー担当" }).click();
  await expect(filterAssignee.locator(".agent img.agent-icon-img")).toHaveJSProperty("naturalWidth", 128);
  await filterAssignee.click();
  await filterList.getByRole("option", { name: "すべての担当" }).click();

  // Task detail (pending with custom icon + assignment dialog)
  await page.goto("/app#tasks/" + pendingTask.id);
  await expect(page.locator("#w02 dd .agent img.agent-icon-img")).toHaveJSProperty("naturalWidth", 128);
  await page.locator("#w02 .assignment-button").click();
  const assignDialog = page.getByRole("dialog", { name: "担当を選ぶ" });
  await expect(assignDialog.locator('.assignment-choice:has-text("Claude Code") .agent')).toHaveAttribute("data-agent-icon", "claude");
  await expect(assignDialog.locator('.assignment-choice:has-text("社内レビュー担当") .agent img.agent-icon-img')).toHaveJSProperty("naturalWidth", 128);
  await assignDialog.getByRole("button", { name: "キャンセル" }).click();

  // Task detail (active event timeline with Claude icon)
  await page.goto("/app#tasks/" + qTask.id);
  await expect(page.locator("#w02 .w-row .agent").first()).toHaveAttribute("data-agent-icon", "claude");

  // Schedule detail + schedule editor assignee combobox
  await page.goto("/app#schedules/plan/" + encodeURIComponent(schedRes.id));
  await expect(page.locator(".plan-agent .agent")).toHaveAttribute("data-agent-icon", "claude");
  await page.locator(".plan-edit").click();
  const planDialog = page.getByRole("dialog", { name: "定期予定を編集" });
  const planAssignee = planDialog.getByRole("combobox", { name: "担当" });
  await expect(planAssignee.locator(".agent")).toHaveAttribute("data-agent-icon", "claude");
  await planAssignee.click();
  await expect(planDialog.getByRole("option", { name: "社内レビュー担当" }).locator(".agent img.agent-icon-img")).toHaveJSProperty("naturalWidth", 128);
  await planDialog.getByRole("button", { name: "閉じる" }).click();

  // Project settings defaultAgent combobox in Project Detail
  await page.goto("/app#projects");
  await page.getByRole("link", { name: /アイコン確認PJ/ }).click();
  const projDetail = page.locator("#project-detail");
  await expect(projDetail).toBeVisible();
  const defaultAgent = projDetail.getByRole("combobox", { name: "既定の担当 AI" });
  await defaultAgent.click();
  await expect(page.getByRole("option", { name: "Claude Code" }).locator(".agent")).toHaveAttribute("data-agent-icon", "claude");
  await expect(page.getByRole("option", { name: "社内レビュー担当" }).locator(".agent img.agent-icon-img")).toHaveJSProperty("naturalWidth", 128);
  await page.keyboard.press("Escape");

  // Mobile task list + mobile filter sheet + image error fallback
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app#tasks");
  const mobileCustomAvatar = page.locator('#list .row:has-text("カスタムアイコン担当の依頼") .agent');
  await expect(mobileCustomAvatar.locator("img.agent-icon-img")).toHaveJSProperty("naturalWidth", 128);
  await mobileCustomAvatar.locator("img.agent-icon-img").dispatchEvent("error");
  await expect(mobileCustomAvatar.locator("img.agent-icon-img")).toHaveCount(0);
  await expect(mobileCustomAvatar).toHaveAttribute("data-agent-icon", "grok");
  await expect(mobileCustomAvatar.locator("svg")).toBeVisible();
  await page.locator(".task-filter-bar__toggle").click();
  const sheet = page.locator("#task-filter-sheet");
  const sheetAssignee = sheet.getByRole("combobox", { name: "担当" });
  await sheetAssignee.click();
  await expect(sheet.getByRole("option", { name: "Claude Code" }).locator(".agent")).toHaveAttribute("data-agent-icon", "claude");
  await expect(sheet.getByRole("option", { name: "社内レビュー担当" }).locator(".agent img.agent-icon-img")).toHaveJSProperty("naturalWidth", 128);
  await sheet.getByRole("button", { name: "キャンセル" }).click();

  // 5) Switch custom image back to preset ("Codex") and verify old image URL becomes 404.
  await page.goto("/app#mcp/" + grokAgentId);
  await page.getByRole("button", { name: "アイコンを変更" }).click();
  await expect(iconDialog.locator("[data-agent-icon-caption]")).toHaveText("カスタム画像");
  await iconDialog.getByRole("radio", { name: "Codex", exact: true }).check();
  await expect(iconDialog.locator("[data-agent-icon-caption]")).toHaveText("Codex");
  await iconDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(iconDialog).toBeHidden();
  await expect(page.locator(".mcp-agent .agent")).toHaveAttribute("data-agent-icon", "codex");
  await expect(page.locator(".mcp-agent .agent img.agent-icon-img")).toHaveCount(0);
  expect((await page.request.get(iconSrc)).status()).toBe(404);
});
