/**
 * Job-change re-engagement — the autonomous action behind Data enrichment ›
 * "Job change alerts".
 *
 * LinkedIn enrichment already DETECTS when a saved prospect changes companies
 * (`company_changed`, written to prospect_linkedin_field_changes). A champion
 * moving companies is one of the strongest sales triggers there is — it opens a
 * warm re-introduction at the new company AND a backfill opportunity at the old
 * one. This module turns that detection into a booked-meeting driver: on a
 * detected company change it autonomously creates a re-engagement follow-up
 * task, gated by the per-workspace Job Change Autopilot mode:
 *
 *   off      → nothing (the change is still surfaced in the alerts feed)
 *   approval → draft task (status='draft') for a human to approve
 *   auto     → live task (status='open'), fully hands-off
 *
 * Best-effort by design: never throws into the enrichment path, dedupes so a
 * prospect never accrues two open re-engagement tasks, and respects a daily cap.
 */
import { and, desc, eq, gte, inArray, like, sql } from "drizzle-orm";
import { activeTaskStatuses } from "@shared/taskStatus";
import { getDb } from "../../db";
import { activities, prospects, prospectLinkedinFieldChanges, tasks, workspaceSettings } from "../../../drizzle/schema";
import { recordOwnerOrNotifyUser } from "../../_core/activeMembers";
import type { DetectedChange } from "./snapshot";
import { isProfileLabel } from "./profileLabels";
import { startOfWorkspaceDay } from "../workspaceTimezone";
import { prospectOwners } from "../prospectOwners";

/** All job-change tasks share this title prefix — used as the dedupe key. */
const REENGAGE_PREFIX = "Re-engage:";

/**
 * LinkedIn's "current company" is free text and people put life states in it.
 * A prospect whose new employer is "Retired" has not moved to a company — and
 * a task telling a rep to re-engage them at it is the kind of outreach that
 * costs a relationship. Matched on the WHOLE trimmed value, not a substring:
 * "Retired Brands Inc" is a real company and must survive this.
 */
const NOT_AN_EMPLOYER = new Set([
  "retired", "unemployed", "none", "n/a", "na", "-", "self", "self employed",
  "self-employed", "freelance", "freelancer", "independent", "independent consultant",
  "student", "seeking opportunities", "open to work", "looking for work",
  "career break", "sabbatical", "stay at home parent", "homemaker",
]);

function isNotAnEmployer(value: string): boolean {
  const v = value.trim().toLowerCase().replace(/[.,]+$/, "");
  return NOT_AN_EMPLOYER.has(v) || isProfileLabel(v);
}

/**
 * Why a company change can't become a re-engagement task, or null when it
 * can. The ONE rule, read by the task writer below and by the alerts feed, so
 * the feed never offers a Re-engage button the writer will refuse — which is
 * what the tester pressed (tracker 2026-11-06, items 8 and 14): a first
 * sighting (no previous employer) listed as a move, and a Re-engage that
 * answered "Could not create the re-engagement task."
 */
export function reengageBlocker(
  oldValue: string | null | undefined,
  newValue: string | null | undefined,
): "incomplete_company_change" | "new_company_not_an_employer" | null {
  const oldCompany = oldValue?.trim() ?? "";
  const newCompany = newValue?.trim() ?? "";
  if (!oldCompany || !newCompany) return "incomplete_company_change";
  // "Full-time" is LinkedIn's label, not a company they left (profileLabels.ts).
  if (isProfileLabel(oldCompany)) return "incomplete_company_change";
  if (isNotAnEmployer(newCompany)) return "new_company_not_an_employer";
  return null;
}


export interface JobChangeReengageResult {
  created: boolean;
  reason:
    | "created" | "off" | "no_company_change" | "already_active" | "cap_reached"
    | "no_prospect" | "error"
    /** The change names no old or no new employer, so no brief can be written
     *  from it — usually a first observation recorded as a change. */
    | "incomplete_company_change"
    /** The "new company" is a life state ("Retired"), not an employer. */
    | "new_company_not_an_employer"
    /** The person is marked rejected; nobody re-engages them. */
    | "prospect_rejected";
  taskStatus?: "draft" | "open";
}

/**
 * Entry point called when enrichment detects a company change for a prospect.
 * Does TWO independent things:
 *   1. Fires any user-defined `signal_received` workflow rules for the job-change
 *      signal (Apollo "Plays" style — arbitrary actions, independent of the
 *      built-in autopilot mode).
 *   2. Runs the built-in Job Change Autopilot re-engagement (mode-gated).
 * Best-effort — never throws into the enrichment path.
 */
export async function onJobChangeDetected(
  workspaceId: number,
  prospectId: number,
  changes: DetectedChange[],
): Promise<void> {
  /**
   * A job change requires a job to have changed. Two exclusions, both of which
   * were producing tasks in production on 2026-08-16:
   *
   * 1. `firstObservation` — the snapshot diff counted an empty previous value
   *    as a change, so the first time enrichment learned where someone worked
   *    it reported them as having moved. 52 of 54 live tasks were this, which
   *    is why they read "moved from their previous company": oldValue was null
   *    and the copy fell back to a placeholder.
   *
   * 2. The DOMAIN field also carries changeType "company_changed", and the
   *    fallback below would happily use it — producing a re-engagement whose
   *    "old company" and "new company" are domains, or firing when only the
   *    domain was filled in on an unchanged employer. Only the NAME field can
   *    stand for "they moved".
   */
  const companyChange = changes.find(
    (c) => c.changeType === "company_changed"
      && c.fieldName === "current_company_name"
      && !c.firstObservation,
  );

  // 1) User-defined workflow rules on the job-change signal.
  if (companyChange) {
    try {
      const db = await getDb();
      const { fireWorkflowRules } = await import("../workflowEngine");
      let name = "A prospect";
      let title: string | null = null;
      let owner: number | null = null;
      if (db) {
        const [p] = await db
          .select({
            firstName: prospects.firstName, lastName: prospects.lastName, title: prospects.title,
            linkedContactId: prospects.linkedContactId, linkedLeadId: prospects.linkedLeadId,
          })
          .from(prospects)
          .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.id, prospectId)));
        if (p) { name = `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim() || name; title = p.title ?? null; }
        if (p) owner = (await prospectOwners(db, workspaceId, [{ id: prospectId, ...p }])).get(prospectId) ?? null;
      }
      await fireWorkflowRules(workspaceId, "signal_received", {
        payload: {
          signal: "job_change",
          entity: "prospect",
          name,
          title,
          oldCompany: companyChange.oldValue ?? null,
          newCompany: companyChange.newValue ?? null,
        },
        relatedType: "prospect",
        relatedId: prospectId,
        ownerUserId: await recordOwnerOrNotifyUser(workspaceId, owner),
      });
    } catch (e) {
      console.error(`[JobChangeReengage] ws ${workspaceId} workflow-rule fire failed:`, (e as Error).message);
    }
  }

  // 2) Built-in autopilot re-engagement (respects Off/Approve/Auto).
  await maybeCreateJobChangeReengagement(workspaceId, prospectId, changes).catch(() => { /* best-effort */ });

  // 3) Re-run company association with the NEW employer (roadmap P2.3).
  // associateUnlinkedProspects only sweeps accountId IS NULL rows, so a
  // linked prospect whose employer changed stayed on the old account
  // forever. The per-prospect associator re-evaluates regardless of the
  // existing link (scored matcher, conflict-aware, never throws) — the
  // enrichment write-back has already put the new company/domain on the
  // prospect row by the time this hook fires.
  if (companyChange) {
    try {
      const db = await getDb();
      if (db) {
        const [p] = await db.select().from(prospects)
          .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.id, prospectId)))
          .limit(1);
        if (p) {
          const { associateProspectToCompany } = await import("../company/associationService");
          const r = await associateProspectToCompany(p, { sourceType: "job_change" });
          if (r.accountId) {
            console.log(`[JobChangeReengage] prospect ${prospectId} re-associated to account ${r.accountId} (${r.status})`);
          }
        }
      }
    } catch (e) {
      console.error(`[JobChangeReengage] ws ${workspaceId} re-association failed:`, (e as Error).message);
    }
  }
}

/**
 * Given the changes just detected for a prospect, create a re-engagement task
 * if a company change is present and the workspace's Job Change Autopilot is on.
 */
export async function maybeCreateJobChangeReengagement(
  workspaceId: number,
  prospectId: number,
  changes: DetectedChange[],
  opts: { force?: boolean; byUserId?: number } = {},
): Promise<JobChangeReengageResult> {
  try {
    // Prefer the human-readable company-name change for the alert copy.
    const companyChange =
      changes.find((c) => c.changeType === "company_changed" && c.fieldName === "current_company_name") ??
      changes.find((c) => c.changeType === "company_changed");
    if (!companyChange) return { created: false, reason: "no_company_change" };

    const db = await getDb();
    if (!db) return { created: false, reason: "error" };

    const [settings] = await db
      .select({
        mode: workspaceSettings.jobChangeAutopilotMode,
        cap: workspaceSettings.jobChangeAutopilotDailyCap,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, workspaceId));
    // A manual "Re-engage" click (force) creates a live task regardless of mode;
    // the autopilot path honors the workspace's Off/Approve/Auto setting.
    const mode = opts.force ? "auto" : (settings?.mode ?? "off");
    if (mode === "off") return { created: false, reason: "off" };

    // Compliance + display context.
    const [p] = await db
      .select({
        firstName: prospects.firstName,
        lastName: prospects.lastName,
        title: prospects.title,
        verificationStatus: prospects.verificationStatus,
        linkedContactId: prospects.linkedContactId,
        linkedLeadId: prospects.linkedLeadId,
      })
      .from(prospects)
      .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.id, prospectId)));
    if (!p) return { created: false, reason: "no_prospect" };
    // Its own reason, not "off": a manual Re-engage reported it as a server
    // error the person could do nothing about.
    if (p.verificationStatus === "rejected") return { created: false, reason: "prospect_rejected" };

    // Dedupe: never stack two open re-engagement tasks on the same prospect.
    const existing = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(
        eq(tasks.workspaceId, workspaceId),
        eq(tasks.relatedType, "prospect"),
        eq(tasks.relatedId, prospectId),
        like(tasks.title, `${REENGAGE_PREFIX}%`),
        inArray(tasks.status, activeTaskStatuses()),
      ))
      .limit(1);
    if (existing.length > 0) return { created: false, reason: "already_active" };

    // Daily cap — job-change tasks created since the workspace's midnight (audit X1.4).
    const cap = settings?.cap ?? 25;
    const [capRow] = await db
      .select({ n: sql<number>`count(*)` })
      .from(tasks)
      .where(and(
        eq(tasks.workspaceId, workspaceId),
        eq(tasks.source, "ai"),
        like(tasks.title, `${REENGAGE_PREFIX}%`),
        gte(tasks.createdAt, await startOfWorkspaceDay(workspaceId)),
      ));
    if (Number(capRow?.n ?? 0) >= cap) return { created: false, reason: "cap_reached" };

    const name = `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim() || "this prospect";
    const oldCompany = companyChange.oldValue?.trim() ?? "";
    const newCompany = companyChange.newValue?.trim() ?? "";

    /**
     * Both sides must name a real employer.
     *
     * The placeholder fallbacks that used to sit here ("their previous
     * company" / "a new company") are gone: a task that cannot say where
     * someone moved FROM and TO is not a re-engagement brief, and under
     * Autonomous mode it ships to a rep as an open, high-priority action.
     * Refusing is the honest outcome — see the firstObservation note above for
     * how these came to be empty in the first place.
     *
     * NOT_AN_EMPLOYER catches the other half of it: LinkedIn's current-company
     * field carries life states as freely as it carries companies, and one
     * live task read "moved to Retired" with a matching title. Re-engaging
     * someone about their retirement is worse than sending nothing.
     */
    const blocked = reengageBlocker(oldCompany, newCompany);
    if (blocked) return { created: false, reason: blocked };

    const targetStatus = mode === "auto" ? "open" : "draft";

    const title = `${REENGAGE_PREFIX} ${name} moved to ${newCompany}`.slice(0, 240);
    const reasoning =
      `${name} (${p.title ?? "prospect"}) changed companies: ${oldCompany} → ${newCompany}. ` +
      `Job changes are a top meeting-booking trigger — reconnect warmly at the new company to re-open the ` +
      `relationship, and consider the backfill opportunity at ${oldCompany}.`;

    // Whoever pressed Re-engage, else whoever looks after the person. A draft
    // nobody has yet becomes the approver's.
    const owner = opts.byUserId ?? (await prospectOwners(db, workspaceId, [{ id: prospectId, ...p }])).get(prospectId) ?? null;

    await db.insert(tasks).values({
      workspaceId,
      ownerUserId: mode === "auto" ? await recordOwnerOrNotifyUser(workspaceId, owner) : owner,
      title,
      description: reasoning,
      type: "follow_up",
      priority: "high",
      status: targetStatus,
      dueAt: new Date(Date.now() + 2 * 86400000),
      relatedType: "prospect",
      relatedId: prospectId,
      source: "ai",
      aiReasoning: reasoning,
      aiConfidence: 85,
    } as never);

    // Timeline entry so the re-engagement is visible on the prospect + in feeds.
    // Emitted here (the single task-creation path) so the autonomous cron path
    // is observable, not just the manual one. Best-effort — never fail the task.
    try {
      await db.insert(activities).values({
        workspaceId,
        type: "linkedin",
        relatedType: "prospect",
        relatedId: prospectId,
        subject: `Job change detected: ${name} moved to ${newCompany}`.slice(0, 240),
        body: `${reasoning}\n\nA ${targetStatus === "open" ? "live" : "draft"} re-engagement task was created ${opts.force ? "manually" : "automatically"}.`,
        actorUserId: null,
      } as never);
    } catch (e) {
      console.error(`[JobChangeReengage] ws ${workspaceId} activity emit failed:`, (e as Error).message);
    }

    await db
      .update(workspaceSettings)
      .set({ jobChangeAutopilotLastRunAt: new Date() })
      .where(eq(workspaceSettings.workspaceId, workspaceId));

    return { created: true, reason: "created", taskStatus: targetStatus };
  } catch (e) {
    console.error(`[JobChangeReengage] ws ${workspaceId} prospect ${prospectId} failed:`, (e as Error).message);
    return { created: false, reason: "error" };
  }
}

/**
 * Manual "Re-engage" — creates a live re-engagement task on demand from the Job
 * change alerts feed. Looks up the prospect's most recent detected company
 * change, then forces creation (bypassing the Off/Approve/Auto mode gate, but
 * still deduped + capped).
 */
export async function reengageProspectManually(
  workspaceId: number,
  prospectId: number,
  byUserId: number,
): Promise<JobChangeReengageResult> {
  const db = await getDb();
  if (!db) return { created: false, reason: "error" };

  const [row] = await db
    .select({
      fieldName: prospectLinkedinFieldChanges.fieldName,
      oldValue: prospectLinkedinFieldChanges.oldValue,
      newValue: prospectLinkedinFieldChanges.newValue,
    })
    .from(prospectLinkedinFieldChanges)
    .where(and(
      eq(prospectLinkedinFieldChanges.workspaceId, workspaceId),
      eq(prospectLinkedinFieldChanges.prospectId, prospectId),
      eq(prospectLinkedinFieldChanges.changeType, "company_changed"),
      eq(prospectLinkedinFieldChanges.fieldName, "current_company_name"),
    ))
    .orderBy(desc(prospectLinkedinFieldChanges.detectedAt))
    .limit(1);
  if (!row) return { created: false, reason: "no_company_change" };

  const change: DetectedChange = {
    fieldName: "current_company_name",
    changeType: "company_changed",
    priority: "high",
    label: "Company changed",
    oldValue: row.oldValue ?? null,
    newValue: row.newValue ?? null,
  };
  return maybeCreateJobChangeReengagement(workspaceId, prospectId, [change], { force: true, byUserId });
}
