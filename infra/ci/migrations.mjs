// Validate even manual re-runs: pending SQL may span several releases.
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { pathToFileURL } from "node:url";

// The last reviewed schema before this gate. Moving this boundary is a
// separate review after checking compatibility and a D1 restore point.
const reviewed = "3ec4989ad144504aff4bf95645d2d03749e5fd38";
const sqlDir = "app/drizzle/";
const skip = /^(?:[\s;]+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;
const create = /^CREATE\s+(?:(?:UNIQUE\s+)?INDEX|TABLE|VIEW)\s/i;
const addColumn = /^ALTER\s+TABLE\s+(\w+|`\w+`|"\w+"|\[\w+\])\s+ADD\s/i;
const insertLegal = /^INSERT\s+INTO\s+(?:`?legal_document`?|"legal_document")\s*\(\s*kind\s*,\s*version\s*,\s*published_on\s*,\s*summary\s*,\s*body\s*\)\s*VALUES\s*\(/i;

export function applyAdditions(db, source) {
  let sql = source.replace(skip, "");
  if (!sql || sql.includes("\0")) throw Error("Empty or invalid migration");
  while (sql) {
    // SQLite finds statement boundaries, including semicolons inside literals.
    const column = addColumn.exec(sql);
    if (!column && !create.test(sql) && !insertLegal.test(sql)) throw Error("Non-additive SQL needs a separate migration review");
    const statement = db.prepare(sql);
    const size = statement.sourceSQL.length;
    if (size === 0) throw Error("Invalid statement");
    statement.run();
    if (column) {
      // On an empty table SQLite may accept ADD ... NOT NULL without a default.
      // Existing rows and old Worker inserts cannot satisfy such a column.
      const table = column[1].replace(/[^\w]/g, "");
      const field = db.prepare(
        'SELECT "notnull", dflt_value FROM pragma_table_xinfo(?) ORDER BY cid DESC LIMIT 1',
      ).get(table);
      if (!field || (field.notnull && (field.dflt_value == null || /^null$/i.test(field.dflt_value))))
        throw Error("A required column needs a non-null default");
    }
    sql = sql.slice(size).replace(skip, "");
  }
}

export function requireAppendOnly(files, previous) {
  if (!previous.length || previous.some((file, index) => file !== files[index]))
    throw Error("Applied SQL cannot be removed, renamed or reordered");
  files.forEach((name, index) => {
    if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(name) || Number(name.slice(0,4)) !== index)
      throw Error("Expected the next numbered D1 migration");
  });
}

function unchangedPrefix(ref, files) {
  if (!/^[0-9a-f]{40}$/.test(ref) || /^0+$/.test(ref)) throw Error("Invalid comparison revision");
  const list = execFileSync("git", ["ls-tree", "-r", "--name-only", "-z", ref, "--", sqlDir], { encoding: "utf8" });
  const prior = list.split("\0").filter(f => f.endsWith(".sql"));
  requireAppendOnly(files, prior.map(f => f.slice(sqlDir.length)));
  execFileSync("git", ["diff", "--quiet", ref, "HEAD", "--", ...prior]);
  return prior.length;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = new DatabaseSync(":memory:");
  try {
    const files = readdirSync(sqlDir).filter(f => /\.sql$/i.test(f)).sort();
    const cutoff = unchangedPrefix(reviewed, files);
    unchangedPrefix(process.env.MIGRATION_BASE, files);
    for (const [index, file] of files.entries()) {
      if (!lstatSync(sqlDir + file).isFile()) throw Error("Expected regular SQL file");
      const sql = readFileSync(sqlDir + file, "utf8");
      if (index < cutoff) db.exec(sql);
      else applyAdditions(db, sql);
    }
    console.log("D1 migration checks passed for", files.length, "files");
  } catch {
    console.error("::error title=D1 migration::Check historical SQL, numbering and additive-only schema changes. See docs/deployment.md.");
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
