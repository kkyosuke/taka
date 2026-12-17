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
  return {
    accountId,
    databaseName: "taka-" + stack,
    workerSuffix: stack === "dev" ? "-dev" : "",
    hostname,
    origin: "https://" + hostname,
    auth,
    cron,
    admins,
    from,
  };
}
