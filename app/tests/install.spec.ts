import { expect, test, type Page } from "@playwright/test";
import { capture } from "./workflow";
import { readable, setDarkMode } from "./contrast";
import { agentClient, login, loginByAPI, registerAgent, submitEmailCode } from "./task-client";

const safari =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1";
const chrome =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
test.use({
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.119" },
  isMobile: true,
  hasTouch: true,
});
const chip = (page: Page) =>
  page.getByRole("button", { name: "ホーム画面に追加", exact: true });
const closeChip = (page: Page) =>
  page.getByRole("button", { name: "ホーム画面への追加案内を閉じる" });
const ready = async (page: Page) => {
  await expect(page.locator("#load-state")).toBeHidden();
  await expect(page.locator("#new-request")).toBeEnabled();
};

test.describe("iPhone", () => {
  test.use({ userAgent: safari });
  test("Todo、一覧、定期、詳細に案内し、返信や下部メニューを隠さず共有手順を開く", async ({
    page,
  }) => {
    await login(page, "install-safari@example.test");
    await expect(page.locator('link[rel="apple-touch-startup-image"][media*="390px"][media*="portrait"]'))
      .toHaveAttribute("href", "/brand/launch-1170x2532.png");
    const { token } = await registerAgent(page, "調査 AI");
    const api = agentClient(page, token);
    const task = await api("", { title: "今週のレポート" }, 201);
    await api("/" + task.id + "/claim", { assignedOnly: false });
    await api("/" + task.id + "/questions", {
      version: 1,
      message: "集計期間は今週でよいですか？",
    });
    await setDarkMode(page);
    await page.reload();
    await expect(chip(page)).toBeVisible();
    const reply = page.locator("#cards textarea:visible");
    await expect(reply).toBeVisible();
    await reply.fill("今週でお願いします");
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(chip(page)).toBeInViewport({ ratio: 1 });
      await expect(closeChip(page)).toBeInViewport({ ratio: 1 });
      const mcp = page.getByRole("link", { name: "MCP接続" });
      await expect(page.locator("#ask-hayate")).toBeHidden();
      await expect(mcp).toBeInViewport({ ratio: 1 });
      expect((await mcp.boundingBox())!.width).toBeGreaterThanOrEqual(44);
      await expect(page.locator("#profile")).toBeInViewport({ ratio: 1 });
      for (const element of [
        reply,
        page.getByRole("button", { name: "スキップ" }),
        page.getByRole("button", { name: "送信", exact: true }),
        page.locator("nav .home"),
      ]) {
        await element.click({ trial: true });
      }
    }
    await page.screenshot({ path: test.info().outputPath("todo.png") });
    await page.goto("/app#agents");
    await expect(chip(page)).toBeHidden();
    for (const hash of ["schedules", "tasks"]) {
      await page.goto("/app#" + hash);
      await expect(chip(page)).toBeVisible();
    }
    await page.locator("#list .row").click();
    await expect(page.locator("#w02")).toBeVisible();
    await expect(chip(page)).toBeVisible();
    await expect(page.locator("#w02 taka-install")).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 740 });
    await expect(chip(page)).toBeInViewport({
      ratio: 1,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: test.info().outputPath("detail.png") });
    await readable(chip(page));
    await readable(closeChip(page));
    await expect(page.locator("taka-install")).toHaveCSS("background-color", "rgb(34, 57, 91)");
    await chip(page).click();
    const guide = page.getByRole("dialog", { name: "ホーム画面に追加" });
    await expect(guide).toContainText("共有");
    await expect(guide).toContainText("「ホーム画面に追加」");
    await expect(guide).toHaveCSS("background-color", "rgb(24, 42, 74)");
    await capture(page, "install");
    await page.screenshot({ path: test.info().outputPath("safari.png") });
    await guide.getByRole("button", { name: "閉じる" }).click();
    await expect(page.locator("#w02")).toBeVisible();
    await page.goBack();
    await expect(page.locator("#list")).toBeVisible();
    await expect(chip(page)).toBeHidden();
    await page.reload();
    await ready(page);
    await expect(chip(page)).toBeHidden();
  });
  test("ホーム画面からログインと規約同意を経てTodoを開き、単独起動時は案内しない", async ({
    page,
  }) => {
    const manifest = await (await page.request.get("/taka.webmanifest")).json();
    for (const icon of manifest.icons) {
      const response = await page.request.get(icon.src);
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("image/png");
    }
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "standalone", { value: true }),
    );
    await page.goto("/");
    await expect(page.locator("link[rel=manifest],taka-install")).toHaveCount(
      0,
    );
    await page.goto(manifest.start_url);
    await expect(page).toHaveURL(/\/login\?launch=home#todo$/);
    await expect(page.locator("taka-install")).toHaveCount(0);
    await submitEmailCode(page, "install-launch@example.test");
    await expect(page).toHaveURL(/\/consent/);
    await expect(page.locator("taka-install")).toHaveCount(0);
    await page.getByRole("checkbox", { name: "利用規約に同意する" }).check();
    await page
      .getByRole("checkbox", { name: "プライバシーポリシーに同意する" })
      .check();
    await page.getByRole("button", { name: "同意して続ける" }).click();
    await ready(page);
    await page.goto(manifest.start_url);
    await ready(page);
    await expect(page.locator("#page-todo")).toBeVisible();
    await expect(chip(page)).toBeHidden();
  });
});

test.describe("Android", () => {
  test.use({
    userAgent: chrome,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.120" },
  });
  test("追加確認はタップ時だけ開き、キャンセル後は同じセッションで再表示しない", async ({
    page,
  }) => {
    await login(page, "install-chrome@example.test");
    await expect(page.locator("link[rel=manifest]")).toHaveAttribute(
      "href",
      "/taka.webmanifest",
    );
    await expect(chip(page)).toBeVisible();
    await page.evaluate(() => {
      const event = Object.assign(
        new Event("beforeinstallprompt", { cancelable: true }),
        {
          prompt() {
            document.body.dataset.called = "yes";
          },
          userChoice: Promise.resolve({ outcome: "dismissed" }),
        },
      );
      if (window.dispatchEvent(event))
        throw Error("確認が保留されませんでした");
    });
    await expect(page.locator("body")).not.toHaveAttribute(
      "data-called",
      "yes",
    );
    await chip(page).click();
    await expect(page.locator("body")).toHaveAttribute("data-called", "yes");
    await expect(chip(page)).toBeHidden();
    await page.reload();
    await ready(page);
    await expect(chip(page)).toBeHidden();
    const next = await page.context().newPage();
    await next.goto("/app");
    await chip(next).click();
    await expect(next.locator(".install-guide")).toContainText("Chrome");
    await next.close();
    const failed = await page.context().newPage();
    await failed.goto("/app");
    await expect(chip(failed)).toBeVisible();
    await failed.evaluate(() => {
      window.dispatchEvent(
        Object.assign(new Event("beforeinstallprompt"), {
          prompt: () => Promise.reject(new Error("unavailable")),
        }),
      );
    });
    await chip(failed).click();
    await expect(failed.locator(".install-guide")).toContainText("Chrome");
    await failed.close();
  });
  test("閉じても一覧が動かず、アプリ検出・インストール完了時は非表示", async ({
    page,
  }) => {
    await loginByAPI(page.request, "install-close@example.test");
    await page.goto("/app#tasks");
    await expect(chip(page)).toBeVisible();
    await expect(page.locator("#page-tasks")).toBeVisible();
    const bounds = () =>
      page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            ".brand,#profile, .tools, #new-request,nav",
          ),
          (el) => el.getBoundingClientRect().toJSON(),
        ),
      );
    const initial = await bounds();
    await closeChip(page).click();
    await expect(chip(page)).toBeHidden();
    expect(await bounds()).toEqual(initial);
    await page.goto("/app#schedules");
    await page.reload();
    await ready(page);
    await expect(chip(page)).toBeHidden();
    const standalone = await page.context().newPage();
    await standalone.addInitScript(() => {
      const media = window.matchMedia.bind(window);
      window.matchMedia = (query) =>
        query.includes("display-mode: standalone")
          ? media("all")
          : media(query);
    });
    await standalone.goto("/app?launch=home");
    await ready(standalone);
    await expect(chip(standalone)).toBeHidden();
    await standalone.close();
    const installed = await page.context().newPage();
    await installed.addInitScript(() =>
      Object.defineProperty(navigator, "getInstalledRelatedApps", {
        value: async () => [{ platform: "webapp" }],
      }),
    );
    await installed.goto("/app");
    await ready(installed);
    await expect(chip(installed)).toBeHidden();
    await installed.close();
    const next = await page.context().newPage();
    await next.goto("/app");
    await expect(chip(next)).toBeVisible();
    await next.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
    await expect(chip(next)).toBeHidden();
    await next.close();
  });
});
