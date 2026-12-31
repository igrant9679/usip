/**
 * Every index drizzle/schema.ts declares is made by a migration that runs
 * (2026-12-30).
 *
 * Two runners build the database: drizzle-kit, for the files its journal
 * lists (to 0047), then server/_core/rawMigrations.ts for the rest. A file in
 * drizzle/ that the journal doesn't list never runs. drizzle/0048 was one: its
 * tables were copied into rawMigrations without `ix_pro_email`, and code
 * written against the schema counted on an index that did not exist. Data
 * Health's contact-to-People match took 36 seconds.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getTableConfig, MySqlTable } from "drizzle-orm/mysql-core";
import { is } from "drizzle-orm";
import * as schema from "../drizzle/schema";
import { MIGRATIONS } from "./_core/rawMigrations";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8");
const cols = (t: MySqlTable, name: string) => getTableConfig(t).indexes.find((i) => i.config.name === name)?.config.columns.map((c) => (c as { name: string }).name);

/** Declared, and served by a key of another name in the migration that made the table. */
const SAME_KEY_OTHER_NAME: Record<string, string> = {
  ix_form_public: "UNIQUE KEY `uq_form_public` (`publicId`)",
  ix_hcat_ws: "INDEX `ix_hc_ws` (`workspaceId`)",
  ix_ldu_acct_date: "PRIMARY KEY (`unipile_account_id`, `usage_date`)",
};

const journal = JSON.parse(read("drizzle/meta/_journal.json")) as { entries: Array<{ tag: string }> };
const statements = [
  ...journal.entries.flatMap((e) => read(`drizzle/${e.tag}.sql`).split("--> statement-breakpoint")),
  ...MIGRATIONS.flatMap((m) => m.statements),
];

const declared = Object.values(schema)
  .filter((t): t is MySqlTable => is(t, MySqlTable))
  .flatMap((t) => {
    const c = getTableConfig(t);
    return c.indexes.map((i) => ({ table: c.name, name: i.config.name, first: (i.config.columns[0] as { name?: string }).name ?? "" }));
  });

/** The statement that makes this index on its own table, starting with the column the schema starts with. */
const makes = (i: { table: string; name: string; first: string }) => statements.some((s) =>
  s.includes(`\`${i.table}\``) && new RegExp(`\`${i.name}\`\\s*(?:ON\\s*\`${i.table}\`\\s*)?(?:UNIQUE\\s*)?\\(\`${i.first}\``, "i").test(s));

describe("declared indexes", () => {
  it("are read: hundreds of them, and both runners' statements", () => {
    expect(declared.length).toBeGreaterThan(400);
    expect(journal.entries.length).toBeGreaterThan(40);
    expect(statements.length).toBeGreaterThan(1000);
  });

  it("are each made by a migration that runs", () => {
    const missing = declared.filter((i) => !(i.name in SAME_KEY_OTHER_NAME) && !makes(i)).map((i) => `${i.table}.${i.name} (${i.first}, …)`);
    expect(missing).toEqual([]);
  });

  it("the ones under another name really are there", () => {
    for (const [name, key] of Object.entries(SAME_KEY_OTHER_NAME)) {
      const i = declared.find((d) => d.name === name);
      expect(i, name).toBeTruthy();
      expect(statements.some((s) => s.includes(`\`${i!.table}\``) && s.includes(key)), name).toBe(true);
    }
  });

  it("People can be found by email address", () => {
    const m = MIGRATIONS.find((x) => x.name === "0476_people_email_index.sql");
    expect(m?.statements).toEqual(["CREATE INDEX `ix_pro_email` ON `prospects` (`email`)"]);
  });

  it("what the engines ask a mailbox every few minutes is answered from an index alone", () => {
    // Every column the question names, the one it reads last: no email is opened to answer it.
    const m = MIGRATIONS.find((x) => x.name === "0480_mailbox_question_indexes.sql");
    expect(m?.statements).toEqual([
      "CREATE INDEX `ix_uec_account_role_date` ON `unipile_emails_cache` (`workspaceId`, `unipileAccountId`, `role`, `emailDate`)",
      "CREATE INDEX `ix_er_ws_classified` ON `email_replies` (`workspaceId`, `classifiedAt`)",
    ]);
    expect(cols(schema.unipileEmailsCache, "ix_uec_account_role_date")).toEqual(["workspaceId", "unipileAccountId", "role", "emailDate"]);
    expect(cols(schema.emailReplies, "ix_er_ws_classified")).toEqual(["workspaceId", "classifiedAt"]);
  });

  it("what a scan has recorded of a mailbox is found by the mailbox and the message's number", () => {
    const poller = read("server/inboundReplyPoller.ts");
    expect(poller).toContain("and(eq(emailReplies.sendingAccountId, account.id), inArray(emailReplies.imapUid, newest))");
    expect(cols(schema.emailReplies, "ix_er_account_uid")).toEqual(["sendingAccountId", "imapUid"]);
    expect(MIGRATIONS.find((x) => x.name === "0481_reply_scan_index.sql")).toMatchObject({ statements: ["CREATE INDEX `ix_er_account_uid` ON `email_replies` (`sendingAccountId`, `imapUid`)"] });
  });
});
