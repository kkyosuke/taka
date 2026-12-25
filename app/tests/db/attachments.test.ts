import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localAttachments } from "../../src/server/attachments/local.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { encode } from "@jimp/jpeg-js";
import { PNG } from "pngjs";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { resolveActor } from "../../src/server/tasks/identity.ts";
import { saveRequest } from "../../src/server/tasks/service.ts";
import { MAX_ATTACHMENT_BYTES, prepareAttachment, readAttachmentBody } from "../../src/server/attachments/content.ts";
import { deleteAttachment, listAttachments, readAttachment, saveAttachment, shareAttachment } from "../../src/server/attachments/service.ts";
import { resolveBoardPlan } from "../../src/server/plans/policy.ts";

function htmlRequest(text: string) {
  return new Request("https://taka.example.test", {
    method: "POST",
    headers: { "x-attachment-name": "report.html", "content-type": "text/html" },
    body: text,
  });
}

test("静的 HTML のテキスト・表は保持し、能動的内容と外部リソースは出力しない", () => {
  const result = prepareAttachment(Buffer.from(
    '<meta http-equiv="refresh" content="1"><h1>報告 &amp; 概要</h1><script>nonstatic</script><table><tr><td>5</td></tr></table>' +
    '<a href="https://example.test">リンクの文字</a><p onclick="nonstatic()">本文</p>' +
    '<img src="https://example.test/image"><svg><text>foreign</text></svg><form><input></form><style>custom-css</style>',
  ), "text/html").toString();
  assert.match(result, /<h1>報告 &amp; 概要<\/h1>/);
  assert.match(result, /<td>5<\/td>/);
  assert.match(result, /リンクの文字<p>本文<\/p>/);
  assert.doesNotMatch(result, /nonstatic|https:\/\/|foreign|custom-css|<script|<form|<svg|http-equiv|<img/);
  assert.throws(() => prepareAttachment(Buffer.from([255]), "text/html"), { status: 415 });
});

test("PNG/JPEG を復号して再エンコードし、偽装・破損・巨大な画像を拒否する", () => {
  const png = new PNG({ width: 1, height: 1 });
  png.data.fill(255);
  const pngBytes = PNG.sync.write(png);
  const jpeg = Buffer.from(encode({ width: 1, height: 1, data: png.data }, 80).data);
  assert.equal(PNG.sync.read(prepareAttachment(pngBytes, "image/png")).width, 1);
  assert.throws(() => prepareAttachment(Buffer.concat([pngBytes, Buffer.from("extra")]), "image/png"), { status: 415 });
  assert.equal(prepareAttachment(jpeg, "image/jpeg")[0], 255);
  const oversized = Buffer.from(pngBytes);
  oversized.writeUInt32BE(2049, 16);
  for (const bytes of [oversized, pngBytes.subarray(0, 34), Buffer.from("<svg/>"), jpeg])
    assert.throws(() => prepareAttachment(bytes, "image/png"), { status: 415 });
  assert.throws(() => prepareAttachment(jpeg.subarray(0, 20), "image/jpeg"), { status: 415 });
});

test("Content-Length に頼らず実際のアップロードサイズを制限する", async () => {
  await assert.rejects(readAttachmentBody(new Request("https://test.invalid", {
    method: "POST",
    body: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1),
  })), { status: 413 });
});

test("別ボードの添付を参照・保存・削除できず、上限は追加だけに適用する", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('u','u@example.test'), ('v','v@example.test')");
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");
  const task = await saveRequest(db, owner, { title: "Synthetic attachment", requestId: crypto.randomUUID() });
  const taskId = task.id;
  const report = "<h1>報告</h1>";
  const size = prepareAttachment(Buffer.from(report), "text/html").length;
  const root = mkdtempSync(join(tmpdir(), "taka-files-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bucket = localAttachments(root);
  const plan = resolveBoardPlan("free", { attachmentStorageLimitBytes: size });
  const attempts = await Promise.allSettled([
    saveAttachment(db, owner, taskId, htmlRequest(report), bucket, plan),
    saveAttachment(db, owner, taskId, htmlRequest(report), bucket, plan),
  ]);
  const done = attempts.find((x) => x.status === "fulfilled");
  assert.ok(done && done.status === "fulfilled");
  assert.equal(attempts.filter((x) => x.status === "fulfilled").length, 1);
  const stored = done.value;
  assert.equal(stored.size, size);
  const { attachments } = await listAttachments(db, owner, taskId, null);
  assert.deepEqual(attachments, [stored]);
  assert.match(Buffer.from((await readAttachment(db, owner, taskId, stored.id, bucket)).bytes).toString(), /<h1>報告<\/h1>/);
  await assert.rejects(listAttachments(db, other, taskId, null), { status: 404 });
  await assert.rejects(saveAttachment(db, other, taskId, htmlRequest(report), bucket), { status: 404 });
  await assert.rejects(readAttachment(db, other, taskId, stored.id, bucket), { status: 404 });
  await assert.rejects(deleteAttachment(db, other, taskId, stored.id, bucket), { status: 404 });
  await deleteAttachment(db, owner, taskId, stored.id, bucket);
  await assert.rejects(readAttachment(db, owner, taskId, stored.id, bucket), { status: 404 });
  await saveAttachment(db, owner, taskId, htmlRequest(report), bucket, plan);
});

test("スクショの座標は左上を含み右端以降と半径0を拒否する", async () => {
  const { imageMarks } = await import("../../src/server/attachments/service.ts");
  const marks = (x:number, radius=2) => imageMarks(JSON.stringify({width:20,height:30,circles:[{x,y:0,radius}]}));
  assert.equal(marks(0)?.circles[0].x,0);
  assert.throws(()=>marks(20),{status:400});
  assert.throws(()=>marks(1,0),{status:400});
  assert.throws(()=>imageMarks("null"),{status:400});
});


test("ハヤテの添付は同じ入力の再試行だけを重複なく保存し、既定では共有しない", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('u','u@example.test'),('v','v@example.test')");
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");
  const task = await saveRequest(db, owner, { title:"Synthetic", requestId:crypto.randomUUID() });
  const retryId = crypto.randomUUID();
  const png = new PNG({ width:1, height:1 });
  png.data.fill(255);
  const bytes = PNG.sync.write(png);
  const request = (name = "test.png", content = bytes, id = retryId) => new Request("https://taka.example.test", {
    method:"POST",
    headers: { "x-attachment-retry-id":id, "x-attachment-name":name, "content-type":"image/png" },
    body:new Uint8Array(content),
  });
  const root = mkdtempSync(join(tmpdir(), "taka-files-"));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const bucket = localAttachments(root);
  const [first, replay] = await Promise.all([
    saveAttachment(db, owner, task.id, request(), bucket),
    saveAttachment(db, owner, task.id, request(), bucket),
  ]);
  assert.equal(first.id, retryId);
  assert.deepEqual(replay, first);
  assert.equal(first.shared, false);
  const existing = request();
  existing.headers.set("X-Attachment-Share", "assigned");
  assert.equal((await saveAttachment(db, owner, task.id, existing, bucket)).shared, false);
  assert.deepEqual((await listAttachments(db, owner, task.id, null)).attachments, [first]);
  const sharedId = crypto.randomUUID();
  const sharedRequest = () => {
    const upload = request("share.png", bytes, sharedId);
    upload.headers.set("X-Attachment-Share", "assigned");
    return upload;
  };
  assert.equal((await saveAttachment(db, owner, task.id, sharedRequest(), bucket)).shared, true);
  await shareAttachment(db, owner, task.id, sharedId, false);
  assert.equal((await saveAttachment(db, owner, task.id, sharedRequest(), bucket)).shared, false);
  const invalid = request();
  invalid.headers.set("X-Attachment-Share", "public");
  await assert.rejects(saveAttachment(db, owner, task.id, invalid, bucket), {status:400});
  await assert.rejects(saveAttachment(db, owner, task.id, request("changed.png"), bucket), { status:409 });
  png.data.fill(0);
  await assert.rejects(saveAttachment(db, owner, task.id, request("test.png", PNG.sync.write(png)), bucket), { status:409 });
  await assert.rejects(saveAttachment(db, other, task.id, request(), bucket), { status:404 });
});

test("新方式を有効化しても旧添付を変更せず、削除後の再送と共有切替を拒否する", async t => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('u','u@example.test'),('v','v@example.test')");
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");
  const { id } = await saveRequest(db, owner, {title:"合成資料", requestId:crypto.randomUUID()});
  const root = mkdtempSync(join(tmpdir(), "taka-policy-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const bucket = localAttachments(root);
  const png = new PNG({width:1,height:1});
  png.data.fill(128);
  const upload = (key: string, policy = true, share = true) => new Request("https://example.test", {
    method:"POST", body:new Uint8Array(PNG.sync.write(png)),
    headers: {"content-type":"image/png", "x-attachment-name":"demo.png", "x-attachment-retry-id":key,
      ...(share ? {"x-attachment-share":"assigned"} : {}),
      ...(policy ? {"x-attachment-policy":"delete-only-v1"} : {})},
  });
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = {...env, NODE_ENV:"test", TAKA_PREVIEW_ATTACHMENT_POLICY:"0"};
  const old = await saveAttachment(db,owner,id,upload(crypto.randomUUID(),false,false),bucket);
  const revoked = await saveAttachment(db,owner,id,upload(crypto.randomUUID(),false),bucket);
  await shareAttachment(db,owner,id,revoked.id,false);
  const shared = await saveAttachment(db,owner,id,upload(crypto.randomUUID(),false),bucket);
  process.env.TAKA_PREVIEW_ATTACHMENT_POLICY = "1";
  for (const original of [old,revoked]) {
    const replay = await saveAttachment(db,owner,id,upload(original.id),bucket);
    assert.equal(replay.deleteOnly,false);
    assert.equal(replay.shared,false);
  }
  assert.equal((await shareAttachment(db,owner,id,shared.id,false)).shared,false);
  const key = crypto.randomUUID();
  await assert.rejects(saveAttachment(db,owner,id,upload(key,false),bucket),{status:409});
  await assert.rejects(saveAttachment(db,owner,id,upload(key,true,false),bucket),{status:409});
  const saved = await saveAttachment(db,owner,id,upload(key),bucket);
  assert.equal(saved.shared,true);
  assert.equal(saved.deleteOnly,true);
  await assert.rejects(readAttachment(db,other,id,key,bucket),{status:404});
  await assert.rejects(deleteAttachment(db,other,id,key,bucket),{status:404});
  process.env = {...process.env, NODE_ENV:"production"};
  await assert.rejects(saveAttachment(db,owner,id,upload(crypto.randomUUID()),bucket),{status:409});
  assert.deepEqual(await saveAttachment(db,owner,id,upload(key),bucket),saved);
  await assert.rejects(shareAttachment(db,owner,id,key,false),{status:404});
  await deleteAttachment(db,owner,id,key,{...bucket, async delete(){ throw Error("storage delayed"); }});
  await assert.rejects(readAttachment(db,owner,id,key,bucket),{status:404});
  await assert.rejects(saveAttachment(db,owner,id,upload(key,false),bucket),{status:409});
  assert.equal((await listAttachments(db,owner,id,null)).attachments.length,3);
});

test("saveAttachment は不正なヘッダー・ポリシー不一致を本文読み取り前に拒否し、submitArtifact は直接保存できる", async (t) => {
  const { submitArtifact } = await import("../../src/server/attachments/service.ts");
  const { recordEvent } = await import("../../src/server/tasks/service.ts");
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('u','u@example.test')");
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const owner = await resolveActor(db, null, async () => "u");
  sqlite.prepare("INSERT INTO agent(id,board_id,name,created_at) VALUES('a1',?,'AI',0)").run(owner.boardId);
  const ai = { boardId: owner.boardId, agentId: "a1" };
  const task = await saveRequest(db, owner, { title: "早期検証タスク", requestId: crypto.randomUUID() });
  const root = mkdtempSync(join(tmpdir(), "taka-early-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bucket = localAttachments(root);

  const trackedRequest = (headers: Record<string, string>) => {
    let bodyRead = false;
    const body = new ReadableStream(
      {
        pull(controller) {
          bodyRead = true;
          controller.enqueue(new TextEncoder().encode("<h1>unused</h1>"));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const req = new Request("https://taka.example.test", {
      method: "POST",
      headers,
      body,
      duplex: "half",
    } as RequestInit);
    return { req, wasRead: () => bodyRead };
  };

  const prevEnv = process.env;
  t.after(() => { process.env = prevEnv; });
  process.env = { ...prevEnv, NODE_ENV: "test", TAKA_PREVIEW_ATTACHMENT_POLICY: "1" };

  // 1. Policy mismatch without retryId rejects 409 before touching body.
  const badPolicy = trackedRequest({
    "x-attachment-name": "report.html",
    "content-type": "text/html",
  });
  await assert.rejects(saveAttachment(db, owner, task.id, badPolicy.req, bucket), { status: 409 });
  assert.equal(badPolicy.wasRead(), false);

  // 2. Invalid X-Attachment-Share rejects 400 before touching body.
  const badShare = trackedRequest({
    "x-attachment-name": "report.html",
    "content-type": "text/html",
    "X-Attachment-Share": "public",
    "X-Attachment-Policy": "delete-only-v1",
  });
  await assert.rejects(saveAttachment(db, owner, task.id, badShare.req, bucket), { status: 400 });
  assert.equal(badShare.wasRead(), false);

  // 3. Invalid X-Image-Marks rejects 400 before touching body.
  const badMarks = trackedRequest({
    "x-attachment-name": "photo.jpg",
    "content-type": "image/jpeg",
    "X-Image-Marks": "{broken",
    "X-Attachment-Share": "assigned",
    "X-Attachment-Policy": "delete-only-v1",
  });
  await assert.rejects(saveAttachment(db, owner, task.id, badMarks.req, bucket), { status: 400 });
  assert.equal(badMarks.wasRead(), false);

  // 4. submitArtifact saves valid base64 artifact directly without constructing a Request.
  await recordEvent(db, ai, task.id, "claim", { assignedOnly: false });
  const htmlB64 = Buffer.from("<h1>成果物</h1>").toString("base64");
  const artifact = await submitArtifact(db, ai, task.id, 1, "summary.html", htmlB64, bucket);
  assert.equal(artifact.name, "summary.html");
  assert.equal(artifact.shared, true);
  assert.equal(artifact.submittedBy, "a1");
  await assert.rejects(submitArtifact(db, ai, task.id, 99, "summary.html", htmlB64, bucket), { status: 404 });
});
