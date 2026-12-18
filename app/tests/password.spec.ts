import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { authenticate } from "./task-client";

test("管理者が審査用IDを作成し、スマホで再試行、PCでOAuth認可、停止後は拒否", async ({
  page,
  browser,
  baseURL,
}) => {
  const id = "review-" + randomUUID();
  const password = randomUUID();
  await page.setViewportSize({ width: 1366, height: 930 });
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.96" });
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
  await page.goto("/admin/users");
  await page
    .getByRole("button", { name: "アカウントを作成", exact: true })
    .click();
  const form = page.getByRole("dialog");
  await expect(
    form.getByRole("heading", { name: "アカウントを作成", exact: true }),
  ).toBeVisible();
  await form.getByLabel("ログインID").fill(id);
  await form.getByLabel("パスワード").fill(password);
  await form.getByRole("button", { name: "ID・パスワードで作成" }).click();
  await expect(form).not.toBeVisible();
  await page.getByRole("searchbox").fill(id);
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody")).toContainText(id);
  const user = await browser.newPage({
    baseURL,
    viewport: { width: 390, height: 844 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.97" },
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
    await identifier.fill(id.toUpperCase());
    await next.click();
    await passwordBox.fill(randomUUID());
    await submit.click();
    await expect(user.locator("p[role=alert]")).toContainText(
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
    await expect(user).toHaveURL(baseURL + "/");
    await expect(user.getByText("AI と仕事を始めましょう")).toBeVisible();
    expect((await user.request.get("/api/admin?section=users")).status()).toBe(
      403,
    );
    await user.goto("/account");
    await expect(user.getByText("ログインID　" + id)).toBeVisible();
    await expect(user.getByLabel("パスキーの名前")).toHaveCount(0);
    await user.context().clearCookies();
    await user.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.98" });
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
    await expect(user.locator("p[role=alert]")).toContainText(
      "ログインIDまたはパスワード",
    );
  } finally {
    await user.close();
  }
});
