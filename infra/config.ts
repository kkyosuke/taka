import { isIP } from "node:net";

const domain =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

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
  let whitelist: string | undefined;
  if (stack === "dev") {
    const ips = (env.WHITELIST_IPS ?? "").split(",").map((ip) => ip.trim());
    if (!ips.every((ip) => isIP(ip) && !ip.includes("%")))
      throw Error("Missing or invalid WHITELIST_IPS");
    whitelist = ips
      .map((ip) =>
        isIP(ip) === 6 ? new URL(`http://[${ip}]/`).hostname.slice(1, -1) : ip,
      )
      .join(",");
  }
  const attachmentBucket = "taka-attachments-" + stack;
  const gateway = {
    accountId,
    aiGatewayId: "taka-intake-" + stack,
    authentication: true,
    byokOnly: true,
    multiproviderEnabled: false,
    collectLogs: false,
    logpush: false,
    cacheTtl: 0,
    cacheInvalidateOnUpdate: true,
    retryMaxAttempts: 1,
    rateLimitingInterval: 60,
    rateLimitingLimit: stack === "prd" ? 120 : 30,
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
  const stripePattern =
    stack === "prd"
      ? /^(?:sk|rk)_live_[A-Za-z0-9]{16,512}$/
      : /^(?:sk|rk)_test_[A-Za-z0-9]{16,512}$/;
  const stripe = env.STRIPE_SECRET_KEY
    ? { secretKey: required("STRIPE_SECRET_KEY", stripePattern) }
    : undefined;
  const releaseVersion =
    stack === "prd" && env.TAKA_RELEASE_VERSION
      ? required("TAKA_RELEASE_VERSION", /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/)
      : undefined;
  if (env.R2_STATE_BUCKET && /^taka-attachments-(dev|prd)$/.test(stateBucket(env.R2_STATE_BUCKET, accountId)))
    throw Error("R2_STATE_BUCKET must be separate from attachment storage");
  return {
    stage: stack as "dev" | "prd",
    gateway,
    geminiApiKey,
    releaseVersion,
    github,
    stripe,
    attachmentBucket,
    whitelist,
    accountId,
    databaseName: "taka-" + stack,
    // SHA-256 of the single lowercased dev address. Never publish the address.
    signupPolicy:
      stack === "dev"
        ? "534079879518eaeb1d5d4b8e61812788d8ca22caf393b990fe5e1843c41057e4"
        : "open",
    workerSuffix: stack === "dev" ? "-dev" : "",
    hostname,
    origin: "https://" + hostname,
    auth,
    cron,
    admins,
    from,
  };
}
