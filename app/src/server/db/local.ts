import type { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";

// Use the same SQLite connection as the current Better Auth session.
// Drizzle expects positional rows for its typed selects and RETURNING clauses.
export function localDatabase(db: DatabaseSync) {
  return drizzle(async (sql, params, method) => {
    const statement = db.prepare(sql);
    if (method === "run") {
      statement.run(...params);
      return { rows: [] };
    }
    statement.setReturnArrays(true);
    if (method === "get")
      return { rows: statement.get(...params) as unknown as unknown[] };
    return { rows: statement.all(...params) };
  });
}
