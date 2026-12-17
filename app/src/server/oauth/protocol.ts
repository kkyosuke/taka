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

// RFC 9207 lets ChatGPT use its stable redirect. Never accept a host wildcard.
const chatGptRedirect = "https://chatgpt.com/connector_platform_oauth_redirect";
export const clientMethods = [
  "none",
  "client_secret_post",
  "client_secret_basic",
];
function callback(value: unknown): value is string {
  if (value === chatGptRedirect) return true;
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

// The signed client ID binds the redirect list and authentication method.
export function register(input: Record<string, unknown>) {
  const urls = input.redirect_uris;
  if (
    !Array.isArray(urls) ||
    !urls.length ||
    urls.length > 4 ||
    !urls.every(callback)
  )
    return null;
  // Keep public native registrations compatible. Never mix loopback and hosted
  // redirects in a single registration, even with the same client_name.
  const hosted = urls.includes(chatGptRedirect);
  if (hosted && urls.length !== 1) return null;
  const method =
    input.token_endpoint_auth_method === undefined
      ? "none"
      : input.token_endpoint_auth_method;
  if (typeof method !== "string" || !clientMethods.includes(method))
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
    JSON.stringify({ urls, name, method, nonce: random() }),
  ).toString("base64url");
  const client_id = payload + "." + sign("client", payload);
  return {
    client_id,
    ...(method === "none"
      ? {}
      : {
          client_secret: sign("client-secret", client_id),
          client_secret_expires_at: 0,
        }),
    client_name: name,
    redirect_uris: urls,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: method,
    scope: "mcp",
  };
}

function registration(clientId: string) {
  if (!clientId || clientId.length > 2500) return null;
  const [payload, mac, ...extra] = clientId.split(".");
  if (!mac || extra.length || !equal(mac, sign("client", payload))) return null;
  return JSON.parse(Buffer.from(payload, "base64url").toString()) as {
    urls: string[];
    name: string;
    method?: string;
  };
}

// The only basic credentials we issue contain URL-safe characters.
export function authenticateClient(p: URLSearchParams, header: string | null) {
  let id = p.get("client_id") ?? "";
  let secret = p.get("client_secret");
  if (header !== null) {
    if (
      secret !== null ||
      header.length > 4096 ||
      !/^Basic [A-Za-z0-9+/]+=*$/i.test(header)
    )
      return null;
    const decoded = Buffer.from(header.slice(6), "base64").toString();
    const split = decoded.indexOf(":");
    if (split < 1 || (p.has("client_id") && id !== decoded.slice(0, split)))
      return null;
    id = decoded.slice(0, split);
    secret = decoded.slice(split + 1);
  }
  const client = registration(id);
  if (!client) return null;
  // Registrations issued before client authentication were all public.
  const method = client.method ?? "none";
  if (method === "none") return secret === null ? id : null;
  if (
    method !== (header === null ? "client_secret_post" : "client_secret_basic")
  )
    return null;
  return secret && equal(secret, sign("client-secret", id)) ? id : null;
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
    (redirect === chatGptRedirect && !state) ||
    (state?.length ?? 0) > 1024
  )
    return null;
  const client = registration(clientId);
  if (!client) return null;
  // RFC 8252 permits the loopback port to change between sessions.
  const url = new URL(redirect);
  if (
    !client.urls.some((uri) => {
      if (url.protocol === "https:") return uri === redirect;
      const registered = new URL(uri);
      return (
        registered.protocol === "http:" &&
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
