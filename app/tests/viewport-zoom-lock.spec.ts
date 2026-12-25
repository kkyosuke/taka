import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.244" },
});

test("画面全体の2本指拡大縮小は抑止され、1本指操作・カレンダーの月⇄週ピンチ・画像赤入れエディタのズームは維持される", async ({
  page,
}) => {
  await setup(page, "zoom-lock");
  await seedDisplay(page, { theme: "light" });
  await page.goto("/app#todo");

  // 1. Viewport meta tag & computed touch-action forbid browser pinch zoom.
  const viewportContent = await page.locator('meta[name="viewport"]').getAttribute("content");
  expect(viewportContent).toContain("maximum-scale=1");
  expect(viewportContent).toContain("user-scalable=no");

  const touchActions = await page.evaluate(() => ({
    html: getComputedStyle(document.documentElement).touchAction,
    body: getComputedStyle(document.body).touchAction,
  }));
  expect(touchActions.html).not.toContain("pinch-zoom");
  expect(touchActions.body).not.toContain("pinch-zoom");

  // 2. Normal board area blocks multi-touch and Safari gesturestart, while leaving 1-finger touch alone.
  const todoEvents = await page.evaluate(() => {
    const target = document.getElementById("page-todo")!;
    const mkTouch = (id: number, x: number, y: number) =>
      new Touch({ identifier: id, target, clientX: x, clientY: y, pageX: x, pageY: y });

    const single = new TouchEvent("touchmove", {
      bubbles: true,
      cancelable: true,
      touches: [mkTouch(1, 150, 300)],
      targetTouches: [mkTouch(1, 150, 300)],
      changedTouches: [mkTouch(1, 150, 300)],
    });
    target.dispatchEvent(single);

    const multi = new TouchEvent("touchmove", {
      bubbles: true,
      cancelable: true,
      touches: [mkTouch(1, 120, 300), mkTouch(2, 240, 300)],
      targetTouches: [mkTouch(1, 120, 300), mkTouch(2, 240, 300)],
      changedTouches: [mkTouch(1, 120, 300), mkTouch(2, 240, 300)],
    });
    target.dispatchEvent(multi);

    const gesture = new Event("gesturestart", { bubbles: true, cancelable: true });
    target.dispatchEvent(gesture);

    return {
      singlePrevented: single.defaultPrevented,
      multiPrevented: multi.defaultPrevented,
      gesturePrevented: gesture.defaultPrevented,
    };
  });
  expect(todoEvents).toEqual({
    singlePrevented: false,
    multiPrevented: true,
    gesturePrevented: true,
  });
  await capture(page, "zoom-lock-todo-390");

  // 3. Calendar stage keeps 2-finger Month -> Week pinch zoom while still blocking Safari page gesturestart.
  await page.goto("/app#schedules");
  await page.locator('.sched-view-toggle button[data-sched-view="calendar"]').click();
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "month");

  const calGesturePrevented = await page.evaluate(() => {
    const stage = document.querySelector("[data-calendar-stage]")!;
    const gesture = new Event("gesturestart", { bubbles: true, cancelable: true });
    stage.dispatchEvent(gesture);

    const rect = stage.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + 80;
    const mkTouch = (id: number, x: number, y: number) =>
      new Touch({ identifier: id, target: stage, clientX: x, clientY: y, pageX: x, pageY: y });
    const fire = (type: string, touches: Touch[]) =>
      stage.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          touches,
          targetTouches: touches,
          changedTouches: touches,
        }),
      );
    fire("touchstart", [mkTouch(1, cx - 40, cy), mkTouch(2, cx + 40, cy)]);
    fire("touchmove", [mkTouch(1, cx - 64, cy), mkTouch(2, cx + 64, cy)]);
    fire("touchend", []);
    return gesture.defaultPrevented;
  });
  expect(calGesturePrevented).toBe(true);
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "week");
  await capture(page, "zoom-lock-calendar-week-390");

  // 4. Image editor stage keeps both zoom button and gesture/touch events unblocked.
  await page.goto("/app#create");
  const cameraInput = page.locator("#create-editor form input[data-camera-capture]");
  await expect(cameraInput).toBeAttached();
  const samplePng = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 480;
    c.height = 320;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#eef4fc";
    ctx.fillRect(0, 0, 480, 320);
    ctx.fillStyle = "#1d4ed8";
    ctx.fillRect(28, 28, 424, 72);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 24px sans-serif";
    ctx.fillText("SAMPLE IMAGE", 48, 72);
    return c.toDataURL("image/png").split(",")[1];
  });
  await cameraInput.setInputFiles({
    name: "sample.png",
    mimeType: "image/png",
    buffer: Buffer.from(samplePng, "base64"),
  });
  const editor = page.locator("dialog.image-editor[open]");
  await expect(editor).toBeVisible();

  const editorEvents = await page.evaluate(() => {
    const stage = document.querySelector(".image-editor .image-stage")!;
    const mkTouch = (id: number, x: number, y: number) =>
      new Touch({ identifier: id, target: stage, clientX: x, clientY: y, pageX: x, pageY: y });
    const multi = new TouchEvent("touchmove", {
      bubbles: true,
      cancelable: true,
      touches: [mkTouch(1, 100, 200), mkTouch(2, 200, 200)],
      targetTouches: [mkTouch(1, 100, 200), mkTouch(2, 200, 200)],
      changedTouches: [mkTouch(1, 100, 200), mkTouch(2, 200, 200)],
    });
    stage.dispatchEvent(multi);
    const gesture = new Event("gesturestart", { bubbles: true, cancelable: true });
    stage.dispatchEvent(gesture);
    return {
      multiPrevented: multi.defaultPrevented,
      gesturePrevented: gesture.defaultPrevented,
    };
  });
  expect(editorEvents).toEqual({
    multiPrevented: false,
    gesturePrevented: false,
  });

  // Image editor's built-in 2x zoom button still toggles cleanly.
  const zoomBtn = editor.getByRole("button", { name: "2倍に拡大" });
  await zoomBtn.click();
  await expect(editor.getByRole("button", { name: "全体を表示" })).toBeVisible();
  await capture(page, "zoom-lock-image-editor-390");
});
