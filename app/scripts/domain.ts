import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

// Better Auth already owns the first six tables on Node (camelCase columns).
// The remaining D1 schema references only user.id, common to both adapters.
export function migrateDomain(db: DatabaseSync) {
  const read = (file: string) =>
    readFileSync(new URL("../drizzle/" + file, import.meta.url), "utf8");
  const initial = read("0000_initial.sql");
  const start = initial.indexOf("CREATE TABLE `agent` (");
  if (start < 0) throw new Error("Missing domain schema in 0000_initial.sql");
  const steps = [
    ["0000_domain", initial.slice(start)],
    ["0001_domain_guards", read("0001_domain_guards.sql")],
    ["0002_notification_delivery", read("0002_notification_delivery.sql")],
  ];
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS taka_migration (name TEXT PRIMARY KEY NOT NULL)",
    );
    for (const [name, sql] of steps) {
      if (db.prepare("SELECT 1 FROM taka_migration WHERE name=?").get(name))
        continue;
      db.exec(sql);
      db.prepare("INSERT INTO taka_migration(name) VALUES (?)").run(name);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
