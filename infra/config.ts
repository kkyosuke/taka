const domain =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

// Paths that bypass Cloudflare Access on dev so daily app use, auth (still gated
// by TAKA_SIGNUP_POLICY), MCP/OAuth, PWA assets, and internal probes work without
// an Access prompt, while unauthenticated public pages (/, /site/*, /terms,
// /privacy, /demo, /demo/preview.html, /demo.mp4, /recordings/*, /robots.txt,
// /sitemap.xml, /.well-known/openai-apps-challenge) remain behind Access.
// Cloudflare Access allows at most 25 destination overrides per hostname.
export const devAccessPublicPaths = [
  "/app",
  "/_admin",
  "/_admin/*",
  "/account",
  "/account/*",
  "/consent",
  "/login",
  "/register",
  "/invite/*",
  "/oauth/*",
  "/api/*",
  "/mcp",
  "/.well-known/oauth-*",
  "/_next/*",
  "/live/*",
  "/demo/app.js",
  "/demo/headermetrics.css",
  "/demo/admin/*",
  "/brand/*",
  "/taka.webmanifest",
  "/push-sw.js",
  "/favicon.ico",
  "/apple-touch-icon.png",
] as const;

export type RateLimitRule = {
  name: string;
  namespace_id: string;
  simple: { limit: number; period: number };
};

// Workers Rate Limiting namespaces are account-scoped; offset dev by +100 so
// dev traffic never consumes prd counters while enforcing identical quotas.
export function rateLimitBindings(
  rules: RateLimitRule[],
  stack: "dev" | "prd",
) {
  const offset = stack === "dev" ? 100 : 0;
  return rules.map((rule) => {
    const base = Number(rule.namespace_id);
    if (!Number.isSafeInteger(base) || base <= 0)
      throw Error("Invalid ratelimit namespace_id");
    return {
      type: "ratelimit" as const,
      name: rule.name,
      namespaceId: String(base + offset),
      simple: rule.simple,
    };
  });
}

export function stateBucket(value: string | undefined, accountId: string) {
  const prefix = "https://" + accountId + ".r2.cloudflarestorage.com/";
  const bucket = value?.startsWith(prefix)
    ? value.slice(prefix.length).replace(/\/$/, "")
    : value;
  if (!bucket || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket))
    throw Error(
      "Invalid R2_STATE_BUCKET. Use a bucket name or the account R2 URL ending in /<bucket>.",
    );
  return bucket;
}

export function deployment(env: NodeJS.ProcessEnv, stack: string) {
  if (stack !== "prd" && stack !== "dev") throw Error("Select dev or prd");
  const stage: "dev" | "prd" = stack;
  function required(key: string, pattern = /^\S+$/) {
    const value = env[key];
    if (!value || !pattern.test(value))
      throw Error("Missing or invalid " + key);
    return value;
  }
  const accountId = required("CLOUDFLARE_ACCOUNT_ID", /^[a-f0-9]{32}$/);
  const hostname = required("CLOUDFLARE_CUSTOM_DOMAIN", domain);
  const auth = required("BETTER_AUTH_SECRET", /^\S{32,}$/);
  const cron = required("TAKA_CRON_SECRET", /^\S{32,}$/);
  if (auth === cron) throw Error("Use separate auth and cron secrets");
  const mail = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/;
  const admins = env.TAKA_ADMIN_EMAILS || "";
  if (
    admins &&
    !admins.split(",").every((address) => mail.test(address.trim()))
  )
    throw Error("Invalid TAKA_ADMIN_EMAILS");
  const sender = required("TAKA_EMAIL_FROM");
  const from = domain.test(sender) ? "noreply@" + sender : sender;
  if (!mail.test(from) || !domain.test(from.split("@")[1]))
    throw Error("Invalid TAKA_EMAIL_FROM");
  let access:
    | { emails: string[]; publicPaths: readonly string[] }
    | undefined;
  if (stage === "dev") {
    const raw = (env.TAKA_USER_WHITELISTS ?? "").split(",");
    const emails = raw.map((address) => address.trim().toLowerCase());
    if (
      !emails.length ||
      !emails.every(
        (address) => mail.test(address) && domain.test(address.split("@")[1]),
      )
    )
      throw Error("Missing or invalid TAKA_USER_WHITELISTS");
    access = {
      emails: [...new Set(emails)],
      publicPaths: devAccessPublicPaths,
    };
  }
  const attachmentBucket = "taka-attachments-" + stage;
  const gateway = {
    accountId,
    aiGatewayId: "taka-intake-" + stage,
    authentication: true,
    byokOnly: true,
    multiproviderEnabled: false,
    collectLogs: false,
    logpush: false,
    cacheTtl: 0,
    cacheInvalidateOnUpdate: true,
    retryMaxAttempts: 1,
    rateLimitingInterval: 60,
    rateLimitingLimit: 120,
    rateLimitingTechnique: "fixed",
  };
  const github = env.TAKA_GITHUB_CLIENT_ID || env.TAKA_GITHUB_CLIENT_SECRET || env.TAKA_GITHUB_APP_SLUG
    ? {
        clientId: required("TAKA_GITHUB_CLIENT_ID", /^[a-zA-Z0-9._-]{8,100}$/),
        clientSecret: required("TAKA_GITHUB_CLIENT_SECRET", /^\S{16,512}$/),
        slug: required("TAKA_GITHUB_APP_SLUG", /^[a-z0-9][a-z0-9-]{0,99}$/),
      }
    : undefined;
  const geminiApiKey = env.GEMINI_API_KEY
    ? required("GEMINI_API_KEY", /^[A-Za-z0-9._~-]{16,512}$/)
    : undefined;
  const aiGatewayToken = env.AI_GATEWAY_TOKEN
    ? required("AI_GATEWAY_TOKEN", /^[A-Za-z0-9._~-]{16,512}$/)
    : undefined;
  const stripePattern =
    stack === "prd"
      ? /^(?:sk|rk)_live_[A-Za-z0-9]{16,512}$/
      : /^(?:sk|rk)_test_[A-Za-z0-9]{16,512}$/;
  const stripe = env.STRIPE_SECRET_KEY
    ? { secretKey: required("STRIPE_SECRET_KEY", stripePattern) }
    : undefined;
  const releaseVersion =
    stage === "prd" && env.TAKA_RELEASE_VERSION
      ? required("TAKA_RELEASE_VERSION", /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/)
      : undefined;
  if (env.R2_STATE_BUCKET && /^taka-attachments-(dev|prd)$/.test(stateBucket(env.R2_STATE_BUCKET, accountId)))
    throw Error("R2_STATE_BUCKET must be separate from attachment storage");
  return {
    stage,
    gateway,
    geminiApiKey,
    aiGatewayToken,
    releaseVersion,
    github,
    stripe,
    attachmentBucket,
    access,
    accountId,
    databaseName: "taka-" + stage,
    // SHA-256 of each lowercased dev address. Never publish plaintext addresses.
    signupPolicy:
      stage === "dev"
        ? [
            "534079879518eaeb1d5d4b8e61812788d8ca22caf393b990fe5e1843c41057e4",
            "cf9e4d72419828b8e5de57a33cfcce97755b1d4e1023c93df4260c8c50e0a6ac",
          ].join(",")
        : "open",
    workerSuffix: stage === "dev" ? "-dev" : "",
    hostname,
    origin: "https://" + hostname,
    auth,
    cron,
    admins,
    from,
  };
}
