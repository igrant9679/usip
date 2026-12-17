/**
 * Every column a raw data migration names must exist on the table it names.
 *
 * Raw migrations run at boot, outside any type checker. A misspelt column is a
 * MySQL 1054 ("Unknown column"), which the runner logs and then retries at the
 * next boot, for ever. 0161 did exactly that from August to December 2026: it
 * said `prospects.linkedContactId` where the column is `linked_contact_id`, so
 * the repair the owner asked for never ran, and every start printed FAILED.
 * Its only test checked that the text of the statement was present.
 *
 * What this compares with: every column any definition creates — the Drizzle
 * schema (`drizzle/schema.ts`, by DB name), the drizzle-kit SQL files, and the
 * raw migrations' own CREATE TABLE / ALTER TABLE ... ADD. A column made
 * anywhere counts, so a false alarm needs a column no definition ever made.
 *
 * What it checks: in UPDATE / DELETE / INSERT / SELECT statements, every
 * `alias.column` whose alias stands for a table, the column list of an INSERT,
 * and every backticked name in a statement that touches one table only.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MIGRATIONS } from "./_core/rawMigrations";

const ROOT = join(__dirname, "..");

/** table -> the column names (as the database spells them) anything ever created. */
function knownColumns(): Map<string, Set<string>> {
  const cols = new Map<string, Set<string>>();
  const add = (table: string, col: string) => {
    if (!cols.has(table)) cols.set(table, new Set());
    cols.get(table)!.add(col);
  };

  // drizzle/schema.ts: mysqlTable("name", { prop: type("db_name", ...), ... }, ...)
  const schema = readFileSync(join(ROOT, "drizzle/schema.ts"), "utf8");
  const tableRe = /mysqlTable\(\s*"([^"]+)"\s*,\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = tableRe.exec(schema)) !== null) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < schema.length && depth > 0; i++) {
      if (schema[i] === "{") depth++;
      else if (schema[i] === "}") depth--;
    }
    const body = schema.slice(start, i);
    for (const c of body.matchAll(/:\s*\w+\(\s*"([A-Za-z0-9_]+)"/g)) add(m[1], c[1]);
  }

  // SQL definitions: drizzle-kit's files and the raw migrations' own statements.
  const sqlStatements: string[] = [];
  for (const f of readdirSync(join(ROOT, "drizzle")).filter((n) => n.endsWith(".sql"))) {
    sqlStatements.push(...readFileSync(join(ROOT, "drizzle", f), "utf8").split(/--> statement-breakpoint|;\s*\n/));
  }
  for (const mig of MIGRATIONS) sqlStatements.push(...mig.statements);

  for (const st of sqlStatements) {
    const create = /CREATE TABLE(?:\s+IF NOT EXISTS)?\s+`(\w+)`\s*\(/i.exec(st);
    if (create) {
      for (const line of st.slice(create.index + create[0].length).split("\n")) {
        const c = /^\s*`(\w+)`/.exec(line);
        if (c) add(create[1], c[1]);
      }
    }
    const alter = /ALTER TABLE\s+`(\w+)`/i.exec(st);
    if (alter) {
      for (const c of st.matchAll(/\bADD\s+(?:COLUMN\s+)?(?:IF NOT EXISTS\s+)?`(\w+)`/gi)) add(alter[1], c[1]);
      for (const c of st.matchAll(/\bCHANGE\s+(?:COLUMN\s+)?`\w+`\s+`(\w+)`/gi)) add(alter[1], c[1]);
      for (const c of st.matchAll(/\bRENAME COLUMN\s+`\w+`\s+TO\s+`(\w+)`/gi)) add(alter[1], c[1]);
    }
  }
  return cols;
}

const KEYWORDS = new Set(
  "set where on join left right inner outer cross group order limit as using values select from and or not straight_join".split(" "),
);

/** The names in one data statement that don't exist on their table. */
function unknownColumns(statement: string, cols: Map<string, Set<string>>): string[] {
  // String literals hold LIKE patterns and JSON paths ('%.%', '$.meetingId').
  const st = statement.replace(/'(?:[^'\\]|\\.)*'/g, "''");
  if (!/^\s*(UPDATE|DELETE|INSERT|SELECT)\b/i.test(st)) return [];

  const alias = new Map<string, string>();
  const tables = new Set<string>();
  for (const r of st.matchAll(/\b(?:UPDATE|JOIN|FROM|INTO)\s+`(\w+)`(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/gi)) {
    tables.add(r[1]);
    alias.set(r[1], r[1]);
    if (r[2] && !KEYWORDS.has(r[2].toLowerCase())) alias.set(r[2], r[1]);
  }

  const missing: string[] = [];
  const check = (table: string, col: string) => {
    const known = cols.get(table);
    if (known && !known.has(col)) missing.push(`${table}.${col}`);
  };

  for (const q of st.matchAll(/\b([A-Za-z_]\w*)\.`?(\w+)`?/g)) {
    const table = alias.get(q[1]);
    if (table) check(table, q[2]);
  }

  const insert = /^\s*INSERT INTO\s+`(\w+)`\s*\(([^)]*)\)/i.exec(st);
  if (insert) for (const c of insert[2].matchAll(/`(\w+)`/g)) check(insert[1], c[1]);

  if (tables.size === 1 && !insert) {
    const [table] = [...tables];
    for (const c of st.matchAll(/`(\w+)`/g)) if (c[1] !== table) check(table, c[1]);
  }
  return [...new Set(missing)];
}

describe("raw data migrations name real columns", () => {
  const cols = knownColumns();

  it("reads the table definitions (a scan that finds nothing must fail)", () => {
    expect(cols.size).toBeGreaterThan(150);
    expect(cols.get("prospects")?.has("linked_contact_id")).toBe(true);
    expect(cols.get("contacts")?.has("person_prospect_id")).toBe(true);
    expect(MIGRATIONS.length).toBeGreaterThan(200);
  });

  it("catches the kind of mistake 0161 made", () => {
    expect(
      unknownColumns(
        "UPDATE `prospects` p JOIN `contacts` c ON p.`linkedContactId` = c.`id` SET p.`linkedContactId` = NULL",
        cols,
      ),
    ).toEqual(["prospects.linkedContactId"]);
    expect(unknownColumns("UPDATE `prospects` SET `emial` = NULL WHERE `email` NOT LIKE '%@%'", cols)).toEqual([
      "prospects.emial",
    ]);
    expect(unknownColumns("INSERT INTO `email_log` (`toEmail`, `nope`) SELECT 1", cols)).toEqual(["email_log.nope"]);
  });

  it("finds no unknown column in any migration", () => {
    const problems: string[] = [];
    for (const mig of MIGRATIONS) {
      for (const st of mig.statements) {
        for (const col of unknownColumns(st, cols)) problems.push(`${mig.name}: ${col}`);
      }
    }
    expect(
      problems,
      "\n\nA raw migration names a column its table doesn't have. MySQL will refuse it\n" +
        "with errno 1054 at every boot and the migration will never apply.\n",
    ).toEqual([]);
  });
});
