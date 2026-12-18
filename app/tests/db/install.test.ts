import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { installMode } from "../../public/live/install.js";

test("手動追加できるブラウザではメニューに合わせて案内し、利用できる場合だけ追加確認を優先する", () => {
  for (const [ua, mode] of [
    ["iPhone Version/18.0 Mobile/15 Safari/604.1", "safari"],
    ["Android Chrome/140 Mobile Safari/537.36", "chrome"],
    ["Android Mobile Firefox/139", "firefox"],
    ["Android SamsungBrowser/24 Chrome/135 Mobile Safari/537.36", "samsung"],
  ]) {
    assert.equal(installMode(ua, false), mode);
    assert.equal(installMode(ua, true), "prompt");
  }
  assert.equal(installMode("Android Mobile Other", false), null);
  assert.equal(installMode("Android Mobile Other", true), "prompt");
});

test("PC、アプリ内ブラウザ、手順が未確認の環境には案内しない", () => {
  for (const ua of [
    "Windows Chrome/135",
    "iPhone Mobile/15",
    "iPhone CriOS/135 Mobile/15 Safari/604.1",
    "Android; wv) Mobile Chrome/135 Mobile Safari/537.36",
    "Android Chrome/135 Mobile Safari/537.36 Instagram",
    "Android Mobile EdgA/136",
    "Android Version/4.0 Chrome/135 Mobile Safari/537.36",
  ]) {
    assert.equal(installMode(ua, false), null, ua);
  }
  assert.equal(installMode("Windows Chrome/135", true), null);
});

test("ホーム画面の起動先とアイコンの実サイズがマニフェストに一致する", () => {
  const manifest = JSON.parse(readFileSync("public/taka.webmanifest", "utf8"));
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/?launch=home");
  assert.equal(manifest.scope, "/");
  assert.deepEqual(
    manifest.icons.map((icon: { sizes: string }) => icon.sizes),
    ["192x192", "512x512"],
  );
  for (const icon of manifest.icons) {
    const png = readFileSync("../assets" + icon.src);
    assert.equal(icon.type, "image/png");
    assert.equal(png.readUInt32BE(0), 0x89504e47);
    assert.equal(icon.sizes, `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`);
  }
});
