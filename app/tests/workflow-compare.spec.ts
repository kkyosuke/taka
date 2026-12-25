import { test, expect, type Page } from "@playwright/test";
import { setup, capture } from "./workflow";
import { readable, seedDisplay, setDarkMode } from "./contrast";

async function createSamplePng(page: Page, heading: string, bg: string, fg: string) {
  return page.evaluate(
    ({ title, fill, ink }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 420;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, 640, 420);
      ctx.fillStyle = ink;
      ctx.font = "bold 44px sans-serif";
      ctx.fillText(title, 48, 180);
      ctx.fillRect(48, 230, 260, 18);
      return canvas.toDataURL("image/png").split(",")[1];
    },
    { title: heading, fill: bg, ink: fg },
  );
}

test("2件の成果物を同時に安全にプレビューする", async ({page}) => {
  const {agent,api} = await setup(page,"compare-files");
  const {id} = await api("",{title:"新しいお知らせ"},201);
  await api("/"+id+"/claim",{ assignedOnly: false });
  for (const title of ["お知らせ","春のイベントのお知らせ"]) {
    const response = await page.request.post("/mcp", {
      headers:{Authorization:"Bearer "+agent.token,Accept:"application/json, text/event-stream"},
      data:{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"submit_artifact",
        arguments:{task_id:id,version:1,name:title+".html",html:"<h1>"+title+"</h1>"}}}
    });
    expect(response.ok()).toBe(true);
  }
  await api("/"+id+"/questions",{version:1,message:"見出しを確認してください"});
  await setDarkMode(page);
  await page.goto("/app");
  await readable(page.locator("#cards .artifact-open"));
  await page.locator("#cards .artifact-open").click();
  await page.getByText("変更前と比較").click();
  await expect(page.locator(".comparing iframe[sandbox]")).toHaveCount(2);
  await expect(page.frameLocator(".comparing iframe").first().locator("h1")).toHaveText("お知らせ");
  const slider = page.getByRole("slider",{name:"変更前を表示する割合"});
  await expect(slider).toHaveValue("50");
  await expect(page.locator(".comparing select").first()).toHaveCSS("color-scheme", "dark");
  await readable(page.locator(".comparing [data-position]").first());
  await expect(page.frameLocator(".comparing iframe").last().locator("h1")).toHaveText("春のイベントのお知らせ");
  const layers = page.locator(".comparing .attachment-preview > div");
  expect((await layers.first().boundingBox())!.x).toBe((await layers.last().boundingBox())!.x);
  await capture(page,"compare");
  await slider.press("End");
  await expect(layers.last()).toHaveCSS("clip-path",/100%/);
  await page.getByRole("button",{name:"変更後",exact:true}).click();
  await expect(slider).toHaveValue("0");
  await page.setViewportSize({width:1280,height:820});
  await expect(slider).toBeHidden();
  expect((await layers.first().boundingBox())!.x).toBeLessThan((await layers.last().boundingBox())!.x);
  await capture(page,"compare-pc");
  await page.getByText("比較を閉じる").click();
  await expect(page.locator(".work-dialog iframe")).toHaveCount(1);
});

test("スマホ Todo の「成果物を見る」案 A とボトムシート・サムネ帯・比較・赤入れ遷移を検証する", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { agent, api } = await setup(page, "mobile-artifact-ui");

  const submit = async (taskId: string, args: Record<string, unknown>) => {
    const response = await page.request.post("/mcp", {
      headers: {
        Authorization: "Bearer " + agent.token,
        Accept: "application/json, text/event-stream",
      },
      data: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "submit_artifact", arguments: { task_id: taskId, version: 1, ...args } },
      },
    });
    expect(response.ok()).toBe(true);
  };

  // 3件の成果物（PNG 2件 + HTML 1件）を持つ確認待ちタスク
  const { id: multiId } = await api("", {
    title: "編集モーダルの表示名を更新する",
    description: "項目名と注記を最新仕様へ統一する。",
    priority: "high",
  }, 201);
  await api("/" + multiId + "/claim", { assignedOnly: false });
  const lightPng = await createSamplePng(page, "LIGHT PREVIEW", "#edf4ff", "#13284b");
  const darkPng = await createSamplePng(page, "DARK PREVIEW", "#182a4a", "#f0f5ff");
  await submit(multiId, { name: "mobile-light.png", data_base64: lightPng });
  await submit(multiId, { name: "mobile-dark.png", data_base64: darkPng });
  await submit(multiId, { name: "summary.html", html: "<h1>変更サマリー</h1><p>項目名を更新しました。</p>" });
  await api("/" + multiId + "/questions", {
    version: 1,
    questionType: "review",
    reviewRequired: true,
    message: "画面とサマリーを更新しました。成果物をご確認ください。",
  });

  // 1件のみの成果物を持つタスク（補足文言の出し分け確認用）
  const { id: singleId } = await api("", { title: "バナーを1枚確認する" }, 201);
  await api("/" + singleId + "/claim", { assignedOnly: false });
  await submit(singleId, { name: "banner.png", data_base64: lightPng });
  await api("/" + singleId + "/questions", {
    version: 1,
    questionType: "review",
    reviewRequired: true,
    message: "バナー画像をご確認ください。",
  });

  // ダークテーマ（スマホ 390px）で案 A の表示・コントラスト・タップ領域を検証
  await setDarkMode(page);
  await page.goto("/app?mobile-artifact=1#todo");
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");

  const entry = page.locator("#cards .artifact-open");
  await expect(entry).toBeVisible();
  await expect(entry.locator(".artifact-open-title")).toHaveText("成果物を見る");
  await expect(entry.locator(".artifact-open-count")).toHaveText("3件");
  await expect(entry.locator(".artifact-open-sub")).toHaveText("プレビュー確認・比較・赤入れ");
  await expect(entry.locator(".artifact-open-icon svg")).toBeVisible();
  await expect(entry.locator(".artifact-open-chevron svg")).toBeVisible();
  expect((await entry.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await readable(entry);
  await readable(entry.locator(".artifact-open-sub"));
  await readable(entry.locator(".artifact-open-count"));
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await capture(page, "mobile-artifact-entry-dark-390");

  // 下書きを保持したまま「成果物を見る」をタップしてボトムシートを開く
  const draftField = page.locator("#cards textarea");
  await draftField.fill("確認メモ下書き");
  await entry.click();

  const dialog = page.locator("dialog.work-dialog.artifact-viewer[open]");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".artifact-sheet-handle")).toBeVisible();
  await expect(dialog.locator(".artifact-viewer-count")).toHaveText("1 / 3");
  await expect(dialog.locator(".artifact-viewer-meta")).toContainText("summary.html");
  const sheetBox = (await dialog.boundingBox())!;
  const viewport = await page.evaluate(() => ({
    bodyClientWidth: document.body.clientWidth,
    height: window.innerHeight,
  }));
  expect(Math.abs(sheetBox.width - viewport.bodyClientWidth)).toBeLessThanOrEqual(2);
  expect(Math.abs(sheetBox.y + sheetBox.height - viewport.height)).toBeLessThanOrEqual(2);

  // サムネ帯: 3件表示・HTML は iframe ではなく SVG バッジ・iframe 総数は 1 のまま
  const thumbs = dialog.locator(".artifact-filmstrip .artifact-thumb");
  await expect(thumbs).toHaveCount(3);
  await expect(thumbs.nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(thumbs.nth(0).locator(".artifact-thumb-html svg")).toBeVisible();
  await expect(dialog.locator("iframe")).toHaveCount(1);
  await expect(dialog.locator(".revision-start")).toBeHidden();

  // サムネ 2 番目（PNG）を 1 タップで切替 → プレビュー・件数表示・コンボボックス・下端操作バーが同期
  await thumbs.nth(1).click();
  await expect(thumbs.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(thumbs.nth(0)).toHaveAttribute("aria-pressed", "false");
  await expect(dialog.locator(".artifact-viewer-count")).toHaveText("2 / 3");
  await expect(dialog.locator(".artifact-viewer-meta")).toContainText("mobile-dark.png");
  await expect(dialog.getByRole("combobox", { name: "成果物を選ぶ" })).toContainText("mobile-dark.png");
  const mainImg = dialog.locator(".attachment-preview img");
  await expect(mainImg).toHaveAttribute("alt", "mobile-dark.png");
  await mainImg.evaluate((img) => (img as HTMLImageElement).decode());

  const startAnnotate = dialog.locator(".revision-start");
  await expect(startAnnotate).toBeVisible();
  await readable(startAnnotate);
  const previewBox = (await dialog.locator(".attachment-preview").boundingBox())!;
  const actionsBox = (await dialog.locator(".artifact-actions").boundingBox())!;
  expect(actionsBox.y).toBeGreaterThanOrEqual(previewBox.y + previewBox.height - 2);
  await capture(page, "mobile-artifact-sheet-dark-390");

  // 比較モード切替 → サムネ帯が隠れて比較スライダーが表示、戻すとサムネ帯が復活
  await dialog.getByRole("button", { name: "変更前と比較" }).click();
  await expect(dialog.locator(".artifact-filmstrip")).toBeHidden();
  await expect(dialog.locator(".comparison-slider")).toBeVisible();
  await capture(page, "mobile-artifact-compare-dark-390");
  await dialog.getByRole("button", { name: "比較を閉じる" }).click();
  await expect(dialog.locator(".artifact-filmstrip")).toBeVisible();

  // 下端の「修正箇所を書き込む」から画像エディターへ遷移し、キャンセルで戻る
  await startAnnotate.click();
  const editor = page.locator(".image-editor[open]");
  await expect(editor).toBeVisible();
  await editor.locator("[data-cancel]").click();
  await expect(editor).toHaveCount(0);

  // シートへ戻ったことを確認し、シート外の背景タップで閉じて下書きが維持されること
  await expect(dialog).toBeVisible();
  await page.mouse.click(195, 16);
  await expect(dialog).toHaveCount(0);
  await expect(draftField).toHaveValue("確認メモ下書き");

  // 320px 最小幅でも横スクロールなし
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await entry.click();
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  // ライトテーマ（スマホ 390px）での案 A・シート表示と 1 件時の補足文言切替を確認
  await seedDisplay(page, { theme: "light" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(entry.locator(".artifact-open-title")).toHaveText("成果物を見る");
  await readable(entry);
  await readable(entry.locator(".artifact-open-sub"));
  await readable(entry.locator(".artifact-open-count"));
  await capture(page, "mobile-artifact-entry-light-390");

  await entry.click();
  await expect(dialog).toBeVisible();
  await dialog.locator(".artifact-filmstrip .artifact-thumb").nth(2).click();
  await expect(dialog.locator(".attachment-preview img")).toHaveAttribute("alt", "mobile-light.png");
  await dialog.locator(".attachment-preview img").evaluate((img) => (img as HTMLImageElement).decode());
  await capture(page, "mobile-artifact-sheet-light-390");
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();

  // スキップで 2 件目（成果物 1 件のみ）へ切り替え、補足文言から「比較」が省かれること・サムネ帯非表示を確認
  await page.locator("#cards .skip").click();
  await expect(entry.locator(".artifact-open-count")).toHaveText("1件");
  await expect(entry.locator(".artifact-open-sub")).toHaveText("プレビュー確認・赤入れ");
  await entry.click();
  await expect(dialog.locator(".artifact-filmstrip")).toBeHidden();
  await expect(dialog.locator(".artifact-viewer-count")).toHaveText("1 / 1");
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();

  // PC（1280px）でも案 A ボタンとサムネ帯付きビューアーが崩れず操作できること
  await page.setViewportSize({ width: 1280, height: 820 });
  const pcMultiCard = page.locator("#cards > .card", { hasText: "編集モーダルの表示名を更新する" });
  await expect(pcMultiCard.locator(".artifact-open-count")).toHaveText("3件");
  await pcMultiCard.locator(".artifact-open").click();
  await expect(dialog).toBeVisible();
  await dialog.locator(".artifact-filmstrip .artifact-thumb").nth(1).click();
  await dialog.locator(".attachment-preview img").evaluate((img) => (img as HTMLImageElement).decode());
  await capture(page, "pc-artifact-viewer-1280");
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
});

