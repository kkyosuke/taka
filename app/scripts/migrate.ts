import { migrateDomain } from "./domain.ts";
import { getMigrations } from "better-auth/db/migration";
import { authOptions } from "../src/lib/auth-options.ts";

const options = authOptions();
try {
  const migration = await getMigrations(options);
  await migration.runMigrations();
  migrateDomain(options.database);
  console.log("taka auth and task schema ready");
} finally {
  options.database.close();
}
