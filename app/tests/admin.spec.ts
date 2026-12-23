import { chooseOption } from "./board-choice";
import { test, expect, type Page } from "@playwright/test";
import { capture } from "./workflow";
import { expectFavicon } from "./favicon";
import { readFile } from "node:fs/promises";
import { login, registerAgent, agentClient } from "./task-client";

test.use({ viewport: { width: 1366, height: 930 } });

async function openDemo(page: Page) {
  for (const file of ["index.html", "data.js", "admin.js", "admin.css"]) {
    await page.route("**/sample/" + file, async (route) =>
      route.fulfill({
        contentType: file.endsWith(".js")
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : "text/html; charset=utf-8",
        body: (await readFile("../docs/admin/" + file, "utf8")).replaceAll(
          "../../assets/brand/",
          "/brand/",
        ).replaceAll("../../app/public/live/", "/live/"),
      }),
    );
  }
  await page.goto("/sample/index.html");
}

test("運営の全画面で表だけが横スクロールし、狭い画面でも行の操作を選べる", async ({ page }) => {
  await openDemo(page);
  for (const width of [320, 390, 820, 1024, 1366]) {
    await page.setViewportSize({ width, height: 844 });
    for (const name of ["dashboard", "users", "logs", "announcements", "operators"]) {
      const link = page.locator(`nav [data-page="${name}"]`);
      await link.click();
      await expect(link).toHaveAttribute("aria-current", "page");
      await expect(page.locator("tbody tr").first()).toBeVisible();
      const tableScroll = page.locator(".table-scroll");
      const geometry = () => tableScroll.evaluate(el => ({
        page: document.documentElement.scrollWidth,
        container: el.clientWidth,
        contents: el.scrollWidth,
      }));
      const location = name + " at " + width + "px";
      await expect.poll(async () => (await geometry()).page, { message: location + " page width" }).toBeLessThanOrEqual(width);
      if (width < 700) {
        await expect.poll(async () => {
          const { container, contents } = await geometry();
          return contents - container;
        }, { message: location + " table scroll range" }).toBeGreaterThan(0);
        const scrolled = await tableScroll.evaluate(el => {
          el.scrollLeft = el.scrollWidth;
          const offset = el.scrollLeft;
          el.scrollLeft = 0;
          return offset;
        });
        expect(scrolled, location + " horizontal table offset").toBeGreaterThan(0);
      }
      if (width !== 820 && width !== 1024) await capture(page, "admin-" + name + "-" + width);
      if (["users", "logs", "announcements"].includes(name)) {
        const action = page.locator(".row-action").first();
        await expect(action).toHaveAccessibleName(/詳細|編集/);
        await expect(action).toHaveAttribute("title", /詳細|編集/);
        await expect(action).toHaveText("");
        await expect(action).toHaveCSS("width", "44px");
        await expect(action).toHaveCSS("height", "44px");
        await expect(action).toBeInViewport();
        await action.click();
        await expect(page.getByRole("dialog")).toBeVisible();
        if (name === "users") {
          const stop = page.getByRole("button", { name: "利用を停止", exact: true });
          await expect(stop).toHaveCSS("color", "rgb(255, 255, 255)");
          await expect(stop).toHaveCSS("background-color", "rgb(194, 55, 61)");
        }
        if (width === 320) await capture(page, "admin-" + name + "-dialog");
        await page.keyboard.press("Escape");
        if (width < 700 && name === "users") {
          await page.getByRole("searchbox").fill("no-match@example.test");
          const clear = page.getByRole("button", { name: "絞り込みを解除" });
          await expect(clear).toBeInViewport({ ratio: 1 });
          await capture(page, "admin-empty-" + width);
          await page.locator(".table-scroll").evaluate(el => { el.scrollLeft = el.scrollWidth; });
          await expect(clear).toBeInViewport({ ratio: 1 });
          await clear.click();
          await expect(action).toBeInViewport();
        }
      }
    }
  }
});

test("独立した PC デモでユーザー管理・お知らせ・権限変更を試す", async ({
  page,
}) => {
  await openDemo(page);
  const goto = (name: string) =>
    page.getByRole("navigation").getByRole("link", { name }).click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await expect(
    page.getByRole("heading", { name: "ダッシュボード" }),
  ).toBeVisible();
  await button("過去7日").click();
  await button("タスク数").click();
  await expect(page.getByRole("img", { name: /タスク数の推移/ })).toBeVisible();
  await goto("ユーザー管理");
  await page.getByRole("searchbox").fill("U-11284");
  await button("詳細").click();
  await button("利用を停止").click();
  await page.getByLabel("停止理由").fill("運営確認");
  await button("停止する").click();
  await expect(page.locator("tbody")).toContainText("利用停止");
  await button("詳細").click();
  await button("停止を解除").click();
  await button("解除する").click();
  await expect(page.locator("tbody")).toContainText("利用中");
  await goto("お知らせ管理");
  await button("お知らせを作成").click();
  await page.getByLabel("タイトル").fill("テスト告知");
  await page.getByLabel("本文").fill("新機能のお知らせ");
  await button("公開する").click();
  await expect(
    page.getByRole("row").filter({ hasText: "テスト告知" }),
  ).toContainText("公開中");
  await goto("運営者管理");
  await button("運営者を追加").click();
  await page.getByLabel("名前").fill("新規管理者");
  await page.getByLabel("メールアドレス").fill("new@example.test");
  await chooseOption(page.getByRole("combobox", {name:"権限"}), {label:"管理者"});
  await button("追加する").click();
  await goto("システムログ");
  await button("監査ログ").click();
  await expect(page.locator("tbody")).toContainText("運営者を追加");
  await expect(page.locator("tbody")).toContainText("ユーザーの利用を停止");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "システムログ" }),
  ).toBeVisible();
  await expect(page.locator("tbody")).not.toContainText("運営者を追加");
});

test("運営者が実データを管理し、停止・解除・公開・権限変更を監査できる", async ({
  page,
  browser,
  baseURL,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const origin = baseURL!;
  const visit = (name: string) =>
    page.getByRole("navigation").getByRole("link", { name }).click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const shot = async (name: string) =>
    page.screenshot({ path: test.info().outputPath("admin-" + name + ".png") });
  expect((await page.request.get("/admin")).status()).toBe(404);
  expect((await page.request.get("/admin/users")).status()).toBe(404);
  await page.goto("/_admin");
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get("/api/admin")).status()).toBe(401);
  const member = await browser.newPage({
    baseURL,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.52" },
  });
  const staff = await browser.newPage({
    baseURL,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.53" },
  });
  try {
    await login(member, "member@example.test");
    const { token } = await registerAgent(member, "Codex");
    const api = agentClient(member, token);
    const privateTitle = "非公開の会話";
    await api("", { title: privateTitle }, 201);
    await login(staff, "staff@example.test");
    expect((await staff.request.get("/_admin/users")).status()).toBe(403);
    expect((await staff.request.get("/api/admin?section=users")).status()).toBe(
      403,
    );
    await login(page, "operator@example.test");
    await expectFavicon(page);
    expect((await page.request.get("/admin")).status()).toBe(404);
    expect((await page.request.get("/admin/users")).status()).toBe(404);
    expect(
      (
        await page.request.post("/api/admin", {
          headers: { origin: "https://elsewhere.example" },
          data: { action: "suspend" },
        })
      ).status(),
    ).toBe(403);
    await page.goto("/_admin");
    await expectFavicon(page);
    await expect(
      page.getByRole("heading", { name: "ダッシュボード" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "ボードへ戻る" }),
    ).toHaveAttribute("href", "/app");
    await button("過去7日").click();
    await button("タスク数").click();
    await expect(
      page.getByRole("img", { name: /タスク数の推移/ }),
    ).toBeVisible();
    await expect(page.locator(".plot")).not.toContainText("NaN");
    await expect(page.locator(".ring b")).toHaveText("1");
    await shot("dashboard");
    await visit("ユーザー管理");
    await page.getByRole("searchbox").fill("member@example.test");
    await expect(page.locator("tbody tr")).toHaveCount(1);
    await expect(page.locator("tbody")).toContainText("member@example.test");
    await button("詳細").click();
    await expect(page.getByRole("dialog")).toContainText("最新版への同意");
    await expect(page.getByRole("dialog")).toContainText("同意済み");
    await expect(page.getByRole("dialog")).toContainText("利用規約 第");
    await expect(page.getByRole("dialog")).toContainText(
      "プライバシーポリシー 第",
    );
    await button("利用を停止").click();
    await page.getByLabel("停止理由").fill("権限の確認");
    await button("停止する").click();
    await expect(page.locator("tbody")).toContainText("利用停止");
    await shot("users");
    expect((await member.request.get("/api/tasks/board")).status()).toBe(401);
    await api("", undefined, 401);
    const headers = { origin };
    const email = "member@example.test";
    const code = await member.request.post(
      "/api/auth/email-otp/send-verification-otp",
      { headers, data: { email, type: "sign-in" } },
    );
    expect(code.status()).toBe(200);
    const [, otp] = (
      await readFile(process.env.TAKA_TEST_DIR + "/last-email.txt", "utf8")
    ).split("\n");
    const denied = await member.request.post("/api/auth/sign-in/email-otp", {
      headers,
      data: { email, otp },
    });
    expect(denied.status()).toBe(403);
    expect((await member.request.get("/api/tasks/board")).status()).toBe(401);
    await button("詳細").click();
    await expect(page.getByRole("dialog")).toContainText("権限の確認");
    await button("停止を解除").click();
    await button("解除する").click();
    await expect(page.locator("tbody")).toContainText("利用中");
    await api("", undefined, 401);
    await visit("お知らせ管理");
    await button("お知らせを作成").click();
    const category = page.getByRole("combobox", {name:"カテゴリ"});
    if (process.env.TAKA_SCREENSHOTS)
      await page.getByRole("dialog").screenshot({path:process.env.TAKA_SCREENSHOTS + "/admin-category.png"});
    await chooseOption(category, {label:"新機能"});
    await expect(category).toHaveAccessibleDescription("新機能");
    const title = "新機能のお知らせ <確認>";
    await page.getByLabel("タイトル").fill(title);
    await page
      .getByLabel("本文")
      .fill("新しい定期タスク機能をご利用いただけます。");
    await button("下書き保存").click();
    await expect(page.locator("tbody")).toContainText("下書き");
    await member.goto("/");
    await expect(member.locator("#news")).not.toContainText(title);
    await button("編集").click();
    page.once("dialog", (dialog) => dialog.accept());
    await button("公開する").click();
    await expect(page.locator("tbody")).toContainText("公開中");
    await member.reload();
    await expect(member.locator("#news")).toContainText(title);
    await shot("announcements");
    await button("編集").click();
    await button("公開を終了").click();
    await expect(page.locator("tbody")).toContainText("公開終了");
    await member.reload();
    await expect(member.locator("#news")).not.toContainText(title);
    await visit("運営者管理");
    await button("運営者を追加").click();
    await page
      .getByLabel("登録済みのメールアドレス")
      .fill("staff@example.test");
    await button("追加する").click();
    await expect(page.locator("tbody")).toContainText("staff@example.test");
    await staff.goto("/_admin/users");
    await expect(
      staff.getByRole("heading", { name: "ユーザー管理" }),
    ).toBeVisible();
    await expect(
      staff.getByRole("button", { name: "アカウントを作成", exact: true }),
    ).toHaveCount(0);
    await staff.goto("/_admin/announcements");
    await expect(
      staff.getByRole("heading", { name: "お知らせ管理" }),
    ).toBeVisible();
    await expect(
      staff.getByRole("button", { name: "お知らせを作成" }),
    ).toHaveCount(0);
    expect(
      (
        await staff.request.post("/api/admin", {
          headers: { origin },
          data: { action: "notice" },
        })
      ).status(),
    ).toBe(403);
    await button("権限設定").click();
    const role = page.getByRole("combobox", {name:"権限"});
    if (process.env.TAKA_SCREENSHOTS)
      await role.locator("..").locator("..").screenshot({path:process.env.TAKA_SCREENSHOTS + "/admin-role.png"});
    await chooseOption(role, {label:"編集者"});
    await button("変更を保存").click();
    await expect(page.locator("tbody")).toContainText("編集者");
    await staff.reload();
    await expect(
      staff.getByRole("button", { name: "お知らせを作成" }),
    ).toBeVisible();
    await staff.goto("/_admin/users");
    await expect(
      staff.getByRole("heading", { name: "ユーザー管理" }),
    ).toBeVisible();
    await expect(
      staff.getByRole("button", { name: "アカウントを作成", exact: true }),
    ).toHaveCount(0);
    await shot("operators");
    await button("権限設定").click();
    page.once("dialog", (dialog) => dialog.accept());
    await button("権限を解除").click();
    await expect(page.locator("tbody")).not.toContainText("staff@example.test");
    expect((await staff.request.get("/api/admin")).status()).toBe(403);
    await visit("システムログ");
    await button("監査ログ").click();
    await expect(page.locator("tbody")).toContainText("運営者を追加");
    await expect(page.locator("tbody")).toContainText("ユーザーの利用を停止");
    await shot("logs");
    await page.reload();
    await button("監査ログ").click();
    await expect(page.locator("tbody")).toContainText("ユーザーの利用を停止");
    const logs = await (
      await page.request.get("/api/admin?section=logs")
    ).text();
    for (const secret of [
      token,
      privateTitle,
      "権限の確認",
      "member@example.test",
    ])
      expect(logs).not.toContain(secret);
    expect(errors).toEqual([]);
  } finally {
    await member.close();
    await staff.close();
  }
});
