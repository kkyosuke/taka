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
export function invalidClient(authHeader: string | null) {
  if (authHeader === null) return invalid("invalid_client");
  return Response.json(
    { error: "invalid_client" },
    {
      status: 401,
      headers: {
        "Cache-Control": "no-store",
        Pragma: "no-cache",
        "WWW-Authenticate": 'Basic realm="taka"',
      },
    },
  );
}

const recognizedAuthorizeParams = [
  "client_id",
  "redirect_uri",
  "response_type",
  "code_challenge",
  "code_challenge_method",
  "resource",
  "scope",
  "state",
] as const;

export function authorizationQuery(params: URLSearchParams) {
  const filtered = new URLSearchParams();
  for (const key of recognizedAuthorizeParams) {
    const val = params.get(key);
    if (val !== null) filtered.set(key, val);
  }
  return filtered.toString();
}

export async function body(request: Request, json = false, maxBytes = 16384) {
  const type = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (
    type !== (json ? "application/json" : "application/x-www-form-urlencoded")
  )
    return null;
  if (Number(request.headers.get("content-length")) > maxBytes) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let raw = "",
    size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return raw + decoder.decode();
    size += value.byteLength;
    if (size > maxBytes) {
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

const openaiFixedRedirects = new Set([
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://platform.openai.com/apps-manage/oauth",
]);
const connectorPrefix = "https://chatgpt.com/connector/oauth/";
function openaiRedirect(value: string) {
  // Check the raw URL before normalization. A connector ID is one path segment.
  return (
    openaiFixedRedirects.has(value) ||
    (value.startsWith(connectorPrefix) &&
      /^[A-Za-z0-9_-]{12,128}$/.test(value.slice(connectorPrefix.length)))
  );
}
const grokHostedRedirects = new Set([
  "https://www.cursor.com/agents/mcp/oauth/callback",
  "https://www.cursor.com/bot/mcp/oauth/callback",
  "https://grok.com/connectors-oauth-exchange-code/",
  "https://console.x.ai/connectors-oauth-exchange-code/",
]);
const ignoredLegacyCursorRedirect =
  "cursor://anysphere.cursor-mcp/oauth/callback";
const museHostedRedirects = new Set([
  "https://agent.meta.ai/api/hatch/oauth/callback",
  "https://muse.ai/api/hatch/oauth/callback",
  "https://platform.muse.ai/oauth/credential-test/callback",
]);
// Google's relay is shared with other apps. Match the raw Gemini callback only.
function geminiConnectorId(value: string) {
  return /^https:\/\/oauth-redirect(?:-sandbox|-test)?\.googleusercontent\.com\/[ra]\/user_bound_custom-mcp-([A-Za-z0-9_-]{1,128})$/.exec(value)?.[1];
}
type HostedRedirectKind = "openai" | "grok" | "muse" | "gemini";
function hostedRedirectKind(value: string): HostedRedirectKind | null {
  if (openaiRedirect(value)) return "openai";
  if (grokHostedRedirects.has(value)) return "grok";
  if (museHostedRedirects.has(value)) return "muse";
  if (geminiConnectorId(value)) return "gemini";
  return null;
}
function hostedRedirect(value: string) {
  return hostedRedirectKind(value) !== null;
}
export const clientMethods = [
  "none",
  "client_secret_post",
  "client_secret_basic",
];
function loopbackCallback(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (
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
function callback(value: unknown): value is string {
  return (
    typeof value === "string" &&
    (hostedRedirect(value) || loopbackCallback(value))
  );
}

// Only fixed categories may reach the registration log, never client metadata.
export type RegistrationRejection =
  | "redirect_count"
  | "redirect_uri"
  | "redirect_connector_id"
  | "redirect_combination"
  | "token_endpoint_auth_method"
  | "client_name";

function rejected(reason: RegistrationRejection) {
  const error = reason.startsWith("redirect_")
    ? "invalid_redirect_uri"
    : "invalid_client_metadata";
  return { client: null, error, reason };
}

// The signed client ID binds the redirect list and authentication method.
export function register(input: Record<string, unknown>) {
  const rawUrls = input.redirect_uris;
  if (!Array.isArray(rawUrls) || !rawUrls.length || rawUrls.length > 6)
    return rejected("redirect_count");
  // Grok Bot / Cursor may send its legacy cursor:// scheme alongside HTTPS and
  // loopback callbacks. Drop that exact legacy entry without ever issuing codes to it.
  const hasLegacyCursor = rawUrls.some(
    (uri) => uri === ignoredLegacyCursorRedirect,
  );
  const urls = hasLegacyCursor
    ? rawUrls.filter((uri) => uri !== ignoredLegacyCursorRedirect)
    : rawUrls;
  if (!urls.length) return rejected("redirect_uri");
  if (!urls.every(callback)) {
    const invalidId = urls.some(
      (uri) =>
        typeof uri === "string" &&
        uri.startsWith(connectorPrefix) &&
        !openaiRedirect(uri),
    );
    return rejected(invalidId ? "redirect_connector_id" : "redirect_uri");
  }
  const hostedKinds = new Set<HostedRedirectKind>();
  let loopbackCount = 0;
  for (const uri of urls) {
    const kind = hostedRedirectKind(uri);
    if (kind) hostedKinds.add(kind);
    else loopbackCount++;
  }
  // Keep each hosted provider isolated; only Grok/Cursor combines hosted HTTPS with loopback.
  if (hostedKinds.size > 1) return rejected("redirect_combination");
  if (hostedKinds.has("openai")) {
    if (hasLegacyCursor || urls.length !== 1)
      return rejected("redirect_combination");
  } else if (hostedKinds.has("gemini")) {
    // Gemini registers up to six variants of the same connector in one request.
    if (
      hasLegacyCursor ||
      loopbackCount > 0 ||
      new Set(urls).size !== urls.length ||
      new Set(urls.map(geminiConnectorId)).size !== 1
    )
      return rejected("redirect_combination");
  } else if (hostedKinds.has("muse")) {
    if (hasLegacyCursor || loopbackCount > 0)
      return rejected("redirect_combination");
    if (urls.length > 3) return rejected("redirect_count");
  } else if (hostedKinds.has("grok")) {
    if (loopbackCount > 4) return rejected("redirect_count");
  } else if (rawUrls.length > 4) {
    return rejected("redirect_count");
  }
  const method =
    input.token_endpoint_auth_method === undefined
      ? "none"
      : input.token_endpoint_auth_method;
  if (typeof method !== "string" || !clientMethods.includes(method))
    return rejected("token_endpoint_auth_method");
  const name = input.client_name ?? "MCP";
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 80 ||
    /[\p{Cc}\p{Cf}]/u.test(name)
  )
    return rejected("client_name");
  const payload = Buffer.from(
    JSON.stringify({ urls, name, method, nonce: random() }),
  ).toString("base64url");
  const client_id = payload + "." + sign("client", payload);
  const client = {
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
  return { client };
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
    (hostedRedirect(redirect) && !state) ||
    (state?.length ?? 0) > 2048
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
