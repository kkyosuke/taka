import { chooseOption } from "./board-choice";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { authenticate } from "./task-client";

for (const emailId of [false, true]) {
test(`管理者が審査用ID（${emailId ? "メール形式" : "従来形式"}）を作成し、スマホで再試行、PCでOAuth認可、停止後は拒否`, async ({
  page,
  browser,
  baseURL,
}) => {
  const id = "review-" + randomUUID() + (emailId ? "@example.test" : "");
  const password = randomUUID();
  await page.setViewportSize({ width: 1366, height: 930 });
  await page.setExtraHTTPHeaders({ "x-forwarded-for": emailId ? "192.0.2.106" : "192.0.2.96" });
  await authenticate(page, "operator@example.test");
  // The admin scenario may already have accepted the current versions.
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText(
    /アカウント設定|ご利用前の確認|改定内容のご確認/,
  );
  if ((await title.textContent()) !== "アカウント設定") {
    for (const checkbox of await page.getByRole("checkbox").all())
      await checkbox.check();
    await page.getByRole("button", { name: "同意して続ける" }).click();
    await expect(title).toHaveText("アカウント設定");
  }
  // An OTP issued before the admin reserves the ID must not enable login.
  let earlyCode = "";
  if (emailId) {
    const result = await page.request.post("/api/auth/email-otp/send-verification-otp", {
      headers: { origin: baseURL!, "x-forwarded-for": "192.0.2.109" },
      data: { email: id, type: "sign-in" },
    });
    expect(result.status()).toBe(200);
    const [to, code] = (await readFile(process.env.TAKA_TEST_DIR + "/last-email.txt", "utf8")).split("\n");
    expect(to).toBe(id);
    earlyCode = code;
  }
  await page.goto("/_admin/users");
  await page
    .getByRole("button", { name: "アカウントを作成", exact: true })
    .click();
  const form = page.getByRole("dialog");
  await expect(
    form.getByRole("heading", { name: "アカウントを作成", exact: true }),
  ).toBeVisible();
  const method = form.getByRole("combobox", {name:"認証方式"});
  await expect(form.locator("select[name=method]")).toHaveValue("password");
  await expect(method).toHaveAccessibleDescription("パスワード認証");
  if (process.env.TAKA_SCREENSHOTS && !emailId)
    await form.screenshot({path:process.env.TAKA_SCREENSHOTS + "/admin-method.png"});
  await chooseOption(form.getByRole("combobox", {name:"認証方式"}), "email");
  await expect(form.getByLabel("パスワード", { exact: true })).toHaveCount(0);
  await expect(form.getByLabel("メールアドレス")).toBeVisible();
  await chooseOption(form.getByRole("combobox", {name:"認証方式"}), "password");
  await form.getByLabel("ログインID").fill(id);
  await form.getByLabel("パスワード", { exact: true }).fill(password);
  await form.getByRole("button", { name: "ID・パスワードで作成" }).click();
  await expect(form).not.toBeVisible();
  await page.getByRole("searchbox").fill(id);
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody")).toContainText(id);
  const user = await browser.newPage({
    baseURL,
    viewport: { width: 390, height: 844 },
    extraHTTPHeaders: { "x-forwarded-for": emailId ? "192.0.2.107" : "192.0.2.97" },
  });
  try {
    const passwordBox = user.getByLabel("パスワード", { exact: true });
    const next = user.getByRole("button", { name: "次へ" });
    const submit = user.getByRole("button", { name: "ログイン", exact: true });
    const identifier = user.getByLabel("メールアドレスまたはログインID");
    await user.goto("/login");
    await expect(passwordBox).toHaveCount(0);
    await identifier.fill("unknown-user");
    await next.click();
    await expect(passwordBox).toBeVisible();
    await user.getByRole("button", { name: "入力に戻る" }).click();
    const mailBefore = await readFile(process.env.TAKA_TEST_DIR + "/last-email.txt", "utf8");
    await identifier.fill(id.toUpperCase());
    await next.click();
    await expect(passwordBox).toBeVisible();
    expect(await readFile(process.env.TAKA_TEST_DIR + "/last-email.txt", "utf8")).toBe(mailBefore);
    // The actual mailbox cannot be used to verify or take over the password account.
    if (emailId) {
      const otp = await user.request.post("/api/auth/sign-in/email-otp", {
        headers: { origin: baseURL!, "x-forwarded-for": "192.0.2.110" },
        data: { email: id, otp: earlyCode },
      });
      expect(otp.status()).toBe(403);
      const internal = await user.request.post("/api/auth/email-otp/send-verification-otp", {
        headers: { origin: baseURL!, "x-forwarded-for": "192.0.2.111" },
        data: { email: id + ".id.taka.invalid", type: "sign-in" },
      });
      expect(internal.status()).toBe(403);
    }
    await passwordBox.fill(randomUUID());
    await submit.click();
    await expect(user.locator(".taka-toast[role=alert]")).toContainText(
      "ログインIDまたはパスワード",
    );
    await expect(passwordBox).toHaveValue("");
    await passwordBox.fill(password);
    await submit.click();
    await expect(user).toHaveURL(/\/consent$/);
    await expect(user.locator(".identity")).toHaveText(id);
    expect((await user.request.get("/api/tasks/board")).status()).toBe(403);
    await user.getByRole("checkbox", { name: "利用規約に同意する" }).check();
    await user
      .getByRole("checkbox", { name: "プライバシーポリシーに同意する" })
      .check();
    await user.getByRole("button", { name: "同意して続ける" }).click();
    await expect(user).toHaveURL(baseURL + "/app");
    await expect(user.getByText("AI と仕事を始めましょう")).toBeVisible();
    expect((await user.request.get("/api/admin?section=users")).status()).toBe(
      403,
    );
    await user.goto("/account");
    await expect(user.getByText("ログインID　" + id)).toBeVisible();
    await expect(user.getByLabel("パスキーの名前")).toHaveCount(0);
    await user.context().clearCookies();
    await user.setExtraHTTPHeaders({ "x-forwarded-for": emailId ? "192.0.2.108" : "192.0.2.98" });
    await user.setViewportSize({ width: 1366, height: 930 });
    const redirect_uri = "http://127.0.0.1:9876/callback";
    const registration = await user.request.post("/oauth/register", {
      data: {
        client_name: "Review",
        redirect_uris: [redirect_uri],
        token_endpoint_auth_method: "none",
      },
    });
    expect(registration.status()).toBe(201);
    const { client_id } = await registration.json();
    const params = new URLSearchParams({
      client_id,
      redirect_uri,
      response_type: "code",
      state: "review-state",
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
      resource: baseURL + "/mcp",
      scope: "mcp",
    });
    await user.goto("/oauth/authorize?" + params);
    await identifier.fill(id);
    await next.click();
    await passwordBox.fill(password);
    await submit.click();
    await expect(
      user.getByRole("heading", { name: "MCP 接続を許可しますか？" }),
    ).toBeVisible();
    await expect(user.locator("strong").first()).toHaveText(id);
    await page.getByRole("button", { name: "詳細", exact: true }).click();
    await form.getByRole("button", { name: "利用を停止" }).click();
    await form.getByLabel("停止理由").fill("審査終了");
    await form.getByRole("button", { name: "停止する" }).click();
    await expect(page.locator("tbody")).toContainText("利用停止");
    expect((await user.request.get("/api/tasks/board")).status()).toBe(401);
    await user.goto("/login");
    await identifier.fill(id);
    await next.click();
    await passwordBox.fill(password);
    await submit.click();
    await expect(user.locator(".taka-toast[role=alert]")).toContainText(
      "ログインIDまたはパスワード",
    );
  } finally {
    await user.close();
  }
});
}

test("メール認証のユーザーを管理画面で発行し、確認コードで初回ログインする", async ({ page, browser, baseURL }) => {
  await page.setViewportSize({ width: 1366, height: 930 });
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.104" });
  await authenticate(page, "operator@example.test");
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText(/アカウント設定|ご利用前の確認|改定内容のご確認/);
  if ((await heading.textContent()) !== "アカウント設定") {
    for (const checkbox of await page.getByRole("checkbox").all()) await checkbox.check();
    await page.getByRole("button", { name: "同意して続ける" }).click();
    await expect(heading).toHaveText("アカウント設定");
  }
  await page.goto("/_admin/users");
  await page.getByRole("button", { name: "アカウントを作成", exact: true }).click();
  const form = page.getByRole("dialog");
  await chooseOption(form.getByRole("combobox", {name:"認証方式"}), "email");
  await expect(form.getByLabel("パスワード", { exact: true })).toHaveCount(0);
  const email = "mail-" + randomUUID() + "@example.test";
  await form.getByLabel("メールアドレス").fill(email);
  await form.getByLabel("表示名").fill("メール確認ユーザー");
  const before = await readFile(process.env.TAKA_TEST_DIR + "/last-email.txt", "utf8");
  await form.getByRole("button", { name: "メール認証で作成" }).click();
  await expect(form).not.toBeVisible();
  expect(await readFile(process.env.TAKA_TEST_DIR + "/last-email.txt", "utf8")).toBe(before);
  await page.getByRole("searchbox").fill(email);
  await expect(page.locator("tbody")).toContainText(email);
  const user = await browser.newPage({
    baseURL,
    viewport: { width: 390, height: 844 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.105" },
  });
  try {
    await authenticate(user, email);
    await expect(user.getByRole("heading", { level: 1 })).toHaveText(/ご利用前の確認|改定内容のご確認/);
    for (const checkbox of await user.getByRole("checkbox").all()) await checkbox.check();
    await user.getByRole("button", { name: "同意して続ける" }).click();
    await expect(user.getByLabel("名前", { exact: true })).toHaveValue("メール確認ユーザー");
    await expect(user.getByText(email, { exact: true })).toBeVisible();
    await expect(user.getByLabel("パスキーの名前")).toBeVisible();
    expect((await user.request.get("/api/admin?section=users")).status()).toBe(403);
  } finally {
    await user.close();
  }
});
