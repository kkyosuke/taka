import { expect, test, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import { readable } from "./contrast";
import { seedDisplay } from "./contrast";
import { setup, capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.226" } });

async function setPlan(page: Page, planId: "free" | "standard" | "pro" | "apex", origin: string) {
  const response = await page.request.patch("/api/account/plan", {
    headers: { origin },
    data: { planId },
  });
  expect(response.status()).toBe(200);
}

async function evidenceShot(page: Page, name: string) {
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/${name}.png` });
  }
}

test("オーロラバッジリングは無料では非表示で、Standard・Pro・Apex でヘッダーとメニューに即時反映され PC/スマホ・写真・更新ドットと両立する", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { origin } = await setup(page, "plan-aurora-badge");
  await seedDisplay(page, { companion: "hayate", theme: "light", sky: "off" });

  await page.goto("/app?badge-free#todo");
  const body = page.locator("body");
  const profile = page.locator("#profile");
  const badge = profile.locator(".profile-plan-badge");

  // 1. Free plan: no aurora ring or corner badge; #profile stays 44x44.
  await expect(body).toHaveAttribute("data-plan", "free");
  await expect(badge).toBeHidden();
  const freeBox = (await profile.boundingBox())!;
  expect(freeBox.width).toBe(44);
  expect(freeBox.height).toBe(44);
  expect(await profile.evaluate((el) => getComputedStyle(el, "::before").content)).toBe("none");

  // 2. Switch to Standard via in-board #plan UI -> updates data-plan immediately without reload.
  await profile.click();
  await page.locator('#settings-menu a[href="#plan"]').click();
  await expect(page.getByRole("button", { name: "プランを選択" })).toBeVisible();
  await page.getByRole("button", { name: "プランを選択" }).click();
  await page.locator('.plan-dialog input[value="standard"]').check();
  await page.locator('.plan-dialog button[type="submit"]').click();
  await expect(body).toHaveAttribute("data-plan", "standard");
  await expect(badge).toBeVisible();

  // #profile bounding box never shifts; ring uses cyan/blue aurora conic-gradient & rotates.
  expect(await profile.boundingBox()).toEqual(freeBox);
  const standardRing = await profile.evaluate((el) => {
    const style = getComputedStyle(el, "::before");
    return {
      bg: style.backgroundImage,
      anim: style.animationName,
    };
  });
  expect(standardRing.bg).toContain("conic-gradient");
  expect(standardRing.bg).toContain("rgb(6, 182, 212)");
  expect(standardRing.anim).toBe("profile-aurora-spin");

  // Desktop 1280px check for Standard badge ring.
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto("/app?badge-standard-desktop#todo");
  await expect(body).toHaveAttribute("data-plan", "standard");
  await expect(badge).toBeVisible();
  await evidenceShot(page, "standard-badge-desktop-1280");

  // 3. Upgrade to Pro via API and reload -> SSR /app injects data-plan="pro".
  await setPlan(page, "pro", origin);
  await page.reload();
  await expect(body).toHaveAttribute("data-plan", "pro");
  await expect(badge).toBeVisible();
  const proRing = await profile.evaluate((el) => getComputedStyle(el, "::before").backgroundImage);
  expect(proRing).toContain("conic-gradient");
  expect(proRing).toContain("rgb(52, 211, 153)");

  // Settings menu identity avatar also displays the aurora badge ring.
  await profile.click();
  const menu = page.locator("#settings-menu");
  await expect(menu.locator(".profile-avatar-frame .profile-plan-badge")).toBeVisible();
  await expect.poll(() => menu.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
  await evidenceShot(page, "pro-badge-menu-desktop-1280");
  await page.keyboard.press("Escape");

  // 3b. Upgrade to Apex via API and reload -> SSR /app injects data-plan="apex" with gold-prism aurora ring & crest.
  await setPlan(page, "apex", origin);
  await page.reload();
  await expect(body).toHaveAttribute("data-plan", "apex");
  await expect(badge).toBeVisible();
  const apexRing = await profile.evaluate((el) => {
    const style = getComputedStyle(el, "::before");
    return { bg: style.backgroundImage, anim: style.animationName };
  });
  expect(apexRing.bg).toContain("conic-gradient");
  expect(apexRing.bg).toContain("rgb(253, 224, 71)");
  expect(apexRing.anim).toBe("profile-aurora-spin");
  await profile.click();
  await expect(menu.locator(".profile-avatar-frame .profile-plan-badge")).toBeVisible();
  await expect.poll(() => menu.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
  await evidenceShot(page, "apex-badge-menu-desktop-1280");
  await page.keyboard.press("Escape");

  // Coexistence with photo profile icon and top-right release update dot on Apex (mobile 390px).
  const png = new PNG({ width: 128, height: 128 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 44;
    png.data[i + 1] = 110;
    png.data[i + 2] = 210;
    png.data[i + 3] = 255;
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app#account");
  await page.getByLabel("プロフィールを編集").click();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "画像を選ぶ" }).click(),
  ]);
  await chooser.setFiles({ name: "avatar.png", mimeType: "image/png", buffer: PNG.sync.write(png) });
  await page.getByRole("button", { name: "アイコンを保存" }).click();
  await expect(profile.locator(".initials img")).toHaveJSProperty("naturalWidth", 128);
  await expect(page.locator("#account-controls .account-avatar .profile-plan-badge")).toBeVisible();
  await page.addStyleTag({ url: "/live/release-notice.css" });
  await profile.evaluate((el) => el.setAttribute("data-release-available", ""));
  expect(await profile.evaluate((el) => getComputedStyle(el, "::after").content)).not.toBe("none");
  expect(await profile.evaluate((el) => getComputedStyle(el, "::after").zIndex)).toBe("3");
  await expect(badge).toBeVisible();
  await evidenceShot(page, "apex-badge-photo-390");

  // Reduced motion keeps aurora ring visible without spinning animation.
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await profile.evaluate((el) => getComputedStyle(el, "::before").animationName)).toBe("none");
  await expect(badge).toBeVisible();
  await page.emulateMedia({ reducedMotion: "no-preference" });

  // Narrow mobile (320px) stays within viewport without horizontal overflow.
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(profile).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  // 4. Downgrade back to Free -> aurora ring & badge vanish cleanly.
  await setPlan(page, "free", origin);
  await page.reload();
  await expect(body).toHaveAttribute("data-plan", "free");
  await expect(badge).toBeHidden();
  expect(await profile.evaluate((el) => getComputedStyle(el, "::before").content)).toBe("none");
  await capture(page, "badge-downgraded-free");
});

test("タップ反応と完了祝いは Standard・Pro・Apex で豪華になり、飛び立ち演出と動きを減らす設定を守る", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  const { ask, origin } = await setup(page, "plan-motion-tiered");
  await seedDisplay(page, { companion: "hayate", theme: "light", sky: "off" });

  // --- Standard: tap reaction & celebration ---
  await setPlan(page, "standard", origin);
  await ask("Standardプランの確認事項");
  await page.goto("/app?motion-standard#tasks");
  await expect(page.locator("#cards")).toHaveAttribute("data-todo-state", "ready");

  // Verify Takeoff trail remains unchanged (exact 12 particles).
  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      const trail = document.querySelector(".todo-trail");
      if (!trail) return;
      observer.disconnect();
      document.body.dataset.trailCount = String(trail.querySelectorAll("i").length);
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.locator("nav .home-icon").click();
  await expect(page.locator(".todo-perched-bird")).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-trail-count", "12");

  // Tap perched companion on Standard -> 8 stars burst, then auto-cleaned up.
  await page.locator(".todo-perched-react").click();
  const perchedBurst = page.locator(".todo-perched-react .todo-react-burst[data-plan='standard']");
  await expect(perchedBurst).toHaveCount(1);
  await expect(perchedBurst.locator("i.star")).toHaveCount(8);
  await expect(perchedBurst).toHaveCount(0);

  // Reply to last question on Standard -> 2 celebrate rings + 32 burst pieces.
  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      const burst = document.querySelector(".todo-confetti");
      if (!burst) return;
      observer.disconnect();
      for (const anim of burst.parentElement!.getAnimations({ subtree: true })) {
        if (anim instanceof CSSAnimation || anim instanceof CSSTransition) continue;
        anim.pause();
        anim.currentTime = 420;
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  const deck = page.locator("#cards .deck:not(.outgoing)");
  await deck.locator("textarea").fill("Standardで確認しました");
  await deck.locator("button[type=submit]").click();
  const standardConfetti = page.locator(".todo-confetti[data-plan='standard']");
  await expect(standardConfetti).toBeVisible();
  await expect(standardConfetti.locator("i.celebrate-ring")).toHaveCount(2);
  await expect(standardConfetti.locator("i")).toHaveCount(34);
  await evidenceShot(page, "standard-celebrate-390");
  await page.evaluate(() => {
    for (const anim of document.getAnimations()) {
      if (anim.playState === "paused" && !(anim instanceof CSSAnimation)) anim.play();
    }
  });
  await expect(standardConfetti).toHaveCount(0);

  // --- Pro: tap reaction & celebration ---
  await setPlan(page, "pro", origin);
  await ask("Proプランの確認事項");
  await page.goto("/app?motion-pro#todo");
  await expect(page.locator(".todo-perched-bird")).toBeVisible();

  // Tap perched companion on Pro -> smooth continuous 360deg spin without pausing upside down.
  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      const burst = document.querySelector(".todo-perched-react .todo-react-burst");
      if (!burst) return;
      observer.disconnect();
      for (const anim of document.querySelector(".todo-perched-bird")!.getAnimations()) {
        if (anim.id === "todo-companion-hop") {
          anim.pause();
          anim.currentTime = 260;
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.locator(".todo-perched-react").click();
  const perchedProBurst = page.locator(".todo-perched-react .todo-react-burst[data-plan='pro']");
  await expect(perchedProBurst).toBeVisible();
  const perchedSamples = await page.locator(".todo-perched-bird").evaluate((el) => {
    const hop = el.getAnimations().find((a) => a.id === "todo-companion-hop")!;
    const savedTime = hop.currentTime;
    const samples: { t: number; deg: number }[] = [];
    for (let t = 100; t <= 560; t += 20) {
      hop.currentTime = t;
      samples.push({ t, deg: Number.parseFloat(getComputedStyle(el).rotate) || 0 });
    }
    hop.currentTime = savedTime;
    return samples;
  });
  expect(Math.max(...perchedSamples.map((s) => s.deg))).toBeGreaterThanOrEqual(355);
  const perchedInvertedDeltas: number[] = [];
  for (let i = 1; i < perchedSamples.length; i++) {
    expect(perchedSamples[i].deg).toBeGreaterThanOrEqual(perchedSamples[i - 1].deg);
    if (perchedSamples[i].deg >= 150 && perchedSamples[i - 1].deg <= 210) {
      perchedInvertedDeltas.push(perchedSamples[i].deg - perchedSamples[i - 1].deg);
    }
  }
  expect(perchedInvertedDeltas.length).toBeGreaterThanOrEqual(2);
  expect(Math.min(...perchedInvertedDeltas)).toBeGreaterThanOrEqual(12);
  await evidenceShot(page, "pro-perched-tap-390");
  await page.evaluate(() => {
    for (const anim of document.getAnimations()) {
      if (anim.playState === "paused" && !(anim instanceof CSSAnimation)) anim.play();
    }
  });
  await expect(perchedProBurst).toHaveCount(0);

  // Pause celebration on Pro to inspect aurora rings + 42 pieces + 720deg spin.
  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      const burst = document.querySelector(".todo-confetti");
      if (!burst) return;
      observer.disconnect();
      for (const anim of burst.parentElement!.getAnimations({ subtree: true })) {
        if (anim instanceof CSSAnimation || anim instanceof CSSTransition) continue;
        anim.pause();
        anim.currentTime = 460;
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  const proDeck = page.locator("#cards .deck:not(.outgoing)");
  await proDeck.locator("textarea").fill("Proで承認します");
  await proDeck.locator("button[type=submit]").click();
  const proConfetti = page.locator(".todo-confetti[data-plan='pro']");
  await expect(proConfetti).toBeVisible();
  await expect(proConfetti.locator("i.celebrate-aurora-ring")).toHaveCount(3);
  await expect(proConfetti.locator("i.aurora-star")).toHaveCount(14);
  await expect(proConfetti.locator("i.feather")).toHaveCount(14);
  const proSpin720 = await page.locator("#todo-greeting-replay svg").evaluate((el) => {
    const anim = el.getAnimations().find((a) => a.id === "todo-celebrate");
    return (anim?.effect as KeyframeEffect)?.getKeyframes().some((k) => String(k.transform).includes("720deg"));
  });
  expect(proSpin720).toBe(true);
  await evidenceShot(page, "pro-celebrate-390");
  await page.evaluate(() => {
    for (const anim of document.getAnimations()) {
      if (anim.playState === "paused" && !(anim instanceof CSSAnimation)) anim.play();
    }
  });
  await expect(proConfetti).toHaveCount(0);

  // Tap empty Todo companion on Pro -> aurora ring + 14 sparkles, smooth continuous 360deg spin without pausing at 180deg.
  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      const burst = document.querySelector(".todo-react-burst");
      if (!burst) return;
      observer.disconnect();
      for (const anim of burst.parentElement!.getAnimations({ subtree: true })) {
        if (anim instanceof CSSAnimation || anim instanceof CSSTransition) continue;
        anim.pause();
        anim.currentTime = 260;
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.locator("#todo-greeting-replay").click();
  const tapBurst = page.locator("#todo-greeting-replay .todo-react-burst[data-plan='pro']");
  await expect(tapBurst).toBeVisible();
  await expect(tapBurst.locator("i.react-aurora-ring")).toHaveCount(1);
  await expect(tapBurst.locator("i.aurora-star")).toHaveCount(7);
  const spinSamples = await page.locator("#todo-greeting-replay .hayate-lift").evaluate((el) => {
    const hop = el.getAnimations().find((a) => a.id === "todo-companion-hop")!;
    const savedTime = hop.currentTime;
    const samples: { t: number; deg: number; y: number }[] = [];
    for (let t = 100; t <= 560; t += 20) {
      hop.currentTime = t;
      const deg = Number.parseFloat(getComputedStyle(el).rotate) || 0;
      const tr = getComputedStyle(el).translate;
      const y = tr === "none" ? 0 : Number.parseFloat(tr.split(" ")[1] ?? "0") || 0;
      samples.push({ t, deg, y });
    }
    hop.currentTime = savedTime;
    return samples;
  });
  expect(Math.max(...spinSamples.map((s) => s.deg))).toBeGreaterThanOrEqual(355);
  expect(Math.min(...spinSamples.map((s) => s.y))).toBeLessThanOrEqual(-25);
  const invertedDeltas: number[] = [];
  for (let i = 1; i < spinSamples.length; i++) {
    const prev = spinSamples[i - 1];
    const curr = spinSamples[i];
    expect(curr.deg).toBeGreaterThanOrEqual(prev.deg);
    if (curr.deg >= 150 && prev.deg <= 210) {
      invertedDeltas.push(curr.deg - prev.deg);
    }
  }
  expect(invertedDeltas.length).toBeGreaterThanOrEqual(2);
  expect(Math.min(...invertedDeltas)).toBeGreaterThanOrEqual(12);
  await evidenceShot(page, "pro-tap-390");
  await page.evaluate(() => {
    for (const anim of document.getAnimations()) {
      if (anim.playState === "paused" && !(anim instanceof CSSAnimation)) anim.play();
    }
  });
  await expect(tapBurst).toHaveCount(0);

  // --- Apex: celebration (4 apex rings + 14 apex-star + 1080deg spin) & smooth 720deg double spin-hop ---
  await setPlan(page, "apex", origin);
  await ask("Apexプランの確認事項");
  await page.goto("/app?motion-apex#todo");
  await expect(page.locator(".todo-perched-bird")).toBeVisible();

  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      const burst = document.querySelector(".todo-confetti");
      if (!burst) return;
      observer.disconnect();
      for (const anim of burst.parentElement!.getAnimations({ subtree: true })) {
        if (anim instanceof CSSAnimation || anim instanceof CSSTransition) continue;
        anim.pause();
        anim.currentTime = 520;
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  const apexDeck = page.locator("#cards .deck:not(.outgoing)");
  await apexDeck.locator("textarea").fill("Apexで承認します");
  await apexDeck.locator("button[type=submit]").click();
  const apexConfetti = page.locator(".todo-confetti[data-plan='apex']");
  await expect(apexConfetti).toBeVisible();
  await expect(apexConfetti.locator("i.celebrate-apex-ring")).toHaveCount(4);
  await expect(apexConfetti.locator("i.apex-star")).toHaveCount(14);
  await expect(apexConfetti.locator("i.apex-feather")).toHaveCount(13);
  const apexSpin1080 = await page.locator("#todo-greeting-replay svg").evaluate((el) => {
    const anim = el.getAnimations().find((a) => a.id === "todo-celebrate");
    return (anim?.effect as KeyframeEffect)?.getKeyframes().some((k) => String(k.transform).includes("1080deg"));
  });
  expect(apexSpin1080).toBe(true);
  await evidenceShot(page, "apex-celebrate-390");
  await page.evaluate(() => {
    for (const anim of document.getAnimations()) {
      if (anim.playState === "paused" && !(anim instanceof CSSAnimation)) anim.play();
    }
  });
  await expect(apexConfetti).toHaveCount(0);

  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      const burst = document.querySelector(".todo-react-burst");
      if (!burst) return;
      observer.disconnect();
      for (const anim of burst.parentElement!.getAnimations({ subtree: true })) {
        if (anim instanceof CSSAnimation || anim instanceof CSSTransition) continue;
        anim.pause();
        anim.currentTime = 300;
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.locator("#todo-greeting-replay").click();
  const apexTapBurst = page.locator("#todo-greeting-replay .todo-react-burst[data-plan='apex']");
  await expect(apexTapBurst).toBeVisible();
  await expect(apexTapBurst.locator("i.react-apex-ring")).toHaveCount(2);
  await expect(apexTapBurst.locator("i.apex-star")).toHaveCount(6);
  const apexSpinSamples = await page.locator("#todo-greeting-replay .hayate-lift").evaluate((el) => {
    const hop = el.getAnimations().find((a) => a.id === "todo-companion-hop")!;
    const savedTime = hop.currentTime;
    const samples: { t: number; deg: number }[] = [];
    for (let t = 110; t <= 670; t += 20) {
      hop.currentTime = t;
      samples.push({ t, deg: Number.parseFloat(getComputedStyle(el).rotate) || 0 });
    }
    hop.currentTime = savedTime;
    return samples;
  });
  expect(Math.max(...apexSpinSamples.map((s) => s.deg))).toBeGreaterThanOrEqual(710);
  for (let i = 1; i < apexSpinSamples.length; i++) {
    expect(apexSpinSamples[i].deg).toBeGreaterThanOrEqual(apexSpinSamples[i - 1].deg);
  }
  await evidenceShot(page, "apex-tap-390");
  await page.evaluate(() => {
    for (const anim of document.getAnimations()) {
      if (anim.playState === "paused" && !(anim instanceof CSSAnimation)) anim.play();
    }
  });
  await expect(apexTapBurst).toHaveCount(0);

  // Reduced motion: tapping creates zero burst particles and zero WAAPI animations.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator("#todo-greeting-replay").click();
  await expect(page.locator(".todo-react-burst")).toHaveCount(0);
  expect(await page.locator("#todo-greeting-replay .hayate-lift").evaluate((el) => el.getAnimations().length)).toBe(0);
});

test("時間帯と天気に応じた低確率の雲海・オーロラと、鷹テイストの通過モチーフ3種が表示され可読性と動き設定を守る", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { ask, origin } = await setup(page, "sky-rare-visitors");
  await setPlan(page, "pro", origin);
  await seedDisplay(page, { companion: "hayate", theme: "auto", sky: "off" });

  // 1. Morning (06:30): low roll reveals Sea of Clouds + wing-plane, crested mini-hawks & winged Taka balloon.
  await page.clock.install({ time: new Date(2026, 11, 24, 6, 30) });
  await page.goto("/app?sky-morning#todo");
  const sky = page.locator("#mobile-sky");
  await expect(sky).toHaveAttribute("data-light", "morning");
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { takaMobileSky: { refreshPhenomena: (r?: number) => unknown } }).takaMobileSky.refreshPhenomena(0.05));
  await expect(sky).toHaveAttribute("data-rare-sky", "sea-of-clouds");
  await expect(sky.locator(".mobile-sky__sea-of-clouds")).toBeVisible();
  await expect(sky.locator(".mobile-sky__aurora")).toBeHidden();
  expect(await sky.locator(".mobile-sky__sea-of-clouds").evaluate((el) => getComputedStyle(el).stroke)).toBe("none");

  // Spawn all 3 visitors in morning sea-of-clouds sky and freeze mid-flight for verification.
  await page.evaluate(() => {
    const api = (window as unknown as { takaMobileSky: { spawnVisitor: (k: string, d: number) => HTMLElement | null } }).takaMobileSky;
    const plane = api.spawnVisitor("plane", 1);
    const birds = api.spawnVisitor("birds", -1);
    const balloon = api.spawnVisitor("balloon", 1);
    for (const [node, time] of [[plane, 3600], [birds, 4400], [balloon, 12800]] as const) {
      if (!node) continue;
      for (const anim of node.getAnimations()) {
        anim.pause();
        anim.currentTime = time;
      }
    }
  });
  await expect(sky.locator(".sky-visitor--plane")).toBeVisible();
  await expect(sky.locator(".sky-visitor--birds")).toBeVisible();
  await expect(sky.locator(".sky-visitor--balloon")).toBeVisible();
  expect(await sky.locator(".sky-visitor--plane").evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
  expect(await sky.locator(".sky-visitor--balloon").evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
  expect((await sky.locator(".sky-visitor--plane svg").boundingBox())!.width).toBeGreaterThanOrEqual(100);
  expect((await sky.locator(".sky-visitor--birds svg").boundingBox())!.width).toBeGreaterThanOrEqual(70);
  expect((await sky.locator(".sky-visitor--balloon svg").boundingBox())!.width).toBeGreaterThanOrEqual(40);
  // Daytime hides night-only beacons and lantern glow.
  await expect(sky.locator(".sky-visitor--plane .sky-plane-beacon")).toBeHidden();
  await expect(sky.locator(".sky-visitor--balloon .sky-balloon-glow")).toBeHidden();
  await expect(sky.locator(".sky-visitor--balloon .sky-balloon-beacon")).toBeHidden();
  await evidenceShot(page, "sky-taka-morning-visitors-390");

  // High roll clears Sea of Clouds.
  await page.evaluate(() => (window as unknown as { takaMobileSky: { refreshPhenomena: (r?: number) => unknown } }).takaMobileSky.refreshPhenomena(0.5));
  await expect(sky).not.toHaveAttribute("data-rare-sky");

  // 2. Daytime (12:00): even roll 0 produces neither Sea of Clouds nor Aurora; Taka daytime palette applies; unknown visitor kind is rejected.
  await page.clock.setFixedTime(new Date(2026, 11, 24, 12, 0));
  const unknownSpawned = await page.evaluate(() => {
    const api = (window as unknown as {
      takaMobileSky: {
        clearVisitors: () => void;
        updateLight: () => void;
        refreshPhenomena: (r?: number) => unknown;
        spawnVisitor: (k: string, d: number) => HTMLElement | null;
      };
    }).takaMobileSky;
    api.clearVisitors();
    api.updateLight();
    api.refreshPhenomena(0);
    const bad = api.spawnVisitor("ufo", 1) !== null;
    const plane = api.spawnVisitor("plane", 1);
    const birds = api.spawnVisitor("birds", -1);
    const balloon = api.spawnVisitor("balloon", 1);
    for (const [node, time] of [[plane, 3800], [birds, 4600], [balloon, 12500]] as const) {
      if (!node) continue;
      for (const anim of node.getAnimations()) {
        anim.pause();
        anim.currentTime = time;
      }
    }
    return bad;
  });
  expect(unknownSpawned).toBe(false);
  await expect(sky).toHaveAttribute("data-light", "day");
  await expect(sky).not.toHaveAttribute("data-rare-sky");
  expect(await sky.locator(".mobile-sky__visitors").evaluate((el) => getComputedStyle(el).getPropertyValue("--sky-plane-line").trim())).toBe("#1850b8");
  await expect(sky.locator(".sky-visitor--plane")).toBeVisible();
  await expect(sky.locator(".sky-visitor--birds")).toBeVisible();
  await expect(sky.locator(".sky-visitor--balloon")).toBeVisible();
  await evidenceShot(page, "sky-taka-day-visitors-390");

  // 2b. Evening (17:30): dusk palette applies to visitors.
  await page.clock.setFixedTime(new Date(2026, 11, 24, 17, 30));
  await page.evaluate(() => {
    (window as unknown as { takaMobileSky: { updateLight: () => void } }).takaMobileSky.updateLight();
  });
  await expect(sky).toHaveAttribute("data-light", "evening");
  expect(await sky.locator(".mobile-sky__visitors").evaluate((el) => getComputedStyle(el).getPropertyValue("--sky-plane-line").trim())).toBe("#5d437d");
  await evidenceShot(page, "sky-taka-evening-visitors-390");

  // 3. Night (22:00) empty Todo: low roll reveals Aurora + night wing-plane & glowing Taka balloon with blinking beacons.
  await page.clock.setFixedTime(new Date(2026, 11, 24, 22, 0));
  await page.evaluate(() => {
    const api = (window as unknown as {
      takaMobileSky: {
        updateLight: () => void;
        clearVisitors: () => void;
        refreshPhenomena: (r?: number) => unknown;
        spawnVisitor: (k: string, d: number) => HTMLElement | null;
      };
    }).takaMobileSky;
    api.clearVisitors();
    api.updateLight();
    api.refreshPhenomena(0.05);
    const plane = api.spawnVisitor("plane", 1);
    const balloon = api.spawnVisitor("balloon", -1);
    for (const [node, time] of [[plane, 4200], [balloon, 7600]] as const) {
      if (!node) continue;
      for (const anim of node.getAnimations()) {
        anim.pause();
        anim.currentTime = time;
      }
    }
  });
  await expect(sky).toHaveAttribute("data-light", "night");
  await expect(sky).toHaveAttribute("data-rare-sky", "aurora");
  await expect(sky.locator(".mobile-sky__aurora")).toBeVisible();
  expect(await sky.locator(".mobile-sky__aurora").evaluate((el) => getComputedStyle(el).stroke)).toBe("none");
  await expect(sky.locator(".sky-visitor--plane .sky-plane-beacon")).toBeVisible();
  await expect(sky.locator(".sky-visitor--balloon .sky-balloon-glow")).toBeVisible();
  await expect(sky.locator(".sky-visitor--balloon .sky-balloon-beacon")).toBeVisible();
  await evidenceShot(page, "sky-taka-night-visitors-390");

  // 4. Night Todo card over Aurora sky + active visitors keeps text contrast readable and pauses visitor animations when a dialog opens.
  await ask("オーロラの夜の確認事項");
  await page.goto("/app?sky-night-card#todo");
  await expect(sky).toHaveAttribute("data-light", "night");
  await page.evaluate(() => {
    const api = (window as unknown as {
      takaMobileSky: {
        refreshPhenomena: (r?: number) => unknown;
        spawnVisitor: (k: string, d: number) => HTMLElement | null;
      };
    }).takaMobileSky;
    api.refreshPhenomena(0.05);
    const plane = api.spawnVisitor("plane", 1);
    const balloon = api.spawnVisitor("balloon", -1);
    for (const [node, time] of [[plane, 4200], [balloon, 8200]] as const) {
      if (!node) continue;
      for (const anim of node.getAnimations()) {
        anim.pause();
        anim.currentTime = time;
      }
    }
  });
  await expect(sky).toHaveAttribute("data-rare-sky", "aurora");
  await readable(page.locator("#cards .deck .card h1"));
  await evidenceShot(page, "sky-taka-night-card-390");

  // Opening a modal dialog pauses infinite CSS visitor animations and resumes them on close.
  await page.locator("#profile").click();
  await page.locator("#settings-menu [data-ask-companion]").click();
  const dialog = page.locator("dialog.hayate-ask[open]");
  await expect(dialog).toBeVisible();
  expect(await sky.locator(".sky-plane-prop").evaluate((el) => getComputedStyle(el).animationPlayState)).toBe("paused");
  expect(await sky.locator(".sky-balloon-sway").evaluate((el) => getComputedStyle(el).animationPlayState)).toBe("paused");
  await dialog.locator('header button[aria-label="閉じる"]').click();
  await expect(dialog).toHaveCount(0);
  expect(await sky.locator(".sky-plane-prop").evaluate((el) => getComputedStyle(el).animationPlayState)).toBe("running");
  expect(await sky.locator(".sky-balloon-sway").evaluate((el) => getComputedStyle(el).animationPlayState)).toBe("running");

  // Reduced motion: clears moving visitors and refuses to spawn plane/birds/balloon, while static aurora remains.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(sky.locator(".sky-visitor")).toHaveCount(0);
  const spawnedUnderReduced = await page.evaluate(() => {
    const api = (window as unknown as { takaMobileSky: { spawnVisitor: (k: string, d: number) => HTMLElement | null } }).takaMobileSky;
    return [api.spawnVisitor("plane", 1), api.spawnVisitor("birds", -1), api.spawnVisitor("balloon", 1)].some(Boolean);
  });
  expect(spawnedUnderReduced).toBe(false);
  await expect(sky.locator(".mobile-sky__aurora")).toBeVisible();
  await expect(sky.locator(".mobile-sky__aurora-band-a").first()).toHaveCSS("animation-name", "none");
  await expect(sky.locator(".mobile-sky__aurora-band-a").nth(1)).toHaveCSS("animation-name", "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  // Weather=snow clears Aurora and active visitors cleanly.
  await page.evaluate(() => {
    const api = (window as unknown as {
      takaMobileSky: {
        refreshPhenomena: (r?: number) => unknown;
        spawnVisitor: (k: string, d: number) => HTMLElement | null;
      };
    }).takaMobileSky;
    api.spawnVisitor("balloon", 1);
    const el = document.querySelector("#mobile-sky") as HTMLElement;
    el.dataset.weather = "snow";
    api.refreshPhenomena(0.01);
  });
  await expect(sky).not.toHaveAttribute("data-rare-sky");
  await expect(sky.locator(".sky-visitor")).toHaveCount(0);

  // Desktop viewport (>800px) clears visitors and hides #mobile-sky cleanly.
  await page.evaluate(() => {
    const el = document.querySelector("#mobile-sky") as HTMLElement;
    el.dataset.weather = "off";
    (window as unknown as { takaMobileSky: { spawnVisitor: (k: string, d: number) => HTMLElement | null } }).takaMobileSky.spawnVisitor("plane", 1);
  });
  await expect(sky.locator(".sky-visitor")).toHaveCount(1);
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(sky).toBeHidden();
  await expect(sky.locator(".sky-visitor")).toHaveCount(0);
});
