/**
 * Nightly AI Pipeline Batch Processor (Feature 45)
 *
 * Runs at midnight for each workspace that has nightlyPipelineEnabled=true.
 * Finds leads with score >= nightlyScoreThreshold that haven't had a pipeline
 * job in the last 7 days, and triggers the 5-stage research-to-email pipeline
 * for up to 50 leads per workspace per night.
 *
 * Feature 54: After each run, sends an owner notification summarising the results.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { aiPipelineJobs, leads, workspaceSettings } from "../drizzle/schema";
import { getDb } from "./db";
import { runPipelineForContact } from "./routers/aiPipeline";
import { notifyOwner } from "./_core/notification";
import { archivedWorkspaceIds } from "./_core/workspaceArchive";
import { checkDealAging } from "./routers/operations";
import { checkAndPromoteAbVariants } from "./routers/sequences";

const MAX_PER_WORKSPACE = 50;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The two checks every workspace gets each night, whoever has the AI pipeline
 * on. They ran at the end of that batch, after its early return, so with the
 * pipeline off everywhere no stuck-deal rule fired and no A/B winner was
 * marked (sweep 2026-12-12). Each is its own try: one failing leaves the other.
 */
async function runNightlyChecks(): Promise<void> {
  // Deals stuck in a stage: fire the deal_stuck workflow rules
  try {
    const agingResult = await checkDealAging();
    console.log(`[NightlyBatch] Deal aging check: ${agingResult.rulesChecked} rules, ${agingResult.dealsMatched} deals matched, ${agingResult.actionsTriggered} actions triggered`);
  } catch (agingErr) {
    console.warn("[NightlyBatch] Deal aging check failed:", agingErr);
  }

  // Feature Batch I: Auto-promote A/B test winners when threshold is met
  try {
    const abResult = await checkAndPromoteAbVariants();
    if (abResult.promoted > 0) {
      console.log(`[NightlyBatch] A/B auto-promotion: ${abResult.promoted} variant(s) promoted to winner`);
    }
  } catch (abErr) {
    console.warn("[NightlyBatch] A/B auto-promotion check failed:", abErr);
  }
}

export async function runNightlyBatch(): Promise<{
  workspacesProcessed: number;
  totalTriggered: number;
  totalSkipped: number;
}> {
  const db = await getDb();
  if (!db) return { workspacesProcessed: 0, totalTriggered: 0, totalSkipped: 0 };

  await runNightlyChecks();

  console.log("[NightlyBatch] Starting nightly AI pipeline batch...");

  // Get all workspaces with nightly pipeline enabled
  const enabledSettings = await db
    .select()
    .from(workspaceSettings)
    .where(eq(workspaceSettings.nightlyPipelineEnabled, true));

  if (enabledSettings.length === 0) {
    console.log("[NightlyBatch] No workspaces have nightly pipeline enabled.");
    return { workspacesProcessed: 0, totalTriggered: 0, totalSkipped: 0 };
  }

  let totalTriggered = 0;
  let totalSkipped = 0;
  let totalErrors = 0;
  const sevenDaysAgo = new Date(Date.now() - SEVEN_DAYS_MS);

  // Archived workspaces are frozen everywhere (2026-08-12); this batch was
  // the last cron still drafting mail in them (audit 2026-09-20).
  const archived = await archivedWorkspaceIds();

  for (const setting of enabledSettings) {
    if (archived.has(setting.workspaceId)) continue;
    const workspaceId = setting.workspaceId;
    const scoreThreshold = setting.nightlyScoreThreshold ?? 60;

    try {
      // Find leads above score threshold in this workspace
      const eligibleLeads = await db
        .select({ id: leads.id, email: leads.email, score: leads.score })
        .from(leads)
        .where(
          and(
            eq(leads.workspaceId, workspaceId),
            gte(leads.score, scoreThreshold),
            // Only leads with an email address
            sql`${leads.email} IS NOT NULL AND ${leads.email} != ''`,
          ),
        )
        .limit(MAX_PER_WORKSPACE * 3); // fetch more, filter by recent jobs below

      if (eligibleLeads.length === 0) {
        console.log(
          `[NightlyBatch] Workspace ${workspaceId}: no eligible leads above score ${scoreThreshold}`,
        );
        continue;
      }

      // Find leads that already have a recent pipeline job (within 7 days)
      const eligibleLeadIds = eligibleLeads.map((l) => l.id);
      const recentJobs = await db
        .select({ leadId: aiPipelineJobs.leadId })
        .from(aiPipelineJobs)
        .where(
          and(
            eq(aiPipelineJobs.workspaceId, workspaceId),
            sql`${aiPipelineJobs.leadId} IN (${sql.join(
              eligibleLeadIds.map((id) => sql`${id}`),
              sql`, `,
            )})`,
            gte(aiPipelineJobs.createdAt, sevenDaysAgo),
          ),
        );

      const recentLeadIds = new Set(
        recentJobs.map((j) => j.leadId).filter(Boolean) as number[],
      );

      // Filter out leads with recent jobs
      const toProcess = eligibleLeads
        .filter((l) => !recentLeadIds.has(l.id))
        .slice(0, MAX_PER_WORKSPACE);

      console.log(
        `[NightlyBatch] Workspace ${workspaceId}: ${toProcess.length} leads to process ` +
          `(${eligibleLeads.length - toProcess.length} skipped — recent job or over cap)`,
      );

      for (const lead of toProcess) {
        try {
          // Create a pipeline job record and trigger async (fire-and-forget per lead)
          const [jobRow] = await db
            .insert(aiPipelineJobs)
            .values({
              workspaceId,
              leadId: lead.id,
              status: "queued",
              triggeredByUserId: 0, // 0 = system-triggered
            })
            .$returningId();

          // Run pipeline asynchronously (don't await — nightly batch is fire-and-forget)
          runPipelineForContact(workspaceId, jobRow.id, null, lead.id, 0).catch(
            (e: unknown) =>
              console.error(`[NightlyBatch] Pipeline failed for lead ${lead.id}:`, e),
          );

          totalTriggered++;
        } catch (err) {
          console.error(`[NightlyBatch] Failed to queue lead ${lead.id}:`, err);
          totalSkipped++;
          totalErrors++;
        }
      }

      totalSkipped += eligibleLeads.length - toProcess.length;
    } catch (err) {
      console.error(`[NightlyBatch] Error processing workspace ${workspaceId}:`, err);
      totalErrors++;
    }
  }

  const summary = {
    workspacesProcessed: enabledSettings.length,
    totalTriggered,
    totalSkipped,
  };

  console.log(
    `[NightlyBatch] Done. Workspaces: ${summary.workspacesProcessed}, ` +
      `Triggered: ${totalTriggered}, Skipped: ${totalSkipped}, Errors: ${totalErrors}`,
  );

  // Feature 54: Notify the workspace owner with a batch summary
  try {
    const runDate = new Date().toLocaleDateString(undefined, {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    const notificationContent =
      `Nightly AI pipeline batch completed on ${runDate}.\n\n` +
      `• Workspaces processed: ${summary.workspacesProcessed}\n` +
      `• Leads queued for AI research: ${totalTriggered}\n` +
      `• Leads skipped (recent job or over cap): ${totalSkipped}\n` +
      (totalErrors > 0 ? `• Errors encountered: ${totalErrors}\n` : "") +
      `\nEach queued lead will receive a personalised email draft on the Emails page (/v2/emails?status=awaiting&source=ai_draft) for your review.`;

    await notifyOwner({
      title: `Nightly Batch: ${totalTriggered} lead${totalTriggered !== 1 ? "s" : ""} queued`,
      content: notificationContent,
    });
  } catch (notifyErr) {
    // Notification failure should not affect the batch result
    console.warn("[NightlyBatch] Owner notification failed:", notifyErr);
  }

  return summary;
}
