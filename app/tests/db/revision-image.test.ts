import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { encode } from "@jimp/jpeg-js";
import { PNG } from "pngjs";
import { migrateDomain } from "../../scripts/domain.ts";
import { deleteAttachment, readAttachment, saveAttachment, shareAttachment, submitArtifact } from "../../src/server/attachments/service.ts";
import type { AttachmentBucket } from "../../src/server/attachments/storage.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";
import { detail, recordEvent, writeTask } from "../../src/server/tasks/service.ts";
import { taskErrorStatus } from "../../src/server/tasks/validation.ts";

const marks = { width: 32, height: 20, circles: [{ x: 0, y: 0, radius: 2 }, { x: 31, y: 19, radius: 5 }] };
const picture = new PNG({ width: marks.width, height: marks.height });
picture.data.fill(245);
const png = PNG.sync.write(picture);

async function setup(t: TestContext, jpeg = false) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('u','u@example.test')");
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const objects = new Map<string, Uint8Array>();
  const bucket: AttachmentBucket = {
    async put(key, bytes) { objects.set(key, bytes); },
    async get(key) {
      const bytes = objects.get(key);
      return bytes ? { arrayBuffer: async () => new Uint8Array(bytes).buffer } : null;
    },
    async delete(key) { objects.delete(key); },
  };
  const owner = await resolveActor(db, null, async () => "u");
  async function register(name: string) {
    const agent = await manage(db, owner, ["agents"], "POST", { name });
    assert.ok("id" in agent);
    return { boardId: owner.boardId, agentId: agent.id };
  }
  const ai = await register("担当");
  async function start(title: string) {
    const { id } = await writeTask(db, ai, { title });
    await recordEvent(db, ai, id, "claim", { assignedOnly: false });
    return id;
  }
  const id = await start("提出画像を確認");
  const data = jpeg ? Buffer.from(encode(picture, 85).data) : png;
  const file = await submitArtifact(db, ai, id, 1, jpeg ? "画面.jpg" : "画面.png", data.toString("base64"), bucket);
  const html = await submitArtifact(db, ai, id, 1, "報告.html", "YQ==", bucket);
  const question = await recordEvent(db, ai, id, "questions", { version: 1, message: "確認お願いします" });
  const image = { attachmentId: file.id, marks };
  const reply = (changes = {}, storage = bucket) => recordEvent(db, owner, id, "replies", {
    version: 2, questionId: question.latestEventId, message: "余白を調整", reviewDecision: "request_changes",
    revisionImage: image, ...changes,
  }, storage);
  const share = (shared: boolean) => shareAttachment(db, owner, id, file.id, shared);
  return { sqlite, db, owner, ai, register, start, id, bucket, file, html, reply, image, share };
}

for (const jpeg of [false, true]) test((jpeg ? "JPEG" : "PNG") + " の修正依頼は提出した版を保持し、現在の閲覧権限に従う", async t => {
  const { db, owner, ai, register, id, bucket, file, reply, image, share } = await setup(t, jpeg);
  const other = await register("別のAI");
  const original = await readAttachment(db, owner, id, file.id, bucket);
  const sent = await reply();
  assert.equal(sent.events.at(-1)?.body, "余白を調整");
  const expected = { ...image, name: file.name, submittedAt: file.submittedAt };
  const history = async (actor: typeof owner) => (await detail(db, actor, id)).events.find(e => e.kind === "reply")?.revisionImage;
  assert.deepEqual(await history(ai), expected);
  assert.equal(await history(other), undefined);
  await assert.rejects(reply(), { status: 409 });
  await recordEvent(db, ai, id, "resume", { version: 3, message: "直します" });
  await submitArtifact(db, ai, id, 4, file.name, Buffer.from(original.bytes).toString("base64"), bucket);
  assert.deepEqual(await history(ai), expected);
  assert.deepEqual(await readAttachment(db, owner, id, file.id, bucket), original);
  await share(false);
  assert.equal(await history(ai), undefined);
  assert.deepEqual(await history(owner), expected);
  await share(true);
  assert.deepEqual(await history(ai), expected);
  await deleteAttachment(db, owner, id, file.id, bucket);
  assert.equal(await history(owner), undefined);
  assert.equal((await detail(db, owner, id)).events[2].body, "余白を調整");
});

test("承認・通常返信・範囲外・別タスク・HTML・人の添付・非共有は丸印を送れない", async t => {
  const { db, owner, ai, start, id, bucket, html, reply, image, share } = await setup(t);
  for (const reviewDecision of [undefined, "approve"]) await assert.rejects(reply({ reviewDecision }), { status: 400 });
  for (const change of [{ width: 33 }, { height: 21 }, { circles: [] }, { circles: Array(21).fill(marks.circles[0]) },
    { circles: [{ x: 32, y: 10, radius: 2 }] }, { circles: [{ x: 20, y: 0, radius: 0 }] }]) {
    await assert.rejects(reply({ revisionImage: { ...image, marks: { ...marks, ...change } } }), { status: 400 });
  }
  const other = await submitArtifact(db, ai, await start("別件"), 1, "別.png", png.toString("base64"), bucket);
  const upload = await saveAttachment(db, owner, id, new Request("https://example.test", {
    method: "POST", body: new Uint8Array(png),
    headers: { "x-attachment-name": "owner.png", "content-type": "image/png", "x-attachment-share": "assigned" },
  }), bucket);
  for (const file of [other, html, upload]) await assert.rejects(reply({ revisionImage: { attachmentId: file.id, marks } }), { status: 409 });
  await share(false);
  await assert.rejects(reply(), { status: 409 });
  assert.equal((await detail(db, owner, id)).version, 2);
  assert.equal((await reply({ revisionImage: undefined })).events.at(-1)?.revisionImage, undefined);
});

test("ストレージ読み出し中の共有解除では返信ごとロールバックし、再試行できる", async t => {
  const { db, owner, id, bucket, reply, share } = await setup(t);
  await assert.rejects(reply({}, { ...bucket, async get(key) {
    await share(false);
    return bucket.get(key);
  } }), e => taskErrorStatus(e) === 409);
  assert.equal((await detail(db, owner, id)).version, 2);
  await share(true);
  assert.equal((await reply()).version, 3);
});

test("ペンだけでも修正を依頼でき、線の数・合計点数・座標を検証する", async t => {
  const { db, ai, id, reply, image, share } = await setup(t);
  const send = (strokes: unknown) => reply({ revisionImage: { ...image, marks: { ...marks, circles: [], strokes } } });
  const dot = [[31, 19]];
  for (const invalid of [null, {}, [], [[]], [[1]], [[[1]]], [[[1, 2, 3]]], [[[0, -1]]], [[[1.5, 2]]],
    [[[32, 0]]], [[[0, 20]]], Array(65).fill(dot), [dot, Array(2048).fill([0, 1])]]) {
    await assert.rejects(send(invalid), { status: 400 });
  }
  const strokes = Array(64).fill(Array(32).fill([31, 19]));
  await send(strokes);
  const read = async () => (await detail(db, ai, id)).events.at(-1)?.revisionImage;
  assert.deepEqual((await read())?.marks, { ...marks, circles: [], strokes });
  await share(false);
  assert.equal(await read(), undefined);
});

test("丸印のみの既存データを再移行しても保持し、空の書き込みを DB で拒否する", async t => {
  const { sqlite, db, ai, id, reply } = await setup(t);
  await reply();
  sqlite.exec("DELETE FROM taka_migration WHERE name='0049_revision_pen'");
  migrateDomain(sqlite);
  assert.deepEqual((await detail(db, ai, id)).events.at(-1)?.revisionImage?.marks, marks);
  for (const invalid of [{}, { circles: [], strokes: [] }, { circles: [], strokes: Array(65).fill([[0, 0]]) }]) {
    assert.throws(() => sqlite.prepare("UPDATE revision_image SET marks=?").run(JSON.stringify(invalid)), /revision_image_marks/);
  }
});
