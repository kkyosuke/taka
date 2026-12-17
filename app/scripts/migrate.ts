import { getMigrations } from "better-auth/db/migration";
import { authOptions } from "../src/lib/auth-options.ts";

const options = authOptions();
try {
  const migration = await getMigrations(options);
  await migration.runMigrations();
  console.log("taka auth schema ready");
} finally {
  options.database.close();
}
