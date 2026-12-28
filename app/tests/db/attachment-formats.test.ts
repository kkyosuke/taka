import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localAttachments } from "../../src/server/attachments/local.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { resolveActor } from "../../src/server/tasks/identity.ts";
import {
  ownerTaskDetail,
  recordEvent,
  saveRequest,
} from "../../src/server/tasks/service.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { acceptInviteToken, createInviteLink } from "../../src/server/tasks/sharing.ts";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_PDF_ATTACHMENT_BYTES,
  mediaForName,
  pdfPreviewHeaders,
  prepareAttachment,
  renderMarkdownAttachmentHtml,
} from "../../src/server/attachments/content.ts";
import {
  deleteAttachment,
  listAttachments,
  readAttachment,
  saveAttachment,
  shareAttachment,
  submitArtifact,
} from "../../src/server/attachments/service.ts";
import { boardPlanOverview } from "../../src/server/plans/service.ts";
import { resolveBoardPlan } from "../../src/server/plans/policy.ts";
import {
  attachmentExtensionForMedia,
  isDocumentMedia,
  isImageAttachmentMedia,
  isTextAttachmentMedia,
  maxBytesForMedia,
} from "../../src/shared/attachments.ts";

function makePdf(extraBytes = 0): Buffer {
  const head = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n";
  const body = extraBytes > 0 ? "%" + "0".repeat(extraBytes) + "\n" : "";
  const tail = "%%EOF\n";
  return Buffer.from(head + body + tail, "ascii");
}

function uploadRequest(
  name: string,
  contentType: string,
  body: string | Buffer,
  extraHeaders: Record<string, string> = {},
) {
  return new Request("https://taka.example.test", {
    method: "POST",
    headers: {
      "x-attachment-name": encodeURIComponent(name),
      "content-type": contentType,
      ...extraHeaders,
    },
    body: typeof body === "string" ? body : new Uint8Array(body),
  });
}

test("添付形式バリデーション: Markdown/CSV/TXT/PDF を許可し、.diff/.patch・NUL・不正PDF・上限超過を拒否する", () => {
  assert.equal(mediaForName("report.md"), "text/markdown");
  assert.equal(mediaForName("NOTES.MARKDOWN"), "text/markdown");
  assert.equal(mediaForName("sales.csv"), "text/csv");
  assert.equal(mediaForName("memo.txt"), "text/plain");
  assert.equal(mediaForName("spec.pdf"), "application/pdf");
  assert.throws(() => mediaForName("changes.diff"), { status: 415 });
  assert.throws(() => mediaForName("fix.patch"), { status: 415 });
  assert.throws(() => mediaForName("archive.zip"), { status: 415 });

  assert.equal(maxBytesForMedia("application/pdf"), MAX_PDF_ATTACHMENT_BYTES);
  assert.equal(maxBytesForMedia("text/markdown"), MAX_ATTACHMENT_BYTES);
  assert.equal(isDocumentMedia("text/markdown"), true);
  assert.equal(isDocumentMedia("application/pdf"), true);
  assert.equal(isDocumentMedia("image/png"), false);
  assert.equal(isTextAttachmentMedia("text/csv"), true);
  assert.equal(isTextAttachmentMedia("application/pdf"), false);
  assert.equal(isImageAttachmentMedia("image/jpeg"), true);
  assert.equal(isImageAttachmentMedia("application/pdf"), false);
  assert.equal(attachmentExtensionForMedia("text/markdown"), "MD");
  assert.equal(attachmentExtensionForMedia("text/csv"), "CSV");
  assert.equal(attachmentExtensionForMedia("text/plain"), "TXT");
  assert.equal(attachmentExtensionForMedia("application/pdf"), "PDF");

  // CRLF normalized to LF, NUL and invalid UTF-8 rejected
  const md = prepareAttachment(Buffer.from("# 見出し\r\n本文\r\n", "utf8"), "text/markdown");
  assert.equal(md.toString("utf8"), "# 見出し\n本文\n");
  assert.throws(() => prepareAttachment(Buffer.from("abc\0def", "utf8"), "text/plain"), { status: 415 });
  assert.throws(() => prepareAttachment(Buffer.from([0xff, 0xfe]), "text/csv"), { status: 415 });
  assert.throws(() => prepareAttachment(Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 0x61), "text/markdown"), { status: 413 });

  // PDF allows > 512 KiB up to 5 MiB, rejects invalid header / missing %%EOF / > 5 MiB
  const bigPdf = makePdf(600 * 1024);
  assert.equal(prepareAttachment(bigPdf, "application/pdf").length, bigPdf.length);
  assert.throws(() => prepareAttachment(Buffer.from("NOT-A-PDF\n%%EOF\n"), "application/pdf"), { status: 415 });
  assert.throws(() => prepareAttachment(Buffer.from("%PDF-1.4\n1 0 obj\nendobj\n"), "application/pdf"), { status: 415 });
  assert.throws(() => prepareAttachment(makePdf(MAX_PDF_ATTACHMENT_BYTES + 1024), "application/pdf"), { status: 413 });
});

test("Markdown HTML プレビュー変換は安全にサニタイズし、PDF ヘッダーは CSP と nosniff を付与する", () => {
  const html = renderMarkdownAttachmentHtml(
    Buffer.from(
      "# 週次サマリー\n\n- 完了: 12件\n\n| 項目 | 数値 |\n| --- | --- |\n| 売上 | 120 |\n\n" +
        '![外部画像](https://evil.example/p.png) [危険リンク](https://evil.example/go) <script>alert(1)</script>',
      "utf8",
    ),
  ).toString("utf8");
  assert.match(html, /<h1>週次サマリー<\/h1>/);
  assert.match(html, /<td>120<\/td>/);
  assert.match(html, /危険リンク/);
  assert.doesNotMatch(html, /<script|<img|evil\.example|<a\b|href=/i);

  const headers = pdfPreviewHeaders('請求書 "2026".pdf');
  assert.equal(headers["Content-Security-Policy"], "default-src 'none'; frame-ancestors 'self'");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(headers["Cache-Control"], "private, no-store");
  assert.match(headers["Content-Disposition"], /^inline; filename="[^"]+"; filename\*=UTF-8''/);
});

test("シナリオ: 添付追加→AI閲覧・成果物提出→合算容量制限→削除クリーンアップ→共有移動の整合性を検証する", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, email TEXT, name TEXT);
    INSERT INTO user VALUES ('u1', 'owner@example.test', '所有者'), ('u2', 'member@example.test', 'メンバー');
  `);
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const root = mkdtempSync(join(tmpdir(), "taka-docs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bucket = localAttachments(root);

  const owner = await resolveActor(db, null, async () => "u1");
  const other = await resolveActor(db, null, async () => "u2");
  sqlite.prepare("INSERT INTO agent(id,board_id,name,created_at) VALUES('a1',?,'レビューAI',0)").run(owner.boardId);
  const ai = { boardId: owner.boardId, agentId: "a1" };

  const task = await saveRequest(db, owner, {
    title: "資料付きタスク",
    requestId: crypto.randomUUID(),
    assignedAgentId: "a1",
  });

  // 1. Upload HTML (legacy table) + MD + CSV (with Excel MIME) + TXT + 600 KiB PDF (document table)
  const htmlFile = await saveAttachment(
    db,
    owner,
    task.id,
    uploadRequest("old.html", "text/html", "<p>レガシー</p>", { "x-attachment-share": "assigned" }),
    bucket,
  );
  const mdFile = await saveAttachment(
    db,
    owner,
    task.id,
    uploadRequest("spec.md", "text/markdown", "# 仕様\n- 確認項目", { "x-attachment-share": "assigned" }),
    bucket,
  );
  const csvFile = await saveAttachment(
    db,
    owner,
    task.id,
    uploadRequest("metrics.csv", "application/vnd.ms-excel", "名前,値\nA,10\nB,20\n"),
    bucket,
  );
  const txtFile = await saveAttachment(
    db,
    owner,
    task.id,
    uploadRequest("notes.txt", "text/plain", "メモ本文", { "x-attachment-share": "assigned" }),
    bucket,
  );
  const pdfBytes = makePdf(600 * 1024);
  const pdfFile = await saveAttachment(
    db,
    owner,
    task.id,
    uploadRequest("manual.pdf", "application/pdf", pdfBytes, { "x-attachment-share": "assigned" }),
    bucket,
  );

  // .diff upload rejected with 415
  await assert.rejects(
    saveAttachment(db, owner, task.id, uploadRequest("patch.diff", "text/plain", "@@ -1 +1 @@"), bucket),
    { status: 415 },
  );

  // 2. Storage usage sums both task_attachment and task_document
  const totalBytes = htmlFile.size + mdFile.size + csvFile.size + txtFile.size + pdfFile.size;
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.attachmentStorageBytes, totalBytes);

  // Tight quota blocks further document upload with 413
  const tightPlan = resolveBoardPlan("free", { attachmentStorageLimitBytes: totalBytes + 5 });
  await assert.rejects(
    saveAttachment(db, owner, task.id, uploadRequest("over.txt", "text/plain", "0123456789"), bucket, tightPlan),
    { status: 413 },
  );

  // 3. AI claims task, sees only shared attachments (csv is unshared), reads MD/PDF, and submits MD + PDF artifacts
  await recordEvent(db, ai, task.id, "claim", { version: 0 });
  const aiList1 = await listAttachments(db, ai, task.id, null);
  assert.equal(aiList1.attachments.some((a) => a.id === mdFile.id), true);
  assert.equal(aiList1.attachments.some((a) => a.id === pdfFile.id), true);
  assert.equal(aiList1.attachments.some((a) => a.id === csvFile.id), false);
  await assert.rejects(readAttachment(db, ai, task.id, csvFile.id, bucket), { status: 404 });

  // Share csvFile and verify AI can now read it
  const sharedCsv = await shareAttachment(db, owner, task.id, csvFile.id, true);
  assert.equal(sharedCsv.shared, true);
  const readCsv = await readAttachment(db, ai, task.id, csvFile.id, bucket);
  assert.equal(readCsv.media, "text/csv");
  assert.match(Buffer.from(readCsv.bytes).toString("utf8"), /名前,値/);

  // Cross-board actor cannot list, read, share, or delete document attachments
  await assert.rejects(listAttachments(db, other, task.id, null), { status: 404 });
  await assert.rejects(readAttachment(db, other, task.id, pdfFile.id, bucket), { status: 404 });
  await assert.rejects(shareAttachment(db, other, task.id, pdfFile.id, false), { status: 404 });
  await assert.rejects(deleteAttachment(db, other, task.id, pdfFile.id, bucket), { status: 404 });

  // AI submits Markdown + PDF artifacts
  const mdArtifact = await submitArtifact(
    db,
    ai,
    task.id,
    1,
    "summary.md",
    Buffer.from("# 完了報告\nOK", "utf8").toString("base64"),
    bucket,
  );
  const pdfArtifact = await submitArtifact(
    db,
    ai,
    task.id,
    1,
    "result.pdf",
    makePdf(1024).toString("base64"),
    bucket,
  );
  const htmlArtifact = await submitArtifact(
    db,
    ai,
    task.id,
    1,
    "preview.html",
    Buffer.from("<p>HTML成果物</p>", "utf8").toString("base64"),
    bucket,
  );

  // artifactCount on ownerTaskDetail includes both tables (md + pdf + html = 3)
  const detail = await ownerTaskDetail(db, owner, task.id);
  assert.equal(detail.artifactCount, 3);

  // artifactsOnly listing returns all 3 merged
  const artifacts = await listAttachments(db, owner, task.id, null, true);
  assert.equal(artifacts.attachments.length, 3);
  assert.deepEqual(
    new Set(artifacts.attachments.map((a) => a.id)),
    new Set([mdArtifact.id, pdfArtifact.id, htmlArtifact.id]),
  );

  // Delete a task_document row -> deletes object from R2 and lowers storage usage
  const pdfObjKey = (sqlite.prepare("SELECT object_key FROM task_document WHERE id = ?").get(pdfFile.id) as { object_key: string }).object_key;
  const beforeDeleteBytes = (await boardPlanOverview(db, owner.boardId)).usage.attachmentStorageBytes;
  await deleteAttachment(db, owner, task.id, pdfFile.id, bucket);
  const afterDeleteBytes = (await boardPlanOverview(db, owner.boardId)).usage.attachmentStorageBytes;
  assert.equal(afterDeleteBytes, beforeDeleteBytes - pdfFile.size);
  assert.equal(await bucket.get(pdfObjKey), null);

  // If R2 delete fails transiently, attachment_cleanup durably retains the key for cron cleanup
  const failingBucket = { ...bucket, delete: async () => { throw new Error("r2-transient"); } };
  await deleteAttachment(db, owner, task.id, txtFile.id, failingBucket);
  const cleanupRows = sqlite.prepare("SELECT object_key FROM attachment_cleanup").all() as { object_key: string }[];
  assert.equal(cleanupRows.length, 1);
  assert.match(cleanupRows[0].object_key, /^attachments\//);

  // 4. Shared project migration moves task_document rows alongside task_attachment
  const sharedProj = await saveProject(db, owner, { name: "共有PJ", color: "#205bda" });
  const invite = await createInviteLink(db, owner, sharedProj.id, { role: "editor" }, { origin: "https://taka.example.test" });
  const inviteToken = invite.url.split("/invite/")[1]!;
  await acceptInviteToken(db, other, { token: inviteToken }, { email: "member@example.test", emailVerified: true });
  const memberTask = await saveRequest(db, other, {
    title: "移動テスト",
    requestId: crypto.randomUUID(),
  });
  const memberDoc = await saveAttachment(
    db,
    other,
    memberTask.id,
    uploadRequest("draft.md", "text/markdown", "# 移動するドキュメント"),
    bucket,
  );
  await saveRequest(
    db,
    other,
    { projectId: sharedProj.id, requestVersion: memberTask.requestUpdatedAt!.getTime() },
    memberTask.id,
  );
  const movedRow = sqlite
    .prepare("SELECT board_id FROM task_document WHERE id = ?")
    .get(memberDoc.id) as { board_id: string } | undefined;
  assert.equal(movedRow?.board_id, owner.boardId);
});

test("フロントエンド UI は新形式バッジ・プレビュー・画像限定赤入れを備え、.diff を受け付けない", () => {
  const detailJs = readFileSync("public/live/detail.js", "utf8");
  const collabJs = readFileSync("public/live/collaboration.js", "utf8");
  assert.match(detailJs, /\.md,\.markdown,\.csv,\.txt,\.pdf/);
  assert.doesNotMatch(detailJs, /\.diff|\.patch/);
  assert.match(collabJs, /markdownPreviewElement/);
  assert.match(collabJs, /csvPreviewElement/);
  assert.match(collabJs, /textPreviewElement/);
  assert.match(collabJs, /pdfPreviewElement/);
  assert.match(collabJs, /!isImageAttachment\(file\.media\)/);
});
