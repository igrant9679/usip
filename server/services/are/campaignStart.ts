/**
 * campaignStart — may this campaign start, and what Elsie's card says about it.
 *
 * Every refusal a start can meet lived inside are.campaigns.setStatus, so
 * Elsie found out only after the person had pressed Confirm, and her card said
 * "Set campaign #13 to ACTIVE": not which campaign, nor that it emails people.
 * Now setStatus and the card ask the same question here, and the card says
 * what the Activate dialog says (@shared/campaignStart, 2026-12-31).
 */
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { areCampaigns, workspaceSettings } from "../../../drizzle/schema";
import type { getDb } from "../../db";
import { TIMEZONE_UNSET_ON_LAUNCH } from "@shared/sendWindow";
import { WORTH_KNOWING, activateDialog } from "@shared/campaignStart";
import { SAMPLE_CANT_START, isSampleCampaign } from "@shared/sampleCampaign";
import { campaignCapMessage, campaignHeadroom } from "./campaignConcurrency";
import { campaignsInLine } from "./campaignInLine";
import { campaignPreflight, preflightRefusal } from "./campaignPreflight";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Campaign = typeof areCampaigns.$inferSelect;
export type CampaignStatus = Campaign["status"];

/**
 * A first launch asks for the workspace's time zone while it is still the UTC
 * default (audit 2026-10-20, A31). The cap and the window moved to the
 * workspace's zone, but a workspace that never chose one still ran on UTC with
 * nothing saying so. A workspace that wants UTC launches with confirmTimezone.
 */
export async function assertTimezoneChosen(db: Db, workspaceId: number): Promise<void> {
  const [row] = await db
    .select({ timezone: workspaceSettings.timezone })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId))
    .limit(1);
  const tz = String(row?.timezone ?? "").trim();
  if (!tz || tz === "UTC") throw new TRPCError({ code: "PRECONDITION_FAILED", message: TIMEZONE_UNSET_ON_LAUNCH });
}

/** Throws why this campaign may not start now. One that is active already may: starting it again changes nothing. */
export async function assertMayStart(db: Db, workspaceId: number, c: Campaign, opts: { confirmTimezone?: boolean } = {}): Promise<void> {
  if (c.status === "active") return;
  if (isSampleCampaign(c.name)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: SAMPLE_CANT_START });
  // A first launch only: a campaign that has run before already ran in
  // whatever zone the workspace has, and resuming it is not the moment.
  if (!c.startedAt && !opts.confirmTimezone) await assertTimezoneChosen(db, workspaceId);
  const h = await campaignHeadroom(workspaceId);
  if (!h.hasRoom) throw new TRPCError({ code: "FORBIDDEN", message: campaignCapMessage(h) });
  // Archived is out of service (F15): unarchive first, on purpose.
  if (c.archivedAt) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This campaign is archived. Unarchive it before activating it." });
  // The pre-flight (F15): refused only for what would make it fail.
  const { blockers } = await campaignPreflight(db, workspaceId, c);
  if (blockers.length > 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: preflightRefusal(blockers) });
}

const STOPS: Record<Exclude<CampaignStatus, "active">, string> = {
  paused: "It stops finding people and sending. Everyone in it keeps their place, and it goes on from there when it is started again.",
  draft: "It goes back to being a draft: it stops finding people and sending until it is started again.",
  completed: "It is marked as finished: it stops finding people and sending.",
};
const VERB: Record<Exclude<CampaignStatus, "active">, string> = { paused: "Pause", draft: "Return to draft", completed: "Mark completed" };

/** What Elsie's card says before a campaign's status changes, or why there is no card to show. */
export async function campaignStatusCard(
  db: Db, workspaceId: number, input: { id: number; status: CampaignStatus; confirmTimezone?: boolean }, viewer: { seesNames: boolean },
): Promise<{ description: string } | { refusal: string }> {
  const [c] = await db.select().from(areCampaigns)
    .where(and(eq(areCampaigns.id, input.id), eq(areCampaigns.workspaceId, workspaceId))).limit(1);
  if (!c) return { refusal: `There is no campaign #${input.id} in this workspace.` };
  if (c.status === input.status) return { refusal: `"${c.name}" is ${c.status} already.` };
  if (input.status !== "active") return { description: `${VERB[input.status]}: "${c.name}". ${STOPS[input.status]}` };

  try {
    await assertMayStart(db, workspaceId, c, input);
  } catch (e) {
    if (e instanceof TRPCError) return { refusal: `"${c.name}" can't be started: ${e.message}` };
    throw e;
  }
  const [settings] = await db.select({
    sendWindowStartHour: workspaceSettings.sendWindowStartHour, sendWindowEndHour: workspaceSettings.sendWindowEndHour,
    sendWindowDays: workspaceSettings.sendWindowDays, timezone: workspaceSettings.timezone, outboundPausedAt: workspaceSettings.outboundPausedAt,
    outsideHoursUntil: workspaceSettings.outsideHoursUntil,
  }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, workspaceId)).limit(1);
  const [{ checks }, inLine] = await Promise.all([campaignPreflight(db, workspaceId, c, viewer), campaignsInLine(db, workspaceId, [c]).catch(() => null)]);
  const d = activateDialog(c, settings as Parameters<typeof activateDialog>[1], checks, inLine?.get(c.id));
  return { description: [d.title, ...(d.blocked || !d.who ? [] : [d.who]), d.lead, ...(d.lines.length ? [WORTH_KNOWING, ...d.lines.map((l) => `• ${l}`)] : [])].join("\n") };
}
