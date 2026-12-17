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
  throw Error("Local email is disabled");
}
