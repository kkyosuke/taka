import { expect, test } from "@playwright/test";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.180" } });

test("一覧と詳細から担当を予約・変更でき、本人が引き受けた時点で着手になる", async ({ page }) => {
  await loginByAPI(page.request, "assignment@example.test");
  const a = await registerAgent(page, "先行AI");
  const b = await registerAgent(page, "確認AI");
  const api = agentClient(page, a.token);
  const task = await api("", { title: "担当変更の検証" }, 201);
  const taskRegex = /担当変更の検証/;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app#tasks");
  const list = page.getByRole("button", { name: /担当をつける.*担当変更の検証/ }).filter({ visible: true });
  await list.focus();
  await page.keyboard.press("Enter");
  const picker = page.getByRole("dialog", { name: "担当を選ぶ" });
  const options = picker.getByRole("group", { name: "担当予定" });
  const unassigned = options.getByRole("radio", { name: "担当未定" });
  const first = options.getByRole("radio", { name: "先行AI" });
  const second = options.getByRole("radio", { name: "確認AI" });
  await expect(unassigned).toBeFocused();
  await expect(unassigned).toBeChecked();
  await expect(picker.locator("select")).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await expect(first).toBeChecked();
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(picker).toHaveCount(0);
  expect(await api("/" + task.id)).toMatchObject({ status: "pending", assignedAgentId: a.id, version: 0 });
  const reserved = page.getByRole("button", { name: /担当予定: 先行AI.*担当変更の検証/ }).filter({ visible: true });
  await expect(reserved).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("link", { name: taskRegex }).filter({ visible: true }).click();
  const detail = page.locator("#w02");
  await detail.getByRole("button", { name: /担当予定: 先行AI/ }).click();
  await expect(first).toBeChecked();
  await expect(first).toBeFocused();
  await unassigned.check();
  await picker.getByRole("button", { name: "キャンセル" }).click();
  expect(await api("/" + task.id)).toMatchObject({ assignedAgentId: a.id });
  await detail.getByRole("button", { name: /担当予定: 先行AI/ }).click();
  await unassigned.check();
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(detail.getByRole("button", { name: /担当をつける/ })).toBeVisible();
  expect(await api("/" + task.id)).toMatchObject({ assignedAgentId: null });
  await detail.getByRole("button", { name: /担当をつける/ }).click();
  await second.check();
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(detail.getByRole("button", { name: /担当予定: 確認AI/ })).toBeVisible();
  await api("/" + task.id + "/claim", {}, 409);
  await agentClient(page, b.token)("/" + task.id + "/claim", {});
  await page.reload();
  await expect(detail.locator("dd").filter({ hasText: "確認AI" })).toBeVisible();
  await expect(detail.getByRole("button", { name: /担当予定|担当をつける/ })).toHaveCount(0);
});

test("画面が狭く候補が多くても一覧をスクロールして保存できる", async ({ page }) => {
  await login(page, "assignment-overflow@example.test");
  const { token } = await registerAgent(page, "最初のAI");
  const api = agentClient(page, token);
  const task = await api("", { title: "候補数の多い担当変更" }, 201);
  const headers = { origin: new URL(page.url()).origin };
  expect(
    (
      await page.request.patch("/api/account/plan", {
        headers,
        data: { planId: "premium" },
      })
    ).ok(),
  ).toBe(true);
  const agentName = "長い名前でも折り返して選択できることを確認する担当エージェント";
  let lastAgentId = "";
  for (let index = 0; index < 9; index += 1) {
    const response = await page.request.post("/api/tasks/agents", {
      headers,
      data: { name: index === 8 ? agentName : "候補 " + index },
    });
    expect(response.ok()).toBe(true);
    lastAgentId = (await response.json()).id;
  }

  await page.setViewportSize({ width: 320, height: 390 });
  await page.goto("/app#tasks");
  await page.reload();
  await page.getByRole("button", { name: /担当をつける.*候補数の多い担当変更/ }).filter({ visible: true }).click();
  const picker = page.getByRole("dialog", { name: "担当を選ぶ" });
  const options = picker.locator(".assignment-options");
  expect(await options.evaluate((node) => node.scrollHeight)).toBeGreaterThan(
    await options.evaluate((node) => node.clientHeight),
  );
  expect(await options.evaluate((node) => node.scrollWidth)).toBe(
    await options.evaluate((node) => node.clientWidth),
  );
  const last = picker.getByRole("radio", { name: agentName });
  await last.check();
  expect(await options.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(picker).toBeHidden();
  expect(await api("/" + task.id)).toMatchObject({ assignedAgentId: lastAgentId });
});

test("「担当を選ぶ」の「自分」は設定済みプロフィールアイコンを表示し、未設定・失敗・削除時は「自」へフォールバックする", async ({ page }) => {
  await loginByAPI(page.request, "assignment-owner-icon@example.test");
  const agent = await registerAgent(page, "Codex");
  const api = agentClient(page, agent.token);
  const task = await api("", { title: "プロフィールアイコン確認タスク" }, 201);

  // 1. Without a custom profile icon -> falls back to "自" with 0 <img>.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app#tasks");
  await page.getByRole("button", { name: /担当をつける.*プロフィールアイコン確認タスク/ }).filter({ visible: true }).click();
  const picker = page.getByRole("dialog", { name: "担当を選ぶ" });
  const ownerChoice = picker.locator(".assignment-choice", { hasText: "自分" });
  await expect(ownerChoice.locator(".assignment-avatar .agent")).toHaveText("自");
  await expect(ownerChoice.locator(".assignment-avatar img")).toHaveCount(0);
  await picker.getByRole("button", { name: "キャンセル" }).click();

  // 2. Upload a synthetic profile icon in #account.
  await page.goto("/app#account");
  await page.getByLabel("プロフィールを編集").click();
  const region = page.getByRole("region", { name: "個人のアイコン" });
  const { PNG } = await import("pngjs");
  const png = new PNG({ width: 16, height: 16 });
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const idx = (y * 16 + x) * 4;
      const inCircle = (x - 7.5) ** 2 + (y - 7.5) ** 2 < 25;
      png.data.set(inCircle ? [245, 200, 76, 255] : [36, 98, 210, 255], idx);
    }
  }
  await region.locator("input[type=file]").setInputFiles({
    name: "owner-avatar.png",
    mimeType: "image/png",
    buffer: PNG.sync.write(png),
  });
  await region.getByRole("button", { name: "アイコンを保存" }).click();
  const headerIcon = page.locator("#profile .initials img");
  await expect(headerIcon).toHaveJSProperty("naturalWidth", 128);
  const expectedSrc = await headerIcon.getAttribute("src");
  expect(expectedSrc).toMatch(/^\/api\/account\/profile-icon\?v=/);

  // 3. Desktop 1280px light: "自分" shows the same profile icon photo; AI choice stays text initial.
  await page.goto("/app#tasks");
  await page.getByRole("button", { name: /担当をつける.*プロフィールアイコン確認タスク/ }).filter({ visible: true }).click();
  await expect(picker).toBeVisible();
  const ownerImg = ownerChoice.locator(".assignment-avatar .agent > img");
  await expect(ownerImg).toHaveAttribute("src", expectedSrc!);
  await expect(ownerImg).toHaveAttribute("alt", "");
  await expect(ownerImg).toHaveJSProperty("naturalWidth", 128);
  await expect(ownerChoice.locator(".assignment-avatar .agent")).toHaveCSS("border-radius", "50%");
  await expect(ownerImg).toHaveCSS("object-fit", "cover");
  const aiChoice = picker.locator(".assignment-choice", { hasText: "Codex" });
  await expect(aiChoice.locator(".assignment-avatar img")).toHaveCount(0);
  await expect(aiChoice.locator(".assignment-avatar .agent")).toHaveAttribute("data-agent-icon", "codex");
  await expect(aiChoice.locator(".assignment-avatar .agent svg")).toBeVisible();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/assignment-owner-desktop-1280.png` });
  }

  // Image load error removes broken img cleanly and keeps "自" fallback visible.
  await ownerImg.dispatchEvent("error");
  await expect(ownerChoice.locator(".assignment-avatar img")).toHaveCount(0);
  await expect(ownerChoice.locator(".assignment-avatar .agent")).toHaveText("自");
  await picker.getByRole("button", { name: "キャンセル" }).click();

  // 4. Mobile 390px dark (matching report) & light from task detail, plus narrow 320px dark largest text.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark", sky: "off" }));
  });
  await page.goto(`/app#tasks/${task.id}`);
  await page.locator("#w02").getByRole("button", { name: /担当をつける/ }).click();
  await expect(ownerImg).toHaveJSProperty("naturalWidth", 128);
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/assignment-owner-mobile-dark-390.png` });
  }
  await ownerChoice.getByRole("radio").check();
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(picker).toHaveCount(0);
  await expect(page.locator("#w02").getByRole("button", { name: /担当予定: 自分/ })).toBeVisible();

  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light", sky: "off" }));
  });
  await page.reload();
  await page.locator("#w02").getByRole("button", { name: /担当予定: 自分/ }).click();
  await expect(ownerImg).toHaveJSProperty("naturalWidth", 128);
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/assignment-owner-mobile-light-390.png` });
  }
  await picker.getByRole("button", { name: "キャンセル" }).click();

  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark", textSize: "largest", sky: "off" }));
  });
  await page.reload();
  await page.locator("#w02").getByRole("button", { name: /担当予定: 自分/ }).click();
  await expect(ownerImg).toHaveJSProperty("naturalWidth", 128);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await picker.getByRole("button", { name: "キャンセル" }).click();

  // 5. Delete profile icon -> reopening picker immediately falls back to "自".
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app#account");
  await page.getByLabel("プロフィールを編集").click();
  await page.getByRole("button", { name: "個人のアイコンを削除" }).click();
  await expect(headerIcon).toHaveCount(0);
  await page.goto(`/app#tasks/${task.id}`);
  await page.locator("#w02").getByRole("button", { name: /担当予定: 自分/ }).click();
  await expect(ownerChoice.locator(".assignment-avatar img")).toHaveCount(0);
  await expect(ownerChoice.locator(".assignment-avatar .agent")).toHaveText("自");
});
