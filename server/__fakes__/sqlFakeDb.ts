/**
 * A tiny in-memory database for router tests, shared by the Research tests.
 *
 * It renders each drizzle condition with MySqlDialect and evaluates the SQL
 * that produced, so a missing `workspaceId = ?` is a row that leaks, not a
 * condition object that merely looks right. It understands only what the
 * routers under test write: ANDs (and one level of OR) of =, <>, <, >, <=, >=,
 * IS NULL, IN and NOT IN, exists()/notExists() around one of its own selects, LIKE and NOT LIKE ('%' wildcards, case-insensitive), column-to-column equality in (inner and left) joins, ORDER BY a column or the COALESCE of two,
 * LIMIT, GROUP BY with count(*), count(col), count(distinct col), SUM(col), AVG(col) or MAX(col), a counted `sum(case when col = 'x' then 1 else 0 end)` (also <> and IN, or any condition above with its parameters), `col + n`, `col + ?` or `COALESCE(col, NOW() | ?)` in an UPDATE or an
 * insert's onDuplicateKeyUpdate against the table's unique indexes and primary key, `lower(col) = ?` and `<> ?`, `DATE(col) = ?`, and
 * db.transaction(fn) — which rolls every table back if fn throws; and the few
 * JSON questions the engine asks of a written sequence, one key of a JSON
 * column as a selected value, with NOT (…) around
 * them (NULL in, NULL out, as MySQL has it). A grouped select can be joined as
 * a summary (`.as("name")`), and `(case when a is null then b when b > a then b
 * else a end)`, the newer of two dates, reads as a value: selected, filtered, ordered
 * or grouped by, in whole slots too (`floor(unix_timestamp(x) / ?)`). Anything else
 * throws, naming the clause, so a test never passes on SQL it did not read.
 *
 * Membership: by default the caller's role comes from `roles` and every
 * workspace_members read answers for "the caller". With `realMembers`,
 * workspace_members is an ordinary table — seed it (and `workspaces`) and
 * the real resolveWorkspace runs against the rows, invite tokens and all.
 * Raw `db.execute` statements are recorded in `executed`, not run.
 *
 * Test-only: nothing in the app imports it.
 */
import { getTableConfig, MySqlDialect } from "drizzle-orm/mysql-core";
import { Column, getTableColumns, getTableName, is, SQL, Table } from "drizzle-orm";
import { workspaceMembers } from "../../drizzle/schema";

type Row = Record<string, any>;
const dialect = new MySqlDialect();
const render = (x: unknown) => dialect.sqlToQuery(x as SQL);

export type SqlFakeDb = ReturnType<typeof makeSqlFakeDb>;

export function makeSqlFakeDb(opts: {
  /** Workspace id → the caller's role there. Ignored with `realMembers`. */
  roles?: Record<number, string>;
  /** The workspace the current request is for. Ignored with `realMembers`. */
  wsId?: () => number;
  /** Treat workspace_members as a seeded table instead of answering for the caller. */
  realMembers?: boolean;
  /** Runs before every UPDATE is applied, to simulate a racing write. */
  beforeUpdate?: (table: string) => void;
  /** Runs before every DELETE is applied: throw to break one, or write a row that arrives late. */
  beforeDelete?: (table: string) => void;
}) {
  const tables = new Map<string, Row[]>();
  const seq = new Map<string, number>();
  const rowsOf = (name: string) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name)!;
  };
  const qualify = (table: any, row: Row): Row => {
    const n = getTableName(table);
    const out: Row = {};
    for (const [k, col] of Object.entries(getTableColumns(table))) out[`${n}.${(col as Column).name}`] = row[k];
    return out;
  };
  const NEWER = /^\(case when (`\w+`\.`\w+`) is null then (`\w+`\.`\w+`) when \2 > \1 then \2 else \1 end\)$/i;
  const newerOf = (v: unknown): string | null => {
    if (!is(v, SQL)) return null;
    const text = render(v).sql;
    return NEWER.test(text) ? text : null;
  };
  /** `JSON_EXTRACT(col, '$.key')`, unquoted or not, as a selected value: one row's own, so never added up. */
  const jsonKey = (v: unknown) => (is(v, SQL)
    ? render(v).sql.match(/^(JSON_UNQUOTE\()?JSON_EXTRACT\((`\w+`\.`\w+`), '\$\.(\w+)'\)\)?$/i) : null);
  const lookup = (ctx: Row, ref: string): any => {
    // The newer of two dates (services/dealLastActivity).
    const nw = ref.match(NEWER);
    if (nw) {
      const a = lookup(ctx, nw[1]), b = lookup(ctx, nw[2]);
      return a == null || (b != null && cmp(b, a) > 0) ? b ?? null : a;
    }
    const q = ref.match(/^`(\w+)`\.`(\w+)`$/);
    if (q) return ctx[`${q[1]}.${q[2]}`];
    const u = ref.match(/^`(\w+)`$/);
    if (u) {
      const key = Object.keys(ctx).find((k) => k.endsWith(`.${u[1]}`));
      if (key) return ctx[key];
    }
    throw new Error(`fake db: cannot read ${ref}`);
  };
  /** Dates (objects or "YYYY-MM-DD hh:mm:ss" strings) compare as times; numeric strings as numbers. */
  const norm = (v: unknown): unknown => {
    if (v instanceof Date) return v.getTime();
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(v)) return new Date(v.replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? "" : "Z")).getTime();
    if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
    return v;
  };
  const same = (a: unknown, b: unknown) => {
    const x = norm(a), y = norm(b);
    return x === y || (x != null && y != null && String(x) === String(y));
  };
  const cmp = (a: unknown, b: unknown) => {
    const x = norm(a) as any, y = norm(b) as any;
    return x < y ? -1 : x > y ? 1 : 0;
  };
  // A column, or the newer of two dates standing where a column would.
  const REF = "(`\\w+`(?:\\.`\\w+`)?|\\(case when [^()]+ end\\))";
  /** Split on `sep` outside any parentheses. */
  const splitTop = (s: string, sep: string): string[] => {
    const out: string[] = [];
    let depth = 0, start = 0;
    const low = s.toLowerCase(); // sql`` templates write AND / OR in capitals
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "(") depth++;
      else if (s[i] === ")") depth--;
      else if (depth === 0 && low.startsWith(sep, i)) { out.push(s.slice(start, i).trim()); start = i + sep.length; }
    }
    out.push(s.slice(start).trim());
    return out;
  };
  /** Whether one pair of parentheses encloses the whole of `s`. */
  const wrapped = (s: string): boolean => {
    if (!s.startsWith("(") || !s.endsWith(")")) return false;
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "(") depth++;
      else if (s[i] === ")") depth--;
      if (depth === 0 && i < s.length - 1) return false;
    }
    return true;
  };
  const evalClause = (clause: string, ctx: Row, params: unknown[], pi: { i: number }): boolean => {
    let m: RegExpMatchArray | null;
    // A parenthesised group: OR of its top-level parts, else AND of them, at
    // any depth ("(a or (b and c))"). Every part consumes its params.
    if (wrapped(clause) && !NEWER.test(clause)) {
      const inner = clause.slice(1, -1).trim();
      const ors = splitTop(inner, " or ");
      if (ors.length > 1) {
        let any = false;
        for (const p of ors) if (evalClause(p, ctx, params, pi)) any = true;
        return any;
      }
      const ands = splitTop(inner, " and ");
      let all = true;
      for (const p of ands) if (!evalClause(p, ctx, params, pi)) all = false;
      return all;
    }
    // sql`false`: an OR arm with nothing to look for (crossEngineEnrollment).
    if (clause === "false" || clause === "true") return clause === "true";
    // exists(db.select()…) / notExists(…): the subquery is one of this fake's
    // builders, which renders as a single parameter. Its WHERE is read against
    // each of its table's rows beside the outer row (a correlated subquery).
    if ((m = clause.match(/^(not )?exists \?$/i))) {
      const sub = params[pi.i++] as { __fakeSelect?: { table: any; where?: unknown } } | undefined;
      if (!sub?.__fakeSelect) throw new Error(`fake db: unsupported clause "${clause}"`);
      const { table, where } = sub.__fakeSelect;
      // alias(table, "other"): the same rows, read under the other name.
      const found = rowsOf(table[Symbol.for("drizzle:OriginalName")] ?? getTableName(table)).some((r) => matches(where, { ...ctx, ...qualify(table, r) }));
      return m[1] ? !found : found;
    }
    // NOT (…): three-valued, as SQL is. Any NULL column inside makes it NULL,
    // which matches nothing. (Stricter than MySQL for an OR one arm settles.)
    if ((m = clause.match(/^not (\(.*\))$/i)) && wrapped(m[1])) {
      const inner = evalClause(m[1], ctx, params, pi);
      const refs = m[1].match(new RegExp(REF, "g")) ?? [];
      return !inner && refs.every((r) => lookup(ctx, r) != null);
    }
    // What the engine asks of a written sequence (prospect_intelligence.generatedSequence).
    if ((m = clause.match(new RegExp(`^JSON_TYPE\\(${REF}\\) = 'ARRAY'$`)))) return Array.isArray(lookup(ctx, m[1]));
    if ((m = clause.match(new RegExp(`^JSON_LENGTH\\(${REF}\\) > 0$`)))) return Object.keys((lookup(ctx, m[1]) ?? {}) as Row).length > 0;
    if ((m = clause.match(new RegExp(`^JSON_SEARCH\\(${REF}, 'one', '(\\w+)', NULL, '\\$\\[\\*\\]\\.(\\w+)'\\) IS NOT NULL$`)))) {
      const v = lookup(ctx, m[1]);
      return Array.isArray(v) && v.some((x) => x?.[m![3]] === m![2]);
    }
    if ((m = clause.match(new RegExp(`^COALESCE\\(JSON_LENGTH\\(JSON_EXTRACT\\(${REF}, '\\$\\[\\*\\]\\.(\\w+)'\\)\\), 0\\) < JSON_LENGTH\\(\\1\\)$`)))) {
      const v = lookup(ctx, m[1]);
      return Array.isArray(v) && v.filter((x) => x?.[m![2]] !== undefined).length < v.length;
    }
    // A column against the empty string, written into the SQL.
    if ((m = clause.match(new RegExp(`^${REF} (=|<>) ''$`)))) { const v = lookup(ctx, m[1]); return v != null && (v === "") === (m[2] === "="); }
    if ((m = clause.match(new RegExp(`^${REF} = \\?$`)))) return same(lookup(ctx, m[1]), params[pi.i++]);
    // DATE(col) = 'YYYY-MM-DD': the UTC calendar day of the stored value.
    if ((m = clause.match(new RegExp(`^DATE\\(${REF}\\) = \\?$`)))) {
      const v = lookup(ctx, m[1]);
      const day = v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? null : String(v).slice(0, 10);
      return day === String(params[pi.i++]).slice(0, 10);
    }
    // lower() or LOWER(): sql`` templates write either.
    if ((m = clause.match(new RegExp(`^lower\\(${REF}\\) = \\?$`, "i")))) {
      const v = lookup(ctx, m[1]);
      // Take the param before the NULL check, or the next clause reads this one.
      const p = params[pi.i++];
      return v != null && String(v).toLowerCase() === String(p);
    }
    if ((m = clause.match(new RegExp(`^lower\\(${REF}\\) <> \\?$`, "i")))) {
      const v = lookup(ctx, m[1]);
      const p = params[pi.i++];
      return v != null && String(v).toLowerCase() !== String(p);
    }
    // lower(col) [not] regexp ?: NULL matches neither, as in MySQL.
    if ((m = clause.match(new RegExp(`^lower\\(${REF}\\) (not )?regexp \\?$`, "i")))) {
      const v = lookup(ctx, m[1]);
      const p = params[pi.i++];
      return v != null && new RegExp(String(p)).test(String(v).toLowerCase()) !== !!m[2];
    }
    if ((m = clause.match(new RegExp(`^${REF} <> \\?$`)))) return !same(lookup(ctx, m[1]), params[pi.i++]);
    // NULL is equal to nothing, another NULL included.
    if ((m = clause.match(new RegExp(`^${REF} = ${REF}$`)))) { const x = lookup(ctx, m[1]), y = lookup(ctx, m[2]); return x != null && y != null && same(x, y); }
    if ((m = clause.match(new RegExp(`^${REF} <> ${REF}$`)))) { const x = lookup(ctx, m[1]), y = lookup(ctx, m[2]); return x != null && y != null && !same(x, y); }
    // NULL is neither before nor after anything.
    if ((m = clause.match(new RegExp(`^${REF} < ${REF}$`)))) { const x = lookup(ctx, m[1]), y = lookup(ctx, m[2]); return x != null && y != null && cmp(x, y) < 0; }
    if ((m = clause.match(new RegExp(`^${REF} < \\?$`)))) { const v = lookup(ctx, m[1]); const p = params[pi.i++]; return v != null && cmp(v, p) < 0; }
    if ((m = clause.match(new RegExp(`^${REF} > \\?$`)))) { const v = lookup(ctx, m[1]); const p = params[pi.i++]; return v != null && cmp(v, p) > 0; }
    if ((m = clause.match(new RegExp(`^${REF} <= \\?$`)))) { const v = lookup(ctx, m[1]); const p = params[pi.i++]; return v != null && cmp(v, p) <= 0; }
    if ((m = clause.match(new RegExp(`^${REF} >= \\?$`)))) { const v = lookup(ctx, m[1]); const p = params[pi.i++]; return v != null && cmp(v, p) >= 0; }
    if ((m = clause.match(new RegExp(`^${REF} is null$`, "i")))) return lookup(ctx, m[1]) == null;
    // JSON_UNQUOTE(JSON_EXTRACT(col, '$.key')) IS NOT NULL: the object has that key.
    if ((m = clause.match(new RegExp(`^JSON_UNQUOTE\\(JSON_EXTRACT\\(${REF}, '\\$\\.(\\w+)'\\)\\) IS NOT NULL$`, "i")))) {
      return (lookup(ctx, m[1]) as Row | null)?.[m[2]] !== undefined;
    }
    if ((m = clause.match(new RegExp(`^${REF} is not null$`, "i")))) return lookup(ctx, m[1]) != null;
    if ((m = clause.match(new RegExp(`^${REF} (not )?like \\?$`, "i")))) {
      const v = lookup(ctx, m[1]);
      // % is any text, _ any one character, and a backslash makes the next one plain.
      const pat = String(params[pi.i++]).replace(/\\(.)|[\s\S]/g, (x, plain) => (x === "%" ? ".*" : x === "_" ? "." : (plain ?? x).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      // Case-insensitive, as LIKE is under MySQL's default (_ci) collation;
      // NULL is neither like nor not like anything.
      if (v == null) return false;
      return new RegExp(`^${pat}$`, "is").test(String(v)) !== !!m[2];
    }
    if ((m = clause.match(new RegExp(`^${REF} in \\(([?, ]+)\\)$`)))) {
      const n = (m[2].match(/\?/g) ?? []).length;
      const set = params.slice(pi.i, pi.i + n);
      pi.i += n;
      return set.some((p) => same(p, lookup(ctx, m![1])));
    }
    if ((m = clause.match(new RegExp(`^${REF} not in \\(([?, ]+)\\)$`)))) {
      const n = (m[2].match(/\?/g) ?? []).length;
      const set = params.slice(pi.i, pi.i + n);
      pi.i += n;
      const v = lookup(ctx, m[1]);
      return v != null && !set.some((p) => same(p, v));
    }
    // The email history's "no send recorded for this step" (emailActivity.list, 2026-12-27).
    if ((m = clause.match(new RegExp(`^NOT EXISTS \\(SELECT 1 FROM \`email_log\` l WHERE l\\.\`(\\w+)\` = ${REF}\\)$`)))) {
      const v = lookup(ctx, m[2]);
      return v == null || !rowsOf("email_log").some((r) => same(r[m![1]], v));
    }
    // A column against a word or a number written into the SQL.
    if ((m = clause.match(new RegExp(`^${REF} (=|<>|>=|<=|>|<) (?:'([^']*)'|(\\d+))$`)))) {
      const v = lookup(ctx, m[1]);
      if (v == null) return false;
      const d = m[4] !== undefined ? cmp(Number(v), Number(m[4])) : same(v, m[3]) ? 0 : cmp(v, m[3]);
      return m[2] === "=" ? d === 0 : m[2] === "<>" ? d !== 0 : m[2] === ">" ? d > 0 : m[2] === "<" ? d < 0 : m[2] === ">=" ? d >= 0 : d <= 0;
    }
    // exists (select 1 from `t` a where a.`x` = `outer`.`y` and a.`z` = 'word' …), written
    // into the SQL (services/replyScope.ts): a row of t whose every part holds.
    if ((m = clause.match(/^exists \(select 1 from `(\w+)` (\w+) where ([^()]+)\)$/i))) {
      const [, table, alias, where] = m;
      const parts = splitTop(where, " and ").map((part) => {
        const w = part.match(new RegExp(`^${alias}\\.\`(\\w+)\` = (?:(\`\\w+\`\\.\`\\w+\`)|'([^']*)')$`));
        if (!w) throw new Error(`fake db: unsupported clause "${clause}"`);
        return { col: w[1], want: w[2] ? lookup(ctx, w[2]) : w[3] };
      });
      return rowsOf(table).some((r) => parts.every((w) => w.want != null && r[w.col] != null && same(r[w.col], w.want)));
    }
    throw new Error(`fake db: unsupported clause "${clause}"`);
  };
  /** A condition's clauses, rendered once: a subquery is asked for every pair of rows. */
  const read = new WeakMap<object, { clauses: string[]; params: unknown[] }>();
  const clausesOf = (cond: object) => {
    const known = read.get(cond);
    if (known) return known;
    const { sql, params } = render(cond);
    let s = sql.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    // Strip the outer AND group's parentheses only (not an OR group's).
    if (wrapped(s) && !NEWER.test(s) && splitTop(s.slice(1, -1).trim(), " or ").length === 1) s = s.slice(1, -1).trim();
    // Split on top-level " and " only.
    const out = { clauses: splitTop(s, " and "), params };
    read.set(cond, out);
    return out;
  };
  const matches = (cond: unknown, ctx: Row): boolean => {
    if (!cond) return true;
    const { clauses, params } = clausesOf(cond as object);
    const pi = { i: 0 };
    let ok = true;
    for (const c of clauses) if (!evalClause(c, ctx, params, pi)) ok = false; // keep consuming params
    return ok;
  };

  const select = (projection?: Record<string, unknown>) => {
    const st: { table?: any; joins: { table: any; on: unknown; left?: boolean }[]; where?: unknown; group?: Column[]; order: unknown[]; limit?: number; offset?: number } = { order: [], joins: [] };
    const run = (): Row[] => {
      const name = getTableName(st.table);
      if (st.table === workspaceMembers && !opts.realMembers) {
        const ws = opts.wsId!();
        const role = opts.roles![ws];
        if (!role) return [];
        if (projection && "ws" in projection) {
          return [{
            ws: { id: ws, name: `WS ${ws}`, ownerUserId: 1, archivedAt: null },
            mb: { id: 1, userId: 1, workspaceId: ws, role, deactivatedAt: null, lastActiveAt: new Date() },
          }];
        }
        return [{ id: 1 }];
      }
      let ctxs = rowsOf(name).map((r) => ({ row: r, q: qualify(st.table, r) }));
      for (const join of st.joins) {
        const sum = join.table?.__fakeSummary as { name: string; keys: string[]; run: () => Row[] } | undefined;
        const as = (o: Row): Row => (sum ? Object.fromEntries(sum.keys.map((k) => [`${sum.name}.${k}`, o[k]])) : qualify(join.table, o));
        const other = sum ? sum.run() : rowsOf(getTableName(join.table));
        ctxs = ctxs.flatMap((c) => {
          const hits = other.map((o) => ({ row: c.row, q: { ...c.q, ...as(o) } })).filter((x) => matches(join.on, x.q));
          // LEFT JOIN keeps the row, with the joined table's columns NULL.
          return hits.length || !join.left ? hits : [{ row: c.row, q: { ...c.q, ...as({}) } }];
        });
      }
      ctxs = ctxs.filter((c) => matches(st.where, c.q));
      for (const o of st.order.slice().reverse()) {
        // A bare column orders ascending, as in SQL.
        const m = is(o, Column)
          ? ([, `\`${getTableName((o as any).table)}\`.\`${(o as Column).name}\``, "asc"] as const)
          : render(o).sql.match(new RegExp(`^${REF} (asc|desc)$`));
        // `col is null`: 0 where there is a value, 1 where there is none.
        const none = m ? null : render(o).sql.match(new RegExp(`^${REF} is null (asc|desc)$`, "i"));
        if (none) {
          const missing = (q: Row) => Number(lookup(q, none[1]) == null) * (none[2].toLowerCase() === "desc" ? -1 : 1);
          ctxs.sort((a, b) => missing(a.q) - missing(b.q));
          continue;
        }
        // `COALESCE(a, b)`: the second where the first is empty.
        const either = m ? null : render(o).sql.match(new RegExp(`^COALESCE\\(${REF}, ${REF}\\) (asc|desc)$`, "i"));
        if (!m && !either) continue;
        const at = (q: Row) => (either ? lookup(q, either[1]) ?? lookup(q, either[2]) : lookup(q, m![1]));
        ctxs.sort((a, b) => {
          // NULL sorts below every value, as in MySQL.
          const x = at(a.q), y = at(b.q);
          const d = x == null || y == null ? Number(x != null) - Number(y != null) : cmp(x, y);
          return (either ? either[3] : m![2]) === "desc" ? -d : d;
        });
      }
      const pick = (q: Row, v: unknown): unknown => {
        const newer = newerOf(v);
        if (newer) return lookup(q, newer);
        // The slot a date falls in, for a report's days, weeks and months.
        const slot = is(v, SQL) ? render(v) : null;
        const sm = slot?.sql.match(new RegExp(`^floor\\(unix_timestamp\\(${REF}\\) / \\?\\)$`));
        if (sm) { const d = lookup(q, sm[1]); return d == null ? null : Math.floor(new Date(d).getTime() / 1000 / Number(slot!.params[0])); }
        if (is(v, Column)) return q[`${getTableName((v as any).table)}.${(v as Column).name}`];
        // A whole table as a projection value, e.g. `{ ws: workspaces, mb: workspaceMembers }`.
        if (is(v, Table)) {
          const n = getTableName(v as any);
          const out: Row = {};
          for (const [k, col] of Object.entries(getTableColumns(v as any))) out[k] = q[`${n}.${(col as Column).name}`];
          return out;
        }
        return undefined;
      };
      // A flag about one row, `CASE WHEN col IS [NOT] NULL THEN 1 ELSE 0 END`
      // (the Team list's invitePending): answered row by row, not added up.
      const rowFlag = (v: unknown) => (is(v, SQL)
        ? render(v as SQL).sql.match(/^case when (`\w+`\.`\w+`) is (not )?null then 1 else 0 end$/i) : null);
      // Or how many entries its JSON lists hold together, `(COALESCE(JSON_LENGTH(a), 0) + COALESCE(JSON_LENGTH(b), 0))` (a campaign's intent signals).
      const lists = (v: unknown): string[] | null => {
        if (!is(v, SQL)) return null;
        const one = `COALESCE\\(JSON_LENGTH\\((${REF})\\), 0\\)`, text = render(v as SQL).sql.replace(/\s+/g, " ");
        return new RegExp(`^\\( ?${one}(?: \\+ ${one})* ?\\)$`).test(text) ? [...text.matchAll(new RegExp(one, "g"))].map((m) => m[1]) : null;
      };
      const cell = (q: Row, v: unknown): unknown => {
        const held = lists(v);
        if (held) return held.reduce((n, ref) => n + Object.keys((lookup(q, ref) ?? {}) as Row).length, 0);
        const key = jsonKey(v);
        if (key) {
          const there = (lookup(q, key[2]) as Row | null)?.[key[3]];
          // No such key is NULL; a null in the JSON is the word "null" once unquoted, as MySQL has it.
          return there === undefined ? null : key[1] ? (typeof there === "string" ? there : JSON.stringify(there)) : there;
        }
        const f = rowFlag(v);
        return f ? Number((lookup(q, f[1]) != null) === !!f[2]) : pick(q, v);
      };
      // An aggregate over rows: SUM(col) adds the column; a counted CASE on one
      // column against literals (`= 'x'`, `<> 'x'`, `in ('x','y')`) counts the
      // rows it matches; anything else counts every row.
      const aggregate = (qs: Row[], v: unknown): unknown => {
        // `max(col).as("name")` in a summary: the name is the projection's own.
        const { sql: text, params } = render(is(v, SQL.Aliased) ? v.sql : v as SQL);
        const c = text.match(/^sum\(case when (`\w+`\.`\w+`) (=|<>|in) (\('[^)]*'\)|'[^']*') then 1 else 0 end\)$/i);
        if (c) {
          const lits = (c[3].match(/'([^']*)'/g) ?? []).map((x) => x.slice(1, -1));
          return qs.filter((q) => {
            const val = lookup(q, c[1]);
            if (val == null) return false;
            const hit = lits.includes(String(val));
            return c[2] === "<>" ? !hit : hit;
          }).length;
        }
        // A counted condition with parameters, `sum(case when a >= ? then 1 else 0 end)`:
        // read as a WHERE would be, and NULL with no rows, as SQL adds up nothing.
        const cw = text.match(/^sum\(case when (.+) then 1 else 0 end\)$/i);
        if (cw) return qs.length ? qs.filter((q) => evalClause(`(${cw[1]})`, q, params, { i: 0 })).length : null;
        // COUNT(DISTINCT col) and COUNT(col): non-null values only, as SQL counts
        // them (2026-11-07, the report builder's group total, audit F45).
        const cd = text.match(/^count\(distinct (`\w+`\.`\w+`)\)$/i);
        if (cd) return new Set(qs.map((q) => lookup(q, cd[1])).filter((v) => v != null).map((v) => String(norm(v)))).size;
        const cc = text.match(/^count\((`\w+`\.`\w+`)\)$/i);
        if (cc) return qs.filter((q) => lookup(q, cc[1]) != null).length;
        // AVG(col): the mean of the non-null values, as SQL takes it.
        const av = text.match(/avg\((`\w+`\.`\w+`)\)/i);
        if (av) {
          const vals = qs.map((q) => lookup(q, av[1])).filter((v) => v != null).map(Number);
          return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
        }
        // MAX(col): the largest value there is, or NULL.
        const mx = text.match(new RegExp(`^max\\(${REF}\\)$`, "i"));
        if (mx) return qs.map((q) => lookup(q, mx[1])).filter((v) => v != null).reduce((a: any, b: any) => (a == null || cmp(b, a) > 0 ? b : a), null);
        const s = text.match(/sum\((`\w+`\.`\w+`)\)/i);
        return s ? qs.reduce((a, q) => a + Number(lookup(q, s[1]) ?? 0), 0) : qs.length;
      };
      let out: Row[];
      if (st.group) {
        const groups = new Map<string, Row[]>();
        for (const c of ctxs) {
          const key = JSON.stringify(st.group.map((g) => pick(c.q, g)));
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key)!.push(c.q);
        }
        out = Array.from(groups.values()).map((qs) => {
          const r: Row = {};
          const grouped = new Set(st.group!.map((g) => (is(g, SQL) ? render(g).sql : "")));
          for (const [k, v] of Object.entries(projection ?? {})) r[k] = (is(v, SQL) && !grouped.has(render(v).sql)) || is(v, SQL.Aliased) ? aggregate(qs, v) : pick(qs[0], v);
          return r;
        });
      } else if (projection && Object.values(projection).some((v) => is(v, SQL) && !rowFlag(v) && !lists(v) && !newerOf(v) && !jsonKey(v))) {
        // An aggregate with no GROUP BY (`select({ c: count() })`): one row.
        const r: Row = {};
        for (const [k, v] of Object.entries(projection)) r[k] = is(v, SQL) ? aggregate(ctxs.map((c) => c.q), v) : pick(ctxs[0]?.q ?? {}, v);
        out = [r];
      } else if (projection) {
        out = ctxs.map((c) => {
          const r: Row = {};
          for (const [k, v] of Object.entries(projection)) r[k] = cell(c.q, v);
          return r;
        });
      } else if (st.joins.length > 0) {
        // Everything of every table, under the tables' names; a left join that
        // found nothing gives NULL.
        out = ctxs.map((c) => Object.fromEntries([[name, { ...c.row }], ...st.joins.map((j) => {
          const joined = pick(c.q, j.table) as Row;
          return [getTableName(j.table), Object.values(joined).every((v) => v == null) ? null : joined];
        })]));
      } else {
        out = ctxs.map((c) => ({ ...c.row }));
      }
      const from = st.offset ?? 0;
      return st.limit != null ? out.slice(from, from + st.limit) : out.slice(from);
    };
    const b: any = {
      /** What an exists()/notExists() around this builder reads (see evalClause). */
      get __fakeSelect() { return { table: st.table, where: st.where }; },
      /** This select as a joined summary; its columns are read by name (`name`.`key`). */
      as(name: string) { return { __fakeSummary: { name, keys: Object.keys(projection ?? {}), run } }; },
      $dynamic() { return b; },
      from(t: unknown) { st.table = t; return b; },
      innerJoin(t: unknown, on: unknown) { st.joins.push({ table: t, on }); return b; },
      leftJoin(t: unknown, on: unknown) { st.joins.push({ table: t, on, left: true }); return b; },
      where(c: unknown) { st.where = c; return b; },
      groupBy(...cols: Column[]) { st.group = cols; return b; },
      orderBy(...o: unknown[]) { st.order = o; return b; },
      limit(n: number) { st.limit = n; return b; },
      offset(n: number) { st.offset = n; return b; },
      // SELECT … FOR UPDATE: a lock between callers, and the fake has only one.
      for() { return b; },
      then(res: (v: unknown) => void, rej: (e: unknown) => void) { try { res(run()); } catch (e) { rej(e); } },
      catch(rej: (e: unknown) => void) { return Promise.resolve().then(run).catch(rej); },
    };
    return b;
  };

  const insert = (table: any) => {
    const name = getTableName(table);
    let inserted: Row[] = [];
    const doInsert = (values: Row | Row[]) => {
      inserted = (Array.isArray(values) ? values : [values]).map((v) => {
        // Past every seeded id too, so an insert never collides with a row a test put there.
        const id = Math.max(seq.get(name) ?? 0, ...rowsOf(name).map((r) => Number(r.id) || 0)) + 1;
        seq.set(name, id);
        const row: Row = {};
        for (const k of Object.keys(getTableColumns(table))) row[k] = null;
        Object.assign(row, { createdAt: new Date(), updatedAt: new Date(), savedAt: new Date() }, v, typeof v.id === "string" ? {} : { id });
        rowsOf(name).push(row);
        return row;
      });
    };
    const chain: any = {
      // INSERT IGNORE: a duplicate is the caller's concern here; the fake keeps every row.
      ignore() { return chain; },
      values(v: Row | Row[]) { doInsert(v); return chain; },
      // A new row that collides with an existing one on a unique index is
      // dropped, and the existing row takes `set` instead.
      onDuplicateKeyUpdate({ set }: { set: Row }) {
        const uniques = getTableConfig(table).indexes
          .filter((ix: any) => ix.config.unique)
          .map((ix: any) => (ix.config.columns as Column[]).map((c) => Object.entries(getTableColumns(table)).find(([, col]) => (col as Column).name === c.name)![0]));
        // A primary key that is not the counted id (workspace_settings has the workspace's) collides too.
        uniques.push(...Object.entries(getTableColumns(table)).filter(([k, c]) => k !== "id" && (c as Column).primary).map(([k]) => [k]));
        const all = rowsOf(name);
        for (const r of inserted.slice()) {
          const twin = all.find((o) => o !== r && uniques.some((cols) => cols.every((k) => same(o[k], r[k]))));
          if (!twin) continue;
          all.splice(all.indexOf(r), 1);
          inserted.splice(inserted.indexOf(r), 1);
          for (const [k, v] of Object.entries(set)) twin[k] = is(v, SQL) ? setExpression(table, twin, v as SQL) : v;
        }
        return chain;
      },
      $returningId() { return Promise.resolve(inserted.map((r) => ({ id: r.id }))); },
      // mysql2's own shape, [ResultSetHeader, FieldPacket[]] (audit N6).
      then(res: (v: unknown) => void) { res([{ affectedRows: inserted.length, insertId: inserted[0]?.id }, []]); },
      // `.values(…).catch(() => {})`, as best-effort writes do: nothing here rejects.
      catch() { return Promise.resolve([{ affectedRows: inserted.length, insertId: inserted[0]?.id }, []]); },
    };
    return chain;
  };

  /**
   * The value an SQL expression in SET gives row `r`: COALESCE(col, NOW() | ?)
   * keeps a value that is there; `col + n` and `col + ?` add to it.
   */
  const setExpression = (table: any, r: Row, v: SQL): unknown => {
    const q = render(v);
    const co = q.sql.match(/^COALESCE\((`\w+`\.`\w+`), (NOW\(\)|\?)\)$/i);
    if (co) {
      const cur = lookup(qualify(table, r), co[1]);
      return cur ?? (co[2] === "?" ? q.params[0] : new Date());
    }
    const m = q.sql.match(/`(\w+)` \+ (\d+|\?)$/);
    if (!m) throw new Error(`fake db: unsupported SET ${q.sql}`);
    // The SQL names the DB column (session_version); the row is keyed by the
    // JS name (sessionVersion).
    const src = Object.entries(getTableColumns(table)).find(([, c]) => (c as Column).name === m[1])?.[0] ?? m[1];
    return Number(r[src] ?? 0) + Number(m[2] === "?" ? q.params[0] : m[2]);
  };

  const update = (table: any) => {
    const name = getTableName(table);
    let values: Row = {};
    const chain: any = {
      set(v: Row) { values = v; return chain; },
      where(cond: unknown) {
        const out = {
          catch(rej: (e: unknown) => void) { return new Promise((res) => out.then(res, rej)).catch(rej); },
          then(res: (v: unknown) => void, rej: (e: unknown) => void) {
            try {
              opts.beforeUpdate?.(name);
              let n = 0;
              for (const r of rowsOf(name)) {
                if (!matches(cond, qualify(table, r))) continue;
                for (const [k, v] of Object.entries(values)) r[k] = is(v, SQL) ? setExpression(table, r, v as SQL) : v;
                // ON UPDATE CURRENT_TIMESTAMP, as MySQL applies it: an updatedAt
                // the statement sets explicitly is kept.
                if (!("updatedAt" in values)) r.updatedAt = new Date();
                n++;
              }
              res([{ affectedRows: n }]);
            } catch (e) { rej(e); }
          },
        };
        return out;
      },
    };
    return chain;
  };

  const del = (table: any) => ({
    where(cond: unknown) {
      let max = Infinity;
      const out = {
        // DELETE … LIMIT n: the first n that match, the rest stay.
        limit(n: number) { max = n; return out; },
        then(res: (v: unknown) => void, rej: (e: unknown) => void) {
          try {
            const name = getTableName(table);
            opts.beforeDelete?.(name);
            const before = rowsOf(name);
            let taken = 0;
            const keep = before.filter((r) => !(taken < max && matches(cond, qualify(table, r)) && ++taken));
            tables.set(name, keep);
            res([{ affectedRows: before.length - keep.length }]);
          } catch (e) { rej(e); }
        },
      };
      return out;
    },
  });

  const executed: string[] = [];
  const execute = (q: unknown) => {
    executed.push(render(q).sql);
    return Promise.resolve([[]]);
  };

  /**
   * A transaction that commits by returning and rolls back by throwing: the
   * tables are snapshotted (rows copied) before fn runs and restored if it
   * throws. `committed` / `rolledBack` count the outcomes for assertions.
   */
  const txLog = { committed: 0, rolledBack: 0 };
  const transaction = async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
    const snapshot = new Map(Array.from(tables.entries()).map(([k, rs]) => [k, rs.map((r) => ({ ...r }))]));
    const seqSnapshot = new Map(seq);
    try {
      const out = await fn(api);
      txLog.committed++;
      return out;
    } catch (e) {
      tables.clear();
      snapshot.forEach((rs, k) => tables.set(k, rs));
      seq.clear();
      seqSnapshot.forEach((v, k) => seq.set(k, v));
      txLog.rolledBack++;
      throw e;
    }
  };

  const api = { select, insert, update, delete: del, execute, executed, tables, rowsOf, transaction, txLog };
  return api;
}
