/**
 * Reply Classifier — autonomous inbound-reply handling behind /v2/conversations.
 *
 * The inbound poller stores replies in `email_replies` and pauses the sequence,
 * but never reads them. This engine closes the loop: it classifies each reply
 * with the 8-class taxonomy from docs/specs/email-activity-reply-classification.md
 * (via the shared invokeLLM) and, on a positive reply, AUTONOMOUSLY creates a
 * meeting proposal (reusing createMeetingProposal) — so an interested reply turns
 * into a booked-meeting candidate with no human step.
 *
 * Autonomy modes (workspace_settings.conversationAutopilotMode):
 *   off      — never runs.
 *   approval — AI classifies replies + suggests actions; a human applies them.
 *   auto     — AI classifies AND executes the per-class action automatically.
 */
import { archivedWorkspaceIds } from "../_core/workspaceArchive";
import { activeOwnerOrNull } from "../_core/activeMembers";
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { cancelWakeForReply } from "./replierEnrollments";
import { isAutomaticReply } from "@shared/automaticReply";
import { AUTO_REPLY_CLASS, genuineReplyScope, notAnAwayNote } from "./replyScope";
import { filedAsAutomatic } from "./automaticReply";
import { newAddresses, saysTheyLeft } from "./namedInReply";
import { inviteAnswerOf } from "./inviteAnswers";
import { affectedRowsOf } from "../_core/claim";
import { dealFromInterest } from "./interestDeal";
import { askedRef, hasAnswerTask, QUESTION_CLASS } from "./questionTask";
import { inviteStep, type InviteAnswer } from "@shared/inviteAnswer";
import { replyText } from "./emailText";
import { areSuppressionList, emailReplies, emailSuppressions, enrollments, prospects, tasks, unipileAccounts, unipileMessages, workspaceSettings } from "../../drizzle/schema";
import { activeTaskStatuses } from "@shared/taskStatus";
import { inSendWindow } from "./sendWindow";
import { getDb } from "../db";
import { invokeLLM, contentText } from "../_core/llm";
import { refFromRelated, researchUseFor } from "./research/recipient";
import { humanizeAiCopy } from "./humanCopy";
import { createMeetingProposal } from "./meetingScheduler";
import { sendWorkspaceEmail } from "../emailDelivery";
import { resolveBookingUrl } from "../mergeVars";
import { sendMessage } from "../lib/unipile";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { describeSuppression, findSuppression, normaliseAreSuppression, normalizeLinkedinUrl, recordSuppressionTarget, suppressionPersonId, type SuppressionTarget } from "./suppression";
import { resumeAreProspectAfterAutoReply } from "./are/stepHold";
import { escapeHtml } from "@shared/escapeHtml";
import { startOfWorkspaceDay } from "./workspaceTimezone";

export const REPLY_CLASSES = [
  "willing_to_meet",
  "follow_up_question",
  "person_referral",
  "out_of_office",
  "already_left_company_or_not_right_person",
  "not_interested",
  "unsubscribe",
  "none_of_the_above",
] as const;
const SENTIMENTS = ["positive", "neutral", "negative", "objection"];

export interface ReplyClassification {
  replyClass: string;
  sentiment: string;
  confidence: number;
  reasoning: string;
  suggestedReply: string;
  /** YYYY-MM-DD the sender said they are back, or "" — out_of_office only. */
  returnsAt: string;
}

function truncate(s: string | null | undefined, n: number): string {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
}

const escHtml = escapeHtml; // one escaper — @shared/escapeHtml

/** A bare calendar answer says one thing. The rest of the email is our own invite, which the model read as theirs. */
const BARE_ANSWER: Record<InviteAnswer["kind"], ReplyClassification> = {
  declined: { replyClass: "not_interested", sentiment: "negative", confidence: 100, reasoning: "They declined the calendar invite and wrote nothing with it.", suggestedReply: "", returnsAt: "" },
  accepted: { replyClass: "willing_to_meet", sentiment: "positive", confidence: 100, reasoning: "They accepted the calendar invite.", suggestedReply: "", returnsAt: "" },
  tentative: { replyClass: "none_of_the_above", sentiment: "neutral", confidence: 100, reasoning: "They answered maybe to the calendar invite.", suggestedReply: "", returnsAt: "" },
};

/** Classify a single reply and persist the classification. Returns it (or null). */
export async function classifyReply(workspaceId: number, reply: any): Promise<ReplyClassification | null> {
  const db = await getDb();
  if (!db) return null;

  const body = truncate(replyText(reply), 2000);
  const prompt = `You are a B2B sales reply analyser. Classify this inbound email reply and draft a suggested response. Return JSON only.

From: ${reply.fromName ?? ""} <${reply.fromEmail}>
Subject: ${reply.subject ?? "(none)"}
Received: ${(() => { const d = new Date(reply.receivedAt); return isNaN(d.getTime()) ? "(unknown)" : d.toISOString().slice(0, 10); })()}
Body: ${body || "(empty)"}

Classes (pick exactly one):
- willing_to_meet: wants to meet / positive interest
- follow_up_question: asking a question, needs a reply
- person_referral: points you to someone else
- out_of_office: auto-reply / away
- already_left_company_or_not_right_person: wrong person or has left
- not_interested: explicit no
- unsubscribe: opt-out request
- none_of_the_above: unclear

Return: {
  "replyClass": "<one of the classes above>",
  "sentiment": "positive|neutral|negative|objection",
  "confidence": <integer 0-100>,
  "reasoning": "<one sentence>",
  "suggestedReply": "<a short, professional reply the rep could send as it stands: no signature, and nothing in brackets left to fill in>",
  "returnsAt": "<YYYY-MM-DD if and only if this is an out-of-office auto-reply stating a return date, resolved against Received above; otherwise an empty string>"
}`;

  let cls: ReplyClassification = { replyClass: "none_of_the_above", sentiment: "neutral", confidence: 50, reasoning: "", suggestedReply: "", returnsAt: "" };
  const invite = inviteAnswerOf(reply);
  if (invite && !invite.note) cls = BARE_ANSWER[invite.kind];
  else try {
    const res = await invokeLLM({
      task: "replies",
      sendersBrand: true,
      research: await researchUseFor(workspaceId, "reply", {
        prospectQueueId: reply.prospectQueueId ?? null,
        prospectId: reply.prospectId ?? null,
        contactId: reply.contactId ?? null,
        leadId: reply.leadId ?? null,
        accountId: reply.accountId ?? null,
      }),
      messages: [{ role: "user", content: prompt }],
      // outputSchema forces valid JSON for Anthropic (see taskAutopilot note).
      outputSchema: {
        name: "reply_classification",
        schema: {
          type: "object",
          properties: {
            replyClass: { type: "string", enum: [...REPLY_CLASSES] },
            sentiment: { type: "string", enum: [...SENTIMENTS] },
            confidence: { type: "integer" },
            reasoning: { type: "string" },
            suggestedReply: { type: "string" },
            returnsAt: { type: "string" },
          },
          required: ["replyClass", "sentiment", "confidence", "reasoning", "suggestedReply", "returnsAt"],
        },
      },
      max_tokens: 500,
      workspaceId,
    });
    const parsed = JSON.parse(contentText(res.choices?.[0]?.message?.content) || "{}");
    cls = {
      replyClass: (REPLY_CLASSES as readonly string[]).includes(parsed.replyClass) ? parsed.replyClass : "none_of_the_above",
      sentiment: SENTIMENTS.includes(parsed.sentiment) ? parsed.sentiment : "neutral",
      confidence: Math.max(0, Math.min(100, Math.round(Number(parsed.confidence ?? 50)) || 50)),
      reasoning: String(parsed.reasoning ?? "").slice(0, 500),
      suggestedReply: humanizeAiCopy(String(parsed.suggestedReply ?? "").slice(0, 2000)),
      // Grounded extraction: the exact shape or nothing. Date.parse over free
      // text ("back next Monday") invents a date, and this one decides when we
      // start mailing a person again — a wrong one is a send at a wrong time.
      returnsAt: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.returnsAt ?? "")) ? String(parsed.returnsAt) : "",
    };
  } catch (e) {
    console.error(`[ReplyClassifier] LLM classify failed for reply ${reply.id}:`, e);
  }
  if (isAutomaticReply(reply.subject)) cls = filedAsAutomatic(cls, reply);

  const stored = await db.update(emailReplies).set({
    replyClass: cls.replyClass,
    sentiment: cls.sentiment,
    classConfidence: cls.confidence,
    classReasoning: cls.reasoning || null,
    suggestedReply: cls.suggestedReply || null,
    oooReturnsAt: cls.returnsAt ? new Date(cls.returnsAt + "T09:00:00Z") : null,
    classifiedAt: new Date(),
  } as never).where(and(eq(emailReplies.id, reply.id), ...(reply.classifiedAt ? [] : [isNull(emailReplies.classifiedAt)])));

  // Sorted for the first time, and by nobody else meanwhile: interest may start the deal, where that is switched on.
  if (!reply.classifiedAt && affectedRowsOf(stored) === 1) {
    try { await dealFromInterest(db, workspaceId, reply, cls.replyClass); }
    catch (e) { console.error(`[ReplyClassifier] no deal started from reply ${reply.id}:`, (e as Error).message); }
  }

  // The person wrote, so an earlier out-of-office no longer restarts their
  // sequence. Here, where the label is stored, and not on arrival: only the
  // label says it wasn't the auto-responder again. In every mode, because a
  // rep who never presses Apply must not have the sequence wake either.
  if (cls.replyClass !== AUTO_REPLY_CLASS) await cancelWakeForReply(db, workspaceId, reply);

  // "I am no longer with …": their address is set aside now, in every mode,
  // for the same reason. It only ever holds mail back.
  try {
    const { noteLeaver } = await import("./referralHandler");
    await noteLeaver(workspaceId, { ...reply, replyClass: cls.replyClass });
  } catch (e) {
    console.error(`[ReplyClassifier] noting a leaver failed for reply ${reply.id}:`, e);
  }

  return cls;
}

/** Has this person written to us themselves since this out-of-office? */
async function wroteSince(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, reply: { fromEmail: string; receivedAt: Date | string }): Promise<boolean> {
  const [later] = await db.select({ id: emailReplies.id }).from(emailReplies).where(and(
    eq(emailReplies.workspaceId, workspaceId),
    eq(emailReplies.fromEmail, reply.fromEmail),
    gt(emailReplies.receivedAt, new Date(reply.receivedAt)),
    isNotNull(emailReplies.replyClass),
    genuineReplyScope(),
    notAnAwayNote(),
  )).limit(1);
  return !!later;
}

function replyRelated(reply: any): { relatedType: string | null; relatedId: number | null } {
  if (reply.contactId) return { relatedType: "contact", relatedId: reply.contactId };
  if (reply.leadId) return { relatedType: "lead", relatedId: reply.leadId };
  if (reply.accountId) return { relatedType: "account", relatedId: reply.accountId };
  return { relatedType: null, relatedId: null };
}

async function createReplyTask(db: any, workspaceId: number, reply: any, title: string, priority: string, type = "follow_up", description?: string, autoSource?: string) {
  const rel = replyRelated(reply);
  // reply.userId is whoever's mailbox received it, read from a row that may
  // predate their offboarding — a task owned by a leaver looks handled and
  // never is. Unowned beats mis-owned (see _core/activeMembers).
  const ownerUserId = await activeOwnerOrNull(workspaceId, reply.userId);
  await db.insert(tasks).values({
    workspaceId,
    title,
    // The reply's OWN words when the caller passes them — a referral task
    // whose description was just "Re: <subject>" forced the rep back into
    // Conversations to find who was actually named (2026-09-20).
    description: description ?? (reply.subject ? `Re: ${reply.subject}` : null),
    type,
    priority,
    status: "open",
    dueAt: new Date(Date.now() + 86400000),
    ownerUserId,
    relatedType: rel.relatedType,
    relatedId: rel.relatedId,
    source: "ai",
    autoSource: autoSource ?? null,
  } as never);
}

const LEFT_CLASS = "already_left_company_or_not_right_person";
export const OOO_DEFAULT_DAYS = 7;
export const OOO_MAX_DAYS = 90;
/** Max consecutive OOO snoozes for one sender before we stop probing them. */
export const OOO_MAX_SNOOZES = 3;

/**
 * When a snoozed enrollment may resume. Absent/invalid/past date → receivedAt
 * + 7d; hard cap +90d; never sooner than now + 12h.
 *
 * The floor is the part that matters: a return date already past (a backlog
 * classified two weeks late, or a robot that quotes yesterday) would resume
 * straight back into the same auto-responder. Hour-of-day is irrelevant — the
 * engine's send window + weekend gate decide the actual moment.
 */
export function oooResumeAt(returnsAt: string | Date | null | undefined, receivedAt: Date, now: Date = new Date()): Date {
  const base = receivedAt instanceof Date && !isNaN(receivedAt.getTime()) ? receivedAt : now;
  const fallback = new Date(base.getTime() + OOO_DEFAULT_DAYS * 86400000);
  const cap = new Date(base.getTime() + OOO_MAX_DAYS * 86400000);
  const floor = new Date(now.getTime() + 12 * 3600000);
  let at = fallback;
  // Date as well as string: on the approval path the row is re-read from
  // mysql, so email_replies.oooReturnsAt arrives as a Date. A string-only
  // check silently threw that away and every approved OOO took the fallback.
  let parsed: Date | null = null;
  if (returnsAt instanceof Date) parsed = returnsAt;
  else if (typeof returnsAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(returnsAt)) parsed = new Date(returnsAt + "T09:00:00Z");
  if (parsed && !isNaN(parsed.getTime()) && parsed.getTime() > base.getTime()) at = parsed;
  if (at.getTime() > cap.getTime()) at = cap;
  if (at.getTime() < floor.getTime()) at = floor;
  return at;
}

/**
 * The enrollment ids inboundReplyPoller paused for THIS reply (migration 0181).
 * The string branch is not defensive padding: some mysql2 configurations hand
 * a json column back as text.
 */
export function pausedIdsOf(reply: any): number[] {
  const raw = reply?.pausedEnrollmentIds;
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? (() => { try { return JSON.parse(raw); } catch { return []; } })()
      : [];
  return (Array.isArray(arr) ? arr : [])
    .map((n: any) => Number(n))
    .filter((n: number) => Number.isFinite(n) && n > 0);
}

/**
 * Execute the per-class action for a classified reply. Returns the action name.
 * `byUser` distinguishes an autopilot run from a rep clicking "Apply".
 */
export async function applyReplyAction(workspaceId: number, reply: any, byUser: boolean): Promise<string> {
  const db = await getDb();
  if (!db) return "none";
  // An automatic "I am no longer with …" is no away note: nobody comes back.
  const cls = reply.replyClass === AUTO_REPLY_CLASS && saysTheyLeft(replyText(reply), reply.fromName) ? LEFT_CLASS : (reply.replyClass as string);
  const name = reply.fromName || reply.fromEmail;
  const rel = replyRelated(reply);
  let action = "none";
  let meetingId: number | null = null;
  /** The reply still needs its answer, whatever was filed about it. */
  let waits = false;

  // A real reply while someone is OOO-snoozed must cancel the pending resume.
  // The poller's re-pause matches status='active' only, so it is a no-op on an
  // already-paused row and cannot clear this. Without it the sweep would
  // restart outreach into a live conversation — the worst outcome of 0181.
  if (cls !== "out_of_office") {
    const stale = pausedIdsOf(reply);
    if (stale.length > 0) {
      await db.update(enrollments).set({ resumeAt: null } as never).where(and(
        eq(enrollments.workspaceId, workspaceId),
        eq(enrollments.status, "paused"),
        inArray(enrollments.id, stale),
      ));
    }
  }

  // Their calendar's answer to an invite we sent. A yes is no request for a
  // second meeting: it used to get another proposal, and on Auto a booking link.
  const invite = inviteAnswerOf(reply);
  const step = inviteStep(invite, cls);
  if (step === "nothing") action = `invite_${invite!.kind}`;
  else if (step === "read") {
    await createReplyTask(db, workspaceId, reply, `Read ${name}'s note on the invite (${invite!.kind === "tentative" ? "maybe" : invite!.kind})`, "normal", "follow_up", invite!.note!);
    action = "task_created";
  } else switch (cls) {
    case "willing_to_meet": {
      meetingId = await createMeetingProposal(workspaceId, {
        // Same active-membership rule as createReplyTask: never propose a
        // meeting owned by someone who left the workspace.
        ownerUserId: await activeOwnerOrNull(workspaceId, reply.userId),
        relatedType: rel.relatedType,
        relatedId: rel.relatedId,
        name,
        email: reply.fromEmail,
        descriptor: `replied with interest: "${truncate(replyText(reply), 200)}"`,
        source: "inbound",
      });
      action = "meeting_proposed";
      // AUTO mode only (byUser=false): reply to the interested prospect with the
      // rep's booking link so they self-book immediately — converting the
      // highest-intent moment into a booked meeting with no human step. In
      // approval mode a rep sends it. Best-effort: falls back to proposal + task.
      let bookingLinkSent = false;
      let bookingLinkHeld = false;
      if (!byUser && reply.fromEmail) {
        if (!(await inSendWindow(workspaceId))) {
          // Outside the workspace send window (owner ask 2026-09-25): held,
          // not dropped. sendHeldBookingLinks sends it once the window opens.
          await db.update(emailReplies).set({ bookingLinkPendingAt: new Date() } as never)
            .where(eq(emailReplies.id, reply.id));
          bookingLinkHeld = true;
        } else {
          try {
            bookingLinkSent = await sendBookingLinkEmail(workspaceId, reply);
          } catch (e) {
            console.error(`[ReplyClassifier] booking-link auto-reply failed for reply ${reply.id}:`, e);
          }
        }
      }
      if (bookingLinkSent) action = "booking_link_sent";
      await createReplyTask(
        db, workspaceId, reply,
        bookingLinkSent ? `Booking link sent — ${name} (awaiting self-book)`
          : bookingLinkHeld ? `Meeting requested — ${name} (booking link goes out when the send window opens)`
          : `Meeting requested — ${name}`,
        "high", "meeting_prep",
      );
      break;
    }
    case QUESTION_CLASS:
      // Filed once, and not handled by it: nobody has answered them yet (questionTask.ts).
      if (!(await hasAnswerTask(db, workspaceId, "reply", reply.id))) {
        await createReplyTask(db, workspaceId, reply, `Answer ${name}'s question`, "high", "manual_email", undefined, askedRef("reply", reply.id));
      }
      action = "task_created";
      waits = true;
      break;
    case "person_referral": {
      // Follow through (2026-09-20): create the referred person in People
      // and draft the intro for review — what the Help Center always said
      // happens. Best-effort: any failure degrades to the task alone.
      let outcome = "";
      try {
        const { handleReferralReply, noteLeaver } = await import("./referralHandler");
        const left = await noteLeaver(workspaceId, reply);
        const r = await handleReferralReply(workspaceId, reply);
        outcome = `${r.detail}${left ? `. ${name} has left, and is no longer written to` : ""}`;
        action = r.handled ? (r.draftId ? "referral_drafted" : "referral_person_created") : "task_created";
      } catch (e) {
        console.error(`[ReplyClassifier] referral handling failed for reply ${reply.id}:`, e);
        action = "task_created";
      }
      const refSnippet = truncate(replyText(reply), 240);
      await createReplyTask(
        db, workspaceId, reply,
        action === "referral_drafted" ? `Referral from ${name} — review the intro draft` : `Referral from ${name}`,
        "normal", "crm_update",
        `${outcome ? `${outcome}.\n` : ""}They wrote: "${refSnippet}"`,
      );
      break;
    }
    case "already_left_company_or_not_right_person": {
      // Flag departed (never delete) so views can filter; the linked
      // person's LinkedIn daily check surfaces the new role, which feeds
      // Job Change re-engagement (2026-09-20).
      let wpOutcome = "";
      try {
        const { addSuccessors, handleWrongPersonReply, noteLeaver } = await import("./referralHandler");
        const w = await handleWrongPersonReply(workspaceId, reply);
        const left = await noteLeaver(workspaceId, reply);
        wpOutcome = w.handled || !left ? w.detail : "their address is set aside, so no campaign or sequence writes to it";
        if (w.handled || left) action = "contact_flagged_departed";
        const next = await addSuccessors(workspaceId, reply);
        if (next.added.length) wpOutcome += `. They named ${next.added.join(" and ")}, now in People`;
        if (next.unnamed.length) wpOutcome += `. They gave another address: ${next.unnamed.map((n) => n.email).join(", ")}`;
      } catch (e) {
        console.error(`[ReplyClassifier] wrong-person handling failed for reply ${reply.id}:`, e);
      }
      if (action !== "contact_flagged_departed") action = "task_created";
      const wpSnippet = truncate(replyText(reply), 240);
      await createReplyTask(
        db, workspaceId, reply,
        `Re-verify contact — ${name} may have left`,
        "normal", "crm_update",
        `${wpOutcome ? `${wpOutcome}.\n` : ""}They wrote: "${wpSnippet}"`,
      );
      break;
    }
    case "not_interested":
      await createReplyTask(db, workspaceId, reply, `${name} not interested — review`, "low", "follow_up");
      action = "marked";
      break;
    case "unsubscribe":
      // Check-then-insert: email_suppressions' (workspaceId,email,reason) index is
      // NOT unique, so ON DUPLICATE KEY wouldn't dedupe — avoid duplicate rows.
      try {
        const [existing] = await db.select({ id: emailSuppressions.id }).from(emailSuppressions)
          .where(and(
            eq(emailSuppressions.workspaceId, workspaceId),
            // Same normalisation as the insert below — a check against the raw
            // From header looks for a form that is never stored, so it misses
            // and re-inserts on every subsequent opt-out reply.
            eq(emailSuppressions.email, normalizeSuppressionEmail(reply.fromEmail)),
            eq(emailSuppressions.reason, "unsubscribe"),
          ));
        if (!existing) {
          await db.insert(emailSuppressions).values({
            workspaceId,
            // Raw inbound From header — normalise before storing.
            email: normalizeSuppressionEmail(reply.fromEmail),
            reason: "unsubscribe",
            draftId: reply.draftId ?? null,
            contactId: reply.contactId ?? null,
            // The person who asked (F7): the reply's People match, the
            // contact's People link, else the People row with that address.
            prospectId: await suppressionPersonId(workspaceId, {
              reason: "unsubscribe", prospectId: (reply as { prospectId?: number | null }).prospectId ?? null,
              contactId: reply.contactId ?? null, email: reply.fromEmail,
            }),
            notes: "Auto-suppressed from inbound reply classification",
          } as never);
        }
      } catch (e) { console.error(`[ReplyClassifier] suppression insert failed:`, e); }
      action = "suppressed";
      break;
    case "out_of_office": {
      // "Use my new address from now on": resuming would write to the old one
      // again. They stay paused, whatever day an earlier note gave, and
      // somebody is asked to put it right.
      const moved = (await newAddresses(db, workspaceId, [reply])).get(reply.id);
      if (moved) {
        await cancelWakeForReply(db, workspaceId, reply);
        const title = `Change ${truncate(name, 120)}'s email address: their automatic reply gives a new one`;
        const [asked] = await db.select({ id: tasks.id }).from(tasks)
          .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.source, "ai"), inArray(tasks.status, activeTaskStatuses()), eq(tasks.title, title))).limit(1);
        if (!asked) {
          await createReplyTask(db, workspaceId, reply, title, "normal", "crm_update",
            `They say to write to ${moved}. Change it on their page, then resume them: until then nothing more goes to ${reply.fromEmail}.`, `address:${reply.id}`);
        }
        action = "address_task";
        break;
      }
      // The inbound poller pauses EVERY active enrollment for this person the
      // moment any reply lands — before anything knows it was a robot. Until
      // 0181 those people never came back: processEnrollments only ever
      // selects status='active', so an away-message ended the outreach
      // permanently. Schedule exactly the rows THIS reply paused; a rep's own
      // pause, and one an older genuine reply stopped, are not ours to undo.
      const ids = pausedIdsOf(reply);
      // Bound the loop: resume → next step drafts → auto-send dispatches →
      // the robot replies again → paused → snoozed again, and every cycle also
      // bumps campaigns.totalReplied in the poller. Four polite probes is
      // persistence; an unbounded loop is a machine talking to a machine.
      // The campaign prospect this reply came from, if any (migration 0174).
      const queueId: number | null = reply.prospectQueueId ?? null;
      let snoozesSoFar = 0;
      if (ids.length > 0 || queueId) {
        const [prior] = await db.select({ n: sql<number>`count(*)` }).from(emailReplies).where(and(
          eq(emailReplies.workspaceId, workspaceId),
          eq(emailReplies.fromEmail, reply.fromEmail),
          eq(emailReplies.replyClass, "out_of_office"),
          eq(emailReplies.autoActionTaken, "ooo_snoozed"),
          genuineReplyScope(),
        ));
        snoozesSoFar = Number(prior?.n ?? 0);
      }
      // Newest is read first, and a rep may press Apply days later: once the
      // person has written themselves, this old notice restarts nothing.
      const maySnooze = snoozesSoFar < OOO_MAX_SNOOZES && !((ids.length > 0 || queueId) && (await wroteSince(db, workspaceId, reply)));
      if (ids.length > 0 && maySnooze) {
        const at = oooResumeAt(reply.oooReturnsAt, new Date(reply.receivedAt));
        // status='paused' is load-bearing: in approval mode a rep may click
        // Apply days later, having already resumed or exited the row by hand.
        await db.update(enrollments).set({ resumeAt: at } as never).where(and(
          eq(enrollments.workspaceId, workspaceId),
          eq(enrollments.status, "paused"),
          inArray(enrollments.id, ids),
        ));
        action = "ooo_snoozed";
      } else {
        // Nothing this reply paused (legacy row, replyDetection off, no
        // enrollment), or the probe budget is spent — leave it paused.
        action = "ooo_noted";
      }
      // The Revenue Engine's twin (audit 2026-10-20, A1): processSignal marked
      // the campaign prospect replied and held their steps the moment the
      // reply landed, before anything knew it was a robot. An auto-responder
      // releases them from the return date, within the same probe budget.
      if (queueId && maySnooze) {
        const back = oooResumeAt(reply.oooReturnsAt, new Date(reply.receivedAt));
        if (await resumeAreProspectAfterAutoReply(db, workspaceId, queueId, back)) action = "ooo_snoozed";
      }
      break;
    }
    default:
      action = "none";
  }

  if (action !== "none") {
    await db.update(emailReplies).set({
      autoActionTaken: action,
      meetingId: meetingId,
      ...(waits ? {} : { handledAt: new Date(), handledBy: byUser ? "user" : "ai" }),
    } as never).where(eq(emailReplies.id, reply.id));
  }
  return action;
}

async function socialTask(db: any, workspaceId: number, msg: any, ownerUserId: number | null, title: string, priority: string, type: string, autoSource?: string) {
  const rel = msg.linkedContactId ? { t: "contact", i: msg.linkedContactId } : msg.linkedLeadId ? { t: "lead", i: msg.linkedLeadId } : { t: null, i: null };
  await db.insert(tasks).values({
    workspaceId, title, description: msg.text ? String(msg.text).slice(0, 240) : null,
    type, priority, status: "open", dueAt: new Date(Date.now() + 86400000),
    ownerUserId: ownerUserId ?? null, relatedType: rel.t, relatedId: rel.i, source: "ai", autoSource: autoSource ?? null,
  } as never);
}

/** Who sent this message: the contact or lead it is linked to, and the profile we wrote to. */
async function socialSender(workspaceId: number, msg: any): Promise<SuppressionTarget> {
  const who = await recordSuppressionTarget(workspaceId, {
    relatedType: msg.linkedContactId ? "contact" : msg.linkedLeadId ? "lead" : null,
    relatedId: msg.linkedContactId ?? msg.linkedLeadId ?? null,
  });
  const db = await getDb();
  if (db && String(msg.provider ?? "").toLowerCase() === "linkedin") {
    const { socialReplyProfileUrls } = await import("../sequenceEngine");
    const urls = await socialReplyProfileUrls({ workspaceId, chatId: msg.chatId, senderProviderId: msg.senderProviderId ?? null });
    if (urls.length) {
      // The People row with that profile, so the opt-out holds at any address they have.
      if (!who.personId) {
        const [p] = await db.select({ id: prospects.id, email: prospects.email }).from(prospects)
          .where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.linkedinUrl, urls))).limit(1);
        if (p) { who.personId = p.id; who.email = who.email ?? p.email; }
      }
      who.linkedinUrl = who.linkedinUrl ?? urls[0];
    }
  }
  return who;
}

/**
 * "Stop contacting me", said in a LinkedIn message: the person goes on the
 * do-not-contact list, which every sender on every channel asks. The label
 * was written and nothing else (sweep 2026-12-12), while the same words in an
 * email had always suppressed them and the help said both did.
 *
 * Who they are: the contact or lead the conversation is linked to, and the
 * profile we wrote to. Returns false when that can't be tied to anyone we
 * would contact again, so the caller can ask a person to do it. Throws nothing.
 */
async function suppressSocialSender(workspaceId: number, msg: any): Promise<boolean> {
  try {
    const db = await getDb();
    if (!db) return false;
    const who = await socialSender(workspaceId, msg);
    const profile = normalizeLinkedinUrl(who.linkedinUrl);
    if (!who.email && !profile && !who.personId) return false;
    // LinkedIn's internal member id and nothing else: recorded, but our records
    // hold the public profile name, so no later check would recognise them.
    const unknownMember = !who.email && !who.personId && /^in\/aco[a-z0-9_-]{10,}$/i.test(profile ?? "");
    if (!who.personId) who.personId = await suppressionPersonId(workspaceId, { reason: "unsubscribe", email: who.email });
    // Already stopped everywhere: nothing to add. Not by company domain, which is about the company.
    if (await findSuppression(workspaceId, who, "any", { domain: false })) return !unknownMember;
    await db.insert(areSuppressionList).values(normaliseAreSuppression({
      workspaceId, email: who.email ?? null, linkedinUrl: who.linkedinUrl ?? null, companyDomain: null,
      reason: "unsubscribe" as const, prospectId: who.personId ?? null,
    }) as never);
    return !unknownMember;
  } catch (e) {
    console.error(`[SocialClassifier] opt-out from message ${msg.id} was not recorded:`, e);
    return false;
  }
}

/**
 * Classify + act on ONE inbound social (LinkedIn/WhatsApp/…) message — the
 * Conversation Autopilot's social channel. Mirrors the email-reply flow: a
 * "willing_to_meet" message spawns a meeting proposal, owned by the rep whose
 * OWN connected account received it (ownerUserId). Called from the messaging
 * webhook only when the workspace's conversationAutopilotMode != 'off'.
 *
 * `outreachTier` is the webhook's already-resolved answer to "did we start
 * this conversation?" — passed in so the three lookups run once per message,
 * re-derived here when a caller omits it.
 */
export async function classifyAndHandleSocialMessage(
  workspaceId: number,
  msg: any,
  ownerUserId: number | null,
  mode: "approval" | "auto" = "auto",
  outreachTier: string | null = null,
): Promise<string> {
  const db = await getDb();
  if (!db) return "none";
  const { resolveSocialOutreachScope, socialAutopilotMaySend } = await import("./replyScope");
  const tier = outreachTier ?? (await resolveSocialOutreachScope(db, {
    workspaceId, chatId: msg.chatId, senderProviderId: msg.senderProviderId,
  })).tier;
  // Not our conversation: stored and readable, but the model never sees it and
  // nothing is ever sent on its behalf. Re-checked here rather than trusted
  // from the caller, because the harm this prevents — a recruiter's cold DM
  // earning them the rep's booking link — is one forgetful caller away
  // (2026-09-20, the social twin of the email scope above).
  if (!tier) return "out_of_scope";
  // The rep whose account received it may have left since: this path names
  // unipile_accounts.userId with no request context behind it, exactly what
  // createReplyTask guards. Unowned beats mis-owned (_core/activeMembers).
  const owner = await activeOwnerOrNull(workspaceId, ownerUserId);
  const name = msg.senderName || "the sender";
  const chan = msg.provider || "social";
  const body = truncate(msg.text, 2000);

  const prompt = `You are a B2B sales reply analyser. Classify this inbound ${chan} message and draft a suggested response. Return JSON only.

From: ${name}
Message: ${body || "(empty)"}

Classes (pick exactly one):
- willing_to_meet: wants to meet / positive interest
- follow_up_question: asking a question, needs a reply
- person_referral: points you to someone else
- out_of_office: auto-reply / away
- already_left_company_or_not_right_person: wrong person or has left
- not_interested: explicit no
- unsubscribe: opt-out request
- none_of_the_above: unclear`;

  let cls: ReplyClassification = { replyClass: "none_of_the_above", sentiment: "neutral", confidence: 50, reasoning: "", suggestedReply: "", returnsAt: "" };
  try {
    const res = await invokeLLM({
      task: "replies",
      messages: [{ role: "user", content: prompt }],
      outputSchema: {
        name: "reply_classification",
        schema: {
          type: "object",
          properties: {
            replyClass: { type: "string", enum: [...REPLY_CLASSES] },
            sentiment: { type: "string", enum: [...SENTIMENTS] },
            confidence: { type: "integer" },
            reasoning: { type: "string" },
            suggestedReply: { type: "string" },
          },
          required: ["replyClass", "sentiment", "confidence", "reasoning", "suggestedReply"],
        },
      },
      max_tokens: 500,
      workspaceId,
    });
    const parsed = JSON.parse(contentText(res.choices?.[0]?.message?.content) || "{}");
    cls = {
      replyClass: (REPLY_CLASSES as readonly string[]).includes(parsed.replyClass) ? parsed.replyClass : "none_of_the_above",
      sentiment: SENTIMENTS.includes(parsed.sentiment) ? parsed.sentiment : "neutral",
      confidence: Math.max(0, Math.min(100, Math.round(Number(parsed.confidence ?? 50)) || 50)),
      reasoning: String(parsed.reasoning ?? "").slice(0, 500),
      suggestedReply: humanizeAiCopy(String(parsed.suggestedReply ?? "").slice(0, 2000)),
      // The social prompt does not ask for a return date: nothing on the
      // Unipile path pauses an enrollment, so there is nothing to schedule.
      returnsAt: "",
    };
  } catch (e) {
    console.error(`[SocialClassifier] LLM classify failed for message ${msg.id}:`, e);
  }

  await db.update(unipileMessages).set({
    replyClass: cls.replyClass, sentiment: cls.sentiment, classConfidence: cls.confidence,
    classReasoning: cls.reasoning || null, classifiedAt: new Date(),
  } as never).where(eq(unipileMessages.id, msg.id));

  const relatedType = msg.linkedContactId ? "contact" : msg.linkedLeadId ? "lead" : null;
  const relatedId = msg.linkedContactId ?? msg.linkedLeadId ?? null;
  let action = "none";
  let meetingId: number | null = null;
  switch (cls.replyClass) {
    case "willing_to_meet": {
      meetingId = await createMeetingProposal(workspaceId, {
        ownerUserId: owner, relatedType, relatedId, name,
        descriptor: `replied on ${chan} with interest: "${truncate(msg.text, 160)}"`, source: "inbound",
      });
      action = "meeting_proposed";
      // AUTO mode: reply IN-THREAD with the rep's booking link so the prospect
      // self-books from the same DM — mirrors the email path. Best-effort.
      // Only where we MESSAGED first: an accepted invite alone is not consent
      // to receive our calendar link, so that tier gets the proposal and the
      // task and no outbound DM.
      let bookingLinkSent = false;
      let bookingLinkHeld = false;
      // A failed check counts as no: the rep still has the proposal and the task.
      const mayReply = mode === "auto" && msg.chatId
        && await socialSender(workspaceId, msg).then((who) => mayAutoReply(workspaceId, who)).catch(() => false);
      if (mayReply && socialAutopilotMaySend(tier)) {
        const gate = await socialDmGate(workspaceId, msg.provider, msg.unipileAccountId);
        if (!(await inSendWindow(workspaceId)) || !gate.allowed) {
          // Held for the workspace send window, as the email path is, or for
          // the LinkedIn limits.
          await db.update(unipileMessages).set({ bookingLinkPendingAt: new Date() } as never)
            .where(eq(unipileMessages.id, msg.id));
          bookingLinkHeld = true;
        } else {
          try {
            const bookingUrl = await resolveBookingUrl(workspaceId, owner);
            if (bookingUrl) {
              await sendMessage({ chatId: msg.chatId, text: bookingLinkDmText(name, bookingUrl) });
              bookingLinkSent = true;
              await gate.record();
            }
          } catch (e) {
            console.error(`[SocialClassifier] booking-link DM failed for message ${msg.id}:`, e);
          }
        }
      }
      if (bookingLinkSent) action = "booking_link_sent";
      await socialTask(db, workspaceId, msg, owner,
        bookingLinkSent ? `Booking link sent (${chan}) — ${name}`
          : bookingLinkHeld ? `Meeting requested (${chan}) — ${name} (booking link goes out when the send window opens and LinkedIn limits allow)`
          : `Meeting requested (${chan}) — ${name}`,
        "high", "meeting_prep");
      break;
    }
    case QUESTION_CLASS:
      if (!(await hasAnswerTask(db, workspaceId, "message", msg.id))) await socialTask(db, workspaceId, msg, owner, `Answer ${name}'s ${chan} question`, "high", "manual_email", askedRef("message", msg.id));
      action = "task_created"; break;
    case "person_referral":
      await socialTask(db, workspaceId, msg, owner, `Save referral from ${name} (${chan})`, "normal", "crm_update"); action = "task_created"; break;
    case "already_left_company_or_not_right_person":
      await socialTask(db, workspaceId, msg, owner, `Re-verify contact — ${name} may have left`, "normal", "crm_update"); action = "task_created"; break;
    case "not_interested":
      await socialTask(db, workspaceId, msg, owner, `${name} not interested (${chan}) — review`, "low", "follow_up"); action = "marked"; break;
    case "unsubscribe":
      if (await suppressSocialSender(workspaceId, msg)) { action = "suppressed"; break; }
      // Nothing to match them by, or it failed: someone has to do it by hand.
      await socialTask(db, workspaceId, msg, owner, `${name} asked to stop (${chan}) — add them to Suppressions`, "high", "crm_update"); action = "task_created"; break;
    case "out_of_office":
      // Noted, not snoozed. Since 2026-10-26 the messaging webhook pauses the
      // replier's enrolments (sequenceEngine.pauseEnrollmentsForSocialReply,
      // audit O6), but no LinkedIn message records WHICH ones, so there is
      // nothing here to schedule a resume for — mirroring the email branch
      // would stamp a resumeAt with no pausedEnrollmentIds behind it. An
      // away message on LinkedIn is rare and typed by a person; the rep
      // resumes by hand.
      action = "ooo_noted"; break;
    default:
      action = "none";
  }
  if (action !== "none") {
    // A question waits for its answer, as in an email (questionTask.ts).
    await db.update(unipileMessages).set({ autoActionTaken: action, meetingId, ...(cls.replyClass === QUESTION_CLASS ? {} : { handledAt: new Date() }) } as never)
      .where(eq(unipileMessages.id, msg.id));
  }
  return action;
}

/**
 * May an automatic booking link go to this person? Not when they are on either
 * stop list (app-wide review 2026-12-24): the link answered whatever the reply
 * was classed as, and a held one could go out days after the person had asked
 * us to stop. A bounce doesn't count: they have just written to us. The
 * company's domain doesn't either: this is a conversation, not prospecting.
 */
async function mayAutoReply(workspaceId: number, who: SuppressionTarget): Promise<boolean> {
  const stopped = await findSuppression(workspaceId, who, "any", { domain: false });
  if (stopped) console.log(`[ReplyClassifier] no booking link sent in workspace ${workspaceId}: their ${describeSuppression(stopped)}`);
  return !stopped;
}

/** Email an interested replier the owner's booking link. True when it went. */
async function sendBookingLinkEmail(
  workspaceId: number,
  reply: { id: number; userId: number | null; fromEmail: string | null; fromName: string | null; subject: string | null; contactId?: number | null; leadId?: number | null; prospectId?: number | null },
): Promise<boolean> {
  if (!reply.fromEmail) return false;
  const relatedType = reply.contactId ? "contact" : reply.leadId ? "lead" : reply.prospectId ? "prospect" : null;
  if (!(await mayAutoReply(workspaceId, await recordSuppressionTarget(workspaceId, {
    relatedType, relatedId: reply.contactId ?? reply.leadId ?? reply.prospectId ?? null, email: reply.fromEmail,
  })))) return false;
  const bookingUrl = await resolveBookingUrl(workspaceId, reply.userId ?? null);
  if (!bookingUrl) return false;
  const first = String(reply.fromName || "").trim().split(/\s+/)[0] || "there";
  const subject = reply.subject ? `Re: ${reply.subject}`.slice(0, 255) : "Great — let's find a time";
  const html =
    `<p>Hi ${escHtml(first)},</p>` +
    `<p>Glad to hear it! Pick whatever time works best for you and it'll drop straight onto my calendar:</p>` +
    `<p><a href="${escHtml(bookingUrl)}">Book a time</a></p>` +
    `<p>Looking forward to it.</p>`;
  const res = await sendWorkspaceEmail(workspaceId, { to: reply.fromEmail, subject, html });
  return res.ok;
}

/**
 * The LinkedIn limit gate, for the autopilot's own DMs (audit 2026-10-20,
 * O11): the booking-link DM went out with no check at all and counted against
 * nothing, while the Limits page said every LinkedIn action was governed.
 * Other providers (WhatsApp, …) have no gate and pass.
 */
async function socialDmGate(workspaceId: number, provider: string | null | undefined, unipileAccountId: string | null | undefined) {
  if (String(provider ?? "").toLowerCase() !== "linkedin" || !unipileAccountId) return { allowed: true, record: async () => {} };
  const { checkLinkedInAction, recordLinkedInAction } = await import("./linkedin/activityGate");
  const verdict = await checkLinkedInAction({ workspaceId, unipileAccountId, kind: "message" });
  return {
    allowed: verdict.allowed,
    record: () => recordLinkedInAction({ workspaceId, unipileAccountId, kind: "message", source: "booking_link" }),
  };
}

/** The in-thread booking-link DM to an interested LinkedIn replier. */
function bookingLinkDmText(name: string, bookingUrl: string): string {
  const first = String(name).trim().split(/\s+/)[0] || "there";
  return `Great to hear, ${first}! Grab whatever time works best for you here and it'll go straight on my calendar: ${bookingUrl}`;
}

/** A held booking link older than this is dropped: the conversation has moved on. */
export const HELD_BOOKING_LINK_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Send the booking-link auto-replies held for the send window (owner ask
 * 2026-09-25). Runs at the start of every conversation-autopilot tick, so a
 * held reply goes at the first tick inside its workspace's window. One
 * attempt, as when it is sent straight away; the pending mark is cleared
 * either way so nothing is sent twice.
 *
 * Only while the workspace's reply autopilot is still on Auto (2026-12-24):
 * a link held on Friday went out on Monday although an admin had turned the
 * dial to Approve or Off over the weekend. Dropped then, as an old one is.
 */
export async function sendHeldBookingLinks(nowMs = Date.now()): Promise<{ sent: number; held: number; dropped: number }> {
  const out = { sent: 0, held: 0, dropped: 0 };
  const db = await getDb();
  if (!db) return out;
  const archived = await archivedWorkspaceIds();
  const staleBefore = nowMs - HELD_BOOKING_LINK_MAX_AGE_MS;
  const onAuto = new Set((await db.select({ id: workspaceSettings.workspaceId }).from(workspaceSettings)
    .where(eq(workspaceSettings.conversationAutopilotMode, "auto"))).map((r) => r.id));

  const emails = await db.select({
    id: emailReplies.id, workspaceId: emailReplies.workspaceId, userId: emailReplies.userId,
    fromEmail: emailReplies.fromEmail, fromName: emailReplies.fromName, subject: emailReplies.subject,
    contactId: emailReplies.contactId, leadId: emailReplies.leadId, prospectId: emailReplies.prospectId,
    pendingAt: emailReplies.bookingLinkPendingAt,
  }).from(emailReplies).where(and(isNotNull(emailReplies.bookingLinkPendingAt), genuineReplyScope())).limit(100);
  for (const r of emails) {
    if (archived.has(r.workspaceId)) continue;
    const pendingMs = r.pendingAt ? new Date(r.pendingAt).getTime() : nowMs;
    if (pendingMs < staleBefore || !onAuto.has(r.workspaceId)) {
      await db.update(emailReplies).set({ bookingLinkPendingAt: null } as never).where(eq(emailReplies.id, r.id));
      out.dropped++;
      continue;
    }
    if (!(await inSendWindow(r.workspaceId, nowMs))) { out.held++; continue; }
    let ok = false;
    try { ok = await sendBookingLinkEmail(r.workspaceId, r); } catch (e) {
      console.error(`[ReplyClassifier] held booking link failed for reply ${r.id}:`, e);
    }
    await db.update(emailReplies)
      .set((ok ? { bookingLinkPendingAt: null, autoActionTaken: "booking_link_sent" } : { bookingLinkPendingAt: null }) as never)
      .where(eq(emailReplies.id, r.id));
    if (ok) out.sent++;
  }

  const dms = await db.select({
    id: unipileMessages.id, workspaceId: unipileMessages.workspaceId, chatId: unipileMessages.chatId,
    senderName: unipileMessages.senderName, unipileAccountId: unipileMessages.unipileAccountId,
    senderProviderId: unipileMessages.senderProviderId,
    linkedContactId: unipileMessages.linkedContactId, linkedLeadId: unipileMessages.linkedLeadId,
    provider: unipileMessages.provider,
    pendingAt: unipileMessages.bookingLinkPendingAt,
  }).from(unipileMessages).where(isNotNull(unipileMessages.bookingLinkPendingAt)).limit(100);
  for (const m of dms) {
    if (archived.has(m.workspaceId)) continue;
    const pendingMs = m.pendingAt ? new Date(m.pendingAt).getTime() : nowMs;
    if (pendingMs < staleBefore || !m.chatId || !onAuto.has(m.workspaceId)) {
      await db.update(unipileMessages).set({ bookingLinkPendingAt: null } as never).where(eq(unipileMessages.id, m.id));
      out.dropped++;
      continue;
    }
    if (!(await inSendWindow(m.workspaceId, nowMs))) { out.held++; continue; }
    let ok = false;
    try {
      // Re-checked at send time, not trusted from when it was held: an
      // inbound message is not permission to write back to someone we never
      // contacted, and a week can change what this conversation is.
      const { resolveSocialOutreachScope, socialAutopilotMaySend } = await import("./replyScope");
      const { tier } = await resolveSocialOutreachScope(db, {
        workspaceId: m.workspaceId, chatId: m.chatId, senderProviderId: m.senderProviderId,
      });
      const [acct] = await db.select({ userId: unipileAccounts.userId }).from(unipileAccounts)
        .where(and(eq(unipileAccounts.workspaceId, m.workspaceId), eq(unipileAccounts.unipileAccountId, m.unipileAccountId)))
        .limit(1);
      const owner = await activeOwnerOrNull(m.workspaceId, acct?.userId ?? null);
      const bookingUrl = await resolveBookingUrl(m.workspaceId, owner);
      if (socialAutopilotMaySend(tier) && bookingUrl && (await mayAutoReply(m.workspaceId, await socialSender(m.workspaceId, m)))) {
        const gate = await socialDmGate(m.workspaceId, m.provider, m.unipileAccountId);
        // Held by LinkedIn limits: still pending, tried again on the next run.
        if (!gate.allowed) { out.held++; continue; }
        await sendMessage({ chatId: m.chatId, text: bookingLinkDmText(m.senderName || "there", bookingUrl) });
        ok = true;
        await gate.record();
      }
    } catch (e) {
      console.error(`[SocialClassifier] held booking link failed for message ${m.id}:`, e);
    }
    await db.update(unipileMessages)
      .set((ok ? { bookingLinkPendingAt: null, autoActionTaken: "booking_link_sent" } : { bookingLinkPendingAt: null }) as never)
      .where(eq(unipileMessages.id, m.id));
    if (ok) out.sent++;
  }
  return out;
}

/** Classify (and, in 'auto' mode, action) up to `limit` unclassified replies for one workspace. */
export async function runConversationAutopilotForWorkspace(
  workspaceId: number,
  mode: "approval" | "auto",
  limit: number,
): Promise<{ classified: number; actioned: number }> {
  const db = await getDb();
  if (!db) return { classified: 0, actioned: 0 };

  /**
   * `draftId IS NOT NULL` is NOT optional here.
   *
   * email_replies is not "replies to our outbound" — inboundReplyPoller inserts
   * a row for EVERY inbound message in the connected mailbox and sets
   * `draftId: matchedDraft?.id ?? null`, so an unmatched row is ordinary
   * private correspondence. On this workspace that is ~62,000 rows of the
   * owner's Outlook inbox against zero genuine campaign replies.
   *
   * Unscoped, ordered by receivedAt DESC, this fed the newest PRIVATE emails
   * into classifyReply — sending their contents to a model — and in `auto`
   * mode applyReplyAction then created meetings and CRM records from personal
   * mail. Approval mode is not a safeguard against the first half: it gates the
   * ACTION, not the classification, so the model still saw the message.
   *
   * The invariant is documented and this was the one place that mattered most:
   * every query over this table must scope to rows that answer something we
   * actually sent.
   */
  const rows = await db.select().from(emailReplies)
    .where(and(
      eq(emailReplies.workspaceId, workspaceId),
      isNull(emailReplies.classifiedAt),
      // The shared genuine-reply scope (replyScope.ts): draft-matched OR
      // campaign-matched (0174). Campaign replies now get classified too —
      // before, they reached the ARE signal loop but never the 8-class
      // taxonomy, so the Conversations UI could not even label them.
      genuineReplyScope(),
    ))
    .orderBy(desc(emailReplies.receivedAt))
    .limit(limit);

  let classified = 0, actioned = 0;
  for (const reply of rows) {
    const cls = await classifyReply(workspaceId, reply);
    if (!cls) continue;
    classified++;
    // Somebody here is writing with them: the answer is theirs to give. The AI only
    // carries out a request to be left alone, and brings back on their return what an
    // away note stopped: their sequence or campaign stops for any reply.
    if (mode === "auto" && (!reply.answersLogId || ["unsubscribe", "out_of_office"].includes(cls.replyClass))) {
      // `reply` is the row read BEFORE classification, so its oooReturnsAt is
      // whatever it was then — null on a first pass. Carrying cls.returnsAt
      // forward is what keeps the extracted return date reachable here;
      // without it every auto-mode OOO silently took the 7-day fallback.
      const a = await applyReplyAction(workspaceId, { ...reply, replyClass: cls.replyClass, oooReturnsAt: cls.returnsAt || reply.oooReturnsAt }, false);
      if (a !== "none") actioned++;
    }
  }
  return { classified, actioned };
}


/** Cron entry: run reply autopilot for every workspace with mode != 'off'. */
export async function runConversationAutopilotAllWorkspaces(): Promise<{ workspaces: number; classified: number }> {
  const db = await getDb();
  if (!db) return { workspaces: 0, classified: 0 };

  // Booking links held overnight or over a weekend go out once the window opens.
  try {
    const held = await sendHeldBookingLinks();
    if (held.sent || held.dropped) console.log(`[ConversationAutopilot] held booking links: sent ${held.sent}, still held ${held.held}, dropped ${held.dropped}`);
  } catch (e) {
    console.error("[ConversationAutopilot] held booking links failed:", e);
  }

  const rows = await db.select().from(workspaceSettings).where(sql`${workspaceSettings.conversationAutopilotMode} <> 'off'`);
  let workspaces = 0, classified = 0;

    const archivedWs = await archivedWorkspaceIds();
  for (const ws of rows) {
    if (archivedWs.has(ws.workspaceId)) continue; // archived workspaces are frozen (2026-08-12)
    // The workspace's day, not UTC's (audit X1.4): the cap restarts at its midnight.
    const dayStart = await startOfWorkspaceDay(ws.workspaceId);
    const mode = ws.conversationAutopilotMode as "approval" | "auto";
    const cap = ws.conversationAutopilotDailyCap ?? 100;
    try {
      const [row] = await db.select({ n: sql<number>`count(*)` }).from(emailReplies)
        .where(and(eq(emailReplies.workspaceId, ws.workspaceId), gte(emailReplies.classifiedAt, dayStart)));
      const remaining = cap - Number(row?.n ?? 0);
      if (remaining <= 0) continue;

      const r = await runConversationAutopilotForWorkspace(ws.workspaceId, mode, Math.min(remaining, 25));
      classified += r.classified;
      workspaces++;
      await db.update(workspaceSettings).set({ conversationAutopilotLastRunAt: new Date() } as never)
        .where(eq(workspaceSettings.workspaceId, ws.workspaceId));
      if (r.classified > 0) console.log(`[ConversationAutopilot] ws ${ws.workspaceId} (${mode}): classified ${r.classified}, actioned ${r.actioned}`);
    } catch (e) {
      console.error(`[ConversationAutopilot] ws ${ws.workspaceId} failed:`, e);
    }
  }
  return { workspaces, classified };
}
