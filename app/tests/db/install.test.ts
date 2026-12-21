import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PNG } from "pngjs";
import { installMode } from "../../public/live/install.js";
import { launchImages } from "../../scripts/launch-images.mjs";
import { catalog } from "../../src/ui/companions.ts";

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

// Check the artwork independently of the catalog, including a second point
// at the visor so a smaller launch pose cannot masquerade as the 88pt bird.
for (const [id, color, crown, visor] of [
  ["hayate", "#f5f8fd", 0xffca07ff, 0x0645baff],
  ["nagi", "#e7faf4", 0xfcf8efff, 0x12264dff],
  ["akane", "#fff0f5", 0xffda91ff, 0x182853ff],
] as const) {
  test(`${id} のアイコン・起動画像は同じ正面絵と背景を使い、アプリIDと起動先を保つ`, async t => {
    const out = mkdtempSync(join(tmpdir(), "taka-launch-"));
    t.after(() => rmSync(out, { recursive: true, force: true }));
    mkdirSync(join(out, "brand"));
    const entry = catalog.resolve(id);
    const links = await launchImages({ ...entry, svg: readFileSync("../assets" + entry.front) }, out);
    const path = id === "hayate" ? "/taka.webmanifest" : `/brand/taka-${id}.webmanifest`;
    const manifest = JSON.parse(readFileSync((id === "hayate" ? "public" : out) + path, "utf8"));
    const rgba = parseInt(color.slice(1) + "ff", 16);
    assert.equal(manifest.id, "/");
    assert.equal(manifest.background_color, color);
    assert.deepEqual(manifest.related_applications, [{ platform: "webapp", url: path }]);
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, "/?launch=home");
    assert.equal(manifest.scope, "/");
    assert.deepEqual(
      manifest.icons.map((icon: { sizes: string }) => icon.sizes),
      ["192x192", "512x512"],
    );
    for (const icon of manifest.icons) {
      const png = readFileSync(out + icon.src);
      assert.equal(icon.src, `/brand/${id}-${icon.sizes.split("x")[0]}.png`);
      assert.equal(icon.type, "image/png");
      assert.equal(png.readUInt32BE(0), 0x89504e47);
      assert.equal(icon.sizes, `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`);
      const { data, width, height } = PNG.sync.read(png);
      assert.equal(data.readUInt32BE(4 * (Math.floor(height * .15) * width + width / 2)), crown);
    }
    const apple = PNG.sync.read(readFileSync(`${out}/brand/${id}-180.png`));
    assert.deepEqual([apple.width, apple.height], [180, 180]);
    assert.equal(apple.data.readUInt32BE(0), rgba);
    assert.equal(apple.data.readUInt32BE(4 * (36 * 180 + 90)), crown);
    const prefix = id === "hayate" ? "" : id + "-";
    assert.equal(links.split("\n").length, 26);
    for (const [width, height] of [[1170, 2532], [2532, 1170]]) {
      const src = `/brand/${prefix}launch-${width}x${height}.png`;
      assert.ok(links.includes(`href="${src}"`));
      const image = PNG.sync.read(readFileSync(out + src));
      assert.deepEqual([image.width, image.height], [width, height]);
      const center = (offset: number) => image.data.readUInt32BE(4 * ((height / 2 + offset) * width + width / 2));
      assert.equal(center(-92), crown);
      assert.equal(center(-26), visor);
      assert.equal(center(180), rgba);
    }
  });
}
