import { expect, test, type Page } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { seedDisplay } from "./contrast";
import { setup, capture } from "./workflow";
import { authenticate, confirmPolicies, localOrigin } from "./task-client";

const center = "#todo-greeting-replay .hayate-lift svg";
const card = ".deck:not(.outgoing) .todo-perched-bird";
const orb = "nav .home-icon .bird";
const menu = "#settings-menu";
const traveler = ".settings-traveler";
const up = ".settings-up";

async function trip(page: Page, source: string, name: string, section = "account") {
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await expect(page.locator(source)).toBeVisible();
  await capture(page, name + "-before");
  await page.locator("#profile").click();
  const link = page.locator(menu + ` a[href="#${section}"]`);
  await expect(link).toBeVisible();
  // Compare geometry in the very same frame: the empty-state bird floats.
  const start = await link.evaluate((a: HTMLAnchorElement, selector) => {
    const box = document.querySelector(selector)!.getBoundingClientRect();
    a.click();
    const flight = document
      .querySelector(".settings-traveler")!
      .getBoundingClientRect();
    return {
      x: flight.left + flight.width / 2 - box.left - box.width / 2,
      y: flight.top + flight.height / 2 - box.top - box.height / 2,
      size: flight.height - box.height,
      birds: document.querySelectorAll(".settings-traveler").length,
      opacity: getComputedStyle(document.querySelector("[data-settings-companion-anchor]")!)
        .opacity,
    };
  }, source);
  for (const n of [start.x, start.y, start.size])
    expect(Math.abs(n)).toBeLessThan(2);
  expect(start.birds).toBe(1);
  expect(start.opacity).toBe("0");
  await expect(page.locator(traveler)).toHaveCount(0);
  await expect(page.locator("[data-settings-companion-anchor]")).toBeVisible();
  await expect(page.locator(orb)).toBeHidden();
  await expect(page.locator(section === "display" ? ".companion-picker" : ".profile-editor")).toBeVisible();
  await capture(page, name + "-landed");
  await page.locator(up).click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-settings-flight",
    "out",
  );
  await expect(
    page.locator(source === center ? "#todo-greeting-replay" : source),
  ).toHaveCSS("opacity", "0");
  const navigationAboveSheet = await page.evaluate(() => {
    const z = (selector: string) =>
      Number(getComputedStyle(document.querySelector(selector)!).zIndex);
    return z("body > header") > z(".settings-departure");
  });
  expect(navigationAboveSheet).toBe(true);
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await expect(page.locator(traveler + ", .settings-departure")).toHaveCount(0);
  await expect(page.locator(source)).toBeVisible();
  await expect(page.locator(menu)).toBeHidden();
  await expect(page.locator("#profile")).toBeFocused();
  await capture(page, name + "-returned");
}

test("中央とカード上のハヤテから着地し、メニューを開かず元の画面に戻る", async ({
  page,
}) => {
  const { ask } = await setup(page, "meadow");
  await page.goto("/app?landing#todo");
  await expect(page.locator(center)).toBeVisible();
  await expect(page.locator("#cards")).toHaveAttribute(
    "data-todo-state",
    "ready",
  );
  await trip(page, center, "center");
  await ask("イベントのお知らせを確認");
  await page.reload();
  await expect(page.locator(card)).toBeVisible();
  await trip(page, card, "card");
  await page.locator('nav a[href="#tasks"]').click();
  await trip(page, orb, "orb");
  await trip(page, orb, "display-arrows", "display");
  await expect(page).toHaveURL(/#tasks$/);
});

test("動きを減らしても設定を行き来でき、プロフィール変更を反映してPCでも使える", async ({
  page,
}) => {
  await setup(page, "maple");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/app?landing#tasks");
  // Observe even a transient flight. Waiting for a count of zero alone also
  // succeeds when an unwanted animation has simply run to completion.
  await page.evaluate(() => {
    new MutationObserver((records) => {
      for (const record of records)
        for (const el of record.addedNodes)
          if (el instanceof Element && el.matches(".settings-traveler"))
            document.body.dataset.unexpectedFlight = "yes";
    }).observe(document.body, { childList: true });
  });
  for (const key of [
    "plan",
    "projects",
    "agents",
    "notifications",
    "integrations",
    "instructions",
    "display",
    "account",
  ]) {
    await page.locator("#profile").click();
    await page.locator(menu + ' a[href="#' + key + '"]').click();
    await expect(page.locator("[data-settings-companion-anchor]")).toBeVisible();
    expect(
      await page.locator("body").getAttribute("data-unexpected-flight"),
    ).toBeNull();
    if (key === "agents")
      await expect(page.locator(".agent-summary").first()).toBeVisible();
    if (key === "notifications")
      await expect(page.locator("#notices input:visible").first()).toBeVisible();
    if (key === "account") break;
    await capture(page, key + "-mobile");
    await page.locator(up).click();
    await expect(page).toHaveURL(/#tasks$/);
    await expect(page.locator(menu)).toBeHidden();
  }
  const profile = page.locator(".profile-editor");
  await profile.locator("summary").click();
  await profile.getByLabel("名前").fill("青空");
  await profile.getByRole("button", { name: "名前を保存" }).click();
  await expect(profile.locator("summary strong")).toHaveText("青空");
  await expect(page.locator("#profile-name")).toHaveText("青空");
  await expect(page.locator(".taka-toast")).toContainText("名前を保存しました。");
  await capture(page, "profile");
  await profile.locator("summary").click();
  await page.setViewportSize({ width: 320, height: 640 });
  await capture(page, "compact");
  const routing = page
    .locator("#account-controls summary")
    .filter({ hasText: "ざっくり依頼" });
  await routing.click();
  const toggle = page.getByRole("switch", {
    name: "ハヤテに自動で割り振ってもらう",
  });
  await toggle.check();
  await expect(routing).toContainText("オン");
  await routing.click();
  await page
    .locator("#account-controls summary")
    .filter({ hasText: "同意履歴" })
    .click();
  await expect(page.locator(".account-history a")).toHaveCount(2);
  await page.locator(".account-history a").last().scrollIntoViewIfNeeded();
  await expect(page.locator(up)).toBeInViewport();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator("#page-settings aside")).toBeVisible();
  await page.evaluate(() => scrollTo(0, 0));
  await capture(page, "account-desktop");
  await page.goBack();
  await expect(page).toHaveURL(/#tasks$/);
  await expect(page.locator(menu)).toBeHidden();
});

test("アカウント取得は本人の同意後だけ許可し、通信失敗時に再試行できる", async ({
  page,
}) => {
  const endpoint = "/api/account/settings";
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.246" });
  expect((await page.request.get(endpoint)).status()).toBe(401);
  await authenticate(page, "clouds@example.test");
  expect((await page.request.get(endpoint)).status()).toBe(403);
  await confirmPolicies(page);
  expect(
    (
      await page.request.get(endpoint, {
        headers: { Authorization: "Bearer test" },
      })
    ).status(),
  ).toBe(401);
  const response = await page.request.get(endpoint);
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  const settings = await response.json();
  expect(settings.iconRevision).toBeNull();
  expect(Object.keys(settings).sort()).toEqual([
    "boardId",
    "email",
    "history",
    "iconRevision",
    "keys",
    "name",
    "plan",
  ]);
  await page.route("**" + endpoint, (route) => route.fulfill({ status: 503 }), {
    times: 1,
  });
  await page.addInitScript(() =>
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark" })),
  );
  await page.goto("/app#account");
  await page.getByRole("button", { name: "再読み込み" }).click();
  await expect(page.locator(".profile-editor")).toContainText(
    "clouds@example.test",
  );
  await capture(page, "account-night");
  await page.locator(up).click();
  await expect(page).toHaveURL(/#todo$/);
  await expect(page.locator(traveler)).toHaveCount(0);
  await expect(page.locator(menu)).toBeHidden();
});

async function holdCard(page: Page, name: string) {
  const { ask } = await setup(page, name);
  await ask("今朝届いた確認");
  let release!: () => void;
  const hold = new Promise<void>((done) => { release = done; });
  await page.route("**/api/tasks/board", async (route) => {
    await hold;
    await route.continue();
  }, { times: 1 });
  return release;
}

test("設定中に取得が終わったTodoへ戻ると新しいカードに着く", async ({
  page,
}) => {
  const release = await holdCard(page, "meadow-arrival");
  try {
    await page.goto("/app?loading#todo");
    await expect(page.locator("#page-todo")).toHaveAttribute(
      "data-todo-loading",
      "",
    );
    await page.locator("#profile").click();
    await page.locator(menu + ' a[href="#account"]').click();
    await expect(page.locator(".profile-editor")).toBeVisible();
  } finally {
    release();
  }
  await expect(page.locator(card)).toHaveCount(1);
  await expect(page.locator(traveler)).toHaveCount(0);
  await page.evaluate(() => {
    // Read the final translation before the animated layer is discarded.
    new MutationObserver((records, observer) => {
      for (const entry of records)
        for (const node of entry.removedNodes) {
          if (
            !(node instanceof HTMLElement) ||
            !node.matches(".settings-traveler")
          )
            continue;
          const xy = node.style.transform.match(
            /translate3d\(([\d.]+)px,\s*([\d.]+)px/,
          );
          document.body.dataset.lastLanding = xy?.slice(1, 3).join(",") ?? "";
          observer.disconnect();
        }
    }).observe(document.body, { childList: true });
  });
  await page.locator(up).click();
  await expect(page).toHaveURL(/#todo$/);
  await expect(page.locator(traveler)).toHaveCount(0);
  await expect(page.locator(menu)).toBeHidden();
  await expect(page.locator(card)).toBeVisible();
  const delta = await page.locator(card).evaluate((el) => {
    const [x, y] = document.body.dataset.lastLanding!.split(",").map(Number);
    const box = el.getBoundingClientRect();
    return Math.hypot(
      x - box.left - box.width / 2,
      y - box.top - box.height / 2,
    );
  });
  expect(delta).toBeLessThan(8);
  await expect(
    page.locator("#account-controls, .settings-traveler, .todo-flight-stage"),
  ).toHaveCount(0);
});

test("取得待ちで設定を往復すると進行方向を向き、オーブを経由せず旋回を再開する", async ({ page }) => {
  const release = await holdCard(page, "meadow-still-loading");
  const stage = page.locator(".todo-flight-stage");
  try {
    await page.goto("/app?settings-orbit#todo");
    await expect(stage).toHaveAttribute("data-phase", "orbit");
    await expect(stage.locator('[data-facing="right"]')).toHaveAttribute("src", "/brand/hayate-profile.svg");

    // Record every change, including a second launch that would already be
    // gone by the time we see the orbit again.
    const trip = await page.evaluateHandle(() => {
      const turns = new Set<string>();
      const phases: string[] = [];
      const observer = new MutationObserver((records) => {
        for (const { target } of records) {
          if (!(target instanceof HTMLElement)) continue;
          if (target.matches(".settings-traveler"))
            turns.add(document.body.dataset.settingsFlight + "-" + target.dataset.facing);
          if (target.matches(".todo-flight-stage")) phases.push(target.dataset.phase!);
        }
      });
      observer.observe(document.body, {
        attributes: true, subtree: true, attributeFilter: ["data-facing", "data-phase"],
      });
      return { turns, phases, observer };
    });
    await page.locator("#profile").click();
    await page.locator('#settings-menu a[href="#agents"]').click();
    await expect(page).toHaveURL(/#agents$/);
    await expect(page.locator(".settings-traveler, .todo-flight-stage")).toHaveCount(0);
    await page.locator(up).click();
    await expect(page).toHaveURL(/#todo$/);
    await expect(page.locator(traveler)).toHaveCount(0);
    await expect(stage).toHaveAttribute("data-phase", "orbit");
    await expect(page.locator("#cards")).toHaveAttribute("aria-busy", "true");
    const result = await trip.evaluate(({ turns, phases, observer }) => {
      observer.disconnect();
      return { turns: [...turns], phases };
    });
    expect(result.turns).toEqual(expect.arrayContaining(["in-right", "out-left"]));
    expect(result.turns).not.toContain("in-left");
    expect(result.turns).not.toContain("out-right");
    expect(result.phases).toContain("orbit");
    expect(result.phases).not.toContain("launch");
  } finally {
    release();
  }
  await expect(page.locator(card)).toBeVisible();
  await expect(stage).toHaveCount(0);
});

test("設定から戻る直前にカードが届いても、座標が飛ばず逆を向かない", async ({ page }) => {
  const release = await holdCard(page, "meadow-late-arrival");
  const bird = page.locator(traveler);
  const location = () => bird.evaluate(el => {
    const box = el.getBoundingClientRect();
    return [box.left + box.width / 2, box.top + box.height / 2];
  });
  try {
    await page.goto("/app?late-arrival#todo");
    await expect(page.locator(".todo-flight-stage")).toHaveAttribute("data-phase", "orbit");
    await page.locator("#profile").click();
    await page.locator('#settings-menu a[href="#agents"]').click();
    await expect(page).toHaveURL(/#agents$/);
    await expect(bird).toHaveCount(0);

    // Advance the return just past three quarters before delivering the card.
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 2000);
    await page.locator(up).evaluate(el => (el as HTMLElement).click());
    await expect(page.locator("body")).toHaveAttribute("data-settings-flight", "out");
    await page.clock.runFor(512);
    await expect(bird).toHaveAttribute("data-facing", "left");
    const [x, y] = await location();
    await capture(page, "settings-return-loading", "allow");
    release();
    await expect(page.locator(card)).toHaveCount(1);
    await page.clock.runFor(16);
    const [nextX, nextY] = await location();
    expect(Math.hypot(nextX - x, nextY - y)).toBeLessThan(24);
    await page.clock.runFor(192);
    await expect(bird).toHaveAttribute("data-facing", "left");
    await capture(page, "settings-return-card", "allow");
    await page.clock.runFor(80);
    await expect(bird).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.locator(card)).toBeVisible();
});

test("オーブへの帰還中に設定に入り、途中でタップしても前の相棒が残らない", async ({ page }) => {
  await setup(page, "meadow-takeover");
  await page.goto("/app?settings-takeover#todo");
  await expect(page.locator(center)).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  // Hold the outgoing bird halfway, independent of the test runner's speed.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const stage = document.querySelector('.todo-flight-stage[data-phase="return"]');
      if (!stage) return;
      observer.disconnect();
      for (const animation of stage.getAnimations({ subtree: true })) {
        animation.pause();
        animation.currentTime = Number(animation.effect!.getTiming().duration) / 2;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await page.locator('nav a[href="#tasks"]').click();
  const returning = page.locator('.todo-flight-stage[data-phase="return"] .todo-flight-bird');
  const jump = await returning.evaluate((bird) => {
    const source = bird.getBoundingClientRect();
    // A history navigation can take over mid-flight. Opening the menu first
    // would intentionally stop the flight when its dialog receives focus.
    history.pushState(null, "", "#agents");
    window.dispatchEvent(new PopStateEvent("popstate"));
    const start = document.querySelector(".settings-traveler")!.getBoundingClientRect();
    document.querySelector("#profile")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    return Math.hypot(
      start.left + start.width / 2 - source.left - source.width / 2,
      start.top + start.height / 2 - source.top - source.height / 2,
    );
  });
  expect(jump).toBeLessThan(2);
  await expect(page.locator(".settings-traveler, .todo-flight-stage")).toHaveCount(0);
  await expect(page.locator("[data-settings-companion-anchor]")).toHaveCSS("opacity", "1");
  await expect(page.locator(orb)).toBeHidden();
});

test("スマホとPCでメニューは左のアイコンだけを表示し、一覧の追加位置を揃える", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { agent } = await setup(page, "settings-actions");
  await seedDisplay(page, { theme: "light" });
  await page.goto("/app?actions#tasks");
  const response = await page.request.get("/api/release");
  expect(response.ok()).toBe(true);
  const release = await response.json();
  const meta = page.locator('meta[name="taka-release"]');
  const listener = page.locator('script[src="/live/release-notice.js"]');
  const releaseTag = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(
    process.env.TAKA_RELEASE_VERSION ?? "",
  )
    ? process.env.TAKA_RELEASE_VERSION!
    : null;
  if (release) {
    expect(release).toEqual({
      sequence: Number(process.env.GITHUB_RUN_NUMBER),
      revision: process.env.GITHUB_SHA?.slice(0, 16),
      ...(releaseTag ? { version: releaseTag } : {}),
    });
    await expect(meta).toHaveAttribute("content", release.sequence + ":" + release.revision);
    await expect(listener).toHaveCount(1);
  } else {
    await expect(meta).toHaveCount(0);
    await expect(listener).toHaveCount(0);
  }
  const expectedVersion = releaseTag
    ? `バージョン ${releaseTag}`
    : release
      ? new RegExp(`^バージョン \\d{4}\\.\\d{2}\\.\\d{2}（ビルド ${release.sequence}）$`)
      : "バージョン 開発版";
  const profile = page.locator("#profile");
  const popup = page.locator(menu);
  const settings = page.locator("#settings-content");
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    let projectButton: { x: number; y: number; width: number; height: number } | undefined;
    for (const [section, label, count] of [
      ["projects", "プロジェクト", 0],
      ["agents", "エージェント", 1],
    ] as const) {
      await profile.click();
      await expect(popup).toBeVisible();
      expect(await popup.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= document.documentElement.clientWidth;
      })).toBe(true);
      const version = popup.locator(".board-version");
      await expect(version).toBeInViewport({ ratio: 1 });
      await expect(version).toHaveText(expectedVersion);
      const links = popup.getByRole("link");
      const personal = ["アカウント設定", "通知設定", "表示と振動", "外部連携", "AIへの指示"];
      const management = ["使用量", "プラン・お支払い", "プロジェクト管理", "AIエージェント管理"];
      const items = [...personal, ...management, "ログアウト"];
      const menuItems = width <= 800
        ? [...personal, "ハヤテに聞く", ...management, "ログアウト"]
        : items;
      await expect(popup.locator(".preferences-list :is(a,button):visible")).toHaveText(menuItems);
      for (const [name, entries] of [["個人設定", personal], ["ボード管理", management]] as const) {
        const group = popup.getByRole("group", { name });
        await expect(group.getByRole("link")).toHaveText(entries);
        await expect(group).toHaveCSS("border-bottom-style", "solid");
        await expect(group.getByText(name)).toBeVisible();
      }
      expect(await links.evaluateAll(nodes => nodes.every(node =>
        node.getBoundingClientRect().height >= 44,
      ))).toBe(true);
      await expect(links.locator("svg:only-child")).toHaveCount(personal.length + management.length);
      if (section === "projects") await capture(page, "menu-" + width);
      await popup.locator('a[href="#' + section + '"]').click();
      await expect(settings.locator("h1")).toHaveText(
        section === "projects" ? "プロジェクト管理" : "AIエージェント管理",
      );
      if (width === 1280) {
        const sidebar = page.locator("#page-settings aside");
        await expect(sidebar.locator(".preferences-list :is(a,button)")).toHaveText(items);
        await expect(sidebar.locator('[aria-current="page"]')).toHaveAttribute("href", "#" + section);
        const sidebarVersion = sidebar.locator(".board-version");
        await expect(sidebarVersion).toBeInViewport({ ratio: 1 });
        await expect(sidebarVersion).toHaveText(expectedVersion);
        if (section === "projects") await capture(page, "settings-sidebar-1280");
      }
      const add = settings.getByRole("button", { name: label + "を追加" });
      await expect(add).toBeEnabled();
      await expect(add).toHaveText("");
      await expect(add.locator("svg")).toBeVisible();
      await expect(add).toHaveAttribute("title", label + "を追加");
      const title = settings.getByRole("heading", { level: 2 });
      await expect(title).toHaveText(label + "一覧 " + count);
      await expect(add).toBeInViewport({ ratio: 1 });
      const box = (await add.boundingBox())!;
      const heading = (await title.boundingBox())!;
      expect(box).toMatchObject({ width: 44, height: 44 });
      expect(box.x).toBeGreaterThan(heading.x + heading.width);
      const centerOffset = box.y + box.height / 2 - (heading.y + heading.height / 2);
      expect(Math.abs(centerOffset)).toBeLessThan(2);
      if (section === "projects") {
        projectButton = box;
        await expect(settings.getByText("プロジェクトはまだありません。")).toBeVisible();
      } else {
        expect(box).toEqual(projectButton);
        await settings.locator('a[href="#mcp/' + agent.id + '"]').click();
        await expect(settings.locator(".settings-detail-head h1")).toHaveText("MCP接続設定");
        await settings.getByRole("link", { name: "AIエージェント管理に戻る" }).click();
        await expect(page).toHaveURL(/#agents$/);
        await expect(popup).toBeHidden();
      }
      await settings.locator(".settings-up").click();
      await expect(page).toHaveURL(/#tasks$/);
      await expect(popup).toBeHidden();
      await expect(profile).toHaveAttribute("aria-expanded", "false");
    }
  }
  await page.setViewportSize({ width: 320, height: 480 });
  await profile.click();
  const logout = popup.getByRole("button", { name: "ログアウト" });
  await logout.focus();
  await expect(logout).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(popup).toBeHidden();
  await expect(profile).toBeFocused();
});

test("タスク詳細からエージェントを追加し、接続設定と一覧を経て同じ詳細に戻る", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { api } = await setup(page, "settings-detail");
  const task = await api("", { title: "担当の追加を確認" }, 201);
  const detail = "/app?return#tasks/" + task.id;
  await page.goto(detail);
  await expect(page.locator("#w02")).toContainText(task.title);
  await page.locator("#profile").click();
  await page.locator('#settings-menu a[href="#agents"]').click();
  await page.getByRole("button", { name: "エージェントを追加" }).click();
  const editor = page.getByRole("dialog", { name: "エージェントを追加" });
  await editor.getByLabel("エージェント名").fill("確認用エージェント");
  await editor.getByRole("button", { name: "追加", exact: true }).click();
  await expect(page.locator("#settings-content h1")).toHaveText("MCP接続設定");
  await page.locator(up).click();
  await expect(page).toHaveURL(/#agents$/);
  await expect(page.locator(".s-list-heading h2")).toHaveText("エージェント一覧 2");
  await page.locator(up).click();
  await expect(page).toHaveURL(detail);
  await expect(page.locator("#w02")).toContainText(task.title);
  await expect(page.locator(menu)).toBeHidden();
});

test.describe("スマホの共通の空", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("相棒の飛行と背景の移動は片方を止めてもそれぞれ完了できる", async ({ page }) => {
    await setup(page, "independent-flight");
    await page.goto("/app?independent#todo");
    await expect(page.locator(center)).toBeVisible();
    await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
    await page.locator("#profile").click();

    // Freeze the bird's animation frames. The browser still runs the landscape.
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 2000);
    await page.locator(menu + ' a[href="#account"]').evaluate(el => (el as HTMLElement).click());
    const body = page.locator("body");
    await expect(body).toHaveAttribute("data-settings-flight", "in");
    await expect(body).not.toHaveAttribute("data-settings-scene");
    await expect(page.locator(traveler)).toHaveCount(1);
    await expect(page.locator(".mobile-sky__clouds")).toHaveCSS("translate", "0px -25%");
    await page.clock.runFor(1300);
    await expect(page.locator(traveler)).toHaveCount(0);

    // On return pause the scenery instead. Landing cannot dismiss or restart it.
    await page.locator(up).evaluate(el => (el as HTMLElement).click());
    const slide = await page.locator(".settings-departure").evaluateHandle(el => {
      const animation = el.getAnimations()[0];
      animation.pause();
      return animation;
    });
    const bubble = page.locator(".hayate-bubble");
    // The bird crosses the text area in the middle of the return.
    expect(await bubble.evaluate(el => {
      const reveal = el.getAnimations()[0];
      reveal.currentTime = Number(reveal.effect!.getTiming().duration) * .7;
      return getComputedStyle(el).opacity;
    })).toBe("0");
    await page.clock.runFor(1300);
    await expect(page.locator(traveler)).toHaveCount(0);
    expect(await body.getAttribute("data-settings-scene")).toBe("out");
    await slide.evaluate(animation => animation.finish());
    await expect(page.locator(".settings-departure")).toHaveCount(0);
    await expect(bubble).toHaveCSS("opacity", "1");
    await expect(page.locator(center)).toBeVisible();
  });

  test("アカネが設定とTodoを往復しても同じ空を使い、設定では太陽を隠す", async ({ page }) => {
    await setup(page, "akane-shared-sky");
    await seedDisplay(page, {
      companion: "akane", theme: "light", sky: "off",
    });
    await page.goto("/app?continuous#todo");
    await expect(page.locator(center)).toBeVisible();
    await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
    const sky = await page.locator("#mobile-sky").elementHandle();
    const sunlight = () => sky.evaluate(el => getComputedStyle(el, "::before").opacity);
    const clouds = page.locator(".mobile-sky__clouds");
    const altitude = () => clouds.evaluate(el => getComputedStyle(el).translate);
    const initial = await altitude();
    await page.locator("#profile").click();
    await page.locator(menu + ' a[href="#account"]').click();
    await expect(page.locator(traveler)).toHaveCount(0);
    await expect(page.locator(".settings-hills")).toHaveCSS("background-image", /settings-flower-field.svg/);
    await expect(page.locator(".settings-scene")).toHaveCSS("background-image", "none");
    expect(await sunlight()).toBe("0");
    expect(await altitude()).not.toBe(initial);
    await capture(page, "akane-settings", "allow");
    await page.locator(up).click();
    await expect(page.locator(traveler + " img")).toHaveAttribute("src", "/brand/akane-profile.svg");
    await expect(page.locator(traveler)).toHaveAttribute("data-facing", "left");
    if (process.env.TAKA_SCREENSHOTS) {
      await page.waitForFunction(() => document.querySelector(".settings-hills")!.getBoundingClientRect().top > innerHeight * .45);
      await capture(page, "akane-return", "allow");
    }
    await expect(page.locator(traveler)).toHaveCount(0);
    expect(await sky.evaluate(el => el === document.querySelector("#mobile-sky"))).toBe(true);
    await expect.poll(sunlight).toBe("1");
    await expect.poll(altitude).toBe(initial);
    await expect(page.locator(center)).toHaveAttribute("data-companion-id", "akane");
    await capture(page, "akane-todo", "allow");
  });

  test("縦長の表示設定へ入場直後に下部コンボボックスを操作してもクリックが抜けず、途中タップで即完了する", async ({ page }) => {
    await setup(page, "display-enter-click");
    await seedDisplay(page, { theme: "dark", sky: "forecast", region: "270000" });
    await page.route("**/api/tasks/forecast/*", (route) => route.fulfill({ status: 503 }));
    await page.goto("/app?enter-click#create");
    await expect(page.locator("#page-create")).toBeVisible();

    await page.locator("#profile").click();
    const enterState = await page.locator(menu + ' a[href="#display"]').evaluate((link: HTMLAnchorElement) => {
      link.click();
      const content = document.querySelector("#settings-content")!;
      const slide = content.getAnimations()[0];
      const frames = (slide?.effect as KeyframeEffect | null)?.getKeyframes() ?? [];
      return {
        scene: document.body.dataset.settingsScene ?? null,
        pointerEvents: getComputedStyle(content).pointerEvents,
        firstTranslate: frames[0]?.translate ?? null,
        secondTranslate: frames[1]?.translate ?? null,
      };
    });
    expect(enterState.scene).toBe("in");
    expect(enterState.pointerEvents).toBe("none");
    expect(enterState.firstTranslate).not.toBe(enterState.secondTranslate);

    const panel = page.locator("#display-settings");
    await expect(panel).toBeVisible();
    await chooseOption(panel.locator("[name=sky]"), "snow");
    await expect(panel.locator("[name=sky]")).toHaveValue("snow");

    // Return to #create and re-enter #display, then confirm mid-slide pointerdown finishes cleanly.
    await page.locator(up).click();
    await expect(page).toHaveURL(/#create$/);
    await expect(page.locator(traveler + ", .settings-departure")).toHaveCount(0);
    await page.locator("#profile").click();
    const afterSkip = await page.locator(menu + ' a[href="#display"]').evaluate((link: HTMLAnchorElement) => {
      link.click();
      document.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      return {
        scene: document.body.dataset.settingsScene ?? null,
        pointerEvents: getComputedStyle(document.querySelector("#settings-content")!).pointerEvents,
      };
    });
    expect(afterSkip.scene).toBeNull();
    expect(afterSkip.pointerEvents).toBe("auto");
  });
});

test("設定・MCP接続設定・AIへの指示詳細・タスク詳細の戻るリンクがコンパクトに統一され、右スワイプでも戻れる", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { agent, api } = await setup(page, "unified-back-nav");
  const task = await api("", { title: "戻るボタン統一確認タスク" }, 201);

  const expectCompactBackLink = async (
    selector: string,
    label: string,
  ) => {
    const btn = page.locator(selector).first();
    await expect(btn, `${label}: visible`).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(btn, `${label}: transparent resting link surface`).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const info = await btn.evaluate((el) => {
      const path = el.querySelector("svg path")?.getAttribute("d") || "";
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        path,
        left: rect.left,
        width: rect.width,
        height: rect.height,
        borderWidth: parseFloat(style.borderTopWidth),
        shadow: style.boxShadow,
      };
    });
    expect(info.path, `${label}: must use left chevron, not upward arrow`).toBe("M15 18l-6-6 6-6");
    expect(info.height, `${label}: tap target height >= 44`).toBeGreaterThanOrEqual(44);
    expect(info.borderWidth, `${label}: compact borderless link`).toBe(0);
    expect(info.shadow, `${label}: no heavy drop shadow`).toBe("none");
    return info;
  };

  const swipeRight = async (startX: number, startY: number, dx: number, dy = 4) => {
    await page.evaluate(
      ({ sx, sy, deltaX, deltaY }) => {
        const target = document.elementFromPoint(sx, sy) || document.body;
        const base = { pointerId: 7, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true };
        target.dispatchEvent(new PointerEvent("pointerdown", { ...base, clientX: sx, clientY: sy }));
        target.dispatchEvent(new PointerEvent("pointermove", { ...base, clientX: sx + deltaX * 0.4, clientY: sy + deltaY * 0.4 }));
        target.dispatchEvent(new PointerEvent("pointermove", { ...base, clientX: sx + deltaX, clientY: sy + deltaY }));
        target.dispatchEvent(new PointerEvent("pointerup", { ...base, clientX: sx + deltaX, clientY: sy + deltaY }));
      },
      { sx: startX, sy: startY, deltaX: dx, deltaY: dy },
    );
  };

  // スマホ (390x844 ライト): AIエージェント一覧 -> MCP接続設定 -> コンパクト戻るリンク＆右スワイプで戻る
  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.goto("/app#agents");
  await expectCompactBackLink(".settings-up", "agents mobile light");
  // 詳細への遷移アイコンは右端の右向きシェブロン
  const agentRow = page.locator(".agent-summary").first();
  await expect(agentRow).toBeVisible();
  const chevronPath = await agentRow.locator(":scope > svg:last-of-type path").getAttribute("d");
  expect(chevronPath).toBe("M9 5l7 7-7 7");

  await agentRow.click();
  await expect(page.locator("#settings-content h1")).toHaveText("MCP接続設定");
  await expectCompactBackLink(".settings-up", "mcp mobile light");
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/nav-mcp-mobile-light-390.png` });
  }

  // 縦方向のスワイプでは誤って戻らないこと
  await swipeRight(160, 420, 20, 140);
  await expect(page.locator("#settings-content h1")).toHaveText("MCP接続設定");

  // 右スワイプで AIエージェント管理（一覧）へ戻れること
  await swipeRight(48, 360, 120, 6);
  await expect(page).toHaveURL(/#agents$/);

  // スマホ ダーク (390x844): MCP接続設定とAIへの指示詳細
  await seedDisplay(page, { theme: "dark", sky: "off" });
  await page.goto("/app?dark#mcp/" + agent.id);
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await expect(page.locator("#settings-content h1")).toHaveText("MCP接続設定");
  await expectCompactBackLink(".settings-up", "mcp mobile dark");
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/nav-mcp-mobile-dark-390.png` });
  }

  // 戻るリンククリック -> AIへの指示 -> タイミング詳細（読込中でも右スワイプで即戻れる）
  await page.locator(".settings-up").click();
  await expect(page).toHaveURL(/#agents$/);
  await page.goto("/app?dark#instructions");
  await expect(page.locator("#settings-content h1")).toHaveText("AIへの指示");
  await expectCompactBackLink(".settings-up", "instructions mobile dark");
  const pendingDetail: { release: (() => void) | null } = { release: null };
  await page.route("**/api/tasks/instructions?*", async (route) => {
    await new Promise<void>((resolve) => {
      pendingDetail.release = resolve;
      setTimeout(resolve, 2000);
    });
    await route.continue();
  }, { times: 1 });
  await page.locator("#board-instructions button[data-hook]").first().click();
  await expectCompactBackLink("#board-instructions .rules-back", "instructions detail back");
  await expect(page.locator("#board-instructions .rules-back")).toBeEnabled();
  await expect(page.locator("#board-instructions textarea")).toBeVisible();
  await expect(page.locator("#board-instructions .is-subview-sliding")).toHaveCount(0);
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/nav-instructions-mobile-dark-390.png` });
  }
  const detailHeadBox = (await page.locator("#board-instructions .rules-detail-head").boundingBox())!;
  await swipeRight(48, detailHeadBox.y + detailHeadBox.height / 2, 120, 6);
  await expect(page.locator("#board-instructions button[data-hook]").first()).toBeVisible();
  pendingDetail.release?.();
  await expect(page.locator("#board-instructions button[data-hook]").first()).toBeVisible();

  // プラン画面の使用量ショートカットも右端に右向きシェブロンを表示する
  await page.goto("/app?dark#plan");
  await expect(page.locator("#settings-content h1")).toHaveText("プラン・お支払い");
  await expectCompactBackLink(".settings-up", "plan mobile dark");
  const usageChevronPath = await page
    .locator(".plan-usage-shortcut .plan-usage-shortcut-chevron path")
    .getAttribute("d");
  expect(usageChevronPath).toBe("M9 5l7 7-7 7");

  // タスク詳細のコンパクト戻るリンク（左上）＆右スワイプで詳細を閉じる
  await page.goto("/app?dark#tasks/" + task.id);
  await expect(page.locator("#w02")).toContainText(task.title);
  await expect(page.locator("#w02 .taka-sk")).toHaveCount(0);
  await expectCompactBackLink("#w02 .w-return", "task detail back");
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/nav-task-detail-mobile-dark-390.png` });
  }
  await swipeRight(48, 360, 120, 6);
  await expect(page.locator("#w02")).toBeHidden();

  // PC (1280x820 ライト): MCP接続設定
  await page.setViewportSize({ width: 1280, height: 820 });
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.goto("/app?light#mcp/" + agent.id);
  await expect(page.locator("#settings-content h1")).toHaveText("MCP接続設定");
  await expectCompactBackLink(".settings-up", "mcp desktop light");
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/nav-mcp-desktop-1280.png` });
  }
});

test("設定内の全詳細画面で右スライド遷移・インタラクティブスワイプバック（キャンセル復元含む）と CLS < 0.001 が成立する", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const { agent } = await setup(page, "settings-slide-transitions");
  const origin = localOrigin();
  const projRes = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name: "スライド検証プロジェクト", color: "#205bda" },
  });
  expect(projRes.ok()).toBe(true);

  await page.addInitScript(() => {
    (window as unknown as { __cls?: number; __clsLog?: unknown[] }).__cls = 0;
    (window as unknown as { __clsLog?: unknown[] }).__clsLog = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & {
        hadRecentInput?: boolean;
        value?: number;
        sources?: { node?: Element }[];
      })[]) {
        if (!entry.hadRecentInput) {
          (window as unknown as { __cls: number }).__cls += entry.value || 0;
          (window as unknown as { __clsLog: unknown[] }).__clsLog.push({
            value: entry.value,
            hash: location.hash,
            width: innerWidth,
            sources: (entry.sources ?? []).map((s) => s.node ? `${s.node.tagName}#${s.node.id}.${s.node.className}` : "null"),
          });
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  });

  // 1. Mobile (390x844): Projects -> Project Detail push animation -> partial swipe cancel -> full swipe commit pop
  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.goto("/app#projects");
  await expect(page.getByRole("link", { name: /スライド検証プロジェクト/ })).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __cls: number; __clsLog: unknown[] }).__cls = 0;
    (window as unknown as { __clsLog: unknown[] }).__clsLog = [];
  });

  const pushState = await page.getByRole("link", { name: /スライド検証プロジェクト/ }).evaluate((a: HTMLAnchorElement) => {
    a.click();
    const slideAttr = document.querySelector<HTMLElement>("#page-settings")?.dataset.settingsSlide ?? null;
    const stage = document.querySelector(".settings-slide-stage.is-underlay");
    const dupIds = stage?.querySelectorAll("[id]").length ?? -1;
    const head = document.querySelector<HTMLElement>(".settings-detail-head");
    const panel = document.querySelector<HTMLElement>(".settings-panel");
    const content = document.querySelector<HTMLElement>("#settings-content");
    const fgAnims = head?.getAnimations().length ?? 0;
    const headTopDelta = head && content ? Math.abs(head.getBoundingClientRect().top - content.getBoundingClientRect().top) : -1;
    const headPanelGap = head && panel ? panel.getBoundingClientRect().top - head.getBoundingClientRect().bottom : -999;
    return { slideAttr, hasStage: Boolean(stage), dupIds, fgAnims, headTopDelta, headPanelGap };
  });
  expect(pushState.slideAttr).toBe("push");
  expect(pushState.hasStage).toBe(true);
  expect(pushState.dupIds).toBe(0);
  expect(pushState.fgAnims).toBeGreaterThanOrEqual(1);
  expect(pushState.headTopDelta).toBeLessThanOrEqual(1);
  expect(pushState.headPanelGap).toBeGreaterThanOrEqual(-1);

  // Wait for push slide cleanup
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);
  await expect(page.locator("#project-detail")).toBeVisible();

  // Short slow right drag (< threshold) must cancel and stay on Project Detail with clean state
  await page.evaluate(() => {
    const target = document.elementFromPoint(40, 360) || document.body;
    const base = { pointerId: 31, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true };
    target.dispatchEvent(new PointerEvent("pointerdown", { ...base, clientX: 40, clientY: 360 }));
    target.dispatchEvent(new PointerEvent("pointermove", { ...base, clientX: 72, clientY: 361 }));
    target.dispatchEvent(new PointerEvent("pointerup", { ...base, clientX: 72, clientY: 361 }));
  });
  await expect(page.locator("#project-detail")).toBeVisible();
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);

  // Full right swipe commits pop back to #projects and cleans up leaving stage
  await page.evaluate(() => {
    const target = document.elementFromPoint(40, 360) || document.body;
    const base = { pointerId: 32, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true };
    target.dispatchEvent(new PointerEvent("pointerdown", { ...base, clientX: 40, clientY: 360 }));
    target.dispatchEvent(new PointerEvent("pointermove", { ...base, clientX: 120, clientY: 362 }));
    target.dispatchEvent(new PointerEvent("pointermove", { ...base, clientX: 210, clientY: 364 }));
    target.dispatchEvent(new PointerEvent("pointerup", { ...base, clientX: 210, clientY: 364 }));
  });
  await expect(page).toHaveURL(/#projects$/);
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);

  // 2. Agents -> MCP Detail push & Back button pop
  await page.goto("/app#agents");
  await expect(page.locator(`a[href="#mcp/${agent.id}"]`)).toBeVisible();
  const mcpPush = await page.locator(`a[href="#mcp/${agent.id}"]`).evaluate((a: HTMLAnchorElement) => {
    a.click();
    return document.querySelector<HTMLElement>("#page-settings")?.dataset.settingsSlide ?? null;
  });
  expect(mcpPush).toBe("push");
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);
  await expect(page.locator(".settings-detail-head h1")).toHaveText("MCP接続設定");
  await page.getByRole("link", { name: "AIエージェント管理に戻る" }).click();
  await expect(page).toHaveURL(/#agents$/);
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);

  // 3. Account -> Support push & swipe-back pop
  await page.goto("/app#account");
  const supportLink = page.getByRole("link", { name: "サポートに問い合わせ" });
  await expect(supportLink).toBeVisible();
  const supportPush = await supportLink.evaluate((a: HTMLAnchorElement) => {
    a.click();
    return document.querySelector<HTMLElement>("#page-settings")?.dataset.settingsSlide ?? null;
  });
  expect(supportPush).toBe("push");
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);
  await expect(page.locator(".settings-detail-head h1")).toHaveText("サポートに問い合わせ");
  await page.getByRole("link", { name: "アカウント設定に戻る" }).click();
  await expect(page).toHaveURL(/#account$/);
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);

  // 4. Desktop (1280x844): Projects -> Project Detail also uses right-slide without overlapping sidebar
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto("/app#projects");
  await expect(page.getByRole("link", { name: /スライド検証プロジェクト/ })).toBeVisible();
  const desktopPush = await page.getByRole("link", { name: /スライド検証プロジェクト/ }).evaluate((a: HTMLAnchorElement) => {
    a.click();
    return {
      slideAttr: document.querySelector<HTMLElement>("#page-settings")?.dataset.settingsSlide ?? null,
      overflowX: getComputedStyle(document.querySelector("#settings-content")!).overflowX,
    };
  });
  expect(desktopPush.slideAttr).toBe("push");
  expect(desktopPush.overflowX).toBe("clip");
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);
  await expect(page.locator("#project-detail")).toBeVisible();

  const { cls, log } = await page.evaluate(
    () =>
      new Promise<{ cls: number; log: unknown[] }>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            resolve({
              cls: (window as unknown as { __cls?: number }).__cls ?? 0,
              log: (window as unknown as { __clsLog?: unknown[] }).__clsLog ?? [],
            }),
          ),
        ),
      ),
  );
  expect(cls, JSON.stringify(log)).toBeLessThan(0.001);
});


