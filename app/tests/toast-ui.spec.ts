import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { readable, seedDisplay, setDarkMode } from "./contrast";
import { loginByAPI, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.196" } });

const captureEvidence = process.env.CAPTURE_TOAST_EVIDENCE === "1";
const evidenceDir = path.resolve(process.cwd(), "..", "docs", "pr-evidence", "unified-toast");

async function saveEvidence(page: Page, filename: string) {
  if (!captureEvidence) return;
  mkdirSync(evidenceDir, { recursive: true });
  await page.screenshot({ path: path.join(evidenceDir, filename) });
}

async function installClsObserver(page: Page) {
  await page.evaluate(() => {
    const win = window as typeof window & {
      __toastClsEntries?: Array<{ startTime: number; value: number; hadRecentInput: boolean }>;
    };
    if (win.__toastClsEntries) return;
    win.__toastClsEntries = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { value: number; hadRecentInput: boolean };
        win.__toastClsEntries!.push({
          startTime: shift.startTime,
          value: shift.value,
          hadRecentInput: shift.hadRecentInput,
        });
      }
    }).observe({ type: "layout-shift", buffered: false });
  });
}

async function measureClsSince(page: Page, since: number) {
  return page.evaluate((from) => {
    const entries =
      (
        window as typeof window & {
          __toastClsEntries?: Array<{ startTime: number; value: number; hadRecentInput: boolean }>;
        }
      ).__toastClsEntries ?? [];
    return entries
      .filter((entry) => entry.startTime >= from && !entry.hadRecentInput)
      .reduce((sum, entry) => sum + entry.value, 0);
  }, since);
}

async function snapshotBoxes(locators: Locator[]) {
  const boxes = [];
  for (const loc of locators) {
    const box = await loc.boundingBox();
    expect(box).not.toBeNull();
    boxes.push({
      x: Math.round(box!.x * 10) / 10,
      y: Math.round(box!.y * 10) / 10,
      width: Math.round(box!.width * 10) / 10,
      height: Math.round(box!.height * 10) / 10,
    });
  }
  return boxes;
}

function expectBoxesUnchanged(
  before: Array<{ x: number; y: number; width: number; height: number }>,
  after: Array<{ x: number; y: number; width: number; height: number }>,
) {
  expect(after.length).toBe(before.length);
  for (let i = 0; i < before.length; i++) {
    expect(Math.abs(after[i].x - before[i].x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(after[i].y - before[i].y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(after[i].width - before[i].width)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(after[i].height - before[i].height)).toBeLessThanOrEqual(0.5);
  }
}

async function waitForToastRest(toast: Locator) {
  await toast.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {})));
  });
}

test("MCP 権限トグル・コピー・失敗ロールバックで CLS ゼロ＆A案配置を昼夜・スマホ・PC・320pxで保つ", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await loginByAPI(page.request, "toast-mcp-cls@example.test");
  const agent = await registerAgent(page, "開発アシスタント");
  const mcpUrl = `/app#mcp/${agent.id}`;

  // 1. Mobile 390px Light (Day)
  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "light" });
  await page.goto(mcpUrl);

  const permissions = page.getByRole("group", { name: "このAIの権限" });
  const switches = [
    permissions.getByRole("switch", { name: /プロジェクトの作成・編集を許可/ }),
    permissions.getByRole("switch", { name: /指示の更新を許可/ }),
    permissions.getByRole("switch", { name: /受付依頼の振り分けを許可/ }),
    permissions.getByRole("switch", { name: /子タスクの担当変更を許可/ }),
  ];
  await expect(switches[0]).toBeVisible();
  await permissions.scrollIntoViewIfNeeded();
  await installClsObserver(page);

  const tracked = [
    page.locator("#mcp-permissions-title"),
    ...switches,
    page.getByRole("heading", { name: "API キー" }),
  ];
  const beforeBoxes = await snapshotBoxes(tracked);
  const startTime = await page.evaluate(() => performance.now());

  // Toggle permission #1 -> unified toast appears with zero shift and Option A clearance above Todo orb
  await switches[0].click();
  const toast = page.locator(".taka-toast");
  await expect(toast).toHaveCount(1);
  await expect(toast).toHaveAttribute("data-tone", "success");
  await expect(toast).toHaveAttribute("role", "status");
  await expect(toast).toContainText("許可しました。");
  await expect(switches[0]).toBeChecked();
  await waitForToastRest(toast);

  const afterBoxes = await snapshotBoxes(tracked);
  expectBoxesUnchanged(beforeBoxes, afterBoxes);
  expect(await measureClsSince(page, startTime)).toBeLessThan(0.001);

  const toastBox = (await toast.boundingBox())!;
  const orbBox = (await page.locator("nav .home-icon").boundingBox())!;
  expect(toastBox.y + toastBox.height).toBeLessThan(orbBox.y);
  expect(toastBox.x).toBeGreaterThanOrEqual(8);
  expect(toastBox.x + toastBox.width).toBeLessThanOrEqual(382);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await readable(toast.locator(".taka-toast__text"));
  await saveEvidence(page, "mcp-mobile-day-390.png");

  // Rapid consecutive toggle replaces single toast slot (never stacks)
  await switches[1].click();
  await expect(toast).toHaveCount(1);
  await expect(switches[1]).toBeChecked();
  expectBoxesUnchanged(beforeBoxes, await snapshotBoxes(tracked));

  // Failure scenario -> error toast with close button, switch rolls back, retry succeeds
  let failOnce = true;
  await page.route(`**/api/tasks/agents/${agent.id}`, async (route) => {
    if (route.request().method() === "PATCH" && failOnce) {
      failOnce = false;
      return route.fulfill({ status: 503, json: { error: "一時的なエラーです。" } });
    }
    return route.continue();
  });
  await switches[2].click();
  const errorToast = page.locator('.taka-toast[role="alert"]');
  await expect(errorToast).toHaveCount(1);
  await expect(errorToast).toHaveAttribute("data-tone", "error");
  await expect(errorToast).toContainText("保存を確認できませんでした");
  await expect(switches[2]).not.toBeChecked();
  expectBoxesUnchanged(beforeBoxes, await snapshotBoxes(tracked));
  await readable(errorToast.locator(".taka-toast__text"));
  await errorToast.getByRole("button", { name: "通知を閉じる" }).click();
  await expect(toast).toHaveCount(0);

  // Retry succeeds and persists across reload
  await switches[2].click();
  await expect(toast).toContainText("許可しました。");
  await expect(switches[2]).toBeChecked();
  expect(await measureClsSince(page, startTime)).toBeLessThan(0.001);

  // URL copy & capability chip copy use unified toast without layout shift
  const copyUrl = page.getByRole("button", { name: "MCP の URL をコピー" });
  await copyUrl.scrollIntoViewIfNeeded();
  const copyBoxesBefore = await snapshotBoxes([copyUrl, page.locator("#mcp-permissions-title")]);
  await copyUrl.click();
  await expect(toast).toContainText("URL をコピーしました。");
  expectBoxesUnchanged(
    copyBoxesBefore,
    await snapshotBoxes([copyUrl, page.locator("#mcp-permissions-title")]),
  );

  // 2. Mobile 390px Dark (Night)
  await setDarkMode(page);
  await page.goto(`/app?night=1#mcp/${agent.id}`);
  await expect(switches[0]).toBeChecked();
  await expect(switches[2]).toBeChecked();
  await permissions.scrollIntoViewIfNeeded();
  await switches[3].click();
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText("許可しました。");
  await waitForToastRest(toast);
  await readable(toast.locator(".taka-toast__text"));
  const nightToastBox = (await toast.boundingBox())!;
  const nightOrbBox = (await page.locator("nav .home-icon").boundingBox())!;
  expect(nightToastBox.y + nightToastBox.height).toBeLessThan(nightOrbBox.y);
  await saveEvidence(page, "mcp-mobile-night-390.png");

  // 3. Narrow Mobile 320px Light
  await page.setViewportSize({ width: 320, height: 640 });
  await seedDisplay(page, { theme: "light" });
  await page.goto(`/app?narrow=1#mcp/${agent.id}`);
  await expect(switches[0]).toBeVisible();
  await permissions.scrollIntoViewIfNeeded();
  await switches[0].click();
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText("許可を取り消しました。");
  await waitForToastRest(toast);
  const narrowBox = (await toast.boundingBox())!;
  const narrowOrb = (await page.locator("nav .home-icon").boundingBox())!;
  expect(narrowBox.x).toBeGreaterThanOrEqual(8);
  expect(narrowBox.x + narrowBox.width).toBeLessThanOrEqual(312);
  expect(narrowBox.y + narrowBox.height).toBeLessThan(narrowOrb.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await saveEvidence(page, "mcp-mobile-320.png");

  // 4. PC Desktop 1280px Light (Option A: 24px bottom-center)
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`/app?pc=1#mcp/${agent.id}`);
  await expect(switches[0]).toBeVisible();
  await permissions.scrollIntoViewIfNeeded();
  await installClsObserver(page);
  const pcStart = await page.evaluate(() => performance.now());
  const pcBefore = await snapshotBoxes(tracked);
  await switches[0].click();
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText("許可しました。");
  await waitForToastRest(toast);
  expectBoxesUnchanged(pcBefore, await snapshotBoxes(tracked));
  expect(await measureClsSince(page, pcStart)).toBeLessThan(0.001);
  const pcBox = (await toast.boundingBox())!;
  expect(Math.abs(860 - (pcBox.y + pcBox.height) - 24)).toBeLessThanOrEqual(6);
  const pcCenter = pcBox.x + pcBox.width / 2;
  expect(Math.abs(pcCenter - 640)).toBeLessThanOrEqual(10);
  await readable(toast.locator(".taka-toast__text"));
  await saveEvidence(page, "mcp-pc-1280.png");
});

test("モーダル上でエラー通知がトップレイヤーに表示され、操作ボタンがずれず閉じられる", async ({
  page,
}) => {
  await loginByAPI(page.request, "toast-modal-top@example.test");
  await registerAgent(page, "予定担当AI");
  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "light" });
  await page.goto("/app#schedules");

  await page.getByRole("button", { name: "予定を追加" }).click();
  const dialog = page.locator("dialog.work-dialog[open]");
  await expect(dialog).toBeVisible();
  const form = dialog.locator(".plan-form");
  const submit = form.locator('[type="submit"]');

  await form.locator("[name=title]").fill("毎週の進捗まとめ");
  await form.locator("[name=goal]").fill("進捗を整理する");
  await form.locator("[name=work]").fill("タスク一覧を集計");
  await form.locator("[name=done]").fill("共有メモを作成");
  await submit.scrollIntoViewIfNeeded();
  await installClsObserver(page);

  const start = await page.evaluate(() => performance.now());
  const beforeSubmit = await snapshotBoxes([submit]);

  await page.route(
    "**/api/tasks/schedules",
    (route) => route.fulfill({ status: 503, json: { error: "保存に失敗しました。再試行してください。" } }),
    { times: 1 },
  );
  await submit.click();

  // Toast mounts inside open <dialog> in top layer above the modal
  const toast = dialog.locator('.taka-toast[role="alert"]');
  await expect(toast).toBeVisible();
  await expect(toast).toContainText("保存に失敗しました。再試行してください。");

  const afterSubmit = await snapshotBoxes([submit]);
  expectBoxesUnchanged(beforeSubmit, afterSubmit);
  expect(await measureClsSince(page, start)).toBeLessThan(0.001);

  // Hit-test verifies toast close button is genuinely in top-layer above the modal while text body stays click-through
  await expect(toast).toHaveCSS("pointer-events", "none");
  const closeBtn = toast.getByRole("button", { name: "通知を閉じる" });
  const hitClose = await closeBtn.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return Boolean(hit && el.contains(hit));
  });
  expect(hitClose).toBe(true);
  const modalToastBox = (await toast.boundingBox())!;
  expect(modalToastBox.width).toBeGreaterThan(240);
  expect(modalToastBox.width).toBeLessThanOrEqual(366);
  await readable(toast.locator(".taka-toast__text"));
  await saveEvidence(page, "modal-error-top-layer-390.png");

  // Dismiss error toast and retry successfully
  await closeBtn.click();
  await expect(page.locator(".taka-toast")).toHaveCount(0);
  await submit.click();
  await expect(dialog).toBeHidden();
});

test("通知設定・アカウント設定の更新も共通トーストで CLS ゼロ＆reduced-motion 対応を保つ", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loginByAPI(page.request, "toast-settings-cls@example.test");
  await page.setViewportSize({ width: 390, height: 844 });

  // 1. Notifications toggle
  await page.goto("/app#notifications");
  const emailSwitch = page.locator("#email-group [data-master='email']");
  await expect(emailSwitch).toBeVisible();
  await installClsObserver(page);
  const noticeStart = await page.evaluate(() => performance.now());
  const beforeSwitch = await snapshotBoxes([emailSwitch]);
  await emailSwitch.click();
  const toast = page.locator(".taka-toast");
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText("メール通知をオフにしました。");
  await expect(toast).toHaveCSS("animation-name", "none");
  expectBoxesUnchanged(beforeSwitch, await snapshotBoxes([emailSwitch]));
  expect(await measureClsSince(page, noticeStart)).toBeLessThan(0.001);

  // 2. Account display name save
  await page.goto("/app#account");
  const profile = page.locator(".profile-editor");
  await expect(profile).toBeVisible();
  await profile.locator("summary").click();
  const nameInput = profile.getByLabel("名前");
  const saveButton = profile.getByRole("button", { name: "名前を保存" });
  await expect(nameInput).toBeVisible();
  await installClsObserver(page);
  const accountStart = await page.evaluate(() => performance.now());
  const beforeAccount = await snapshotBoxes([nameInput, saveButton]);
  await nameInput.fill("テスト太郎");
  await saveButton.click();
  await expect(toast).toContainText("名前を保存しました。");
  expectBoxesUnchanged(beforeAccount, await snapshotBoxes([nameInput, saveButton]));
  expect(await measureClsSince(page, accountStart)).toBeLessThan(0.001);
});
