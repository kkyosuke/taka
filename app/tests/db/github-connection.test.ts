import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { localDatabase } from "../../src/server/db/local.ts";
import {
  addGithub, beginGithub, disconnectGithub, finishGithub, githubConfig, githubStatus,
} from "../../src/server/integrations/github.ts";

const env = {
  BETTER_AUTH_URL: "https://board.example.test",
  BETTER_AUTH_SECRET: "test".repeat(10),
  TAKA_GITHUB_CLIENT_ID: "Iv1.demo-taka",
  TAKA_GITHUB_CLIENT_SECRET: "private".repeat(5),
  TAKA_GITHUB_APP_SLUG: "taka-example",
};
const config = githubConfig(env)!;
const session = { userId:"a", sessionId:"first" };
const account = { id:456, login:"aozora" };

function setup(t: TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON; CREATE TABLE user(id TEXT PRIMARY KEY); INSERT INTO user VALUES('a'),('b');");
  sql.exec(readFileSync(new URL("../../drizzle/0050_github_connection.sql", import.meta.url), "utf8"));
  const db = localDatabase(sql);
  const start = async () => {
    await addGithub(db, session.userId);
    const auth = await beginGithub(db, config, session);
    assert.ok(auth);
    const url = new URL(auth);
    const state = url.searchParams.get("state")!;
    const params = new URLSearchParams({ state, code:"returned" });
    return { url, params };
  };
  const saved = () => JSON.stringify(sql.prepare("SELECT * FROM github_connection ORDER BY user_id").all());
  return { db, sql, start, saved };
}

function provider(challenge: string, expires = 3600, user = account) {
  const calls: string[] = [];
  const send: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push(url);
    assert.equal(init?.redirect, "manual");
    if (url === "https://github.com/login/oauth/access_token") {
      assert.equal(init?.method, "POST");
      const params = init.body as URLSearchParams;
      assert.equal(params.get("client_secret"), env.TAKA_GITHUB_CLIENT_SECRET);
      if (params.has("refresh_token")) {
        assert.equal(params.get("refresh_token"), "refresh-key");
        return Response.json({ access_token:"renewed-key", expires_in:7200, refresh_token:"renewed-refresh" });
      }
      assert.equal(createHash("sha256").update(params.get("code_verifier")!).digest("base64url"), challenge);
      assert.equal(params.get("redirect_uri"), config.callback);
      return Response.json({ access_token:"access-key", expires_in:expires, refresh_token:"refresh-key" });
    }
    const auth = new Headers(init?.headers).get("authorization");
    if (url === "https://api.github.com/user") {
      assert.equal(auth,"Bearer access-key");
      return Response.json({ ...user, email:"not-returned@example.test" });
    }
    assert.equal(url, "https://api.github.com/user/installations?per_page=100");
    assert.equal(auth, expires <= 60 ? "Bearer renewed-key" : "Bearer access-key");
    return Response.json({ total_count:2, installations:[
      { account:{login:"bookclub", type:"Organization"}, permissions:{pull_requests:"read"}, repository_selection:"selected" },
      { account:{login:"aozora", type:"User"}, permissions:{pull_requests:"read"}, repository_selection:"all", suspended_at:"2026-12-10" },
    ] });
  };
  return { send, calls };
}

test("未設定なら接続を開始せず、本人の認可だけでインストール先を確認する", async t => {
  const { db, start, saved, sql } = setup(t);
  assert.throws(() => sql.exec("INSERT INTO github_connection(user_id,login) VALUES ('a','incomplete')"), /github_identity/);
  assert.throws(() => sql.exec("INSERT INTO github_connection(user_id) VALUES ('unknown')"), /FOREIGN KEY/);
  assert.equal(githubConfig({ ...env, TAKA_GITHUB_CLIENT_SECRET: "" }), null);
  assert.equal((await githubStatus(db, null, "a")).status, "unconfigured");
  const { url, params } = await start();
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.has("scope"), false);
  assert.ok(!url.href.includes(config.clientSecret));
  assert.ok(!saved().includes(params.get("state")!));
  const { send, calls } = provider(url.searchParams.get("code_challenge")!);
  assert.equal(await finishGithub(db, config, session, params, send), "connected");
  assert.equal(await finishGithub(db, config, session, params, send), "invalid");
  assert.equal(calls.length, 2);
  assert.doesNotMatch(saved(), /access-key|refresh-key|not-returned/);
  assert.deepEqual(await githubStatus(db, config, "a", send), {
    added:true, status:"connected", login:"aozora", installUrl:"https://github.com/apps/taka-example/installations/new", more:false,
    accounts:[
      { name:"bookclub", organization:true, selected:true, readable:true },
      { name:"aozora", organization:false, selected:false, readable:false },
    ],
  });
  assert.deepEqual(await githubStatus(db, config, "b", send), { added:false, status:"available", login:null });
  assert.equal((await githubStatus(db, config, "a", async () => new Response(null, { status:503 }))).status, "unavailable");
  await disconnectGithub(db,"b");
  sql.exec("UPDATE github_connection SET user_id='b' WHERE user_id='a'");
  assert.equal((await githubStatus(db, config, "b", send)).status,"reconnect");
  assert.equal(calls.length,3);
  sql.exec("UPDATE github_connection SET user_id='a' WHERE user_id='b'");
  const unauthorized = async () => new Response(null, {status:401});
  assert.equal((await githubStatus(db, config, "a", unauthorized)).status, "reconnect");
  assert.equal((await githubStatus(db, config, "a", send)).status,"reconnect");
  assert.equal(calls.length,3);
  sql.exec("DELETE FROM user WHERE id='a'");
  assert.equal(saved(),"[]");
});

test("別ユーザー・別セッション・期限切れ・古い認証を交換前に拒否する", async t => {
  const { db, start, sql } = setup(t);
  const { params } = await start();
  const { send, calls } = provider("not-used");
  for (const wrong of [{ ...session, userId:"b" }, { ...session, sessionId:"other" }])
    assert.equal(await finishGithub(db, config, wrong, params, send), "invalid");
  const next = await start();
  assert.equal(await finishGithub(db, config, session, params, send), "invalid");
  sql.exec("UPDATE github_connection SET state_until=0");
  assert.equal(await finishGithub(db, config, session, next.params, send), "invalid");
  const last = await start();
  last.params.set("error","access_denied");
  assert.equal(await finishGithub(db, config, session, last.params, send),"cancelled");
  assert.equal(calls.length,0);
});

test("期限前に更新し、別アカウントでの上書きや認証中の解除後の再接続を防ぐ", async t => {
  const { db, start, saved } = setup(t);
  const first = await start();
  const { send, calls } = provider(first.url.searchParams.get("code_challenge")!, 30);
  await finishGithub(db, config, session, first.params, send);
  const old = saved();
  assert.equal((await githubStatus(db, config, "a", send)).status, "connected");
  assert.notEqual(saved(), old);
  assert.doesNotMatch(saved(), /renewed-key|renewed-refresh/);
  await githubStatus(db, config, "a", send);
  assert.equal(calls.filter(url => url.endsWith("/access_token")).length,2);
  const other = await start();
  const another = provider(other.url.searchParams.get("code_challenge")!, 3600, { id:457,login:"other" });
  assert.equal(await finishGithub(db, config, session, other.params, another.send), "different");
  assert.equal((await githubStatus(db, config, "a", send)).login,"aozora");
  const last = await start();
  const fresh = provider(last.url.searchParams.get("code_challenge")!);
  const result = await finishGithub(db, config, session, last.params, async (input, init) => {
    if (String(input).endsWith("/user")) await disconnectGithub(db, "a");
    return fresh.send(input,init);
  });
  assert.equal(result,"invalid");
  assert.equal(saved(),"[]");
});

test("認証先のリダイレクトには追従せず、応答の認証情報も受け入れない", async t => {
  const { db, start } = setup(t);
  const { params } = await start();
  let count = 0;
  await assert.rejects(finishGithub(db, config, session, params, async (_input, init) => {
    count++;
    assert.equal(init?.redirect, "manual");
    return Response.json({ access_token:"unexpected" }, {
      status:307, headers:{ Location:"https://other.example.test" },
    });
  }), /GitHub unavailable/);
  assert.equal(count, 1);
  assert.equal((await githubStatus(db, config, "a")).status, "available");
});

test("サービス追加は本人だけに保存し、既存の認証と他のタブの連携を壊さない", async t => {
  const { db, start, saved } = setup(t);
  assert.equal(await beginGithub(db, config, session), null);
  assert.equal(saved(), "[]");
  await addGithub(db, "a");
  assert.deepEqual(await githubStatus(db, config, "a"), { added:true, status:"available", login:null });
  assert.deepEqual(await githubStatus(db, null, "a"), { added:true, status:"unconfigured", login:null });
  assert.equal((await githubStatus(db, config, "b")).added, false);
  const { url, params } = await start();
  const pending = saved();
  await addGithub(db, "a");
  assert.equal(saved(), pending);
  const { send } = provider(url.searchParams.get("code_challenge")!);
  assert.equal(await finishGithub(db, config, session, params, send), "connected");
  const linked = saved();
  await addGithub(db, "a");
  assert.equal(await disconnectGithub(db, "a", true), false);
  assert.equal(saved(), linked);
  assert.equal(await disconnectGithub(db, "a"), true);
  assert.equal((await githubStatus(db, config, "a")).added, false);
  const next = await start();
  assert.equal(await disconnectGithub(db, "a", true), true);
  assert.equal(await finishGithub(db, config, session, next.params, send), "invalid");
  assert.equal(saved(), "[]");
});

test("再認証のキャンセルや失敗では元の連携を維持し、認可コードを再利用できない", async t => {
  const { db, start } = setup(t);
  const { url, params } = await start();
  const { send } = provider(url.searchParams.get("code_challenge")!);
  assert.equal(await finishGithub(db, config, session, params, send), "connected");
  const before = await githubStatus(db, config, "a", send);
  const cancelled = await start();
  cancelled.params.delete("code");
  cancelled.params.set("error", "access_denied");
  assert.equal(await finishGithub(db, config, session, cancelled.params, send), "cancelled");
  assert.deepEqual(await githubStatus(db, config, "a", send), before);
  const retry = await start();
  await assert.rejects(finishGithub(db, config, session, retry.params, async () =>
    Response.json({ error:"bad_verification_code" })), /authorization failed/);
  assert.equal(await finishGithub(db, config, session, retry.params, send), "invalid");
  assert.deepEqual(await githubStatus(db, config, "a", send), before);
});

test("更新トークンの失効と一時的な障害を区別し、解除と競合しても連携を復活させない", async t => {
  const { db, start, saved } = setup(t);
  const { url, params } = await start();
  const { send } = provider(url.searchParams.get("code_challenge")!, 30);
  assert.equal(await finishGithub(db, config, session, params, send), "connected");
  const original = saved();
  const status = (reply: typeof fetch) => githubStatus(db, config, "a", reply);
  assert.equal((await status(async () => new Response(null, { status:503 }))).status, "unavailable");
  assert.equal(saved(), original);
  assert.equal((await status(async () => Response.json({ error:"bad_refresh_token" }))).status, "reconnect");
  assert.equal((await status(send)).status, "reconnect");
  const next = await start();
  const fresh = provider(next.url.searchParams.get("code_challenge")!, 30);
  assert.equal(await finishGithub(db, config, session, next.params, fresh.send), "connected");
  await status(async (input, init) => {
    await disconnectGithub(db, "a");
    return send(input, init);
  });
  assert.equal(saved(), "[]");
  assert.equal((await status(send)).added, false);
});
