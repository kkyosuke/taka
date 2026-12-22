import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { POST as registerRequest } from "../../src/app/oauth/register/route.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import {
  authenticateClient,
  authorization,
  random,
  register as registerClient,
  resource,
  targetError,
} from "../../src/server/oauth/protocol.ts";
import {
  issueCode,
  exchange,
  oauthActor,
  revoke,
} from "../../src/server/oauth/grants.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";

process.env.BETTER_AUTH_URL = "https://taka.example.org";
process.env.BETTER_AUTH_SECRET = random();

const redirect = "http://127.0.0.1:38123/callback";
function register(input: Record<string, unknown>) {
  return registerClient(input).client;
}

function request() {
  const client = register({ client_name: "Codex", redirect_uris: [redirect] })!;
  const verifier = random();
  const params = new URLSearchParams({
    client_id: client.client_id,
    response_type: "code",
    redirect_uri: redirect,
    resource: resource(),
    scope: "mcp",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  return { params, verifier, client };
}

test("OAuth はループバック、登録した戻り先、S256、対象リソースとスコープを検証する", () => {
  const { params } = request();
  assert.ok(authorization(params));
  for (const uri of [
    "http://example.org:8080/path",
    "http://localhost:81@other.example/",
    "http://localhost:1234/cb#frag",
    "http://127.0.0.1:3000/path?next=other",
    "file:///tmp/foo",
  ]) {
    assert.equal(register({ redirect_uris: [uri] }), null);
  }
  params.set("redirect_uri", "http://127.0.0.1:4567/callback");
  assert.ok(authorization(params));
  for (const [key, value] of Object.entries({
    client_id: params.get("client_id") + "a",
    code_challenge_method: "plain",
    code_challenge: "short",
    scope: "admin",
    resource: "https://other.example/mcp",
    redirect_uri: "http://127.0.0.1:4567/other",
    response_type: "token",
  })) {
    const changed = new URLSearchParams(params);
    changed.set(key, value);
    assert.equal(authorization(changed), null, key);
  }
  params.append("scope", "mcp");
  assert.equal(targetError(params), "invalid_request");
});

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    "CREATE TABLE session(userId TEXT);CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT);INSERT INTO user VALUES ('u','u@example.test'), ('v','v@example.test')",
  );
  migrateDomain(sqlite);
  sqlite.exec(
    "INSERT INTO board VALUES ('one','u',0),('two','v',0); INSERT INTO agent(id,board_id,name,created_at,disabled_at) VALUES ('a','one','AI',0,NULL),('b','two','AI',0,NULL)",
  );
  const db = localDatabase(sqlite);
  const { params, client, verifier } = request();
  const approval = authorization(params)!;
  async function start() {
    const code = await issueCode(db, "one", "a", approval);
    assert.ok(code);
    return new URLSearchParams({
      grant_type: "authorization_code",
      client_id: client.client_id,
      code,
      code_verifier: verifier,
      redirect_uri: redirect,
    });
  }
  const refresh = (token: string) =>
    new URLSearchParams({
      client_id: client.client_id,
      grant_type: "refresh_token",
      refresh_token: token,
    });
  return { db, sqlite, approval, start, refresh, client };
}

test("エージェント削除で OAuth の認可コード・アクセス・更新を失効し再接続させない", async (t) => {
  for (const redeem of [true, false]) {
    const { db, sqlite, approval, start, refresh } = fixture();
    t.after(() => sqlite.close());
    const code = await start();
    const tokens = redeem ? await exchange(db, code) : null;
    if (redeem) assert.ok(tokens);
    const path = ["agents", "a"];
    await assert.rejects(manage(db, { boardId: "two", userId: "v" }, path, "DELETE", {}), { status: 404 });
    assert.ok(sqlite.prepare("SELECT id FROM mcp_grant WHERE agent_id='a'").get());
    await manage(db, { boardId: "one", userId: "u" }, path, "DELETE", {});
    assert.equal(sqlite.prepare("SELECT id FROM mcp_grant WHERE agent_id='a'").get(), undefined);
    assert.equal(await issueCode(db, "one", "a", approval), null);
    assert.equal(await exchange(db, code), null);
    if (tokens) {
      await assert.rejects(oauthActor(db, tokens.access_token), { status: 401 });
      assert.equal(await exchange(db, refresh(tokens.refresh_token)), null);
    }
  }
});

test("別ボード・期限切れ・異なるクライアント・戻り先・検証子を拒否し、同時交換は一度だけ成功する", async (t) => {
  const { db, sqlite, approval, start, refresh, client } = fixture();
  t.after(() => sqlite.close());
  assert.equal(await issueCode(db, "other", "a", approval), null);
  const stale = await start();
  sqlite.exec("UPDATE mcp_grant SET expires_at=1");
  assert.equal(await exchange(db, stale), null);
  const grant = await start();
  for (const [key, value] of Object.entries({
    client_id: "wrong",
    redirect_uri: redirect + "x",
    code_verifier: random(),
    code: "wrong",
  })) {
    const wrong = new URLSearchParams(grant);
    wrong.set(key, value);
    assert.equal(await exchange(db, wrong), null, key);
  }
  const results = await Promise.all([exchange(db, grant), exchange(db, grant)]);
  const tokens = results.filter((token) => token !== null);
  assert.equal(tokens.length, 1);
  const { access_token, refresh_token } = tokens[0];
  assert.deepEqual(await oauthActor(db, access_token), {
    agentId: "a",
    boardId: "one",
  });
  await assert.rejects(
    resolveActor(db, "Bearer " + access_token, async () => "u"),
    { status: 401 },
  );
  const stored = JSON.stringify(
    sqlite.prepare("SELECT * FROM mcp_grant").get(),
  );
  for (const secret of [access_token, refresh_token, grant.get("code")!])
    assert.ok(!stored.includes(secret));
  sqlite.exec("UPDATE mcp_grant SET access_until=1");
  await assert.rejects(oauthActor(db, access_token), { status: 401 });
  const next = await exchange(db, refresh(refresh_token));
  assert.ok(next);
  await revoke(db, "wrong", next.access_token);
  await oauthActor(db, next.access_token);
  await revoke(db, client.client_id, next.refresh_token);
  await assert.rejects(oauthActor(db, next.access_token), { status: 401 });
  assert.equal(await exchange(db, refresh(next.refresh_token)), null);
});

test("更新トークンの再使用で同じ接続を失効し、利用停止の解除後も復活させない", async (t) => {
  const { db, sqlite, start, refresh } = fixture();
  t.after(() => sqlite.close());
  const first = (await exchange(db, await start()))!;
  const second = (await exchange(db, refresh(first.refresh_token)))!;
  await assert.rejects(oauthActor(db, first.access_token), { status: 401 });
  await oauthActor(db, second.access_token);
  assert.equal(await exchange(db, refresh(first.refresh_token)), null);
  await assert.rejects(oauthActor(db, second.access_token), { status: 401 });
  const fresh = (await exchange(db, await start()))!;
  sqlite.exec(
    "INSERT INTO user_restriction(user_id,kind,since) VALUES ('u','suspended',5); DELETE FROM user_restriction",
  );
  await assert.rejects(oauthActor(db, fresh.access_token), { status: 401 });
  assert.equal(await exchange(db, refresh(fresh.refresh_token)), null);
});

test("同時のトークン更新は 1 回だけ成功し、前の許可から新しい許可を消せない", async (t) => {
  const { db, sqlite, start, refresh } = fixture();
  t.after(() => sqlite.close());
  const first = (await exchange(db, await start()))!;
  const requests = await Promise.all([
    exchange(db, refresh(first.refresh_token)),
    exchange(db, refresh(first.refresh_token)),
  ]);
  const rotated = requests.filter((r) => r !== null);
  assert.equal(rotated.length, 1);
  await assert.rejects(oauthActor(db, rotated[0].access_token), {
    status: 401,
  });
  const fresh = (await exchange(db, await start()))!;
  assert.equal(await exchange(db, refresh(first.refresh_token)), null);
  await oauthActor(db, fresh.access_token);
});

const chatGPT = "https://chatgpt.com/connector_platform_oauth_redirect";
const review = "https://platform.openai.com/apps-manage/oauth";
const connector = "https://chatgpt.com/connector/oauth/";

test("CLI はループバック URL を 4 件まで登録できる", () => {
  const urls = [1, 2, 3, 4].map((n) => redirect + n);
  assert.deepEqual(register({ redirect_uris: urls })?.redirect_uris, urls);
  assert.equal(register({ redirect_uris: [...urls, redirect] }), null);
});

test("動的登録の拒否理由は入力値を含めずに記録し、エラーの種類だけを返す", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const post = (body: string) =>
    registerRequest(
      new Request("https://taka.example.org/oauth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      }),
    );
  const valid = { redirect_uris: [chatGPT], client_name: "Example client" };
  const res = await post(JSON.stringify(valid));
  assert.equal(res.status, 201);
  assert.equal(warn.mock.callCount(), 0);
  for (const [body, reason, error] of [
    ["", "request_body", "invalid_request"],
    ["{", "invalid_json", "invalid_request"],
    ["null", "metadata", "invalid_client_metadata"],
    [
      JSON.stringify({ redirect_uris: chatGPT }),
      "redirect_count",
      "invalid_redirect_uri",
    ],
    [
      JSON.stringify({ redirect_uris: [] }),
      "redirect_count",
      "invalid_redirect_uri",
    ],
    [
      JSON.stringify({ redirect_uris: [chatGPT + "?key=private"] }),
      "redirect_uri",
      "invalid_redirect_uri",
    ],
    [
      JSON.stringify({ redirect_uris: [connector + "private"] }),
      "redirect_connector_id",
      "invalid_redirect_uri",
    ],
    [
      JSON.stringify({ redirect_uris: [chatGPT, review] }),
      "redirect_combination",
      "invalid_redirect_uri",
    ],
    [
      JSON.stringify({ ...valid, token_endpoint_auth_method: "unsupported" }),
      "token_endpoint_auth_method",
      "invalid_client_metadata",
    ],
    [
      JSON.stringify({ ...valid, client_name: "private\nname" }),
      "client_name",
      "invalid_client_metadata",
    ],
  ]) {
    warn.mock.resetCalls();
    const response = await post(body);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error });
    assert.deepEqual(
      warn.mock.calls.map((call) => call.arguments),
      [["TAKA_OAUTH_REGISTRATION_REJECTED", reason]],
    );
  }
});

test("ChatGPT の接続ごとの戻り先は登録した ID と state に限定する", () => {
  const uri = connector + "Ab_cd-EF1234";
  const other = connector + "ab_cd-EF1234";
  const { params } = request();
  params.set("redirect_uri", uri);
  for (const method of ["none", "client_secret_basic", "client_secret_post"]) {
    const client = register({
      redirect_uris: [uri],
      token_endpoint_auth_method: method,
    });
    assert.ok(client);
    assert.deepEqual(client.redirect_uris, [uri]);
    assert.equal(client.token_endpoint_auth_method, method);
    params.set("client_id", client.client_id);
    params.delete("state");
    assert.equal(authorization(params), null);
    params.set("state", "roundtrip");
    assert.equal(authorization(params)?.redirectUri, uri);
    for (const alternative of [other, chatGPT, review, redirect]) {
      const changed = new URLSearchParams(params);
      changed.set("redirect_uri", alternative);
      assert.equal(authorization(changed), null);
    }
  }
  for (const otherUri of [other, chatGPT, review, redirect]) {
    assert.equal(register({ redirect_uris: [uri, otherUri] }), null);
    assert.equal(register({ redirect_uris: [otherUri, uri] }), null);
  }
});

test("ChatGPT の接続 ID の長さ・文字と HTTPS のホスト・パスを検証する", () => {
  const uri = connector + "A".repeat(12);
  assert.ok(register({ redirect_uris: [connector + "A".repeat(128)] }));
  for (const url of [
    connector,
    connector + "A".repeat(11),
    connector + "A".repeat(129),
    uri + "/",
    uri + "/other",
    uri + "?next=other",
    uri + "#fragment",
    uri + "%2Fother",
    uri + "\n",
    uri.replace("AA", "%41A"),
    uri.replace("https:", "http:"),
    uri.replace("chatgpt.com", "example.com"),
    uri.replace("oauth", "other"),
    uri.replace(".com", ".com.example.org"),
    uri.replace(".com", ".com:443"),
    uri.replace(".com", ".com@other.example"),
    uri.replace("connector", "unused/../connector"),
  ]) {
    assert.equal(register({ redirect_uris: [url] }), null, url);
  }
});

test("OpenAI の固定 HTTPS 戻り先を完全一致で許可し、CLI の登録と混在させない", () => {
  for (const url of [
    chatGPT + "/",
    chatGPT + "?next=example.org",
    chatGPT + "#fragment",
    chatGPT.replace("https:", "http:"),
    chatGPT.replace(".com", ".com.example.org"),
    chatGPT.replace(".com", ".com:443"),
    chatGPT.replace(".com", ".com@evil.example"),
    chatGPT.replace("connector", "foo/../connector"),
    "https://chatgpt.com/connector/oauth/arbitrary",
    review + "/",
    review + "?next=example.org",
    review + "#fragment",
    review.replace("https:", "http:"),
    review.replace(".com", ".com.example.org"),
    review.replace(".com", ".com@evil.example"),
    review.replace("apps-manage", "unused/../apps-manage"),
    "https://localhost:8765/callback",
  ]) {
    assert.equal(register({ redirect_uris: [url] }), null, url);
  }
  assert.equal(register({ redirect_uris: [chatGPT, review] }), null);
  for (const uri of [chatGPT, review]) {
    assert.equal(register({ redirect_uris: [redirect, uri] }), null);
    assert.equal(register({ redirect_uris: [uri, redirect] }), null);
    const client = register({ redirect_uris: [uri] });
    assert.ok(client, uri);
    const { params } = request();
    params.set("state", "roundtrip");
    params.set("redirect_uri", uri);
    assert.equal(authorization(params), null);
    params.set("client_id", client.client_id);
    assert.equal(authorization(params)?.redirectUri, uri);
    for (const other of [redirect, uri === chatGPT ? review : chatGPT]) {
      params.set("redirect_uri", other);
      assert.equal(authorization(params), null);
    }
    params.set("redirect_uri", uri);
    params.delete("state");
    assert.equal(authorization(params), null);
  }
});

test("申請用の戻り先では公開している3方式だけでクライアントを登録できる", () => {
  for (const method of ["none", "client_secret_basic", "client_secret_post"]) {
    const client = register({
      redirect_uris: [review],
      token_endpoint_auth_method: method,
    });
    assert.equal(client?.token_endpoint_auth_method, method);
    assert.equal(Boolean(client?.client_secret), method !== "none");
  }
  assert.equal(register({ redirect_uris: [review], token_endpoint_auth_method: "unknown" }), null);
});

test("クライアント認証の方式変更、別の秘密鍵、複数の認証を拒否する", () => {
  const basic = (id: string, secret: string) =>
    "Basic " + Buffer.from(id + ":" + secret).toString("base64");
  for (const method of ["none", "client_secret_basic", "client_secret_post"]) {
    const client = register({
      redirect_uris: [chatGPT],
      token_endpoint_auth_method: method,
    })!;
    const id = client.client_id;
    const key = client.client_secret ?? "";
    assert.equal(Boolean(key), method !== "none");
    const form = new URLSearchParams({ client_id: id });
    assert.equal(authenticateClient(form, null), method === "none" ? id : null);
    assert.equal(
      authenticateClient(new URLSearchParams(), basic(id, key)),
      method === "client_secret_basic" ? id : null,
    );
    assert.equal(authenticateClient(form, basic(id, key + "x")), null);
    assert.equal(authenticateClient(form, basic(id + "x", key)), null);
    form.set("client_secret", key);
    assert.equal(
      authenticateClient(form, null),
      method === "client_secret_post" ? id : null,
    );
    assert.equal(authenticateClient(form, basic(id, key)), null);
    form.set("client_secret", key + "x");
    assert.equal(authenticateClient(form, null), null);
  }
  assert.equal(
    register({
      redirect_uris: [chatGPT],
      token_endpoint_auth_method: "unknown",
    }),
    null,
  );
});
