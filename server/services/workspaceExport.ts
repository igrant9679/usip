/**
 * workspaceExport — "Download everything" (Terms, section 17: people can
 * export for 30 days after a membership ends; owner, 2026-12-29).
 *
 * One ZIP, made while it downloads, so a large workspace never sits in memory:
 *   README.txt     what is here, how it fits together, what was left out
 *   data/*.csv     one file per kind of record, every column (workspaceTables)
 *   files/         attachments, and the newest PDF of each quote and brief
 *   CONTENTS.txt   last: how many rows each file has, and any file that could
 *                  not be read. A ZIP without it did not finish.
 *
 * Left out, always: keys, passwords, tokens and share links (SECRET_NAME,
 * LEFT_OUT "secret"), the machine's own logs and counters, and other people's
 * private AI chats and saved searches (OWN_ROWS_ONLY). Prospect sources read
 * "Source N", as everywhere members look, except to those who see the names
 * (services/prospectPool.seesVendorNames).
 */
import { Readable } from "node:stream";
import { and, asc, eq, getTableColumns, getTableName, gt, inArray, type SQL } from "drizzle-orm";
import { getTableConfig, type MySqlColumn, type MySqlTable } from "drizzle-orm/mysql-core";
import yazl from "yazl";
import { accountBriefs, attachments, quotes, users, workspaceMembers, workspaces } from "../../drizzle/schema";
import { csvCell } from "@shared/csvCell";
import { anonymizeVendorText, type VendorLabel } from "@shared/sourceNames";
import { PROSPECT_SOURCE_SLUGS } from "@shared/prospectSources";
import { getDb } from "../db";
import { isSafeStorageKey } from "../_core/storageProxy";
import { storageErase, storageGetSignedUrl } from "../storage";
import { memberVendorLabels } from "./prospectPool";
import { CHILD_TABLES, WORKSPACE_TABLES, type WorkspaceTable } from "./workspaceTables";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Row = Record<string, unknown>;

/** Rows read at a time: small, because one row of mail or a transcript can be long. */
const BATCH = 200;

/* ─── What is left out ──────────────────────────────────────────────────── */

type Reason = "secret" | "machine" | "help";

/** Whole tables that are not in the download. Everything else is, so a new table is exported without being asked. */
export const LEFT_OUT: Record<string, Reason> = {
  // Keys and sign-ins.
  prospect_source_credentials: "secret", workspace_invite_links: "secret", scim_providers: "secret", mcp_tokens: "secret",
  oauth_codes: "secret", oauth_grants: "secret", graph_connections: "secret",
  // The machine's own logs, queues, caches and counters.
  prospect_source_budget_ledger: "machine", prospect_search_runs: "machine", prospect_search_results: "machine",
  prospect_allowance_usage: "machine", prospect_allowance_people: "machine", prospect_allowance_daily: "machine",
  workspace_shared_allowance: "machine", membership_links: "machine", membership_notices: "machine",
  linkedin_activity_log: "machine", linkedin_lookup_log: "machine", linkedin_daily_check_jobs: "machine",
  linkedin_enrichment_jobs: "machine", linkedin_enrichment_job_items: "machine", prospect_linkedin_field_snapshots: "machine",
  are_scrape_jobs: "machine", are_engine_logs: "machine", raw_finds: "machine", discovery_runs: "machine", discovery_logs: "machine",
  vendor_lookup_misses: "machine", organization_enrichment_events: "machine", company_logo_assets: "machine", brand_observations: "machine",
  usage_counters: "machine", spend_ledger: "machine", places_budget: "machine", places_search_log: "machine",
  bulk_jobs: "machine", import_files: "machine", email_verification_jobs: "machine", score_recalculation_jobs: "machine",
  login_history: "machine", scim_events: "machine", client_errors: "machine", research_external_refs: "machine",
  // Velocity's own help and tours, the same in every workspace.
  help_categories: "help", help_articles: "help", help_seed_overrides: "help", help_search_log: "help", help_article_feedback: "help",
  tours: "help", tour_steps: "help", user_tour_progress: "help", user_learning_preferences: "help", tour_achievements: "help",
};

/** Private to one person in the app, so the download holds only the rows of the person downloading. Table → its person column. */
export const OWN_ROWS_ONLY: Record<string, string> = {
  ai_help_conversations: "userId",
  ai_assistant_proposals: "userId",
  saved_searches: "ownerUserId",
};

/** Names of columns, and of fields inside JSON, that hold a key, a password or a link that works like one. */
const SECRET_NAME = /password|secret|token|credential|api_?key|webhook_?url|hash$|nonce|jti$|enc$/i;
/** A source used before the current ones; its name must not come out either. */
const FORMER: VendorLabel = { slug: "clodura", displayName: "Clodura", label: "a former source" };
/** Columns named after a prospect source: its switches, caps and ids. */
const NAMES_A_SOURCE = new RegExp([...PROSPECT_SOURCE_SLUGS, FORMER.slug].join("|"), "i");

/** Left out by name: a blob that can hold a key, the raw copy of another column, or a picture we may only show in the app. */
const LEFT_OUT_COLUMNS: Record<string, string[]> = {
  workspace_integrations: ["config", "lastTestResult"],
  unipile_accounts: ["metadata", "profilePicture"],
  unipile_emails_cache: ["rawJson"],
  contact_imports: ["fileKey"],
  prospects: ["profile_image_url", "profile_image_source_url"],
  prospect_linkedin_enrichments: ["linkedin_profile_image_url"],
};

/** The columns of a table that go in its file, by their key in the schema and their name in the database. */
export function exportedColumns(table: MySqlTable): Array<{ key: string; name: string }> {
  const name = getTableName(table);
  return Object.entries(getTableColumns(table))
    .map(([key, c]) => ({ key, name: c.name }))
    .filter((c) => !SECRET_NAME.test(c.name) && !SECRET_NAME.test(c.key) && !NAMES_A_SOURCE.test(c.name) && !LEFT_OUT_COLUMNS[name]?.includes(c.name));
}

/* ─── Prospect sources read "Source N" ──────────────────────────────────── */

/** Columns the machine writes, where a source is named by its slug or in a sentence. */
const SOURCE_COLUMN = /source|provider|vendor|provenance|enrich|error|reason|detail|trigger|criteria|evidence|before|after|discovery|origin|handled|quality|result|settings|config|details/i;
/** Typed by a person, although its name looks like the machine's. */
const TYPED_REASON = /^(win|lost|churn)Reason$/i;
/** Names that are also ordinary words, companies or people: replaced only in SOURCE_COLUMN columns, never in what somebody typed. */
const AMBIGUOUS = new Set(["apollo", "aleads"]);

export function sourceHider(labels: VendorLabel[]): (column: string, text: string) => string {
  const everywhere = [...labels.filter((l) => !AMBIGUOUS.has(l.slug)), FORMER];
  const machine = [...labels, FORMER];
  // The pattern for a sentence stops at whole words; ours also writes "apollo_search".
  const inside = (list: VendorLabel[]) => list.map((l) => ({ re: new RegExp(l.slug, "gi"), label: l.label }));
  const [insideMachine, insideEverywhere] = [inside(machine), inside(everywhere)];
  return (column, text) => {
    const ours = SOURCE_COLUMN.test(column) && !TYPED_REASON.test(column);
    let out = anonymizeVendorText(text, ours ? machine : everywhere);
    for (const { re, label } of ours ? insideMachine : insideEverywhere) out = out.replace(re, label);
    return out;
  };
}

/* ─── Rows ──────────────────────────────────────────────────────────────── */

const idOf = (t: MySqlTable) => (getTableColumns(t) as Record<string, MySqlColumn>).id as MySqlColumn | undefined;

/** Every row of a table that matches, a batch at a time: by id where it is a number, else in primary-key order. */
async function* batches(db: Db, table: MySqlTable, where: SQL, size = BATCH): AsyncGenerator<Row[]> {
  const id = idOf(table);
  if (id && id.dataType === "number") {
    let after = 0;
    for (;;) {
      const rows = await db.select().from(table).where(and(where, gt(id, after))).orderBy(asc(id)).limit(size) as Row[];
      if (rows.length) yield rows;
      if (rows.length < size) return;
      after = Number(rows[rows.length - 1].id);
    }
  }
  const cfg = getTableConfig(table);
  const key = [...cfg.columns.filter((c) => c.primary), ...cfg.primaryKeys.flatMap((k) => k.columns)];
  for (let offset = 0; ; offset += size) {
    const rows = await db.select().from(table).where(where).orderBy(...key.map((c) => asc(c))).limit(size).offset(offset) as Row[];
    if (rows.length) yield rows;
    if (rows.length < size) return;
  }
}

/** The ids of a workspace's rows in one table, a batch at a time. */
export async function* idBatches(db: Db, table: WorkspaceTable, where: SQL): AsyncGenerator<number[]> {
  const id = idOf(table)!;
  for (let after = 0; ;) {
    const rows = await db.select({ id }).from(table).where(and(where, gt(id, after))).orderBy(asc(id)).limit(BATCH);
    const ids = rows.map((r) => Number(r.id));
    if (ids.length) yield ids;
    if (ids.length < BATCH) return;
    after = ids[ids.length - 1];
  }
}

/** Same words as the app where the table's name is not what people call it. */
const FILE_NAMES: Record<string, string> = {
  prospects: "people", accounts: "companies", opportunities: "deals", prospect_queue: "campaign_people", prospect_intelligence: "campaign_people_research",
  are_campaigns: "revenue_engine_campaigns", are_execution_queue: "campaign_messages", are_suppression_list: "campaign_do_not_contact",
  email_suppressions: "never_email", call_suppressions: "never_call", campaigns: "old_broadcasts", unipile_accounts: "connected_accounts",
  unipile_messages: "social_messages", unipile_invites: "linkedin_invites", unipile_emails_cache: "mailbox_copy", crm_notes: "notes",
  prospect_notes: "campaign_people_notes", workspace_members: "team",
};
export const fileNameOf = (table: string) => `data/${FILE_NAMES[table] ?? table}.csv`;

/** One file of the download: where its rows come from. */
type DataFile = { table: string; columns: Array<{ key: string; name: string }>; read: (size?: number) => AsyncGenerator<Row[]> };

function dataFiles(db: Db, workspaceId: number, userId: number): DataFile[] {
  const files: DataFile[] = [{
    table: "workspaces",
    columns: exportedColumns(workspaces),
    read: (size) => batches(db, workspaces, eq(workspaces.id, workspaceId), size),
  }];
  const mine = (t: MySqlTable, name: string): SQL | undefined =>
    OWN_ROWS_ONLY[name] ? eq((getTableColumns(t) as Record<string, MySqlColumn>)[OWN_ROWS_ONLY[name]], userId) : undefined;
  for (const t of WORKSPACE_TABLES) {
    const name = getTableName(t);
    if (name in LEFT_OUT) continue;
    const where = and(eq(t.workspaceId, workspaceId), mine(t, name))!;
    if (t === (workspaceMembers as unknown)) {
      // Everything else names a person by number; this is the file that says who they are.
      files.push({
        table: name,
        columns: [...exportedColumns(t), { key: "userName", name: "userName" }, { key: "userEmail", name: "userEmail" }],
        read: async function* (size) {
          for await (const rows of batches(db, t, where, size)) {
            const people = await db.select({ id: users.id, name: users.name, email: users.email }).from(users)
              .where(inArray(users.id, rows.map((r) => Number(r.userId))));
            const by = new Map(people.map((p) => [p.id, p]));
            yield rows.map((r) => ({ ...r, userName: by.get(Number(r.userId))?.name, userEmail: by.get(Number(r.userId))?.email }));
          }
        },
      });
      continue;
    }
    files.push({ table: name, columns: exportedColumns(t), read: (size) => batches(db, t, where, size) });
  }
  for (const c of CHILD_TABLES) {
    const name = getTableName(c.table);
    if (name in LEFT_OUT) continue;
    const parent = getTableName(c.parent);
    files.push({
      table: name,
      columns: exportedColumns(c.table),
      read: async function* (size) {
        for await (const ids of idBatches(db, c.parent, and(eq(c.parent.workspaceId, workspaceId), mine(c.parent, parent))!)) {
          yield* batches(db, c.table, inArray(c.column, ids), size);
        }
      },
    });
  }
  return files;
}

function cell(v: unknown): unknown {
  if (v == null || typeof v !== "object" || v instanceof Date) return v;
  return JSON.stringify(v, (k, x) => (SECRET_NAME.test(k) ? undefined : x));
}

/* ─── Stored files ──────────────────────────────────────────────────────── */

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "_").slice(-120) || "file";

const keyOfUrl = (u: string | null) => (u ? u.replace(/^.*\/manus-storage\//, "") : null);

export type StoredFile = { kind: "attachment" | "quote" | "account brief"; id: number; key: string; path: string };

/** Every stored file of a workspace whose address Velocity still knows, and its name in the download. */
export async function storedFiles(db: Db, workspaceId: number): Promise<StoredFile[]> {
  const out: StoredFile[] = [];
  const add = (kind: StoredFile["kind"], id: number, key: string | null | undefined, path: string) => { if (key) out.push({ kind, id, key, path }); };
  const att = await db.select({ id: attachments.id, key: attachments.fileKey, name: attachments.fileName }).from(attachments).where(eq(attachments.workspaceId, workspaceId));
  for (const a of att) add("attachment", a.id, a.key, `files/attachments/${a.id}-${safeName(a.name)}`);
  const qs = await db.select({ id: quotes.id, key: quotes.pdfFileKey, number: quotes.quoteNumber }).from(quotes).where(eq(quotes.workspaceId, workspaceId));
  for (const q of qs) add("quote", q.id, q.key, `files/quotes/${q.id}-${safeName(q.number)}.pdf`);
  const bs = await db.select({ id: accountBriefs.id, url: accountBriefs.pdfUrl }).from(accountBriefs).where(eq(accountBriefs.workspaceId, workspaceId));
  for (const b of bs) add("account brief", b.id, keyOfUrl(b.url), `files/account-briefs/${b.id}.pdf`);
  return out;
}

/** A key of this workspace's own: the only kind that may be read or erased for it. */
export const isOwnFile = (key: string, workspaceId: number) => isSafeStorageKey(key) && key.startsWith(`ws-${workspaceId}/`);

/**
 * A PDF was made again: erase the one it replaced (its key, or its
 * /manus-storage address). Nothing points at it any more, so neither the
 * export nor a deletion could find it later. Never stops what the person did.
 */
export async function eraseReplaced(was: string | null, workspaceId: number): Promise<void> {
  const key = keyOfUrl(was);
  if (!key || !isOwnFile(key, workspaceId)) return;
  await storageErase(key).catch((e: unknown) => console.warn(`[storage] the replaced ${key} was not erased:`, (e as Error).message));
}

async function openFile(key: string, workspaceId: number, signal: AbortSignal): Promise<Readable | null> {
  if (!isOwnFile(key, workspaceId)) return null;
  try {
    const res = await fetch(await storageGetSignedUrl(key), { signal });
    if (!res.ok || !res.body) return null;
    return Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
  } catch (e) {
    console.warn(`[WorkspaceExport] ${key} could not be read:`, (e as Error).message);
    return null;
  }
}

/* ─── The ZIP ───────────────────────────────────────────────────────────── */

export type ExportInput = { workspace: { id: number; name: string }; userId: number; seesNames: boolean; now?: Date; signal?: AbortSignal };

function readme(input: ExportInput, now: Date): string {
  return [
    `${input.workspace.name}: everything in this Velocity workspace`,
    `Made on ${now.toISOString().slice(0, 16).replace("T", " ")} UTC.`,
    "",
    "WHAT IS HERE",
    "data/       One CSV file for each kind of record. Every row has an id, and other files",
    "            point to it: accountId in deals.csv is the id in companies.csv. Numbers ending",
    "            in UserId are people on your team; team.csv says who they are.",
    "files/      Your attachments (each starts with its id in attachments.csv), and the newest",
    "            PDF of each quote and account brief.",
    "CONTENTS.txt  How many rows each file has. It is written last: if it is missing, the",
    "            download did not finish, so please run it again.",
    "",
    "Times are UTC. A cell that would start a formula in a spreadsheet has a ' in front of it.",
    "",
    "WHAT WAS LEFT OUT",
    "- Keys, passwords, sign-in tokens and private links.",
    "- Velocity's own logs, queues and counters, and its help pages and tours.",
    "- Your colleagues' own chats with the assistant and their saved searches. Yours are here.",
    "- Older PDFs of a quote or brief that was made again. Only the newest is kept.",
    ...(input.seesNames ? [] : ["- The names of prospect data sources, which read \"Source 1\", \"Source 2\" and so on."]),
    "",
  ].join("\r\n");
}

/**
 * The download, as a stream. It reads the next rows only when the last ones
 * have gone out. A failure part way destroys the stream, so what arrives is a
 * failed download and never a short ZIP that looks whole.
 */
export async function workspaceExportStream(input: ExportInput): Promise<Readable> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const now = input.now ?? new Date();
  const signal = input.signal ?? new AbortController().signal;
  const hide = input.seesNames ? (_: string, s: string) => s : sourceHider(await memberVendorLabels());
  const ws = input.workspace.id;

  const counts: Array<{ path: string; rows: number }> = [];
  const empty: string[] = [];
  const missing: string[] = [];
  const line = (cells: unknown[]) => `${cells.map(csvCell).join(",")}\r\n`;

  const zip = new yazl.ZipFile();
  const out = zip.outputStream as Readable;
  const fail = (e: unknown) => { out.destroy(e instanceof Error ? e : new Error(String(e))); };
  zip.on("error", fail);
  // yazl does not listen for an error on a stream it was handed, and one nobody
  // listens for stops the whole server.
  const add = (path: string, open: () => Promise<Readable>) =>
    zip.addReadStreamLazy(path, { mtime: now }, (cb) => { open().then((s) => { s.on("error", fail); cb(null, s); }, fail); });

  zip.addBuffer(Buffer.from(readme(input, now), "utf8"), "README.txt", { mtime: now });

  for (const f of dataFiles(db, ws, input.userId)) {
    const path = fileNameOf(f.table);
    const reading = f.read(1);
    const none = (await reading.next()).done;
    await reading.return(undefined);
    if (none) { empty.push(path); continue; }
    add(path, async () => Readable.from((async function* () {
      const count = { path, rows: 0 };
      yield Buffer.from(line(f.columns.map((c) => c.name)), "utf8");
      for await (const rows of f.read()) {
        if (signal.aborted) throw new Error("download stopped");
        count.rows += rows.length;
        yield Buffer.from(rows.map((r) => line(f.columns.map((c) => {
          const v = cell(r[c.key]);
          return typeof v === "string" ? hide(c.name, v) : v;
        }))).join(""), "utf8");
      }
      counts.push(count);
    })(), { objectMode: false }));
  }

  for (const file of await storedFiles(db, ws)) {
    add(file.path, async () => {
      const body = await openFile(file.key, ws, signal);
      if (body) return body;
      missing.push(file.path);
      return Readable.from([], { objectMode: false });
    });
  }

  add("CONTENTS.txt", async () => Readable.from([Buffer.from([
    `Rows in each file of ${input.workspace.name}`,
    "",
    ...counts.map((c) => `${String(c.rows).padStart(9)}  ${c.path}`),
    "",
    ...(empty.length ? ["Nothing in this workspace, so no file:", ...empty.map((p) => `  ${p.slice(5, -4)}`), ""] : []),
    ...(missing.length ? ["These stored files could not be read, and are empty here:", ...missing.map((p) => `  ${p}`), ""] : []),
  ].join("\r\n"), "utf8")], { objectMode: false }));
  zip.end();
  return out;
}
