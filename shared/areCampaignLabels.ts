/**
 * How a Revenue Engine campaign's status and autonomy are named, one map for
 * every screen (audit 2026-10-20, A76). The hub printed "batch approval", the
 * list "batch_approval", the page "batch approval" and the wizard "Batch
 * Approval"; review_release, which runs as Batch approval, printed as itself.
 */

export const ARE_CAMPAIGN_STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  active: "Active",
  paused: "Paused",
  completed: "Completed",
};

export const ARE_AUTONOMY_LABEL: Record<string, string> = {
  full: "Fully autonomous",
  batch_approval: "Batch approval",
  // Removed 2026-09-02; the engine runs any row still carrying it as Batch approval.
  review_release: "Batch approval",
};

export const areStatusLabel = (s: string | null | undefined): string => ARE_CAMPAIGN_STATUS_LABEL[s ?? ""] ?? String(s ?? "");
export const areAutonomyLabel = (m: string | null | undefined): string => ARE_AUTONOMY_LABEL[m ?? ""] ?? String(m ?? "");

/**
 * Whether a campaign shows under COMPLETED (2026-12-10). Nothing ever set a
 * campaign's status to "completed", so the Campaigns page's Completed filter
 * listed nothing, ever. A campaign is complete when every prospect in it has
 * finished and no step is waiting: the moment the engine already records in
 * `sequencesEndedNoticeAt` and tells the owner about
 * (server/services/are/campaignFinished.ts). The engine clears that stamp
 * when new people join, so a campaign leaves Completed by itself when it
 * starts working again. Its status is not changed: discovery may still be
 * looking for more people, and archiving stays a person's choice. A campaign
 * whose status was set to "completed" by hand counts too; a draft never does.
 * The list's SQL filter (are.campaigns.list / count) asks the same question.
 */
export function areCampaignIsCompleted(c: { status?: string | null; sequencesEndedNoticeAt?: Date | string | null }): boolean {
  if (c.status === "completed") return true;
  return c.status !== "draft" && c.sequencesEndedNoticeAt != null;
}

/** What Completed means, for the badge's tooltip. */
export const ARE_COMPLETED_HINT = "Every prospect in it has finished and no step is waiting. If new people join it, it leaves Completed by itself.";
