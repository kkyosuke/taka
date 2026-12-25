import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { localDatabase } from "../server/db/local.ts";
import { authSettings } from "./auth-settings.ts";

export function authOptions() {
  const dir = process.env.TAKA_DATA_DIR || ".data";
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(join(dir, "auth.sqlite"), {
    timeout: 15000,
  });
  database.exec(
    "PRAGMA busy_timeout=15000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;",
  );

  return {
    database,
    ...authSettings(
      localDatabase(database),
      {
        saveLocalCode: (email, otp) =>
          writeFileSync(
            join(dir, "last-email.txt"),
            email + "\n" + otp + "\n",
            {
              mode: 0o600,
            },
          ),
      },
      "open",
    ),
  };
}
