import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import {
  authenticateClient,
  authorization,
  random,
  register,
  resource,
  targetError,
} from "../../src/server/oauth/protocol.ts";
import {
  issueCode,
  exchange,
  oauthActor,
  revoke,
} from "../../src/server/oauth/grants.ts";
import { resolveActor } from "../../src/server/tasks/identity.ts";

process.env.BETTER_AUTH_URL = "https://taka.example.org";
process.env.BETTER_AUTH_SECRET = random();

const redirect = "http://127.0.0.1:38123/callback";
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

test("OpenAI の固定 HTTPS 戻り先だけを許可し、CLI の登録と混在させない", () => {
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
