import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export const issuer = () => new URL(process.env.BETTER_AUTH_URL!).origin;
export const resource = () => issuer() + "/mcp";
export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const random = () => randomBytes(32).toString("base64url");
export const metadataHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "no-store",
};

export function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", Pragma: "no-cache" },
  });
}
export function invalid(error = "invalid_request") {
  return json({ error }, 400);
}

export async function body(request: Request, json = false) {
  const type = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (
    type !== (json ? "application/json" : "application/x-www-form-urlencoded")
  )
    return null;
  if (Number(request.headers.get("content-length")) > 16384) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let raw = "",
    size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return raw + decoder.decode();
    size += value.byteLength;
    if (size > 16384) {
      await reader.cancel();
      return null;
    }
    raw += decoder.decode(value, { stream: true });
  }
}

export function unique(params: URLSearchParams) {
  return new Set(params.keys()).size === params.size;
}

// Domain-separate signed public registrations, browser approvals and refresh families.
export function sign(kind: string, value: string) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) throw Error("Missing auth secret");
  return createHmac("sha256", secret)
    .update(JSON.stringify(["taka:mcp:v1", resource(), kind, value]))
    .digest("base64url");
}
export function equal(value: string, expected: string) {
  const a = Buffer.from(value),
    b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function callback(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > 256 ||
    !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}\/[\w./~-]*$/.test(
      value,
    )
  )
    return false;
  try {
    return new URL(value).href === value;
  } catch {
    return false;
  }
}

// Only native public clients. No registry writes or outbound metadata fetches.
export function register(input: Record<string, unknown>) {
  const urls = input.redirect_uris;
  if (
    !Array.isArray(urls) ||
    !urls.length ||
    urls.length > 4 ||
    !urls.every(callback)
  )
    return null;
  if (
    input.token_endpoint_auth_method !== undefined &&
    input.token_endpoint_auth_method !== "none"
  )
    return null;
  const name = input.client_name ?? "MCP";
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 80 ||
    /[\p{Cc}\p{Cf}]/u.test(name)
  )
    return null;
  const payload = Buffer.from(
    JSON.stringify({ urls, name, nonce: random() }),
  ).toString("base64url");
  return {
    client_id: payload + "." + sign("client", payload),
    client_name: name,
    redirect_uris: urls,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: "mcp",
  };
}

export function targetError(p: URLSearchParams) {
  if (!unique(p)) return "invalid_request";
  if (p.has("resource") && p.get("resource") !== resource())
    return "invalid_target";
  if (p.has("scope") && p.get("scope") !== "mcp") return "invalid_scope";
}

export function authorization(p: URLSearchParams) {
  if (
    targetError(p) ||
    p.get("response_type") !== "code" ||
    p.get("code_challenge_method") !== "S256"
  )
    return null;
  const challenge = p.get("code_challenge") ?? "";
  const redirect = p.get("redirect_uri") ?? "";
  const clientId = p.get("client_id") ?? "";
  const state = p.get("state");
  if (
    !/^[\w-]{43}$/.test(challenge) ||
    !callback(redirect) ||
    clientId.length > 2500 ||
    (state?.length ?? 0) > 1024
  )
    return null;
  const [payload, mac, ...extra] = clientId.split(".");
  if (!mac || extra.length || !equal(mac, sign("client", payload))) return null;
  const client: { urls: string[]; name: string } = JSON.parse(
    Buffer.from(payload, "base64url").toString(),
  );
  // RFC 8252 permits the loopback port to change between sessions.
  const url = new URL(redirect);
  if (
    !client.urls.some((uri) => {
      const registered = new URL(uri);
      return (
        registered.hostname === url.hostname &&
        registered.pathname === url.pathname
      );
    })
  )
    return null;
  return {
    clientName: client.name,
    clientHash: hash(clientId),
    redirectUri: redirect,
    challenge,
    state,
  };
}

export function approval(sessionId: string, query: string, time: string) {
  return sign("consent", JSON.stringify([sessionId, query, time]));
}
