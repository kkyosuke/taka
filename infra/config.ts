export function production(env: NodeJS.ProcessEnv, stack: string) {
  if (stack !== "prd") throw Error("Only the prd stack is supported");
  function required(key: string, pattern = /^\S+$/) {
    const value = env[key];
    if (!value || !pattern.test(value))
      throw Error("Missing or invalid " + key);
    return value;
  }
  const id = /^[a-f0-9]{32}$/;
  const accountId = required("CLOUDFLARE_ACCOUNT_ID", id);
  const zoneId = required("CLOUDFLARE_ZONE_ID", id);
  const hostname = required(
    "CLOUDFLARE_CUSTOM_DOMAIN",
    /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
  );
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
  return {
    accountId,
    zoneId,
    hostname,
    origin: "https://" + hostname,
    auth,
    cron,
    admins,
    from: required("TAKA_EMAIL_FROM", mail),
    resend: required("RESEND_API_KEY"),
  };
}
