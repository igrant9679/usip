/**
 * reportScheduler.ts — emails scheduled saved reports (migration 0122).
 *
 * Hourly cron: any saved_reports row with scheduleFreq != none and recipients
 * gets run + emailed when due — daily (first tick ≥ 08:00 each day), weekly
 * (Mondays), monthly (the 1st) — all read in the OWNING WORKSPACE'S timezone,
 * not the container's. Dates inside the email are rendered in that zone too,
 * and the zone is named in the header line so a date is never ambiguous.
 * Delivery goes through sendSystemEmail —
 * the workspace's dedicated SYSTEM sender (same path as team invites and
 * notifications), never a rep's mailbox. Body is an inline HTML table capped
 * at 100 rows with a link to open the full report in /reports.
 */
import { and, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { savedReports, users, workspaceMembers } from "../../drizzle/schema";
import { getDb } from "../db";
import { appUrl } from "../appUrl";
import { sendSystemEmail } from "../emailDelivery";
import { runSpec, type ReportSpec } from "../routers/reports";
import { escapeHtml } from "@shared/escapeHtml";
import { localDateOf, safeTimezone, zonedDayKey, zonedDowHour } from "@shared/availability";
import { archivedWorkspaceIds } from "../_core/workspaceArchive";
import { getWorkspaceTimezone } from "./workspaceTimezone";

const esc = escapeHtml; // one escaper — @shared/escapeHtml

/**
 * Addresses on a schedule that belong to a REVOKED member of that workspace.
 *
 * `scheduleRecipients` is free text and deliberately so — emailing a report to
 * a client or an exec with no Velocity account is a real use. But it means
 * offboarding never touched it: 3366f4b/e5da0fb revoked a deactivated member's
 * ACCESS, and this cron kept mailing them the workspace's pipeline every week
 * regardless. Access was revoked; delivery was not.
 *
 * Deliberately narrow. An address is dropped ONLY when it belongs to a member
 * row of THIS workspace that is deactivated. An address with no membership
 * here is left alone — that is the external recipient the feature is for, and
 * silently dropping those would break the schedule instead of securing it.
 *
 * Deletion is handled elsewhere, and has to be: team.delete removes the
 * membership row (and the user row, when no memberships remain), so by the
 * time this runs there is nothing left to recognise them by. admin.ts strips
 * the address at removal time for exactly that reason.
 *
 * Pure so it can be tested by calling it. Compared lowercased and trimmed
 * because an address is case-insensitive; NOT routed through
 * normalizeSuppressionEmail, which is the same rule today but answers a
 * different question and may diverge.
 */
export function activeRecipients(recipients: string[], revokedEmails: readonly string[]): string[] {
  // Blank recipients are dropped on their own account, not as a side effect of
  // the revoked set. A member row with a NULL email normalises to "", and the
  // first version of this let that empty string decide whether a blank
  // recipient survived — so the answer for one address depended on an
  // unrelated user's missing data. Handled here, once.
  const kept = recipients.filter((r) => r.trim() !== "");
  // The `.filter(Boolean)` below is belt-and-braces and, now that blanks are
  // dropped above, an EQUIVALENT MUTANT — removing it changes no observable
  // behaviour, so no test can kill it. Recorded rather than deleted: it keeps
  // the revoked set honest for any future caller that skips the line above.
  const revoked = new Set(revokedEmails.map((e) => String(e ?? "").trim().toLowerCase()).filter(Boolean));
  if (revoked.size === 0) return kept;
  return kept.filter((r) => !revoked.has(r.trim().toLowerCase()));
}

/**
 * Emails of members of this workspace whose access has been revoked: their
 * sign-in address and their notification address, which a report can be sent
 * to as well (audit 2026-10-20, G26). Dashboard schedules use it too.
 */
export async function revokedMemberEmails(db: any, workspaceId: number): Promise<string[]> {
  const rows = await db
    .select({ email: users.email, notifEmail: workspaceMembers.notifEmail })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(
      eq(workspaceMembers.workspaceId, workspaceId),
      isNotNull(workspaceMembers.deactivatedAt),
    ));
  return rows.flatMap((r: { email: string | null; notifEmail: string | null }) => [r.email ?? "", r.notifEmail ?? ""]).filter(Boolean);
}

/**
 * Emails of this workspace's active members — signed in, not deactivated, the
 * invitation accepted — lowercased: their sign-in and notification addresses.
 * What a dashboard schedule may send to without a manager (audit G26).
 */
export async function activeMemberEmails(db: any, workspaceId: number): Promise<Set<string>> {
  const rows = await db
    .select({ email: users.email, notifEmail: workspaceMembers.notifEmail })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(
      eq(workspaceMembers.workspaceId, workspaceId),
      isNull(workspaceMembers.deactivatedAt),
      isNull(workspaceMembers.inviteToken),
    ));
  return new Set(
    rows.flatMap((r: { email: string | null; notifEmail: string | null }) => [r.email ?? "", r.notifEmail ?? ""])
      .map((e: string) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

const CHART_PALETTE = ["#0EA5E9", "#8B5CF6", "#F59E0B", "#10B981", "#EC4899", "#06B6D4", "#F43F5E", "#84CC16", "#6366F1"];

/** Email-safe horizontal bar chart (pure tables + inline styles — SVG is
 *  stripped by Gmail and unsupported in desktop Outlook). */
function renderBarsHtml(title: string, series: Array<{ label: string; value: number }>, valueFmt?: (n: number) => string): string {
  const max = Math.max(...series.map((s) => s.value), 1);
  const fmt = valueFmt ?? ((n: number) => n.toLocaleString());
  const rows = series.map((s, i) => {
    const pct = Math.max(2, Math.round((s.value / max) * 100));
    return `<tr>
      <td style="padding:3px 10px 3px 0;font-size:12px;color:#334155;white-space:nowrap;max-width:180px;overflow:hidden;text-overflow:ellipsis">${esc(s.label)}</td>
      <td style="width:60%;padding:3px 0">
        <div style="background:#f1f5f9;border-radius:4px"><div style="width:${pct}%;height:14px;border-radius:4px;background:${CHART_PALETTE[i % CHART_PALETTE.length]}"></div></div>
      </td>
      <td style="padding:3px 0 3px 10px;font-size:12px;color:#0f172a;font-weight:600;white-space:nowrap;text-align:right">${esc(fmt(s.value))}</td>
    </tr>`;
  }).join("");
  return `<div style="margin:14px 0">
    <div style="font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:#64748b;margin-bottom:6px">${esc(title)}</div>
    <table style="border-collapse:collapse;width:100%">${rows}</table>
  </div>`;
}

/** Chart block for the email — mirrors the in-app ReportInsights. */
function renderChartHtml(result: Awaited<ReturnType<typeof runSpec>>, tz: string): string {
  if (result.rows.length === 0) return "";
  if (result.grouped) {
    const series = result.rows.slice(0, 12).map((r) => ({ label: String(r.group ?? "(empty)"), value: Number(r.agg) || 0 }));
    const aggLabel = result.columns[1]?.label ?? "Value";
    // Over every matching row, as on the page. This added the groups' averages
    // together and called it a total, and counted only the groups in the email.
    const overall = result.totals?.agg == null ? null : Number(result.totals.agg).toLocaleString(undefined, { maximumFractionDigits: 1 });
    const isAvg = result.totalKinds?.agg === "avg";
    const summary = `<p style="font-size:12px;color:#334155;margin:0 0 4px"><b>${result.total.toLocaleString()}</b> group${result.total === 1 ? "" : "s"}${overall == null ? "" : ` · ${isAvg ? `${esc(aggLabel.toLowerCase())} over all rows` : `total ${esc(aggLabel.toLowerCase())}`} <b>${overall}</b>`}${result.rows.length > 12 ? " · chart shows the first 12" : ""}</p>`;
    return summary + renderBarsHtml(aggLabel, series);
  }
  const dateCol = result.columns.find((c) => c.kind === "date");
  if (!dateCol) return "";
  const byDay = new Map<string, number>();
  for (const r of result.rows) {
    const v = r[dateCol.key];
    if (!v) continue;
    const d = new Date(v as string);
    if (Number.isNaN(d.getTime())) continue;
    // The customer's calendar day, not UTC's — otherwise every row after 4pm
    // Pacific is counted on tomorrow's bar.
    const k = zonedDayKey(tz, d.getTime());
    byDay.set(k, (byDay.get(k) ?? 0) + 1);
  }
  if (byDay.size < 2) return "";
  const series = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-14)
    .map(([k, n]) => ({ label: k, value: n }));
  return renderBarsHtml(`Rows per day · ${dateCol.label}`, series);
}

export function renderReportHtml(name: string, result: Awaited<ReturnType<typeof runSpec>>, tz = "UTC"): string {
  const zone = safeTimezone(tz);
  const rows = result.rows.slice(0, 100);
  const head = result.columns.map((c) => `<th style="text-align:left;padding:6px 10px;border-bottom:2px solid #e2e8f0;font-size:12px;color:#64748b;text-transform:uppercase">${esc(c.label)}</th>`).join("");
  const body = rows.map((r) =>
    `<tr>${result.columns.map((c) => {
      const v = r[c.key];
      // Dates as the workspace reads them. `toISOString()` prints the UTC day,
      // so a deal closed at 6pm Pacific was reported as closing the next day.
      const text = v instanceof Date ? zonedDayKey(zone, v.getTime()) : typeof v === "number" ? v.toLocaleString() : String(v ?? "—");
      return `<td style="padding:6px 10px;border-bottom:1px solid #f1f5f9;font-size:13px">${esc(text)}</td>`;
    }).join("")}</tr>`,
  ).join("");
  const noun = result.grouped ? "group" : "row";
  const more = result.total > rows.length ? `<p style="color:#64748b;font-size:12px">Showing ${rows.length} of ${result.total.toLocaleString()} ${noun}s — open the report in Velocity for everything.</p>` : "";
  return `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:720px">
    <h2 style="font-size:16px;margin:0 0 2px">${esc(name)}</h2>
    <p style="color:#64748b;font-size:12px;margin:0 0 12px">Scheduled report from Velocity · ${result.total.toLocaleString()} ${noun}${result.total === 1 ? "" : "s"} · dates in ${esc(zone)}</p>
    ${renderChartHtml(result, zone)}
    <table style="border-collapse:collapse;width:100%"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
    ${more}
    <p style="margin-top:16px;font-size:12px"><a href="${appUrl("/v2/analytics/reports")}" style="color:#4f46e5">Open Reports in Velocity →</a></p>
  </div>`;
}

/**
 * Is this report due right now, as the CUSTOMER's calendar reads it?
 *
 * Pure, and takes the zone rather than reading it, so every case below can be
 * tested across zones without a database.
 *
 * 🔴 This used to be entirely UTC — `getUTCHours() < 8`, `getUTCDay() === 1`,
 * `getUTCDate() === 1`, and a `toISOString()` day for the already-sent marker.
 * The header called that "delivered in the morning", and 08:00 UTC is 8am in
 * exactly one timezone: **midnight** in US Pacific, **3am** in US Eastern, 7pm
 * in Sydney.
 *
 * At UTC-9 and further west the CALENDAR DAY flips too, so it was not only the
 * wrong time but the wrong day: 2026-02-01T08:00Z is Sat **31 Jan** 22:00 in
 * Honolulu — a report scheduled "monthly, on the 1st" arriving on the last day
 * of the month before, and the weekly Monday one arriving on Sunday.
 *
 * `workspace_settings.timezone` is settable in Settings under copy promising it
 * governs "scheduling, reporting, and activity timestamps". `c791703` wired all
 * three — reading "reporting" as the activity heatmap. This is the OTHER
 * reporting surface, the one literally called Reports, and it was still UTC.
 */
export function isDue(freq: string, lastSentAt: Date | null, now: Date, tz = "UTC"): boolean {
  const zone = safeTimezone(tz);
  const nowMs = now.getTime();
  const { hour } = zonedDowHour(nowMs, zone);
  if (hour < 8) return false; // deliver in the morning THERE, once due
  const today = zonedDayKey(zone, nowMs);
  if (lastSentAt && zonedDayKey(zone, new Date(lastSentAt).getTime()) === today) return false;
  if (freq === "daily") return true;
  const { d, dow } = localDateOf(zone, nowMs);
  if (freq === "weekly") return dow === 1; // Monday, locally
  if (freq === "monthly") return d === 1;
  return false;
}

/** Send one saved report immediately (also used by the Send-now proc). */
export async function emailSavedReport(reportId: number, workspaceId: number): Promise<{ ok: boolean; reason?: string; sentTo?: number }> {
  const db = await getDb();
  if (!db) return { ok: false, reason: "DB unavailable" };
  const [r] = await db.select().from(savedReports)
    .where(and(eq(savedReports.id, reportId), eq(savedReports.workspaceId, workspaceId))).limit(1);
  if (!r) return { ok: false, reason: "Report not found" };
  // Every attempt's outcome is kept, so the Reports page can say when the
  // report last went and why the last try did not (audit 2026-10-20, F45).
  // Recording only: when a report is due still reads scheduleLastSentAt.
  const outcome = async (res: { ok: boolean; reason?: string; sentTo?: number }) => {
    try {
      await db.update(savedReports).set({
        scheduleLastAttemptAt: new Date(),
        scheduleLastResult: res.ok ? "sent" : "failed",
        scheduleLastError: res.ok ? null : String(res.reason ?? "Send failed").slice(0, 500),
        ...(res.ok ? { scheduleLastSentAt: new Date(), scheduleLastSentTo: res.sentTo ?? null } : {}),
      } as never).where(and(eq(savedReports.id, r.id), eq(savedReports.workspaceId, r.workspaceId)));
    } catch (e) {
      console.warn("[ReportScheduler] could not record the outcome:", (e as Error)?.message ?? e);
    }
    return res;
  };
  const configured = String(r.scheduleRecipients ?? "").split(/[,;\s]+/).map((e) => e.trim()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  if (configured.length === 0) return outcome({ ok: false, reason: "No valid recipients configured" });

  // A revoked member must stop receiving the workspace's data, not just stop
  // being able to log in and look at it.
  const recipients = activeRecipients(configured, await revokedMemberEmails(db, r.workspaceId));
  if (recipients.length === 0) {
    return outcome({ ok: false, reason: "All configured recipients are deactivated members" });
  }
  const result = await runSpec(r.workspaceId, r.config as ReportSpec);
  const tz = await getWorkspaceTimezone(r.workspaceId);
  const send = await sendSystemEmail(r.workspaceId, {
    to: recipients,
    subject: `Velocity report: ${r.name}`,
    html: renderReportHtml(r.name, result, tz),
  });
  if (!send.ok) return outcome({ ok: false, reason: send.reason });
  return outcome({ ok: true, sentTo: send.delivered ?? recipients.length });
}

/** Hourly cron tick (registered in _core/index.ts). */
export async function runReportScheduler(): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const now = new Date();
  const scheduled = await db.select().from(savedReports).where(ne(savedReports.scheduleFreq, "none"));
  const archivedWs = await archivedWorkspaceIds();
  for (const r of scheduled) {
    if (archivedWs.has(r.workspaceId)) continue; // archived workspaces are frozen
    try {
      // Due-ness is decided in the OWNING workspace's zone, not the container's.
      // getWorkspaceTimezone memoises for 60s, so this costs one read per
      // workspace per tick however many reports it has.
      const tz = await getWorkspaceTimezone(r.workspaceId);
      if (!isDue(r.scheduleFreq, r.scheduleLastSentAt ? new Date(r.scheduleLastSentAt) : null, now, tz)) continue;
      const res = await emailSavedReport(r.id, r.workspaceId);
      console.log(`[ReportScheduler] "${r.name}" (ws ${r.workspaceId}): ${res.ok ? `sent to ${res.sentTo}` : `skipped — ${res.reason}`}`);
    } catch (e) {
      console.error(`[ReportScheduler] report ${r.id} failed:`, e instanceof Error ? e.message : e);
    }
  }
}
