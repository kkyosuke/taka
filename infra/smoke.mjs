import { setTimeout as delay } from "node:timers/promises";
const origin = "https://" + process.env.CLOUDFLARE_CUSTOM_DOMAIN;
for (const [path, expected] of [
  ["/", 200],
  ["/login", 200],
  ["/brand/icon.svg", 200],
  ["/api/tasks", 401],
]) {
  for (let i = 0; ; i++) {
    const response = await fetch(origin + path, {
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    await response?.body?.cancel();
    if (response?.status === expected) break;
    if (i === 11) {
      const actual = response?.status ?? "network error";
      console.error(
        `::error title=HTTPS check::${path} expected ${expected}, got ${actual}`,
      );
      process.exit(1);
    }
    await delay(5000);
  }
}

// Probe only dev, with a reserved, non-deliverable address.
if (process.argv[2] === "dev") {
  const response = await fetch(
    origin + "/api/auth/email-otp/send-verification-otp",
    {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        email: "signup-check@example.invalid",
        type: "sign-in",
      }),
    },
  ).catch(() => null);
  const body = await response?.json().catch(() => null);
  if (response?.status !== 403 || body?.code !== "SIGNUP_RESTRICTED") {
    console.error(
      "::error title=Dev registration::Expected SIGNUP_RESTRICTED (403), got " +
        (response?.status ?? "network error"),
    );
    process.exit(1);
  }
}
