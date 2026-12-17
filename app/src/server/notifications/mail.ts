import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Mail } from "./delivery.ts";

export function notificationMailer(env: NodeJS.ProcessEnv = process.env) {
  const origin = new URL(env.BETTER_AUTH_URL!).origin;
  if (env.TAKA_LOCAL_MAIL === "1") {
    if (
      new URL(origin).hostname !== "localhost" ||
      env.NODE_ENV === "production"
    )
      throw Error("Invalid local mail configuration");
    const dir = join(env.TAKA_DATA_DIR || ".data", "notifications");
    return async (mail: Mail) => {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(join(dir, mail.id + ".json"), JSON.stringify(mail), {
        mode: 0o600,
      });
    };
  }
  const key = env.RESEND_API_KEY,
    from = env.TAKA_EMAIL_FROM;
  if (!key || !from) throw Error("Email delivery is not configured");
  return async ({ id, to, subject, text }: Mail) => {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        "Idempotency-Key": "taka-notification/" + id,
      },
      body: JSON.stringify({ from, to: [to], subject, text }),
    });
    if (!response.ok) throw Error("Notification delivery failed");
  };
}
