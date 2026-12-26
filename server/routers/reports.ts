/**
 * reports.ts — the /reports builder backend.
 *
 * One `run` proc executes a report spec against a fixed per-object column
 * WHITELIST (never raw field names into SQL): pick an object, choose columns,
 * stack filters, optionally group by a column with count/sum/avg, sort, cap.
 * `exportCsv` renders the same spec as CSV text. `savedReports` CRUD persists
 * specs (config json) per workspace.
 *
 * Objects: deals (opportunities) · leads · prospects · contacts · activities.
 * Owner/actor user-id columns are resolved to names post-query.
 *
 * Since 2026-11-07 (audit 2026-10-20, F45): a date column groups by day, week
 * or month in the workspace's zone (@shared/reportBuckets); every result says
 * how many rows or groups there are in all, with totals over all of them, and
 * pages through them; and a scheduled report records each send's outcome.
 */
import { csvCell } from "@shared/csvCell";
import { TRPCError } from "@trpc/server";
import { and, asc, avg, count, desc, eq, gt, gte, inArray, isNotNull, isNull, like, lt, lte, ne, notInArray, or, sql, sum, type SQL } from "drizzle-orm";
import type { MySqlColumn, SelectedFields } from "drizzle-orm/mysql-core";
import { z } from "zod";
import { activities, contacts, emailLog, leads, opportunities, prospects, savedReports, users } from "../../drizzle/schema";
import { checkPermission, getDb } from "../db";
import { insertIdOf } from "../_core/insertId";
import { stageIndexFor } from "../_core/stageSemantics";
import type { StageIndex } from "@shared/stageSemantics";
import { router } from "../_core/trpc";
import { assertOwnerOrManager, workspaceProcedure } from "../_core/workspace";
import { startOfCalendarDay } from "../services/calendarDeadline";
import { DEAL_LAST_ACTIVITY, dealTouches, onDeal } from "../services/dealLastActivity";
import { getWorkspaceTimezone } from "../services/workspaceTimezone";
import { foldSlots, REPORT_BUCKETS, slotSecondsFor, type ReportBucket } from "@shared/reportBuckets";

/* ─── Object registry (the whitelist) ────────────────────────────────────── */

type ColKind = "text" | "number" | "date" | "user";
/**
 * total: how a totals row reads this number column — a sum (value, duration),
 * an average (a probability, a score, days), or nothing (an id). Default sum.
 * calendar: a date stored as a calendar day (noon UTC, @shared/calendarDate),
 * bucketed by its own day rather than shifted into the workspace's zone.
 * read: what to read in place of the column, where the column alone isn't the
 * answer (a deal's last activity). Every query goes through readOf.
 */
type ColDef = { col: MySqlColumn; read?: SQL; label: string; kind: ColKind; total?: "sum" | "avg" | "none"; calendar?: boolean };
/** Typed as the column it stands for: the select, filter, sort and group all take either. */
const readOf = (c: ColDef): MySqlColumn => (c.read as unknown as MySqlColumn | undefined) ?? c.col;
type ObjectDef = {
  table: typeof opportunities | typeof leads | typeof prospects | typeof contacts | typeof activities | typeof emailLog;
  wsCol: MySqlColumn;
  columns: Record<string, ColDef>;
  defaultColumns: string[];
};

const OBJECTS: Record<string, ObjectDef> = {
  deals: {
    table: opportunities,
    wsCol: opportunities.workspaceId,
    defaultColumns: ["name", "stage", "value", "winProb", "closeDate", "owner"],
    columns: {
      name: { col: opportunities.name, label: "Deal name", kind: "text" },
      stage: { col: opportunities.stage, label: "Stage", kind: "text" },
      value: { col: opportunities.value, label: "Value", kind: "number" },
      winProb: { col: opportunities.winProb, label: "Win probability", kind: "number", total: "avg" },
      closeDate: { col: opportunities.closeDate, label: "Close date", kind: "date", calendar: true },
      daysInStage: { col: opportunities.daysInStage, label: "Days in stage", kind: "number", total: "avg" },
      nextStep: { col: opportunities.nextStep, label: "Next step", kind: "text" },
      winReason: { col: opportunities.winReason, label: "Win reason", kind: "text" },
      lostReason: { col: opportunities.lostReason, label: "Lost reason", kind: "text" },
      // The column moves only on a client's email reply (2026-12-26): calls, meetings and notes count too.
      lastActivityAt: { col: opportunities.lastActivityAt, read: DEAL_LAST_ACTIVITY, label: "Last activity", kind: "date" },
      owner: { col: opportunities.ownerUserId, label: "Owner", kind: "user" },
      createdAt: { col: opportunities.createdAt, label: "Created", kind: "date" },
    },
  },
  leads: {
    table: leads,
    wsCol: leads.workspaceId,
    defaultColumns: ["firstName", "lastName", "company", "status", "score", "owner"],
    columns: {
      firstName: { col: leads.firstName, label: "First name", kind: "text" },
      lastName: { col: leads.lastName, label: "Last name", kind: "text" },
      email: { col: leads.email, label: "Email", kind: "text" },
      phone: { col: leads.phone, label: "Phone", kind: "text" },
      company: { col: leads.company, label: "Company", kind: "text" },
      title: { col: leads.title, label: "Title", kind: "text" },
      source: { col: leads.source, label: "Source", kind: "text" },
      status: { col: leads.status, label: "Status", kind: "text" },
      score: { col: leads.score, label: "Score", kind: "number", total: "avg" },
      grade: { col: leads.grade, label: "Grade", kind: "text" },
      owner: { col: leads.ownerUserId, label: "Owner", kind: "user" },
      createdAt: { col: leads.createdAt, label: "Created", kind: "date" },
    },
  },
  prospects: {
    table: prospects,
    wsCol: prospects.workspaceId,
    defaultColumns: ["firstName", "lastName", "title", "company", "emailStatus", "createdAt"],
    columns: {
      firstName: { col: prospects.firstName, label: "First name", kind: "text" },
      lastName: { col: prospects.lastName, label: "Last name", kind: "text" },
      title: { col: prospects.title, label: "Title", kind: "text" },
      seniority: { col: prospects.seniority, label: "Seniority", kind: "text" },
      email: { col: prospects.email, label: "Email", kind: "text" },
      emailStatus: { col: prospects.emailStatus, label: "Email status", kind: "text" },
      phone: { col: prospects.phone, label: "Phone", kind: "text" },
      company: { col: prospects.company, label: "Company", kind: "text" },
      industry: { col: prospects.industry, label: "Industry", kind: "text" },
      city: { col: prospects.city, label: "City", kind: "text" },
      state: { col: prospects.state, label: "State", kind: "text" },
      country: { col: prospects.country, label: "Country", kind: "text" },
      createdAt: { col: prospects.createdAt, label: "Created", kind: "date" },
    },
  },
  contacts: {
    table: contacts,
    wsCol: contacts.workspaceId,
    defaultColumns: ["firstName", "lastName", "title", "companyName", "email", "owner"],
    columns: {
      firstName: { col: contacts.firstName, label: "First name", kind: "text" },
      lastName: { col: contacts.lastName, label: "Last name", kind: "text" },
      title: { col: contacts.title, label: "Title", kind: "text" },
      email: { col: contacts.email, label: "Email", kind: "text" },
      phone: { col: contacts.phone, label: "Phone", kind: "text" },
      companyName: { col: contacts.companyName, label: "Company", kind: "text" },
      seniority: { col: contacts.seniority, label: "Seniority", kind: "text" },
      city: { col: contacts.city, label: "City", kind: "text" },
      relStrengthLabel: { col: contacts.relStrengthLabel, label: "Relationship", kind: "text" },
      owner: { col: contacts.ownerUserId, label: "Owner", kind: "user" },
      createdAt: { col: contacts.createdAt, label: "Created", kind: "date" },
    },
  },
  activities: {
    table: activities,
    wsCol: activities.workspaceId,
    defaultColumns: ["type", "subject", "relatedType", "actor", "occurredAt"],
    columns: {
      type: { col: activities.type, label: "Type", kind: "text" },
      subject: { col: activities.subject, label: "Subject", kind: "text" },
      relatedType: { col: activities.relatedType, label: "Related to", kind: "text" },
      relatedId: { col: activities.relatedId, label: "Related id", kind: "number", total: "none" },
      callDisposition: { col: activities.callDisposition, label: "Call disposition", kind: "text" },
      callDurationSec: { col: activities.callDurationSec, label: "Call duration (s)", kind: "number" },
      actor: { col: activities.actorUserId, label: "By", kind: "user" },
      occurredAt: { col: activities.occurredAt, label: "Occurred", kind: "date" },
    },
  },
  /**
   * The sitewide send log (email_log, 0163) — every send path writes it:
   * ARE campaign dispatch, sequences, mailbox composes, meeting invites.
   * Without this object, email activity was unreportable and the builder was
   * blind to the autonomous campaigns entirely (owner report 2026-08-26).
   */
  emails: {
    table: emailLog,
    wsCol: emailLog.workspaceId,
    defaultColumns: ["toEmail", "subject", "source", "status", "sentAt"],
    columns: {
      toEmail: { col: emailLog.toEmail, label: "To", kind: "text" },
      fromEmail: { col: emailLog.fromEmail, label: "From", kind: "text" },
      subject: { col: emailLog.subject, label: "Subject", kind: "text" },
      source: { col: emailLog.source, label: "Source", kind: "text" },
      sourceLabel: { col: emailLog.sourceLabel, label: "Source detail", kind: "text" },
      status: { col: emailLog.status, label: "Status", kind: "text" },
      failureReason: { col: emailLog.failureReason, label: "Failure reason", kind: "text" },
      campaignId: { col: emailLog.campaignId, label: "Campaign id", kind: "number", total: "none" },
      user: { col: emailLog.userId, label: "Sent by", kind: "user" },
      sentAt: { col: emailLog.sentAt, label: "Sent", kind: "date" },
    },
  },
};

/* ─── Spec schema ────────────────────────────────────────────────────────── */

const filterSchema = z.object({
  field: z.string().max(64),
  /**
   * `is_won` / `is_lost` / `is_open` are SEMANTIC stage ops: they resolve
   * against the workspace's `crm_pipeline_stages` flags rather than a literal
   * key, so a saved report survives a workspace renaming its closing stage.
   * The literal `eq`/`neq` ops stay, so every report saved before 2026-09-20
   * (and the demo-seeded one) keeps running unchanged.
   */
  op: z.enum(["eq", "neq", "contains", "gt", "gte", "lt", "lte", "is_empty", "not_empty", "is_won", "is_lost", "is_open"]),
  value: z.string().max(500).optional(),
});

const specSchema = z.object({
  object: z.enum(["deals", "leads", "prospects", "contacts", "activities", "emails"]),
  columns: z.array(z.string().max(64)).min(1).max(20),
  filters: z.array(filterSchema).max(12).default([]),
  groupBy: z.string().max(64).optional(),
  /** For a date groupBy: day, week or month in the workspace's zone (F45). */
  groupBucket: z.enum(REPORT_BUCKETS as unknown as [ReportBucket, ...ReportBucket[]]).optional(),
  aggregate: z.enum(["count", "sum_value", "avg_value"]).optional(), // sum/avg use aggregateField
  aggregateField: z.string().max(64).optional(),
  sort: z.object({ field: z.string().max(64), dir: z.enum(["asc", "desc"]) }).optional(),
  limit: z.number().int().min(1).max(1000).default(200),
  /** Where this page starts, in rows or groups (F45). A saved report keeps 0. */
  offset: z.number().int().min(0).max(1_000_000).optional(),
  /** client-side chart preference — persisted with saved reports */
  viz: z.string().max(20).optional(),
});
export type ReportSpec = z.infer<typeof specSchema>;

/* ─── Helpers ────────────────────────────────────────────────────────────── */

function colOrThrow(def: ObjectDef, field: string): ColDef {
  const c = def.columns[field];
  if (!c) throw new TRPCError({ code: "BAD_REQUEST", message: `Unknown field "${field}"` });
  return c;
}

const DAY_MS = 86_400_000;

/**
 * A date filter is about DAYS. Each end was the typed day at midnight UTC, so
 * "Close date ≤ 31 December" left the 31st out, "equals" matched nothing, and
 * "is empty" threw (sweep 2026-12-12). Now a day runs from its start to the
 * next day's: in the workspace's zone for an instant, on the calendar for a
 * close date (stored at noon UTC). A typed time is still compared as that time.
 */
function dateFilterToSql(c: ColDef, op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte", v: string, tz: string): SQL {
  const { calendar } = c;
  const col = readOf(c);
  // A computed date has no column to say how a date is sent, so it is told.
  const at = (d: Date) => (c.read ? sql.param(d, c.col) as unknown as Date : d);
  const raw = v.trim();
  const parsed = new Date(raw);
  if (!raw || Number.isNaN(parsed.getTime())) throw new TRPCError({ code: "BAD_REQUEST", message: raw ? `"${v}" is not a date` : `Pick a date for the "${c.label}" filter.` });
  if (raw.includes(":")) return { eq, neq: ne, gt, gte, lt, lte }[op](col, at(parsed));
  const day = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : parsed.toISOString().slice(0, 10);
  const startOf = (d: string) => (calendar ? new Date(`${d}T00:00:00Z`) : startOfCalendarDay(d, tz)!);
  const start = at(startOf(day));
  const next = at(startOf(new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10)));
  switch (op) {
    case "eq": return and(gte(col, start), lt(col, next))!;
    case "neq": return or(lt(col, start), gte(col, next))!;
    case "gt": return gte(col, next);
    case "gte": return gte(col, start);
    case "lt": return lt(col, start);
    case "lte": return lt(col, next);
  }
}

function filterToSql(def: ObjectDef, f: z.infer<typeof filterSchema>, idx: StageIndex | null = null, tz = "UTC"): SQL {
  const cdef = colOrThrow(def, f.field);
  const { kind } = cdef;
  const col = readOf(cdef);
  const v = f.value ?? "";
  const typed = (): string | number => {
    if (kind === "number" || kind === "user") {
      const n = Number(v);
      if (!Number.isFinite(n)) throw new TRPCError({ code: "BAD_REQUEST", message: `"${v}" is not a number` });
      return n;
    }
    return v;
  };
  if (kind === "date" && (f.op === "eq" || f.op === "neq" || f.op === "gt" || f.op === "gte" || f.op === "lt" || f.op === "lte")) {
    return dateFilterToSql(cdef, f.op, v, tz);
  }
  switch (f.op) {
    case "eq": return eq(col, typed());
    case "neq": return ne(col, typed());
    case "contains": return like(col, `%${v}%`);
    case "gt": return gt(col, typed());
    case "gte": return gte(col, typed());
    case "lt": return lt(col, typed());
    case "lte": return lte(col, typed());
    // Only text can be "". Comparing a date with it threw, so the built-in
    // "Upcoming close dates" report never ran; on a number it read 0 as empty.
    case "is_empty": return kind === "text" ? or(isNull(col), eq(col, ""))! : isNull(col);
    case "not_empty": return kind === "text" ? and(isNotNull(col), ne(col, ""))! : isNotNull(col);
    case "is_won":
    case "is_lost":
    case "is_open": {
      if (col !== opportunities.stage || !idx) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `"${f.op}" only applies to the deal stage field` });
      }
      if (f.op === "is_won") return inArray(col, idx.wonKeys());
      if (f.op === "is_lost") return inArray(col, idx.lostKeys());
      return notInArray(col, idx.closedKeys());
    }
  }
}

/**
 * The number field a Sum or Average reads. The builder showed the first one as
 * picked and sent none, and with none this counted rows under a "Sum of" label
 * (audit 2026-10-20, G54). So none means that first one, as the builder showed,
 * and a field that isn't a number, or an object with no number field, is refused.
 */
function aggregateColumn(def: ObjectDef, spec: ReportSpec): ColDef | null {
  if (spec.aggregate !== "sum_value" && spec.aggregate !== "avg_value") return null;
  const key = spec.aggregateField ?? Object.keys(def.columns).find((k) => def.columns[k].kind === "number");
  if (!key) throw new TRPCError({ code: "BAD_REQUEST", message: `${spec.object} has no number field to ${spec.aggregate === "sum_value" ? "sum" : "average"}. Count rows instead.` });
  const c = colOrThrow(def, key);
  if (c.kind !== "number") throw new TRPCError({ code: "BAD_REQUEST", message: `"${c.label}" isn't a number, so it can't be summed or averaged.` });
  return c;
}

export type ReportResult = {
  columns: { key: string; label: string; kind: ColKind }[];
  rows: Record<string, unknown>[];
  grouped: boolean;
  /** More rows or groups exist after this page. */
  truncated: boolean;
  /** Rows (flat) or groups (grouped) in all, not just this page (F45). */
  total: number;
  offset: number;
  /** Totals over ALL matching rows, by column key: a number, read as the column's total says. */
  totals: Record<string, number | null>;
  /** For each total, whether it is a sum or an average. */
  totalKinds: Record<string, "sum" | "avg">;
  /** A date grouping's bucket, when there is one. */
  bucket: ReportBucket | null;
};

export async function runSpec(workspaceId: number, spec: ReportSpec): Promise<ReportResult> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  const def = OBJECTS[spec.object];

  // Only pay for the stage-flag read when a filter actually asks a semantic
  // question — most specs never touch the deal stage.
  const wantsStageFlags = spec.filters.some((f) => f.op === "is_won" || f.op === "is_lost" || f.op === "is_open");
  const idx = spec.object === "deals" && wantsStageFlags ? await stageIndexFor(db, workspaceId) : null;
  const filterTz = spec.filters.some((f) => def.columns[f.field]?.kind === "date") ? await getWorkspaceTimezone(workspaceId) : "UTC";
  const where = and(eq(def.wsCol, workspaceId), ...spec.filters.map((f) => filterToSql(def, f, idx, filterTz)));

  // A field that is worked out joins what it is worked out from; the join adds no rows.
  const fields = [...spec.columns, spec.groupBy, spec.sort?.field, ...spec.filters.map((f) => f.field)];
  const touches = fields.some((k) => k && def.columns[k]?.read === DEAL_LAST_ACTIVITY) ? dealTouches(db, workspaceId) : null;
  const from = <T extends SelectedFields>(sel: T) => {
    const q = db.select(sel).from(def.table).$dynamic();
    return touches ? q.leftJoin(touches, onDeal) as unknown as typeof q : q;
  };

  const offset = spec.offset ?? 0;

  /* grouped mode: one row per group value + aggregate */
  if (spec.groupBy) {
    const g = colOrThrow(def, spec.groupBy);
    // A date is an instant, so each row was its own group (G54) — unless it is
    // bucketed by day, week or month (F45).
    if (g.kind === "date" && !spec.groupBucket) throw new TRPCError({ code: "BAD_REQUEST", message: `"${g.label}" is a date. Group it by day, week or month, or filter on it instead.` });
    const aggField = aggregateColumn(def, spec);
    const aggLabel =
      spec.aggregate === "sum_value" && aggField ? `Sum of ${aggField.label}`
      : spec.aggregate === "avg_value" && aggField ? `Avg ${aggField.label}`
      : "Count";
    // Totals over every matching row, not the page's groups: rows, and the
    // aggregate taken over all of them (an average of all rows, not of averages).
    const [grand] = await from({
      n: count(),
      s: aggField ? sum(aggField.col) : sql<number>`0`,
      a: aggField ? avg(aggField.col) : sql<number>`0`,
    }).where(where);
    const grandAgg = !aggField ? Number(grand?.n ?? 0)
      : spec.aggregate === "avg_value" ? (grand?.a == null ? null : Number(grand.a)) : Number(grand?.s ?? 0);
    const columns: ReportResult["columns"] = [
      { key: "group", label: g.label, kind: g.kind === "user" || g.kind === "date" ? "text" : g.kind },
      { key: "agg", label: aggLabel, kind: "number" },
      { key: "n", label: "Rows", kind: "number" },
    ];
    const totals = { agg: grandAgg, n: Number(grand?.n ?? 0) };
    const totalKinds: ReportResult["totalKinds"] = { agg: spec.aggregate === "avg_value" ? "avg" : "sum", n: "sum" };

    if (g.kind === "date" && spec.groupBucket) {
      // Pre-aggregated in SQL by short UTC slots, then folded into the
      // workspace's days, weeks or months (@shared/reportBuckets).
      const tz = await getWorkspaceTimezone(workspaceId);
      const slotSec = slotSecondsFor(tz);
      const slotExpr = sql<number>`floor(unix_timestamp(${readOf(g)}) / ${slotSec})`;
      const slots = await from({
        slot: slotExpr,
        n: count(),
        s: aggField ? sum(aggField.col) : sql<number>`0`,
        c: aggField ? count(aggField.col) : sql<number>`0`,
      }).where(where).groupBy(slotExpr);
      const buckets = foldSlots(
        slots.map((r) => ({ slot: r.slot == null ? null : Number(r.slot), n: Number(r.n), sum: r.s == null ? null : Number(r.s), valued: Number(r.c ?? 0) })),
        spec.groupBucket, tz, slotSec, !!g.calendar,
      );
      const page = buckets.slice(offset, offset + spec.limit);
      return {
        grouped: true,
        truncated: buckets.length > offset + spec.limit,
        total: buckets.length,
        offset,
        bucket: spec.groupBucket,
        columns,
        totals,
        totalKinds,
        rows: page.map((b) => ({
          group: b.label,
          agg: !aggField ? b.n : spec.aggregate === "avg_value" ? (b.valued ? b.sum / b.valued : null) : b.sum,
          n: b.n,
        })),
      };
    }

    const aggExpr =
      spec.aggregate === "sum_value" && aggField ? sum(aggField.col)
      : spec.aggregate === "avg_value" && aggField ? avg(aggField.col)
      : count();
    // One past the cap, so a cut list can say it was cut (G54).
    const fetched = await from({ group: g.col, agg: aggExpr, n: count() })
      .where(where)
      .groupBy(g.col)
      .orderBy(desc(count()))
      .limit(spec.limit + 1)
      .offset(offset);
    // How many groups in all: the distinct values, and one more for the rows with none.
    const [distinct] = await from({ d: sql<number>`count(distinct ${g.col})` }).where(where);
    const [blank] = await from({ n: count() }).where(and(where, isNull(g.col)));
    const truncated = fetched.length > spec.limit;
    const rows = fetched.slice(0, spec.limit);
    let out = rows.map((r) => ({ group: r.group ?? "(empty)", agg: aggField ? Number(r.agg ?? 0) : Number(r.n), n: Number(r.n) }));
    if (g.kind === "user") out = await resolveUserNames(out, "group");
    return {
      grouped: true,
      truncated,
      total: Number(distinct?.d ?? 0) + (Number(blank?.n ?? 0) > 0 ? 1 : 0),
      offset,
      bucket: null,
      columns,
      totals,
      totalKinds,
      rows: out,
    };
  }

  /* flat mode */
  const sel: Record<string, MySqlColumn> = {};
  for (const key of spec.columns) sel[key] = readOf(colOrThrow(def, key));
  const sortCol = spec.sort ? readOf(colOrThrow(def, spec.sort.field)) : null;
  const base = from(sel).where(where).limit(spec.limit + 1).offset(offset);
  const fetched = (sortCol ? await base.orderBy(spec.sort!.dir === "asc" ? asc(sortCol) : desc(sortCol)) : await base) as Record<string, unknown>[];
  const truncated = fetched.length > spec.limit;
  const rows = fetched.slice(0, spec.limit);

  // How many rows in all, and each number column's total over all of them (F45).
  const totalSel: Record<string, SQL | ReturnType<typeof count>> = { n: count() };
  const totalKinds: ReportResult["totalKinds"] = {};
  for (const key of spec.columns) {
    const c = def.columns[key];
    if (c.kind !== "number" || c.total === "none") continue;
    totalKinds[key] = c.total === "avg" ? "avg" : "sum";
    totalSel[key] = (c.total === "avg" ? avg(c.col) : sum(c.col)) as unknown as SQL;
  }
  const [grand] = await from(totalSel as never).where(where) as Array<Record<string, unknown>>;
  const totals: Record<string, number | null> = {};
  for (const key of Object.keys(totalKinds)) totals[key] = grand?.[key] == null ? null : Number(grand[key]);

  // resolve user-id columns to names
  let out = rows;
  for (const key of spec.columns) {
    if (def.columns[key].kind === "user") out = await resolveUserNames(out, key);
  }
  return {
    grouped: false,
    truncated,
    total: Number(grand?.n ?? 0),
    offset,
    bucket: null,
    totals,
    totalKinds,
    columns: spec.columns.map((key) => ({ key, label: def.columns[key].label, kind: def.columns[key].kind === "user" ? "text" : def.columns[key].kind })),
    rows: out,
  };
}

async function resolveUserNames<T extends Record<string, unknown>>(rows: T[], key: string): Promise<T[]> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const ids = [...new Set(rows.map((r) => r[key]).filter((v): v is number => typeof v === "number" && v > 0))];
  if (ids.length === 0) return rows;
  const found = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, ids));
  const byId = new Map(found.map((u) => [u.id, u.name || u.email || `User ${u.id}`]));
  return rows.map((r) => ({ ...r, [key]: typeof r[key] === "number" ? (byId.get(r[key] as number) ?? `User ${r[key]}`) : r[key] }));
}

function toCsv(columns: { key: string; label: string }[], rows: Record<string, unknown>[]): string {
  // Formula cells neutralised too (audit 2026-10-20, G49): @shared/csvCell.
  const esc = csvCell;
  return [columns.map((c) => esc(c.label)).join(","), ...rows.map((r) => columns.map((c) => esc(r[c.key])).join(","))].join("\n");
}

/* ─── Preset reports (10) — code-defined, available to every workspace ───── */

export const PRESET_REPORTS: Array<{ key: string; name: string; description: string; spec: ReportSpec }> = [
  { key: "pipeline-by-stage", name: "Pipeline by stage", description: "Deal value and count per stage.", spec: { object: "deals", columns: ["stage", "value"], filters: [], groupBy: "stage", aggregate: "sum_value", aggregateField: "value", limit: 200 } },
  { key: "deals-by-owner", name: "Deal value by owner", description: "Who owns the pipeline.", spec: { object: "deals", columns: ["owner", "value"], filters: [], groupBy: "owner", aggregate: "sum_value", aggregateField: "value", limit: 200 } },
  { key: "upcoming-closes", name: "Upcoming close dates", description: "Open deals ordered by close date.", spec: { object: "deals", columns: ["name", "stage", "value", "winProb", "closeDate", "owner"], filters: [{ field: "closeDate", op: "not_empty" }, { field: "stage", op: "is_open" }], sort: { field: "closeDate", dir: "asc" }, limit: 200 } },
  { key: "won-deals", name: "Won deals", description: "Closed-won, biggest first.", spec: { object: "deals", columns: ["name", "value", "winReason", "owner", "closeDate"], filters: [{ field: "stage", op: "is_won" }], sort: { field: "value", dir: "desc" }, limit: 200 } },
  { key: "lost-deals", name: "Lost deals & reasons", description: "What we lost and why.", spec: { object: "deals", columns: ["name", "value", "lostReason", "owner", "closeDate"], filters: [{ field: "stage", op: "is_lost" }], sort: { field: "value", dir: "desc" }, limit: 200 } },
  { key: "leads-by-status", name: "Lead funnel by status", description: "Lead counts per status.", spec: { object: "leads", columns: ["status"], filters: [], groupBy: "status", aggregate: "count", limit: 200 } },
  { key: "lead-quality-by-source", name: "Lead quality by source", description: "Average lead score per source.", spec: { object: "leads", columns: ["source", "score"], filters: [], groupBy: "source", aggregate: "avg_value", aggregateField: "score", limit: 200 } },
  { key: "prospects-by-email-status", name: "Prospects by email status", description: "Deliverability shape of your list.", spec: { object: "prospects", columns: ["emailStatus"], filters: [], groupBy: "emailStatus", aggregate: "count", limit: 200 } },
  { key: "sendable-prospects", name: "Sendable prospects", description: "Valid-email prospects ready to enroll.", spec: { object: "prospects", columns: ["firstName", "lastName", "title", "company", "email", "createdAt"], filters: [{ field: "emailStatus", op: "eq", value: "valid" }], sort: { field: "createdAt", dir: "desc" }, limit: 500 } },
  { key: "activity-by-type", name: "Activity volume by type", description: "Logged touches per activity type.", spec: { object: "activities", columns: ["type"], filters: [], groupBy: "type", aggregate: "count", limit: 200 } },
  { key: "emails-by-source", name: "Emails sent by source", description: "Send volume per product area — campaigns, sequences, mailbox.", spec: { object: "emails", columns: ["source"], filters: [{ field: "status", op: "eq", value: "sent" }], groupBy: "source", aggregate: "count", limit: 200 } },
  { key: "recent-campaign-emails", name: "Recent campaign emails", description: "What the autonomous campaigns actually sent, newest first.", spec: { object: "emails", columns: ["toEmail", "subject", "sourceLabel", "status", "sentAt"], filters: [{ field: "source", op: "eq", value: "campaign" }], sort: { field: "sentAt", dir: "desc" }, limit: 500 } },
  { key: "failed-emails", name: "Failed sends & reasons", description: "Every failed send with its recorded reason.", spec: { object: "emails", columns: ["toEmail", "subject", "source", "failureReason", "sentAt"], filters: [{ field: "status", op: "eq", value: "failed" }], sort: { field: "sentAt", dir: "desc" }, limit: 500 } },
];

/* ─── Router ─────────────────────────────────────────────────────────────── */

const REPORT_NOT_YOURS = "Only this report's owner or a manager can change it.";

/** A saved report anyone here can see and run, and only its owner or a manager can change or send (audit 2026-10-20, G28). */
async function reportForEdit(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  ctx: Parameters<typeof assertOwnerOrManager>[0] & { workspace: { id: number } },
  id: number,
): Promise<void> {
  const [r] = await db.select({ ownerUserId: savedReports.ownerUserId }).from(savedReports)
    .where(and(eq(savedReports.id, id), eq(savedReports.workspaceId, ctx.workspace.id))).limit(1);
  if (!r) throw new TRPCError({ code: "NOT_FOUND" });
  assertOwnerOrManager(ctx, r.ownerUserId, REPORT_NOT_YOURS);
}

export const reportsRouter = router({
  /** Column catalog per object — drives the builder UI. */
  schema: workspaceProcedure.query(() => {
    const out: Record<string, { defaultColumns: string[]; columns: { key: string; label: string; kind: ColKind }[] }> = {};
    for (const [obj, def] of Object.entries(OBJECTS)) {
      out[obj] = {
        defaultColumns: def.defaultColumns,
        columns: Object.entries(def.columns).map(([key, c]) => ({ key, label: c.label, kind: c.kind })),
      };
    }
    return out;
  }),

  run: workspaceProcedure.input(specSchema).query(async ({ ctx, input }) => {
    return runSpec(ctx.workspace.id, input);
  }),

  exportCsv: workspaceProcedure.input(specSchema).mutation(async ({ ctx, input }) => {
    /**
     * 2026-09-20: export_data now bites here, not only on the danger-zone dump.
     * It is restricted-by-default, so on deploy every manager and rep loses the
     * /reports CSV button in every workspace — deliberate, and announced.
     *
     * ⚠️ THIS IS NOT A COMPLETE BOUNDARY, and saying otherwise would be the
     * half-fix that reads as complete. The Leads, Contacts and Pipeline
     * exports build the CSV IN THE BROWSER out of rows the list query already
     * returned (see client/src/pages/usip/Leads.tsx —
     * `new Blob([...], { type: "text/csv" })`), so there is no server call to
     * refuse. Those buttons are HIDDEN on `export_data === false`, which is UX,
     * not enforcement: the user already holds the rows.
     *
     * The people-selection export is built in the browser too, but from a read
     * that exists only for it, prospects.exportSelected, so since 2026-11-06
     * (audit R63) that read is gated as well.
     *
     * The campaign-rejection export used to be listed above as browser-built.
     * It is not: are.prospects.exportRejections renders that CSV server-side,
     * and on 2026-09-20 it gained this same gate (a wrong comment is how the
     * next reader inherits a hole). The AUDIT export was browser-built when
     * that was written and has since moved to the server too
     * (auditRouter.exportCsv in operations.ts), so it is gated as well and is
     * no longer in the list above. Every SERVER-rendered path off this key is
     * now gated — exportCsv, exportRejections, sendNow, setSchedule when it
     * turns delivery on, and audit.exportCsv.
     *
     * `run` below is left open, but NOT because "only the file is gated": it
     * shares `specSchema` with exportCsv, accepts the same limit: 1000, and
     * scopes on workspaceId only — so a denied member can fetch the identical
     * rows and `join(",")` them in the browser. The gate on this surface is
     * therefore UX-level in exactly the way the client-built exports are.
     * Capping `run` was considered and rejected: a silently truncated report is
     * wrong numbers on screen, which is worse than a CSV somebody re-types.
     */
    await checkPermission(ctx, "export_data");
    const result = await runSpec(ctx.workspace.id, { ...input, limit: 1000, offset: 0 });
    return { csv: toCsv(result.columns, result.rows), rows: result.rows.length };
  }),

  /* saved reports */
  list: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    return db.select().from(savedReports).where(eq(savedReports.workspaceId, ctx.workspace.id)).orderBy(desc(savedReports.updatedAt));
  }),

  save: workspaceProcedure
    .input(z.object({ id: z.number().int().optional(), name: z.string().min(1).max(160), spec: specSchema }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      if (input.id) {
        await reportForEdit(db, ctx, input.id);
        await db.update(savedReports)
          .set({ name: input.name, object: input.spec.object, config: input.spec })
          .where(and(eq(savedReports.id, input.id), eq(savedReports.workspaceId, ctx.workspace.id)));
        return { id: input.id };
      }
      const r = await db.insert(savedReports).values({
        workspaceId: ctx.workspace.id,
        ownerUserId: ctx.user.id,
        name: input.name,
        object: input.spec.object,
        config: input.spec,
      });
      return { id: insertIdOf(r) };
    }),

  remove: workspaceProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    await reportForEdit(db, ctx, input.id);
    await db.delete(savedReports).where(and(eq(savedReports.id, input.id), eq(savedReports.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  /** The 10 built-in preset reports (code-defined, same for every workspace). */
  presets: workspaceProcedure.query(() => PRESET_REPORTS),

  /** Configure email scheduling on a saved report (system-sender delivery). */
  setSchedule: workspaceProcedure
    .input(z.object({
      id: z.number().int(),
      freq: z.enum(["none", "daily", "weekly", "monthly"]),
      recipients: z.string().max(2000),
    }))
    .mutation(async ({ ctx, input }) => {
      // Turning delivery ON is an export: the scheduler renders every row of
      // the spec and mails it, on a recurrence that outlives the member who
      // set it (activeRecipients only strips revoked MEMBERS, so an arbitrary
      // external address passes through). Turning it OFF stays open — a member
      // who may not start a delivery must still be able to stop one.
      if (input.freq !== "none") await checkPermission(ctx, "export_data");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [r] = await db.select({ ownerUserId: savedReports.ownerUserId }).from(savedReports)
        .where(and(eq(savedReports.id, input.id), eq(savedReports.workspaceId, ctx.workspace.id))).limit(1);
      if (!r) throw new TRPCError({ code: "NOT_FOUND" });
      if (input.freq !== "none") assertOwnerOrManager(ctx, r.ownerUserId, REPORT_NOT_YOURS);
      await db.update(savedReports)
        .set({ scheduleFreq: input.freq, scheduleRecipients: input.recipients.trim() || null })
        .where(and(eq(savedReports.id, input.id), eq(savedReports.workspaceId, ctx.workspace.id)));
      return { ok: true };
    }),

  /** Email a saved report right now (uses its configured recipients). */
  sendNow: workspaceProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      // Same operation exportCsv refuses — this report's rows, out of the app —
      // only rendered as HTML and handed to addresses that need no workspace
      // access at all. It was left open when exportCsv was gated, which made
      // the CSV button the long way round to a file anyone could still mail
      // themselves.
      await checkPermission(ctx, "export_data");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      await reportForEdit(db, ctx, input.id);
      const { emailSavedReport } = await import("../services/reportScheduler");
      const res = await emailSavedReport(input.id, ctx.workspace.id);
      if (!res.ok) throw new TRPCError({ code: "BAD_REQUEST", message: res.reason ?? "Send failed" });
      return res;
    }),
});
