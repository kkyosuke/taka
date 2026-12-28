import assert from "node:assert/strict";
import { accessSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { catalog, createCatalog, landscapeFor, landscapes, akane, hayate, nagi, type Companion } from "../../src/ui/companions.ts";

test("相棒の個性を組み替えた3体目も登録・選択・循環できる", () => {
  const visitor: Companion = {
    ...nagi, id: "visitor", name: "テスト", greeting: "こんにちは！",
    orb: hayate.orb, celebrate: hayate.celebrate,
  };
  const list = createCatalog([hayate, nagi, visitor], visitor.id);
  assert.equal(list.step(nagi.id, 1), visitor);
  assert.equal(list.step(visitor.id, 1), hayate);
  assert.equal(list.step(hayate.id, -1), visitor);
  assert.equal(list.resolve("retired"), visitor);
  assert.equal(list.resolve().takeoff, nagi.takeoff);
  assert.equal(list.resolve().celebrate, hayate.celebrate);
  assert.equal(createCatalog([nagi], nagi.id).step("retired", -1), nagi);
});

test("不正なID・重複・未登録の既定値はビルド前に検出する", () => {
  assert.throws(() => createCatalog([{ ...hayate, id: 'a"]' }], 'a"]'));
  assert.throws(() => createCatalog([hayate, hayate], hayate.id));
  assert.throws(() => createCatalog([nagi], hayate.id));
  assert.throws(() => createCatalog([], ""));
});

test("登録された相棒の画像が揃い、飛び出しが狭い画面でも画面内に収まる", () => {
  for (const { front, profile, orb, takeoff } of catalog.options) {
    for (const file of [front, profile]) accessSync("../assets" + file);
    for (const file of [orb.horizon, orb.highlights]) accessSync("public" + file);
    assert.ok(takeoff.duration > 0 && Number.isFinite(takeoff.duration));
    for (const width of [320, 390, 800]) assert.ok(Math.abs(takeoff.bend(width)) < width / 2 - 27);
  }
});

test("挨拶と質問のアニメーション名は重複せず、飛行中の羽ばたきは動きの設定に従う", () => {
  const names = new Set<string>();
  for (const file of ["todo-greeting", "todo-flight", "hayate"]) {
    const css = readFileSync(`public/live/${file}.css`, "utf8");
    for (const [, name] of css.matchAll(/@keyframes\s+([\w-]+)/g)) {
      assert.ok(!names.has(name), `${file}.css redefines ${name}`);
      names.add(name);
    }
  }
  for (const { profile } of catalog.options) {
    const svg = readFileSync("../assets" + profile, "utf8");
    assert.match(svg, /<g class="wing">/);
    assert.match(svg, /@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{\s*\.wing\s*\{[^}]*animation:/);
  }
});

test("本番カタログでアカネがナギの次に選べ、既定値はハヤテのまま", () => {
  assert.deepEqual(catalog.options.map(({ id }) => id), ["hayate", "nagi", "akane"]);
  assert.equal(catalog.step(nagi.id, 1), akane);
  assert.equal(catalog.step(akane.id, 1), hayate);
  assert.equal(catalog.step(hayate.id, -1), akane);
  assert.equal(catalog.resolve("akane"), akane);
  assert.equal(catalog.resolve(), hayate);
});

test("背景を固定すると相棒を替えても維持し、未設定や未知の背景は相棒に合わせる", () => {
  for (const { image } of landscapes) accessSync("public" + image);
  for (const [companion, expected] of [[hayate, "meadow"], [nagi, "shore"], [akane, "flowers"]] as const) {
    for (const value of [undefined, "auto", "retired", "__proto__"])
      assert.equal(landscapeFor(companion, value).id, expected);
    assert.equal(landscapeFor(companion, "shore").image, "/live/settings-coast.svg");
    assert.equal(landscapeFor(companion, "flowers").image, "/live/settings-flower-field.svg");
    assert.equal(landscapeFor(companion, "meadow").image, "/live/settings-hills.svg");
  }
});

test("相棒ごとに固有の Gemini Live 音声プリセットと試聴パラメータを持ち、不正な音声定義を拒否する", () => {
  assert.equal(hayate.voice.preset, "Puck");
  assert.equal(nagi.voice.preset, "Achernar");
  assert.equal(akane.voice.preset, "Zephyr");
  assert.equal(catalog.resolve("retired").voice.preset, "Puck");
  assert.match(nagi.voice.style, /柔らかい女性の声/);
  assert.match(akane.voice.style, /親しみやすい女性の声/);
  assert.deepEqual(catalog.options.map(({voice}) => [voice.previewPitch, voice.previewRate]),
    [[1.06, 1.06], [1.1, 0.94], [1.22, 1.04]]);
  const presets = new Set(catalog.options.map((c) => c.voice.preset));
  assert.equal(presets.size, catalog.options.length);
  assert.throws(() =>
    createCatalog([{ ...hayate, voice: { ...hayate.voice, preset: "bad voice!" } }], hayate.id),
  );
  assert.throws(() =>
    createCatalog([{ ...hayate, voice: { ...hayate.voice, previewPitch: 3.0 } }], hayate.id),
  );
  assert.throws(() =>
    createCatalog([{ ...hayate, voice: { ...hayate.voice, label: "  " } }], hayate.id),
  );
});

