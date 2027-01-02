import { chooseOption } from "./board-choice";
import assert from "node:assert/strict";
import { capture } from "./workflow";
import { test, expect, type Page } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { authenticate, login, registerAgent } from "./task-client";
test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.55" } });

test("OAuth の検出、拒否・同意、MCP 接続、更新、設定からの解除と API キーの共存", async ({
  page,
}) => {
  const api = page.request;
  await login(page, "oauth@example.test");
  const origin = new URL(page.url()).origin;
  const agent = await registerAgent(page, "Codex");
  const challenge = await api.post("/mcp", { data: {} });
  const metadata = challenge
    .headers()
    ["www-authenticate"].match(/resource_metadata="([^"]+)"/)?.[1];
  expect(metadata).toBe(origin + "/.well-known/oauth-protected-resource/mcp");
  const resource = await (await api.get(metadata!)).json();
  expect(resource.resource).toBe(origin + "/mcp");
  const server = await (
    await api.get(
      resource.authorization_servers[0] +
        "/.well-known/oauth-authorization-server",
    )
  ).json();
  // Playwright routes only intercept the first URL in an HTTP redirect chain.
  await using callbackServer = createServer((_req, res) => res.end("callback"));
  callbackServer.listen(0, "127.0.0.1");
  await once(callbackServer, "listening");
  const address = callbackServer.address();
  assert(address && typeof address === "object");
  const redirect_uri = `http://127.0.0.1:${address.port}/callback`;
  const reg = await api.post(server.registration_endpoint, {
    data: {
      client_name: "Codex",
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: "none",
    },
  });
  expect(reg.status()).toBe(201);
  const { client_id } = await reg.json();
  const code_verifier = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    client_id,
    redirect_uri,
    response_type: "code",
    state: "test-state",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256")
      .update(code_verifier)
      .digest("base64url"),
    resource: resource.resource,
    scope: "mcp",
  });
  const url = server.authorization_endpoint + "?" + params;
  await page.goto(url);
  for (const width of [320, 1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.getByRole("button", { name: "接続を許可" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const picker = page.getByRole("combobox", {name:"接続する AI エージェント"});
    await expect(picker).toHaveAttribute("aria-haspopup", "listbox");
    if (process.env.TAKA_SCREENSHOTS)
      await picker.locator("..").locator("..").screenshot({path:process.env.TAKA_SCREENSHOTS + "/agent-" + width + ".png"});
    await capture(page, "oauth-" + width);
  }
  await page.getByRole("button", { name: "キャンセル" }).click();
  await expect(page).toHaveURL(/error=access_denied/);
  await page.goto(url);
  const form = await page
    .locator("form")
    .evaluate(
      (el) =>
        Object.fromEntries(new FormData(el as HTMLFormElement)) as Record<
          string,
          string
        >,
    );
  const consent = { ...form, agent: agent.id, decision: "allow" };
  expect(
    (
      await api.post("/oauth/consent", {
        headers: { origin: "https://untrusted.test" },
        form: consent,
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await api.post("/oauth/consent", {
        headers: { origin },
        form: { ...consent, approval: "tampered" },
      })
    ).status(),
  ).toBe(400);
  const choice = page.getByRole("combobox", {name:"接続する AI エージェント"});
  await expect(choice).toHaveAttribute("aria-required", "true");
  await page.getByRole("button", {name:"接続を許可"}).click();
  await expect(choice).toBeFocused();
  await chooseOption(choice, agent.id);
  await expect(choice).toHaveAttribute("data-value", agent.id);
  await page.getByRole("button", { name: "接続を許可" }).click();
  await expect(page).toHaveURL(/code=/);
  const callback = new URL(page.url());
  expect(callback.searchParams.get("state")).toBe("test-state");
  const request = {
    grant_type: "authorization_code",
    client_id,
    code_verifier,
    redirect_uri,
    code: callback.searchParams.get("code")!,
    resource: resource.resource,
  };
  const token = (form: Record<string, string>) =>
    api.post(server.token_endpoint, { form });
  expect(
    (await token({ ...request, resource: origin + "/api/tasks" })).status(),
  ).toBe(400);
  const first = await (await token(request)).json();
  expect((await token(request)).status()).toBe(400);
  const fresh = await (
    await token({
      client_id,
      grant_type: "refresh_token",
      refresh_token: first.refresh_token,
    })
  ).json();
  const headers = { authorization: "Bearer " + fresh.access_token };
  expect((await api.get("/api/tasks", { headers })).status()).toBe(401);
  const client = new Client({ name: "oauth-test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource.resource), {
      requestInit: { headers },
    }),
  );
  const tools = (await client.listTools()).tools;
  expect(tools).toHaveLength(27);
  expect(tools.map(tool => tool.name)).toContain("cancel_scheduled_run");
  expect(tools.map(tool => tool.name)).toContain("update_instructions_batch");
  expect((await client.callTool({name:"get_instructions",arguments:{}})).structuredContent)
    .toMatchObject({version:0, instructions:"", can_update:false});
  expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["get_pending_actions", "list_intake", "route_intake", "propose_followup_task", "propose_task_plan", "request_handoff", "submit_artifact", "list_attachments", "get_attachment"]));
  const createProject = () => client.callTool({ name: "create_project", arguments: { name: "OAuth", color: "#205bda" } });
  expect((await createProject()).isError).toBe(true);
  await page.goto("/app#mcp/" + agent.id);
  const permission = page.getByRole("switch", { name: /プロジェクトの作成・編集を許可/ });
  await expect(permission).not.toBeChecked();
  await permission.check();
  await expect(page.getByText("許可しました。", { exact: true })).toBeVisible();
  expect((await createProject()).structuredContent).toMatchObject({ name: "OAuth", color: "#205bda" });
  await page.reload();
  await expect(permission).toBeChecked();
  await permission.uncheck();
  await expect(page.getByText("許可を取り消しました。", { exact: true })).toBeVisible();
  expect((await createProject()).isError).toBe(true);
  const inbox = await client.callTool({ name: "list_tasks", arguments: { awaiting_agent_only: true } });
  expect(inbox.isError).toBeFalsy();
  expect(inbox.structuredContent).toEqual({ tasks: [], agent_inbox: { has_pending_replies: false, has_pending_actions: false } });
  expect(inbox.content).toEqual([{ type: "text", text: JSON.stringify(inbox.structuredContent) }]);
  const pending = await client.callTool({ name: "get_pending_actions", arguments: {} });
  expect(pending.structuredContent).toEqual({
    actions: [], nextOffset: null, agent_inbox: { has_pending_replies: false, has_pending_actions: false },
  });
  const muse = await registerAgent(page, "ミューゼ");
  const steps = page.getByRole("switch", { name: /子タスクの担当変更を許可/ });
  const status = page.locator(".taka-toast");
  const workflow = { overlap: "serial", depends_on: [], steps: ["検算"], step_agent_ids: [muse.id] };
  const createSchedule = () => client.callTool({ name: "create_schedule", arguments: {
    title: "日次チェック", brief: { goal: "売上の確認", work: "検算する", done: "結果を共有" },
    time_zone: "Asia/Tokyo", rule: { frequency: "daily", hour: 9, minute: 0 }, workflow,
  } });
  expect((await createSchedule()).isError).toBe(true);
  await steps.check();
  await expect(status).toContainText("許可しました。");
  expect((await createSchedule()).structuredContent).toMatchObject({ assigneeAgentId: agent.id, workflow });
  await steps.uncheck();
  await expect(status).toContainText("許可を取り消しました。");
  expect((await client.callTool({ name: "list_schedules", arguments: {} })).structuredContent)
    .not.toHaveProperty("stepAgentCandidates");
  await client.close();
  await page.goto("/app#mcp/" + agent.id);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "OAuth 接続を解除" }).click();
  await expect(page.getByText("OAuth 接続を解除しました。")).toBeVisible();
  expect((await api.post("/mcp", { headers, data: {} })).status()).toBe(401);
  expect(
    (
      await token({
        client_id,
        grant_type: "refresh_token",
        refresh_token: fresh.refresh_token,
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await api.get("/api/tasks", {
        headers: { authorization: "Bearer " + agent.token },
      })
    ).status(),
  ).toBe(200);
});

const chatGPT = "https://chatgpt.com/connector_platform_oauth_redirect";
const review = "https://platform.openai.com/apps-manage/oauth";

test("ChatGPT の HTTPS 戻り先へ iss と state を返し、許可時のみ MCP を利用できる", async ({ page }) => {
  await login(page, "hosted@example.test");
  await hostedFlow(page, chatGPT, review);
});

test("OpenAI の申請用 URL で動的登録から MCP 接続・解除までを行える", async ({ page }) => {
  await login(page, "review-oauth@example.test");
  await hostedFlow(page, review, chatGPT);
});

test("ChatGPT の接続 ID 付き URL で動的登録・更新でき、別の ID ではコードを交換できない", async ({ page }) => {
  await login(page, "connector-oauth@example.test");
  await hostedFlow(
    page,
    "https://chatgpt.com/connector/oauth/ExampleAbC12",
    "https://chatgpt.com/connector/oauth/ExampleAbC13",
  );
});

const cursorAgents = "https://www.cursor.com/agents/mcp/oauth/callback";
const museAgent = "https://agent.meta.ai/api/hatch/oauth/callback";
const museMain = "https://muse.ai/api/hatch/oauth/callback";

test("Grok Bot の混在登録から cursor:// を除外し、HTTPS とループバックの両方で MCP 接続できる", async ({ page }) => {
  await login(page, "grok-bot-oauth@example.test");
  await hostedFlow(page, cursorAgents, "http://localhost:8787/callback", {
    clientName: "Cursor",
    registerUris: [
      "cursor://anysphere.cursor-mcp/oauth/callback",
      cursorAgents,
      "http://localhost:8787/callback",
    ],
    expectedRegisteredUris: [cursorAgents, "http://localhost:8787/callback"],
    authMethod: "none",
  });

  // 同じ Grok Bot 形式で登録したクライアントはローカルのループバック戻り先でも認可・接続できる
  const api = page.request;
  const origin = new URL(page.url()).origin;
  const metadata = await (
    await api.get("/.well-known/oauth-authorization-server")
  ).json();
  await using callbackServer = createServer((_req, res) => res.end("callback"));
  callbackServer.listen(0, "127.0.0.1");
  await once(callbackServer, "listening");
  const address = callbackServer.address();
  assert(address && typeof address === "object");
  const reg = await api.post(metadata.registration_endpoint, {
    data: {
      client_name: "Cursor",
      redirect_uris: [
        "cursor://anysphere.cursor-mcp/oauth/callback",
        cursorAgents,
        "http://127.0.0.1:8787/callback",
      ],
      token_endpoint_auth_method: "none",
    },
  });
  expect(reg.status()).toBe(201);
  const regBody = await reg.json();
  expect(regBody.redirect_uris).toEqual([
    cursorAgents,
    "http://127.0.0.1:8787/callback",
  ]);
  const redirect_uri = `http://127.0.0.1:${address.port}/callback`;
  const code_verifier = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    client_id: regBody.client_id,
    redirect_uri,
    response_type: "code",
    state: "grok-loopback-state",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256")
      .update(code_verifier)
      .digest("base64url"),
    resource: origin + "/mcp",
    scope: "mcp",
  });
  const legacyParams = new URLSearchParams(params);
  legacyParams.set("redirect_uri", "cursor://anysphere.cursor-mcp/oauth/callback");
  await page.goto(metadata.authorization_endpoint + "?" + legacyParams);
  await expect(page.locator("main").getByRole("alert")).toContainText("接続リクエストが無効です。");

  await page.goto(metadata.authorization_endpoint + "?" + params);
  await expect(page.getByText(redirect_uri, { exact: true })).toBeVisible();
  const choice = page.getByRole("combobox", { name: "接続する AI エージェント" });
  await expect(choice).toHaveAttribute("aria-haspopup", "listbox");
  await chooseOption(choice, "new");
  await page.getByRole("button", { name: "接続を許可" }).click();
  await expect(page).toHaveURL(/code=/);
  const callback = new URL(page.url());
  expect(callback.searchParams.get("state")).toBe("grok-loopback-state");
  const tokenRes = await api.post(metadata.token_endpoint, {
    form: {
      grant_type: "authorization_code",
      client_id: regBody.client_id,
      code: callback.searchParams.get("code")!,
      code_verifier,
      redirect_uri,
    },
  });
  expect(tokenRes.status()).toBe(200);
  const { access_token } = await tokenRes.json();
  const listRes = await api.post("/mcp", {
    headers: {
      authorization: "Bearer " + access_token,
      accept: "application/json, text/event-stream",
    },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_tasks", arguments: {} },
    },
  });
  expect(listRes.status()).toBe(200);
  expect(await listRes.text()).toContain("Web 連携の確認");
});

test("Meta Muse の固定 HTTPS 戻り先と長い state で動的登録から MCP 接続・解除までを行える", async ({ page }) => {
  await login(page, "muse-oauth@example.test");
  await hostedFlow(page, museAgent, museMain, {
    clientName: "Muse",
    registerUris: [museAgent, museMain],
    expectedRegisteredUris: [museAgent, museMain],
    authMethod: "none",
    state: "muse+a/b=" + "x".repeat(2039),
  });
});

test("Gemini Web の戻り先 6 件を登録し、認可した URL でのみコードを交換して MCP を利用できる", async ({ page }) => {
  await login(page, "gemini-oauth@example.test");
  const id = "user_bound_custom-mcp-0123456789abcdef01234567";
  const redirect = `https://oauth-redirect.googleusercontent.com/r/${id}`;
  const alternate = `https://oauth-redirect.googleusercontent.com/a/${id}`;
  const urls = [
    `https://oauth-redirect-sandbox.googleusercontent.com/r/${id}`,
    `https://oauth-redirect-test.googleusercontent.com/r/${id}`,
    redirect,
    `https://oauth-redirect-sandbox.googleusercontent.com/a/${id}`,
    `https://oauth-redirect-test.googleusercontent.com/a/${id}`,
    alternate,
  ];
  await hostedFlow(page, redirect, alternate, {
    clientName: "Google",
    registerUris: urls,
    expectedRegisteredUris: urls,
    authMethod: "client_secret_post",
    state: "gemini+a/b=".padEnd(2048, "x"),
  });
});

test("OAuth の初回同意は PC とスマホで通常ログインと同じ幅に収まり、元の認可を再開する", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await authenticate(page, "demo@example.test");
  const heading = page.getByRole("heading", { name: "ご利用前の確認" });
  await expect(heading).toBeVisible();
  const accept = page.getByRole("button", { name: "同意して続ける" });
  const standardWidth = (await accept.boundingBox())!.width;

  await openHostedAuthorization(page, chatGPT);
  const url = page.url();
  await expect(heading).toBeVisible();
  await page.getByRole("checkbox", { name: "利用規約に同意する" }).check();
  await expect(accept).toBeDisabled();
  await page.getByRole("checkbox", { name: "プライバシーポリシーに同意する" }).check();
  await expect(accept).toBeEnabled();
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 });
    await page.screenshot({ path: test.info().outputPath(`oauth-consent-${width}.png`), fullPage: true });
    const box = (await accept.boundingBox())!;
    if (width === 1280) expect(box.width).toBe(standardWidth);
    expect(box.x).toBeGreaterThanOrEqual(18);
    expect(box.x + box.width / 2).toBeCloseTo(width / 2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const banner = page.getByRole("banner");
    await expect(banner.getByRole("img", { name: "TAKA" })).toBeVisible();
    await expect(banner.getByRole("link")).toHaveCount(0);
  }
  await accept.click();
  await expect(page.getByRole("heading", { name: "MCP 接続を許可しますか？" })).toBeVisible();
  await expect(page).toHaveURL(url);
  await expect(page.getByText(chatGPT, { exact: true })).toBeVisible();
});

test("OAuth 許可画面は共有プロジェクト範囲を案内し、協力者のプロキシ AI を候補や無料上限に含めない", async ({
  browser,
}) => {
  const ownerCtx = await browser.newContext();
  const collabCtx = await browser.newContext();
  try {
    const ownerPage = await ownerCtx.newPage();
    const collabPage = await collabCtx.newPage();
    const ownerEmail = `oauth-share-owner-${Date.now()}@example.test`;
    const collabEmail = `oauth-share-collab-${Date.now()}@example.test`;

    await login(ownerPage, ownerEmail);
    await login(collabPage, collabEmail);

    // Owner on Free plan creates 1 native agent (limit = 2) and 1 shared project.
    const nativeAgent = await registerAgent(ownerPage, "Codex-Owner");
    const collabAgent = await registerAgent(collabPage, "Claude-Collab");
    const ownerOrigin = new URL(ownerPage.url()).origin;
    const collabOrigin = new URL(collabPage.url()).origin;

    const projRes = await ownerPage.request.post("/api/tasks/projects", {
      headers: { origin: ownerOrigin },
      data: { name: "共有デザイン確認", color: "#205bda" },
    });
    expect(projRes.status()).toBe(200);
    const project = await projRes.json();

    const linkRes = await ownerPage.request.post(`/api/tasks/projects/${project.id}/invite-links`, {
      headers: { origin: ownerOrigin },
      data: { role: "editor" },
    });
    expect(linkRes.status()).toBe(201);
    const linkData = await linkRes.json();
    const token = new URL(linkData.url).pathname.split("/").pop()!;

    const acceptRes = await collabPage.request.post("/api/tasks/invitations/accept", {
      headers: { origin: collabOrigin },
      data: { token },
    });
    expect(acceptRes.status()).toBe(200);

    // Materialize Collaborator's proxy row on Owner's board by creating a task via Collaborator's AI.
    const collabTaskRes = await collabPage.request.post("/api/tasks", {
      headers: { authorization: `Bearer ${collabAgent.token}` },
      data: { title: "共有プロジェクトの資料整理", projectId: project.id },
    });
    expect(collabTaskRes.status()).toBe(201);

    // Register a second proxy row by adding a second collaborator AI and claiming/creating a task?
    // Even with 1 native agent + 1 collaborator proxy (total 2 rows in agent table on Free plan!),
    // if proxy were NOT excluded, choices.length === 2 would falsely disable "新しいエージェントを作成"!
    await openHostedAuthorization(ownerPage, chatGPT);
    await expect(ownerPage.getByRole("heading", { name: "MCP 接続を許可しますか？" })).toBeVisible();
    await expect(
      ownerPage.getByText(/ボード全体および参加中の共有プロジェクト（役割に応じた範囲）/),
    ).toBeVisible();
    await expect(ownerPage.getByText(/共有プロジェクトでは管理者役割も必要/)).toBeVisible();

    const picker = ownerPage.getByRole("combobox", { name: "接続する AI エージェント" });
    await expect(picker).toHaveAttribute("aria-haspopup", "listbox");
    await expect(picker).toBeVisible();

    // Open combobox listbox and verify native agent is shown, proxy agent is absent, and "new" is enabled.
    await picker.click();
    const listbox = ownerPage.getByRole("listbox");
    await expect(listbox).toBeVisible();
    await expect(listbox.getByRole("option", { name: /Codex-Owner/ })).toBeVisible();
    await expect(listbox.getByRole("option", { name: /Claude-Collab/ })).toHaveCount(0);
    const newOption = listbox.getByRole("option", { name: "新しいエージェントを作成" });
    await expect(newOption).toBeVisible();
    await expect(newOption).not.toHaveAttribute("aria-disabled", "true");
    await expect(ownerPage.getByText(/有効な AI エージェント上限/)).toHaveCount(0);
    await ownerPage.keyboard.press("Escape");

    for (const [width, height] of [
      [1280, 900],
      [390, 844],
    ] as const) {
      await ownerPage.setViewportSize({ width, height });
      expect(
        await ownerPage.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      if (process.env.TAKA_SCREENSHOTS) {
        await ownerPage.screenshot({
          path: `${process.env.TAKA_SCREENSHOTS}/oauth-authorize-shared-${width}.png`,
          fullPage: true,
        });
      }
    }
    expect(nativeAgent.id).toBeTruthy();
  } finally {
    await ownerCtx.close();
    await collabCtx.close();
  }
});

type HostedOptions = {
  clientName?: string;
  registerUris?: string[];
  expectedRegisteredUris?: string[];
  authMethod?: "none" | "client_secret_post" | "client_secret_basic";
  state?: string;
};

async function openHostedAuthorization(
  page: Page,
  redirect_uri: string,
  options: HostedOptions = {},
) {
  const api = page.request;
  const origin = new URL(page.url()).origin;
  const metadata = await (
    await api.get("/.well-known/oauth-authorization-server")
  ).json();
  expect(metadata.authorization_response_iss_parameter_supported).toBe(true);
  const authMethod = options.authMethod ?? "client_secret_post";
  const registration = await api.post(metadata.registration_endpoint, {
    data: {
      client_name: options.clientName ?? "ChatGPT",
      redirect_uris: options.registerUris ?? [redirect_uri],
      token_endpoint_auth_method: authMethod,
    },
  });
  expect(registration.status()).toBe(201);
  const regJson = await registration.json();
  if (options.expectedRegisteredUris) {
    expect(regJson.redirect_uris).toEqual(options.expectedRegisteredUris);
  }
  const { client_id, client_secret } = regJson as {
    client_id: string;
    client_secret?: string;
  };
  const code_verifier = randomBytes(32).toString("base64url");
  const p = new URLSearchParams({
    client_id,
    redirect_uri,
    state: options.state ?? "a+b/c=",
    scope: "mcp",
    resource: origin + "/mcp",
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256")
      .update(code_verifier)
      .digest("base64url"),
  });
  await page.goto(metadata.authorization_endpoint + "?" + p);
  return { origin, metadata, client_id, client_secret, code_verifier, p };
}

async function hostedFlow(
  page: Page,
  redirect_uri: string,
  otherUri: string,
  options: HostedOptions = {},
) {
  const api = page.request;
  const { origin, metadata, client_id, client_secret, code_verifier, p } =
    await openHostedAuthorization(page, redirect_uri, options);
  await expect(page.getByText(redirect_uri, { exact: true })).toBeVisible();
  const form = await page
    .locator("form")
    .evaluate(
      (el) =>
        Object.fromEntries(new FormData(el as HTMLFormElement)) as Record<
          string,
          string
        >,
    );
  // Inspect the 303 locally. Never send test codes to either external host.
  async function consent(decision: string) {
    const res = await api.post("/oauth/consent", {
      headers: { origin },
      form: { ...form, agent: "new", decision },
      maxRedirects: 0,
    });
    expect(res.status()).toBe(303);
    const location = new URL(res.headers().location);
    expect(location.origin + location.pathname).toBe(redirect_uri);
    expect(location.searchParams.get("iss")).toBe(metadata.issuer);
    expect(location.searchParams.get("state")).toBe(p.get("state"));
    return location.searchParams;
  }
  const denied = await consent("deny");
  expect(denied.get("error")).toBe("access_denied");
  expect(denied.has("code")).toBe(false);
  const code = (await consent("allow")).get("code")!;
  expect(code).toBeTruthy();
  const clientAuth: Record<string, string> = client_secret
    ? { client_id, client_secret }
    : { client_id };
  const exchange: Record<string, string> = {
    grant_type: "authorization_code",
    ...clientAuth,
    code,
    redirect_uri,
    code_verifier,
  };
  const token = (form: Record<string, string>) =>
    api.post(metadata.token_endpoint, { form });
  expect((await token({ ...exchange, client_secret: "bad" })).status()).toBe(
    400,
  );
  expect((await token({ ...exchange, redirect_uri: otherUri })).status()).toBe(400);
  const first = await (await token(exchange)).json();
  const fresh = await (
    await token({
      ...clientAuth,
      grant_type: "refresh_token",
      refresh_token: first.refresh_token,
    })
  ).json();
  const call = (tool?: string, args: Record<string, string> = {}) =>
    api.post("/mcp", {
      headers: {
        authorization: "Bearer " + fresh.access_token,
        accept: "application/json, text/event-stream",
      },
      data: tool
        ? {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: tool, arguments: args },
          }
        : { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });
  const tools = await call();
  expect(tools.status()).toBe(200);
  expect(await tools.text()).toContain("list_tasks");
  const tasks = await call("list_tasks");
  expect(tasks.status()).toBe(200);
  expect(await tasks.text()).toContain('"tasks":[]');
  const title = "Web 連携の確認";
  const created = await call("create_task", { title });
  expect(created.status()).toBe(200);
  expect((await created.json()).result.isError).not.toBe(true);
  expect(await (await call("list_tasks")).text()).toContain(title);
  const revoke = (secret?: string) =>
    api.post(metadata.revocation_endpoint, {
      form:
        secret === undefined
          ? { client_id, token: fresh.access_token }
          : { client_id, client_secret: secret, token: fresh.access_token },
    });
  expect((await revoke("bad")).status()).toBe(400);
  expect((await call()).status()).toBe(200);
  if (redirect_uri === chatGPT) {
    // This new agent has OAuth only, without an API key.
    await page.goto("/app#agents");
    await expect(page.locator(".agent-method")).toHaveText("OAuth");
    await expect(page.locator("#connect-agent")).toBeHidden();
  }
  expect((await revoke(client_secret)).status()).toBe(200);
  if (redirect_uri === chatGPT) {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator("#connect-agent")).toBeVisible();
  }
  expect((await call()).status()).toBe(401);
}
