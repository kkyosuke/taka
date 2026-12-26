import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { ownerPlanQuery } from "../../src/server/plans/service.ts";
import { resolvePlanId } from "../../src/shared/plans.ts";
import {
  AURORA_CHANCE,
  BALLOON_SHARE_DAYTIME,
  NIGHT_BALLOON_CHANCE,
  NIGHT_PLANE_CHANCE,
  PLANE_SHARE_DAYTIME,
  SEA_OF_CLOUDS_CHANCE,
  VISITOR_SPAWN_CHANCE,
  isSkyVisitor,
  rareSkyBucket,
  selectRareSky,
  selectSkyVisitor,
  skyVisitors,
} from "../../src/shared/sky-phenomena.ts";
import { breeze, glide, reactTap, spin, spreadWings, starlight } from "../../src/ui/companion-effects.ts";

type FakeAnim = {
  id?: string;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
};

type FakeNode = {
  tagName: string;
  className: string;
  style: Record<string, string>;
  children: FakeNode[];
  animations: FakeAnim[];
  append: (...nodes: FakeNode[]) => void;
  animate: (keyframes: Keyframe[], options?: number | KeyframeAnimationOptions) => Animation;
  querySelectorAll: (selector: string) => FakeNode[];
};

function makeFakeElement(tagName = "div", wings: FakeNode[] = []): FakeNode {
  const node: FakeNode = {
    tagName,
    className: "",
    style: {},
    children: [],
    animations: [],
    append(...nodes: FakeNode[]) {
      this.children.push(...nodes);
    },
    animate(keyframes: Keyframe[], options: number | KeyframeAnimationOptions = {}) {
      const normalized = typeof options === "number" ? { duration: options } : options;
      const anim: FakeAnim = { id: normalized.id, keyframes, options: normalized };
      this.animations.push(anim);
      return anim as unknown as Animation;
    },
    querySelectorAll(selector: string) {
      return selector.includes("hayate-flap") ? wings : [];
    },
  };
  return node;
}

function withFakeDocument<T>(fn: () => T): T {
  const prev = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => makeFakeElement(tag),
  };
  try {
    return fn();
  } finally {
    if (prev === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prev;
  }
}

test("resolvePlanId は正当なプランだけを許可し未知の値は free にフォールバックする", () => {
  assert.equal(resolvePlanId("free"), "free");
  assert.equal(resolvePlanId("pro"), "pro");
  assert.equal(resolvePlanId("premium"), "premium");
  assert.equal(resolvePlanId("apex"), "apex");
  assert.equal(resolvePlanId("enterprise"), "free");
  assert.equal(resolvePlanId(null), "free");
  assert.equal(resolvePlanId(undefined), "free");
  assert.equal(resolvePlanId(123), "free");
  assert.equal(resolvePlanId("unknown", "pro"), "pro");
});

test("ownerPlanQuery は所有者ごとのプランをインデックス経由で取得し他ボードを混入しない", async () => {
  using sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'User',
      email TEXT NOT NULL,
      emailVerified INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL DEFAULT '2025-01-01T00:00:00.000Z'
    );
    INSERT INTO user(id,name,email,emailVerified) VALUES
      ('u-none','None','none@example.test',1),
      ('u-free','Free','free@example.test',1),
      ('u-pro','Pro','pro@example.test',1),
      ('u-premium','Premium','premium@example.test',1),
      ('u-apex','Apex','apex@example.test',1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board(id, owner_id, created_at) VALUES
      ('b-free', 'u-free', 0),
      ('b-pro', 'u-pro', 0),
      ('b-premium', 'u-premium', 0),
      ('b-apex', 'u-apex', 0);
    INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, updated_at) VALUES
      ('b-pro', 'pro', NULL, NULL, 100),
      ('b-premium', 'pro', 'premium', NULL, 200),
      ('b-apex', 'pro', 'premium', 'apex', 300);
  `);
  const db = localDatabase(sqlite);

  const noBoardRows = await ownerPlanQuery(db, "u-none");
  assert.equal(noBoardRows.length, 0);
  assert.equal(resolvePlanId(noBoardRows[0]?.planTier ?? noBoardRows[0]?.tier ?? noBoardRows[0]?.planId), "free");

  const [freeRow] = await ownerPlanQuery(db, "u-free");
  assert.equal(resolvePlanId(freeRow?.planTier ?? freeRow?.tier ?? freeRow?.planId), "free");

  const [proRow] = await ownerPlanQuery(db, "u-pro");
  assert.equal(resolvePlanId(proRow?.planTier ?? proRow?.tier ?? proRow?.planId), "pro");

  const [premiumRow] = await ownerPlanQuery(db, "u-premium");
  assert.equal(resolvePlanId(premiumRow?.planTier ?? premiumRow?.tier ?? premiumRow?.planId), "premium");

  const [apexRow] = await ownerPlanQuery(db, "u-apex");
  assert.equal(resolvePlanId(apexRow?.planTier ?? apexRow?.tier ?? apexRow?.planId), "apex");

  // Verify the generated SQL uses indexed lookups and performs no full table scan.
  const query = ownerPlanQuery(db, "u-apex").toSQL();
  const plan = sqlite
    .prepare("EXPLAIN QUERY PLAN " + query.sql)
    .all(...(query.params as (string | number | null)[])) as { detail: string }[];
  const details = plan.map((row) => row.detail).join("\n");
  assert.doesNotMatch(details, /\bSCAN\b/i, `Unexpected full table scan:\n${details}`);
});

test("完了祝いはプラン別に段階的に豪華になり、無料と飛び立ち演出は維持される", () => {
  withFakeDocument(() => {
    // Free spin keeps exact 24 pieces and 0 rings.
    const freeBird = makeFakeElement("svg");
    const freeBurst = makeFakeElement("div");
    const freeAnims = spin(freeBird as unknown as SVGSVGElement, freeBurst as unknown as HTMLElement, "free");
    assert.equal(freeAnims.length, 25);
    assert.equal(freeBurst.children.length, 24);
    assert.equal(freeBurst.children.filter((c) => c.className.includes("ring")).length, 0);
    assert.equal(freeBird.animations[0].options.duration, 740);

    // Pro spin adds 2 shimmer rings + 32 pieces (including stars).
    const proBird = makeFakeElement("svg");
    const proBurst = makeFakeElement("div");
    const proAnims = spin(proBird as unknown as SVGSVGElement, proBurst as unknown as HTMLElement, "pro");
    assert.equal(proAnims.length, 35);
    assert.equal(proBurst.children.filter((c) => c.className === "celebrate-ring").length, 2);
    assert.ok(proBurst.children.filter((c) => c.className === "star").length >= 10);
    assert.equal(proBird.animations[0].options.duration, 840);

    // Premium spin adds 3 aurora rings + 42 pieces (aurora-star & feather) + 720deg double spin.
    const premBird = makeFakeElement("svg");
    const premBurst = makeFakeElement("div");
    const premAnims = spin(premBird as unknown as SVGSVGElement, premBurst as unknown as HTMLElement, "premium");
    assert.equal(premAnims.length, 46);
    assert.equal(premBurst.children.filter((c) => c.className === "celebrate-aurora-ring").length, 3);
    assert.equal(premBurst.children.filter((c) => c.className === "aurora-star").length, 14);
    assert.equal(premBurst.children.filter((c) => c.className === "feather").length, 14);
    assert.ok(premBird.animations[0].keyframes.some((f) => String(f.transform).includes("720deg")));
    assert.equal(premBird.animations[0].options.duration, 1120);

    // Apex spin adds 4 apex rings + 54 pieces (14 apex-star, 14 aurora-star, 13 apex-feather, 13 confetti) + 1080deg triple spin.
    const apexBird = makeFakeElement("svg");
    const apexBurst = makeFakeElement("div");
    const apexAnims = spin(apexBird as unknown as SVGSVGElement, apexBurst as unknown as HTMLElement, "apex");
    assert.equal(apexAnims.length, 59);
    assert.equal(apexBurst.children.filter((c) => c.className === "celebrate-apex-ring").length, 4);
    assert.equal(apexBurst.children.filter((c) => c.className === "apex-star").length, 14);
    assert.equal(apexBurst.children.filter((c) => c.className === "aurora-star").length, 14);
    assert.equal(apexBurst.children.filter((c) => c.className === "apex-feather").length, 13);
    assert.ok(apexBird.animations[0].keyframes.some((f) => String(f.transform).includes("1080deg")));
    assert.equal(apexBird.animations[0].options.duration, 1340);

    // SpreadWings (Nagi) keeps additive wing animation and scales burst by plan.
    const freeWings = [makeFakeElement("use"), makeFakeElement("use")];
    const nagiFreeBird = makeFakeElement("svg", freeWings);
    const nagiFreeBurst = makeFakeElement("div");
    spreadWings(nagiFreeBird as unknown as SVGSVGElement, nagiFreeBurst as unknown as HTMLElement, "free");
    assert.equal(nagiFreeBurst.children.filter((c) => c.className === "bubble").length, 24);
    assert.equal(freeWings[0].animations[0].options.composite, "add");

    const premWings = [makeFakeElement("use"), makeFakeElement("use")];
    const nagiPremBird = makeFakeElement("svg", premWings);
    const nagiPremBurst = makeFakeElement("div");
    spreadWings(nagiPremBird as unknown as SVGSVGElement, nagiPremBurst as unknown as HTMLElement, "premium");
    assert.equal(nagiPremBurst.children.filter((c) => c.className === "celebrate-aurora-ring").length, 3);
    assert.equal(nagiPremBurst.children.filter((c) => c.className === "aurora-star").length, 14);
    assert.equal(nagiPremBurst.children.filter((c) => c.className === "bubble").length, 14);
    assert.equal(premWings[0].animations[0].options.composite, "add");
    assert.equal(nagiPremBird.animations[0].options.duration, 1680);

    const apexWings = [makeFakeElement("use"), makeFakeElement("use")];
    const nagiApexBird = makeFakeElement("svg", apexWings);
    const nagiApexBurst = makeFakeElement("div");
    spreadWings(nagiApexBird as unknown as SVGSVGElement, nagiApexBurst as unknown as HTMLElement, "apex");
    assert.equal(nagiApexBurst.children.filter((c) => c.className === "celebrate-apex-ring").length, 4);
    assert.equal(nagiApexBurst.children.filter((c) => c.className === "apex-star").length, 14);
    assert.equal(nagiApexBurst.children.filter((c) => c.className === "aurora-star").length, 14);
    assert.equal(nagiApexBurst.children.filter((c) => c.className === "bubble").length, 13);
    assert.equal(apexWings[0].animations[0].options.composite, "add");
    assert.equal(nagiApexBird.animations[0].options.duration, 1840);

    // Takeoff trails remain unchanged.
    const trailLayer = makeFakeElement("div");
    breeze.trail(trailLayer as unknown as HTMLElement, () => [100, 100]);
    assert.equal(trailLayer.children.length, 12);
    assert.equal(breeze.duration, 540);
    assert.equal(glide.duration, 760);
    assert.equal(starlight.duration, 640);
  });
});

test("タップ反応はプラン別に演出が変わり、個別transformプロパティで着地位置を崩さない", () => {
  withFakeDocument(() => {
    // Free: single hop, no particles.
    const freeImg = makeFakeElement("span");
    const freeLayer = makeFakeElement("div");
    const freeRes = reactTap(freeImg as unknown as Element, freeLayer as unknown as HTMLElement, "wave", "free");
    assert.equal(freeRes.animations.length, 1);
    assert.equal(freeRes.duration, 620);
    assert.equal(freeLayer.children.length, 0);
    assert.equal(freeImg.animations[0].id, "todo-companion-hop");
    assert.ok(freeImg.animations[0].keyframes.every((k) => k.transform === undefined));

    // Pro: tilt hop + 8 stars (wave) or 8 bubbles (sway).
    const proImg = makeFakeElement("span");
    const proLayer = makeFakeElement("div");
    const proRes = reactTap(proImg as unknown as Element, proLayer as unknown as HTMLElement, "wave", "pro");
    assert.equal(proRes.animations.length, 9);
    assert.equal(proRes.duration, 780);
    assert.equal(proLayer.children.filter((c) => c.className === "star").length, 8);
    assert.ok(proImg.animations[0].keyframes.every((k) => k.transform === undefined));

    const proNagiLayer = makeFakeElement("div");
    reactTap(makeFakeElement("span") as unknown as Element, proNagiLayer as unknown as HTMLElement, "sway", "pro");
    assert.equal(proNagiLayer.children.filter((c) => c.className === "bubble").length, 8);

    // Premium: 360deg spin-hop + 1 aurora ring + 14 sparkles.
    const premImg = makeFakeElement("span");
    const premLayer = makeFakeElement("div");
    const premRes = reactTap(premImg as unknown as Element, premLayer as unknown as HTMLElement, "wave", "premium");
    assert.equal(premRes.animations.length, 16);
    assert.equal(premRes.duration, 960);
    assert.equal(premLayer.children.filter((c) => c.className === "react-aurora-ring").length, 1);
    assert.equal(premLayer.children.filter((c) => c.className === "aurora-star").length, 7);
    assert.equal(premLayer.children.filter((c) => c.className === "star").length, 7);
    assert.ok(premImg.animations[0].keyframes.some((k) => k.rotate === "360deg"));
    assert.ok(premImg.animations[0].keyframes.every((k) => k.transform === undefined));
    // Regression: rotate must not stop at an intermediate 180deg keyframe with ease-out/ease-in-out
    // which causes angular velocity to drop to 0 while upside down.
    const premFrames = premImg.animations[0].keyframes;
    const rotateFrames = premFrames.filter((k) => k.rotate !== undefined);
    assert.deepEqual(
      rotateFrames.map((k) => k.rotate),
      ["0deg", "0deg", "360deg", "360deg", "360deg"],
    );
    const apexFrame = premFrames.find((k) => k.translate === "0 -30px");
    assert.ok(apexFrame, "Premium hop should reach -30px apex");
    assert.equal(apexFrame.rotate, undefined);
    assert.equal(apexFrame.easing, "ease-in");

    // Apex: smooth continuous 720deg double spin-hop + 2 apex rings + 18 sparkles (6 apex-star, 6 aurora-star, 6 star/bubble).
    const apexImg = makeFakeElement("span");
    const apexLayer = makeFakeElement("div");
    const apexRes = reactTap(apexImg as unknown as Element, apexLayer as unknown as HTMLElement, "wave", "apex");
    assert.equal(apexRes.animations.length, 21);
    assert.equal(apexRes.duration, 1080);
    assert.equal(apexLayer.children.filter((c) => c.className === "react-apex-ring").length, 2);
    assert.equal(apexLayer.children.filter((c) => c.className === "apex-star").length, 6);
    assert.equal(apexLayer.children.filter((c) => c.className === "aurora-star").length, 6);
    assert.equal(apexLayer.children.filter((c) => c.className === "star").length, 6);
    assert.ok(apexImg.animations[0].keyframes.every((k) => k.transform === undefined));
    const apexFrames = apexImg.animations[0].keyframes;
    assert.deepEqual(
      apexFrames.filter((k) => k.rotate !== undefined).map((k) => k.rotate),
      ["0deg", "0deg", "720deg", "720deg", "720deg"],
    );
    const apexPeak = apexFrames.find((k) => k.translate === "0 -36px");
    assert.ok(apexPeak, "Apex hop should reach -36px peak");
    assert.equal(apexPeak.rotate, undefined);
    assert.equal(apexPeak.easing, "ease-in");

    const apexNagiLayer = makeFakeElement("div");
    reactTap(makeFakeElement("span") as unknown as Element, apexNagiLayer as unknown as HTMLElement, "sway", "apex");
    assert.equal(apexNagiLayer.children.filter((c) => c.className === "bubble").length, 6);
  });
});

test("雲海とオーロラは時間帯・天気・低確率の境界条件に従って判定される", () => {
  // Aurora: night only, off/clear only, roll < AURORA_CHANCE.
  assert.equal(selectRareSky("night", "off", 0), "aurora");
  assert.equal(selectRareSky("night", "clear", AURORA_CHANCE - 0.0001), "aurora");
  assert.equal(selectRareSky("night", "clear", AURORA_CHANCE), null);
  assert.equal(selectRareSky("night", "cloud", 0), null);
  assert.equal(selectRareSky("night", "rain", 0), null);
  assert.equal(selectRareSky("night", "snow", 0), null);

  // Sea of clouds: morning & evening, non-precipitation, roll < SEA_OF_CLOUDS_CHANCE.
  assert.equal(selectRareSky("morning", "off", 0), "sea-of-clouds");
  assert.equal(selectRareSky("morning", "clear", SEA_OF_CLOUDS_CHANCE - 0.0001), "sea-of-clouds");
  assert.equal(selectRareSky("morning", "cloud", 0.05), "sea-of-clouds");
  assert.equal(selectRareSky("morning", "off", SEA_OF_CLOUDS_CHANCE), null);
  assert.equal(selectRareSky("morning", "rain", 0), null);
  assert.equal(selectRareSky("morning", "snow", 0), null);
  assert.equal(selectRareSky("evening", "off", 0.02), "sea-of-clouds");
  assert.equal(selectRareSky("evening", "snow", 0.02), null);

  // Daytime never shows aurora or sea-of-clouds.
  assert.equal(selectRareSky("day", "off", 0), null);
  assert.equal(selectRareSky("day", "clear", 0), null);

  // Invalid inputs fail safe to null.
  assert.equal(selectRareSky("night", "off", -0.01), null);
  assert.equal(selectRareSky("night", "off", 1), null);
  assert.equal(selectRareSky("night", "off", Number.NaN), null);
  assert.equal(selectRareSky("invalid", "off", 0), null);

  // Bucket key normalizes unknown inputs cleanly.
  assert.equal(rareSkyBucket("night", "clear"), "night:clear");
  assert.equal(rareSkyBucket("unknown", "unknown"), "day:off");
});

test("飛行機・羽つき気球・小鷹の群れは時間帯と天気に応じて選ばれ、雨雪や夜間の鳥を除外する", () => {
  assert.deepEqual([...skyVisitors], ["plane", "birds", "balloon"]);
  assert.equal(isSkyVisitor("plane"), true);
  assert.equal(isSkyVisitor("birds"), true);
  assert.equal(isSkyVisitor("balloon"), true);
  assert.equal(isSkyVisitor("ufo"), false);
  assert.equal(isSkyVisitor(""), false);
  assert.equal(isSkyVisitor(null), false);
  assert.equal(isSkyVisitor(undefined), false);
  assert.equal(isSkyVisitor(42), false);

  const planeCutoff = VISITOR_SPAWN_CHANCE * PLANE_SHARE_DAYTIME;
  const balloonCutoff = planeCutoff + VISITOR_SPAWN_CHANCE * BALLOON_SHARE_DAYTIME;
  for (const light of ["morning", "day", "evening"] as const) {
    assert.equal(selectSkyVisitor(light, "off", 0), "plane");
    assert.equal(selectSkyVisitor(light, "clear", planeCutoff - 0.0001), "plane");
    assert.equal(selectSkyVisitor(light, "clear", planeCutoff), "balloon");
    assert.equal(selectSkyVisitor(light, "clear", balloonCutoff - 0.0001), "balloon");
    assert.equal(selectSkyVisitor(light, "clear", balloonCutoff), "birds");
    assert.equal(selectSkyVisitor(light, "cloud", VISITOR_SPAWN_CHANCE - 0.0001), "birds");
    assert.equal(selectSkyVisitor(light, "off", VISITOR_SPAWN_CHANCE), null);
    assert.equal(selectSkyVisitor(light, "rain", 0), null);
    assert.equal(selectSkyVisitor(light, "snow", 0), null);
  }

  // Night allows occasional night planes and glowing balloons, never daytime bird flocks.
  const nightTotal = NIGHT_PLANE_CHANCE + NIGHT_BALLOON_CHANCE;
  assert.equal(selectSkyVisitor("night", "off", 0), "plane");
  assert.equal(selectSkyVisitor("night", "clear", NIGHT_PLANE_CHANCE - 0.0001), "plane");
  assert.equal(selectSkyVisitor("night", "clear", NIGHT_PLANE_CHANCE), "balloon");
  assert.equal(selectSkyVisitor("night", "cloud", nightTotal - 0.0001), "balloon");
  assert.equal(selectSkyVisitor("night", "clear", nightTotal), null);
  assert.equal(selectSkyVisitor("night", "rain", 0), null);
  assert.equal(selectSkyVisitor("night", "snow", 0), null);

  // Invalid rolls / lights return null.
  assert.equal(selectSkyVisitor("day", "off", -0.1), null);
  assert.equal(selectSkyVisitor("day", "off", 1), null);
  assert.equal(selectSkyVisitor("day", "off", Number.NaN), null);
  assert.equal(selectSkyVisitor("invalid", "off", 0), null);
});

test("オーロラバッジと空演出のCSS・JSはGPU合成・動きを減らす設定・夜間点灯・キーフレーム一意性を満たす", () => {
  const boardCss = readFileSync("public/live/board.css", "utf8");
  const ambienceCss = readFileSync("public/live/ambience.css", "utf8");
  const mobileSkyCss = readFileSync("public/live/mobile-sky.css", "utf8");
  const mobileSkyJs = readFileSync("public/live/mobile-sky.js", "utf8");
  const appRouteSource = readFileSync("src/app/app/route.ts", "utf8");

  assert.match(appRouteSource, /ownerPlanQuery\(db,\s*session\.user\.id\)/);
  assert.match(appRouteSource, /data-plan="\$\{planId\}"/);

  // Aurora badge ring rotates only under prefers-reduced-motion: no-preference and never overwrites #profile::after.
  assert.match(boardCss, /@keyframes profile-aurora-spin \{\s*to \{ transform:rotate\(360deg\); \}\s*\}/);
  assert.doesNotMatch(boardCss, /#profile::after\s*\{/);
  // Apex aurora ring & winged crest badge rules + ambience particles.
  assert.match(boardCss, /body\[data-authenticated\]\[data-plan="apex"\] \{[\s\S]*?#profile[\s\S]*?::before/);
  assert.match(boardCss, /body\[data-authenticated\]\[data-plan="apex"\] \{[\s\S]*?\.profile-plan-badge::before/);
  assert.match(boardCss, /@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?body\[data-authenticated\]\[data-plan="apex"\]/);
  assert.match(ambienceCss, /\.apex-star\b[\s\S]*?\.apex-feather\b[\s\S]*?\.celebrate-apex-ring\b[\s\S]*?\.react-apex-ring\b/);

  // Proposal D visitors use time-of-day custom properties, reset global SVG stroke inheritance, and gate night lights.
  assert.match(mobileSkyCss, /--sky-plane-line:\s*#1850b8;/);
  assert.match(mobileSkyCss, /--sky-bird-line:\s*#1b54b5;/);
  assert.match(mobileSkyCss, /--sky-balloon-line:\s*#1850b8;/);
  assert.match(mobileSkyCss, /#mobile-sky \.sky-visitor svg \{[^}]*stroke:\s*none;[^}]*stroke-width:\s*0;/);
  assert.match(mobileSkyCss, /#mobile-sky\[data-light="night"\] :is\(\.sky-plane-beacon, \.sky-balloon-glow, \.sky-balloon-beacon\) \{\s*display:\s*inline;\s*\}/);

  // Rare sky & visitors animate only GPU transform/opacity and pause when dialogs open.
  assert.match(mobileSkyCss, /@keyframes sky-aurora-sway-a \{[^}]*translate3d/);
  assert.match(mobileSkyCss, /@keyframes sky-cloud-sea-a \{[^}]*translate3d/);
  assert.match(mobileSkyCss, /@keyframes sky-visitor-bob \{[^}]*translate3d/);
  assert.match(mobileSkyCss, /@keyframes sky-balloon-sway \{[^}]*translate3d/);
  assert.match(mobileSkyCss, /@keyframes sky-bird-flap \{[\s\S]*?rotate\(-30deg\)[\s\S]*?56%, 88%/);
  assert.match(mobileSkyCss, /body:has\(dialog\[open\]\) > #mobile-sky :is\([^)]*\.sky-plane-prop[^)]*\.sky-bird-wings[^)]*\.sky-balloon-sway[^)]*\.sky-balloon-beacon/);

  // mobile-sky.js consults skyPhenomena SSOT and renders plane, birds, and balloon with unique gradient IDs.
  assert.match(mobileSkyJs, /phenomena\.isSkyVisitor\(value\)/);
  assert.match(mobileSkyJs, /if \(kind === "balloon"\)/);
  assert.match(mobileSkyJs, /sky-balloon-glow-\$\{\+\+visitorSeq\}/);
  assert.match(mobileSkyJs, /sky-visitor--\$\{kind\}/);

  // Keyframe names across board/sky/companion stylesheets stay unique.
  const seen = new Set<string>();
  for (const file of ["board", "mobile-sky", "todo-greeting", "todo-flight", "hayate"]) {
    const css = readFileSync(`public/live/${file}.css`, "utf8");
    for (const [, name] of css.matchAll(/@keyframes\s+([\w-]+)/g)) {
      assert.ok(!seen.has(name), `Duplicate @keyframes ${name} in ${file}.css`);
      seen.add(name);
    }
  }
});
