import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

export function localOrigin() {
  const url = new URL(test.info().project.use.baseURL ?? "");
  expect(url.hostname).toBe("localhost");
  return url.origin;
}

export async function registerAgent({ request }: Pick<Page, "request">, name: string) {
  const headers = { origin: localOrigin() };
  const created = await request.post("/api/tasks/agents", {
    headers,
    data: { name },
  });
  expect(created.status()).toBe(200);
  const { id } = await created.json();
  const issued = await request.post("/api/tasks/agents/" + id + "/key", {
    headers,
    data: {},
  });
  expect(issued.status()).toBe(200);
  return { id, token: (await issued.json()).token };
}

export function agentClient({ request }: Pick<Page, "request">, token: string) {
  return async (
    path: string,
    data?: object,
    status = 200,
    method = data ? "POST" : "GET",
  ) => {
    const response = await request.fetch("/api/tasks" + path, {
      method,
      headers: { authorization: "Bearer " + token },
      data,
    });
    const json = await response.json();
    expect(response.status(), json.error ?? path).toBe(status);
    return json;
  };
}

async function readCode(email: string) {
  const [to, otp] = (
    await readFile(process.env.TAKA_TEST_DIR + "/last-email.txt", "utf8")
  ).split("\n");
  expect(to).toBe(email);
  return otp;
}

export async function submitEmailCode(page: Page, email: string) {
  await page.getByLabel("メールアドレス").fill(email);
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByLabel("確認コード")).toBeVisible();
  await page.getByLabel("確認コード").fill(await readCode(email));
  await page.getByRole("button", { name: "確認して続ける" }).click();
}

export async function authenticate(page: Page, email: string) {
  await page.goto("/login");
  await submitEmailCode(page, email);
  await expect(page).toHaveURL(/\/account$/);
}

export async function confirmPolicies(page: Page) {
  await page.getByRole("checkbox", { name: "利用規約に同意する" }).check();
  await page
    .getByRole("checkbox", { name: "プライバシーポリシーに同意する" })
    .check();
  await page.getByRole("button", { name: "同意して続ける" }).click();
  await expect(
    page.getByRole("heading", { name: "アカウント設定" }),
  ).toBeVisible();
}

// Exercise the real session and consent endpoints, with a separate client per
// test user. Page-level headers don't apply to APIRequestContext.
export async function loginByAPI(request: APIRequestContext, email: string) {
  // Better Auth groups IPv6 addresses by /64. Isolate repeated operator logins
  // across scenarios without changing rate limits within a scenario.
  const id = createHash("sha256").update(test.info().testId + email).digest("hex");
  const headers = {
    origin: localOrigin(),
    "x-forwarded-for": `2001:db8:${id.slice(0, 4)}:${id.slice(4, 8)}::1`,
  };
  const post = async (path: string, data: object) => {
    const response = await request.post(path, { headers, data });
    expect(response.status(), path).toBe(200);
  };
  await post("/api/auth/email-otp/send-verification-otp", { email, type: "sign-in" });
  await post("/api/auth/sign-in/email-otp", { email, otp: await readCode(email) });
  const legal = await request.get("/api/legal");
  expect(legal.status()).toBe(200);
  const { subject, documents }: {
    subject: string;
    documents: { kind: string; version: number; acceptedAt: string | null }[];
  } = await legal.json();
  const confirmed = documents.filter(d => !d.acceptedAt).map(d => d.kind);
  if (confirmed.length) {
    const versions = Object.fromEntries(documents.map(d => [d.kind, d.version]));
    await post("/api/legal", { subject, ...versions, confirmed });
  }
}

export async function login(page: Page, email: string) {
  await loginByAPI(page.request, email);
  await page.goto("/app");
  await expect(page.getByText("AI と仕事を始めましょう")).toBeVisible();
}
