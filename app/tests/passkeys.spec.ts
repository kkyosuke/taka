import { agentClient, registerAgent, confirmPolicies } from "./task-client";
import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("メールで登録し、パスキーで再ログインして削除できる", async ({
  page,
  context,
}) => {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send(
    "WebAuthn.addVirtualAuthenticator",
    {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    },
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await page.getByRole("link", { name: "ログイン" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.screenshot({ path: test.info().outputPath("login.png") });
  await page.getByText("新規登録はこちら").click();
  const email = "owner@example.test";
  await page.screenshot({ path: test.info().outputPath("register.png") });
  await page.getByLabel("名前").fill("テスト");
  await page.getByLabel("メールアドレス").fill(email);
  await button("確認コードを送信").click();
  await expect(page.getByLabel("確認コード")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("check-email.png") });
  const [recipient, otp] = (
    await readFile(process.env.TAKA_TEST_DIR + "/last-email.txt", "utf8")
  ).split("\n");
  expect(recipient).toBe(email);
  await page.getByLabel("確認コード").fill(otp);
  await button("確認して続ける").click();
  await confirmPolicies(page);
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  await page.getByPlaceholder("例　自分のスマホ").fill("試験用パスキー");
  await button("パスキーを登録").click();
  await expect(page.getByText("試験用パスキー", { exact: true })).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("settings.png"),
    fullPage: true,
  });
  await page.getByLabel("名前", { exact: true }).fill("表示名テスト");
  await button("名前を保存").click();
  await expect(page.getByText("名前を保存しました。")).toBeVisible();
  const { credentials } = await cdp.send("WebAuthn.getCredentials", {
    authenticatorId,
  });
  expect(credentials).toHaveLength(1);
  expect(credentials[0].rpId).toBe("localhost");
  await button("ログアウト").click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/account");
  await expect(page).toHaveURL(/\/login$/);
  const denied = await page.request.get(
    "/api/auth/passkey/generate-register-options",
  );
  expect([401, 403]).toContain(denied.status());

  const options = await page.request.get(
    "/api/auth/passkey/generate-authenticate-options",
  );
  expect((await options.json()).userVerification).toBe("required");
  await cdp.send("WebAuthn.setResponseOverrideBits", {
    authenticatorId,
    isBadUV: true,
  });
  await button("パスキーでログイン").click();
  await expect(
    page.getByText("パスキーでログインできませんでした。", { exact: false }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await cdp.send("WebAuthn.setResponseOverrideBits", {
    authenticatorId,
    isBadUV: false,
  });
  await button("パスキーでログイン").click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.locator("#page-todo")).toBeVisible();
  expect((await page.request.get("/_admin/users")).status()).toBe(403);
  await expect(page.getByText("AI と仕事を始めましょう")).toBeVisible();
  const ai = agentClient(page, (await registerAgent(page, "Codex")).token);
  const task = await ai("", { title: "レビュー" }, 201);
  await ai("/" + task.id + "/claim", { assignedOnly: false });
  await ai("/" + task.id + "/questions", {
    message: "実行しますか？",
    version: 1,
  });
  await page.reload();
  await expect(page.locator("#cards .deck")).toBeVisible();
  await page.getByRole("link", { name: /詳細を見る/ }).click();
  await expect(page.locator("#w02")).toBeVisible();
  await button("Todoに戻る").click();
  await expect(page.locator("#w02")).not.toBeVisible();
  await button("設定を開く").click();
  await page.locator('#settings-menu a[href="#agents"]').click();
  await page.getByRole("link", { name: /Codex/ }).click();
  await expect(
    page.getByRole("heading", { name: "MCP接続設定" }),
  ).toBeVisible();
  await button("設定を開く").click();
  const menu = page.getByRole("dialog", { name: "設定" });
  await expect(menu.getByText(email)).toBeVisible();
  await menu.getByRole("link", { name: "アカウント設定" }).click();
  const account = page.locator("#account-controls");
  await expect(account.getByText(email, { exact: true })).toBeVisible();
  await account.locator("summary").filter({ hasText: "パスキー" }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await button("削除").click();
  await expect(page.getByText("パスキーを削除しました。")).toBeVisible();
  await expect(page.getByText("試験用パスキー", { exact: true })).toHaveCount(
    0,
  );
  await page.getByRole("link", { name: "元の画面に戻る" }).click();
  await expect(page.getByRole("heading", { name: "MCP接続設定" })).toBeVisible();
  await expect(menu).toBeHidden();
  await button("設定を開く").click();
  await menu.getByRole("button", { name: "ログアウト" }).click();
  await page
    .getByRole("dialog", { name: "ログアウトしますか？" })
    .getByRole("button", { name: "ログアウト" })
    .click();
  await expect(page).toHaveURL(/\/login$/);
  await button("パスキーでログイン").click();
  await expect(
    page.getByText("パスキーでログインできませんでした。", { exact: false }),
  ).toBeVisible();
  await page.goto("/");
  await page.getByRole("link", { name: "ログイン" }).click();
  await expect(page).toHaveURL(/\/login$/);

  // Email recovery signs back in to the same user, even without a passkey.
  await page.getByLabel("メールアドレス").fill(email);
  await button("次へ").click();
  await expect(page.getByLabel("確認コード")).toBeVisible();
  const [, recoveryCode] = (
    await readFile(process.env.TAKA_TEST_DIR + "/last-email.txt", "utf8")
  ).split("\n");
  await page.getByLabel("確認コード").fill(recoveryCode);
  await button("確認して続ける").click();
  await expect(page.getByLabel("名前", { exact: true })).toHaveValue(
    "表示名テスト",
  );
  await expect(
    page.getByText("パスキーはまだ登録されていません。"),
  ).toBeVisible();
});

test("登録制限を表示し、確認コードの入力に進まない", async ({ page }) => {
  await page.route("**/api/auth/email-otp/send-verification-otp", (route) =>
    route.fulfill({
      status: 403,
      json: {
        code: "SIGNUP_RESTRICTED",
        message: "Registration is restricted",
      },
    }),
  );
  for (const path of ["/register", "/login"]) {
    await page.goto(path);
    if (path === "/register") await page.getByLabel("名前").fill("新規");
    await page.getByLabel("メールアドレス").fill("other@example.test");
    await page.getByRole("button", { name: path === "/register" ? "確認コードを送信" : "次へ" }).click();
    await expect(page.locator(".taka-toast[role=alert]")).toContainText(
      "この環境では新規登録を制限しています。",
    );
    await expect(page.getByLabel("確認コード", { exact: true })).toHaveCount(0);
  }
});
