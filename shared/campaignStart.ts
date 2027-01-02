/**
 * campaignStart — what starting a campaign does, in words (moved here from the
 * Activate dialog, 2026-12-31).
 *
 * Starting one emails strangers, and it could be done in four places: the
 * campaign page, the campaign list, the Autopilots page and Elsie's card. The
 * first two said who it writes to, when, how many a day and what is missing.
 * Autopilots said "The campaign starts finding and contacting prospects", and
 * Elsie "Set campaign #13 to ACTIVE". All four now say this.
 */
import { clockAt, outsideHoursEnd } from "./outsideHours";
import { describeSendWindow, normalizeSendWindow } from "./sendWindow";
import { approveThresholdSummary } from "./areApproveThreshold";
import { SAMPLE_CANT_START, isSampleCampaign } from "./sampleCampaign";
import { inLineSentence, type InLine } from "./campaignInLine";

export interface ActivatingCampaign {
  /** When given, the pre-flight is read before the confirm (F15). */
  id?: number;
  name: string;
  autonomyMode: string | null;
  autoApproveThreshold: number | null;
  dailySendCap: number | null;
}

export interface SendWindowFacts {
  sendWindowStartHour?: number | null;
  sendWindowEndHour?: number | null;
  sendWindowDays?: number[] | string | null;
  timezone?: string | null;
  outboundPausedAt?: string | Date | null;
  outsideHoursUntil?: string | Date | null;
}

/** One line of the pre-flight, as are.campaigns.preflight returns it. */
export interface PreflightLine { key: string; label: string; ok: boolean; blocking: boolean; detail: string }

/** What Activate will do, in words. `settings` is undefined when the workspace's could not be read. */
export function activateMessage(c: ActivatingCampaign, settings: SendWindowFacts | null | undefined, nowMs: number = Date.now()): string {
  const mode = c.autonomyMode === "full"
    ? c.autoApproveThreshold == null
      ? "Fully autonomous, with no auto-approve threshold: nothing is approved automatically, so only the people you approve are sent."
      : `Fully autonomous: ${approveThresholdSummary(c.autoApproveThreshold).toLowerCase()}, with no review before sending.`
    : "Batch approval: only the people you approve are sequenced and sent.";
  const window = settings
    ? `inside the send window (${describeSendWindow(normalizeSendWindow({ startHour: settings.sendWindowStartHour, endHour: settings.sendWindowEndHour, days: settings.sendWindowDays }))}, ${settings.timezone || "UTC"})`
    : "inside the workspace's send window";
  const paused = settings?.outboundPausedAt
    ? " Outbound is paused for this workspace right now, so nothing is sent until someone resumes it."
    : " Nothing is sent while outbound is paused for the workspace.";
  // Sending outside business hours is on (2027-01-02): it does not wait for the window.
  const until = settings?.outboundPausedAt ? null : outsideHoursEnd(settings?.outsideHoursUntil, nowMs);
  const early = until ? ` Sending outside hours is on until ${clockAt(until, settings?.timezone || "UTC")}, so until then it doesn't wait for the window.` : "";
  return `This starts real sending. The engine picks the campaign up within 3 minutes and emails its enrolled prospects ${window}, up to ${c.dailySendCap ?? 50} a day for this campaign and within the workspace's Revenue Engine cap. ${mode}${early}${paused}`;
}

/**
 * The dialog Activate raises, given the pre-flight (or none, when it could
 * not be read: the server still refuses the blockers) and who is in line.
 * Pure, for the tests.
 */
export function activateDialog(c: ActivatingCampaign, settings: SendWindowFacts | null | undefined, checks: PreflightLine[] | null, inLine?: InLine | null) {
  const blockers = (checks ?? []).filter((x) => x.blocking);
  const warnings = (checks ?? []).filter((x) => !x.ok && !x.blocking);
  // Nothing to fix there: its people are made up.
  if (isSampleCampaign(c.name)) return { blocked: true as const, title: `"${c.name}" can't be started`, lead: SAMPLE_CANT_START, lines: [], confirmLabel: "OK" };
  if (blockers.length > 0) {
    return {
      blocked: true as const,
      title: `"${c.name}" can't start yet`,
      lead: "Fix these first — each would make the campaign fail:",
      lines: blockers.map((b) => `${b.label}: ${b.detail}`),
      confirmLabel: "OK",
    };
  }
  return {
    blocked: false as const,
    title: `Activate "${c.name}" and start sending?`,
    // Who hears from it stands first, by itself: that is what is being decided.
    who: inLine ? inLineSentence(inLine) : null,
    lead: activateMessage(c, settings),
    lines: warnings.map((w) => `${w.label}: ${w.detail}`),
    confirmLabel: "Activate",
  };
}

/** Heads the warnings, wherever they are listed. */
export const WORTH_KNOWING = "Worth knowing before it starts:";
