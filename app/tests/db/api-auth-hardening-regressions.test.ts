import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { authSettings } from "../../src/lib/auth-settings.ts";
import {
  boundAuthRequest,
  MAX_AUTH_BODY_BYTES,
  withNoStoreAuthHeaders,
} from "../../src/server/auth-http.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { authSchema } from "../../src/server/db/schema/auth.ts";
import { parseBody } from "../../src/server/tasks/validation.ts";
import { formatStorageBytes } from "../../src/shared/plans.ts";

process.env.BETTER_AUTH_URL = "https://taka.example.org";
process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("hex");

function createAuthFixture(signupPolicy: string | undefined) {
  const sqlite = new DatabaseSync(":memory:");
  const initialSql = readFileSync(
    new URL("../../drizzle/0000_initial.sql", import.meta.url),
    "utf8",
  );
  for (const stmt of initialSql.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (trimmed) sqlite.exec(trimmed);
  }
  const db = localDatabase(sqlite);
  const sent = new Map<string, string>();
  const auth = betterAuth({
    ...authSettings(
      db,
      {
        sendCode: async (email, otp) => {
          sent.set(email, otp);
        },
      },
      signupPolicy,
    ),
    advanced: { ipAddress: { ipAddressHeaders: ["x-test-ip"] } },
    database: drizzleAdapter(db, { provider: "sqlite", schema: authSchema }),
  });
  return { sqlite, db, auth, sent };
}

const restricted = {
  status: "FORBIDDEN",
  body: { code: "SIGNUP_RESTRICTED", message: "Registration is restricted" },
};

test("新規登録では指定した各アドレスだけに OTP を発行し、どちらも登録できる", async (t) => {
  const allowed = ["owner@example.test", "guest@example.test"];
  const policy = allowed
    .map((email) => createHash("sha256").update(email).digest("hex"))
    .join(",");
  const { sqlite, auth, sent } = createAuthFixture(policy);
  t.after(() => sqlite.close());
  const send = (email: string) =>
    auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });

  await assert.rejects(send("guest+alias@example.test"), restricted);
  assert.equal(sent.size, 0);
  for (const email of allowed) {
    await assert.doesNotReject(send(email.toUpperCase()));
    const otp = sent.get(email);
    assert.ok(otp);
    const { user } = await auth.api.signInEmailOTP({ body: { email, otp } });
    assert.equal(user.email, email);
  }
});

test("単一ハッシュは引き続き有効で、設定の欠落や不正な要素があれば新規登録を拒否する", async (t) => {
  const email = "owner@example.test";
  const hash = createHash("sha256").update(email).digest("hex");
  for (const policy of [hash, undefined, "", hash + ",", "open," + hash, hash + "," + "x".repeat(64)]) {
    const { sqlite, auth, sent } = createAuthFixture(policy);
    t.after(() => sqlite.close());
    const request = auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
    if (policy === hash) {
      await request;
      assert.ok(sent.has(email));
    } else {
      await assert.rejects(request, restricted);
      assert.equal(sent.size, 0);
    }
  }
});

test("parseBody は 256 KiB を超える Content-Length およびストリーミング本体を 413 で拒否し、不正 UTF-8 を 400 にする", async () => {
  const maxBytes = 256 * 1024;

  // 1. Content-Length が上限超過ならストリームを読まずに 413
  let readStarted = false;
  const unreadStream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        readStarted = true;
        controller.enqueue(new TextEncoder().encode("{}"));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  await assert.rejects(
    parseBody(
      new Request("https://taka.example.org/api/tasks/requests", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(maxBytes + 1),
        },
        body: unreadStream,
        duplex: "half",
      } as RequestInit),
    ),
    { status: 413 },
  );
  assert.equal(readStarted, false);
  await unreadStream.cancel();

  // 2. 不正な Content-Length 値は 400
  await assert.rejects(
    parseBody(
      new Request("https://taka.example.org/api/tasks/requests", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": "not-a-number",
        },
        body: "{}",
      }),
    ),
    { status: 400 },
  );

  // 3. Content-Length なしのチャンク配信で上限超過 -> reader.cancel() して 413
  let cancelled = false;
  let pulled = 0;
  const chunk = new Uint8Array(150 * 1024).fill(0x61);
  const bigStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      if (pulled <= 3) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(
    parseBody(
      new Request("https://taka.example.org/api/tasks/requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: bigStream,
        duplex: "half",
      } as RequestInit),
    ),
    { status: 413 },
  );
  assert.equal(cancelled, true);

  // 4. JSON 文字列内の不正な UTF-8 バイト列も置換文字化せず fatal デコードで 400
  const badUtf8Prefix = new TextEncoder().encode('{"title":"');
  const badUtf8Suffix = new TextEncoder().encode('"}');
  const badUtf8Body = new Uint8Array(badUtf8Prefix.length + 2 + badUtf8Suffix.length);
  badUtf8Body.set(badUtf8Prefix, 0);
  badUtf8Body.set([0xff, 0xfe], badUtf8Prefix.length);
  badUtf8Body.set(badUtf8Suffix, badUtf8Prefix.length + 2);
  await assert.rejects(
    parseBody(
      new Request("https://taka.example.org/api/tasks/requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: badUtf8Body,
      }),
    ),
    { status: 400 },
  );

  // 5. 上限ちょうどの正当な JSON（マルチバイト分割含む）は受理
  const prefix = '{"text":"';
  const suffix = '"}';
  const exactPayload = prefix + "a".repeat(maxBytes - prefix.length - suffix.length) + suffix;
  assert.equal(Buffer.byteLength(exactPayload, "utf8"), maxBytes);
  const parsed = await parseBody(
    new Request("https://taka.example.org/api/tasks/requests", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: exactPayload,
    }),
  );
  assert.equal(typeof parsed.text, "string");
  assert.equal((parsed.text as string).length, maxBytes - prefix.length - suffix.length);

  // マルチバイト UTF-8 がチャンク境界で分割されても正しく復元される
  const utf8Bytes = new TextEncoder().encode('{"title":"日本語テスト"}');
  const splitStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(utf8Bytes.subarray(0, 11));
      controller.enqueue(utf8Bytes.subarray(11));
      controller.close();
    },
  });
  const splitParsed = await parseBody(
    new Request("https://taka.example.org/api/tasks/requests", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: splitStream,
      duplex: "half",
    } as RequestInit),
  );
  assert.deepEqual(splitParsed, { title: "日本語テスト" });

  // 事前読込済み body 引数（readAskBody 経由など）は 256 KiB 超でも解析できる
  const largePreRead = JSON.stringify({ data: "x".repeat(maxBytes + 1024) });
  const preParsed = await parseBody(
    new Request("https://taka.example.org/api/tasks/ask", {
      method: "POST",
      headers: { "content-type": "application/json" },
    }),
    largePreRead,
  );
  assert.equal((preParsed.data as string).length, maxBytes + 1024);
});

test("authSettings は /update-user と /sign-in/email-otp の不正なプロフィール入力・image 注入を 400 で拒否する", async (t) => {
  const { sqlite, auth, sent } = createAuthFixture("open");
  t.after(() => sqlite.close());

  let seq = 0;
  const postAuth = (path: string, body: unknown, cookie?: string) =>
    auth.handler(
      new Request(`https://taka.example.org/api/auth${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://taka.example.org",
          "x-test-ip": `198.51.100.${++seq}`,
          ...(cookie ? { cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
    );

  // 1. OTP 送信 -> 不正な image / name を含むサインインは 400 で拒否
  const email = "profile-check@example.test";
  const sendRes = await postAuth("/email-otp/send-verification-otp", {
    email,
    type: "sign-in",
  });
  assert.equal(sendRes.status, 200);
  const otp = sent.get(email);
  assert.ok(otp);

  for (const badSignIn of [
    { email, otp, image: "javascript:alert(1)" },
    { email, otp, name: "A".repeat(65) },
    { email, otp, name: "bad\0name" },
    { email, otp, name: 123 },
  ]) {
    const res = await postAuth("/sign-in/email-otp", badSignIn);
    assert.equal(res.status, 400, JSON.stringify(badSignIn));
  }

  // 正当な OTP サインイン（name 省略）は 200 で成功し、セッション Cookie を取得
  const signInRes = await postAuth("/sign-in/email-otp", { email, otp });
  assert.equal(signInRes.status, 200);
  const cookies = signInRes.headers.getSetCookie();
  const cookieHeader = cookies.map((c) => c.split(";")[0]).join("; ");
  assert.ok(cookieHeader.length > 0);

  // 2. /update-user で不正な name / image / 未知フィールドをすべて 400 で拒否（500 や 200 にしない）
  for (const badUpdate of [
    { name: null },
    { name: { a: 1 } },
    { name: "" },
    { name: "   " },
    { name: "A".repeat(65) },
    { name: "bad\0name" },
    { image: "javascript:alert(1)" },
    { name: "有効名", image: "https://evil.example/x.png" },
    { name: "有効名", extra: true },
    {},
  ]) {
    const res = await postAuth("/update-user", badUpdate, cookieHeader);
    assert.equal(res.status, 400, JSON.stringify(badUpdate));
  }

  // 正当な名前更新は 200 で保存される
  const okUpdate = await postAuth("/update-user", { name: "田中太郎" }, cookieHeader);
  assert.equal(okUpdate.status, 200);
  const stored = sqlite
    .prepare("SELECT name, image FROM user WHERE email = ?")
    .get(email) as { name: string; image: string | null };
  assert.equal(stored.name, "田中太郎");
  assert.equal(stored.image, null);

  // name 指定付きの正当な新規サインインも 200 で成功する
  const email2 = "named-user@example.test";
  assert.equal(
    (await postAuth("/email-otp/send-verification-otp", { email: email2, type: "sign-in" })).status,
    200,
  );
  const okNamed = await postAuth("/sign-in/email-otp", {
    email: email2,
    otp: sent.get(email2),
    name: "山田花子",
  });
  assert.equal(okNamed.status, 200);
});

test("formatStorageBytes は 1 GiB 以上の正確な MiB 倍数でも MB に戻らず GB 表記を維持する", () => {
  const MiB = 1024 * 1024;
  const GiB = 1024 * MiB;
  assert.equal(formatStorageBytes(1536 * MiB), "1.5 GB");
  assert.equal(formatStorageBytes(5 * GiB - 50 * MiB), "4.9 GB");
  assert.equal(formatStorageBytes(1025 * MiB), "1.0 GB");
  assert.equal(formatStorageBytes(1 * GiB), "1 GB");
  assert.equal(formatStorageBytes(50 * MiB), "50 MB");
  assert.equal(formatStorageBytes(1023 * MiB), "1023 MB");
});

test("/api/auth/[...all]/route.ts は POST ボディ上限と Cache-Control: private, no-store を適用する", () => {
  const routeSrc = readFileSync(
    new URL("../../src/app/api/auth/[...all]/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(routeSrc, /await\s+boundAuthRequest\s*\(/);
  assert.match(routeSrc, /withNoStoreAuthHeaders\s*\(/);
});

test("boundAuthRequest は 64 KiB 超の POST を 413 + no-store で遮断し、withNoStoreAuthHeaders は複数 Set-Cookie を保持する", async () => {
  assert.equal(MAX_AUTH_BODY_BYTES, 64 * 1024);

  // GET はそのまま通過する
  const getReq = new Request("https://taka.example.org/api/auth/get-session", {
    method: "GET",
  });
  const getRes = await boundAuthRequest(getReq);
  assert.equal(getRes, getReq);

  // Content-Length 不正値は 400 + no-store
  const badLen = await boundAuthRequest(
    new Request("https://taka.example.org/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "abc" },
      body: "{}",
    }),
  );
  assert.ok(badLen instanceof Response);
  assert.equal(badLen.status, 400);
  assert.equal(badLen.headers.get("cache-control"), "private, no-store");

  // Content-Length 超過はストリーム未読のまま 413 + no-store
  let readStarted = false;
  const unread = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        readStarted = true;
        controller.enqueue(new TextEncoder().encode("{}"));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const overLen = await boundAuthRequest(
    new Request("https://taka.example.org/api/auth/sign-in/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(MAX_AUTH_BODY_BYTES + 1),
      },
      body: unread,
      duplex: "half",
    } as RequestInit),
  );
  assert.ok(overLen instanceof Response);
  assert.equal(overLen.status, 413);
  assert.equal(overLen.headers.get("cache-control"), "private, no-store");
  assert.equal(readStarted, false);
  await unread.cancel();

  // チャンク配信で 64 KiB 超過なら cancel して 413 + no-store
  let cancelled = false;
  let pulled = 0;
  const bigChunk = new Uint8Array(40 * 1024).fill(0x78);
  const bigStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      if (pulled <= 3) controller.enqueue(bigChunk);
      else controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  const overStream = await boundAuthRequest(
    new Request("https://taka.example.org/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bigStream,
      duplex: "half",
    } as RequestInit),
  );
  assert.ok(overStream instanceof Response);
  assert.equal(overStream.status, 413);
  assert.equal(overStream.headers.get("cache-control"), "private, no-store");
  assert.equal(cancelled, true);

  // 64 KiB ちょうどの POST は本文・ヘッダーを保持した Request として返す
  const exactPayload = JSON.stringify({ pad: "a".repeat(MAX_AUTH_BODY_BYTES - 10) });
  assert.equal(Buffer.byteLength(exactPayload, "utf8"), MAX_AUTH_BODY_BYTES);
  const okBounded = await boundAuthRequest(
    new Request("https://taka.example.org/api/auth/update-user", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-custom": "keep",
      },
      body: exactPayload,
    }),
  );
  assert.ok(okBounded instanceof Request);
  assert.equal(okBounded.headers.get("x-custom"), "keep");
  assert.equal(await okBounded.text(), exactPayload);

  // withNoStoreAuthHeaders は複数 Set-Cookie を壊さず Cache-Control を上書きする
  const rawHeaders = new Headers();
  rawHeaders.append("set-cookie", "better-auth.session_token=tok1; Path=/; HttpOnly");
  rawHeaders.append("set-cookie", "better-auth.session_data=dat2; Path=/; HttpOnly");
  rawHeaders.set("cache-control", "public, max-age=3600");
  const rawRes = new Response(JSON.stringify({ ok: true }), {
    status: 201,
    headers: rawHeaders,
  });
  const secured = withNoStoreAuthHeaders(rawRes);
  assert.equal(secured.status, 201);
  assert.equal(secured.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(secured.headers.getSetCookie(), [
    "better-auth.session_token=tok1; Path=/; HttpOnly",
    "better-auth.session_data=dat2; Path=/; HttpOnly",
  ]);
  assert.deepEqual(await secured.json(), { ok: true });
});
