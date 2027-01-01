import { z } from "zod";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { router } from "../_core/trpc";
import { workspaceProcedure } from "../_core/workspace";
import { getDb } from "../db";
import {
  accounts,
  contactImports,
  contactImportRows,
  contacts,
  prospects,
} from "../../drizzle/schema";
import { parseCSVText } from "../services/csv";
import { canonicalizeCompanyDisplayName, cleanPlaceholder, normalizeJobTitle } from "../services/enrichment/recordNormalize";
import { stripNameCredentials } from "../services/enrichment/personName";
import { buildCompanyCanonicalizer } from "../services/enrichment/companyCanonical";
import { normalizedAccountFields } from "../services/company/normalize";
import { routeNewCompany } from "../services/companyRouting";
import { attachableAccount } from "../services/crmMatching";
import { describeWriteError } from "../services/dbWriteError";
import { assertOwnerInWorkspace } from "../services/foreignIds";
import { normalizeLinkedinUrl } from "../services/suppression";
import { csvCell } from "@shared/csvCell";
import { requireMinRole } from "../_core/workspace";
import {
  deleteImportFile, loadImportFile, saveImportFile, saveImportFileErrors, setImportFilePreset, type ImportPreset,
} from "../services/importFiles";
import { applyPreset, detectPreset, type PresetExtra } from "../services/importPresets";
import {
  CONTACT_IMPORT_FIELDS,
  describeDuplicateMappings,
  findDuplicateFieldMappings,
  missingRequiredMappings,
  requiredFieldKeysFor,
} from "@shared/importFields";

/* ─── Field definitions ─────────────────────────────────────────────────── */

/**
 * One list, shared with the mapping UI — see shared/importFields.ts. This file
 * used to declare its own 14 fields while ImportContacts.tsx declared 13 under a
 * comment claiming it mirrored them. The extra one was `tags`, which nothing
 * writes: `contacts` has no tags column, so a mapping to it was accepted and
 * silently discarded.
 */
export const SYSTEM_FIELDS = CONTACT_IMPORT_FIELDS;

export type SystemFieldKey = string;

/* ─── Helpers ───────────────────────────────────────────────────────────── */

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/** Excel saves a number too long for its cell as it shows it: 6.39171E+11. */
const SCIENTIFIC_NOTATION = /^[+-]?\d+(?:[.,]\d+)?e\+?\d+$/i;
/** An extension at the end: "x123", "ext. 12", "extension 4", "#12". */
const PHONE_EXTENSION = /\s*(?:ext(?:ension)?\.?|x|#)\s*(\d{1,6})$/i;

/** A cell value quoted in an error reason, clipped so one long cell can't bloat the report. */
const clip = (v: string) => (v.length > 80 ? `${v.slice(0, 77)}…` : v);

/**
 * The phone as it will be stored, or why it can't be.
 *
 * The check was the bare pattern below, and it failed whole rows on numbers
 * that are ordinary in exports (tracker 2026-11-06, item 2: "all imported
 * contacts are tagged as an error"): a leading apostrophe, which Apollo and
 * other exporters write so Excel keeps the number as text; `tel:`; an
 * extension; a slash ("089/123456"). Phone is optional, but a row with an
 * unreadable phone is an error in both preview and import, so one exporter's
 * habit failed every row that had a phone. Those forms are read now.
 *
 * Scientific notation stays an error: the digits Excel rounded away are gone,
 * and storing "6.39171E+11" as a phone number would be worse than refusing it.
 * The reason says what happened and how to fix the column.
 *
 * Idempotent, so the classifier can re-read a value mapRowToContact already
 * normalised. The result fits contacts.phone (varchar 40): 20 + " x" + 6.
 */
export function normalizeImportPhone(raw: string): { phone: string } | { error: string } {
  let v = (raw ?? "").trim().replace(/^'+/, "").replace(/^tel:/i, "").trim();
  if (!v) return { phone: "" };
  if (SCIENTIFIC_NOTATION.test(v)) {
    return {
      error:
        `Phone was saved in scientific notation (${clip(raw.trim())}), which loses digits — ` +
        `format the phone column as Text in Excel and export the file again`,
    };
  }
  const ext = v.match(PHONE_EXTENSION);
  const main = ext ? v.slice(0, ext.index).trim() : v;
  if (!/^[\d\s+\-().\/]{7,20}$/.test(main)) return { error: `Invalid phone format: ${clip(raw.trim())}` };
  return { phone: ext ? `${main} x${ext[1]}` : main };
}

function mapRowToContact(
  row: Record<string, string>,
  mapping: Record<string, string | null>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [csvCol, sysField] of Object.entries(mapping)) {
    if (sysField && row[csvCol] !== undefined) {
      result[sysField] = row[csvCol];
    }
  }
  // Normalization + QC before anything downstream sees the row — the same
  // rules every enrichment source gets in fieldMerge: placeholder junk
  // ("N/A", "-") becomes empty, names lose vendor credential suffixes,
  // titles and company names get their representation repaired. Workspace
  // company-spelling convergence happens once per import in the procedures
  // (buildCompanyCanonicalizer), not per row here.
  for (const k of Object.keys(result)) {
    result[k] = cleanPlaceholder(result[k]) ?? "";
  }
  if (result.firstName) result.firstName = stripNameCredentials(result.firstName) ?? result.firstName;
  if (result.lastName) result.lastName = stripNameCredentials(result.lastName) ?? result.lastName;
  if (result.title) result.title = normalizeJobTitle(result.title) ?? "";
  if (result.company) result.company = canonicalizeCompanyDisplayName(result.company) ?? "";
  // A readable phone is stored normalised; an unreadable one is left as typed
  // for classifyImportRow to report.
  if (result.phone) {
    const p = normalizeImportPhone(result.phone);
    if ("phone" in p) result.phone = p.phone;
  }
  return result;
}

/**
 * Refuse a mapping where two columns claim one field.
 *
 * The loop above has no merge step — the LAST column assigned to a field wins
 * and the other's data is discarded with no error anywhere in the summary. That
 * is not hypothetical: the client's old similarity matcher mapped both `Email`
 * and `Email Status` onto `email`, and on a verified-email export the status
 * verdict ("valid" / "unknown") overwrote every real address.
 *
 * Enforced HERE, in both procedures, rather than only in the mapping UI. The
 * client now prevents reaching this state, but `fieldMapping` is a free-form
 * record on the wire and a UI check is not a guard — the same reasoning that
 * moved the LLM ceiling to the funnel instead of a path list.
 */
export function assertNoDuplicateMappings(mapping: Record<string, string | null>): void {
  const dupes = findDuplicateFieldMappings(mapping);
  if (dupes.length === 0) return;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      `Two columns are mapped to the same field, and only one would be imported: ` +
      `${describeDuplicateMappings(dupes)}. Map one column per field.`,
  });
}

/**
 * Every required field has a column mapped to it.
 *
 * Called by BOTH procedures against the SAME destination. Until now only
 * `validateRows` checked this at all, so an unmapped required field was a
 * preview error and a successful import — a caller skipping the preview got
 * the rows in regardless. The whole point of this pair of procedures is that
 * the preview describes the import.
 */
export function assertRequiredFieldsMapped(
  mapping: Record<string, string | null>,
  destination: ImportDestination,
): void {
  const missing = missingRequiredMappings(mapping, destination);
  if (missing.length === 0) return;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      `Required fields not mapped: ${missing.map((f) => f.label).join(", ")}. ` +
      (destination === "prospects"
        ? `People need a name and a company: without the company there is nothing to look an address up by.`
        : `A CRM contact needs a name, a company and an email address.`),
  });
}

/* ─── Router ────────────────────────────────────────────────────────────── */

/**
 * Identity key for a contact when NO email is available.
 *
 * Why this is opt-in and off by default: email is a true unique identifier,
 * a name is not. Two different people called "John Smith" are common, and
 * silently merging them loses a real contact — worse than importing a
 * duplicate. Requiring company narrows it a lot, but cannot eliminate it, so
 * the user chooses. A row with no company produces NO key and is never matched.
 *
 * Discovered by re-testing QA #7: dedup was 100% email-based while every one of
 * this workspace's 1,520 contacts has email = null, so `existingEmails` was an
 * empty set and no import could ever detect an already-existing contact.
 */
/**
 * Classify one mapped row exactly once, so the preview and the import cannot
 * disagree about it.
 *
 * They disagreed three ways, all of them the shape the comments in both this
 * file and ImportContacts.tsx explicitly worry about ("the preview would promise
 * one thing and the import do another"):
 *
 *   1. **Order.** `validateRows` checked duplicates BEFORE the required-name
 *      check and returned early, so a row that was both a duplicate and missing
 *      a last name counted as a duplicate in the preview and an error in the
 *      import.
 *   2. **The phone check only existed in the preview.** A row rejected on screen
 *      as "Invalid phone format" was then IMPORTED — the one divergence that
 *      wrote data the user had been told would be excluded.
 *   3. **`skipDuplicates` never reached the preview.** With the toggle off the
 *      import creates duplicate contacts, while the preview still reported them
 *      as duplicates, i.e. as rows that would not be created.
 *
 * `isDuplicate` is reported independently of `status` on purpose: with
 * skipDuplicates off a duplicate row is still going to be imported, and the
 * summary should say both things rather than pick one.
 */
export type ImportRowClass = {
  status: "ok" | "error" | "duplicate";
  reason: string;
  isDuplicate: boolean;
  /** Lowercased email, when this row has a valid one — the caller records it. */
  emailKey: string | null;
  /** name+company identity, when derivable — the caller records it. */
  nameKey: string | null;
  /** The LinkedIn profile ("in/jane-doe"), when the row has one — the caller records it. */
  linkedinKey?: string | null;
};

export function classifyImportRow(
  mapped: Record<string, string>,
  opts: {
    existingEmails: Set<string>;
    seenEmails: Set<string>;
    existingNameKeys: Set<string>;
    seenNameKeys: Set<string>;
    matchOnNameCompany: boolean;
    skipDuplicates: boolean;
    /**
     * LinkedIn profiles already in the destination and earlier in this file
     * (audit 2026-10-20, F32). A profile is one person however its URL is
     * spelled, so it is a duplicate key like an address; the LeadRocks
     * importer this pipeline replaced deduped on it. Optional: a caller that
     * passes neither set gets the email and name rules alone.
     */
    existingLinkedin?: Set<string>;
    seenLinkedin?: Set<string>;
    /**
     * Which fields this row must carry, from `requiredFieldKeysFor(destination)`.
     *
     * NOT optional and NOT defaulted: preview and commit must be handed the
     * same set or they resume disagreeing about which rows import, which is the
     * exact defect this shared classifier was extracted to end. A default here
     * would let one caller quietly omit it and still compile.
     */
    requiredFields: string[];
  },
): ImportRowClass {
  const errors: string[] = [];
  /**
   * Fail LOUD on a caller that omits the set. `new Set(undefined)` is a valid
   * empty set, so the natural failure mode of forgetting this argument is
   * "nothing is required" — an import that silently accepts every row. tsc
   * catches it for the two real call sites; this catches anything else.
   */
  if (!Array.isArray(opts.requiredFields)) {
    throw new Error("classifyImportRow: requiredFields is missing — refusing to treat that as 'nothing required'");
  }
  // Iterated in CONTACT_IMPORT_FIELDS order so the message reads in the same
  // order as the mapping screen rather than in whichever order the caller
  // happened to build the list.
  const required = new Set(opts.requiredFields);
  for (const f of CONTACT_IMPORT_FIELDS) {
    if (!required.has(f.key)) continue;
    if (!mapped[f.key]?.trim()) errors.push(`Missing ${f.label}`);
  }
  if (mapped.email && !isValidEmail(mapped.email)) {
    errors.push(`Invalid email format: ${clip(mapped.email)}`);
  }
  if (mapped.phone) {
    const p = normalizeImportPhone(mapped.phone);
    if ("error" in p) errors.push(p.error);
  }
  if (errors.length > 0) {
    return { status: "error", reason: errors.join("; "), isDuplicate: false, emailKey: null, nameKey: null };
  }

  const emailKey = mapped.email ? mapped.email.toLowerCase() : null;
  const nameKey = nameCompanyKey(mapped.firstName, mapped.lastName, mapped.company);
  const linkedinKey = mapped.linkedinUrl ? normalizeLinkedinUrl(mapped.linkedinUrl) : null;
  const linkedinDup = !!linkedinKey && !!(opts.existingLinkedin?.has(linkedinKey) || opts.seenLinkedin?.has(linkedinKey));

  if (emailKey) {
    const dup = opts.existingEmails.has(emailKey) || opts.seenEmails.has(emailKey);
    if (dup || linkedinDup) {
      return {
        status: opts.skipDuplicates ? "duplicate" : "ok",
        reason: dup ? "Duplicate email" : "Duplicate LinkedIn profile",
        isDuplicate: true,
        emailKey,
        nameKey,
        linkedinKey,
      };
    }
    return { status: "ok", reason: "", isDuplicate: false, emailKey, nameKey, linkedinKey };
  }
  if (linkedinDup) {
    return { status: opts.skipDuplicates ? "duplicate" : "ok", reason: "Duplicate LinkedIn profile", isDuplicate: true, emailKey, nameKey, linkedinKey };
  }

  // No email: email dedup is structurally blind to this row. Fall back to
  // name+company only when the user opted in.
  if (nameKey && opts.matchOnNameCompany) {
    const dup = opts.existingNameKeys.has(nameKey) || opts.seenNameKeys.has(nameKey);
    if (dup) {
      return {
        status: opts.skipDuplicates ? "duplicate" : "ok",
        reason: "Duplicate name + company",
        isDuplicate: true,
        emailKey,
        nameKey,
        linkedinKey,
      };
    }
  }
  return { status: "ok", reason: "", isDuplicate: false, emailKey, nameKey, linkedinKey };
}

export function nameCompanyKey(
  firstName?: string | null,
  lastName?: string | null,
  company?: string | null,
): string | null {
  const norm = (s?: string | null) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const f = norm(firstName);
  const l = norm(lastName);
  const c = norm(company).replace(/[.,]/g, "").replace(/\b(inc|llc|ltd|corp|co|company)\b/g, "").trim();
  if (!f || !l || !c) return null; // never match on name alone
  return `${f}|${l}|${c}`;
}

/**
 * Where an import lands.
 *
 * `contacts` is the CRM proper. `prospects` is the People/CRM backlog that the
 * enrichment sweeper actually reads — importing there is what makes an old
 * list cleanable, because the sweeper never looks at `contacts`. Rows arrive
 * with no email (or an unverified one), get an address found and verified, and
 * `promoteVerifiedProspect` moves the ones that come back `valid` into the CRM.
 */
const DESTINATION = z.enum(["contacts", "prospects"]).default("contacts");
export type ImportDestination = z.infer<typeof DESTINATION>;

/**
 * Rows already in the DESTINATION table, for duplicate detection.
 *
 * Shared by validateRows and commit deliberately. The preview and the import
 * must dedupe against the same population, or the preview promises one thing
 * and the import does another — the exact failure this file's header records
 * from the last time those two drifted apart.
 */
async function existingRowsForDestination(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  wsId: number,
  destination: ImportDestination,
): Promise<Array<{ email: string | null; firstName: string | null; lastName: string | null; companyName: string | null; linkedinUrl: string | null }>> {
  if (destination === "prospects") {
    return db
      .select({
        email: prospects.email,
        firstName: prospects.firstName,
        lastName: prospects.lastName,
        companyName: prospects.company,
        linkedinUrl: prospects.linkedinUrl,
      })
      .from(prospects)
      .where(eq(prospects.workspaceId, wsId));
  }
  return db
    .select({
      email: contacts.email,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      companyName: contacts.companyName,
      linkedinUrl: contacts.linkedinUrl,
    })
    .from(contacts)
    .where(eq(contacts.workspaceId, wsId));
}

/** LinkedIn profiles already in the destination, normalized ("in/jane-doe"). */
function linkedinKeysOf(rows: Array<{ linkedinUrl: string | null }>): Set<string> {
  const out = new Set<string>();
  for (const r of rows) {
    const k = r.linkedinUrl ? normalizeLinkedinUrl(r.linkedinUrl) : null;
    if (k) out.add(k);
  }
  return out;
}

/* ─── Wizard-fidelity helpers (pure, exported for tests) ─────────────────── */

/**
 * Per-column profile from the ONE parse: how many rows carry a value, and up
 * to two distinct sample values. The mapping step renders these so the user
 * maps columns by what is IN them, not by guessing from a header — the
 * substring-mismap incident (8c967cc) started with a header that read like
 * one thing and held another. Server-side on purpose: a client-side profile
 * would be a second parser, and two parsers is how previews drift from
 * imports.
 */
export function buildColumnStats(
  headers: string[],
  rows: Array<Record<string, string>>,
): Array<{ header: string; filled: number; samples: string[] }> {
  return headers.map((header) => {
    let filled = 0;
    const samples: string[] = [];
    // Dedupe on the RAW value, not the clipped one — clipping before comparing
    // let two identical long values both through.
    const seen = new Set<string>();
    for (const row of rows) {
      const v = (row[header] ?? "").trim();
      if (!v) continue;
      filled++;
      if (samples.length < 2 && !seen.has(v)) {
        seen.add(v);
        samples.push(v.length > 60 ? `${v.slice(0, 57)}…` : v);
      }
    }
    return { header, filled, samples };
  });
}

/**
 * Error rows grouped by reason, counted over ALL of them. The client received
 * only the first 200 rows until 2026-11-06 (R52); it gets every one now, for
 * the report, but the summary is still what reads at a glance.
 */
export function summarizeErrorReasons(
  errorRows: Array<{ rowIndex: number; reason: string }>,
): Array<{ reason: string; count: number }> {
  const counts = new Map<string, number>();
  for (const r of errorRows) counts.set(r.reason, (counts.get(r.reason) ?? 0) + 1);
  return Array.from(counts.entries())
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
}

/* ─── The one pipeline's input (audit 2026-10-20, F32, R86) ─────────────── */

/** A file as the importer reads it: through its preset when it has one. */
type ImportRead = {
  headers: string[];
  rows: Record<string, string>[];
  /** Per row, what a preset knows that no column holds; null without a preset. */
  extras: PresetExtra[] | null;
  preset: ImportPreset | null;
  presetMapping: Record<string, string> | null;
  presetRequired: string[];
  filename: string | null;
  fileToken: string | null;
  lastErrorRows: Array<{ rowIndex: number; reason: string }> | null;
  /** The file as uploaded, for the error report's own columns. */
  original: { headers: string[]; rows: Record<string, string>[] };
};

function readThroughPreset(text: string, preset: ImportPreset | null) {
  const parsed = parseCSVText(text);
  if (!preset) return { headers: parsed.headers, rows: parsed.rows, extras: null, presetMapping: null, presetRequired: [] as string[], original: parsed };
  const p = applyPreset(preset, parsed.headers, parsed.rows);
  return { headers: p.headers, rows: p.rows, extras: p.extras, presetMapping: p.mapping, presetRequired: p.requiredFields, original: parsed };
}

/**
 * The stored upload by its token. `csvText` is still read when a caller sends
 * it with no token (anything written before the token existed), with no preset.
 */
async function readImport(ws: number, userId: number, input: { fileToken?: string; csvText?: string }): Promise<ImportRead> {
  if (input.fileToken) {
    const f = await loadImportFile(ws, userId, input.fileToken);
    return { ...readThroughPreset(f.content, f.preset), preset: f.preset, filename: f.filename, fileToken: f.token, lastErrorRows: f.lastErrorRows };
  }
  if (input.csvText != null) return { ...readThroughPreset(input.csvText, null), preset: null, filename: null, fileToken: null, lastErrorRows: null };
  throw new TRPCError({ code: "BAD_REQUEST", message: "Upload the file first." });
}

/** What the mapping step shows about a file. */
function describeFile(r: Pick<ImportRead, "headers" | "rows" | "preset" | "presetMapping">) {
  return {
    headers: r.headers,
    previewRows: r.rows.slice(0, 5),
    totalRows: r.rows.length,
    systemFields: SYSTEM_FIELDS,
    /** Fill counts + samples per column, for the mapping step's context. */
    columnStats: buildColumnStats(r.headers, r.rows),
    /** The preset reading the file ("leadrocks"), or null. */
    preset: r.preset,
    /** The preset's own mapping, each column to its field; null without one. */
    presetMapping: r.presetMapping,
  };
}

/** Destination's required fields plus the preset's (LeadRocks needs a profile URL). */
function requiredFieldsOf(destination: ImportDestination, r: Pick<ImportRead, "presetRequired">): string[] {
  return Array.from(new Set([...requiredFieldKeysFor(destination), ...r.presetRequired]));
}

/** The full error report: the file's own columns, then the row number and why (F32). */
export function errorReportCsv(headers: string[], rows: Array<{ rowIndex: number; reason: string; data: Record<string, unknown> | null }>): string {
  const lines = [[...headers, "Row", "Reason"].map((h) => csvCell(h)).join(",")];
  for (const r of rows) {
    lines.push([...headers.map((h) => csvCell(r.data?.[h] ?? "")), csvCell(r.rowIndex), csvCell(r.reason)].join(","));
  }
  return lines.join("\n");
}

export const importsRouter = router({
  /**
   * Step 1: read the file once, keep it on the server under a token (R86),
   * and return its columns. A LeadRocks export is read through the LeadRocks
   * preset unless `preset: "none"` (F32).
   */
  parseCSV: workspaceProcedure
    .input(
      z.object({
        csvText: z.string().max(50 * 1024 * 1024), // 50 MB max
        filename: z.string().max(255),
        preset: z.enum(["leadrocks", "none"]).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { headers, rows } = parseCSVText(input.csvText);
      if (headers.length === 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "CSV file appears to be empty." });
      }
      if (rows.length > 50000) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `CSV contains ${rows.length.toLocaleString()} rows. Maximum is 50,000.`,
        });
      }
      const detectedPreset = detectPreset(headers);
      const preset: ImportPreset | null = input.preset === "none" ? null : (input.preset ?? detectedPreset);
      if (preset && preset !== detectedPreset) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This file is not a LeadRocks export: it has no 'Linked Url', 'Company Website' and 'Work Email #1' columns." });
      }
      const fileToken = await saveImportFile({
        workspaceId: ctx.workspace.id, userId: ctx.user.id, filename: input.filename, content: input.csvText, rowCount: rows.length, preset,
      });
      const r = readThroughPreset(input.csvText, preset);
      return { fileToken, detectedPreset, ...describeFile({ ...r, preset }) };
    }),

  /** Read the stored upload with or without its preset (F32); nothing is uploaded again. */
  setPreset: workspaceProcedure
    .input(z.object({ fileToken: z.string().uuid(), preset: z.enum(["leadrocks"]).nullable() }))
    .mutation(async ({ ctx, input }) => {
      const f = await loadImportFile(ctx.workspace.id, ctx.user.id, input.fileToken);
      const detectedPreset = detectPreset(parseCSVText(f.content).headers);
      if (input.preset && input.preset !== detectedPreset) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This file is not a LeadRocks export." });
      }
      await setImportFilePreset(ctx.workspace.id, ctx.user.id, f.token, input.preset);
      const r = readThroughPreset(f.content, input.preset);
      return { fileToken: f.token, detectedPreset, ...describeFile({ ...r, preset: input.preset }) };
    }),

  /** Step 2: Validate rows with field mapping, return validation report */
  validateRows: workspaceProcedure
    .input(
      z.object({
        /** The token parseCSV returned: the stored file is read, not sent again (R86). */
        fileToken: z.string().uuid().optional(),
        /** Only for a caller with no token. */
        csvText: z.string().optional(),
        filename: z.string().max(255),
        /** { "CSV Column Name": "systemFieldKey" | null } */
        fieldMapping: z.record(z.string(), z.string().nullable()),
        /** Opt-in name+company matching for rows with no email. Default OFF. */
        matchOnNameCompany: z.boolean().default(false),
        /** MUST match commit, or the preview dedupes against the wrong table. */
        destination: DESTINATION,
        /**
         * MUST match what commit is called with. The preview used to compute its
         * counts as though duplicates were always skipped, so with the toggle off
         * it reported rows as duplicates that the import then created.
         */
        skipDuplicates: z.boolean().default(true),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const read = await readImport(ctx.workspace.id, ctx.user.id, input);
      const { rows } = read;
      const wsId = ctx.workspace.id;

      const mapping = input.fieldMapping as Record<string, string | null>;
      assertNoDuplicateMappings(mapping);
      assertRequiredFieldsMapped(mapping, input.destination);
      const requiredFields = requiredFieldsOf(input.destination, read);

      // Fetch existing contacts for duplicate detection. Name+company is pulled
      // too so the opt-in matcher has something to compare against.
      const existingContacts = await existingRowsForDestination(db, wsId, input.destination);
      const existingEmails = new Set(
        existingContacts.map((c: { email: string | null }) => c.email?.toLowerCase() ?? "").filter((e: string) => e.length > 0),
      );
      const existingLinkedin = linkedinKeysOf(existingContacts);
      const seenLinkedin = new Set<string>();
      const existingNameKeys = new Set<string>();
      if (input.matchOnNameCompany) {
        for (const c of existingContacts) {
          const k = nameCompanyKey(c.firstName, c.lastName, c.companyName);
          if (k) existingNameKeys.add(k);
        }
      }

      // WHO a duplicate row matched — a count alone can't be sanity-checked.
      // ("Duplicates found: 37" says nothing about whether matching is right;
      // "Row 12 ↔ Jane Doe, by email" can be eyeballed.) First 10 only.
      const existingByEmail = new Map<string, string>();
      const existingByNameKey = new Map<string, string>();
      for (const c of existingContacts) {
        const nm = [c.firstName, c.lastName].filter(Boolean).join(" ").trim() || (c.email ?? "");
        const e = c.email?.toLowerCase();
        if (e && !existingByEmail.has(e)) existingByEmail.set(e, nm);
        const k = nameCompanyKey(c.firstName, c.lastName, c.companyName);
        if (k && !existingByNameKey.has(k)) existingByNameKey.set(k, nm);
      }
      const duplicateSamples: Array<{
        rowIndex: number; name: string; email: string | null;
        matchedBy: "email" | "name + company" | "LinkedIn profile" | "earlier row in this file";
        existingName: string | null;
      }> = [];

      // Validate each row. validRows is what the import will create — with
      // skipDuplicates off that INCLUDES the duplicates, which are also in
      // duplicateRows. newRows counts the rest, so new + duplicates + errors
      // is the file (audit 2026-10-20, R52: the page added the included
      // duplicates to validCount a second time).
      const validRows: number[] = [];
      let newRows = 0;
      const duplicateRows: number[] = [];
      const errorRows: Array<{ rowIndex: number; reason: string }> = [];
      const seenEmails = new Set<string>();
      const seenNameKeys = new Set<string>();
      /** Rows that come in with no email: these cannot be deduped by email at all. */
      let noEmailRows = 0;
      /** Of those, how many also produced no name+company key to fall back on. */
      let unmatchableRows = 0;

      // Workspace company-spelling convergence, one snapshot per run. Applied
      // in BOTH procedures so the preview's dedupe keys match the commit's.
      const canonicalCompany = await buildCompanyCanonicalizer(ctx.workspace.id);
      rows.forEach((row, idx) => {
        const mapped = mapRowToContact(row, input.fieldMapping as Record<string, string | null>);
        if (mapped.company) mapped.company = canonicalCompany(mapped.company, mapped.website ?? null);
        const rowIndex = idx + 1;
        // ONE classifier, shared with commit — see classifyImportRow for the
        // three ways these two used to disagree.
        const verdict = classifyImportRow(mapped, {
          existingEmails,
          seenEmails,
          existingNameKeys,
          seenNameKeys,
          existingLinkedin,
          seenLinkedin,
          matchOnNameCompany: input.matchOnNameCompany,
          skipDuplicates: input.skipDuplicates,
          requiredFields,
        });

        if (verdict.status === "error") {
          errorRows.push({ rowIndex, reason: verdict.reason });
          return;
        }
        // Of the rows that come in. A refused one was counted too, and the
        // page said it "will import" and had no company (2027-01-01).
        if (!mapped.email) {
          noEmailRows++;
          if (!verdict.nameKey && !verdict.linkedinKey) unmatchableRows++;
        }
        if (verdict.isDuplicate) {
          duplicateRows.push(rowIndex);
          if (duplicateSamples.length < 10) {
            const rowName = [mapped.firstName, mapped.lastName].filter(Boolean).join(" ").trim() || mapped.email || `Row ${rowIndex}`;
            const e = verdict.emailKey;
            const li = verdict.linkedinKey;
            const matchedBy = e && existingEmails.has(e) ? "email" as const
              : e && seenEmails.has(e) ? "earlier row in this file" as const
              : li && existingLinkedin.has(li) ? "LinkedIn profile" as const
              : verdict.nameKey && existingNameKeys.has(verdict.nameKey) ? "name + company" as const
              : "earlier row in this file" as const;
            const existingName = e && existingByEmail.get(e)
              ? existingByEmail.get(e)!
              : (verdict.nameKey && existingByNameKey.get(verdict.nameKey)) || null;
            duplicateSamples.push({ rowIndex, name: rowName, email: mapped.email || null, matchedBy, existingName });
          }
        }
        if (verdict.status === "duplicate") return;

        // Record this row's identity so later rows in the same file dedupe
        // against it, exactly as commit does.
        if (verdict.emailKey) seenEmails.add(verdict.emailKey);
        else if (verdict.nameKey && input.matchOnNameCompany) seenNameKeys.add(verdict.nameKey);
        if (verdict.linkedinKey) seenLinkedin.add(verdict.linkedinKey);
        validRows.push(rowIndex);
        if (!verdict.isDuplicate) newRows++;
      });

      // Kept with the upload, so "Download error report" gives every row with
      // its own columns, from the server's one parse (F32).
      if (read.fileToken) await saveImportFileErrors(wsId, ctx.user.id, read.fileToken, errorRows);

      return {
        totalRows: rows.length,
        /** Rows the import will create: new ones, plus duplicates when they are not skipped. */
        validCount: validRows.length,
        importCount: validRows.length,
        /** Rows that match nothing already there. newCount + duplicateCount + errorCount = totalRows. */
        newCount: newRows,
        duplicateCount: duplicateRows.length,
        errorCount: errorRows.length,
        // Every error row, not the first 200: "Download error report" is the
        // full list (R52). {rowIndex, reason} with clipped values, so even a
        // 50,000-row file that fails throughout stays a few MB.
        errorRows,
        canImport: validRows.length > 0,
        /** Echoed back so the summary can state which rule produced these counts. */
        skipDuplicates: input.skipDuplicates,
        /**
         * Rows with no email. Surfaced so the summary can never imply that
         * duplicate detection ran on rows it structurally cannot see.
         */
        noEmailCount: noEmailRows,
        /** No email AND no name+company — undedupable however the flags are set. */
        unmatchableCount: unmatchableRows,
        matchOnNameCompany: input.matchOnNameCompany,
        /** First 10 duplicate matches with WHO they matched — eyeballable. */
        duplicateSamples,
        /** Reasons over ALL error rows (the row list below caps at 200). */
        errorReasonSummary: summarizeErrorReasons(errorRows),
        fileToken: read.fileToken,
        preset: read.preset,
      };
    }),

  /** Step 3: Commit import — create contacts from valid rows */
  commit: workspaceProcedure
    .input(
      z.object({
        /** The token parseCSV returned (R86); the stored file is consumed. */
        fileToken: z.string().uuid().optional(),
        /** Only for a caller with no token. */
        csvText: z.string().optional(),
        filename: z.string().max(255),
        fieldMapping: z.record(z.string(), z.string().nullable()),
        /** Skip duplicates (true) or abort on first duplicate (false) */
        skipDuplicates: z.boolean().default(true),
        /**
         * Opt-in name+company matching for rows with no email. MUST default to
         * false and MUST match validateRows, or the preview would promise one
         * thing and the import do another.
         */
        matchOnNameCompany: z.boolean().default(false),
        /** Where the rows land. See DESTINATION. */
        destination: DESTINATION,
        /**
         * `sequenceId` and `segmentId` used to be accepted here, stored on the
         * import record, and acted on by NOTHING — no enrolment, no segment
         * membership. The UI never sent them, so nobody was misled, but an input
         * an importer silently ignores is the next silent failure waiting for a
         * caller. Removed rather than implemented: enrolling a freshly imported
         * list into a sequence is a send decision, not an import detail.
         */
        postImportActions: z
          .object({
            tag: z.string().optional(),
            ownerUserId: z.number().optional(),
          })
          .optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const wsId = ctx.workspace.id;
      const userId = ctx.user.id;
      const read = await readImport(wsId, userId, input);
      const { rows } = read;

      // BEFORE the import record is created: a rejected import must leave no
      // half-written history row claiming it ran.
      const mapping = input.fieldMapping as Record<string, string | null>;
      assertNoDuplicateMappings(mapping);
      assertRequiredFieldsMapped(mapping, input.destination);
      const requiredFields = requiredFieldsOf(input.destination, read);
      // Every imported row is filed under this owner: they must work here now
      // (audit 2026-10-20, R55), not be another workspace's user or a leaver.
      await assertOwnerInWorkspace(wsId, input.postImportActions?.ownerUserId);

      // Create import record
      const [importRecord] = await db
        .insert(contactImports)
        .values({
          workspaceId: wsId,
          filename: input.filename,
          status: "importing",
          totalRows: rows.length,
          fieldMapping: input.fieldMapping,
          postImportActions: input.postImportActions ?? null,
          ownerId: userId,
          // Where it went and what read it, for history and Undo (F32).
          destination: input.destination,
          preset: read.preset,
        })
        .$returningId();
      const importId = importRecord.id;

      // Fetch existing contacts (name+company too, for the opt-in matcher)
      const existingContacts = await existingRowsForDestination(db, wsId, input.destination);
      const existingEmails = new Set(
        existingContacts.map((c: { email: string | null }) => c.email?.toLowerCase() ?? "").filter((e: string) => e.length > 0),
      );
      const existingLinkedin = linkedinKeysOf(existingContacts);
      const seenLinkedin = new Set<string>();
      /** Companies this import creates, recorded for Undo (F32). */
      const createdAccountIds: number[] = [];
      const existingNameKeys = new Set<string>();
      if (input.matchOnNameCompany) {
        for (const c of existingContacts) {
          const k = nameCompanyKey(c.firstName, c.lastName, c.companyName);
          if (k) existingNameKeys.add(k);
        }
      }

      let importedRows = 0;
      let skippedRows = 0;
      let errorRows = 0;
      let noEmailRows = 0;
      const seenEmails = new Set<string>();
      const seenNameKeys = new Set<string>();

      // ── Phase 1: validate + dedup entirely in memory (no DB I/O) ──
      // Previously this loop did ~2 sequential awaited inserts PER ROW
      // (contact + import-row) → ~20k round-trips for a 10k file, minutes
      // long inside one tRPC request → timeout / partial import. Now we
      // classify in memory then bulk-insert in chunks.
      type Pending = {
        rowIndex: number;
        row: Record<string, string>;
        mapped: ReturnType<typeof mapRowToContact>;
      };
      const toInsert: Pending[] = [];
      const importRowValues: Array<Record<string, unknown>> = [];

      // Same convergence snapshot the preview used — the preview describes
      // the import, spelling included.
      const canonicalCompany = await buildCompanyCanonicalizer(ctx.workspace.id);
      for (let idx = 0; idx < rows.length; idx++) {
        const row = rows[idx];
        const rowIndex = idx + 1;
        const mapped = mapRowToContact(row, input.fieldMapping as Record<string, string | null>);
        if (mapped.company) mapped.company = canonicalCompany(mapped.company, mapped.website ?? null);

        // ONE classifier, shared with validateRows. It applies the required-field,
        // email AND phone checks in the same order for both, so the preview's
        // counts describe this loop rather than approximating it.
        const verdict = classifyImportRow(mapped, {
          existingEmails,
          seenEmails,
          existingNameKeys,
          seenNameKeys,
          existingLinkedin,
          seenLinkedin,
          matchOnNameCompany: input.matchOnNameCompany,
          skipDuplicates: input.skipDuplicates,
          requiredFields,
        });

        if (!mapped.email && verdict.status !== "error") noEmailRows++;

        if (verdict.status === "error") {
          importRowValues.push({ importId, rowIndex, rowData: row, mappedData: mapped, status: "error", errorReason: verdict.reason });
          errorRows++;
          continue;
        }
        if (verdict.status === "duplicate") {
          importRowValues.push({ importId, rowIndex, rowData: row, mappedData: mapped, status: "duplicate", errorReason: verdict.reason });
          skippedRows++;
          continue;
        }
        // Record this row's identity so later rows in the same file dedupe
        // against it. Both sets are updated for the same reason the preview does.
        if (verdict.emailKey) {
          seenEmails.add(verdict.emailKey);
          existingEmails.add(verdict.emailKey);
        } else if (verdict.nameKey && input.matchOnNameCompany) {
          seenNameKeys.add(verdict.nameKey);
          existingNameKeys.add(verdict.nameKey);
        }
        if (verdict.linkedinKey) seenLinkedin.add(verdict.linkedinKey);
        toInsert.push({ rowIndex, row, mapped });
      }

      // ── Phase 1b: resolve companies to real Account rows ──
      //
      // The importer lets users map Company / Website / Industry / State /
      // Country, and every one of those was being stuffed into the
      // `customFields` JSON blob — which NOTHING in the app reads. So a
      // 5,000-row import with those columns mapped reported success and the
      // data was never visible again: not in the Contacts table, not on
      // ContactDetail, not searchable, not filterable.
      //
      // `contacts` has had real companyName / companyDomain / accountId
      // columns since migration 0098, and `accounts` has industry and region.
      // Resolve each distinct company ONCE here (not per row — a 10k file
      // would otherwise mean 10k lookups) and link the contacts to it.
      const normDomain = (raw?: string | null): string | null => {
        const s = (raw ?? "").trim();
        if (!s) return null;
        return s.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/.*$/, "").toLowerCase() || null;
      };
      const companyKey = (p: Pending): string | null => {
        const domain = normDomain(p.mapped.website);
        const name = p.mapped.company?.trim();
        return domain || (name ? `name:${name.toLowerCase()}` : null);
      };

      const accountIdByKey = new Map<string, number>();
      const distinct = new Map<string, Pending>();
      for (const p of toInsert) {
        const key = companyKey(p);
        if (key && !distinct.has(key)) distinct.set(key, p);
      }

      // Resolved with a fixed number of queries regardless of file size: two
      // batched lookups plus one bulk insert. Doing it per-company would
      // reintroduce exactly the per-row round-trip problem Phase 1 was
      // restructured to avoid (see the comment above about 10k-row files
      // timing out inside a single tRPC request).
      try {
        const wantedDomains = [...distinct.values()]
          .map((p) => normDomain(p.mapped.website))
          .filter((d): d is string => !!d);
        const wantedNames = [...distinct.values()]
          .map((p) => p.mapped.company?.trim()?.slice(0, 200))
          .filter((n): n is string => !!n);

        const existingByDomain = new Map<string, number>();
        const existingByName = new Map<string, number>();
        if (wantedDomains.length > 0) {
          const rows = await db.select({ id: accounts.id, domain: accounts.domain })
            .from(accounts)
            .where(and(attachableAccount(wsId), inArray(accounts.domain, wantedDomains)));
          for (const r of rows) if (r.domain) existingByDomain.set(r.domain.toLowerCase(), r.id);
        }
        if (wantedNames.length > 0) {
          const rows = await db.select({ id: accounts.id, name: accounts.name })
            .from(accounts)
            .where(and(attachableAccount(wsId), inArray(accounts.name, wantedNames)));
          for (const r of rows) existingByName.set(r.name.toLowerCase(), r.id);
        }

        // Domain first: it is the reliable company identity. Two "Acme" rows
        // are usually different companies; one domain is one company.
        const toCreate: Array<{ key: string; values: Record<string, unknown> }> = [];
        for (const [key, sample] of distinct) {
          const domain = normDomain(sample.mapped.website);
          const name = sample.mapped.company?.trim() || domain || "Unknown Company";
          const hit = (domain && existingByDomain.get(domain))
            || existingByName.get(name.toLowerCase());
          if (hit) { accountIdByKey.set(key, hit); continue; }
          // Region carries whatever geography the CSV had — state and country
          // are the two fields `contacts` has no column for.
          const region = [sample.mapped.state?.trim(), sample.mapped.country?.trim()]
            .filter(Boolean).join(", ").slice(0, 80) || null;
          const companyIndustry = sample.mapped.industry?.trim()?.slice(0, 80) || null;
          const routed = await routeNewCompany(db, wsId, { name, industry: companyIndustry, region });
          toCreate.push({
            key,
            values: {
              workspaceId: wsId,
              name: name.slice(0, 200),
              domain: domain ? domain.slice(0, 200) : null,
              // Identity-index columns (roadmap P1.4): without these the
              // matcher and the duplicate report can never see this row.
              ...normalizedAccountFields(name, domain),
              industry: companyIndustry,
              region,
              // A territory rule's rep, then whoever is importing; an owner
              // picked on the import itself beats both.
              ...routed,
              ownerUserId: input.postImportActions?.ownerUserId ?? routed.ownerUserId ?? userId,
            },
          });
        }

        // Bulk-insert the new accounts, then read their ids back with one
        // more batched lookup. Deriving ids by offset from MySQL's single
        // returned insertId would be faster but relies on auto-increment
        // values being contiguous, which isn't guaranteed across every
        // innodb_autoinc_lock_mode / replication setup — a wrong guess would
        // silently attach contacts to the WRONG company.
        const ACC_CHUNK = 200;
        for (let i = 0; i < toCreate.length; i += ACC_CHUNK) {
          await db.insert(accounts).values(toCreate.slice(i, i + ACC_CHUNK).map((c) => c.values) as never);
        }
        if (toCreate.length > 0) {
          const newDomains = toCreate.map((c) => c.values.domain).filter((d): d is string => !!d);
          const newNames = toCreate.map((c) => c.values.name).filter((n): n is string => !!n);
          if (newDomains.length > 0) {
            const rows = await db.select({ id: accounts.id, domain: accounts.domain }).from(accounts)
              .where(and(attachableAccount(wsId), inArray(accounts.domain, newDomains)));
            for (const r of rows) if (r.domain) existingByDomain.set(r.domain.toLowerCase(), r.id);
          }
          if (newNames.length > 0) {
            const rows = await db.select({ id: accounts.id, name: accounts.name }).from(accounts)
              .where(and(attachableAccount(wsId), inArray(accounts.name, newNames)));
            for (const r of rows) existingByName.set(r.name.toLowerCase(), r.id);
          }
          for (const c of toCreate) {
            const domain = c.values.domain as string | null;
            const name = c.values.name as string;
            const id = (domain && existingByDomain.get(domain)) || existingByName.get(name.toLowerCase());
            if (id) {
              accountIdByKey.set(c.key, id);
              if (!createdAccountIds.includes(id)) createdAccountIds.push(id);
            }
          }
        }
      } catch (e) {
        // Company linking must never sink the import — contacts still land,
        // just unlinked. `.cause` carries the real DB reason; `.message` is
        // only the SQL text.
        console.error("[imports] account resolution failed:", (e as Error)?.cause ?? e);
      }

      // ── Phase 2: chunked batch insert of contacts, then import-rows ──
      const CHUNK = 500;
      const buildContactValues = (p: Pending) => {
        const key = companyKey(p);
        return {
          workspaceId: wsId,
          firstName: p.mapped.firstName?.trim() ?? "",
          lastName: p.mapped.lastName?.trim() ?? "",
          email: p.mapped.email?.trim() || null,
          phone: p.mapped.phone?.trim() || null,
          title: p.mapped.title?.trim() || null,
          linkedinUrl: p.mapped.linkedinUrl?.trim() || null,
          city: p.mapped.city?.trim() || null,
          seniority: p.mapped.seniority?.trim() || null,
          // Real columns now, not a JSON blob nobody reads. Clamped because
          // MySQL strict mode REJECTS an over-long value rather than
          // truncating, and a rejection kills the whole 500-row chunk.
          companyName: p.mapped.company?.trim()?.slice(0, 200) || null,
          companyDomain: normDomain(p.mapped.website)?.slice(0, 200) ?? null,
          accountId: key ? accountIdByKey.get(key) ?? null : null,
          ownerUserId: input.postImportActions?.ownerUserId ?? userId,
          // customFields keeps import provenance only. The business fields
          // that used to be buried here now live in real columns above.
          customFields: {
            importTag: input.postImportActions?.tag ?? null,
            importSource: "csv_import",
            importId,
          },
        };
      };

      const toProspects = input.destination === "prospects";

      /**
       * The same mapped row, shaped for the prospects backlog.
       *
       * Clamped to the column widths for the reason buildContactValues records:
       * MySQL strict mode REJECTS an over-long value rather than truncating,
       * and one rejection kills the whole 500-row chunk.
       *
       * `enrichmentData` is deliberately left unset — the sweeper treats
       * `enrichmentData IS NULL` as "not attempted yet", so writing anything
       * here would make every imported row look already-worked and it would
       * never be cleaned.
       */
      const buildProspectValues = (p: Pending) => ({
        workspaceId: wsId,
        firstName: (p.mapped.firstName?.trim() ?? "").slice(0, 80),
        lastName: (p.mapped.lastName?.trim() ?? "").slice(0, 80),
        email: p.mapped.email?.trim()?.slice(0, 320) || null,
        phone: p.mapped.phone?.trim()?.slice(0, 40) || null,
        title: p.mapped.title?.trim()?.slice(0, 120) || null,
        linkedinUrl: p.mapped.linkedinUrl?.trim() || null,
        city: p.mapped.city?.trim()?.slice(0, 80) || null,
        // People rows have these columns, unlike contacts; the import mapped
        // them and then dropped them (audit 2026-10-20, R54).
        state: p.mapped.state?.trim()?.slice(0, 80) || null,
        country: p.mapped.country?.trim()?.slice(0, 80) || null,
        industry: p.mapped.industry?.trim()?.slice(0, 80) || null,
        seniority: p.mapped.seniority?.trim()?.slice(0, 64) || null,
        company: p.mapped.company?.trim()?.slice(0, 200) || null,
        companyDomain: normDomain(p.mapped.website)?.slice(0, 200) ?? null,
        ...presetProvenance(p),
      });

      /**
       * A preset's word on the address it picked (LeadRocks' verdict), kept in
       * the field ledger, not as the email status: the address arrives
       * unverified, and Velocity's own check decides it before anything can
       * promote or send to it (F32; outbound safety, 2026-11-07).
       */
      function presetProvenance(p: Pending): { fieldProvenance?: Record<string, unknown> } {
        const extra = read.extras?.[p.rowIndex - 1];
        if (!read.preset || !extra || !p.mapped.email?.trim()) return {};
        return {
          fieldProvenance: {
            email: { source: read.preset, verification: extra.emailRawStatus ?? null, slot: extra.emailSource ?? null, at: new Date().toISOString() },
          },
        };
      }

      // NO record_created fire anywhere in this importer, deliberately: a
      // 5,000-row CSV must not fire 5,000 rules and POST 5,000 webhooks. The
      // account chunk insert above is out for the same reason. See the
      // do-not-fire list in services/workflowEngine.ts.
      for (let i = 0; i < toInsert.length; i += CHUNK) {
        const chunk = toInsert.slice(i, i + CHUNK);
        try {
          const ids = toProspects
            ? await db.insert(prospects).values(chunk.map(buildProspectValues) as never).$returningId()
            : await db.insert(contacts).values(chunk.map(buildContactValues) as never).$returningId(); // ordered ids
          for (let j = 0; j < chunk.length; j++) {
            const newId = (ids as Array<{ id: number }>)[j]?.id;
            importRowValues.push({
              importId,
              rowIndex: chunk[j].rowIndex,
              rowData: chunk[j].row,
              mappedData: chunk[j].mapped,
              status: "imported",
              // Exactly one of the two, so the audit row says what it made.
              contactId: toProspects ? null : newId,
              prospectId: toProspects ? newId : null,
            });
            importedRows++;
          }
        } catch {
          // Chunk failed — fall back to per-row so one bad row doesn't
          // lose the other 499. Preserves prior error-capture behavior.
          for (const p of chunk) {
            try {
              const [c] = toProspects
                ? await db.insert(prospects).values(buildProspectValues(p) as never).$returningId()
                : await db.insert(contacts).values(buildContactValues(p) as never).$returningId();
              importRowValues.push({
                importId, rowIndex: p.rowIndex, rowData: p.row, mappedData: p.mapped, status: "imported",
                contactId: toProspects ? null : c.id,
                prospectId: toProspects ? c.id : null,
              });
              importedRows++;
            } catch (e) {
              // The row's own reason when the database gave one (R54): every
              // refusal read "Database insert failed", whatever it was.
              const why = describeWriteError(e);
              importRowValues.push({ importId, rowIndex: p.rowIndex, rowData: p.row, mappedData: p.mapped, status: "error", errorReason: why ? `Not saved: ${why}` : "Database insert failed" });
              errorRows++;
            }
          }
        }
      }

      // Bulk-insert all import-row audit records (chunked).
      for (let i = 0; i < importRowValues.length; i += CHUNK) {
        const slice = importRowValues.slice(i, i + CHUNK);
        try {
          await db.insert(contactImportRows).values(slice as never);
        } catch {
          for (const v of slice) {
            try { await db.insert(contactImportRows).values(v as never); } catch { /* audit row best-effort */ }
          }
        }
      }

      // Update import record
      await db
        .update(contactImports)
        .set({
          status: "completed",
          importedRows,
          skippedRows,
          errorRows,
          completedAt: new Date(),
          createdAccountIds: createdAccountIds as never,
        })
        .where(eq(contactImports.id, importId));
      // The upload is consumed: a second commit of the same token is refused.
      if (read.fileToken) await deleteImportFile(wsId, userId, read.fileToken);

      /**
       * People-as-master (owner directive 2026-08-21: "when a user imports
       * contacts, they should all go to the People tab").
       *
       * The prospects destination IS People (the tab lists `prospects`), so
       * only the contacts destination needs linking — and "fire-and-forget,
       * the daily backfill heals misses" was not a guarantee: a user could
       * finish the wizard, open People, and not find the rows for a day.
       *
       * Now the link pass is AWAITED for normal-size imports and scoped to
       * exactly this batch (afterId = lowest new contact id − 1, so a backlog
       * of older unlinked contacts can't exhaust the page budget first). The
       * per-row tiered matcher is ~10-30ms each, so huge imports would blow
       * the request budget the chunked inserts exist to respect — above the
       * threshold the same scoped pass runs in the background and the result
       * SAYS so instead of implying it finished.
       */
      let peopleLinked = 0, peopleCreated = 0, peopleLinkFailed = 0;
      let peopleLinkMode: "synchronous" | "background" | "none" = "none";
      if (!toProspects && importedRows > 0) {
        const newContactIds = importRowValues
          .map((v) => v.contactId as number | null)
          .filter((id): id is number => typeof id === "number" && id > 0);
        const afterId = newContactIds.length ? Math.min(...newContactIds) - 1 : 0;
        const maxPages = Math.ceil(importedRows / 500) + 1;
        const SYNC_LINK_MAX_ROWS = 1000;
        const { linkUnlinkedContacts } = await import("../services/personLink");
        if (importedRows <= SYNC_LINK_MAX_ROWS) {
          try {
            const s = await linkUnlinkedContacts({ workspaceId: wsId, limit: 500, maxPages, afterId });
            peopleLinked = s.linked;
            peopleCreated = s.created;
            peopleLinkFailed = s.failed + s.skippedNoIdentity;
            peopleLinkMode = "synchronous";
          } catch (e) {
            peopleLinkMode = "background"; // the daily backfill still heals
            console.error("[personLink] post-import contact link failed:", (e as Error).message);
          }
        } else {
          peopleLinkMode = "background";
          void linkUnlinkedContacts({ workspaceId: wsId, limit: 500, maxPages, afterId })
            .then((s) => console.log(`[personLink] post-import contacts (bg): scanned=${s.scanned} linked=${s.linked} created=${s.created}`))
            .catch((e) => console.error("[personLink] post-import contact link failed:", (e as Error).message));
        }
      }

      return {
        importId,
        totalRows: rows.length,
        importedRows,
        skippedRows,
        errorRows,
        /** Imported without an email — duplicate detection could not see these. */
        noEmailCount: noEmailRows,
        matchOnNameCompany: input.matchOnNameCompany,
        /** People-tab visibility for the contacts destination (see above).
         *  "synchronous" = counts are final; "background" = large import,
         *  linking continues and the daily backfill guarantees completion;
         *  "none" = prospects destination (rows ARE People already). */
        peopleLinkMode,
        peopleLinked,
        peopleCreated,
        peopleLinkFailed,
      };
    }),

  /** Throw away a pending upload without importing it; only its owner, in its workspace (R90). */
  discard: workspaceProcedure
    .input(z.object({ fileToken: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const f = await loadImportFile(ctx.workspace.id, ctx.user.id, input.fileToken);
      await deleteImportFile(ctx.workspace.id, ctx.user.id, f.token);
      return { ok: true };
    }),

  /** Get import history for workspace */
  getHistory: workspaceProcedure
    .input(z.object({ limit: z.number().default(50), offset: z.number().default(0) }))
    .query(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const records = await db
        .select()
        .from(contactImports)
        .where(eq(contactImports.workspaceId, ctx.workspace.id))
        .orderBy(desc(contactImports.createdAt))
        .limit(input.limit)
        .offset(input.offset);
      return records;
    }),

  /**
   * One import and a page of the rows it did not import, with why (audit
   * 2026-10-20, U27/F32: a history row showed an error count and opened
   * nothing). The rows came back capped at 500 with no total; now a page at
   * a time, with the total, and errorReport gives every one.
   */
  getImport: workspaceProcedure
    .input(z.object({ importId: z.number(), page: z.number().int().min(1).default(1), perPage: z.number().int().min(10).max(200).default(50) }))
    .query(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [record] = await db
        .select()
        .from(contactImports)
        .where(
          and(
            eq(contactImports.id, input.importId),
            eq(contactImports.workspaceId, ctx.workspace.id),
          ),
        )
        .limit(1);
      if (!record) throw new TRPCError({ code: "NOT_FOUND" });

      const notImported = and(
        eq(contactImportRows.importId, input.importId),
        inArray(contactImportRows.status, ["error", "duplicate"]),
      );
      const [errorRowsList, [{ total }]] = await Promise.all([
        db.select().from(contactImportRows).where(notImported)
          .orderBy(contactImportRows.rowIndex)
          .limit(input.perPage).offset((input.page - 1) * input.perPage),
        db.select({ total: sql<number>`count(*)` }).from(contactImportRows).where(notImported),
      ]);

      return { record, errorRows: errorRowsList, errorTotal: Number(total), page: input.page, perPage: input.perPage };
    }),

  /**
   * The full error report, every row (F32): before the import, the last
   * validation's error rows from the stored upload; after it, every row the
   * import recorded as an error or a duplicate. Each line is the row as the
   * file had it, then its row number and the reason, so the file can be
   * fixed and imported again. Cells are made safe for spreadsheets (G49).
   */
  errorReport: workspaceProcedure
    .input(z.object({ importId: z.number().int().positive().optional(), fileToken: z.string().uuid().optional() }))
    .query(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      if (input.importId) {
        const [record] = await db.select({ id: contactImports.id, filename: contactImports.filename }).from(contactImports)
          .where(and(eq(contactImports.id, input.importId), eq(contactImports.workspaceId, ctx.workspace.id))).limit(1);
        if (!record) throw new TRPCError({ code: "NOT_FOUND" });
        const rowsOut = await db.select({ rowIndex: contactImportRows.rowIndex, rowData: contactImportRows.rowData, errorReason: contactImportRows.errorReason, status: contactImportRows.status })
          .from(contactImportRows)
          .where(and(eq(contactImportRows.importId, record.id), inArray(contactImportRows.status, ["error", "duplicate"])))
          .orderBy(contactImportRows.rowIndex);
        const headers: string[] = [];
        for (const r of rowsOut) for (const k of Object.keys((r.rowData ?? {}) as Record<string, unknown>)) if (!headers.includes(k)) headers.push(k);
        const csv = errorReportCsv(headers, rowsOut.map((r) => ({
          rowIndex: r.rowIndex,
          reason: r.errorReason ?? (r.status === "duplicate" ? "Duplicate" : "Error"),
          data: (r.rowData ?? null) as Record<string, unknown> | null,
        })));
        return { filename: `import-errors-${record.filename}`, csv, count: rowsOut.length };
      }
      if (input.fileToken) {
        const f = await loadImportFile(ctx.workspace.id, ctx.user.id, input.fileToken);
        const parsed = parseCSVText(f.content);
        const errs = f.lastErrorRows ?? [];
        const csv = errorReportCsv(parsed.headers, errs.map((e) => ({ rowIndex: e.rowIndex, reason: e.reason, data: parsed.rows[e.rowIndex - 1] ?? null })));
        return { filename: `import-errors-${f.filename}`, csv, count: errs.length };
      }
      throw new TRPCError({ code: "BAD_REQUEST", message: "Name the import or the upload." });
    }),

  /**
   * "Undo this import" (F32): removes the rows this import created and
   * nothing else, as recorded per import in contact_import_rows. A person or
   * contact since promoted, enrolled in a sequence or queued in a campaign is
   * kept, and said so. For a contacts import, a People row the import's
   * linking made for a removed contact goes with it, and one that existed
   * before is only unlinked. Companies the import created go when nothing
   * else uses them. Every removed row is kept in the audit entry, so it can be
   * restored. The person who ran the import or a manager may undo it, once.
   */
  undo: workspaceProcedure
    .input(z.object({ importId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const ws = ctx.workspace.id;
      const [record] = await db.select().from(contactImports)
        .where(and(eq(contactImports.id, input.importId), eq(contactImports.workspaceId, ws))).limit(1);
      if (!record) throw new TRPCError({ code: "NOT_FOUND" });
      if (record.ownerId !== ctx.user.id) requireMinRole(ctx.member.role, "manager", "Only the person who ran this import or a manager can undo it.");
      if (record.undoneAt) throw new TRPCError({ code: "CONFLICT", message: "This import was already undone." });
      if (record.status !== "completed") throw new TRPCError({ code: "BAD_REQUEST", message: "Only a finished import can be undone." });
      const { undoImport } = await import("../services/importUndo");
      const summary = await undoImport(db, ws, record, ctx.user.id);
      return summary;
    }),
});
