import { expect, test } from "@playwright/test";
import { PNG } from "pngjs";
import { capture } from "./workflow";
import { agentClient, loginByAPI, registerAgent } from "./task-client";

const deleteOnly = process.env.TAKA_PREVIEW_ATTACHMENT_POLICY === "1";

test("所有者はスマホ・PCで画像と静的HTMLを添付・プレビューし、他人や未ログインでは取得できない", async ({ page, request, baseURL }) => {
  await loginByAPI(page.request, "attachment-owner@example.test");
  const agent = await registerAgent(page, "添付確認");
  const { id } = await agentClient(page, agent.token)("", { title: "合成ファイル添付" }, 201);
  const path = "/api/tasks/" + id + "/attachments";
  const origin = new URL(baseURL!).origin;
  expect((await page.request.get(path, { headers: { authorization: "Bearer " + agent.token } })).status()).toBe(403);
  expect((await page.request.post(path, {
    headers: { origin: "https://other.example", "x-attachment-name": "draft.html", "content-type": "text/html" },
    data: "<p>資料</p>",
  })).status()).toBe(403);
  expect((await page.request.post(path, {
    headers: { origin, "x-attachment-name": "draft.png", "content-type": "image/png" },
    data: Buffer.from("<svg></svg>"),
  })).status()).toBe(415);

  await page.setViewportSize({ width: 320, height: 650 });
  await page.goto("/app#tasks/" + id);
  const section = page.getByRole("region", { name: "添付ファイル" });
  const input = section.getByLabel("ファイルを選ぶ");
  const submit = section.getByRole("button", { name: deleteOnly ? "担当AI・引き継ぎ先と共有して保存" : "添付する" });
  const related = page.getByRole("region", { name: "同じ作業のまとめ" });
  await expect(related.locator(".detail-utility-count")).toHaveText("0件");
  await expect(section.locator(".detail-utility-count")).toHaveText("0件");
  await expect(submit).toBeHidden();
  await expect(section.getByText("添付ファイルはありません。")).toBeHidden();
  await expect(section.getByText(/^添付形式.*について$/)).toHaveCount(0);
  await expect(section.locator("#attachment-hint")).toBeHidden();
  const png = new PNG({ width: 2, height: 2 });
  png.data.fill(255);
  const filename = "週次確認のスクリーンショット_" + "集計".repeat(30) + ".png";
  await input.focus();
  await expect(input).toBeFocused();
  await input.setInputFiles({ name: filename, mimeType: "image/png", buffer: PNG.sync.write(png) });
  await expect(section.locator(".attachment-selection .attachment-filename")).toHaveText(filename);
  await expect(submit).toHaveAccessibleDescription(deleteOnly ? /最大 512 KiB/ : /最大 512 KiB.*添付時に担当 AI に共有します。引き継ぎ先の AI も閲覧できます。/);
  const row = section.locator(".attachment-selection");
  await expect.poll(()=>row.evaluate(el=>innerHeight-el.getBoundingClientRect().bottom)).toBeGreaterThan(100);
  if (deleteOnly) {
    await expect(section.getByRole("button",{name:"添付する"})).toHaveCount(0);
    await expect(section.locator("[type=submit]")).toHaveCount(1);
    await expect(section).not.toContainText("回収できません");
    const clear = await row.locator(".attachment-clear").boundingBox();
    expect((await submit.boundingBox())!.y).toBeGreaterThanOrEqual(clear!.y + clear!.height);
    await row.evaluate(el => el.closest("form")!.requestSubmit());
    await expect(submit).toBeEnabled();
  }
  await capture(page,"pending-attachment-320");
  await section.getByRole("button",{name:"選択を解除"}).click();
  await expect(submit).toBeHidden();
  await expect(input).toBeFocused();
  expect(await input.evaluate(el=>(el as HTMLInputElement).files!.length)).toBe(0);
  await input.setInputFiles({ name: filename, mimeType: "image/png", buffer: PNG.sync.write(png) });
  await expect(section.locator(".detail-utility-count")).toHaveText("0件");
  expect((await (await page.request.get(path)).json()).attachments).toHaveLength(0);
  await submit.click();
  await expect(section.locator(".detail-utility-count")).toHaveText("1件");
  await expect(input).toBeFocused();
  await section.getByRole("button", { name: filename + " をプレビュー" }).click();
  const image = section.getByRole("img", { name: filename });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  const requested: string[] = [];
  page.on("request", (req) => { if (req.url().includes("preview-network-sentinel")) requested.push(req.url()); });
  await input.setInputFiles({ name: "集計.html", mimeType: "text/html", buffer: Buffer.from(
    "<h1>今週の合計</h1><table><tr><td>20</td></tr></table>" +
    '<img src="/preview-network-sentinel"><script>console.log("preview-marker")</script><form><button>送信</button></form>',
  ) });
  await submit.click();
  await section.getByRole("button", { name: "集計.html をプレビュー" }).click();
  const frame = section.locator("iframe");
  await expect(frame).toHaveAttribute("sandbox", "");
  await expect(frame.contentFrame().getByRole("heading", { name: "今週の合計" })).toBeVisible();
  await expect(frame.contentFrame().getByRole("cell", { name: "20" })).toBeVisible();
  await expect(frame.contentFrame().locator("script, img, form")).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await section.getByRole("button", { name: "プレビューを閉じる" }).click();
  await expect(section.getByRole("button", { name: "集計.html をプレビュー" })).toBeFocused();
  await capture(page, "detail-files-390");
  await section.screenshot({ path: test.info().outputPath("attachments-390.png") });
  await related.screenshot({ path: test.info().outputPath("duplicates-390.png") });
  await section.getByRole("button", { name: "集計.html をプレビュー" }).click();
  const direct = (await frame.getAttribute("src"))!;
  const response = await page.request.get(direct);
  expect(response.headers()["content-security-policy"]).toContain("sandbox; default-src 'none'");
  expect(response.headers()["content-security-policy"]).toContain("frame-ancestors 'self'");
  expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  expect(response.headers()["referrer-policy"]).toBe("no-referrer");
  expect(response.headers()["cross-origin-resource-policy"]).toBe("same-origin");
  expect(response.headers()["cache-control"]).toBe("private, no-store");
  expect(await response.text()).not.toContain("preview-marker");
  expect(requested).toEqual([]);
  const directTab = await page.context().newPage();
  await directTab.goto(direct);
  await expect(directTab.getByRole("heading", { name: "今週の合計" })).toBeVisible();
  await expect(directTab.locator("script, img, form")).toHaveCount(0);
  await directTab.close();

  expect((await request.get(direct)).status()).toBe(401);
  await loginByAPI(request, "attachment-foreign@example.test");
  expect((await request.get(path)).status()).toBe(404);
  expect((await request.get(direct)).status()).toBe(404);
  expect((await request.delete(direct, { headers: { origin } })).status()).toBe(404);

  await page.setViewportSize({ width: 1200, height: 800 });
  await page.reload();
  await section.getByRole("button", { name: "集計.html をプレビュー" }).click();
  await expect(frame.contentFrame().getByRole("heading", { name: "今週の合計" })).toBeVisible();
  if (deleteOnly) {
    await expect(section.getByRole("checkbox")).toHaveCount(0);
    await expect(section).not.toContainText("削除してください");
    await capture(page, "policy-preview-pc");
    expect((await page.request.patch(direct, { headers: { origin }, data: { shared: false } })).status()).toBe(404);
    expect((await page.request.get(direct)).status()).toBe(200);
  }
  page.once("dialog", dialog => dialog.dismiss());
  await section.getByRole("button", { name: "集計.html を削除" }).click();
  expect((await page.request.get(direct)).status()).toBe(200);
  let warning = "";
  page.once("dialog", (dialog) => { warning = dialog.message(); return dialog.accept(); });
  await section.getByRole("button", { name: "集計.html を削除" }).click();
  await expect(section.getByRole("button", { name: "集計.html をプレビュー" })).toHaveCount(0);
  if (deleteOnly) expect(warning).toContain("取得済みの内容は回収できません");
  expect((await page.request.get(direct)).status()).toBe(404);
});

test("旧形式の非共有・解除済みと共有中の添付は保存時の操作を保つ", async ({page}) => {
  await loginByAPI(page.request, "legacy-attachments@example.test");
  const agent = await registerAgent(page, "確認係");
  const { id } = await agentClient(page, agent.token)("", { title:"合成の旧資料" }, 201);
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
  try {
    const html = Buffer.from("<p>架空の資料</p>");
    for (const [index, name] of ["未共有.html","解除済み.html","共有中.html"].entries()) {
      sqlite.prepare(`INSERT INTO task_attachment (id,board_id,task_id,name,shared,media,size,preview)
        SELECT ?,board_id,id,?,?,'text/html',?,? FROM task WHERE id=?`)
        .run(crypto.randomUUID(),name,Number(index===2),html.length,html.toString("base64"),id);
    }
  } finally { sqlite.close(); }
  await page.goto("/app#tasks/" + id);
  const section = page.getByRole("region", {name:"添付ファイル"});
  for (const name of ["未共有.html","解除済み.html","共有中.html"]) {
    await section.getByRole("button",{name:name + " をプレビュー", exact:true}).click();
    const checkbox = section.getByRole("checkbox",{name:name + " の担当 AI への共有",exact:true});
    await expect(checkbox).toBeVisible();
    await expect(checkbox).toBeChecked({checked:name === "共有中.html"});
    if (name === "共有中.html") {
      await checkbox.uncheck();
      await expect(page.locator(".taka-toast")).toContainText("共有を解除しました。");
    }
    await section.getByRole("button",{name:"プレビューを閉じる"}).click();
  }
  const data = await (await page.request.get("/api/tasks/" + id + "/attachments")).json();
  expect(data.attachments).toHaveLength(3);
  for (const item of data.attachments) expect(item).toMatchObject({shared:false,deleteOnly:false});
});
