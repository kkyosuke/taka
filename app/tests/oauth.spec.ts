import assert from "node:assert/strict";
import { test, expect } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { login, registerAgent } from "./task-client";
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
  await page.getByLabel("接続する AI エージェント").selectOption(agent.id);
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
  expect((await client.listTools()).tools).toHaveLength(11);
  expect(
    (await client.callTool({ name: "list_tasks", arguments: {} })).isError,
  ).toBeFalsy();
  await client.close();
  await page.goto("/#mcp/" + agent.id);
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
