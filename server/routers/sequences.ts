import { archivedWorkspaceIds } from "../_core/workspaceArchive";
import { inSendWindow } from "../services/sendWindow";
import { TRPCError } from "@trpc/server";
import { assertInWorkspace, assertOwnerInWorkspace } from "../services/foreignIds";
import { seesSequence } from "../services/sequenceSight";
import { createHash } from "crypto";
import { and, asc, count, desc, eq, gt, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { accounts, activities, chatAgents, contacts, emailDrafts, emailReplies, enrollments, forms, landingPages, leads, priorityScoreResults, products, prospects, segmentSequenceRules, senderPoolMembers, sendingAccounts, sequenceAbVariants, sequenceEdges, sequenceNodes, sequences, users, workspaceMembers, workspaces, workspaceSettings } from "../../drizzle/schema";
import { recordAudit } from "../audit";
import { checkPermission, getDb } from "../db";
import { createEmailAdapter } from "../emailAdapter";
import { invokeLLM } from "../_core/llm";
import { researchUseFor } from "../services/research/recipient";
import { enrollmentStepCounts, sequencePerformance, stepAnalytics } from "../services/sequenceAnalytics";
import { buildBrandContext } from "../services/brandContext";
import { makeUnsubscribeUrl, normalizeSuppressionEmail, unsubscribeFooter, unsubscribeHeaders } from "../unsubscribe";
import { describeSuppression, findSuppression, leadLinkedinUrl, recordSuppressionTarget } from "../services/suppression";
import { doNotContactCompaniesFor } from "../services/doNotContactCompanies";
import { blocksInvalidEmails, knownInvalidEmails, setAsidePeople, setAsideReason } from "../services/personStanding";
import { trackingChoice } from "../services/email/trackingChoice";
import { sequenceClickReporting } from "../services/email/sequenceClicks";
import { withOpenImage } from "../services/email/openImage";
import { isMailboxResting } from "../services/mailboxHealth";
import { ownMailbox, sequenceCampaignSender, sharedMailbox } from "../services/mailboxChoice";
import { isBadPeopleEmail } from "../services/enrollmentGuard";
import {
  EDITABLE_DRAFT_STATUSES,
  MANUAL_SEND_FROM,
  affected,
  claimDraftForSend,
  draftHoldReason,
  isDefinitelyNotSent,
  markDraftFailed,
  releaseDraftClaim,
  sweepStaleSendingDrafts,
  type DraftStatus,
} from "../services/draftSend";
import { resumeNextActionAt } from "../sequenceEngine";
import { bumpCampaignCounter } from "../campaignCounters";
import { assertSendAllowed } from "../sendLimits";

/** App base URL for outbound footer links. Same env precedence as Unipile webhook URLs. */
/** The ONE public origin — see server/appUrl.ts. */
const getAppBaseUrl = publicAppOrigin;

/** The footer every sales email carries (unsubscribe.unsubscribeFooter, shared with the SMTP paths). */
const unsubscribeFooterHtml = (unsubscribeUrl: string): string => unsubscribeFooter(unsubscribeUrl).html;
/** Footer line appended to outbound plain text. Plain URL is fine — clients auto-link. */
const unsubscribeFooterText = (unsubscribeUrl: string): string => unsubscribeFooter(unsubscribeUrl).text;
import { router } from "../_core/trpc";
import { adminWsProcedure, managerProcedure, repProcedure, roleRank, workspaceProcedure } from "../_core/workspace";
import { activeOwnerOrNull } from "../_core/activeMembers";
import { appBaseUrl as publicAppOrigin } from "../appUrl";
import { getSequenceAbVariantStats } from "../services/performanceMetrics";
import { escapeHtml as sharedEscapeHtml } from "@shared/escapeHtml";
import { isHtmlBody, htmlBodyToText } from "@shared/emailBody";
import { printableName } from "@shared/fieldHygiene";
import { HUMAN_COPY_RULES, humanizeAiCopy } from "../services/humanCopy";
import { renderMergeFields, renderSequenceOptOut, resolveBookingUrl, scrubForSend } from "../mergeVars";
import { assertOutboundNotPaused } from "../services/outboundPause";
import { autoSendGroups, sequenceAutoSend } from "@shared/sequenceAutoSend";
import { nextSendAt } from "@shared/recipientTime";
import { enrollmentRecipientZones, sequenceUsesRecipientTime } from "../services/recipientZone";
import { getWorkspaceTimezone } from "../services/workspaceTimezone";
import { isValidTimezone } from "@shared/availability";
import { addVisitorIdsToEmail } from "../services/visitorLinks";
import { affectedRowsOf } from "../_core/claim";
import { CONDITION_CHECKS, branchProblems } from "@shared/sequenceBranch";

/** One escaper for the whole codebase — @shared/escapeHtml. The comment here
 *  used to read "duplicated from crm.ts — separate router", and duplication is
 *  how two of the nine copies ended up without a quote escape. */
const escapeHtml = sharedEscapeHtml;

/** Same anchor wrapper used in crm.ts for click-tracking. */
function escapeHtmlWithLinks(s: string): string {
  const placeholders: Array<{ label: string; url: string }> = [];
  const mdRe = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  const withSentinels = s.replace(mdRe, (_m, label: string, url: string) => {
    const i = placeholders.length;
    placeholders.push({ label, url });
    return `@MD${i}@`;
  });
  let escaped = escapeHtml(withSentinels);
  const urlRe = /(https?:\/\/[^\s<>"']+)/g;
  escaped = escaped.replace(urlRe, (raw) => {
    let url = raw;
    let trailing = "";
    while (/[.,;:)\]!?]$/.test(url)) {
      trailing = url.slice(-1) + trailing;
      url = url.slice(0, -1);
    }
    return `<a href="${url}" style="color:#2563eb;text-decoration:underline">${url}</a>${trailing}`;
  });
  return escaped.replace(/@MD(\d+)@/g, (_m, idxStr: string) => {
    const p = placeholders[Number(idxStr)];
    if (!p) return _m;
    return `<a href="${escapeHtml(p.url)}" style="color:#2563eb;text-decoration:underline">${escapeHtml(p.label)}</a>`;
  });
}

/**
 * Pick a sending account for a sequence/campaign-driven draft based on
 * the campaign's configured senderType + rotation strategy. Returns
 * null if the draft isn't sequence-bound or no live campaign owns its
 * sequence — caller then falls back to personal mailbox / workspace
 * default.
 *
 * Rotation strategies (current implementation):
 *   round_robin → pick the pool member with the LOWEST sent-today
 *                 count (naturally rotates without separate state).
 *   weighted    → weighted random by senderPoolMembers.weight.
 *   random      → uniform random across enabled members.
 *
 * Per-account dailySendLimit IS enforced — accounts at or above their
 * limit are skipped. The "lowest count" round-robin reads sentToday
 * from sendLimits.accountsSentToday, the one per-account counter every
 * sender shares; it used to count email_drafts, which campaign mail
 * never writes, so a mailbox's campaign volume did not exist here.
 */
async function pickAccountForSequenceDraft(
  db: Awaited<ReturnType<typeof getDb>>,
  workspaceId: number,
  sequenceId: number,
): Promise<typeof sendingAccounts.$inferSelect | null> {
  if (!db) return null;

  // Find the most recent live/scheduled campaign that uses this sequence.
  const camp = await sequenceCampaignSender(db, workspaceId, sequenceId);
  if (!camp) return null;

  // senderType=account: use the single configured account. Skip if it's
  // disabled (matches the pool path's filter) — a disabled account
  // shouldn't dispatch even when it's the campaign's only sender.
  if (camp.senderType === "account" && camp.sendingAccountId) {
    const [acct] = await db
      .select()
      .from(sendingAccounts)
      .where(
        and(
          eq(sendingAccounts.id, camp.sendingAccountId),
          eq(sendingAccounts.workspaceId, workspaceId),
          eq(sendingAccounts.enabled, true),
        ),
      )
      .limit(1);
    return acct ?? null;
  }

  // senderType=pool: the member that has sent the least today.
  if (camp.senderType === "pool" && camp.senderPoolId) {
    const members = await db
      .select({
        accountId: senderPoolMembers.accountId,
        position: senderPoolMembers.position,
      })
      .from(senderPoolMembers)
      .where(eq(senderPoolMembers.poolId, camp.senderPoolId));
    if (members.length === 0) return null;

    const accountIds = members.map((m) => m.accountId);
    const accountRows = await db
      .select()
      .from(sendingAccounts)
      .where(
        and(
          eq(sendingAccounts.workspaceId, workspaceId),
          inArray(sendingAccounts.id, accountIds),
          eq(sendingAccounts.enabled, true),
        ),
      );
    if (accountRows.length === 0) return null;

    // ONE counter, shared with the campaign pool (sendLimits.accountsSentToday).
    // This used to count email_drafts, which campaign sends never write — so
    // this picker and emailDelivery's pool each believed they had the mailbox's
    // whole dailySendLimit to spend (audit 2026-09-20).
    const { accountsSentToday } = await import("../sendLimits");
    const sentToday = await accountsSentToday(workspaceId, accountIds);

    // Leave out accounts at or over their dailySendLimit, and ones that can't
    // sign in (services/mailboxHealth), which would always have sent the least.
    const eligible = accountRows.filter((a) => {
      const used = sentToday.get(a.id) ?? 0;
      return used < (a.dailySendLimit ?? 500) && !isMailboxResting(a);
    });
    if (eligible.length === 0) {
      console.warn(
        `[pickAccountForSequenceDraft] all pool ${camp.senderPoolId} members at/over daily limit or unable to sign in`,
      );
      return null;
    }

    // The mailbox that has sent the least today (ties broken by position), as
    // the campaign pool picks.
    const memberPosition = new Map(members.map((m) => [m.accountId, m.position]));
    eligible.sort((a, b) => {
      const aSent = sentToday.get(a.id) ?? 0;
      const bSent = sentToday.get(b.id) ?? 0;
      if (aSent !== bSent) return aSent - bSent;
      return (memberPosition.get(a.id) ?? 0) - (memberPosition.get(b.id) ?? 0);
    });
    return eligible[0];
  }

  return null;
}

/**
 * One merge-field renderer — `renderMergeFields` from ../mergeVars.
 *
 * The copy that lived here said "same forgiving matcher as crm.ts", which was
 * true of the two of them and false of the third implementation on the send
 * path they both feed.
 */

/**
 * `enabled: false` retires a step: the engine skips it without sending (see
 * sequenceEngine's enabled===false branch). Written by the optimisation layer's
 * retire_dead_step apply path, and toggleable by hand in the editor.
 *
 * It MUST be declared on every variant below. zod strips unknown keys, so while
 * this was absent, saving anything from the editor silently re-enabled a retired
 * step — while the optimisation audit trail still reported it as disabled. A
 * change the system claims to have made but hasn't is worse than no feature.
 */
const enabledField = { enabled: z.boolean().optional() };

/** Where an If / then answer leads: the next step, the end, or a later step's index. */
const branchTargetSchema = z.union([z.literal("next"), z.literal("end"), z.number().int().min(0).max(1000)]);

const stepSchema = z.discriminatedUnion("type", [
  // `templateId` is optional provenance: it records that this step's
  // subject/body originated from an Email Builder template so the
  // Sequences edit dialog can render an "Applied from: <name>"
  // breadcrumb. The send engine ignores it — only subject/body matter
  // at send time.
  // emailMode + ai* carry the canvas "AI-dynamic" configuration through to
  // send time. They used to be dropped here, so a dynamic step persisted as
  // subject:"" body:"" and the engine mailed an EMPTY email (the `?? ` guards
  // don't fire on "" — only on null/undefined).
  z.object({
    type: z.literal("email"),
    subject: z.string(),
    body: z.string().optional(),
    templateId: z.number().int().optional(),
    emailMode: z.enum(["typed", "dynamic"]).optional(),
    aiTone: z.string().max(40).optional(),
    aiLength: z.string().max(40).optional(),
    aiFocus: z.string().max(500).optional(),
    ...enabledField,
  }),
  // Fractional days are allowed so the canvas Wait node's "hours" field
  // survives (it was previously discarded); the engine multiplies by
  // 86_400_000, which handles fractions fine.
  z.object({ type: z.literal("wait"), days: z.number().min(0).max(60), ...enabledField }),
  z.object({ type: z.literal("task"), body: z.string(), ...enabledField }),
  z.object({ type: z.literal("linkedin_dm"), body: z.string().optional(), ...enabledField }),
  z.object({ type: z.literal("linkedin_invite"), note: z.string().optional(), ...enabledField }),
  // An If / then step (rough-edges item 15): its question and where Yes and No
  // lead. That every jump goes forward is checked across the whole list where
  // steps are saved (assertBranchesValid), since one step can't see the others.
  z.object({ type: z.literal("condition"), check: z.enum(CONDITION_CHECKS), yes: branchTargetSchema, no: branchTargetSchema, ...enabledField }),
]);

/** Refuse a save whose If / then steps jump backwards or to no step (item 15). */
function assertBranchesValid(steps: readonly unknown[]): void {
  const bad = branchProblems(steps as Parameters<typeof branchProblems>[0]);
  if (bad.length > 0) {
    throw new TRPCError({ code: "BAD_REQUEST", message: bad.length === 1 ? bad[0]! : `${bad[0]} (and ${bad.length - 1} more)` });
  }
}

/* ─── Canvas ↔ list-steps sync ────────────────────────────────────────────
 *
 * The list-view (sequences.steps JSON) and the canvas (sequence_nodes /
 * sequence_edges tables) are two representations of the same workflow. They
 * MUST stay in lock-step: editing either has to update the other or users
 * see stale data when they switch views (and the engine actually reads
 * sequences.steps, so a canvas-only edit silently never sends).
 *
 * canvasToSteps: walks from the unique `start` node along outgoing edges,
 * emitting a linear list of email/wait/task/linkedin_* steps. Skips
 * canvas-only node types (condition, goal) — they have no list-view
 * equivalent, so we collapse them out cleanly rather than losing data.
 *
 * stepsToCanvas: lays out the list as a simple vertical chain
 * (start → step[0] → step[1] → …) with sane default positions. If the user
 * had branching/conditions before, those get flattened when they save from
 * the list view — accepted trade-off: list view is intentionally simpler.
 */

type CanvasNode = {
  id: string;
  type: "start" | "email" | "wait" | "condition" | "action" | "goal" | "linkedin_dm" | "linkedin_invite";
  positionX: number;
  positionY: number;
  data: Record<string, unknown>;
};
type CanvasEdge = { id: string; source: string; target: string; sourceHandle?: string | null; label?: string | null };
/** `enabled: false` = retired step; the engine skips it. Absent means active. */
type ListStep =
  | { type: "email"; subject: string; body?: string; templateId?: number; enabled?: boolean }
  | { type: "wait"; days: number; enabled?: boolean }
  | { type: "task"; body: string; enabled?: boolean }
  | { type: "linkedin_dm"; body?: string; enabled?: boolean }
  | { type: "linkedin_invite"; note?: string; enabled?: boolean }
  | { type: "condition"; check: string; yes: unknown; no: unknown; enabled?: boolean };

function canvasToSteps(nodes: CanvasNode[], edges: CanvasEdge[]): ListStep[] {
  if (nodes.length === 0) return [];
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  // Outgoing edges keyed by source — prefer the "true" branch when a
  // condition has both true/false handles.
  const outBySrc = new Map<string, CanvasEdge[]>();
  for (const e of edges) {
    const arr = outBySrc.get(e.source) ?? [];
    arr.push(e);
    outBySrc.set(e.source, arr);
  }
  // Walk from the start node (or first node if no start exists).
  const start = nodes.find((n) => n.type === "start") ?? nodes[0];
  if (!start) return [];

  const out: ListStep[] = [];
  const visited = new Set<string>();
  let cur: string | null = start.id;
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    const node = byId.get(cur);
    if (!node) break;
    if (node.type !== "start" && node.type !== "condition" && node.type !== "goal") {
      const step = canvasNodeToStep(node);
      if (step) out.push(step);
    }
    // Pick next edge: prefer sourceHandle="true" if present, else first.
    const outs: CanvasEdge[] = outBySrc.get(cur) ?? [];
    const next: CanvasEdge | undefined = outs.find((e) => e.sourceHandle === "true") ?? outs[0];
    cur = next ? next.target : null;
  }
  return out;
}

function canvasNodeToStep(node: CanvasNode): ListStep | null {
  const d: any = node.data ?? {};
  // A retired step stays retired across a canvas round-trip. Only an explicit
  // false disables — an absent flag means active.
  const retired = d.enabled === false ? { enabled: false as const } : {};
  switch (node.type) {
    case "email": {
      // Canvas stores email fields under static* (see NodeEditPanel),
      // not bare subject/body. Fall back to the bare names for any
      // legacy nodes that were saved before the rename. Same logic for
      // templateId provenance.
      const subject = String(d.staticSubject ?? d.subject ?? "");
      const body = String(d.staticBody ?? d.body ?? "");
      const templateId = typeof (d.staticTemplateId ?? d.templateId) === "number"
        ? (d.staticTemplateId ?? d.templateId)
        : undefined;
      // Carry the AI-dynamic config. Dropping it here is what made dynamic
      // steps send blank emails: the node has no static subject/body by
      // design, so without the mode flag the engine had nothing to send and
      // no way to know it was supposed to generate.
      const mode = d.emailMode === "dynamic" ? "dynamic" : "typed";
      const ai = mode === "dynamic"
        ? {
            emailMode: "dynamic" as const,
            aiTone: d.aiTone ? String(d.aiTone).slice(0, 40) : undefined,
            aiLength: d.aiLength ? String(d.aiLength).slice(0, 40) : undefined,
            aiFocus: d.aiFocus ? String(d.aiFocus).slice(0, 500) : undefined,
          }
        : {};
      return templateId
        ? { type: "email", subject, body, templateId, ...ai, ...retired }
        : { type: "email", subject, body, ...ai, ...retired };
    }
    case "wait": {
      // The canvas Wait node writes delayDays/delayHours (NodeEditPanel);
      // reading `d.days` meant every canvas wait silently became 1 day and
      // the hours field was discarded outright.
      //
      // A wait of 0 is 0 (audit 2026-10-20, O60): `total || 1` made it a
      // day. Only a node with no usable number in either field keeps the
      // one-day default.
      const days = Number(d.delayDays ?? d.days);
      const hours = Number(d.delayHours ?? 0);
      if (!Number.isFinite(days) && !(Number.isFinite(hours) && hours > 0)) return { type: "wait", days: 1, ...retired };
      const total = (Number.isFinite(days) ? days : 0) + (Number.isFinite(hours) ? hours : 0) / 24;
      return { type: "wait", days: Math.min(60, Math.max(0, total)), ...retired };
    }
    case "action":
      return { type: "task", body: String(d.body ?? d.label ?? ""), ...retired };
    // The canvas stores LinkedIn text as linkedinMessage / linkedinNote
    // (NodeEditPanel); this read only body / note, so every DM and invite
    // built on the canvas reached the engine EMPTY (audit 2026-10-20, O7).
    // The bare names are still read for nodes written before.
    case "linkedin_dm":
      return { type: "linkedin_dm", body: String(d.linkedinMessage ?? d.body ?? ""), ...retired };
    case "linkedin_invite":
      return { type: "linkedin_invite", note: String(d.linkedinNote ?? d.note ?? ""), ...retired };
    default:
      return null;
  }
}

function stepsToCanvas(steps: ListStep[]): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  // Simple vertical chain: start at (250,50), 130px between nodes.
  const X = 250;
  const yFor = (i: number) => 50 + i * 130;
  const nodes: CanvasNode[] = [
    { id: "start-1", type: "start", positionX: X, positionY: yFor(0), data: { label: "Sequence start" } },
  ];
  // An If / then step is not drawn (item 15): the canvas is retired and its
  // walk (canvasToSteps) cannot branch, so drawing one would only bring back
  // the "doesn't branch yet" notice for a step that does.
  steps.filter((s) => s.type !== "condition").forEach((s, i) => {
    const id = `${s.type}-${i + 1}`;
    let data: Record<string, unknown> = {};
    switch (s.type) {
      case "email":
        // Write into the field names the canvas NodeEditPanel actually
        // reads (static*), and carry templateId through as
        // staticTemplateId so the breadcrumb survives the round-trip.
        data = {
          staticSubject: s.subject,
          staticBody: s.body ?? "",
          emailMode: "typed",
          ...(s.templateId ? { staticTemplateId: s.templateId } : {}),
        };
        break;
      case "wait": data = { days: s.days, label: `Wait ${s.days}d` }; break;
      case "task": data = { body: s.body, label: "Task" }; break;
      // The names the canvas editor reads (O7) — a list-built step opened on
      // the canvas showed an empty message, and saving it there sent nothing.
      case "linkedin_dm": data = { linkedinMessage: s.body ?? "", label: "LinkedIn DM" }; break;
      case "linkedin_invite": data = { linkedinNote: s.note ?? "", label: "LinkedIn invite" }; break;
    }
    // Carry a retired step's flag into the canvas so a
    // steps → canvas → steps round-trip cannot silently re-enable it.
    if ((s as { enabled?: boolean }).enabled === false) data.enabled = false;
    const canvasType: CanvasNode["type"] = s.type === "task" ? "action" : (s.type as CanvasNode["type"]);
    nodes.push({ id, type: canvasType, positionX: X, positionY: yFor(i + 1), data });
  });
  const edges: CanvasEdge[] = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    edges.push({
      id: `e-${nodes[i].id}-${nodes[i + 1].id}`,
      source: nodes[i].id,
      target: nodes[i + 1].id,
    });
  }
  return { nodes, edges };
}

/**
 * Guard: a published master template can only be edited/deleted by its owner or
 * a manager+. Everyone else must fork it (sequences.fork) to get an editable
 * copy. No-op for normal (non-template) sequences, so existing behavior is
 * unchanged.
 */
/**
 * A short fingerprint of a stored canvas. Computed from rows as the database
 * returns them, on both sides of a save, so the comparison never depends on
 * how JSON key order came back.
 */
function canvasVersion(
  nodes: Array<{ id: string; type: string; positionX: number; positionY: number; data: unknown }>,
  edges: Array<{ id: string; source: string; target: string; sourceHandle?: string | null; label?: string | null }>,
): string {
  const n = nodes.map((x) => [x.id, x.type, x.positionX, x.positionY, x.data ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const e = edges.map((x) => [x.id, x.source, x.target, x.sourceHandle ?? null, x.label ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return createHash("sha1").update(JSON.stringify([n, e])).digest("hex").slice(0, 16);
}

/**
 * One-shot heal for sequences saved before the O7 fix (audit 2026-10-20).
 *
 * Their canvas holds the LinkedIn text the person wrote (linkedinMessage /
 * linkedinNote) while their stored steps — what the engine sends — say "".
 * Re-derive from the canvas and copy the text in, ONLY where the stored step
 * at that position is the same LinkedIn type with no text. Nothing else in
 * the steps changes, and a second run finds nothing to do.
 */
export async function healCanvasLinkedInText(): Promise<{ sequences: number; steps: number }> {
  const db = await getDb();
  const out = { sequences: 0, steps: 0 };
  if (!db) return out;
  const liNodes = await db.select({ sequenceId: sequenceNodes.sequenceId, workspaceId: sequenceNodes.workspaceId, data: sequenceNodes.data })
    .from(sequenceNodes)
    .where(inArray(sequenceNodes.type, ["linkedin_dm", "linkedin_invite"]));
  const keys = new Map<string, { sequenceId: number; workspaceId: number }>();
  for (const n of liNodes) {
    const d = (n.data ?? {}) as Record<string, unknown>;
    if (String(d.linkedinMessage ?? d.linkedinNote ?? "").trim()) keys.set(`${n.workspaceId}:${n.sequenceId}`, n);
  }
  for (const { sequenceId, workspaceId } of Array.from(keys.values())) {
    const [seq] = await db.select({ steps: sequences.steps }).from(sequences)
      .where(and(eq(sequences.id, sequenceId), eq(sequences.workspaceId, workspaceId)));
    if (!seq || !Array.isArray(seq.steps)) continue;
    const [nodes, edges] = await Promise.all([
      db.select().from(sequenceNodes).where(and(eq(sequenceNodes.sequenceId, sequenceId), eq(sequenceNodes.workspaceId, workspaceId))),
      db.select().from(sequenceEdges).where(and(eq(sequenceEdges.sequenceId, sequenceId), eq(sequenceEdges.workspaceId, workspaceId))),
    ]);
    const derived = canvasToSteps(nodes as CanvasNode[], edges as CanvasEdge[]);
    const stored = seq.steps as Array<Record<string, unknown>>;
    if (derived.length !== stored.length) continue;
    let changed = 0;
    const next = stored.map((s, i) => {
      const d = derived[i] as Record<string, unknown>;
      if (s.type !== d.type) return s;
      const field = s.type === "linkedin_dm" ? "body" : s.type === "linkedin_invite" ? "note" : null;
      if (!field || String(s[field] ?? "").trim() || !String(d[field] ?? "").trim()) return s;
      changed++;
      return { ...s, [field]: d[field] };
    });
    if (changed === 0) continue;
    await db.update(sequences).set({ steps: next }).where(and(eq(sequences.id, sequenceId), eq(sequences.workspaceId, workspaceId)));
    out.sequences++;
    out.steps += changed;
  }
  if (out.steps > 0) console.log(`[sequences] healed LinkedIn text on ${out.steps} step(s) in ${out.sequences} sequence(s) from their canvas`);
  return out;
}

/** Drafts that never reached anyone: deleting a sequence deletes these and keeps the rest (O22). */
export const NEVER_SENT_DRAFT_STATUSES: DraftStatus[] = ["pending_review", "ai_pending_review", "approved", "rejected"];

async function assertTemplateEditable(db: any, ctx: any, id: number): Promise<void> {
  const [seq] = await db.select({ isTemplate: sequences.isTemplate, ownerUserId: sequences.ownerUserId })
    .from(sequences).where(and(eq(sequences.id, id), eq(sequences.workspaceId, ctx.workspace.id)));
  if (seq?.isTemplate && seq.ownerUserId !== ctx.user.id && roleRank(ctx.member.role) < roleRank("manager")) {
    throw new TRPCError({ code: "FORBIDDEN", message: "This is a shared template — fork it to make your own editable copy." });
  }
}

/**
 * Live enrolled counts per sequence, computed from the enrollments table.
 *
 * `sequences.enrolledCount` is a stored column NO write path maintains:
 * enroll/bulkEnroll insert enrollments rows and never bump it (the
 * sequence-enrollment spec says to; nothing does), so every surface reading
 * the column — the Sequences list, the editor's "No contacts enrolled yet",
 * EntityPicker's "N enrolled" — showed 0 no matter how many people were
 * enrolled. Rather than chase every mutation site with counter maintenance
 * that drifts, the read paths compute the truth. 'finished' still counts —
 * someone who completed the sequence was enrolled in it; 'exited' rows were
 * removed from it and are not.
 */
export async function liveEnrolledCounts(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
): Promise<Map<number, number>> {
  const rows = await db
    .select({ sequenceId: enrollments.sequenceId, n: sql<number>`count(*)` })
    .from(enrollments)
    .where(and(eq(enrollments.workspaceId, workspaceId), inArray(enrollments.status, ["active", "paused", "finished"])))
    .groupBy(enrollments.sequenceId);
  return new Map(rows.map((r) => [r.sequenceId, Number(r.n)]));
}

/**
 * The checks every enrolment into a sequence passes (audit 2026-10-20, P2):
 * an invalid address (when the workspace blocks them), someone already in
 * this sequence — by id, or the same person as another record by email —
 * someone an ARE campaign is working, and anyone suppressed. bulkEnroll and
 * the segment auto-enrol rules both enrol through this, and report what
 * each check skipped.
 *
 * `anyPastEnrollment` is the auto-enrol rules' question: has this person EVER
 * been in this sequence? Someone who left it (a rep's Exit, or they booked a
 * meeting: @shared/sequenceBookingStop) still matches the segment, so counting
 * only who is in it now had the next hourly run start them again at step 1.
 * A rep enrolling by hand can still put someone back.
 *
 * `automatic` is also theirs: nobody is there to be shown that a company is
 * marked "do not contact now", which the Add to… review asks a person to
 * confirm, so a rule leaves those people out.
 *
 * Set aside (2026-12-24): archived in People, or noted on the contact as
 * having left the company, whoever is enrolling.
 */
export async function screenEnrollmentCandidates(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  sequenceId: number,
  ids: { contactIds: number[]; leadIds: number[]; prospectIds: number[] },
  opts: { anyPastEnrollment?: boolean; automatic?: boolean } = {},
): Promise<{
  contactIds: number[]; leadIds: number[]; prospectIds: number[];
  skipped: { alreadyEnrolled: number; invalidEmail: number; inCampaign: number; suppressed: number; setAside: number };
}> {
  // ── Set aside ───────────────────────────────────────────────
  const aside = await setAsidePeople(db, workspaceId, ids);
  if (opts.automatic) {
    const { flagged } = await doNotContactCompaniesFor(workspaceId, ids);
    for (const id of flagged.contactIds) aside.contactIds.add(id);
    for (const id of flagged.leadIds) aside.leadIds.add(id);
    for (const id of flagged.prospectIds) aside.prospectIds.add(id);
  }
  const contactIds = ids.contactIds.filter((id) => !aside.contactIds.has(id));
  const leadIds = ids.leadIds.filter((id) => !aside.leadIds.has(id));
  const prospectIds = ids.prospectIds.filter((id) => !aside.prospectIds.has(id));
  const skippedSetAside = ids.contactIds.length + ids.leadIds.length + ids.prospectIds.length - contactIds.length - leadIds.length - prospectIds.length;
  // ── Invalid-email guard ─────────────────────────────────────
  // By ADDRESS, from People and contacts alike (knownInvalidEmails): a
  // contact's own column was read alone, so one whose People row said
  // "invalid" went in, and a lead, which has no such column, always did.
  let blockedInvalidEmail = 0;
  let enrollableContactIds = contactIds;
  let enrollableLeadIds = leadIds;
  let enrollableProspectIds = prospectIds;
  const [settings] = await db.select().from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId));
  const blockInvalid = !!settings?.blockInvalidEmailsFromSequences;
  const withoutInvalid = async (tbl: typeof contacts | typeof leads, ids: number[]): Promise<number[]> => {
    if (!blockInvalid || ids.length === 0) return ids;
    const rows = await db.select({ id: tbl.id, email: tbl.email }).from(tbl)
      .where(and(eq(tbl.workspaceId, workspaceId), inArray(tbl.id, ids)));
    const bad = await knownInvalidEmails(db, workspaceId, rows.map((r) => r.email));
    const blocked = new Set(rows.filter((r) => bad.has(normalizeSuppressionEmail(r.email))).map((r) => r.id));
    blockedInvalidEmail += blocked.size;
    return ids.filter((id) => !blocked.has(id));
  };
  enrollableContactIds = await withoutInvalid(contacts, contactIds);
  enrollableLeadIds = await withoutInvalid(leads, leadIds);
  // Prospects: missing email is always disqualifying (engine has
  // no way to deliver). An emailStatus the verifiers write for a bad
  // address is also a hard fail when the workspace flag is on; this
  // looked for "unavailable" alone, which nothing writes, so "invalid"
  // went through (sweep 2026-12-12). Other states
  // (verified / unverified / null) are allowed through and the
  // engine's per-send suppression/bounce checks handle edge cases.
  if (prospectIds.length > 0) {
    const rows = await db.select({
      id: prospects.id,
      email: prospects.email,
      emailStatus: prospects.emailStatus,
    }).from(prospects)
      .where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, prospectIds)));
    const bad = blockInvalid ? await knownInvalidEmails(db, workspaceId, rows.map((r) => r.email)) : new Set<string>();
    const allowed = new Set<number>();
    for (const r of rows) {
      if (!r.email) { blockedInvalidEmail++; continue; }
      if (blockInvalid && (isBadPeopleEmail(r.emailStatus) || bad.has(normalizeSuppressionEmail(r.email)))) { blockedInvalidEmail++; continue; }
      allowed.add(r.id);
    }
    enrollableProspectIds = enrollableProspectIds.filter((id) => allowed.has(id));
  }

  // ── Dedup against existing non-exited enrollments ───────────
  // Per-target-type. A prospect that's already enrolled is skipped
  // separately from a contact dedup so promoting later doesn't
  // double-count.
  const existing = await db.select({
    contactId: enrollments.contactId,
    leadId: enrollments.leadId,
    prospectId: enrollments.prospectId,
  }).from(enrollments)
    .where(and(
      eq(enrollments.workspaceId, workspaceId),
      eq(enrollments.sequenceId, sequenceId),
      opts.anyPastEnrollment ? undefined : inArray(enrollments.status, ["active", "paused", "finished"]),
    ));
  const existingContactIds = new Set(existing.map((e) => e.contactId).filter((x): x is number => x != null));
  const existingLeadIds = new Set(existing.map((e) => e.leadId).filter((x): x is number => x != null));
  const existingProspectIds = new Set(existing.map((e) => e.prospectId).filter((x): x is number => x != null));
  let finalContactIds = enrollableContactIds.filter((id) => !existingContactIds.has(id));
  let finalLeadIds = enrollableLeadIds.filter((id) => !existingLeadIds.has(id));
  let finalProspectIds = enrollableProspectIds.filter((id) => !existingProspectIds.has(id));
  let skippedAlreadyEnrolled =
    (enrollableContactIds.length - finalContactIds.length) +
    (enrollableLeadIds.length - finalLeadIds.length) +
    (enrollableProspectIds.length - finalProspectIds.length);

  // ── Cross-type dedup by EMAIL ────────────────────────────────
  // Id-based dedup misses the same human across record types: a
  // prospect promoted to a lead/contact is a new row with a new id,
  // so they could be enrolled twice and receive duplicate emails.
  // Collect the emails behind existing enrollments + this batch and
  // skip any candidate whose email is already covered.
  const emailOf = async (
    tbl: typeof contacts | typeof leads | typeof prospects,
    ids: number[],
  ): Promise<Map<number, string>> => {
    if (ids.length === 0) return new Map();
    const rows = await db.select({ id: tbl.id, email: tbl.email }).from(tbl)
      .where(and(eq(tbl.workspaceId, workspaceId), inArray(tbl.id, ids)));
    return new Map(rows.filter((r) => r.email).map((r) => [r.id, r.email!.toLowerCase()]));
  };
  const [existCEmails, existLEmails, existPEmails, candCEmails, candLEmails, candPEmails] = await Promise.all([
    emailOf(contacts, [...existingContactIds]),
    emailOf(leads, [...existingLeadIds]),
    emailOf(prospects, [...existingProspectIds]),
    emailOf(contacts, finalContactIds),
    emailOf(leads, finalLeadIds),
    emailOf(prospects, finalProspectIds),
  ]);
  const seenEmails = new Set<string>([...existCEmails.values(), ...existLEmails.values(), ...existPEmails.values()]);
  const dedupByEmail = (ids: number[], emails: Map<number, string>): number[] =>
    ids.filter((id) => {
      const em = emails.get(id);
      if (!em) return true; // no email — engine-level checks handle it
      if (seenEmails.has(em)) { skippedAlreadyEnrolled++; return false; }
      seenEmails.add(em);
      return true;
    });
  finalContactIds = dedupByEmail(finalContactIds, candCEmails);
  finalLeadIds = dedupByEmail(finalLeadIds, candLEmails);
  finalProspectIds = dedupByEmail(finalProspectIds, candPEmails);

  // ── The OTHER engine (seams audit, 2026-09-02) ───────────────
  // A person an ARE campaign is actively working must not also be
  // sequenced: two engines, two copies, no shared suppression. Resolve
  // every candidate to its People row and ask the ARE queue.
  let skippedInCampaign = 0;
  {
    const { resolveToPeopleIds, activeCampaignsForProspects } = await import("../services/crossEngineEnrollment");
    const resolved = await resolveToPeopleIds(workspaceId, {
      prospectIds: finalProspectIds, contactIds: finalContactIds, leadIds: finalLeadIds,
    });
    const inCampaign = await activeCampaignsForProspects(workspaceId, resolved.prospectIds);
    if (inCampaign.size > 0) {
      // Map back: which candidate ids correspond to a claimed People row.
      const claimedEmails = new Set<string>();
      const claimedProspectIds = new Set<number>();
      const claimedPeople = await db.select({ id: prospects.id, email: prospects.email, linkedContactId: prospects.linkedContactId, linkedLeadId: prospects.linkedLeadId })
        .from(prospects).where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, Array.from(inCampaign.keys()))));
      const claimedContactIds = new Set<number>();
      const claimedLeadIds = new Set<number>();
      for (const p of claimedPeople) {
        claimedProspectIds.add(p.id);
        if (p.email) claimedEmails.add(p.email.toLowerCase());
        if (p.linkedContactId) claimedContactIds.add(p.linkedContactId);
        if (p.linkedLeadId) claimedLeadIds.add(p.linkedLeadId);
      }
      const drop = <T extends number>(ids: T[], hit: (id: T) => boolean): T[] => ids.filter((id) => { if (hit(id)) { skippedInCampaign++; return false; } return true; });
      finalProspectIds = drop(finalProspectIds, (id) => claimedProspectIds.has(id) || claimedEmails.has(candPEmails.get(id) ?? " "));
      finalContactIds = drop(finalContactIds, (id) => claimedContactIds.has(id) || claimedEmails.has(candCEmails.get(id) ?? " "));
      finalLeadIds = drop(finalLeadIds, (id) => claimedLeadIds.has(id) || claimedEmails.has(candLEmails.get(id) ?? " "));
    }
  }

  // ── The ONE suppression check (A8) ──────────────────────────
  // Either list, by address, LinkedIn profile, company domain or person. A
  // bounce alone does not block enrolment; it stops the email steps when due.
  let skippedSuppressed = 0;
  {
    const keep = async (
      ids: number[],
      load: (ids: number[]) => Promise<Array<{ id: number; email: string | null; linkedinUrl?: string | null; companyDomain?: string | null; personId?: number | null }>>,
    ): Promise<number[]> => {
      if (ids.length === 0) return ids;
      const rows = await load(ids);
      const blocked = new Set<number>();
      for (const r of rows) {
        if (await findSuppression(workspaceId, r, "any")) blocked.add(r.id);
      }
      skippedSuppressed += blocked.size;
      return ids.filter((id) => !blocked.has(id));
    };
    finalContactIds = await keep(finalContactIds, (ids) => db.select({ id: contacts.id, email: contacts.email, linkedinUrl: contacts.linkedinUrl, companyDomain: contacts.companyDomain, personId: contacts.personProspectId })
      .from(contacts).where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.id, ids))));
    // A lead keeps its profile in customFields and its person on the People side.
    finalLeadIds = await keep(finalLeadIds, async (ids) => {
      const [rows, people] = await Promise.all([
        db.select({ id: leads.id, email: leads.email, customFields: leads.customFields })
          .from(leads).where(and(eq(leads.workspaceId, workspaceId), inArray(leads.id, ids))),
        db.select({ id: prospects.id, leadId: prospects.linkedLeadId })
          .from(prospects).where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.linkedLeadId, ids))),
      ]);
      const personOf = new Map(people.sort((a, b) => b.id - a.id).map((p) => [Number(p.leadId), p.id]));
      return rows.map((r) => ({ id: r.id, email: r.email, linkedinUrl: leadLinkedinUrl(r.customFields), personId: personOf.get(r.id) ?? null }));
    });
    finalProspectIds = await keep(finalProspectIds, (ids) => db.select({ id: prospects.id, email: prospects.email, linkedinUrl: prospects.linkedinUrl, companyDomain: prospects.companyDomain, personId: prospects.id })
      .from(prospects).where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, ids))));
  }

  return {
    contactIds: finalContactIds, leadIds: finalLeadIds, prospectIds: finalProspectIds,
    skipped: { alreadyEnrolled: skippedAlreadyEnrolled, invalidEmail: blockedInvalidEmail, inCampaign: skippedInCampaign, suppressed: skippedSuppressed, setAside: skippedSetAside },
  };
}

export const sequencesRouter = router({
  list: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    // Actual (non-template) sequences. Managers+ see all; reps see team-visible
    // ones plus their own + ones assigned to them. enrolledCount is computed
    // live — see liveEnrolledCounts.
    const rows = await db.select().from(sequences)
      .where(and(eq(sequences.workspaceId, ctx.workspace.id), eq(sequences.isTemplate, false)))
      .orderBy(desc(sequences.updatedAt));
    const enrolled = await liveEnrolledCounts(db, ctx.workspace.id);
    return rows
      .filter((s) => seesSequence({ role: ctx.member.role, userId: ctx.user.id }, s))
      .map((s) => ({ ...s, enrolledCount: enrolled.get(s.id) ?? 0 }));
  }),

  /** The shared template library (admin-published master sequences reps fork). */
  listTemplates: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    const rows = await db.select().from(sequences)
      .where(and(eq(sequences.workspaceId, ctx.workspace.id), eq(sequences.isTemplate, true)))
      .orderBy(desc(sequences.updatedAt));
    if (roleRank(ctx.member.role) >= roleRank("manager")) return rows;
    const me = ctx.user.id;
    return rows.filter((s) => s.visibility === "team" || s.ownerUserId === me);
  }),

  get: workspaceProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [row] = await db.select().from(sequences).where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
    if (!row) return null;
    const enrolled = await liveEnrolledCounts(db, ctx.workspace.id);
    return { ...row, enrolledCount: enrolled.get(row.id) ?? 0 };
  }),

  /** Whether an If / then step in this sequence can hear about clicks at all (services/email/sequenceClicks). */
  clickReporting: workspaceProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [row] = await db.select({ id: sequences.id, assignedToUserId: sequences.assignedToUserId, ownerUserId: sequences.ownerUserId })
      .from(sequences).where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id))).limit(1);
    if (!row) return null;
    return { clicks: await sequenceClickReporting(db, ctx.workspace.id, row) };
  }),

  create: repProcedure.input(z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    steps: z.array(stepSchema).default([]),
    /** The product or service it sells; none is the company as a whole. */
    productId: z.number().int().positive().nullable().optional(),
  })).mutation(async ({ ctx, input }) => {
    await checkPermission(ctx, "manage_sequences");
    assertBranchesValid(input.steps);
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await assertInWorkspace(db, products, input.productId, ctx.workspace.id, "Product");
    const r = await db.insert(sequences).values({ ...input, workspaceId: ctx.workspace.id, ownerUserId: ctx.user.id, status: "draft" });
    return { id: Number((r as any)[0]?.insertId ?? 0) };
  }),

  /** Admin publishes a sequence to the shared template library. */
  publishAsTemplate: adminWsProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.update(sequences).set({ isTemplate: true, visibility: "team" } as never)
      .where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "sequence", entityId: input.id, after: { op: "publish_template" } });
    return { ok: true };
  }),

  /** Admin removes a sequence from the template library (back to a normal sequence). */
  unpublishTemplate: adminWsProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.update(sequences).set({ isTemplate: false } as never)
      .where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  /** A rep forks a template into their OWN editable, private sequence. */
  fork: repProcedure.input(z.object({
    templateId: z.number(),
    name: z.string().optional(),
    /** What the copy sells; not said, what the template does. */
    productId: z.number().int().positive().nullable().optional(),
  })).mutation(async ({ ctx, input }) => {
    await checkPermission(ctx, "manage_sequences");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await assertInWorkspace(db, products, input.productId, ctx.workspace.id, "Product");
    const [tpl] = await db.select().from(sequences).where(and(eq(sequences.id, input.templateId), eq(sequences.workspaceId, ctx.workspace.id)));
    if (!tpl) throw new TRPCError({ code: "NOT_FOUND" });
    const me = ctx.user.id;
    const privileged = roleRank(ctx.member.role) >= roleRank("manager");
    if (!tpl.isTemplate || !(tpl.visibility === "team" || tpl.ownerUserId === me || privileged)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Template not available to fork" });
    }
    const r = await db.insert(sequences).values({
      workspaceId: ctx.workspace.id,
      name: input.name || `${tpl.name} (copy)`,
      description: tpl.description,
      status: "draft",
      steps: tpl.steps,
      enrollmentTrigger: tpl.enrollmentTrigger,
      dailyCap: tpl.dailyCap,
      ownerUserId: me,
      exitConditions: tpl.exitConditions,
      settings: tpl.settings,
      isTemplate: false,
      visibility: "private",
      sourceTemplateId: tpl.id,
      productId: input.productId ?? tpl.productId,
    } as never);
    const id = Number((r as any)[0]?.insertId ?? 0);
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: me, action: "create", entityType: "sequence", entityId: id, after: { op: "fork_template", sourceTemplateId: tpl.id } });
    return { id };
  }),

  /** Manager/admin assigns a sequence or template to a specific rep. */
  assign: managerProcedure.input(z.object({ id: z.number(), userId: z.number().nullable() })).mutation(async ({ ctx, input }) => {
    await checkPermission(ctx, "manage_sequences");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    // The rep it is assigned to works here (audit 2026-10-20, X1.1): any
    // user id was stored, another workspace's included. Null unassigns.
    await assertOwnerInWorkspace(ctx.workspace.id, input.userId);
    await db.update(sequences).set({ assignedToUserId: input.userId } as never)
      .where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "sequence", entityId: input.id, after: { op: "assign", assignedToUserId: input.userId } });
    return { ok: true };
  }),

  /** Owner (or manager+) sets a sequence's visibility (private vs team-shared). */
  setVisibility: repProcedure.input(z.object({ id: z.number(), visibility: z.enum(["private", "team"]) })).mutation(async ({ ctx, input }) => {
    // Publishing your private sequence to the whole team is authoring, not
    // reading: the rank check below passes for the owner, so without this a
    // member with manage_sequences denied could not edit their sequence but
    // could still hand it to everyone. Added 2026-09-20 with `assign` above.
    await checkPermission(ctx, "manage_sequences");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [seq] = await db.select({ ownerUserId: sequences.ownerUserId }).from(sequences)
      .where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
    if (!seq) throw new TRPCError({ code: "NOT_FOUND" });
    if (seq.ownerUserId !== ctx.user.id && roleRank(ctx.member.role) < roleRank("manager")) {
      throw new TRPCError({ code: "FORBIDDEN" });
    }
    await db.update(sequences).set({ visibility: input.visibility } as never)
      .where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  // Strict allow-list of editable columns. Previously this accepted
  // z.record(z.string(), z.any()) and forwarded straight to SET, which
  // let reps write `status`, `enrolledCount`, `workspaceId`,
  // `ownerUserId`, bypassing setStatus validation and the canvas-edit
  // lock. Now any unknown key is rejected at the input boundary.
  // Use setStatus / updateSteps / updateMeta / saveCanvas for the
  // domain-specific paths.
  update: repProcedure.input(z.object({
    id: z.number(),
    patch: z.object({
      name: z.string().min(1).max(200).optional(),
      description: z.string().max(2000).nullable().optional(),
      dailyCap: z.number().int().min(0).max(10000).nullable().optional(),
      productId: z.number().int().positive().nullable().optional(),
    }).strict(),
  })).mutation(async ({ ctx, input }) => {
    await checkPermission(ctx, "manage_sequences");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await assertTemplateEditable(db, ctx, input.id);
    if (Object.keys(input.patch).length === 0) return { ok: true };
    await assertInWorkspace(db, products, input.patch.productId, ctx.workspace.id, "Product");
    await db.update(sequences).set(input.patch).where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),
  updateMeta: repProcedure.input(z.object({
    id: z.number(),
    name: z.string().min(1).max(200).optional(),
    description: z.string().optional(),
    dailyCap: z.number().int().min(1).max(10000).nullable().optional(),
    exitConditions: z.array(z.object({ type: z.enum(["reply","bounce","unsubscribe","goal_met","manual"]), enabled: z.boolean() })).optional(),
    settings: z.object({
      /** null = use the workspace's time zone. */
      timezone: z.string().max(64).refine(isValidTimezone, { message: "That isn't a time zone this server knows." }).nullable().optional(),
      sendWindowStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
      sendWindowEnd: z.string().regex(/^\d{2}:\d{2}$/).optional(),
      skipWeekends: z.boolean().optional(),
      replyDetection: z.boolean().optional(),
      /** Stop a person when they book a meeting (@shared/sequenceBookingStop). On unless false. */
      stopOnBooking: z.boolean().optional(),
      /**
       * Review or auto-send for this sequence (audit 2026-10-20, F22): null or
       * "workspace" follows the workspace switch; a threshold or unscored
       * choice of null falls back to the workspace's.
       */
      autoSend: z.enum(["workspace", "review", "auto"]).nullable().optional(),
      autoSendScoreMin: z.number().int().min(0).max(100).nullable().optional(),
      autoSendAllowUnscored: z.boolean().nullable().optional(),
      /** Each step in the recipient's own time zone (F18). Off unless set. */
      recipientTime: z.boolean().nullable().optional(),
    }).optional(),
  })).mutation(async ({ ctx, input }) => {
    await checkPermission(ctx, "manage_sequences");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await assertTemplateEditable(db, ctx, input.id);
    const { id, settings, ...patch } = input;
    /**
     * MERGE, don't replace (audit 2026-10-20, O9). The settings dialog sends
     * the four fields it shows, and replacing the stored object with them
     * dropped the time zone the canvas had saved — so the window silently fell
     * back to UTC. Keys the caller did not send keep their stored value; a
     * null time zone clears it back to the workspace's.
     */
    let mergedSettings: Record<string, unknown> | undefined;
    if (settings) {
      const [cur] = await db.select({ settings: sequences.settings }).from(sequences)
        .where(and(eq(sequences.id, id), eq(sequences.workspaceId, ctx.workspace.id)));
      if (!cur) throw new TRPCError({ code: "NOT_FOUND" });
      mergedSettings = { ...((cur.settings ?? {}) as Record<string, unknown>) };
      for (const [k, v] of Object.entries(settings)) {
        if (v === undefined) continue;
        if (v === null) delete mergedSettings[k];
        else mergedSettings[k] = v;
      }
    }
    await db.update(sequences).set({ ...patch, ...(mergedSettings ? { settings: mergedSettings } : {}) })
      .where(and(eq(sequences.id, id), eq(sequences.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),
  updateSteps: repProcedure.input(z.object({
    id: z.number(),
    steps: z.array(stepSchema),
  })).mutation(async ({ ctx, input }) => {
    await checkPermission(ctx, "manage_sequences");
    assertBranchesValid(input.steps);
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [seq] = await db.select().from(sequences).where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
    if (!seq) throw new TRPCError({ code: "NOT_FOUND" });
    if (seq.isTemplate && seq.ownerUserId !== ctx.user.id && roleRank(ctx.member.role) < roleRank("manager")) {
      throw new TRPCError({ code: "FORBIDDEN", message: "This is a shared template — fork it to make your own editable copy." });
    }
    // Steps are editable in draft + paused states. Pausing is precisely
    // the lever a user pulls when they want to make changes safely
    // without new sends going out. Only block while actively running
    // (status=active) or after archival.
    if (seq.status === "active" || seq.status === "archived") {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot edit steps while sequence is running. Pause it first." });
    }
    await db.update(sequences).set({ steps: input.steps, updatedAt: new Date() }).where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));

    // Sync → canvas. Replace the canvas with a linearized chain so the
    // user opening the Canvas view immediately after sees the same steps
    // (and the canvas isn't stuck on whatever shape it had before).
    const { nodes: cnodes, edges: cedges } = stepsToCanvas(input.steps as ListStep[]);
    await db.delete(sequenceNodes).where(and(eq(sequenceNodes.sequenceId, input.id), eq(sequenceNodes.workspaceId, ctx.workspace.id)));
    await db.delete(sequenceEdges).where(and(eq(sequenceEdges.sequenceId, input.id), eq(sequenceEdges.workspaceId, ctx.workspace.id)));
    if (cnodes.length > 0) {
      await db.insert(sequenceNodes).values(cnodes.map((n) => ({
        id: n.id, sequenceId: input.id, workspaceId: ctx.workspace.id,
        type: n.type, positionX: n.positionX, positionY: n.positionY, data: n.data,
      })));
    }
    if (cedges.length > 0) {
      await db.insert(sequenceEdges).values(cedges.map((e) => ({
        id: e.id, sequenceId: input.id, workspaceId: ctx.workspace.id,
        source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null, label: e.label ?? null,
      })));
    }
    return { ok: true };
  }),

  delete: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    await checkPermission(ctx, "manage_sequences");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    // Verify ownership first so we can fail fast (and so a NOT_FOUND
    // produces a clean 404 instead of a no-op).
    const [seq] = await db
      .select({ id: sequences.id })
      .from(sequences)
      .where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)))
      .limit(1);
    if (!seq) throw new TRPCError({ code: "NOT_FOUND" });
    await assertTemplateEditable(db, ctx, input.id);

    // Cascade — without these, child rows became orphans pointing at
    // a tombstone. emailDrafts kept their sequenceId so analytics
    // misattributed; processEnrollments tripped over `if (!seq)`
    // every tick for each orphaned enrollment.
    //
    // Order matters: delete children BEFORE the parent so any FK that
    // might exist on prod (Drizzle journal doesn't always emit them
    // but other tooling can add them out-of-band) doesn't trip.
    const wsCond = (col: any) => eq(col, ctx.workspace.id);
    await db
      .delete(enrollments)
      .where(and(eq(enrollments.sequenceId, input.id), wsCond(enrollments.workspaceId)));
    /**
     * Only the drafts that never went out (audit 2026-10-20, O22). A sent
     * email's row is what the unsubscribe link in it, its open and click
     * tracking and a reply to it all resolve through, so deleting it broke
     * the unsubscribe link in mail already delivered. Sent drafts, and any
     * being sent or failed mid-send (they may have gone), are kept, still
     * naming the sequence they came from.
     */
    await db
      .delete(emailDrafts)
      .where(and(eq(emailDrafts.sequenceId, input.id), wsCond(emailDrafts.workspaceId), inArray(emailDrafts.status, NEVER_SENT_DRAFT_STATUSES)));
    await db
      .delete(sequenceAbVariants)
      .where(and(eq(sequenceAbVariants.sequenceId, input.id), wsCond(sequenceAbVariants.workspaceId)));
    await db
      .delete(sequenceEdges)
      .where(and(eq(sequenceEdges.sequenceId, input.id), wsCond(sequenceEdges.workspaceId)));
    await db
      .delete(sequenceNodes)
      .where(and(eq(sequenceNodes.sequenceId, input.id), wsCond(sequenceNodes.workspaceId)));
    /**
     * Clear the INBOUND pointers too.
     *
     * The cascade above removed the rows that belong to this sequence. These
     * are the rows that merely POINT at it — a form, a landing page or a chat
     * agent configured to auto-enrol whatever it captures. Deleting the
     * sequence used to leave those pointing at a tombstone, and none of them
     * checks the target exists before enrolling: the chat agent inserts an
     * enrollment with `sequenceId: agent.autoEnrollSequenceId` directly. The
     * next visitor to convert therefore recreated exactly the orphan this
     * cascade was written to prevent — `processEnrollments` tripping over
     * `if (!seq)` every tick — just through a different door, and on the one
     * path that runs unattended.
     *
     * Segment rules cannot be nulled (sequenceId is NOT NULL) and a rule with
     * no target is not a rule, so those are deleted outright.
     */
    await db.update(forms).set({ autoEnrollSequenceId: null } as never)
      .where(and(eq(forms.autoEnrollSequenceId, input.id), wsCond(forms.workspaceId)));
    await db.update(landingPages).set({ autoEnrollSequenceId: null } as never)
      .where(and(eq(landingPages.autoEnrollSequenceId, input.id), wsCond(landingPages.workspaceId)));
    await db.update(chatAgents).set({ autoEnrollSequenceId: null } as never)
      .where(and(eq(chatAgents.autoEnrollSequenceId, input.id), wsCond(chatAgents.workspaceId)));
    await db.delete(segmentSequenceRules)
      .where(and(eq(segmentSequenceRules.sequenceId, input.id), wsCond(segmentSequenceRules.workspaceId)));

    await db
      .delete(sequences)
      .where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  setStatus: repProcedure.input(z.object({ id: z.number(), status: z.enum(["draft", "active", "paused", "archived"]) })).mutation(async ({ ctx, input }) => {
    /**
     * PAUSING IS THE SAFETY LEVER, NOT AN EDIT — and it is deliberately left
     * open to a member whose manage_sequences is denied. `updateSteps` above
     * literally tells the user "Pause it first", so a rep who can see a
     * sequence sending the wrong thing but cannot stop it is a worse outcome
     * than a rep who can stop one they may not edit. Every other transition
     * (starting it, archiving it, putting it back to draft) is managing the
     * sequence and is gated. Do not "tidy" this into a single call.
     */
    if (input.status !== "paused") await checkPermission(ctx, "manage_sequences");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await assertTemplateEditable(db, ctx, input.id);
    // A LinkedIn DM with no message cannot run (audit 2026-10-20, O7): refuse
    // to START a sequence carrying one, rather than skip it at send time. Not
    // checked on save — a canvas autosaves while a step is still being written.
    if (input.status === "active") {
      const [cur] = await db.select({ steps: sequences.steps }).from(sequences)
        .where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
      const steps = Array.isArray(cur?.steps) ? (cur!.steps as Array<Record<string, unknown>>) : [];
      const empty = steps.findIndex((s) => s.type === "linkedin_dm" && s.enabled !== false
        && !String(s.body ?? s.linkedinMessage ?? "").trim());
      if (empty >= 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Step ${empty + 1} is a LinkedIn message with no text — write it, or remove the step, before activating.` });
      }
    }
    await db.update(sequences).set({ status: input.status }).where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
    /**
     * Pausing (or returning to draft) HOLDS the enrolments: the engine leaves
     * them where they are and they continue on reactivation. It used to exit
     * every one of them on the next tick, for good (audit 2026-10-20, O1).
     * Archiving is the one transition that ends them.
     */
    if (input.status === "archived") {
      await db.update(enrollments).set({ status: "exited", resumeAt: null })
        .where(and(
          eq(enrollments.sequenceId, input.id),
          eq(enrollments.workspaceId, ctx.workspace.id),
          inArray(enrollments.status, ["active", "paused"]),
        ));
    }
    return { ok: true };
  }),

  /* ── Canvas ── */
  getCanvas: workspaceProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return { nodes: [], edges: [], version: "" };
    const [nodes, edges, [seq]] = await Promise.all([
      db.select().from(sequenceNodes).where(and(eq(sequenceNodes.sequenceId, input.id), eq(sequenceNodes.workspaceId, ctx.workspace.id))),
      db.select().from(sequenceEdges).where(and(eq(sequenceEdges.sequenceId, input.id), eq(sequenceEdges.workspaceId, ctx.workspace.id))),
      db.select().from(sequences).where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id))).limit(1),
    ]);
    // Lazy hydration: legacy sequences created before the canvas existed
    // have steps[] but no canvas rows. Derive a canvas from steps on read
    // so the canvas view isn't empty. We don't persist here — the next
    // saveCanvas writes the user's positions.
    // The STORED canvas's version — what a save made from this view must
    // still find there (saveCanvas's baseVersion, audit 2026-10-20, L2).
    const version = canvasVersion(nodes, edges);
    if (nodes.length === 0 && seq && Array.isArray(seq.steps) && (seq.steps as unknown[]).length > 0) {
      const derived = stepsToCanvas(seq.steps as ListStep[]);
      const now = new Date();
      // Pad with sequenceId/workspaceId/timestamps so the derived shape
      // matches a real DB row — the client expects the full row shape.
      return {
        version,
        nodes: derived.nodes.map((n) => ({
          ...n,
          sequenceId: input.id,
          workspaceId: ctx.workspace.id,
          createdAt: now,
          updatedAt: now,
        })),
        edges: derived.edges.map((e) => ({
          ...e,
          sequenceId: input.id,
          workspaceId: ctx.workspace.id,
          sourceHandle: e.sourceHandle ?? null,
          label: e.label ?? null,
          createdAt: now,
        })),
      };
    }
    return { nodes, edges, version };
  }),

  saveCanvas: repProcedure
    .input(z.object({
      id: z.number(),
      nodes: z.array(z.object({
        id: z.string(),
        type: z.enum(["start", "email", "wait", "condition", "action", "goal", "linkedin_dm", "linkedin_invite"]),
        positionX: z.number(),
        positionY: z.number(),
        data: z.record(z.string(), z.any()),
      })),
      edges: z.array(z.object({
        id: z.string(),
        source: z.string(),
        target: z.string(),
        sourceHandle: z.string().nullable().optional(),
        label: z.string().nullable().optional(),
      })),
      /**
       * The version (getCanvas.version) this edit was made on. If the stored
       * canvas has changed since — a teammate's save — the save is refused
       * rather than writing over their work (audit 2026-10-20, L2).
       */
      baseVersion: z.string().max(64).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      await checkPermission(ctx, "manage_sequences");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Verify sequence belongs to workspace
      const [seq] = await db.select().from(sequences).where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
      if (!seq) throw new TRPCError({ code: "NOT_FOUND" });
      if (seq.isTemplate && seq.ownerUserId !== ctx.user.id && roleRank(ctx.member.role) < roleRank("manager")) {
        throw new TRPCError({ code: "FORBIDDEN", message: "This is a shared template — fork it to make your own editable copy." });
      }
      // Canvas is editable in draft + paused states; paused means the
      // user explicitly stopped sending to make changes. Only running or
      // archived sequences are locked.
      if (seq.status === "active" || seq.status === "archived") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot edit canvas while sequence is running. Pause it first." });
      }
      const storedCanvas = async () => {
        const [n, e] = await Promise.all([
          db.select().from(sequenceNodes).where(and(eq(sequenceNodes.sequenceId, input.id), eq(sequenceNodes.workspaceId, ctx.workspace.id))),
          db.select().from(sequenceEdges).where(and(eq(sequenceEdges.sequenceId, input.id), eq(sequenceEdges.workspaceId, ctx.workspace.id))),
        ]);
        return canvasVersion(n, e);
      };
      if (input.baseVersion !== undefined && (await storedCanvas()) !== input.baseVersion) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Someone else changed this sequence since you opened it. Reload to see their changes; yours were not saved.",
        });
      }
      // Replace all nodes + edges atomically
      await db.delete(sequenceNodes).where(and(eq(sequenceNodes.sequenceId, input.id), eq(sequenceNodes.workspaceId, ctx.workspace.id)));
      await db.delete(sequenceEdges).where(and(eq(sequenceEdges.sequenceId, input.id), eq(sequenceEdges.workspaceId, ctx.workspace.id)));
      if (input.nodes.length > 0) {
        await db.insert(sequenceNodes).values(input.nodes.map((n) => ({
          id: n.id,
          sequenceId: input.id,
          workspaceId: ctx.workspace.id,
          type: n.type,
          positionX: n.positionX,
          positionY: n.positionY,
          data: n.data,
        })));
      }
      if (input.edges.length > 0) {
        await db.insert(sequenceEdges).values(input.edges.map((e) => ({
          id: e.id,
          sequenceId: input.id,
          workspaceId: ctx.workspace.id,
          source: e.source,
          target: e.target,
          sourceHandle: e.sourceHandle ?? null,
          label: e.label ?? null,
        })));
      }
      // Sync → list view. Derive a linear steps[] from the canvas graph
      // so the regular edit view + the dispatch engine (which reads
      // sequences.steps) reflect the new canvas immediately. Without
      // this, the engine kept sending the old pre-canvas-edit steps and
      // the list view kept showing them.
      const derivedSteps = canvasToSteps(input.nodes as CanvasNode[], input.edges as CanvasEdge[]);
      await db
        .update(sequences)
        .set({ steps: derivedSteps, updatedAt: new Date() })
        .where(and(eq(sequences.id, input.id), eq(sequences.workspaceId, ctx.workspace.id)));
      return { ok: true, syncedSteps: derivedSteps.length, version: await storedCanvas() };
    }),

  /* ── Enrollments ── */
  listEnrollments: workspaceProcedure.input(z.object({ sequenceId: z.number().optional() }).optional()).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return [];
    // The sequence filter in SQL (audit 2026-10-20, O41): every caller names a
    // sequence, and this read every enrolment in the workspace to keep one's.
    const scoped = await db.select().from(enrollments).where(and(
      eq(enrollments.workspaceId, ctx.workspace.id),
      input?.sequenceId ? eq(enrollments.sequenceId, input.sequenceId) : undefined,
    ));
    // Resolve WHO each enrollment is (owner ask 2026-09-20): the panel used
    // to render "Enrollment #372" — an id with no name and no way to open
    // the person. One batched lookup per referenced table; personId is the
    // /prospects/:id link (contacts resolve through their person link).
    const contactIds: number[] = [];
    const leadIds: number[] = [];
    const prospectIds: number[] = [];
    for (const r of scoped) {
      if (r.contactId) contactIds.push(r.contactId);
      else if (r.leadId) leadIds.push(r.leadId);
      else if (r.prospectId) prospectIds.push(r.prospectId);
    }
    const [cRows, lRows, pRows] = await Promise.all([
      contactIds.length ? db.select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, personProspectId: contacts.personProspectId }).from(contacts).where(and(eq(contacts.workspaceId, ctx.workspace.id), inArray(contacts.id, contactIds))) : Promise.resolve([]),
      leadIds.length ? db.select({ id: leads.id, firstName: leads.firstName, lastName: leads.lastName }).from(leads).where(and(eq(leads.workspaceId, ctx.workspace.id), inArray(leads.id, leadIds))) : Promise.resolve([]),
      prospectIds.length ? db.select({ id: prospects.id, firstName: prospects.firstName, lastName: prospects.lastName }).from(prospects).where(and(eq(prospects.workspaceId, ctx.workspace.id), inArray(prospects.id, prospectIds))) : Promise.resolve([]),
    ]);
    const cMap: Record<number, { name: string; personId: number | null }> = {};
    for (const c of cRows as any[]) cMap[c.id] = { name: `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim(), personId: c.personProspectId ?? null };
    const lMap: Record<number, string> = {};
    for (const l of lRows as any[]) lMap[l.id] = `${l.firstName ?? ""} ${l.lastName ?? ""}`.trim();
    const pMap: Record<number, string> = {};
    for (const p of pRows as any[]) pMap[p.id] = `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim();
    /**
     * "Next send at" per person (audit 2026-10-20, F18): when the next step
     * is due, moved into the sequence's send window, in the zone it runs in:
     * the person's own when the sequence sends in each person's time zone,
     * else the sequence's (or the workspace's). Only for one sequence's list,
     * where the window is known.
     */
    const timing = new Map<number, { nextSendAt: number | null; sendZone: string; zoneSource: string }>();
    if (input?.sequenceId) {
      const [seqRow] = await db.select({ settings: sequences.settings }).from(sequences)
        .where(and(eq(sequences.id, input.sequenceId), eq(sequences.workspaceId, ctx.workspace.id))).limit(1);
      if (seqRow) {
        const st = (seqRow.settings ?? {}) as { timezone?: string; sendWindowStart?: string; sendWindowEnd?: string; skipWeekends?: boolean };
        const seqZone = st.timezone || (await getWorkspaceTimezone(ctx.workspace.id));
        const window = { sendWindowStart: st.sendWindowStart || "08:00", sendWindowEnd: st.sendWindowEnd || "18:00", skipWeekends: st.skipWeekends !== false };
        const running = scoped.filter((r) => r.status === "active");
        const zones = sequenceUsesRecipientTime(seqRow.settings) && running.length
          ? await enrollmentRecipientZones(db, ctx.workspace.id, running, seqZone)
          : null;
        for (const r of running) {
          const z = zones?.get(r.id) ?? { zone: seqZone, source: "sequence" as const };
          timing.set(r.id, { nextSendAt: nextSendAt(r, z.zone, window), sendZone: z.zone, zoneSource: z.source });
        }
      }
    }
    return scoped.map((r) => ({
      ...r,
      nextSendAt: timing.get(r.id)?.nextSendAt ?? null,
      sendZone: timing.get(r.id)?.sendZone ?? null,
      zoneSource: timing.get(r.id)?.zoneSource ?? null,
      personName: r.contactId ? (cMap[r.contactId]?.name ?? null)
        : r.leadId ? (lMap[r.leadId] ?? null)
        : r.prospectId ? (pMap[r.prospectId] ?? null)
        : null,
      // A link only to somebody who is still there (2027-01-01).
      personId: r.prospectId ? (r.prospectId in pMap ? r.prospectId : null) : r.contactId ? cMap[r.contactId]?.personId ?? null : null,
      leadHref: r.leadId && r.leadId in lMap ? `/leads/${r.leadId}` : null,
    }));
  }),

  enroll: repProcedure.input(z.object({ sequenceId: z.number(), contactId: z.number().optional(), leadId: z.number().optional() })).mutation(async ({ ctx, input }) => {
    if (!input.contactId && !input.leadId) throw new TRPCError({ code: "BAD_REQUEST", message: "contactId or leadId required" });
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    /**
     * 🔴 EVERY ID IS CHECKED AGAINST THE WORKSPACE (audit 2026-10-20, C9).
     * None was: an enrolment row in THIS workspace could name another
     * tenant's sequence, contact or lead, and the engine then read that
     * person's email by id and wrote it onto a draft here, ready to send.
     */
    const [seq] = await db.select({ id: sequences.id, status: sequences.status }).from(sequences)
      .where(and(eq(sequences.id, input.sequenceId), eq(sequences.workspaceId, ctx.workspace.id)));
    if (!seq) throw new TRPCError({ code: "NOT_FOUND", message: "Sequence not found" });
    if (seq.status === "archived") throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot enroll into an archived sequence." });
    if (input.contactId) {
      const [c] = await db.select({ id: contacts.id }).from(contacts)
        .where(and(eq(contacts.id, input.contactId), eq(contacts.workspaceId, ctx.workspace.id)));
      if (!c) throw new TRPCError({ code: "NOT_FOUND", message: "Contact not found" });
    }
    if (input.leadId) {
      const [l] = await db.select({ id: leads.id }).from(leads)
        .where(and(eq(leads.id, input.leadId), eq(leads.workspaceId, ctx.workspace.id)));
      if (!l) throw new TRPCError({ code: "NOT_FOUND", message: "Lead not found" });
    }
    // The ONE suppression check, at enrolment as at every send (A8): someone
    // who said no — on either list, by address, LinkedIn profile or company
    // domain — is not enrolled. A bounce alone does not stop enrolment; it
    // stops the email steps when they come.
    const suppressed = await findSuppression(ctx.workspace.id, await recordSuppressionTarget(ctx.workspace.id, input.contactId
      ? { relatedType: "contact", relatedId: input.contactId }
      : { relatedType: "lead", relatedId: input.leadId }), "any");
    if (suppressed) {
      throw new TRPCError({ code: "BAD_REQUEST", message: `Not enrolled: this person's ${describeSuppression(suppressed)}.` });
    }
    // Then the screen every other enrolment passes (2026-12-24): this one
    // looked at the contact's own invalid mark and nothing else, so it put in
    // someone already enrolled, or that a campaign was working.
    const screened = await screenEnrollmentCandidates(db, ctx.workspace.id, input.sequenceId, {
      contactIds: input.contactId ? [input.contactId] : [], leadIds: !input.contactId && input.leadId ? [input.leadId] : [], prospectIds: [],
    });
    if (screened.contactIds.length + screened.leadIds.length === 0) {
      const why = screened.skipped.invalidEmail > 0
        ? "their email address is invalid, and this workspace blocks those from sequences. Verify or update it to proceed"
        : screened.skipped.alreadyEnrolled > 0 ? "they are already in this sequence"
        : screened.skipped.inCampaign > 0 ? "a campaign is already working them"
        : screened.skipped.setAside > 0 ? "they are archived in People, or marked as having left the company"
        : "they are on a suppression list";
      throw new TRPCError({ code: "BAD_REQUEST", message: `Not enrolled: ${why}.` });
    }
    await db.insert(enrollments).values({
      workspaceId: ctx.workspace.id,
      sequenceId: input.sequenceId,
      contactId: input.contactId ?? null,
      leadId: input.leadId ?? null,
      status: "active",
      currentStep: 0,
      nextActionAt: new Date(),
    });
    // A paused or draft sequence holds new enrolments until it is activated
    // (O1); the caller says so rather than implying they are on their way.
    return { ok: true, heldUntilActive: seq.status !== "active" };
  }),

  /**
   * Bulk enroll many contacts, leads, and/or prospects into a single
   * sequence in one call.
   *
   * Prospects are enrolled NATIVELY (migration 0085 added prospectId
   * to the enrollments table). No auto-promotion to contacts happens;
   * the send engine looks up each prospect's email directly. The user
   * stays in the Prospect record-type until they decide to promote.
   *
   * - Dedups against existing non-exited enrollments per target type
   *   (a prospect that's already enrolled is skipped, a contact that
   *   was promoted from a prospect won't shadow the prospect's row).
   * - Honors workspaceSettings.blockInvalidEmailsFromSequences:
   *     * contacts: blocked when emailVerificationStatus="invalid"
   *     * prospects: blocked when email is missing or
   *       emailStatus/verificationStatus suggests it's bad
   *   Both flow into the same blockedInvalidEmail counter.
   * - Leads have no per-record email-verification status today, so the
   *   block guard is contact + prospect only.
   *
   * Returns granular counts so the UI can render an actionable toast.
   */
  bulkEnroll: repProcedure
    .input(z.object({
      sequenceId: z.number(),
      contactIds: z.array(z.number()).optional(),
      leadIds: z.array(z.number()).optional(),
      prospectIds: z.array(z.number()).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const contactIds = Array.from(new Set(input.contactIds ?? []));
      const leadIds = Array.from(new Set(input.leadIds ?? []));
      let prospectIds = Array.from(new Set(input.prospectIds ?? []));
      if (contactIds.length === 0 && leadIds.length === 0 && prospectIds.length === 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Pick at least one contact, lead, or prospect." });
      }

      // Verify the sequence exists in this workspace before we do any work.
      const [seq] = await db.select({ id: sequences.id, status: sequences.status })
        .from(sequences)
        .where(and(eq(sequences.id, input.sequenceId), eq(sequences.workspaceId, ctx.workspace.id)));
      if (!seq) throw new TRPCError({ code: "NOT_FOUND", message: "Sequence not found" });
      if (seq.status === "archived") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot enroll into an archived sequence." });
      }

      // ── Every id must be this workspace's (audit 2026-10-20, C9) ──
      // Contact and lead ids were never checked unless the invalid-email
      // setting happened to be on, so foreign ids went straight into
      // enrollments and the engine mailed another tenant's people from here.
      // Refused as a whole rather than trimmed: the UI only ever sends ids it
      // listed, so a stranger in the batch is a crafted call, not a race.
      const own = async (tbl: typeof contacts | typeof leads | typeof prospects, ids: number[]): Promise<number> => {
        if (ids.length === 0) return 0;
        const rows = await db.select({ id: tbl.id }).from(tbl)
          .where(and(eq(tbl.workspaceId, ctx.workspace.id), inArray(tbl.id, ids)));
        return ids.length - rows.length;
      };
      const foreign = (await own(contacts, contactIds)) + (await own(leads, leadIds)) + (await own(prospects, prospectIds));
      if (foreign > 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: `${foreign} of the selected records were not found in this workspace — nothing was enrolled.` });
      }

      // Invalid address, already enrolled (by id or email), worked by an ARE
      // campaign, suppressed — the one screen every enrolment passes (P2).
      const screened = await screenEnrollmentCandidates(db, ctx.workspace.id, input.sequenceId, { contactIds, leadIds, prospectIds });
      const finalContactIds = screened.contactIds;
      const finalLeadIds = screened.leadIds;
      const finalProspectIds = screened.prospectIds;
      const { alreadyEnrolled: skippedAlreadyEnrolled, invalidEmail: blockedInvalidEmail, inCampaign: skippedInCampaign, suppressed: skippedSuppressed, setAside: skippedSetAside } = screened.skipped;

      const now = new Date();
      const rows: any[] = [];
      for (const cid of finalContactIds) rows.push({
        workspaceId: ctx.workspace.id, sequenceId: input.sequenceId,
        contactId: cid, leadId: null, prospectId: null,
        status: "active" as const, currentStep: 0, nextActionAt: now,
      });
      for (const lid of finalLeadIds) rows.push({
        workspaceId: ctx.workspace.id, sequenceId: input.sequenceId,
        contactId: null, leadId: lid, prospectId: null,
        status: "active" as const, currentStep: 0, nextActionAt: now,
      });
      for (const pid of finalProspectIds) rows.push({
        workspaceId: ctx.workspace.id, sequenceId: input.sequenceId,
        contactId: null, leadId: null, prospectId: pid,
        status: "active" as const, currentStep: 0, nextActionAt: now,
      });
      if (rows.length > 0) await db.insert(enrollments).values(rows);

      return {
        enrolled: rows.length,
        skippedAlreadyEnrolled,
        blockedInvalidEmail,
        /** Skipped because an ARE campaign is actively working them. */
        skippedInCampaign,
        /** Skipped because they are suppressed (services/suppression). */
        skippedSuppressed,
        /** Skipped because they are archived in People or marked as having left. */
        skippedSetAside,
        /** The sequence is paused or a draft: these wait until it is activated (O1). */
        heldUntilActive: seq.status !== "active",
      };
    }),

  pauseEnrollment: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    // resumeAt: null on all three manual transitions — a rep acting on a row
    // that an OOO snooze had already stamped must not inherit its pending
    // wake-up (0181). Their decision is the later one.
    // Active only: "pausing" a finished or exited row used to re-open it. And it
    // says so, as Resume does: a stale tab must not report a pause that didn't
    // happen. pauseOnReply is not this: it files a "Reply detected" task.
    const [enr] = await db.select({ status: enrollments.status }).from(enrollments)
      .where(and(eq(enrollments.id, input.id), eq(enrollments.workspaceId, ctx.workspace.id)));
    if (!enr) throw new TRPCError({ code: "NOT_FOUND" });
    if (enr.status !== "active") throw new TRPCError({ code: "BAD_REQUEST", message: `Only an active enrolment can be paused (this one is ${enr.status}).` });
    await db.update(enrollments).set({ status: "paused", resumeAt: null }).where(and(eq(enrollments.id, input.id), eq(enrollments.workspaceId, ctx.workspace.id), eq(enrollments.status, "active")));
    return { ok: true };
  }),

  resumeEnrollment: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    /**
     * Paused only — resuming a finished or exited enrolment restarted it — and
     * the step keeps the time it was due: this set nextActionAt to now, which
     * sent the next email the moment someone pressed Resume however recently
     * the last had gone (audit 2026-10-20, "resume → spaced steps").
     */
    const [enr] = await db.select({ status: enrollments.status, nextActionAt: enrollments.nextActionAt }).from(enrollments)
      .where(and(eq(enrollments.id, input.id), eq(enrollments.workspaceId, ctx.workspace.id)));
    if (!enr) throw new TRPCError({ code: "NOT_FOUND" });
    if (enr.status !== "paused") throw new TRPCError({ code: "BAD_REQUEST", message: `Only a paused enrolment can be resumed (this one is ${enr.status}).` });
    await db.update(enrollments).set({ status: "active", nextActionAt: resumeNextActionAt(enr.nextActionAt), resumeAt: null })
      .where(and(eq(enrollments.id, input.id), eq(enrollments.workspaceId, ctx.workspace.id), eq(enrollments.status, "paused")));
    return { ok: true };
  }),

  exitEnrollment: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    // Active or paused only. A stale tab must not rewrite someone who finished
    // as exited, which also moves the sequence's exit rate.
    const [enr] = await db.select({ status: enrollments.status }).from(enrollments)
      .where(and(eq(enrollments.id, input.id), eq(enrollments.workspaceId, ctx.workspace.id)));
    if (!enr) throw new TRPCError({ code: "NOT_FOUND" });
    if (enr.status !== "active" && enr.status !== "paused") throw new TRPCError({ code: "BAD_REQUEST", message: `Only an active or paused enrolment can be exited (this one is ${enr.status}).` });
    await db.update(enrollments).set({ status: "exited", resumeAt: null })
      .where(and(eq(enrollments.id, input.id), eq(enrollments.workspaceId, ctx.workspace.id), inArray(enrollments.status, ["active", "paused"])));
    return { ok: true };
  }),

  pauseOnReply: repProcedure.input(z.object({ enrollmentId: z.number() })).mutation(async ({ ctx, input }) => {
    const { pauseOnReply } = await import("../sequenceEngine");
    await pauseOnReply(input.enrollmentId, ctx.workspace.id);
    return { ok: true };
  }),

  getEnrollmentStats: workspaceProcedure.input(z.object({ sequenceId: z.number() })).query(async ({ ctx, input }) => {
    const { getEnrollmentStats } = await import("../sequenceEngine");
    return getEnrollmentStats(input.sequenceId, ctx.workspace.id);
  }),

  getEnrollmentStepStats: workspaceProcedure.input(z.object({ sequenceId: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return [];
    // Counted in SQL (O41): this read every enrolment row to count them.
    return enrollmentStepCounts(db, ctx.workspace.id, input.sequenceId);
  }),

  /** Sequence performance analytics: open rate, click rate, reply rate, opt-out rate per sequence. */
  getPerformanceAnalytics: workspaceProcedure
    .input(z.object({
      sequenceId: z.number().optional(),
      /** ISO date string YYYY-MM-DD — filter emails sent on or after this date */
      dateFrom: z.string().optional(),
      /** ISO date string YYYY-MM-DD — filter emails sent on or before this date */
      dateTo: z.string().optional(),
    }))
    // Seven grouped counts for the workspace, no draft bodies (G58).
    .query(({ ctx, input }) => sequencePerformance(ctx.workspace.id, input)),

  /**
   * Per-step performance breakdown for a single sequence.
   * Groups drafts by stepIndex (populated by the engine at insert time)
   * and rolls up sent / opens / clicks / bounces / replies + their rates.
   *
   * Drafts created before migration 0063 have stepIndex=null and are
   * bucketed under a synthetic "(unknown step)" entry so old data still
   * shows up but stays visually distinct.
   */
  getStepAnalytics: workspaceProcedure
    .input(z.object({ sequenceId: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [seq] = await db
        .select()
        .from(sequences)
        .where(and(eq(sequences.id, input.sequenceId), eq(sequences.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!seq) throw new TRPCError({ code: "NOT_FOUND" });
      // Counted in SQL, grouped by step (audit 2026-10-20, O41): this read
      // every draft of the sequence and every draft id again to count them here.
      const out = await stepAnalytics(db, ctx.workspace.id, seq);
      return { sequenceId: seq.id, sequenceName: seq.name, steps: out };
    }),
});

/* ─── Email Drafts ────────────────────────────────────────────────────── */

/**
 * Send an emailDrafts row through the EmailAdapter — the unified
 * delivery path for both the manual Approve & Send button and the
 * auto-send worker.
 *
 * Behavior:
 *  - Resolves recipient (draft.toEmail → linked contact → linked lead).
 *  - Resolves sending account (campaign pool if sequence-bound → rep's
 *    bridged personal Unipile mailbox → any workspace SMTP fallback).
 *  - Renders merge fields, prefers per-user signature over workspace
 *    default, anchor-wraps URLs for click tracking.
 *  - Opts in to Unipile open/click tracking and persists the returned
 *    tracking_id on emailDrafts.trackingToken.
 *  - Updates emailDrafts row + writes a Timeline activity on the
 *    linked record + audit log.
 *  - Returns alreadySent:true (without re-sending) for already-sent drafts.
 *  - Throws TRPCError on hard failures (no recipient, no account, etc.)
 *    so the manual mutation surfaces it; the auto-send worker catches.
 *
 * `userId` is the actor — the manual path passes ctx.user.id; the
 * auto-send worker passes draft.createdByUserId.
 */
/**
 * The person a draft addresses, resolved to the fields the merge variables
 * feed on. A draft names its recipient by exactly one of toContactId /
 * toLeadId / toProspectId (plus an optional pre-stamped toEmail).
 *
 * 🔴 toProspectId WAS NEVER READ HERE (owner-reported 2026-08-12, "test the
 * sequence variables"). Sequence enrollments target PROSPECTS (migration
 * 0085 added the column for exactly that), the engine stamps toEmail at
 * draft time, and this resolver only knew contacts and leads — so every
 * prospect-enrolled send rendered {{firstName}}/{{company}} from nulls:
 * "Hi ," to the entire campaign, while the same template mail-merged
 * perfectly for contact recipients. Exported for the regression test.
 */
export async function resolveDraftRecipient(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  draft: { toEmail?: string | null; toContactId?: number | null; toLeadId?: number | null; toProspectId?: number | null; sequenceId?: number | null },
): Promise<{ toEmail: string | null; firstName: string | null; lastName: string | null; title: string | null; company: string | null; personId: number | null }> {
  const out = {
    toEmail: draft.toEmail ?? null,
    firstName: null as string | null,
    lastName: null as string | null,
    title: null as string | null,
    company: null as string | null,
    // The People row, so the suppression check asks by person too (audit
    // 2026-10-20, F7): a prospect draft's own id, a contact's People link.
    personId: (draft.toProspectId ?? null) as number | null,
  };
  /**
   * A sequence draft goes to the address its record has NOW (2026-12-24). The
   * engine stamps the address when it writes the draft, and a draft can wait
   * days for its approval: a corrected address changed the record and the
   * waiting draft still went to the old one. Any other draft keeps its own To
   * (a referral's, a meeting's attendee), which may differ from the record on purpose.
   */
  const addressOf = (recordEmail: string | null | undefined) =>
    draft.sequenceId ? recordEmail?.trim() || null : out.toEmail ?? recordEmail ?? null;
  if (draft.toContactId) {
    const [c] = await db
      .select({
        email: contacts.email,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        title: contacts.title,
        accountName: accounts.name,
        personProspectId: contacts.personProspectId,
      })
      .from(contacts)
      .leftJoin(accounts, eq(accounts.id, contacts.accountId))
      .where(and(eq(contacts.id, draft.toContactId), eq(contacts.workspaceId, workspaceId)))
      .limit(1);
    if (c) {
      out.toEmail = addressOf(c.email);
      out.firstName = c.firstName ?? null;
      out.lastName = c.lastName ?? null;
      out.title = c.title ?? null;
      out.company = c.accountName ?? null;
      out.personId = c.personProspectId ?? null;
    }
  } else if (draft.toLeadId) {
    const [l] = await db
      .select({
        email: leads.email,
        firstName: leads.firstName,
        lastName: leads.lastName,
        title: leads.title,
        company: leads.company,
      })
      .from(leads)
      .where(and(eq(leads.id, draft.toLeadId), eq(leads.workspaceId, workspaceId)))
      .limit(1);
    if (l) {
      out.toEmail = addressOf(l.email);
      out.firstName = l.firstName ?? null;
      out.lastName = l.lastName ?? null;
      out.title = l.title ?? null;
      out.company = l.company ?? null;
    }
  } else if (draft.toProspectId) {
    const [p] = await db
      .select({
        email: prospects.email,
        firstName: prospects.firstName,
        lastName: prospects.lastName,
        title: prospects.title,
        company: prospects.company,
      })
      .from(prospects)
      .where(and(eq(prospects.id, draft.toProspectId), eq(prospects.workspaceId, workspaceId)))
      .limit(1);
    if (p) {
      out.toEmail = addressOf(p.email);
      out.firstName = p.firstName ?? null;
      out.lastName = p.lastName ?? null;
      out.title = p.title ?? null;
      out.company = p.company ?? null;
    }
  }
  return out;
}

export async function deliverEmailDraft(params: {
  workspaceId: number;
  userId: number;
  draftId: number;
  /** The statuses this caller may take the draft from (services/draftSend). */
  claimFrom?: DraftStatus[];
  /**
   * The draft goes from the campaign's sender or `userId`'s own mailbox, never
   * the workspace's first one (audit 2026-10-20, O13). Set by the unattended
   * senders, the auto-send and the automatic follow-ups, where nobody would
   * see the substitution. It held sequence drafts only until 2026-12-24, so a
   * follow-up from an owner with no mailbox went out from a shared one.
   */
  ownMailboxOnly?: boolean;
}): Promise<{ ok: true; messageId?: string; alreadySent?: boolean; sentAt?: Date | null }> {
  const { workspaceId, userId, draftId } = params;
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

  const [draft] = await db
    .select()
    .from(emailDrafts)
    .where(and(eq(emailDrafts.id, draftId), eq(emailDrafts.workspaceId, workspaceId)))
    .limit(1);
  if (!draft) throw new TRPCError({ code: "NOT_FOUND" });
  if (draft.status === "sent") {
    return { ok: true, alreadySent: true, sentAt: draft.sentAt };
  }
  if (draft.status === "sending") {
    throw new TRPCError({ code: "CONFLICT", message: "This email is already being sent." });
  }

  /**
   * CLAIM FIRST (audit 2026-10-20, O14/O17). This read a status, sent, and
   * only then wrote 'sent' — so the row's Send button racing the auto-send
   * worker, or a double click, sent the same email twice. Whoever moves the
   * row to 'sending' sends it; everyone else is told it is taken.
   */
  const from = await claimDraftForSend(db, workspaceId, draft.id, draft.status, params.claimFrom ?? MANUAL_SEND_FROM);
  if (!from) {
    throw new TRPCError({
      code: "CONFLICT",
      message: draft.status === "rejected"
        ? "This draft was rejected. Approve it before sending."
        : "This draft was just sent or picked up by another sender.",
    });
  }
  const claim = { from, transportCalled: false, settled: false };
  try {
    return await sendClaimedDraft(db, draft, workspaceId, userId, claim, { ownMailboxOnly: params.ownMailboxOnly });
  } catch (err) {
    // Nothing reached the transport, so nothing left: put it back as it was.
    if (!claim.settled && !claim.transportCalled) {
      await releaseDraftClaim(db, draft.id, from, err instanceof Error ? err.message : String(err)).catch(() => {});
    }
    throw err;
  }
}

/** The send itself, for a draft deliverEmailDraft has claimed. */
async function sendClaimedDraft(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  draft: typeof emailDrafts.$inferSelect,
  workspaceId: number,
  userId: number,
  claim: { from: DraftStatus; transportCalled: boolean; settled: boolean },
  opts: { ownMailboxOnly?: boolean } = {},
): Promise<{ ok: true; messageId?: string }> {
  // ── Hold: the reply, pause or exit that came after this draft was written ──
  // (audit 2026-10-20, O4). A sequence draft goes only while its enrolment
  // runs and its sequence is active.
  const held = await draftHoldReason(db, draft);
  if (held) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Not sent: ${held}.` });
  }

  // ── Resolve recipient ─────────────────────────────────────────────
  const recipient = await resolveDraftRecipient(db, workspaceId, draft);
  const toEmail = recipient.toEmail;
  const { firstName, lastName, title, company } = recipient;
  if (!toEmail) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Draft has no recipient email and the linked contact/lead has none either.",
    });
  }

  // ── Suppression check ────────────────────────────────────────────
  // Don't send to anyone suppressed — the ONE check (services/suppression):
  // the email suppression list and the do-not-contact list, by address,
  // LinkedIn profile, person and company domain. Mark the draft rejected so it
  // falls out of the pending queue and surfaces the reason in audit.
  const record = { contactId: draft.toContactId ?? null, leadId: draft.toContactId ? null : draft.toLeadId ?? null, prospectId: draft.toContactId || draft.toLeadId ? null : draft.toProspectId ?? null };
  const who = await recordSuppressionTarget(workspaceId, {
    relatedType: record.contactId ? "contact" : record.leadId ? "lead" : record.prospectId ? "prospect" : null,
    relatedId: record.contactId ?? record.leadId ?? record.prospectId, email: toEmail,
  });
  const suppression = await findSuppression(workspaceId, who, "email");
  // A sequence's email is automatic outreach, whoever pressed Send: what kept
  // someone from being enrolled also stops a draft written before it was known.
  let stopped = suppression ? describeSuppression(suppression) : null;
  if (!stopped && draft.sequenceId) {
    stopped = await setAsideReason(db, workspaceId, record);
    if (!stopped && (await blocksInvalidEmails(db, workspaceId)) && (await knownInvalidEmails(db, workspaceId, [toEmail])).size > 0) {
      stopped = "the address is marked invalid, and this workspace keeps those out of sequences";
    }
  }
  if (stopped) {
    await db
      .update(emailDrafts)
      .set({ status: "rejected", reviewedByUserId: userId, sendClaimedAt: null, sendError: stopped } as never)
      .where(eq(emailDrafts.id, draft.id));
    claim.settled = true;
    await recordAudit({
      workspaceId,
      actorUserId: userId,
      action: "update",
      entityType: "email_draft",
      entityId: draft.id,
      after: { deliveryStatus: "suppressed", recipient: toEmail, reason: stopped },
    });
    console.log(`[deliverEmailDraft] draft ${draft.id} → not sent (${toEmail}): ${stopped}`);
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: suppression
        ? `Recipient ${toEmail} has unsubscribed or is on the suppression list. Draft marked rejected.`
        : `Not sent to ${toEmail}: ${stopped}. Draft marked rejected.`,
    });
  }

  // ── Resolve sending account ──────────────────────────────────────
  let fromAccount: typeof sendingAccounts.$inferSelect | undefined;
  let sequenceSenderPicked = false;
  if (draft.sequenceId) {
    const picked = await pickAccountForSequenceDraft(db, workspaceId, draft.sequenceId);
    if (picked) {
      fromAccount = picked;
      sequenceSenderPicked = true;
      console.log(
        `[deliverEmailDraft] draft ${draft.id} sequence ${draft.sequenceId} → pool/account ${picked.id} (${picked.fromEmail})`,
      );
    }
  }
  /**
   * FALLBACKS MUST RESPECT `enabled` TOO.
   *
   * pickAccountForSequenceDraft deliberately returns null for a campaign whose
   * configured account is disabled — its comment says so: "a disabled account
   * shouldn't dispatch even when it's the campaign's only sender". Both
   * fallbacks below then selected WITHOUT that filter, so the refusal was
   * undone two steps later: the mail still went out, just from a different
   * mailbox, and that mailbox could itself be disabled.
   *
   * Disabling is the control an admin uses to STOP a mailbox sending — after a
   * blacklisting, a bounce spike, or a rep leaving. It has to mean that
   * everywhere, or it means nothing.
   */
  if (!fromAccount) fromAccount = (await ownMailbox(db, workspaceId, userId)) ?? undefined;
  if (!fromAccount && opts.ownMailboxOnly) {
    // HELD, not substituted (O13): the workspace's first mailbox is somebody
    // else's, often the owner's, while the name and signature below are this
    // person's, so the email would arrive from one person signed by another.
    const [sender] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${NO_OWN_MAILBOX} ${sender?.name || "The sender"} has no mailbox of their own connected. Only one they signed in to with Microsoft counts (Settings → Mailboxes → Link mailbox → Outlook); Google and SMTP mailboxes belong to the whole workspace. Until then, send this by hand.`,
    });
  }
  // A workspace mailbox, the default first, never another rep's bridged
  // personal one (audit 2026-10-20, O33): services/mailboxChoice.
  if (!fromAccount) fromAccount = (await sharedMailbox(db, workspaceId)) ?? undefined;
  if (fromAccount && draft.sequenceId && !sequenceSenderPicked) {
    /**
     * Loud, because the campaign's sender is a deliberate choice — a warmed
     * domain, a specific rep's identity — and substituting it silently is how
     * a campaign ends up sending from the wrong address for weeks unnoticed.
     */
    console.warn(
      `[deliverEmailDraft] draft ${draft.id} sequence ${draft.sequenceId}: campaign sender unavailable ` +
        `(deleted, disabled, or over its daily limit) — FELL BACK to account ${fromAccount.id} (${fromAccount.fromEmail})`,
    );
  }
  if (!fromAccount) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "No sending account available. Connect your mailbox or have an admin add a workspace SMTP.",
    });
  }
  const adapter = createEmailAdapter(fromAccount);

  // Sender + signature precedence (user → workspace).
  const [senderRow] = await db
    .select({ name: users.name, email: users.email, emailSignature: users.emailSignature })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const senderName = senderRow?.name ?? fromAccount.fromName ?? fromAccount.name ?? "";
  const senderEmail = senderRow?.email ?? fromAccount.fromEmail ?? "";
  const [wsSettings] = await db
    .select({ emailSignature: workspaceSettings.emailSignature, emailOpenTracking: workspaceSettings.emailOpenTracking, emailClickTracking: workspaceSettings.emailClickTracking, companyWebsite: workspaceSettings.companyWebsite, trackedSiteDomains: workspaceSettings.trackedSiteDomains, optOutEnabled: workspaceSettings.emailSequenceOptOutEnabled, optOutText: workspaceSettings.emailSequenceOptOutMessage })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId))
    .limit(1);
  const userSignature = senderRow?.emailSignature?.trim() ?? "";
  const sig =
    userSignature.length > 0 ? userSignature : (wsSettings?.emailSignature ?? "").trim();
  const bodyMentionsSignatureToken = /\{\{\s*signature\s*\}\}/i.test(draft.body ?? "");

  // {{senderTitle}} / {{senderCompany}} are offered as clickable tokens in the
  // Email Builder and used by two starter templates, but were never added to
  // the merge map here — and renderMergeFields leaves unmatched tokens as
  // literal text, so recipients received the raw "{{senderCompany}}" string.
  // Sourced from the sender's workspace membership and the workspace name.
  const [senderMember] = await db
    .select({ title: workspaceMembers.title })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, userId),
      ),
    )
    .limit(1);
  const [senderWorkspace] = await db
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);

  // Render merge fields.
  //
  // {{bookingLink}} was ADVERTISED to the copy generator (the prompt tells
  // it to link meeting asks to the token) but never added to this map —
  // renderMergeFields left it unresolved and scrubForSend then DELETED it,
  // so the booking CTA silently vanished from every sent email. Resolved
  // through the same gate every other path uses (active-member check, lazy
  // provision, "" when deactivated — the scrub drops empty-link carriers).
  const bookingLink = await resolveBookingUrl(workspaceId, userId);
  const mergeVars: Record<string, string> = {
    firstName: printableName(firstName),
    lastName: printableName(lastName),
    fullName: printableName(firstName, lastName),
    email: toEmail,
    title: title ?? "",
    company: company ?? "",
    accountName: company ?? "",
    senderName,
    senderEmail,
    senderTitle: senderMember?.title ?? "",
    senderCompany: senderWorkspace?.name ?? "",
    bookingLink,
    signature: sig,
  };
  // scrubForSend: renderMergeFields leaves unknown tokens VISIBLE by design
  // (reviewers spot them in drafts) — but this is the send boundary, where a
  // literal {{senderCompany}} has already reached recipients once. Scrubbed
  // before HTML-wrapping, or the braces ride into the markup untouched.
  const renderedSubject = scrubForSend(renderMergeFields(draft.subject ?? "", mergeVars), "sequences.autoSend.subject");
  const mergeVarsNoSig = { ...mergeVars, signature: "" };
  const renderedBody = scrubForSend(renderMergeFields(draft.body ?? "", mergeVarsNoSig), "sequences.autoSend.body");
  // A rich-editor body is ALREADY an HTML fragment — escaping it shipped
  // literal "<p>" text to recipients. Format decided by shared/emailBody:
  // HTML passes through as markup, plain text keeps the escape-and-wrap
  // contract (which also renders a hostile "<script>" harmlessly visible).
  const bodyIsHtml = isHtmlBody(renderedBody);
  const renderedBodyPlain = bodyIsHtml ? htmlBodyToText(renderedBody) : renderedBody;
  const renderedBodyText = bodyMentionsSignatureToken
    ? (() => {
        const withSig = scrubForSend(renderMergeFields(draft.body ?? "", mergeVars), "sequences.autoSend.bodyText");
        return bodyIsHtml ? htmlBodyToText(withSig) : withSig;
      })()
    : sig
      ? `${renderedBodyPlain.replace(/\s+$/, "")}\n\n${sig}`
      : renderedBodyPlain;
  const bodyHtmlBlock = bodyIsHtml
    ? renderedBody
    : renderedBody
        .split("\n")
        .map((line) => `<p style="margin:0 0 8px">${escapeHtmlWithLinks(line)}</p>`)
        .join("");
  const sigHtmlBlock = sig
    ? `<div style="margin-top:18px;color:#555;line-height:1.4">${sig.split("\n").map(escapeHtml).join("<br>")}</div>`
    : "";
  // Compliance footer — single tracked unsubscribe link per recipient.
  // Idempotent token (workspaceId + email + HMAC), so resending the same
  // draft produces the same URL.
  const unsubscribeUrl = makeUnsubscribeUrl(getAppBaseUrl(), workspaceId, toEmail);
  // The workspace's own opt-out wording (Settings, "Append a sequences
  // opt-out message") when it is on, with the same tracked link; the standard
  // footer otherwise. Campaigns already did this; Sequences ignored the
  // setting its label names (rough-edges review, 2026-12-09).
  const ownOptOut = wsSettings?.optOutEnabled && wsSettings.optOutText ? renderSequenceOptOut(wsSettings.optOutText, { unsubscribeUrl }) : null;
  const unsubFooterHtml = ownOptOut ? ownOptOut.html : unsubscribeFooterHtml(unsubscribeUrl);
  const fullBodyHtml = bodyHtmlBlock + sigHtmlBlock + unsubFooterHtml;
  const fullBodyText = renderedBodyText + (ownOptOut ? `\n\n${ownOptOut.text}` : unsubscribeFooterText(unsubscribeUrl));
  // A signed visitor id on every link to the workspace's own site (audit
  // 2026-10-20, P5/P88/F40), so a visit from this email is known to be this
  // person's. Only while click tracking is on; never on a third-party link
  // or our own (unsubscribe). The stored draft keeps the text as written.
  const withVisitorIds = await addVisitorIdsToEmail(
    workspaceId,
    { prospectId: draft.toProspectId ?? null, contactId: draft.toContactId ?? null, leadId: draft.toLeadId ?? null },
    { html: fullBodyHtml, text: fullBodyText },
    { emailClickTracking: wsSettings?.emailClickTracking ?? null, companyWebsite: wsSettings?.companyWebsite ?? null, trackedSiteDomains: wsSettings?.trackedSiteDomains ?? null },
  );

  // The workspace's tracking switches (Settings, migration 0117), as the old
  // bulk Send approved honoured them: with both off, nothing is tracked (2026-11-06),
  // and one on is that one alone (2026-12-24: either used to turn on both).
  const track = trackingChoice(wsSettings);
  // A mailbox whose service reports no opens carries our own image (2026-12-25).
  const tracked = withOpenImage(fromAccount, track, withVisitorIds.html);

  // Daily-cap gate — throws TOO_MANY_REQUESTS if either the
  // workspace-wide or per-account cap would be breached. Lives BEFORE
  // the adapter call so we don't dispatch and then realize we
  // shouldn't have.
  await assertSendAllowed(workspaceId, fromAccount.id);

  // ── Deliver ──────────────────────────────────────────────────────
  let sentMessageId: string | undefined;
  // The RFC Message-ID header the email went out with, where the adapter
  // knows it (audit 2026-10-20, F5); replies are matched on it.
  let sentRfcMessageId: string | undefined;
  let deliveryError: string | undefined;
  let deliveryErr: unknown;
  claim.transportCalled = true;
  try {
    const sendRes = await adapter.sendEmail({
      fromEmail: fromAccount.fromEmail,
      fromName: fromAccount.fromName ?? fromAccount.name,
      to: toEmail,
      subject: renderedSubject,
      bodyHtml: tracked.html,
      bodyText: withVisitorIds.text,
      track,
      // Sitewide email log (migration 0163). The draft exists before the send
      // on this path, so the log row can point straight at it — which is what
      // lets the Emails page show this row's live opens and clicks.
      logMeta: {
        source: draft.sequenceId ? "sequence" : draft.aiGenerated ? "ai_draft" : "crm",
        draftId: draft.id,
        sequenceId: draft.sequenceId ?? null,
        contactId: draft.toContactId ?? null,
        leadId: draft.toLeadId ?? null,
        userId: userId ?? null,
      },
      headers: unsubscribeHeaders(getAppBaseUrl(), workspaceId, toEmail),
    });
    sentMessageId = sendRes.messageId;
    sentRfcMessageId = sendRes.rfcMessageId || undefined;
  } catch (err) {
    deliveryErr = err;
    deliveryError = err instanceof Error ? err.message : String(err);
    console.error(
      `[deliverEmailDraft] delivery failed for draft ${draft.id} (${toEmail}): ${deliveryError}`,
    );
  }

  if (sentMessageId) {
    await db
      .update(emailDrafts)
      .set({
        status: "sent",
        subject: renderedSubject,
        body: renderedBodyText,
        sentAt: new Date(),
        reviewedByUserId: userId,
        trackingToken: tracked.token ?? sentMessageId.slice(0, 64),
        // In full, so a reply's In-Reply-To finds this draft (F5). Unipile
        // reports no header here; its mail_sent webhook fills it in.
        messageId: sentRfcMessageId ? sentRfcMessageId.slice(0, 500) : null,
        toEmail,
        sendingAccountId: fromAccount.id,
        sendError: null,
        sendClaimedAt: null,
      } as never)
      .where(eq(emailDrafts.id, draft.id));
    claim.settled = true;

    // Bookkeeping. The email has gone, so nothing below may turn this into a
    // failed send — a caller that sees an error may send it again (A4).
    try {
      const relatedType = draft.toContactId ? "contact" : draft.toLeadId ? "lead" : null;
      const relatedId = draft.toContactId ?? draft.toLeadId;
      if (relatedType && relatedId) {
        await db.insert(activities).values({
          workspaceId,
          type: "email",
          relatedType,
          relatedId,
          subject: renderedSubject,
          body: renderedBodyText,
          actorUserId: userId,
          occurredAt: new Date(),
        });
      }

      // Bump campaign totalSent if this draft belongs to a campaign-driven
      // sequence. Silently no-ops for ad-hoc / unparented drafts.
      if (draft.sequenceId) {
        await bumpCampaignCounter(workspaceId, draft.sequenceId, "totalSent");
      }
    } catch (e) {
      console.error(`[deliverEmailDraft] draft ${draft.id} sent; recording it failed:`, e);
    }
  } else {
    // The transport was called. Back where it came from only if the error
    // proves nothing left (a refused connection, login or recipient);
    // otherwise 'failed' with the reason, never re-queued, because it may
    // have been delivered (audit 2026-10-20, O14).
    const reason = deliveryError ?? "The mail server returned no message id";
    if (isDefinitelyNotSent(deliveryErr)) await releaseDraftClaim(db, draft.id, claim.from, reason);
    else await markDraftFailed(db, draft.id, reason);
    claim.settled = true;
  }

  await recordAudit({
    workspaceId,
    actorUserId: userId,
    action: "update",
    entityType: "email_draft",
    entityId: draft.id,
    after: {
      deliveryStatus: sentMessageId ? "sent" : "failed",
      messageId: sentMessageId,
      fromAccountId: fromAccount.id,
      fromAccountName: fromAccount.name,
      fromAccountEmail: fromAccount.fromEmail,
      error: deliveryError,
    },
  });

  if (!sentMessageId) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: deliveryError ?? "Unknown delivery error",
    });
  }
  return { ok: true, messageId: sentMessageId };
}

/**
 * Worker: scan each workspace with aiAutoSendEnabled=true and dispatch
 * any sequence-bound pending_review drafts whose recipient meets the
 * configured score threshold.
 *
 * Eligibility per draft:
 *   - status = "pending_review"
 *   - sequenceId IS NOT NULL — scopes to sequence-engine automated
 *     outreach; ad-hoc human mailbox drafts have no sequenceId. (The old
 *     extra `aiGenerated = true` filter was a bug: the sequence engine
 *     creates drafts with aiGenerated:false, so it excluded ALL automated
 *     sequence outreach — nothing ever auto-sent. Removed.)
 *   - recipient score gate: linked lead.score / contact.relStrengthScore
 *     >= aiAutoSendScoreMin. If the score is NULL (e.g. freshly imported
 *     cold contacts), the draft is skipped UNLESS the workspace enabled
 *     aiAutoSendAllowUnscored (cold mass-outreach opt-in).
 *
 * aiAutoSendConfidenceMin is currently unenforceable — no aiConfidence
 * column on emailDrafts yet. Falls through as "pass" with a one-time
 * warn log per worker run to make the gap visible.
 */
/** The start of every reason a draft is held for its sender's mailbox (O13). */
const NO_OWN_MAILBOX = "Not sent automatically:";
/** Sends one auto-send tick tries per workspace, and how many pages it reads to find them. */
const AUTO_SEND_PER_TICK = 50;
const AUTO_SEND_MAX_PAGES = 6;

/**
 * Who an unattended send of a sequence draft goes out as (audit 2026-10-20,
 * O13): the person the engine stamped on the draft, which is the rep the
 * sequence is assigned to, else its owner; for a draft written before that
 * stamp, the same person read off the sequence. Never the workspace owner in
 * their place, which is what every rep-built sequence used to send as: their
 * mailbox, their signature, their name. A sequence nobody owns, or a sender
 * who has left, HOLDS the draft with the reason, for a person to reassign the
 * sequence or send it by hand.
 */
export async function sequenceDraftSender(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  draft: { createdByUserId: number | null; sequenceId: number | null },
): Promise<{ userId: number } | { hold: string }> {
  let userId = draft.createdByUserId ?? null;
  if (userId == null && draft.sequenceId != null) {
    const [seq] = await db
      .select({ assignedToUserId: sequences.assignedToUserId, ownerUserId: sequences.ownerUserId })
      .from(sequences)
      .where(and(eq(sequences.id, draft.sequenceId), eq(sequences.workspaceId, workspaceId)))
      .limit(1);
    userId = seq?.assignedToUserId ?? seq?.ownerUserId ?? null;
  }
  if (userId == null) {
    return { hold: `${NO_OWN_MAILBOX} the sequence has nobody to send as. Assign it to someone, or send this by hand.` };
  }
  if ((await activeOwnerOrNull(workspaceId, userId)) == null) {
    return { hold: `${NO_OWN_MAILBOX} the sequence's sender is no longer an active member here. Reassign the sequence, or send this by hand.` };
  }
  return { userId };
}

export async function autoSendForAllWorkspaces(): Promise<{
  workspacesProcessed: number;
  dispatched: number;
  skipped: number;
  skippedNullScore: number;
  skippedLowScore: number;
  /** Held for their sender (O13): nobody to send as, or no mailbox of their own. Counted in skipped too. */
  heldForSender: number;
  failed: number;
}> {
  const none = { workspacesProcessed: 0, dispatched: 0, skipped: 0, skippedNullScore: 0, skippedLowScore: 0, heldForSender: 0, failed: 0 };
  const db = await getDb();
  if (!db) return none;

  /**
   * Who auto-sends, and which drafts (audit 2026-10-20, F22). Every workspace
   * with the auto-send switch on, as before, plus any workspace where a
   * sequence chose "auto" for itself; a sequence set to "review" is left out
   * even where the switch is on. Each workspace's drafts come in groups, each
   * with its own score gate (@shared/sequenceAutoSend): the sequences that
   * follow the workspace, at the workspace threshold, then each "auto"
   * sequence at its own. A sequence that says nothing follows the workspace,
   * so nothing changes until someone sets one. The pause still wins:
   * inSendWindow stays shut while outbound is paused.
   */
  const settingsCols = {
    workspaceId: workspaceSettings.workspaceId,
    aiAutoSendEnabled: workspaceSettings.aiAutoSendEnabled,
    aiAutoSendScoreMin: workspaceSettings.aiAutoSendScoreMin,
    aiAutoSendConfidenceMin: workspaceSettings.aiAutoSendConfidenceMin,
    aiAutoSendAllowUnscored: workspaceSettings.aiAutoSendAllowUnscored,
  };
  const enabledWs = await db
    .select(settingsCols)
    .from(workspaceSettings)
    .where(eq(workspaceSettings.aiAutoSendEnabled, true));
  const activeSeqs = await db
    .select({ id: sequences.id, workspaceId: sequences.workspaceId, settings: sequences.settings })
    .from(sequences)
    .where(eq(sequences.status, "active"));
  const seqsByWs = new Map<number, Array<{ id: number; settings: unknown }>>();
  for (const s of activeSeqs) {
    const list = seqsByWs.get(s.workspaceId) ?? [];
    list.push({ id: s.id, settings: s.settings });
    seqsByWs.set(s.workspaceId, list);
  }
  const enabledIds = new Set(enabledWs.map((w) => w.workspaceId));
  const perSequenceWsIds = Array.from(seqsByWs.entries())
    .filter(([wsId, list]) => !enabledIds.has(wsId) && list.some((s) => sequenceAutoSend(s.settings).mode === "auto"))
    .map(([wsId]) => wsId);
  const perSequenceWs = perSequenceWsIds.length
    ? await db.select(settingsCols).from(workspaceSettings).where(inArray(workspaceSettings.workspaceId, perSequenceWsIds))
    : [];
  const targets = [...enabledWs, ...perSequenceWs]
    .map((ws) => ({ ws, groups: autoSendGroups(ws, seqsByWs.get(ws.workspaceId) ?? []) }))
    .filter((t) => t.groups.length > 0);

  if (targets.length === 0) return none;

  let dispatched = 0;
  let skipped = 0;
  let skippedNullScore = 0;
  let skippedLowScore = 0;
  let heldForSender = 0;
  let failed = 0;

  // A claim whose sender died mid-send becomes 'failed', never sendable again.
  await sweepStaleSendingDrafts(db).catch((e) => console.error("[autoSend] stale-claim sweep failed:", e));

  const archivedWs = await archivedWorkspaceIds();
  for (const { ws, groups } of targets) {
    if (archivedWs.has(ws.workspaceId)) continue; // archived workspaces are frozen (2026-08-12)
    // The workspace send window (owner ask 2026-09-25, see @shared/sendWindow): drafts wait, and send inside it.
    if (!(await inSendWindow(ws.workspaceId))) continue;

    /**
     * Who each draft goes out as (audit 2026-10-20, O13): the sequence's
     * sender, never the workspace owner in their place. A sender who has
     * left, a sequence nobody owns, or a sender with no mailbox of their own
     * HOLDS the draft: it stays awaiting review, with the reason on it.
     *
     * Held drafts keep their place in the oldest-first queue, so the worker
     * reads on past them, a page at a time, until it has tried 50 sends:
     * one fixed page of held drafts would otherwise stop auto-send for
     * everyone behind them, as unscored ones once did (O23). The 50 are per
     * workspace, across its groups.
     */
    const senders = new Map<string, Awaited<ReturnType<typeof sequenceDraftSender>>>();
    const noMailbox = new Map<number, string>();
    const hold = async (draft: { id: number; sendError: string | null }, reason: string) => {
      heldForSender++;
      if (draft.sendError === reason) return;
      await db.update(emailDrafts).set({ sendError: reason.slice(0, 500) } as never)
        .where(and(eq(emailDrafts.id, draft.id), eq(emailDrafts.workspaceId, ws.workspaceId), eq(emailDrafts.status, "pending_review")));
    };
    let attempts = 0;

    for (const group of groups) {
      if (attempts >= AUTO_SEND_PER_TICK) break;
      const scoreMin = group.scoreMin;
      // Which sequences' drafts this group covers (F22): one "auto" sequence,
      // or every sequence that follows the workspace, minus those that chose.
      const groupScope = group.kind === "sequence" && group.sequenceId != null
        ? eq(emailDrafts.sequenceId, group.sequenceId)
        : group.exceptIds.length ? notInArray(emailDrafts.sequenceId, group.exceptIds) : undefined;

      // The recipient's score decides whether a draft can send, so it decides
      // the SET: it cannot be a post-limit skip. This read used to take an
      // arbitrary 50 drafts and apply the gate in JS; refused drafts stayed
      // pending_review, came back every tick, filled the page and stopped
      // auto-send for every sendable draft behind them, silently.
      //
      // Lead first, then contact: the old `if (toLeadId) ... else if
      // (toContactId)` precedence exactly. A COALESCE would NOT be the same:
      // it would fall through to the contact's score when a lead-addressed
      // draft has a null one. A sequence that chose "auto" also scores a
      // draft to a People row by that person's priority score (F22); the
      // workspace group keeps the old rule, under which they have no score.
      const recipientScoreExpr = group.scorePeople
        ? sql<number | null>`CASE WHEN ${emailDrafts.toLeadId} IS NOT NULL THEN ${leads.score} WHEN ${emailDrafts.toContactId} IS NOT NULL THEN ${contacts.relStrengthScore} ELSE ${priorityScoreResults.priorityScore} END`
        : sql<number | null>`CASE WHEN ${emailDrafts.toLeadId} IS NOT NULL THEN ${leads.score} ELSE ${contacts.relStrengthScore} END`;
      const sendableGate = group.allowUnscored
        ? sql`(${recipientScoreExpr} IS NULL OR ${recipientScoreExpr} >= ${scoreMin})`
        : sql`(${recipientScoreExpr} IS NOT NULL AND ${recipientScoreExpr} >= ${scoreMin})`;

      // One page of candidates, oldest first, after `afterId`.
      const candidatesAfter = (afterId: number) => db
        .select({
          id: emailDrafts.id,
          toContactId: emailDrafts.toContactId,
          toLeadId: emailDrafts.toLeadId,
          createdByUserId: emailDrafts.createdByUserId,
          sequenceId: emailDrafts.sequenceId,
          sendError: emailDrafts.sendError,
          recipientScore: recipientScoreExpr,
        })
        .from(emailDrafts)
        .leftJoin(leads, eq(leads.id, emailDrafts.toLeadId))
        .leftJoin(contacts, eq(contacts.id, emailDrafts.toContactId))
        .leftJoin(priorityScoreResults, and(eq(priorityScoreResults.workspaceId, emailDrafts.workspaceId), eq(priorityScoreResults.objectType, "person"), eq(priorityScoreResults.objectId, emailDrafts.toProspectId)))
        .leftJoin(enrollments, eq(enrollments.id, emailDrafts.enrollmentId))
        .innerJoin(sequences, and(eq(sequences.id, emailDrafts.sequenceId), eq(sequences.workspaceId, emailDrafts.workspaceId)))
        .where(
          and(
            eq(emailDrafts.workspaceId, ws.workspaceId),
            eq(emailDrafts.status, "pending_review"),
            // sequenceId NOT NULL scopes this to sequence-engine automated
            // drafts; ad-hoc human mailbox drafts have no sequenceId. (An old
            // `aiGenerated = true` filter excluded every sequence-engine draft,
            // so automated sequence outreach never auto-sent at all.)
            isNotNull(emailDrafts.sequenceId),
            groupScope,
            // Held drafts are not candidates (O4): a paused or ended enrolment,
            // or a sequence that is not active. deliverEmailDraft checks again
            // at send time; this keeps them from occupying the page.
            eq(sequences.status, "active"),
            sql`(${emailDrafts.enrollmentId} IS NULL OR ${enrollments.status} IN ('active', 'finished'))`,
            sendableGate,
            gt(emailDrafts.id, afterId),
          ),
        )
        .orderBy(asc(emailDrafts.id)) // oldest first: a queue, not a lottery
        .limit(50); // bounded per workspace per tick

      // Blocked drafts never reach the loop, but the reason they are blocked
      // is the most useful thing this cron knows: the summary exists to say
      // "you have 12 unscored contacts stopping auto-send". Counted over the
      // whole group, not one page.
      const [blocked] = await db
        .select({
          nullScore: sql<number>`SUM(CASE WHEN ${recipientScoreExpr} IS NULL AND ${group.allowUnscored ? sql`FALSE` : sql`TRUE`} THEN 1 ELSE 0 END)`,
          lowScore: sql<number>`SUM(CASE WHEN ${recipientScoreExpr} IS NOT NULL AND ${recipientScoreExpr} < ${scoreMin} THEN 1 ELSE 0 END)`,
        })
        .from(emailDrafts)
        .leftJoin(leads, eq(leads.id, emailDrafts.toLeadId))
        .leftJoin(contacts, eq(contacts.id, emailDrafts.toContactId))
        .leftJoin(priorityScoreResults, and(eq(priorityScoreResults.workspaceId, emailDrafts.workspaceId), eq(priorityScoreResults.objectType, "person"), eq(priorityScoreResults.objectId, emailDrafts.toProspectId)))
        .where(
          and(
            eq(emailDrafts.workspaceId, ws.workspaceId),
            eq(emailDrafts.status, "pending_review"),
            isNotNull(emailDrafts.sequenceId),
            groupScope,
          ),
        );
      const blockedNull = Number(blocked?.nullScore ?? 0);
      const blockedLow = Number(blocked?.lowScore ?? 0);
      skippedNullScore += blockedNull;
      skippedLowScore += blockedLow;
      skipped += blockedNull + blockedLow;

      // aiAutoSendConfidenceMin is configurable in Settings but there is no
      // aiConfidence column on emailDrafts yet, so the threshold is a no-op;
      // Settings shows the explicit "no signal source yet" hint (Critical-8).

      let afterId = 0;
      for (let pageNo = 0; pageNo < AUTO_SEND_MAX_PAGES && attempts < AUTO_SEND_PER_TICK; pageNo++) {
        const candidateDrafts = await candidatesAfter(afterId);
        if (candidateDrafts.length === 0) break;
        afterId = candidateDrafts[candidateDrafts.length - 1].id;

        for (const draft of candidateDrafts) {
          if (attempts >= AUTO_SEND_PER_TICK) break;
          // Resolved by the query above: the gate is the WHERE clause that
          // produced this row. Kept only for the dispatch log line.
          const recipientScore: number | null =
            draft.recipientScore === null || draft.recipientScore === undefined
              ? null
              : Number(draft.recipientScore);

          const key = `${draft.createdByUserId ?? ""}:${draft.sequenceId ?? ""}`;
          let sender = senders.get(key);
          if (!sender) {
            sender = await sequenceDraftSender(db, ws.workspaceId, draft);
            senders.set(key, sender);
          }
          if ("hold" in sender) { await hold(draft, sender.hold); continue; }
          const mailboxGap = noMailbox.get(sender.userId);
          if (mailboxGap) { await hold(draft, mailboxGap); continue; }

          // deliverEmailDraft CLAIMS the draft (pending_review -> sending)
          // before the transport, so two overlapping ticks cannot both send
          // it, and a failed send ends 'failed', never back in a queue
          // (audit 2026-10-20, O14).
          attempts++;
          try {
            await deliverEmailDraft({
              workspaceId: ws.workspaceId,
              userId: sender.userId,
              draftId: draft.id,
              claimFrom: ["pending_review"],
              ownMailboxOnly: true,
            });
            dispatched++;
            console.log(
              `[autoSend] ws ${ws.workspaceId} draft ${draft.id} dispatched (score=${recipientScore} >= ${scoreMin}, ${group.kind === "sequence" ? `sequence ${group.sequenceId}'s own setting` : "workspace setting"})`,
            );
          } catch (err) {
            // Lost the claim to another tick or a person: not a failure.
            if (err instanceof TRPCError && err.code === "CONFLICT") continue;
            // Held for the sender's mailbox: the claim was put back with the
            // reason, and the sender's other drafts this tick are held without
            // being claimed at all.
            if (err instanceof TRPCError && err.code === "PRECONDITION_FAILED" && err.message.startsWith(NO_OWN_MAILBOX)) {
              noMailbox.set(sender.userId, err.message);
              heldForSender++;
              continue;
            }
            failed++;
            console.error(
              `[autoSend] ws ${ws.workspaceId} draft ${draft.id} failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
        if (candidateDrafts.length < 50) break;
      }
    }
  }

  return {
    workspacesProcessed: targets.length,
    dispatched,
    skipped: skipped + heldForSender,
    skippedNullScore,
    skippedLowScore,
    heldForSender,
    failed,
  };
}

/**
 * The statuses a draft-list filter means. "pending_review" means AWAITING
 * REVIEW — the status PAIR the one draft vocabulary uses everywhere else
 * (attention panel, Emails page). The dashboards' draft cards under-counted
 * by exactly the ai_pending_review rows until this matched (audit 2026-09-20).
 */
const draftListStatuses = (status?: "pending_review" | "approved" | "rejected" | "sent") =>
  status === "pending_review" ? ["pending_review", "ai_pending_review"] : status ? [status] : null;

export const emailDraftsRouter = router({
  /**
   * Filtered, ordered and bounded in SQL (audit 2026-10-20, O41). It read every
   * draft in the workspace, bodies included, and filtered in JS, on every
   * Dashboard load, for a card that shows five.
   */
  list: workspaceProcedure.input(z.object({
    status: z.enum(["pending_review", "approved", "rejected", "sent"]).optional(),
    limit: z.number().int().min(1).max(200).default(100),
  }).optional()).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return [];
    const statuses = draftListStatuses(input?.status);
    return db.select().from(emailDrafts)
      .where(and(eq(emailDrafts.workspaceId, ctx.workspace.id), statuses ? inArray(emailDrafts.status, statuses as never) : undefined))
      .orderBy(desc(emailDrafts.createdAt))
      .limit(input?.limit ?? 100);
  }),

  /** How many drafts a status filter matches, counted in SQL (O41): the Dashboard badge. */
  count: workspaceProcedure.input(z.object({ status: z.enum(["pending_review", "approved", "rejected", "sent"]).optional() }).optional()).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return { count: 0 };
    const statuses = draftListStatuses(input?.status);
    const [r] = await db.select({ n: sql<number>`count(*)` }).from(emailDrafts)
      .where(and(eq(emailDrafts.workspaceId, ctx.workspace.id), statuses ? inArray(emailDrafts.status, statuses as never) : undefined));
    return { count: Number(r?.n ?? 0) };
  }),

  /** Server-side AI compose. */
  compose: repProcedure
    .input(z.object({
      prompt: z.string().min(4),
      toContactId: z.number().optional(),
      toLeadId: z.number().optional(),
      tone: z.enum(["concise", "warm", "formal", "punchy"]).default("concise"),
      /**
       * Write the copy and save nothing (audit 2026-10-20, R50). The "Use AI"
       * buttons beside a send form fill that form; each click also left a
       * pending_review draft in the queue, with no recipient when several
       * leads were selected.
       */
      previewOnly: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      let contextLine = "";
      let toEmail: string | null = null;
      if (input.toContactId) {
        const [c] = await db.select().from(contacts).where(and(eq(contacts.id, input.toContactId), eq(contacts.workspaceId, ctx.workspace.id)));
        if (c) {
          contextLine = `Recipient: ${printableName(c.firstName, c.lastName)}, ${c.title ?? "?"}`;
          toEmail = c.email ?? null;
        }
      } else if (input.toLeadId) {
        const [l] = await db.select().from(leads).where(and(eq(leads.id, input.toLeadId), eq(leads.workspaceId, ctx.workspace.id)));
        if (l) {
          contextLine = `Recipient: ${printableName(l.firstName, l.lastName)}, ${l.title ?? "?"} at ${l.company ?? "?"}`;
          toEmail = l.email ?? null;
          // Somebody who wrote to us is answered, not approached (2027-01-01).
          const { enquiryForPrompt } = await import("../services/enquiries");
          const asked = await enquiryForPrompt(db, ctx.workspace.id, l.id);
          if (asked) contextLine += `\n\n${asked}\nThis email answers that enquiry. Open with what they asked, not with a cold introduction. Where the answer isn't known, say you will come back to them on it.`;
        }
      }

      // The no-email door, compose side (2026-09-20): refuse to draft for a
      // person with no address — the draft could never send and would sit in
      // the review queue as a ghost "no recipient" row.
      if ((input.toContactId || input.toLeadId) && !toEmail) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This person has no email address — find one first (enrichment), then compose." });
      }

      // Seller's own company + brand voice (migration 0125); "" when unset.
      const research = await researchUseFor(ctx.workspace.id, "outreach", { contactId: input.toContactId, leadId: input.toLeadId });
      const brandBlock = await buildBrandContext(ctx.workspace.id, { campaignId: research.campaignId, productId: research.productId });

      let subject = "Quick question";
      let body = "";
      try {
        const out = await invokeLLM({
          task: "outreach",
          research,
          messages: [
            {
              role: "system",
              content: `You write short B2B sales outreach emails that get replies.

OUTPUT
Return JSON only: { "subject": string, "body": string }.

VOICE
Tone: ${input.tone}. Sentence-case subject lines under 60 characters; no clickbait, no ALL CAPS, no emoji unless explicitly requested. Body should sound like one human writing to another — not a marketer. Write 80–120 words for cold outreach, fewer is better when there's nothing new to say.

STRUCTURE
- Open with one specific, relevant line about the recipient (their role, company, recent move). Avoid "I hope this email finds you well" and any variant of "I just wanted to reach out".
- One short paragraph of value or context. Lead with what's in it for them, not what you sell.
- One clear ask. A single question is fine. Time-suggest only if directly relevant ("Open to a 15-min call Thursday?").
- Do NOT include a signature, salutation block, or "Best regards" line — those are appended automatically.

MERGE FIELDS
You may use these placeholders and the send pipeline will substitute them per recipient:
  {{firstName}}, {{lastName}}, {{fullName}}, {{title}}, {{company}}, {{bookingLink}}
Use {{firstName}} for the greeting when one is appropriate. Skip a greeting entirely if the opening line works without one. Never invent placeholder names — leave the merge field as-is.
{{bookingLink}} resolves to the sender's self-serve scheduling page — use it ONLY when the ask is to book a meeting, e.g. as a Markdown link [grab a time]({{bookingLink}}). Never paste it as a raw token.

LINKS
If you include a hyperlink (case study, calendar, demo video, etc.), use Markdown syntax: [readable label](https://full-url). Both Markdown links and bare URLs are click-tracked, but Markdown produces a cleaner label. Only include a link if it materially helps the ask. To let the prospect self-book, link the meeting ask to {{bookingLink}} rather than proposing specific times.

DO NOT
- Don't fabricate facts, metrics, customer names, or quotes.
- Don't start the body with "Hi {{firstName}}, I hope this email finds you well" or any near-variant.
- Don't write "As a [role]..." or "I came across your profile".
- Don't add "P.S." unless the prompt explicitly asks for one.

${HUMAN_COPY_RULES}${brandBlock ? `\n\n${brandBlock}` : ""}`,
            },
            { role: "user", content: `${contextLine}\n\nGoal: ${input.prompt}` },
          ],
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "email_draft",
              strict: true,
              schema: {
                type: "object",
                properties: { subject: { type: "string" }, body: { type: "string" } },
                required: ["subject", "body"],
                additionalProperties: false,
              },
            },
          },
        });
        const content = out.choices?.[0]?.message?.content;
        const parsed = typeof content === "string" ? JSON.parse(content) : content;
        // Prompt asks for human style; the scrub guarantees it (em dashes etc).
        subject = humanizeAiCopy(parsed.subject ?? subject);
        body = humanizeAiCopy(parsed.body ?? "");
      } catch (e) {
        console.warn("[compose] LLM failed; using fallback", e);
        subject = `Quick thought on ${input.prompt.slice(0, 40)}`;
        body = `Hi {{firstName}},\n\n${input.prompt}\n\nWould a 15-min call next week be useful?\n\nBest,\n{{senderName}}`;
      }

      if (input.previewOnly) return { id: null, subject, body };
      const r = await db.insert(emailDrafts).values({
        workspaceId: ctx.workspace.id,
        subject, body,
        toContactId: input.toContactId ?? null,
        toLeadId: input.toLeadId ?? null,
        toEmail,
        status: "pending_review",
        aiGenerated: true,
        aiPrompt: input.prompt,
        createdByUserId: ctx.user.id,
      });
      return { id: Number((r as any)[0]?.insertId ?? 0) as number | null, subject, body };
    }),

  /**
   * Every draft action names the states it acts on (audit 2026-10-20, O17).
   * Approving a SENT draft used to put it back in the queue, and editing or
   * deleting one rewrote the record of what went out.
   */
  approve: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const res = await db.update(emailDrafts).set({ status: "approved", reviewedByUserId: ctx.user.id, sendError: null } as never)
      .where(and(eq(emailDrafts.id, input.id), eq(emailDrafts.workspaceId, ctx.workspace.id), inArray(emailDrafts.status, ["pending_review", "ai_pending_review", "failed"])));
    if (affected(res) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Only a draft awaiting review, or one that failed, can be approved." });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "email_draft", entityId: input.id, after: { status: "approved" } });
    return { ok: true };
  }),

  /**
   * Approve every draft awaiting review (owner ask 2026-09-08: an "Approve
   * all" on every approvals screen). `source` mirrors the Emails page's
   * chips: sequence drafts wait as pending_review, AI Pipeline drafts as
   * ai_pending_review. Approving only marks them approved — sending still
   * runs through the sequence engine / Send All Approved, so this never
   * emails anyone by itself.
   */
  approveAll: repProcedure
    .input(z.object({ source: z.enum(["all", "sequence", "ai_draft"]).default("all") }).optional())
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const src = input?.source ?? "all";
      const statuses = src === "sequence" ? ["pending_review"] : src === "ai_draft" ? ["ai_pending_review"] : ["pending_review", "ai_pending_review"];
      const r = await db.update(emailDrafts).set({ status: "approved", reviewedByUserId: ctx.user.id })
        .where(and(eq(emailDrafts.workspaceId, ctx.workspace.id), inArray(emailDrafts.status as any, statuses as never)));
      const approved = affectedRowsOf(r);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "email_draft", entityId: 0, after: { approveAll: src, approved } });
      return { ok: true, approved };
    }),

  reject: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const res = await db.update(emailDrafts).set({ status: "rejected", reviewedByUserId: ctx.user.id })
      .where(and(eq(emailDrafts.id, input.id), eq(emailDrafts.workspaceId, ctx.workspace.id), inArray(emailDrafts.status, ["pending_review", "ai_pending_review", "approved", "failed"])));
    if (affected(res) !== 1) throw new TRPCError({ code: "CONFLICT", message: "This draft has already been sent, or is being sent." });
    return { ok: true };
  }),

  /**
   * Deliver an emailDrafts row through the EmailAdapter — the path used
   * for both "Approve & Send" on a pending_review draft and the sequence
   * runner's auto-send (once that's wired). Same merge-field, signature,
   * and tracking pipeline as crm.sendAdHocEmail so behavior is uniform
   * across all outbound sales touches.
   *
   * Recipient resolution: draft.toEmail wins; falling back to the linked
   * contact or lead email. Sender resolution mirrors crm.sendAdHocEmail.
   */
  send: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    // Pause all outbound holds person sends too (owner, 2026-10-06: "Block everything").
    await assertOutboundNotPaused(ctx.workspace.id);
    return deliverEmailDraft({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      draftId: input.id,
    });
  }),


  update: repProcedure.input(z.object({ id: z.number(), subject: z.string(), body: z.string() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const res = await db.update(emailDrafts).set({ subject: input.subject, body: input.body })
      .where(and(eq(emailDrafts.id, input.id), eq(emailDrafts.workspaceId, ctx.workspace.id), inArray(emailDrafts.status, EDITABLE_DRAFT_STATUSES)));
    if (affected(res) !== 1) throw new TRPCError({ code: "CONFLICT", message: "A sent email can't be edited." });
    return { ok: true };
  }),
});

/* ─────────────────────────────────────────────────────────────────────────────
   Sequence A/B Variants Router
   ───────────────────────────────────────────────────────────────────────── */

/**
 * ⚠️ THIS IS THE SECOND EDITOR for the copy a sequence actually sends —
 * sequenceEngine.ts reads sequence_ab_variants to pick a step's subject and
 * body. Every MUTATION here is therefore gated on `manage_sequences`, the same
 * key updateSteps / saveCanvas / updateMeta carry. They were missed when that
 * gate landed on 2026-09-20, which left a complete sibling bypass: a member
 * with the switch denied could not touch the steps editor but could rewrite the
 * outbound subject and body on the A/B tab, and `promoteWinner` — which has no
 * active/archived lock either — could change which variant every subsequent
 * send used while the sequence was running.
 *
 * The file-level sweep in permissionEnforcement.test.ts cannot catch this:
 * its needle is per-FILE, and sequences.ts already contained gated procs, so
 * the key reported as enforced. The behavioural table in that file is what
 * holds these.
 */
export const sequenceAbRouter = router({
  /** List all variants for a sequence (optionally filtered by stepIndex) */
  list: workspaceProcedure
    .input(z.object({ sequenceId: z.number(), stepIndex: z.number().optional() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      const conds: any[] = [
        eq(sequenceAbVariants.workspaceId, ctx.workspace.id),
        eq(sequenceAbVariants.sequenceId, input.sequenceId),
      ];
      if (input.stepIndex !== undefined) conds.push(eq(sequenceAbVariants.stepIndex, input.stepIndex));
      const rows = await db.select().from(sequenceAbVariants).where(and(...conds)).orderBy(sequenceAbVariants.stepIndex, sequenceAbVariants.variantLabel);

      /**
       * Overlay DERIVED performance over the stored counter columns.
       *
       * sentCount / openCount / replyCount on this table are dead columns, the
       * same decision the ARE side already made for are_ab_variants ("the A/B
       * tab rendered permanent 0% bars for months"). The real numbers come from
       * email_drafts via migration 0141's abVariantId / firstReplyAt, computed in
       * performanceMetrics — the one place metrics are computed, so this screen
       * cannot disagree with the promotion logic that reads the same function.
       *
       * Derived `sent` also counts drafts that actually SENT, where the old
       * counter was bumped when a draft was created and a pending_review draft
       * may never send.
       */
      const stats = await getSequenceAbVariantStats(ctx.workspace.id, input.sequenceId);
      return rows.map((r) => {
        const st = stats.get(r.id);
        return {
          ...r,
          sentCount: st?.sent ?? 0,
          openCount: st?.opens ?? 0,
          replyCount: st?.replies ?? 0,
          openRate: st?.openRate ?? 0,
          replyRate: st?.replyRate ?? 0,
        };
      });
    }),

  /** Create a new A/B variant for a step */
  create: repProcedure
    .input(z.object({
      sequenceId: z.number(),
      stepIndex: z.number().int().min(0),
      variantLabel: z.string().min(1).max(32),
      subject: z.string().min(1),
      body: z.string(),
      splitPct: z.number().int().min(1).max(99).default(50),
    }))
    .mutation(async ({ ctx, input }) => {
      await checkPermission(ctx, "manage_sequences");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Verify sequence belongs to workspace AND is editable. The canvas
      // and steps editors are locked when status=active/archived;
      // variant CRUD should match — otherwise reps can shift A/B copy
      // mid-flight while the engine is randomly picking variants and
      // results become uninterpretable.
      const [seq] = await db.select({ id: sequences.id, status: sequences.status }).from(sequences)
        .where(and(eq(sequences.id, input.sequenceId), eq(sequences.workspaceId, ctx.workspace.id)));
      if (!seq) throw new TRPCError({ code: "NOT_FOUND", message: "Sequence not found" });
      if (seq.status === "active" || seq.status === "archived") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot add variants while sequence is running. Pause it first.",
        });
      }
      const [inserted] = await db.insert(sequenceAbVariants).values({
        workspaceId: ctx.workspace.id,
        sequenceId: input.sequenceId,
        stepIndex: input.stepIndex,
        variantLabel: input.variantLabel,
        subject: input.subject,
        body: input.body,
        splitPct: input.splitPct,
      });
      return { id: (inserted as any).insertId };
    }),

  /** Update an existing variant */
  update: repProcedure
    .input(z.object({
      id: z.number(),
      subject: z.string().optional(),
      body: z.string().optional(),
      splitPct: z.number().int().min(1).max(99).optional(),
      variantLabel: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      await checkPermission(ctx, "manage_sequences");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Same live-sequence lock as create — block edits while the
      // engine is randomly picking variants in-flight.
      const [v] = await db
        .select({ sequenceId: sequenceAbVariants.sequenceId })
        .from(sequenceAbVariants)
        .where(and(eq(sequenceAbVariants.id, input.id), eq(sequenceAbVariants.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!v) throw new TRPCError({ code: "NOT_FOUND" });
      const [seq] = await db
        .select({ status: sequences.status })
        .from(sequences)
        .where(and(eq(sequences.id, v.sequenceId), eq(sequences.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (seq && (seq.status === "active" || seq.status === "archived")) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot edit variants while sequence is running. Pause it first.",
        });
      }

      const { id, ...rest } = input;
      const patch = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
      if (Object.keys(patch).length > 0) {
        await db.update(sequenceAbVariants).set(patch)
          .where(and(eq(sequenceAbVariants.id, id), eq(sequenceAbVariants.workspaceId, ctx.workspace.id)));
      }
      return { ok: true };
    }),

  /** Delete a variant */
  delete: repProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await checkPermission(ctx, "manage_sequences");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [v] = await db
        .select({ sequenceId: sequenceAbVariants.sequenceId })
        .from(sequenceAbVariants)
        .where(and(eq(sequenceAbVariants.id, input.id), eq(sequenceAbVariants.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (v) {
        const [seq] = await db
          .select({ status: sequences.status })
          .from(sequences)
          .where(and(eq(sequences.id, v.sequenceId), eq(sequences.workspaceId, ctx.workspace.id)))
          .limit(1);
        if (seq && (seq.status === "active" || seq.status === "archived")) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Cannot delete variants while sequence is running. Pause it first.",
          });
        }
      }
      await db.delete(sequenceAbVariants)
        .where(and(eq(sequenceAbVariants.id, input.id), eq(sequenceAbVariants.workspaceId, ctx.workspace.id)));
      return { ok: true };
    }),

  /** Get per-variant stats for a sequence step */
  getStats: workspaceProcedure
    .input(z.object({ sequenceId: z.number(), stepIndex: z.number().int().min(0) }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      const variants = await db.select().from(sequenceAbVariants)
        .where(and(
          eq(sequenceAbVariants.workspaceId, ctx.workspace.id),
          eq(sequenceAbVariants.sequenceId, input.sequenceId),
          eq(sequenceAbVariants.stepIndex, input.stepIndex),
        ));
      return variants.map((v) => ({
        id: v.id,
        variantLabel: v.variantLabel,
        subject: v.subject,
        splitPct: v.splitPct,
        sentCount: v.sentCount,
        openCount: v.openCount,
        replyCount: v.replyCount,
        isWinner: v.isWinner,
        promotedAt: v.promotedAt,
        minSendsForPromotion: v.minSendsForPromotion,
        openRate: v.sentCount > 0 ? Math.round((v.openCount / v.sentCount) * 100) : 0,
        replyRate: v.sentCount > 0 ? Math.round((v.replyCount / v.sentCount) * 100) : 0,
        score: v.sentCount > 0 ? (v.replyCount / v.sentCount) * 100 + (v.openCount / v.sentCount) * 10 : 0,
      }));
    }),

  /** Manually promote a variant as winner for a step */
  promoteWinner: repProcedure
    .input(z.object({ sequenceId: z.number(), stepIndex: z.number().int().min(0), winnerId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      // Unlike create/update/delete this proc has no active/archived lock, so
      // it lands on a RUNNING sequence and changes which variant every
      // subsequent send uses. Whether that lock belongs here is a separate
      // question; the permission check does not wait on it.
      await checkPermission(ctx, "manage_sequences");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Clear existing winner flags for this step
      await db.update(sequenceAbVariants)
        .set({ isWinner: false, promotedAt: null })
        .where(and(
          eq(sequenceAbVariants.workspaceId, ctx.workspace.id),
          eq(sequenceAbVariants.sequenceId, input.sequenceId),
          eq(sequenceAbVariants.stepIndex, input.stepIndex),
        ));
      // Set the new winner
      await db.update(sequenceAbVariants)
        .set({ isWinner: true, promotedAt: new Date() })
        .where(and(
          eq(sequenceAbVariants.id, input.winnerId),
          eq(sequenceAbVariants.workspaceId, ctx.workspace.id),
        ));
      return { ok: true };
    }),

  /** Update min-sends threshold for auto-promotion on a variant */
  setMinSends: repProcedure
    .input(z.object({ id: z.number(), minSendsForPromotion: z.number().int().min(1).max(10000) }))
    .mutation(async ({ ctx, input }) => {
      await checkPermission(ctx, "manage_sequences");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.update(sequenceAbVariants)
        .set({ minSendsForPromotion: input.minSendsForPromotion })
        .where(and(eq(sequenceAbVariants.id, input.id), eq(sequenceAbVariants.workspaceId, ctx.workspace.id)));
      return { ok: true };
    }),
});

/**
 * Standalone function called by the nightly batch to auto-promote A/B winners.
 * For each (sequenceId, stepIndex) group: if all variants meet their minSendsForPromotion
 * threshold and no winner has been set yet, promote the variant with the highest reply rate.
 */
export async function checkAndPromoteAbVariants(): Promise<{ promoted: number }> {
  const db = await getDb();
  if (!db) return { promoted: 0 };
  // Get all variants that haven't been promoted yet
  const variants = await db.select().from(sequenceAbVariants)
    .where(eq(sequenceAbVariants.isWinner, false));
  // Group by (sequenceId, stepIndex)
  const groups = new Map<string, typeof variants>();
  for (const v of variants) {
    const key = `${v.sequenceId}:${v.stepIndex}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(v);
  }
  let promoted = 0;
  for (const [, group] of groups) {
    if (group.length < 2) continue;
    /**
     * Stats are DERIVED from email_drafts (migration 0141), not read from the
     * counter columns. See getSequenceAbVariantStats for why: the ARE side of
     * this same feature already treats its counters as dead columns and computes
     * on read, and performanceMetrics is the one place metrics are computed.
     *
     * It also makes the threshold honest. sentCount was bumped when a draft was
     * CREATED, but a draft is pending_review and may never send — a suppressed
     * recipient being the obvious case — so the gate could open on sends that
     * never happened.
     */
    const stats = await getSequenceAbVariantStats(group[0].workspaceId, group[0].sequenceId);
    const statFor = (v: { id: number }) =>
      stats.get(v.id) ?? { variantId: v.id, sent: 0, opens: 0, replies: 0, openRate: 0, replyRate: 0 };
    const allMeetThreshold = group.every(
      (v: { id: number; minSendsForPromotion: number }) => statFor(v).sent >= v.minSendsForPromotion,
    );
    if (!allMeetThreshold) continue;
    // Check if a winner already exists for this group
    const [existing] = await db.select({ id: sequenceAbVariants.id })
      .from(sequenceAbVariants)
      .where(and(
        eq(sequenceAbVariants.sequenceId, group[0].sequenceId),
        eq(sequenceAbVariants.stepIndex, group[0].stepIndex),
        eq(sequenceAbVariants.isWinner, true),
      ));
    if (existing) continue; // already promoted
    /**
     * REFUSE TO PROMOTE WITHOUT SIGNAL.
     *
     * `sequenceAbVariants.openCount` and `replyCount` are written by NOTHING in
     * this codebase — only `sentCount` is, by the engine at draft creation.
     * emailTracking (opens/clicks) and inboundReplyPoller (replies) never touch
     * this table, and they could not: `emailDrafts` carries `stepIndex` but no
     * reference to the variant it used, so an open or a reply cannot be
     * attributed to one.
     *
     * With both counters permanently 0, the score below is 0 for every variant,
     * `score > bestScore` is never true, and reduce() returns its seed — so this
     * promoted `group[0]`, the first variant BY ARRAY ORDER, then set isWinner
     * which makes the `existing` check above skip the group forever. An A/B test
     * that silently locks in an arbitrary variant and reports it as a winner is
     * worse than no A/B test: it stops the experiment AND misinforms.
     *
     * So it now declines rather than guessing, matching how the optimisation
     * analyzers behave on thin data — they stay silent, and the notes are
     * explicit that the gates matter more than the rules.
     *
     * Wiring real attribution needs a variant reference on emailDrafts, i.e. a
     * migration; that is the user's call, not something to infer here.
     */
    const hasSignal = group.some((v: { id: number }) => {
      const st = statFor(v);
      return st.replies > 0 || st.opens > 0;
    });
    if (!hasSignal) {
      console.warn(
        `[SequenceAB] sequence ${group[0].sequenceId} step ${group[0].stepIndex}: ` +
        `${group.length} variants past the send threshold but every openCount and ` +
        `replyCount is 0 — nothing writes them (emailDrafts has no variant link). ` +
        `Declining to promote a winner rather than picking the first variant.`,
      );
      continue;
    }

    // Find the variant with the highest reply rate (open rate as tiebreaker)
    const scoreOf = (v: { id: number }) => {
      const st = statFor(v);
      return st.replyRate * 100 + st.openRate * 10;
    };
    const winner = group.reduce((best, v) => (scoreOf(v) > scoreOf(best) ? v : best));
    // Clear all winner flags for this step then set the winner
    await db.update(sequenceAbVariants)
      .set({ isWinner: false, promotedAt: null })
      .where(and(
        eq(sequenceAbVariants.sequenceId, group[0].sequenceId),
        eq(sequenceAbVariants.stepIndex, group[0].stepIndex),
      ));
    await db.update(sequenceAbVariants)
      .set({ isWinner: true, promotedAt: new Date() })
      .where(eq(sequenceAbVariants.id, winner.id));
    promoted++;
  }
  return { promoted };
}
