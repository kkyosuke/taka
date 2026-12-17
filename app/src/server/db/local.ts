import type { DatabaseSync } from "node:sqlite";
import { drizzle, type AsyncRemoteCallback } from "drizzle-orm/sqlite-proxy";

// Keep batches synchronous on the shared connection so another request
// cannot join an in-flight transaction between two awaited statements.
export function localDatabase(db: DatabaseSync) {
  function execute([sql, params, method]: Parameters<AsyncRemoteCallback>) {
    const statement = db.prepare(sql);
    if (method === "run") {
      statement.run(...params);
      return { rows: [] };
    }
    statement.setReturnArrays(true);
    if (method === "get")
      return { rows: statement.get(...params) as unknown as unknown[] };
    return { rows: statement.all(...params) };
  }
  return drizzle(
    async (...args) => execute(args),
    async (queries) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const results = queries.map(({ sql, params, method }) =>
          execute([sql, params, method]),
        );
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  );
}
