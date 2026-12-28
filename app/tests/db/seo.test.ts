import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import robots from "../../src/app/robots.ts";
import sitemap from "../../src/app/sitemap.ts";
import {
  formatStorageBytes,
  planCatalog,
  planList,
  supportsInstructionLearning,
  releaseDiscount,
} from "../../src/shared/plans.ts";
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
    "/invite/",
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

test("公開トップページ HTML は plans.ts 正本の価格・上限・リリース記念特典・デモ動画・接続導線と一致し、CSP に違反しない", () => {
  const html = readFileSync(new URL("../../../docs/site/index.html", import.meta.url), "utf8");

  // CSP hygiene: no inline event handlers and no inline scripts other than JSON-LD.
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, "Inline event handler found in site HTML");
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]);
  for (const attrs of scripts) {
    assert.ok(
      /type="application\/ld\+json"/.test(attrs) || /\bsrc="site\.js"/.test(attrs),
      `Unexpected script tag attrs: ${attrs}`,
    );
  }

  // Required sections, anchors, and server replacement marker.
  assert.ok(html.includes("<!-- account-links -->"));
  for (const id of ["demo-video", "features", "usage", "cases", "setup", "plugins", "mcp", "plans", "news", "contact"]) {
    assert.ok(html.includes(`id="${id}"`), `Missing anchor #${id}`);
  }

  // Demo video assets exist on disk and are wired in the HTML.
  for (const [ref, rel] of [
    ["../../app/public/recordings/onboarding-demo.mp4", "../../public/recordings/onboarding-demo.mp4"],
    ["../../app/public/recordings/onboarding-demo.webm", "../../public/recordings/onboarding-demo.webm"],
    ["../../app/public/onboarding-demo.webp", "../../public/onboarding-demo.webp"],
    ["../../app/public/recordings/demo.mp4", "../../public/recordings/demo.mp4"],
    ["../../app/public/recordings/demo.webm", "../../public/recordings/demo.webm"],
    ["../../app/public/demo.webp", "../../public/demo.webp"],
  ]) {
    assert.ok(html.includes(ref), `Missing video asset reference ${ref}`);
    const data = readFileSync(new URL(rel, import.meta.url));
    assert.ok(data.length > 0, `Empty asset ${rel}`);
  }

  // Client setup commands match taka-plugin distribution.
  assert.ok(html.includes("codex plugin marketplace add kkyosuke/taka-plugin"));
  assert.ok(html.includes("claude plugin marketplace add kkyosuke/taka-plugin"));
  assert.ok(html.includes("claude plugin install taka@taka"));
  assert.ok(html.includes("https://taka.kyosuke.dev/mcp"));

  // Pricing and plan limits stay in sync with app/src/shared/plans.ts SSOT.
  assert.ok(html.includes("リリース記念特典"));
  assert.match(html, /初回6か月 30% OFF/);
  assert.equal(html.match(/7か月目から通常料金で自動更新/g)?.length, 2);
  assert.match(html, /割引終了の30日前にメール/);
  assert.doesNotMatch(html, /契約を続ける限り割引が続きます/);
  assert.ok(html.includes(releaseDiscount.shortLabel));
  for (const id of ["free", "standard", "pro", "apex"] as const) {
    const plan = planCatalog[id];
    const cardMatch = html.match(
      new RegExp(`<article[^>]*data-plan-card="${id}"[\\s\\S]*?<\\/article>`),
    );
    assert.ok(cardMatch, `Missing plan card for ${id}`);
    const card = cardMatch[0];
    const previous = planList[planList.indexOf(plan) - 1];
    const keys = ["activeAgentLimit", "monthlyScheduledTasksLimit", "monthlyAiCallsLimit",
      "monthlyLiveSecondsLimit", "liveSessionMaxSeconds", "sharedProjectsLimit",
      "projectMembersLimit", "attachmentStorageLimitBytes"] as const;
    const cells = [...card.matchAll(/<dd([^>]*)>([^<]*)<\/dd>/g)];
    assert.equal(cells.length, 10);
    const gains = keys.map(key => {
      const before = previous?.limits[key], current = plan.limits[key];
      return before != null && (current === null || current > before);
    });
    gains.push(supportsInstructionLearning(id) && !!previous && !supportsInstructionLearning(previous.id), false);
    assert.deepEqual(cells.map(cell => cell[1].includes("plan-gain")), gains, id);
    assert.equal(cells[4][2], (plan.limits.liveSessionMaxSeconds! / 60) + " 分");
    if (previous) assert.ok(card.includes('class="plan-summary">' + previous.name));
    assert.ok(
      card.includes(`<strong>¥${plan.monthlyPriceYen.toLocaleString("ja-JP")}</strong>`),
      `${id} card missing monthlyPriceYen`,
    );
    if (plan.regularMonthlyPriceYen > plan.monthlyPriceYen) {
      assert.ok(
        card.includes(`¥${plan.regularMonthlyPriceYen.toLocaleString("ja-JP")}／月`),
        `${id} card missing regularMonthlyPriceYen`,
      );
      assert.ok(card.includes(releaseDiscount.shortLabel), `${id} card missing discount label`);
    }
    assert.ok(
      card.includes(
        plan.limits.activeAgentLimit === null
          ? "無制限"
          : `${plan.limits.activeAgentLimit} 体`,
      ),
      `${id} card missing activeAgentLimit`,
    );
    assert.ok(
      card.includes(
        plan.limits.monthlyAiCallsLimit === null
          ? "無制限"
          : `${plan.limits.monthlyAiCallsLimit.toLocaleString("ja-JP")} 回／月`,
      ),
      `${id} card missing monthlyAiCallsLimit`,
    );
    const liveMinutes = plan.limits.monthlyLiveSecondsLimit === null
      ? "無制限"
      : `${Math.round(plan.limits.monthlyLiveSecondsLimit / 60)} 分／月`;
    assert.ok(card.includes(liveMinutes), `${id} card missing monthlyLiveSecondsLimit (${liveMinutes})`);
    assert.ok(
      card.includes(
        plan.limits.sharedProjectsLimit === null
          ? "無制限"
          : `${plan.limits.sharedProjectsLimit} 件`,
      ),
      `${id} card missing sharedProjectsLimit`,
    );
    assert.ok(
      card.includes(
        plan.limits.projectMembersLimit === null
          ? "無制限"
          : `${plan.limits.projectMembersLimit} 名`,
      ),
      `${id} card missing projectMembersLimit`,
    );
    assert.ok(
      card.includes(
        plan.limits.monthlyScheduledTasksLimit === null
          ? "無制限"
          : `${plan.limits.monthlyScheduledTasksLimit} 件／月`,
      ),
      `${id} card missing monthlyScheduledTasksLimit`,
    );
    assert.ok(
      card.includes(formatStorageBytes(plan.limits.attachmentStorageLimitBytes)),
      `${id} card missing attachmentStorageLimitBytes`,
    );
  }
  assert.ok(
    html.includes("1 回あたり無料・Standard 最大 3 分／Pro 最大 5 分／Apex 最大 10 分"),
    "Missing live voice per-session duration note",
  );
  assert.ok(
    html.includes("無料プランを含むすべてのプランで制限なく利用できます"),
    "Missing invitee unlimited joining note",
  );

  // Refund & cancellation policy disclosure inside #plans and footer.
  assert.ok(html.includes('id="refund-policy"'), "Missing #refund-policy callout");
  assert.ok(html.includes("返金・解約ポリシー"), "Missing refund policy heading");
  assert.ok(html.includes("原則返金不可"), "Missing non-refundable badge");
  assert.ok(
    html.includes("日割り精算を含む）は原則行いません"),
    "Missing non-refundable policy detail",
  );
  assert.ok(
    html.includes('<a href="https://taka.kyosuke.dev/tokushoho#refund-policy">返金ポリシーの詳細</a>'),
    "Missing #plans link to /tokushoho#refund-policy",
  );
  assert.ok(
    html.includes('<a href="https://taka.kyosuke.dev/tokushoho#refund-policy">返金ポリシー</a>'),
    "Missing footer link to /tokushoho#refund-policy",
  );

  // Project sharing, live voice duration, & Apex plan highlights on landing page.
  assert.ok(html.includes("複数 AI とメンバーでプロジェクト共有"), "Missing project sharing feature heading");
  assert.ok(html.includes("メール招待・リンク共有で必要なプロジェクトだけ協働"), "Missing project sharing use case 05");
  assert.ok(html.includes("各自の Codex や Claude を共有プロジェクトへ持ち寄る"), "Missing member AI use case 06");
  assert.ok(
    html.includes("ボード全体および参加中の共有プロジェクト（役割に応じた範囲）"),
    "Missing shared-project OAuth scope disclosure",
  );
  assert.ok(
    html.includes("プロジェクト単位の共有とメンバー AI 連携に対応しました"),
    "Missing project sharing news announcement",
  );
  assert.ok(
    html.includes("最上位「Apex」プラン追加"),
    "Missing Apex plan news announcement",
  );
});
