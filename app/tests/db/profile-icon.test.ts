import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { encode } from "@jimp/jpeg-js";
import { localDatabase } from "../../src/server/db/local.ts";
import type { AppDatabase } from "../../src/server/db/index.ts";
import { getProfileIcon, getProfileIconRevision, removeProfileIcon, saveProfileIcon } from "../../src/server/profile-icon.ts";

test("プロフィール画像は所有者単位で置換・解除され、不正形式や大きさは保存されない", async () => {
  using sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON; CREATE TABLE user(id TEXT PRIMARY KEY); INSERT INTO user VALUES('owner'),('other');");
  sql.exec(readFileSync(new URL("../../drizzle/0040_profile_icon.sql", import.meta.url), "utf8"));
  const db = localDatabase(sql) as unknown as AppDatabase;
  const image = (size: number, color: number) =>
    new Uint8Array(encode({ data: Buffer.alloc(size * size * 4, color), width: size, height: size }, 85).data);
  const body = (bytes: Uint8Array<ArrayBuffer>) => new Request("http://local.test/", { method: "POST", body: bytes });

  assert.equal(await getProfileIconRevision(db, "owner"), null);
  const first = await saveProfileIcon(db, "owner", body(image(128, 170)));
  assert.equal(await getProfileIconRevision(db, "owner"), first);
  assert.ok((await getProfileIcon(db, "owner", first))?.length);
  assert.equal(await getProfileIcon(db, "other", first), null);
  await assert.rejects(saveProfileIcon(db, "owner", body(new Uint8Array([0xff, 0xd8, 0xff]))), { status: 415 });
  await assert.rejects(saveProfileIcon(db, "owner", body(image(64, 170))), { status: 415 });
  await assert.rejects(saveProfileIcon(db, "owner", body(new Uint8Array(49000 + 200))), { status: 413 });
  assert.equal(await getProfileIconRevision(db, "owner"), first);

  const second = await saveProfileIcon(db, "owner", body(image(128, 80)));
  assert.notEqual(first, second);
  assert.equal(await getProfileIcon(db, "owner", first), null);
  assert.ok((await getProfileIcon(db, "owner", second))?.length);
  await removeProfileIcon(db, "other");
  assert.equal(await getProfileIconRevision(db, "owner"), second);
  await removeProfileIcon(db, "owner");
  assert.equal(await getProfileIconRevision(db, "owner"), null);
  await saveProfileIcon(db, "owner", body(image(128, 80)));
  sql.exec("DELETE FROM user WHERE id='owner'");
  assert.equal(await getProfileIconRevision(db, "owner"), null);
});
