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
    if (i === 11)
      throw Error(
        path +
          " expected " +
          expected +
          ", got " +
          (response?.status ?? "network error"),
      );
    await delay(5000);
  }
}
