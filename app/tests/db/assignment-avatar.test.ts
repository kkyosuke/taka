import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("担当を選ぶモーダルと共通選択欄は同じ所有者アイコン付与処理でプロフィール写真を表示する", () => {
  const model = readFileSync("public/live/model.js", "utf8");
  const choice = readFileSync("public/live/project-choice.js", "utf8");
  const css = readFileSync("public/live/board.css", "utf8");

  assert.match(model, /function attachOwnerProfileIcon\(/);
  assert.match(model, /if \(id === "__owner__"\) attachOwnerProfileIcon\(badge\.firstElementChild\);/);
  assert.match(model, /attachOwnerProfileIcon,/);
  assert.match(choice, /if \(project\.id === "__owner__"\) liveBoard\.attachOwnerProfileIcon\?\.\(target\.firstElementChild\);/);

  assert.match(
    css,
    /\.assignment-avatar \.agent\s*\{[^}]*position:\s*relative;[^}]*border-radius:\s*50%;/s,
  );
  assert.match(
    css,
    /\.assignment-avatar \.agent > img\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;[^}]*object-fit:\s*cover;/s,
  );
});

test("attachOwnerProfileIcon はヘッダー写真があれば複製し、読み込み失敗時は除去して文字アイコンへ戻す", () => {
  const model = readFileSync("public/live/model.js", "utf8");
  const match = model.match(/function attachOwnerProfileIcon\(target\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(match, "attachOwnerProfileIcon definition must exist");

  let photo: { cloneNode: () => FakeImg } | null = null;
  type FakeImg = {
    src: string;
    alt: string;
    removed: boolean;
    listeners: Record<string, (() => void)[]>;
    addEventListener: (event: string, fn: () => void) => void;
    remove: () => void;
  };
  const makePhoto = (src: string) => ({
    cloneNode(): FakeImg {
      const node: FakeImg = {
        src,
        alt: "orig",
        removed: false,
        listeners: {},
        addEventListener(event, fn) {
          (this.listeners[event] ??= []).push(fn);
        },
        remove() {
          this.removed = true;
        },
      };
      return node;
    },
  });

  const fn = new Function(
    "document",
    `${match[0]}\nreturn attachOwnerProfileIcon;`,
  )({
    querySelector: (selector: string) =>
      selector === "#profile .initials img" ? photo : null,
  }) as (target: { children: FakeImg[]; append: (node: FakeImg) => void } | null) => void;

  // No photo -> target stays empty
  const noPhotoTarget = { children: [] as FakeImg[], append(n: FakeImg) { this.children.push(n); } };
  fn(noPhotoTarget);
  assert.equal(noPhotoTarget.children.length, 0);

  // Photo present -> cloned with empty alt, appended, removed on error
  photo = makePhoto("/api/account/profile-icon?v=test-rev");
  const withPhotoTarget = { children: [] as FakeImg[], append(n: FakeImg) { this.children.push(n); } };
  fn(withPhotoTarget);
  assert.equal(withPhotoTarget.children.length, 1);
  const appended = withPhotoTarget.children[0];
  assert.equal(appended.src, "/api/account/profile-icon?v=test-rev");
  assert.equal(appended.alt, "");
  assert.equal(appended.removed, false);
  for (const listener of appended.listeners.error ?? []) listener();
  assert.equal(appended.removed, true);

  // Null target -> safely ignored
  fn(null);
});
