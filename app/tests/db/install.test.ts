import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PNG } from "pngjs";
import { installMode } from "../../public/live/install.js";
import { launchImages } from "../../scripts/launch-images.mjs";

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

test("起動先とアプリIDを保ち、AndroidとiPhoneの起動画像は中央のハヤテから始まる", async t => {
  const out = mkdtempSync(join(tmpdir(), "taka-launch-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  mkdirSync(join(out, "brand"));
  const links = await launchImages(readFileSync("../assets/brand/mascot.svg"), out);
  const manifest = JSON.parse(readFileSync("public/taka.webmanifest", "utf8"));
  assert.equal(manifest.id, "/");
  assert.equal(manifest.background_color, "#f5f8fd");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/?launch=home");
  assert.equal(manifest.scope, "/");
  assert.deepEqual(
    manifest.icons.map((icon: { sizes: string }) => icon.sizes),
    ["192x192", "512x512"],
  );
  for (const icon of manifest.icons) {
    const png = readFileSync(out + icon.src);
    assert.equal(icon.type, "image/png");
    assert.equal(png.readUInt32BE(0), 0x89504e47);
    assert.equal(icon.sizes, `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`);
    const { data, width, height } = PNG.sync.read(png);
    assert.equal(data.readUInt32BE(4 * (Math.floor(height * .15) * width + width / 2)), 0xffca07ff);
  }
  for (const [width, height] of [[1170, 2532], [2532, 1170]]) {
    const src = `/brand/launch-${width}x${height}.png`;
    assert.ok(links.includes(`href="${src}"`));
    const image = PNG.sync.read(readFileSync(out + src));
    assert.deepEqual([image.width, image.height], [width, height]);
    const center = (offset: number) => image.data.readUInt32BE(4 * ((height / 2 + offset) * width + width / 2));
    // Check both the yellow crest and the visor, so a smaller icon cannot
    // masquerade as the 88pt launch pose. The caption comes later.
    assert.equal(center(-92), 0xffca07ff);
    assert.equal(center(-26), 0x0645baff);
    assert.equal(center(180), 0xf5f8fdff);
  }
});
