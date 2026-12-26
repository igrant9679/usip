/**
 * pushPeople — the ONE write path that puts existing People into an ARE
 * campaign. Extracted from are.prospects.pushExisting (phase 3, 2026-09-02)
 * so the campaign router's auto mode and the manual "Add to…" menu insert
 * rows through exactly the same identity dedupe, cross-engine check, and
 * enrich → sequence follow-up. Two insert sites would drift.
 *
 * The DECISION for one candidate — refuse, and why, or admit — lives in
 * `classifyPushCandidate` below, a pure function over the identity index and
 * the active-sequence lookup. The Add-existing wizard's preview
 * (services/are/addExistingPreview.ts) calls the same function over the same
 * inputs, so what the wizard shows before the click is what the push does
 * after it. A preview with its own copy of these rules would agree with
 * itself and drift from here (mirror-test bug class).
 */
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../../db";
import { areCampaigns, prospects, prospectQueue } from "../../../drizzle/schema";
import { existingClaim, queueIdentityColumns, queueIdentityKeys, type QueueIdentityShape } from "./queueIdentity";
import { describeSuppression, findSuppression } from "../suppression";
import type { ActiveSequenceHit } from "../crossEngineEnrollment";
import { EXISTING_BUSINESS_REASON, existingBusinessKind, loadExistingBusiness } from "./existingBusiness";

export interface PushResult {
  added: Array<{ prospectId: number; queueId: number }>;
  skipped: Array<{ prospectId: number; reason: string }>;
}

export type PushVerdictKind = "ready" | "active_sequence" | "unidentifiable" | "already_here" | "other_campaign";

export type PushVerdict =
  | { kind: "ready"; reason: null }
  | { kind: "active_sequence"; reason: string; sequenceId: number; sequenceName: string }
  | { kind: "unidentifiable"; reason: string }
  | { kind: "already_here"; reason: string; rowId: number }
  | { kind: "other_campaign"; reason: string; campaignId: number | null; rowId: number };

/**
 * What the push will do with one person, in the order the push checks:
 *   1. a Sequence is actively working them → refuse (two engines, one inbox)
 *   2. no identity key at all → refuse (cannot be deduped, ever)
 *   3. the identity is already claimed by a queue row → refuse, naming the
 *      campaign (this one, or another — exclusivity is workspace-wide)
 *   4. otherwise → ready
 *
 * `index` is the workspace queue identity index; `seqHits` the ACTIVE
 * sequence hits for this person (undefined = none). Pure: no I/O.
 */
export function classifyPushCandidate(
  shape: QueueIdentityShape,
  campaignId: number,
  index: Map<string, { rowId: number; campaignId: number | null }>,
  seqHits: ActiveSequenceHit[] | undefined,
): PushVerdict {
  if (seqHits?.length) {
    return {
      kind: "active_sequence",
      reason: `In an active sequence ("${seqHits[0].sequenceName}") — exit it first so two engines don't mail them`,
      sequenceId: seqHits[0].sequenceId,
      sequenceName: seqHits[0].sequenceName,
    };
  }
  // Identity-less rows are refused at ingest everywhere else; a manual
  // push is no exception. Without a key this person cannot be deduped,
  // and the queue fills with untraceable duplicates.
  if (queueIdentityKeys(shape).length === 0) {
    return { kind: "unidentifiable", reason: "No email, LinkedIn URL, or name + company to identify them by" };
  }
  const claim = existingClaim(index, shape);
  if (claim) {
    if (claim.campaignId === campaignId) {
      return { kind: "already_here", reason: "Already in this campaign", rowId: claim.rowId };
    }
    return {
      kind: "other_campaign",
      reason: `Already in another campaign (id ${claim.campaignId ?? "—"}) — a prospect can only be in one at a time`,
      campaignId: claim.campaignId,
      rowId: claim.rowId,
    };
  }
  return { kind: "ready", reason: null };
}

/** The identity shape the queue vocabulary reads from a People row. */
export function identityShapeOfPerson(p: {
  email: unknown; linkedinUrl: unknown; firstName: unknown; lastName: unknown; company: unknown; companyDomain: unknown;
}): QueueIdentityShape {
  return {
    email: p.email, linkedinUrl: p.linkedinUrl,
    firstName: p.firstName, lastName: p.lastName,
    companyName: p.company, companyDomain: p.companyDomain,
  };
}

export async function pushPeopleIntoCampaign(
  workspaceId: number,
  campaignId: number,
  prospectIds: number[],
  opts: {
    generateSequence?: boolean;
    routing?: { fit: number; reasoning: string | null } | null;
    /**
     * A person picked these people for this campaign. Customers and people on
     * an open deal then go in; from every other caller they are left out
     * (existingBusiness.ts).
     */
    chosenByHand?: boolean;
  } = {},
): Promise<PushResult> {
  const db = await getDb();
  const added: PushResult["added"] = [];
  const skipped: PushResult["skipped"] = [];
  if (!db || prospectIds.length === 0) return { added, skipped };

  // The campaign must be this workspace's. The manual route checks before it
  // calls; the router and proposal paths pass an id from a stored row, and a
  // queue row filed under another workspace's campaign is one the engine
  // will not work and the screens cannot name. Refuse it here, at the door.
  const [campaign] = await db.select({ id: areCampaigns.id }).from(areCampaigns)
    .where(and(eq(areCampaigns.id, campaignId), eq(areCampaigns.workspaceId, workspaceId)))
    .limit(1);
  if (!campaign) {
    for (const id of prospectIds) skipped.push({ prospectId: id, reason: "Campaign not found in this workspace" });
    return { added, skipped };
  }

  const people = await db
    .select({
      id: prospects.id, firstName: prospects.firstName, lastName: prospects.lastName,
      email: prospects.email, linkedinUrl: prospects.linkedinUrl, phone: prospects.phone,
      title: prospects.title, company: prospects.company, companyDomain: prospects.companyDomain,
      accountId: prospects.accountId, linkedContactId: prospects.linkedContactId,
    })
    .from(prospects)
    .where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, prospectIds)));
  const business = opts.chosenByHand ? null : await loadExistingBusiness(db, workspaceId);

  const { queueIdentityIndexFor } = await import("./queueIdentity");
  const { activeSequencesForProspects } = await import("../crossEngineEnrollment");
  // Only the rows that share a key with these people, through the identity
  // indexes (A34): this read the workspace's whole queue on every push.
  const index = await queueIdentityIndexFor(workspaceId, people.map(identityShapeOfPerson));
  // The other engine's view: a person a Sequence is actively working must
  // not also be picked up by a campaign.
  const inSequence = await activeSequencesForProspects(workspaceId, people.map((p) => p.id));

  for (const p of people) {
    const shape = identityShapeOfPerson(p);
    const verdict = classifyPushCandidate(shape, campaignId, index, inSequence.get(p.id));
    if (verdict.kind !== "ready") {
      skipped.push({ prospectId: p.id, reason: verdict.reason });
      continue;
    }
    const already = business && existingBusinessKind(business, { ...p, companyName: p.company });
    if (already) {
      skipped.push({ prospectId: p.id, reason: EXISTING_BUSINESS_REASON[already] });
      continue;
    }
    // The ONE suppression check, at the door into a campaign (A8).
    const suppression = await findSuppression(workspaceId, { email: p.email, linkedinUrl: p.linkedinUrl, companyDomain: p.companyDomain, personId: p.id }, "any", { archived: true });
    if (suppression) {
      skipped.push({ prospectId: p.id, reason: suppression.list === "people" ? "Archived in People" : `Suppressed — ${describeSuppression(suppression)}` });
      continue;
    }

    const [row] = await db.insert(prospectQueue).values({
      workspaceId,
      campaignId,
      sourceType: "internal_contact",
      firstName: p.firstName, lastName: p.lastName,
      email: p.email, linkedinUrl: p.linkedinUrl, phone: p.phone,
      title: p.title, companyName: p.company, companyDomain: p.companyDomain,
      // The link back to People — what keeps enrichment, field history and
      // the drawer pointing at one person rather than a queue-only copy.
      personProspectId: p.id,
      // Its stored keys, so the next check finds it by index (A34).
      ...queueIdentityColumns(shape),
      // A routed person carries the router's fit so screening sees a real
      // score; a manual push stays 0 — the enrichment selector's "unscored,
      // let it through" escape hatch.
      icpMatchScore: opts.routing?.fit ?? 0,
      enrichmentStatus: "pending",
      // The no-email door (owner rule 2026-09-16): a person pushed without
      // an address stages as 'sourcing' until the enrich phase finds one.
      sequenceStatus: p.email ? "pending" : "sourcing",
    }).$returningId();

    added.push({ prospectId: p.id, queueId: row.id });
    // Claim the identity for the rest of THIS batch too, so pushing the
    // same person twice in one selection cannot slip past.
    for (const k of queueIdentityKeys(shape)) if (!index.has(k)) index.set(k, { rowId: row.id, campaignId });
  }

  // Enrich → sequence, in that order, off the request path — and SERIALLY.
  // One chain per push, one person at a time. It used to start a task per
  // person: a 32-person push fired 32 enrichments at once, tripped the
  // per-user LLM burst limit (30/min), and seven people failed their first
  // enrichment with "will retry on the next pass" (2026-09-04). Serial is
  // slower to finish but every person gets through; the engine's own global
  // pass is serial for the same reason. A failure for one person is logged
  // and the chain moves on to the next.
  const { runEnrichAgent, runSequenceAgent } = await import("../../routers/are/prospects");
  if (added.length > 0) {
    void (async () => {
      for (const a of added) {
        try {
          await runEnrichAgent(a.queueId, workspaceId);
          if (opts.generateSequence !== false) {
            // allowWithoutIntel: enrichment may legitimately find nothing for
            // this person, and a manual push should still produce a sequence.
            await runSequenceAgent(a.queueId, workspaceId, campaignId, { force: false, allowWithoutIntel: true });
          }
        } catch (e) {
          console.error(`[pushPeopleIntoCampaign] queue ${a.queueId}:`, (e as Error)?.message ?? e);
        }
      }
    })().catch((e) => console.error(`[pushPeopleIntoCampaign] chain for campaign ${campaignId}:`, (e as Error)?.message ?? e));
  }

  return { added, skipped };
}
