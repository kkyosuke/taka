import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import robots from "../../src/app/robots.ts";
import sitemap from "../../src/app/sitemap.ts";
import {
  disallowedPaths,
  indexablePaths,
  legalPageMetadata,
  noIndexRobots,
  ogImage,
  siteOrigin,
} from "../../src/shared/seo.ts";

test("robots.txt と sitemap.xml は公開ページだけを案内し、非公開・認証経路を除外する", () => {
  const r = robots();
  assert.equal(r.sitemap, "https://taka.kyosuke.dev/sitemap.xml");
  assert.ok(!Array.isArray(r.rules));
  assert.equal(r.rules.userAgent, "*");
  assert.equal(r.rules.allow, "/");
  assert.deepEqual(r.rules.disallow, [
    "/api/",
    "/app",
    "/_admin",
    "/account",
    "/consent",
    "/login",
    "/register",
    "/oauth/",
    "/mcp",
    "/demo",
  ]);

  const entries = sitemap();
  assert.deepEqual(
    entries.map((entry) => entry.url),
    [
      "https://taka.kyosuke.dev/",
      "https://taka.kyosuke.dev/terms",
      "https://taka.kyosuke.dev/privacy",
      "https://taka.kyosuke.dev/tokushoho",
    ],
  );
  assert.equal(entries[0].priority, 1);
  assert.equal(entries[1].priority, 0.4);
  assert.equal(entries[2].priority, 0.4);
  assert.equal(entries[3].priority, 0.4);
  assert.equal(entries[0].changeFrequency, "weekly");
  assert.equal(entries[1].changeFrequency, "monthly");
  assert.equal(entries[3].changeFrequency, "monthly");

  // Indexable paths must never overlap with disallowed paths.
  for (const path of indexablePaths) {
    assert.ok(
      !disallowedPaths.some((prefix) => path !== "/" && path.startsWith(prefix)),
      `Indexable path ${path} collides with disallowedPaths`,
    );
  }
});

test("利用規約・プライバシーポリシー・特定商取引法に基づく表記のメタデータは最新版を公開し、過去版だけ noindex にする", () => {
  const termsLatest = legalPageMetadata("terms", false);
  assert.equal(termsLatest.title, "利用規約 | TAKA");
  assert.equal(termsLatest.alternates.canonical, "/terms");
  assert.equal(termsLatest.openGraph.url, "/terms");
  assert.equal(termsLatest.openGraph.images[0].url, "/ogp.png");
  assert.equal(termsLatest.openGraph.images[0].width, 1200);
  assert.equal(termsLatest.openGraph.images[0].height, 630);
  assert.equal(termsLatest.twitter.card, "summary_large_image");
  assert.equal("robots" in termsLatest, false);

  const termsOld = legalPageMetadata("terms", true);
  assert.equal(termsOld.alternates.canonical, "/terms");
  assert.deepEqual(termsOld.robots, noIndexRobots);

  const privacyLatest = legalPageMetadata("privacy", false);
  assert.equal(privacyLatest.title, "プライバシーポリシー | TAKA");
  assert.equal(privacyLatest.alternates.canonical, "/privacy");
  assert.equal("robots" in privacyLatest, false);

  const privacyOld = legalPageMetadata("privacy", true);
  assert.deepEqual(privacyOld.robots, { index: false, follow: false });

  const tokushoho = legalPageMetadata("tokushoho", false);
  assert.equal(tokushoho.title, "特定商取引法に基づく表記 | TAKA");
  assert.equal(tokushoho.alternates.canonical, "/tokushoho");
  assert.equal(tokushoho.openGraph.url, "/tokushoho");
  assert.equal("robots" in tokushoho, false);
});

test("OGP 画像は 1200x630 の PNG であり、公開トップページ HTML の設定と一致する", () => {
  const png = readFileSync(new URL("../../../assets/brand/ogp.png", import.meta.url));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.readUInt32BE(16), ogImage.width);
  assert.equal(png.readUInt32BE(20), ogImage.height);
  assert.equal(ogImage.width, 1200);
  assert.equal(ogImage.height, 630);

  const html = readFileSync(new URL("../../../docs/site/index.html", import.meta.url), "utf8");
  assert.ok(html.includes(`<link rel="canonical" href="${siteOrigin}/" />`));
  assert.ok(html.includes(`<meta property="og:url" content="${siteOrigin}/" />`));
  assert.ok(html.includes(`<meta property="og:image" content="${siteOrigin}${ogImage.url}" />`));
  assert.ok(html.includes(`<meta property="og:image:width" content="${ogImage.width}" />`));
  assert.ok(html.includes(`<meta property="og:image:height" content="${ogImage.height}" />`));
  assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image" />'));
  assert.ok(html.includes(`<meta name="twitter:image" content="${siteOrigin}${ogImage.url}" />`));
  const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(ldMatch, "Missing JSON-LD script block");
  const ld = JSON.parse(ldMatch[1]);
  assert.equal(ld["@context"], "https://schema.org");
  assert.equal(ld["@type"], "SoftwareApplication");
  assert.equal(ld.url, `${siteOrigin}/`);
  assert.equal(ld.image, `${siteOrigin}${ogImage.url}`);
  assert.equal(ld.inLanguage, "ja");
});
