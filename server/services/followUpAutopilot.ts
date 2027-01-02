/**
 * Follow-up Autopilot (MissionForge review E3, step 4): stage-aware drafts,
 * each written once.
 *
 *   meeting   a meeting that took place 2-48 hours ago
 *   proposal  a proposal sent 5-30 days ago that the client hasn't answered
 *   quiet     an open deal with no touch in 21 days (relationship health)
 *
 * Its own Off / Approve / Auto dial (workspace_settings.followUpAutopilotMode):
 *   off       nothing runs
 *   approval  each draft waits in the email review queue; nothing is sent
 *   auto      the draft is sent from the deal owner's own mailbox, through
 *             deliverEmailDraft, so every pause, suppression and cap applies
 *
 * Written once: the key (kind + record + the moment that triggered it) is
 * claimed in follow_up_drafts before anything is written, so no re-run, and
 * no second worker, drafts the same follow-up twice. Never a first contact:
 * every recipient is someone already in a meeting, a proposal or a deal.
 */
import { and, desc, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import { emailDrafts, emailLog, followUpDrafts, meetings, notifications, proposals, workspaceSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { archivedWorkspaceIds } from "../_core/workspaceArchive";
import { printableName } from "@shared/fieldHygiene";
import { heldMeetingStatuses } from "@shared/meetingStatus";
import { contentText, invokeLLM } from "../_core/llm";
import { insertIdOf } from "../_core/insertId";
import { activeOwnerOrNull, workspaceNotifyUserId } from "../_core/activeMembers";
import { findSuppression, recordSuppressionTarget } from "./suppression";
import { inSendWindow } from "./sendWindow";
import { isOutboundPaused } from "./outboundPause";
import { researchUseForRecipient } from "./research/recipient";
import { checkInsAway } from "./checkInHolds";
import { accountsWithOpenDeals, dealRecipient, healthForAccounts } from "./relationshipHealth";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const PER_RUN_CAP = 20;
/** Never follow up with someone emailed in the last three days. */
export const RECENT_EMAIL_DAYS = 3;

export type FollowUpKind = "meeting" | "proposal" | "quiet";
export type Candidate = {
  kind: FollowUpKind; key: string; toEmail: string; toName: string | null; toContactId: number | null;
  ownerUserId: number | null; facts: string; label: string;
};

const INSTRUCTION: Record<FollowUpKind, string> = {
  meeting: "Write a short follow-up to the meeting described: thank them for their time, recap what the facts say was discussed (nothing more), and propose the next step.",
  proposal: "Write a short, friendly follow-up to the proposal described: ask whether they have questions and offer a short call to go through it. Don't restate the proposal or its price.",
  quiet: "Write a short check-in to someone we haven't been in touch with for a while on the deal described: one line of genuine reason to reconnect, from the facts only, and an easy question to answer.",
};

/** Everything due for a follow-up in this workspace now, at most `cap`. */
export async function followUpCandidates(db: Db, workspaceId: number, now = Date.now(), cap = PER_RUN_CAP): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const meets = await db.select().from(meetings)
    .where(and(eq(meetings.workspaceId, workspaceId), inArray(meetings.status, heldMeetingStatuses()),
      isNotNull(meetings.contactEmail), gte(meetings.scheduledAt, new Date(now - 48 * HOUR)), lte(meetings.scheduledAt, new Date(now - 2 * HOUR))))
    .orderBy(desc(meetings.scheduledAt)).limit(cap);
  for (const m of meets) {
    out.push({
      kind: "meeting", key: `meeting:${m.id}`, toEmail: String(m.contactEmail).toLowerCase(), toName: printableName(m.contactName) || null,
      toContactId: m.relatedType === "contact" ? m.relatedId : null, ownerUserId: m.ownerUserId ?? null,
      label: `Meeting follow-up: ${m.title}`,
      facts: `<meeting title="${q(m.title)}" when="${m.scheduledAt ? new Date(m.scheduledAt).toISOString() : ""}" />`,
    });
  }
  const props = await db.select().from(proposals)
    .where(and(eq(proposals.workspaceId, workspaceId), inArray(proposals.status, ["sent", "under_review"]), isNotNull(proposals.clientEmail),
      gte(proposals.sentAt, new Date(now - 30 * DAY)), lte(proposals.sentAt, new Date(now - 5 * DAY))))
    .orderBy(desc(proposals.sentAt)).limit(cap);
  for (const p of props) {
    out.push({
      kind: "proposal", key: `proposal:${p.id}:${p.sentAt ? new Date(p.sentAt).toISOString().slice(0, 10) : ""}`,
      toEmail: String(p.clientEmail).toLowerCase(), toName: p.clientName ?? null, toContactId: p.contactId ?? null, ownerUserId: p.createdBy ?? null,
      label: `Proposal follow-up: ${p.title}`,
      facts: `<proposal title="${q(p.title)}" client="${q(p.clientName)}" sent="${p.sentAt ? new Date(p.sentAt).toISOString().slice(0, 10) : ""}" opened="${p.emailOpenedAt ? "yes" : "unknown"}" />`,
    });
  }
  // Somebody we never wrote to gets no "checking in": the first word is a person's to write (2027-01-02).
  const quiet = (await healthForAccounts(db, workspaceId, await accountsWithOpenDeals(db, workspaceId, 200), now)).filter((h) => h.quiet && h.deal && h.daysSinceTouch != null);
  // Nor does one somebody snoozed or deleted.
  const away = await checkInsAway(db, workspaceId, quiet, now);
  for (const h of quiet.filter((x) => !away.has(x.accountId)).slice(0, cap)) {
    const to = await dealRecipient(db, workspaceId, h);
    if (!to) continue;
    out.push({
      kind: "quiet", key: `quiet:${h.deal!.id}:${new Date(now - h.daysSinceTouch! * DAY).toISOString().slice(0, 10)}`,
      toEmail: to.email, toName: to.name, toContactId: to.id, ownerUserId: h.deal!.ownerUserId,
      label: `Check-in: ${h.accountName}`,
      facts: `<deal name="${q(h.deal!.name)}" stage="${q(h.deal!.stage)}" company="${q(h.accountName)}" days_since_contact="${h.daysSinceTouch}" />`,
    });
  }
  return out.slice(0, cap);
}

const q = (v: unknown) => String(v ?? "").replace(/"/g, "'");

/** Write one candidate's draft. Returns the email_drafts id, or null when it was skipped. */
export async function writeFollowUpDraft(db: Db, workspaceId: number, c: Candidate, now = Date.now()): Promise<{ draftId: number | null; skipped?: string }> {
  // Claim the key first: a second run or worker finds it taken and stops
  // (the unique index on workspaceId + key turns a race into an error here).
  const [taken] = await db.select({ id: followUpDrafts.id }).from(followUpDrafts)
    .where(and(eq(followUpDrafts.workspaceId, workspaceId), eq(followUpDrafts.key, c.key))).limit(1);
  if (taken) return { draftId: null, skipped: "already drafted" };
  try {
    await db.insert(followUpDrafts).values({ workspaceId, key: c.key, kind: c.kind } as never);
  } catch {
    return { draftId: null, skipped: "already drafted" };
  }
  // Both stop lists. These are customers and open deals, so their company's
  // domain doesn't count. A failed check still drafts: a person approves the
  // draft, and sending it asks again.
  const stopped = await recordSuppressionTarget(workspaceId, { relatedType: c.toContactId ? "contact" : null, relatedId: c.toContactId ?? null, email: c.toEmail })
    .then((who) => findSuppression(workspaceId, who, "email", { domain: false })).catch(() => null);
  if (stopped) return { draftId: null, skipped: "suppressed" };
  const [recent] = await db.select({ id: emailLog.id }).from(emailLog)
    .where(and(eq(emailLog.workspaceId, workspaceId), eq(emailLog.toEmail, c.toEmail), gte(emailLog.sentAt, new Date(now - RECENT_EMAIL_DAYS * DAY)))).limit(1);
  if (recent) return { draftId: null, skipped: "emailed recently" };

  const res = await invokeLLM({
    task: "outreach",
    workspaceId,
    sendersBrand: true,
    research: await researchUseForRecipient(workspaceId, "reply", { contactId: c.toContactId ?? null }, [c.toEmail]).catch(() => undefined),
    max_tokens: 600,
    messages: [
      { role: "system", content: `${INSTRUCTION[c.kind]} Use only the facts given; never invent what was said, a result, a price or a date. Plain text. First line: "Subject: ..." then a blank line, then the body. Address them by first name if known. Sign off without a name.` },
      { role: "user", content: `${c.facts}\n<recipient name="${q(c.toName)}" />` },
    ],
  });
  const text = contentText((res as any)?.choices?.[0]?.message?.content).trim();
  const m = /^subject:\s*(.+)\n+([\s\S]+)$/i.exec(text);
  const subject = (m?.[1] ?? c.label).trim().slice(0, 240);
  const body = (m?.[2] ?? text).trim();
  if (!body) return { draftId: null, skipped: "empty draft" };
  const ins = await db.insert(emailDrafts).values({
    workspaceId, subject, body, toEmail: c.toEmail, toContactId: c.toContactId, status: "pending_review",
    aiGenerated: true, aiPrompt: `follow_up:${c.kind}`, tone: "follow_up", createdByUserId: c.ownerUserId,
  } as never);
  const draftId = insertIdOf(ins);
  await db.update(followUpDrafts).set({ draftId } as never).where(and(eq(followUpDrafts.workspaceId, workspaceId), eq(followUpDrafts.key, c.key)));
  return { draftId };
}

/**
 * One run for one workspace. Approval leaves every draft for review and
 * tells the owner; Auto sends each from the owner's own mailbox.
 *
 * Auto keeps the workspace's send window, as every other automatic email does
 * (2026-12-24; it ran every hour, nights and weekends included): outside it
 * nothing is written, and the next run inside it does. A draft Auto could not
 * send waits for review, and the owner is told; it used to wait unseen.
 */
export type DeliverDraft = (p: { workspaceId: number; userId: number; draftId: number }) => Promise<unknown>;

export async function runFollowUpAutopilot(workspaceId: number, mode: "approval" | "auto", deps: { deliver?: DeliverDraft } = {}): Promise<{ drafted: number; sent: number; skipped: number; held: number }> {
  const db = await getDb();
  const out = { drafted: 0, sent: 0, skipped: 0, held: 0 };
  if (!db) return out;
  if (mode === "auto" && !(await isOutboundPaused(workspaceId)) && !(await inSendWindow(workspaceId))) return out;
  for (const c of await followUpCandidates(db, workspaceId)) {
    try {
      const { draftId } = await writeFollowUpDraft(db, workspaceId, c);
      if (!draftId) { out.skipped++; continue; }
      out.drafted++;
      const owner = await activeOwnerOrNull(workspaceId, c.ownerUserId);
      let unsent = "";
      if (mode === "auto" && owner && deps.deliver) {
        try {
          await deps.deliver({ workspaceId, userId: owner, draftId });
          out.sent++;
          continue;
        } catch (e) {
          out.held++;
          unsent = ` It was not sent automatically: ${(e as Error)?.message ?? e}`;
        }
      }
      const notify = owner ?? (await workspaceNotifyUserId(workspaceId));
      if (notify) {
        await db.insert(notifications).values({
          workspaceId, userId: notify, kind: "approval_request",
          title: `${c.label}: a draft is ready to review`.slice(0, 240),
          body: `To ${c.toName || c.toEmail}. Nothing is sent until you approve it.${unsent}`.slice(0, 500),
          relatedType: "email_draft", relatedId: draftId,
        } as never);
      }
    } catch (e) {
      out.skipped++;
      console.warn(`[followUpAutopilot] ${c.key}:`, (e as Error).message);
    }
  }
  await db.update(workspaceSettings).set({ followUpAutopilotLastRunAt: new Date() } as never).where(eq(workspaceSettings.workspaceId, workspaceId));
  return out;
}

/** Every workspace whose dial is on. */
export async function runFollowUpAutopilotAllWorkspaces(deliver: DeliverDraft): Promise<{ workspaces: number; drafted: number }> {
  const db = await getDb();
  if (!db) return { workspaces: 0, drafted: 0 };
  const on = await db.select({ workspaceId: workspaceSettings.workspaceId, mode: workspaceSettings.followUpAutopilotMode }).from(workspaceSettings)
    .where(inArray(workspaceSettings.followUpAutopilotMode, ["approval", "auto"]));
  let drafted = 0;
  const archivedWs = await archivedWorkspaceIds();
  for (const w of on) {
    if (archivedWs.has(w.workspaceId)) continue; // archived workspaces are frozen
    const r = await runFollowUpAutopilot(w.workspaceId, w.mode as "approval" | "auto", { deliver }).catch(() => ({ drafted: 0 }));
    drafted += r.drafted;
  }
  return { workspaces: on.length, drafted };
}
