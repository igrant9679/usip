/**
 * Before a Revenue Engine campaign is activated, what it needs and what is
 * missing (audit 2026-10-20, F15). Activation checked only the campaign cap,
 * so a campaign with no mailbox to send from, or a LinkedIn-only campaign
 * whose owner has no LinkedIn account, was switched on and failed every step.
 *
 * Six things are read: a sender for email, the owner's LinkedIn account, a
 * Reoon key, where its people come from, who they are, and the workspace's time zone (plus
 * the outbound pause, said for information). Only what would make the
 * campaign FAIL blocks activation:
 *   · email is its only channel and there is nothing to send email from
 *   · LinkedIn is its only channel and the owner has no LinkedIn account
 *     (the engine sends LinkedIn steps from the owner's own account only)
 *   · discovery is off and nobody is in the campaign — nothing to send to
 *   · discovery has nobody to look for and nobody is in the campaign (2027-01-01)
 * Everything else is a warning the person reads and may go ahead past: a
 * missing Reoon key leaves found addresses unchecked, a second channel with
 * nothing behind it holds those steps, the UTC zone is asked about by the
 * first launch itself, and the pause holds every send until it is lifted. A
 * campaign that has been stopped a while also says who has not heard from it
 * for over QUIET_DAYS days (2026-12-31), and one with an unfinished message who
 * waits for it (2027-01-01).
 *
 * Read-only. Each read that fails reads as "not ready" for its own check
 * only, so one bad read never hides the others.
 */
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { areExecutionQueue, prospectQueue, sendingAccounts, smtpConfigs, workspaceSettings } from "../../../drizzle/schema";
import type { getDb } from "../../db";
import { campaignChannelOn } from "@shared/areSequenceSteps";
import { campaignSources } from "@shared/areSources";
import { CANT_START, LINKEDIN_HREF, NO_AUDIENCE, NO_LINKEDIN, NO_SENDER, SENDER_HREF } from "@shared/startRefusal";
import { campaignAudience } from "./campaignAudience";
import { productNameOf } from "./icpFor";
import { carryingOn } from "./campaignInLine";
import { pickLinkedInAccount } from "./linkedinStep";
import { peopleWithGaps } from "./stepGaps";
import { getReoonKey } from "../reoon";
import { isOutboundPaused } from "../outboundPause";
import { sourceListFor } from "../prospectPool";
import { applySingleSource, singleSourceFor } from "../prospectSourceChoice";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type PreflightKey = "sender" | "linkedin" | "reoon" | "sources" | "audience" | "gaps" | "quiet" | "timezone" | "pause";

/** A person whose last step went out longer ago than this is named before the campaign starts again. */
export const QUIET_DAYS = 30;

export interface PreflightCheck {
  key: PreflightKey;
  label: string;
  ok: boolean;
  /** True when this missing thing would make the campaign fail; activation is refused. */
  blocking: boolean;
  detail: string;
  /** Where to fix it. */
  href?: string;
}

export interface PreflightCampaign {
  id: number;
  ownerUserId: number | null;
  channelsEnabled: unknown;
  prospectSources: unknown;
  /** Its own targeting; what it leaves blank comes from the workspace. */
  icpOverrides: unknown;
  /** What it sells; its blanks come from that product's ICP when it has one. */
  productId?: number | null;
}

/** `viewer`: whether the person reading this sees the prospect sources' true names (prospectPool seesVendorNames). */
export async function campaignPreflight(db: Db, workspaceId: number, c: PreflightCampaign, viewer: { seesNames: boolean } = { seesNames: false }): Promise<{ checks: PreflightCheck[]; blockers: PreflightCheck[] }> {
  const email = campaignChannelOn(c.channelsEnabled, "email");
  const linkedin = campaignChannelOn(c.channelsEnabled, "linkedin");
  const checks: PreflightCheck[] = [];

  /* A sender for email: an enabled sending account, or the workspace's
     Email-Delivery SMTP config (the pool's fallback, emailDelivery.ts). */
  if (email) {
    let senders = 0;
    let smtpReady = false;
    try {
      const [a] = await db.select({ n: sql<number>`count(*)` }).from(sendingAccounts)
        .where(and(eq(sendingAccounts.workspaceId, workspaceId), eq(sendingAccounts.enabled, true)));
      senders = Number(a?.n ?? 0);
      if (senders === 0) {
        const [cfg] = await db.select({ host: smtpConfigs.host, username: smtpConfigs.username, enabled: smtpConfigs.enabled })
          .from(smtpConfigs).where(eq(smtpConfigs.workspaceId, workspaceId)).limit(1);
        smtpReady = !!(cfg && cfg.enabled && cfg.host && cfg.username);
      }
    } catch { /* read failed: not ready */ }
    const ok = senders > 0 || smtpReady;
    checks.push({
      key: "sender", label: "Sender accounts", ok,
      blocking: !ok && !linkedin,
      detail: ok
        ? senders > 0 ? `${senders} sending account${senders === 1 ? "" : "s"} enabled.` : "No sending account, so email goes through the workspace's Email-Delivery settings."
        : linkedin
          ? "No sending account and no Email-Delivery settings: the email steps will fail; LinkedIn steps can still go."
          : NO_SENDER,
      href: SENDER_HREF,
    });
  }

  /* LinkedIn steps go from the campaign owner's own account (linkedinStep.ts, ownerOnly). */
  if (linkedin) {
    let ok = false;
    try { ok = !!(await pickLinkedInAccount(workspaceId, c.ownerUserId, { ownerOnly: true })); } catch { ok = false; }
    checks.push({
      key: "linkedin", label: "LinkedIn", ok,
      blocking: !ok && !email,
      detail: ok
        ? "The campaign owner's LinkedIn account is connected."
        : email
          ? "The campaign owner has no LinkedIn account connected, so LinkedIn steps hold with that reason; email steps still go."
          : NO_LINKEDIN,
      href: LINKEDIN_HREF,
    });
  }

  /* Reoon checks the addresses enrichment finds; an unchecked one is held (emailGate). */
  {
    let key = "";
    try { key = await getReoonKey(workspaceId); } catch { key = ""; }
    checks.push({
      key: "reoon", label: "Reoon key", ok: !!key, blocking: false,
      detail: key
        ? "Addresses found during enrichment are verified before they are used."
        : "No Reoon key: addresses are not checked, and a campaign emails only addresses marked valid, so its emails will wait until each address is confirmed or let through by hand.",
      href: "/v2/settings/integrations",
    });
  }

  /* Where its people come from: discovery, or people already in it. */
  {
    // A workspace on a plan searches one prospect database, whatever is ticked.
    const sources = applySingleSource(campaignSources(c.prospectSources), await singleSourceFor(workspaceId));
    let people = 0;
    try {
      const [r] = await db.select({ n: sql<number>`count(*)` }).from(prospectQueue)
        .where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.campaignId, c.id), ne(prospectQueue.sequenceStatus, "skipped")));
      people = Number(r?.n ?? 0);
    } catch { people = 0; }
    const ok = sources.length > 0 || people > 0;
    let listed: string[] = [];
    try { listed = await sourceListFor(sources, viewer); } catch { listed = [`${sources.length} ${sources.length === 1 ? "source" : "sources"}`]; }
    checks.push({
      key: "sources", label: "Sources", ok,
      blocking: !ok,
      detail: sources.length > 0
        ? `Discovery searches ${listed.join(", ")}${people > 0 ? `; ${people.toLocaleString("en-US")} ${people === 1 ? "person is" : "people are"} already in it` : ""}.`
        : people > 0
          ? `Discovery is off; the ${people.toLocaleString("en-US")} ${people === 1 ? "person" : "people"} already in it go through it.`
          : "Discovery is off and nobody is in this campaign, so there is no one to send to. Tick a source, or add people.",
    });

    /* Who discovery looks for. With nobody to look for it is skipped, for good. */
    if (sources.length > 0) {
      const who = await campaignAudience(db, workspaceId, c).catch(() => null);
      const product = await productNameOf(db, workspaceId, c.productId).catch(() => null);
      if (who) {
        const some = [...who.titles, ...who.industries, ...who.places].slice(0, 4).join(", ");
        checks.push({
          // A product nobody has described yet is looked for among everybody the company sells to: said, not stopped.
          key: "audience", label: "Targeting", ok: who.from !== "none" && !(product && who.from === "workspace"),
          blocking: who.from === "none" && people === 0,
          detail: who.from === "own" ? "It looks for the people its own Targeting describes."
            : who.from === "product" ? `It has no Targeting of its own, so it looks for the people ${product ?? "its product"} is for${some ? ` (${some})` : ""}.`
            : who.from === "workspace" && product ? `Nobody has said who ${product} is for, so it looks for the people the whole workspace sells to${some ? ` (${some})` : ""}. Describe ${product}'s customers on the ICP page, or fill in this campaign's Targeting.`
            : who.from === "workspace" ? `It has no Targeting of its own, so it looks for the people the workspace sells to${some ? ` (${some})` : ""}.`
            : people > 0 ? "It has nobody new to look for: nothing under its Targeting, and the workspace hasn't said who it sells to. The people already in it go through it."
            : NO_AUDIENCE,
          href: c.productId ? `/are/icp?product=${c.productId}` : "/are/icp",
        });
      }
    }
  }

  /* A message with a gap in it ("[your link]") is not sent, nor is anything
     after it to that person, until somebody fills it in (stepGaps.ts). */
  {
    const gaps = await peopleWithGaps(db, workspaceId, { campaignId: c.id }).catch(() => null);
    if (gaps && gaps.size > 0) {
      const one = gaps.size === 1;
      const like = Array.from(gaps.values())[0]![0]!.gaps[0]!;
      checks.push({
        key: "gaps", label: "Unfinished messages", ok: false, blocking: false,
        detail: `${gaps.size.toLocaleString("en-US")} ${one ? "person's message has" : "people's messages have"} a gap to fill in, like ${like}. Nothing goes to ${one ? "them" : "those people"} until somebody fills it in.`,
        href: `/are/campaigns/${c.id}?tab=sequences&seq=gaps#lists`,
      });
    }
  }

  /* A campaign back from a long pause goes on where it stopped: each person's
     next step is due the day it starts (respaceOverdueSteps), as if no time had
     passed. Nothing said so, and by 2026-12-31 about 230 people in paused
     campaigns had heard nothing for 41 to 48 days. Said, never blocking. */
  {
    const quiet = await quietPeople(db, workspaceId, c).catch(() => null);
    if (quiet && quiet.people > 0) {
      const one = quiet.people === 1;
      checks.push({
        key: "quiet", label: "Long silence", ok: false, blocking: false,
        detail: `${quiet.people.toLocaleString("en-US")} ${one ? "person" : "people"} last heard from this campaign more than ${QUIET_DAYS} days ago${one ? ` (${quiet.longest} days)` : ` (up to ${quiet.longest} days)`} and still ${one ? "has" : "have"} steps waiting. They carry on from the next step, within the daily cap. To leave ${one ? "them" : "anyone"} out, pause or cancel ${one ? "their sequence" : "their sequences"} on the campaign's Sequences tab first.`,
      });
    }
  }

  /* The cap and the window count the workspace's own day (A31). */
  {
    let tz = "";
    try {
      const [s] = await db.select({ timezone: workspaceSettings.timezone }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, workspaceId)).limit(1);
      tz = String(s?.timezone ?? "").trim();
    } catch { tz = ""; }
    const ok = !!tz && tz !== "UTC";
    checks.push({
      key: "timezone", label: "Time zone", ok, blocking: false,
      detail: ok
        ? `The daily cap and the send window run on ${tz}.`
        : "The workspace is still on the UTC default, so the cap and the send window count UTC days and hours. The first launch asks you to confirm it.",
      href: "/v2/settings/workspace",
    });
  }

  /* The pause holds every send; it does not stop activation, and says so. */
  {
    const paused = await isOutboundPaused(workspaceId);
    checks.push({
      key: "pause", label: "Outbound", ok: !paused, blocking: false,
      detail: paused
        ? "Outbound is paused for this workspace: the campaign can be activated, and nothing is sent until the pause is lifted."
        : "Outbound is not paused.",
      href: "/v2/settings/workspace",
    });
  }

  return { checks, blockers: checks.filter((x) => x.blocking) };
}

/**
 * People who carry on when it starts and whose last message went out over
 * QUIET_DAYS ago, and the longest silence among them. Somebody whose email is
 * on hold doesn't carry on, so isn't one (2027-01-01).
 */
async function quietPeople(db: Db, workspaceId: number, c: PreflightCampaign, now: number = Date.now()): Promise<{ people: number; longest: number }> {
  const [carrying, rows] = await Promise.all([
    carryingOn(db, workspaceId, [c]),
    db.select({ who: areExecutionQueue.prospectQueueId, sentAt: areExecutionQueue.executedAt })
      .from(areExecutionQueue)
      .where(and(eq(areExecutionQueue.workspaceId, workspaceId), eq(areExecutionQueue.campaignId, c.id), eq(areExecutionQueue.status, "sent"))),
  ]);
  const waiting = carrying.get(c.id)!;
  const last = new Map<number, number>();
  for (const r of rows) {
    if (!r.sentAt || !waiting.has(r.who)) continue;
    last.set(r.who, Math.max(last.get(r.who) ?? 0, new Date(r.sentAt).getTime()));
  }
  const silent = Array.from(last.values()).map((t) => Math.floor((now - t) / 86_400_000)).filter((d) => d > QUIET_DAYS);
  return { people: silent.length, longest: Math.max(0, ...silent) };
}

/** The refusal activation gives, naming what is missing. */
export function preflightRefusal(blockers: PreflightCheck[]): string {
  return `${CANT_START}${blockers.map((b) => b.detail).join(" ")}`;
}
