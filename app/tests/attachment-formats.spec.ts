import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { agentClient, loginByAPI, registerAgent } from "./task-client";

const deleteOnly = process.env.TAKA_PREVIEW_ATTACHMENT_POLICY === "1";
const evidenceDir = process.env.CAPTURE_EVIDENCE
  ? resolve(process.cwd(), "../docs/pr-evidence/attachment-formats")
  : "";

function makeSamplePdf(extraBytes = 0): Buffer {
  const head =
    "%PDF-1.4\n" +
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n" +
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n" +
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >> endobj\n";
  const pad = extraBytes > 0 ? "%" + "0".repeat(extraBytes) + "\n" : "";
  const tail = "trailer << /Root 1 0 R >>\n%%EOF\n";
  return Buffer.from(head + pad + tail, "ascii");
}

async function mcpTool(
  page: import("@playwright/test").Page,
  token: string,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await page.request.post("/mcp", {
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    data: {
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 1e6),
      method: "tools/call",
      params: { name, arguments: args },
    },
  });
  expect(res.status()).toBe(200);
  const body = await res.json();
  return body.result;
}

test("Markdown / CSV / テキスト / PDF の添付・安全プレビュー・成果物確認・.diff拒否とCLS<0.001を検証する", async ({
  page,
}) => {
  if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });
  await loginByAPI(page.request, "attach-formats@example.test");
  const agent = await registerAgent(page, "資料レビューAI");
  const api = agentClient(page, agent.token);
  const task = await api("", { title: "月次レポートの確認依頼", description: "添付資料と成果物を確認してください。" }, 201);
  await api("/" + task.id + "/claim", { version: 0, assignedOnly: false }, 200);

  // AI submits Markdown + PDF artifacts via MCP submit_artifact
  const mdArtifact = await mcpTool(page, agent.token, "submit_artifact", {
    task_id: task.id,
    version: 1,
    name: "月次サマリー.md",
    text: "# 月次サマリー\n\n- 完了タスク: 24件\n- 平均対応時間: 18分\n\n| 項目 | 今月 |\n| --- | --- |\n| 処理件数 | 24件 |\n| 満足度 | 98% |\n",
  });
  expect(mdArtifact.isError).toBeUndefined();

  const pdfArtifact = await mcpTool(page, agent.token, "submit_artifact", {
    task_id: task.id,
    version: 1,
    name: "請求書サンプル.pdf",
    data_base64: makeSamplePdf(1024).toString("base64"),
  });
  expect(pdfArtifact.isError).toBeUndefined();

  await api(
    "/" + task.id + "/questions",
    { version: 1, message: "月次サマリーと請求書 PDF を提出しました。ご確認ください。" },
    200,
  );

  // Desktop viewport (1280x840)
  await page.setViewportSize({ width: 1280, height: 840 });
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.goto("/app?pc#tasks/" + task.id);

  const section = page.getByRole("region", { name: "添付ファイル" });
  await expect(section.locator(".detail-utility-count")).toHaveText("2件");

  const input = section.getByLabel("ファイルを選ぶ");
  const submit = section.getByRole("button", {
    name: deleteOnly ? "担当AI・引き継ぎ先と共有して保存" : "添付する",
  });

  // 1. Reject .diff file
  await input.setInputFiles({
    name: "changes.diff",
    mimeType: "text/plain",
    buffer: Buffer.from("@@ -1 +1 @@\n-old\n+new\n"),
  });
  await submit.click();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("PNG・JPEG・HTML・Markdown・CSV・テキスト・PDF");
  await section.getByRole("button", { name: "選択を解除" }).click();

  // 2. Upload CSV, TXT, and >512 KiB PDF
  await input.setInputFiles({
    name: "売上集計.csv",
    mimeType: "text/csv",
    buffer: Buffer.from('項目,金額,備考\nクラウド基盤,120000,"通常プラン"\nサポート,45000,保守対応\nデザイン,80000,UI改善\n'),
  });
  await submit.click();
  await expect(section.locator(".detail-utility-count")).toHaveText("3件");

  await input.setInputFiles({
    name: "確認メモ.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("担当者メモ:\n1. 金額の桁を確認\n2. 翌月予算へ反映\n"),
  });
  await submit.click();
  await expect(section.locator(".detail-utility-count")).toHaveText("4件");

  await input.setInputFiles({
    name: "設計資料_大型.pdf",
    mimeType: "application/pdf",
    buffer: makeSamplePdf(600 * 1024),
  });
  await submit.click();
  await expect(section.locator(".detail-utility-count")).toHaveText("5件");

  // Verify format badges on list rows
  await expect(section.locator('.attachment-format-badge[data-format="csv"]')).toHaveText("CSV");
  await expect(section.locator('.attachment-format-badge[data-format="txt"]')).toHaveText("TXT");
  await expect(section.locator('.attachment-format-badge[data-format="md"]')).toHaveText("MD");
  await expect(section.locator('.attachment-format-badge[data-format="pdf"]').first()).toHaveText("PDF");

  // 3. Preview CSV: verify safe rendering, search filter, and column sort
  await section.getByRole("button", { name: "売上集計.csv をプレビュー" }).click();
  const csvDoc = section.locator(".attachment-doc-csv");
  await expect(csvDoc.locator("tbody tr")).toHaveCount(3);
  await expect(csvDoc.locator("script")).toHaveCount(0);

  // Measure CLS during CSV filtering & sorting + Markdown preview toggle
  await page.evaluate(() => {
    (window as unknown as { __cls: number }).__cls = 0;
    const obs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
        if (!shift.hadRecentInput) {
          (window as unknown as { __cls: number }).__cls += shift.value ?? 0;
        }
      }
    });
    obs.observe({ type: "layout-shift", buffered: false });
  });

  await csvDoc.getByRole("button", { name: "金額" }).click();
  await expect(csvDoc.locator("tbody tr").first().locator("td").first()).toHaveText("サポート");
  await csvDoc.getByRole("searchbox").fill("クラウド");
  await expect(csvDoc.locator("tbody tr")).toHaveCount(1);
  await expect(csvDoc.locator(".attachment-doc-meta")).toHaveText("1 / 3行");
  await csvDoc.getByRole("searchbox").fill("");
  await csvDoc.scrollIntoViewIfNeeded();

  if (evidenceDir) {
    await page.screenshot({ path: resolve(evidenceDir, "w02-pc-1280.png") });
  }

  // 4. Preview Markdown: sanitized HTML preview iframe + Raw toggle
  await section.getByRole("button", { name: "月次サマリー.md をプレビュー" }).click();
  const mdDoc = section.locator(".attachment-doc-md");
  const mdFrame = mdDoc.locator("iframe");
  await expect(mdFrame).toHaveAttribute("sandbox", "");
  await expect(mdFrame).toHaveAttribute("src", /\?render=html$/);
  await expect(mdFrame.contentFrame().getByRole("heading", { name: "月次サマリー" })).toBeVisible();
  await expect(mdFrame.contentFrame().getByRole("cell", { name: "98%" })).toBeVisible();
  await expect(mdFrame.contentFrame().locator("script")).toHaveCount(0);
  await mdDoc.getByRole("button", { name: "原文" }).click();
  await expect(mdDoc.locator("pre.attachment-doc-pre")).toContainText("# 月次サマリー");
  await mdDoc.getByRole("button", { name: "プレビュー" }).click();

  // 5. Preview TXT: wrap toggle
  await section.getByRole("button", { name: "確認メモ.txt をプレビュー" }).click();
  const txtDoc = section.locator(".attachment-doc-txt");
  await expect(txtDoc.locator("pre")).toContainText("担当者メモ:");
  await txtDoc.getByRole("button", { name: "折り返し" }).click();
  await expect(txtDoc.locator("pre")).toHaveClass(/is-nowrap/);

  // 6. Preview PDF: iframe + new-tab link + response security headers
  await section.getByRole("button", { name: "設計資料_大型.pdf をプレビュー" }).click();
  const pdfDoc = section.locator(".attachment-doc-pdf");
  const pdfFrame = pdfDoc.locator("iframe.attachment-pdf-frame");
  await expect(pdfFrame).toBeVisible();
  const pdfUrl = (await pdfFrame.getAttribute("src"))!;
  const pdfRes = await page.request.get(pdfUrl);
  expect(pdfRes.status()).toBe(200);
  expect(pdfRes.headers()["content-type"]).toContain("application/pdf");
  expect(pdfRes.headers()["content-security-policy"]).toBe("default-src 'none'; frame-ancestors 'self'");
  expect(pdfRes.headers()["x-content-type-options"]).toBe("nosniff");
  expect(pdfRes.headers()["cache-control"]).toBe("private, no-store");

  // 7. Artifact Viewer: MD + PDF thumbnails, image-only red-ink hidden
  const artifactBtn = page.getByRole("button", { name: /成果物を見る/ });
  await expect(artifactBtn).toBeVisible();
  await artifactBtn.click();
  const viewer = page.locator("dialog.artifact-viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer.locator(".artifact-thumb-doc")).toHaveCount(2);
  await expect(viewer.locator(".revision-start")).toBeHidden();
  await viewer.locator(".artifact-thumb").filter({ hasText: "MD" }).click();
  await expect(viewer.locator(".attachment-doc-md iframe").contentFrame().getByRole("heading", { name: "月次サマリー" })).toBeVisible();
  if (evidenceDir) {
    await page.screenshot({ path: resolve(evidenceDir, "artifact-viewer-pc-1280.png") });
  }
  await viewer.getByRole("button", { name: "閉じる" }).click();

  const pcCls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
  expect(pcCls).toBeLessThan(0.001);

  // 8. Mobile 390px Day & Night screenshots + no horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.goto("/app?day#tasks/" + task.id);
  const mobileSection = page.getByRole("region", { name: "添付ファイル" });
  await expect(mobileSection.locator(".detail-utility-count")).toHaveText("5件");
  await mobileSection.getByRole("button", { name: "売上集計.csv をプレビュー" }).click();
  await expect(mobileSection.locator(".attachment-doc-csv tbody tr")).toHaveCount(3);
  await mobileSection.locator(".attachment-doc-csv").scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (evidenceDir) {
    await page.screenshot({ path: resolve(evidenceDir, "w02-mobile-day-390.png") });
  }

  await seedDisplay(page, { theme: "dark", sky: "off" });
  await page.goto("/app?night#tasks/" + task.id);
  const nightSection = page.getByRole("region", { name: "添付ファイル" });
  await expect(nightSection.locator(".detail-utility-count")).toHaveText("5件");
  await nightSection.getByRole("button", { name: "月次サマリー.md をプレビュー" }).click();
  await expect(nightSection.locator(".attachment-doc-md iframe").contentFrame().getByRole("heading", { name: "月次サマリー" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (evidenceDir) {
    await page.screenshot({ path: resolve(evidenceDir, "w02-mobile-night-390.png") });
  }
});
