import { expect, test } from "@playwright/test";
import { seedDisplay, setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.239" },
});

test("カメラ直結「撮って丸をつけて依頼」で写真選択直後に丸つけエディタが自動で開き、丸・メモ反映後に明示登録で添付送信できる", async ({
  page,
}) => {
  const { api } = await setup(page, "camera-annotate");
  await seedDisplay(page, { theme: "light" });

  const posts: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes("/api/tasks")) posts.push(req.url());
  });

  await page.goto("/app#create");
  const form = page.locator("#create-editor form");
  const trigger = form.locator(".camera-annotate-trigger");
  await expect(trigger).toBeVisible();
  await expect(trigger).toContainText("撮って丸をつけて依頼");

  const cameraInput = form.locator("input[data-camera-capture]");
  await expect(cameraInput).toHaveAttribute("capture", "environment");

  // Synthesize a clean sample PNG photo (fake storefront poster) in browser canvas.
  const pngBase64 = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 640;
    c.height = 420;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#f4f7fb";
    ctx.fillRect(0, 0, 640, 420);
    ctx.fillStyle = "#163b8c";
    ctx.fillRect(36, 36, 568, 90);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 30px sans-serif";
    ctx.fillText("OPENING NOTICE 12/25", 64, 92);
    ctx.fillStyle = "#223b62";
    ctx.font = "24px sans-serif";
    ctx.fillText("Main entrance sign sample", 64, 210);
    return c.toDataURL("image/png").split(",")[1];
  });

  await cameraInput.setInputFiles({
    name: "camera-capture.png",
    mimeType: "image/png",
    buffer: Buffer.from(pngBase64, "base64"),
  });

  // Camera capture immediately opens the full-screen image annotation editor.
  const editor = page.locator("dialog.image-editor[open]");
  await expect(editor).toBeVisible();
  const canvas = editor.locator("canvas");
  await expect(canvas).toBeVisible();
  const rect = (await canvas.boundingBox())!;
  await page.touchscreen.tap(rect.x + rect.width * 0.5, rect.y + rect.height * 0.3);
  await expect(editor.locator("output")).toContainText("丸印 1件");

  await editor.getByRole("button", { name: "①にメモ" }).click();
  const memo = editor.locator(".image-memo input");
  await memo.fill("日付を 1/10 に更新");
  await editor.getByRole("button", { name: "完了", exact: true }).click();
  await capture(page, "camera-annotate-editor-390");

  await editor.locator("[data-apply]").click();
  await expect(editor).toHaveCount(0);

  // Applied to draft WITHOUT auto-submitting.
  expect(posts).toHaveLength(0);
  await expect(form.locator("details.drawing")).toHaveAttribute("open", "");
  await expect(form.locator("details.drawing output")).toContainText("丸印 1件");
  await expect(form.locator('textarea[name="description"]')).toHaveValue(/① 日付を 1\/10 に更新/);
  await form.locator("details.drawing").scrollIntoViewIfNeeded();
  await capture(page, "camera-annotate-draft-390");

  // Fill title and explicitly submit -> creates task and uploads marked attachment.
  await form.locator('input[name="title"]').fill("看板ポスターの日付差し替え");
  await form.getByRole("button", { name: "依頼を登録" }).click();
  await expect.poll(() => posts.some((u) => u.endsWith("/attachments"))).toBe(true);

  const list = await api("");
  const created = list.tasks.find((t: { title: string }) => t.title === "看板ポスターの日付差し替え");
  expect(created).toBeTruthy();

  // Dark mode capture of the camera trigger button on #create.
  await setDarkMode(page);
  await page.goto("/app?dark#create");
  await expect(page.locator("#create-editor .camera-annotate-trigger")).toBeVisible();
  await capture(page, "camera-annotate-dark-390");
});
