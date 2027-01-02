import "dotenv/config";
// Polyfill globalThis.crypto for Node.js 18 (required by jose JWT library)
import { webcrypto } from "crypto";
if (!globalThis.crypto) (globalThis as unknown as Record<string, unknown>).crypto = webcrypto;

// ---------------------------------------------------------------------------
// Process-level safety net.
//
// Node terminates the process by default on an unhandled promise rejection or
// an uncaught exception. A single stray promise anywhere in the codebase that
// isn't `.catch()`-guarded (a background job, a webhook handler, an SDK
// callback) would therefore take the WHOLE instance down — which is what
// caused the hard crash that needed a manual restart. These handlers log the
// failure with full detail and keep the server alive: the right tradeoff for a
// long-running multi-tenant service where one tenant's stray rejection must
// not knock everyone offline. Logged errors here are real bugs to chase down,
// not noise to ignore — each one points at a missing `.catch()`.
// ---------------------------------------------------------------------------
process.on("unhandledRejection", (reason: unknown) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  console.error(
    `[FATAL-GUARD] Unhandled promise rejection (kept alive): ${err.message}`,
    err.stack ?? err,
  );
});
process.on("uncaughtException", (err: Error, origin: string) => {
  console.error(
    `[FATAL-GUARD] Uncaught exception (kept alive, origin=${origin}): ${err?.message ?? err}`,
    err?.stack ?? err,
  );
});

import express from "express";
import { createServer } from "http";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerClientErrorRoute } from "../clientErrors";
import { registerStorageProxy } from "./storageProxy";
import { registerMediaRoutes } from "./mediaRoutes";
import { registerScimRoutes } from "../scimHttp";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { failedCall } from "../failedCalls";
import { serveStatic, setupVite } from "./vite";
import { runDailyVerificationMaintenance, advanceRunningVerificationJobs } from "../routers/emailVerification";
import { processEnrollments, resumeDueEnrollments } from "../sequenceEngine";
import { autoSendForAllWorkspaces } from "../routers/sequences";
import { runNightlyBatch } from "../nightlyBatch";
import { runAreEngine } from "../areEngine";
import { runTaskAutopilotAllWorkspaces } from "../services/taskAutopilot";
import { runCampaignRoutingAllWorkspaces } from "../services/campaignRouter";
import { runCampaignProposalsAllWorkspaces } from "../services/campaignProposals";
import { expireUnpickedProposals, runMeetingAutopilotAllWorkspaces } from "../services/meetingScheduler";
import { sendDueMeetingReminders } from "../services/meetingReminders";
import { syncInviteResponses } from "../services/meetingResponses";
import { settleEmailedAnswers } from "../services/inviteAnswers";
import { runConversationAutopilotAllWorkspaces } from "../services/replyClassifier";
import { runDealAutopilotAllWorkspaces } from "../services/dealAutopilot";
import { runFollowUpAutopilotAllWorkspaces } from "../services/followUpAutopilot";
import { runAgreementRemindersAllWorkspaces } from "../services/agreements";
import { runMondayBriefsAllWorkspaces } from "../services/mondayBrief";
import { deliverEmailDraft } from "../routers/sequences";
import { runSocialAutopilotAllWorkspaces } from "../services/socialAutopilot";
import { runProposalExpiryReminders } from "../services/proposalExpiryReminder";
import { runPipelineAlertsCron } from "../routers/pipelineAlerts";
import { runSegmentEnrollmentForAllWorkspaces } from "../routers/segmentRules"; // eslint-disable-line
import { runWarmupEngine } from "../services/warmupEngine";
import { keepAllInStep } from "../services/lentMailboxes";
import { keepAllAgentsInStep } from "../services/lentVoiceAgents";
import { keepAllSettingsInStep } from "../services/sharedSettings";
import { runReportScheduler } from "../services/reportScheduler";
import { runDashboardReportSchedules } from "../services/dashboardReportScheduler";
import { registerEmailTrackingRoutes } from "../emailTracking";
import { callOwnScheduledRoute } from "../scheduledTaskAuth";
import { registerMcpRoutes } from "../mcp/server";
import { startInboundReplyPoller } from "../inboundReplyPoller";
import { expireInvitations, sendExpiryWarningEmails } from "../inviteExpiry";
import { registerUnipileWebhookRoutes } from "../unipileWebhook";
import { registerVoiceWebhookRoutes } from "../voiceWebhook";
import { attachPlivoStream, registerPlivoWebhookRoutes } from "../plivoWebhook";
import { registerWebsiteTrackingRoutes } from "../websiteTracking";
import { registerChatWidgetRoutes } from "../chatWidget";
import { runChatFollowUps } from "../services/chatFollowUp";
import { runOneNoteSyncSweep } from "../services/onenoteSync";
import { runGraphCalendarSweep } from "../services/graphCalendarSync";
import { backfillMicrosoftBridges } from "../services/microsoftBridge";
import { registerGraphOAuthRoutes } from "../graphOAuth";
import { registerUnsubscribeRoute } from "../unsubscribe";
import { registerPasswordAuthRoutes } from "../passwordAuth";
import { registerMembershipRoutes } from "../membershipApi";
import { registerPublicRateLimits } from "../publicRateLimit";
import { registerHealthRoute } from "../health";
import { guardOverlap } from "./cronGuard";
import { reportSecretHealth } from "./secretHealth";
import { registerLLMStreamRoutes } from "../llmStreamRoute";
import { registerProposalsStreamRoutes } from "../proposalsStreamRoute";
import { registerEmailBuilderStreamRoutes } from "../emailBuilderStreamRoute";
import { registerAccountBriefsStreamRoutes } from "../accountBriefsStreamRoute";
import { registerMailboxStreamRoutes } from "../mailboxStreamRoute";
import { registerWorkspaceExportRoute } from "../workspaceExportRoute";
import { seedToursForAllWorkspaces } from "../seedTours";
import { seedHelpForAllWorkspaces } from "../seedHelpContent";
import { runRawMigrations } from "./rawMigrations";
import { configureTrustProxy } from "./clientIp";
import { crossSiteCookieWriteGuard, trpcCsrfGuard } from "./csrf";
import { securityHeaders } from "./securityHeaders";
import { publicBodyLimit } from "./publicBodyLimit";
import { compressAnswers } from "./compressAnswers";

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

async function startServer() {
  const app = express();
  // Before anything reads req.ip — every rate limiter keys on it (clientIp.ts).
  configureTrustProxy(app);
  // No "X-Powered-By: Express", and the framing/HSTS/nosniff/referrer headers
  // on every response, ahead of every route (securityHeaders.ts).
  app.disable("x-powered-by");
  app.use(securityHeaders);
  const server = createServer(app);
  // The public routes are read first, under a small limit (G41); the 50 MB
  // parsers below then skip them.
  app.use(publicBodyLimit);
  // Configure body parser with larger size limit for file uploads.
  // `verify` stashes the raw bytes so webhook signature checks (xAI voice)
  // can HMAC the exact payload — JSON.stringify(req.body) is not byte-stable.
  app.use(express.json({ limit: "50mb", verify: (req, _res, buf) => { (req as unknown as { rawBody?: Buffer }).rawBody = buf; } }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  // Rate limits go on BEFORE the routes they cover — Express runs middleware in
  // registration order, so a limiter mounted after `app.post("/api/scheduled/…")`
  // would never run. This sat below registerEmailTrackingRoutes while it only
  // covered /api/trpc (mounted later still); it does not any more.
  // Before serveStatic's SPA catch-all, or /api/health would return index.html
  // — a 200 with the wrong body, which is the failure this endpoint exists to
  // rule out. Unaffected by registerPublicRateLimits (it covers only
  // /api/scheduled, /api/voice and /api/trpc).
  registerHealthRoute(app);
  // Ahead of every route that reads the session cookie: a write carrying it
  // must come from this app's own pages (csrf.ts, audit 2026-10-20 C3).
  app.use(crossSiteCookieWriteGuard);
  registerPublicRateLimits(app);
  registerStorageProxy(app);
  registerMediaRoutes(app);
  registerOAuthRoutes(app);
  // The browser's errors, scrubbed and rate-limited (audit F49).
  registerClientErrorRoute(app);
  registerScimRoutes(app);
  registerEmailTrackingRoutes(app);
  // The Claude connector (MissionForge review, step 6): read-only MCP, bearer token.
  registerMcpRoutes(app);
  // SendGrid Inbound Parse webhook — replies to SendGrid-sent campaign mail
  // collect in Velocity instead of a human inbox (owner ask 2026-08-13).
  const { registerSendGridInboundRoute } = await import("../sendgridInbound");
  registerSendGridInboundRoute(app);
  registerWebsiteTrackingRoutes(app);
  registerChatWidgetRoutes(app);
  registerUnipileWebhookRoutes(app);
  registerVoiceWebhookRoutes(app);
  // Plivo: AI calls placed and answered through Velocity (owner 2026-10-04).
  registerPlivoWebhookRoutes(app);
  attachPlivoStream(server);
  registerUnsubscribeRoute(app);
  registerPasswordAuthRoutes(app);
  // Sign-up from the membership site: signed, server to server (owner 2026-11-26).
  registerMembershipRoutes(app);
  registerGraphOAuthRoutes(app);
  registerLLMStreamRoutes(app);
  registerProposalsStreamRoutes(app);
  registerEmailBuilderStreamRoutes(app);
  registerAccountBriefsStreamRoutes(app);
  registerMailboxStreamRoutes(app);
  registerWorkspaceExportRoute(app);
  reportSecretHealth();
  // tRPC API. JSON-only writes first: tRPC itself also parses form posts,
  // which a hostile page can send without a preflight (csrf.ts).
  app.use("/api/trpc", trpcCsrfGuard);
  app.use(
    "/api/trpc",
    compressAnswers,
    createExpressMiddleware({
      router: appRouter,
      createContext,
      onError: failedCall,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const preferredPort = parseInt(process.env.PORT || "3000");
  const port = await findAvailablePort(preferredPort);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });

  // Run any unapplied raw SQL migrations in the background after startup.
  // Fire-and-forget: never blocks server startup or healthcheck.
  // 5s delay to let the DB connection pool settle first.
  setTimeout(() => {
    runRawMigrations().catch((e) =>
      console.error("[RawMigrations] unhandled error:", e)
    );
  }, 5_000);
  // Mark companies earlier Downstream imports brought in as sourced by
  // Research (2026-10-16). Idempotent; after the migrations (0208 adds the
  // column), so 90s rather than alongside them.
  setTimeout(() => {
    import("../services/research/accountSource").then((m) => m.markAllDownstreamAccounts()).catch((e) =>
      console.error("[ResearchSource] startup marking failed:", e)
    );
  }, 90_000);
  // Emails that say "I no longer work there" and came before they were read for
  // it (2027-01-02). Idempotent; after the migrations (0498 adds the column).
  setTimeout(() => {
    import("../services/leaverNotices").then((m) => m.markAllLeaverNotices()).catch((e) =>
      console.error("[LeaverNotices] startup marking failed:", e)
    );
  }, 100_000);
  // The counts of campaigns the engine isn't running (2027-01-02): after the
  // marking above, then every hour. The engine recounts the active ones itself.
  const recountResting = guardOverlap("RestingCampaignCounts", () =>
    import("../services/are/campaignCounters").then((m) => m.recountRestingCampaigns()));
  setTimeout(recountResting, 130_000);
  setInterval(recountResting, 60 * 60 * 1000);
  // The web pages in the knowledge bases, each once a week (2027-01-02): a few
  // an hour, one after the other. It reads the web and writes what it found.
  const rereadPages = guardOverlap("KnowledgePages", () =>
    import("../services/knowledgeSite").then((m) => m.rereadStalePages()));
  setTimeout(rereadPages, 420_000);
  setInterval(rereadPages, 60 * 60 * 1000);
  // Seed demo guided tours for all workspaces on startup (idempotent)
  setTimeout(() => {
    seedToursForAllWorkspaces().catch((e) =>
      console.error("[SeedTours] startup seed failed:", e)
    );
  }, 15_000); // 15s delay to let DB settle
  // Seed SDR Help Center content (categories/articles/tours) for all workspaces.
  // 20s delay so it runs AFTER seedTours — it retires the legacy tours the 10 SDR
  // tours supersede, then seeds the canonical set. Idempotent.
  setTimeout(() => {
    seedHelpForAllWorkspaces().catch((e) =>
      console.error("[SeedHelp] startup seed failed:", e)
    );
  }, 20_000);

  // Daily email verification maintenance: snapshot + auto re-verify
  // Run once on startup (catches up if server was down), then every 24h
  const runMaintenance = () => {
    runDailyVerificationMaintenance().catch((e) =>
      console.error("[VerifyMaintenance] daily run failed:", e),
    );
  };
  setTimeout(runMaintenance, 30_000); // delay 30s to let DB settle
  setInterval(runMaintenance, 24 * 60 * 60 * 1000);

  // Advance in-flight Reoon bulk verification jobs server-side every 2 min
  // so results land even if the SDR closed the tab after kicking off a
  // big (e.g. 10k) bulk verify.
  const runVerifyJobs = () => {
    advanceRunningVerificationJobs().catch((e) =>
      console.error("[VerifyJobs] advance run failed:", e),
    );
  };
  setTimeout(runVerifyJobs, 45_000);
  setInterval(runVerifyJobs, 2 * 60 * 1000);

  // Sequence execution engine: process active enrollments every 5 minutes
  // Guarded like ARE: this tick sends, and an overrun would let two passes
  // dispatch the same drafts and spend the same per-mailbox daily allowance.
  const runSequenceEngine = guardOverlap("SequenceEngine", () =>
    // OOO snooze sweep first (migration 0181), inside this same guard rather
    // than on a timer of its own: a second setInterval on `enrollments` is a
    // second overlap surface, and running it here means a row that just woke
    // gets its next step on this tick instead of five minutes later.
    resumeDueEnrollments()
      .catch((e) => console.error("[SequenceEngine] OOO resume sweep failed:", e))
      .then(() => processEnrollments())
      .catch((e) => console.error("[SequenceEngine] cron run failed:", e))
      .then(() =>
        // Right after each enrollment tick, fire the auto-send pass so any
        // drafts the engine just created can dispatch without waiting for
        // a human if the workspace has aiAutoSendEnabled + threshold met.
        autoSendForAllWorkspaces().then((res) => {
          if (res.dispatched > 0 || res.failed > 0 || res.skippedNullScore > 0) {
            // skippedNullScore is surfaced explicitly because "auto-send
            // doesn't fire" is a common gotcha — usually the recipient
            // contacts haven't had relStrengthScore computed yet.
            console.log(
              `[autoSend] tick complete — dispatched=${res.dispatched} skipped=${res.skipped} (nullScore=${res.skippedNullScore}, lowScore=${res.skippedLowScore}) failed=${res.failed} (${res.workspacesProcessed} workspace${res.workspacesProcessed === 1 ? "" : "s"})`,
            );
          }
        }),
      )
      .catch((e) => console.error("[autoSend] cron run failed:", e)),
  );
  setTimeout(runSequenceEngine, 60_000); // first run after 60s
  setInterval(runSequenceEngine, 5 * 60 * 1000); // every 5 minutes

  // Hourly segment → sequence auto-enroll: evaluate all enabled rules
  const runSegmentEnrollment = () => {
    runSegmentEnrollmentForAllWorkspaces().catch((e: unknown) =>
      console.error("[SegmentEnroll] hourly run failed:", e)
    );
  };
  setTimeout(runSegmentEnrollment, 90_000); // first run after 90s
  setInterval(runSegmentEnrollment, 60 * 60 * 1000); // every hour

  // Mailbox warmup engine: ramped peer-to-peer sends for accounts with the
  // warmup toggle on (see services/warmupEngine.ts for the honest scope).
  // Guarded like every other interval engine. It was the ONE that sends real
  // SMTP mail on a timer without overlap protection: a tick does up to 4
  // serial sends per account, and a slow or hanging SMTP host pushes it past
  // the 30-minute interval. Two overlapping ticks each read the same
  // warmupSentToday and each send up to the same remaining budget, which spends
  // a ramp designed to protect sender reputation twice.
  const runWarmup = guardOverlap("Warmup", async () => {
    // First, so a mailbox another workspace lends is as its owner left it.
    await keepAllInStep().catch((e) => console.error("[lentMailboxes] could not bring mailboxes in line:", (e as Error).message));
    await keepAllAgentsInStep().catch((e) => console.error("[lentVoiceAgents] could not bring voice agents in line:", (e as Error).message));
    await keepAllSettingsInStep().catch((e) => console.error("[sharedSettings] could not bring settings in line:", (e as Error).message));
    await runWarmupEngine();
  });
  setTimeout(runWarmup, 120_000); // first tick 2 min after boot
  setInterval(runWarmup, 30 * 60 * 1000); // every 30 minutes

  // OneNote two-way sync (migration 0149) — per-member notebooks. No-ops
  // instantly while no graph_connections rows exist, so workspaces without
  // Microsoft 365 pay nothing for this tick.
  const runOneNote = guardOverlap("OneNoteSync", () => runOneNoteSyncSweep());
  setTimeout(runOneNote, 180_000); // first tick 3 min after boot
  setInterval(runOneNote, 30 * 60 * 1000); // every 30 minutes

  // Outlook calendar → calendar_events mirror, same cadence, same no-op
  // cost while no Microsoft connections exist.
  const runGraphCal = guardOverlap("GraphCalendarSync", () => runGraphCalendarSweep());
  setTimeout(runGraphCal, 240_000); // first tick 4 min after boot
  setInterval(runGraphCal, 30 * 60 * 1000);

  // One-shot heal: bridge every Microsoft Unipile account into
  // /mailbox + /calendar. The webhook only bridges at CONNECT time, so
  // accounts connected before the bridge code shipped had none — the owner
  // saw an empty Mailbox while Connected Accounts said "connected".
  setTimeout(() => {
    backfillMicrosoftBridges().catch((e) => console.error("[microsoftBridge] backfill failed:", e));
  }, 90_000);

  // One-shot heal: LinkedIn text written on the sequence canvas before the
  // field-name fix never reached the stored steps (audit 2026-10-20, O7).
  setTimeout(() => {
    import("../routers/sequences")
      .then((m) => m.healCanvasLinkedInText())
      .catch((e) => console.error("[sequences] LinkedIn text heal failed:", e));
  }, 100_000);

  // Migration 0211 added when each deal entered its stage and was won or lost;
  // deals from before it get those dates once, from their stage history
  // (audit 2026-10-20, Phase 2). Idempotent — only rows still without them.
  setTimeout(() => {
    import("../services/dealDates")
      .then((m) => m.backfillDealDates())
      .catch((e) => console.error("[dealDates] backfill failed:", e));
  }, 45_000);

  // Migration 0404 folded quotes into proposals (audit 2026-10-20, F34): each
  // quote made before it is attached once to its deal's newest proposal, or a
  // new draft one. Idempotent — only quotes not attached yet.
  setTimeout(() => {
    import("../services/quoteFold")
      .then(async (m) => {
        const { getDb } = await import("../db");
        const db = await getDb();
        if (!db) return;
        const r = await m.foldQuotesIntoProposals(db);
        if (r.attached > 0 || r.skipped > 0) console.log(`[quoteFold] attached=${r.attached} draftsCreated=${r.draftsCreated} skipped=${r.skipped}`);
      })
      .catch((e) => console.error("[quoteFold] fold failed:", e));
  }, 65_000);

  // Campaign prospects' identity keys, stored for the indexed duplicate check
  // (audit 2026-10-20, A34): rows not keyed yet are keyed once per boot, a
  // batch at a time. Idempotent; every lookup also keys what it reads.
  setTimeout(() => {
    import("../services/are/queueIdentity")
      .then((m) => m.backfillQueueIdentity())
      .then((r) => { if (r.keyed > 0) console.log(`[queueIdentity] keyed=${r.keyed}`); })
      .catch((e) => console.error("[queueIdentity] backfill failed:", e));
  }, 60_000);

  // Delivery-failure notices filed as replies before 24 Dec 2026 are filed as
  // bounces (services/bounceCorrection.ts). Idempotent: a corrected row is no
  // longer among the replies it looks at.
  setTimeout(() => {
    import("../services/bounceCorrection")
      .then((m) => m.correctBouncesFiledAsReplies())
      .then((r) => { if (r.looked > 0) console.log(`[bounceCorrection] looked=${r.looked} corrected=${r.corrected} suppressions=${r.suppressions} signals=${r.signals} prospects=${r.prospects}`); })
      .catch((e) => console.error("[bounceCorrection] failed:", e));
  }, 70_000);

  // People lists' old contact-type members resolve to People once per boot
  // (audit 2026-10-20, A55). Idempotent: only rows still typed 'contact';
  // the ones that can't resolve are kept and logged.
  setTimeout(() => {
    import("../services/listContactMembers")
      .then(async (m) => {
        const { archivedWorkspaceIds } = await import("./workspaceArchive");
        const r = await m.resolveContactListMembers({ skipWorkspaces: await archivedWorkspaceIds() });
        if (r.scanned > 0) console.log(`[listContactMembers] scanned=${r.scanned} converted=${r.converted} duplicates=${r.duplicates} unresolved=${r.unresolved.length}`);
      })
      .catch((e) => console.error("[listContactMembers] backfill failed:", e));
  }, 55_000);

  // Mailbox passwords and OAuth tokens saved before they were encrypted are
  // encrypted once (audit 2026-10-20, C4). Idempotent: plaintext only.
  setTimeout(() => {
    import("../services/secretBackfill")
      .then((m) => m.encryptLegacyMailboxSecrets())
      .catch((e) => console.error("[secretBackfill] failed:", e));
  }, 50_000);

  // Scheduled report emails (daily/weekly/monthly via the system sender).
  const runReports = () => {
    runReportScheduler().catch((e: unknown) => console.error("[ReportScheduler] tick failed:", e));
  };
  setTimeout(runReports, 150_000);
  setInterval(runReports, 60 * 60 * 1000); // hourly

  // Dashboard report schedules (report_schedules) — same hourly clock. The
  // table promised daily/weekly/monthly and had no cron at all; "Send now"
  // was the only sender (audit 2026-09-20).
  const runDashReports = guardOverlap("DashboardReports", () => runDashboardReportSchedules());
  setTimeout(runDashReports, 200_000);
  setInterval(runDashReports, 60 * 60 * 1000); // hourly

  /**
   * The two ex-Manus scheduled jobs. They were built as secret-gated HTTP
   * endpoints for an external scheduler that no longer calls them, so the
   * proposal follow-up sweep and the weekly rejection digest simply never
   * ran (audit 2026-09-20). Invoked through our OWN endpoint so the secret
   * gate and rate limiting stay the single entry point. The call carries the
   * secret this process accepts (its own random one unless the host sets
   * SCHEDULED_TASK_SECRET), so an outside caller is refused either way.
   */
  const callScheduledRoute = async (route: string) => {
    const res = await callOwnScheduledRoute(port, route);
    if (!res.ok) console.error(`[Scheduled:${route}] HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  };
  // Proposal follow-up sweep is self-deduping (it checks for a live task per
  // proposal), so a restart re-running it early is harmless.
  const runProposalFollowup = guardOverlap("ProposalFollowup", () => callScheduledRoute("proposal-followup"));
  setTimeout(runProposalFollowup, 10 * 60 * 1000); // 10 min after boot
  setInterval(runProposalFollowup, 24 * 60 * 60 * 1000); // daily
  // A client's expiry reminder waits for the workspace's send window, so it
  // asks every hour; it sends one per proposal per day.
  const runExpiryReminders = guardOverlap("ProposalExpiryReminder", runProposalExpiryReminders);
  setTimeout(runExpiryReminders, 11 * 60 * 1000);
  setInterval(runExpiryReminders, 60 * 60 * 1000); // hourly
  // The digest endpoint has NO dedupe of its own — repeat calls repeat the
  // whole digest — and this app redeploys often. So: hourly tick, act only
  // inside one UTC hour on Mondays, which caps a restart-duplicate at the
  // rare deploy landing inside that same hour.
  const runRejectionDigest = guardOverlap("RejectionDigest", async () => {
    const now = new Date();
    if (now.getUTCDay() !== 1 || now.getUTCHours() !== 9) return;
    await callScheduledRoute("rejection-digest");
  });
  setTimeout(runRejectionDigest, 12 * 60 * 1000);
  setInterval(runRejectionDigest, 60 * 60 * 1000); // hourly tick, Monday 09 UTC act


  // ARE engine: drive every active Autonomous Revenue Engine campaign through
  // enrich → screen → sequence → enroll → dispatch → counters, every 10 min.
  // NOTE: runAreEngine ALREADY self-guards — it keeps its own `engineRunning`
  // flag and returns early with "previous tick still running". This wrapper is
  // therefore belt-and-braces for ARE, kept only so every scheduled sender is
  // guarded by the same visible mechanism rather than each relying on a private
  // flag a future refactor could drop. The engines that genuinely had NO guard
  // are the sequence engine and chat follow-up, below.
  const runAre = guardOverlap("AreEngine", () => runAreEngine());
  setTimeout(runAre, 30_000); // first run 30s after boot (so a freshly-launched campaign sees activity fast)
  setInterval(runAre, 3 * 60 * 1000); // every 3 minutes — feels continuous to the user while still giving each tick room to finish

  // Pipeline-health alerts: scan every workspace's open opportunities for
  // staleness, low-prob deals closing soon, and no-champion deals. Runs on
  // its own 15-min loop — alerts are user-actionable, no benefit to the
  // tighter cadence the ARE engine needs.
  const runAlerts = () => {
    runPipelineAlertsCron().catch((e) =>
      console.error("[PipelineAlertsCron] run failed:", e)
    );
  };
  setTimeout(runAlerts, 2 * 60 * 1000); // first run 2 minutes after boot
  setInterval(runAlerts, 15 * 60 * 1000); // every 15 minutes

  // task_overdue workflow trigger. The rule builder has always offered "When a
  // task becomes overdue" but nothing dispatched it, so those rules sat at
  // fireCount 0 forever. Scans a [now - interval, now) window so each task
  // fires exactly once, on the tick that contains its due date.
  const TASK_OVERDUE_INTERVAL_MS = 15 * 60 * 1000;
  const runTaskOverdue = () => {
    import("../services/workflowEngine")
      .then((m) => m.runTaskOverdueCron(TASK_OVERDUE_INTERVAL_MS))
      .catch((e) => console.error("[TaskOverdueCron] run failed:", e));
  };
  setTimeout(runTaskOverdue, 4 * 60 * 1000); // stagger: 4 minutes after boot
  setInterval(runTaskOverdue, TASK_OVERDUE_INTERVAL_MS);

  // Task Autopilot: for every workspace with taskAutopilotMode != 'off', ask the
  // AI for the next-best-action per promising prospect and create tasks (drafts
  // in "approval" mode, live in "auto" mode). Respects the per-workspace daily
  // cap. Runs every 30 min — task cadence is human-scale, no need to go tighter.
  const runAutopilot = () => {
    runTaskAutopilotAllWorkspaces().catch((e) =>
      console.error("[TaskAutopilot] cron run failed:", e)
    );
  };
  setTimeout(runAutopilot, 3 * 60 * 1000); // first run 3 minutes after boot
  setInterval(runAutopilot, 30 * 60 * 1000); // every 30 minutes

  // Campaign routing (phase 3): route people who are in nothing yet to their
  // best-fit campaign — suggest in approval mode, enroll in auto — under the
  // per-workspace daily cap. Human-scale cadence; 30 min is plenty.
  const runRouting = () => {
    runCampaignRoutingAllWorkspaces().catch((e) =>
      console.error("[CampaignRouting] cron run failed:", e)
    );
  };
  setTimeout(runRouting, 6 * 60 * 1000); // first run 6 minutes after boot
  setInterval(runRouting, 30 * 60 * 1000); // every 30 minutes

  // Campaign proposals (2026-09-04), under the SAME dial: propose NEW
  // campaigns for the people no active campaign fits — pending in approval,
  // created (active, batch approval) in auto. Hourly: it reads all of People.
  const runProposals = guardOverlap("CampaignProposals", () =>
    runCampaignProposalsAllWorkspaces().catch((e) =>
      console.error("[CampaignProposals] cron run failed:", e)
    ),
  );
  setTimeout(runProposals, 9 * 60 * 1000); // first run 9 minutes after boot
  setInterval(runProposals, 60 * 60 * 1000); // every hour

  // Chat abandonment follow-up (0137): a visitor who gave an email and left
  // without booking is the most recoverable thing the chat produces. Only acts
  // for agents whose OWN followUpMode is approval/auto (default off), and every
  // run logs a per-reason breakdown — a bare count of an engine that spends
  // sends is a rumour.
  const runChatFollowUp = guardOverlap("ChatFollowUp", () =>
    runChatFollowUps()
      .then((r) => {
        if (r.agentsConsidered > 0) {
          console.log(
            `[ChatFollowUp] sent=${r.sent} queued=${r.queuedForApproval} suppressed=${r.suppressed} ` +
            `failed=${r.failed} expired=${r.expired} skipped=${JSON.stringify(r.skipped)}` +
            (r.notes.length ? ` notes=${r.notes.join("; ")}` : ""),
          );
        }
      })
  );
  setTimeout(runChatFollowUp, 5 * 60 * 1000); // first run 5 minutes after boot
  setInterval(runChatFollowUp, 15 * 60 * 1000); // every 15 minutes — the delay window is per-agent

  // Meeting Autopilot: for every workspace with meetingAutopilotMode != 'off',
  // propose meetings (AI-drafted times + invite) for the best-fit prospects that
  // don't have one yet; in 'auto' mode it also sends the calendar invite when a
  // calendar is connected. Respects the per-workspace daily cap. Every 45 min.
  const runMeetingAutopilot = () => {
    runMeetingAutopilotAllWorkspaces().catch((e) =>
      console.error("[MeetingAutopilot] cron run failed:", e)
    );
  };
  setTimeout(runMeetingAutopilot, 4 * 60 * 1000); // first run 4 minutes after boot
  setInterval(runMeetingAutopilot, 45 * 60 * 1000); // every 45 minutes

  // Meeting reminders: email each upcoming booked meeting's attendee a single
  // reminder in the 1–24h-before window (join + reschedule link) to cut no-shows
  // so booked meetings actually happen. Hourly is plenty for a daily-lead window.
  const runMeetingReminders = () => {
    sendDueMeetingReminders().catch((e) =>
      console.error("[MeetingReminders] cron run failed:", e)
    );
  };
  setTimeout(runMeetingReminders, 5 * 60 * 1000); // first run 5 minutes after boot
  setInterval(runMeetingReminders, 60 * 60 * 1000); // hourly

  // Invite answers: an offered meeting is `invited` until the attendee
  // accepts on the owner's calendar; this reads each answer back (accepted →
  // booked + the ARE signal, declined → cancelled). Every 15 minutes.
  const runInviteResponses = () => {
    syncInviteResponses().catch((e) =>
      console.error("[MeetingResponses] cron run failed:", e)
    );
    // And the answers a calendar never reports, from the emails they came in.
    settleEmailedAnswers().catch((e) =>
      console.error("[InviteAnswers] cron run failed:", e)
    );
    // Emailed proposals whose times all passed without a pick (2026-10-06).
    expireUnpickedProposals().catch((e) =>
      console.error("[MeetingScheduler] expiring unpicked proposals failed:", e)
    );
  };
  setTimeout(runInviteResponses, 3 * 60 * 1000); // first run 3 minutes after boot
  setInterval(runInviteResponses, 15 * 60 * 1000); // every 15 minutes

  // What each connected mailbox has sent, from Outlook or a phone too, so that
  // "Waiting on you" and "Going quiet" know who was answered (2026-12-31).
  const runSentMail = guardOverlap("SentMail", () =>
    import("../services/sentFromMailbox")
      .then((m) => m.syncSentMail())
      .then((r) => {
        if (r.added || r.failed) console.log(`[SentMail] mailboxes=${r.mailboxes} added=${r.added} failed=${r.failed}`);
      }),
  );
  setTimeout(runSentMail, 100 * 1000);
  setInterval(runSentMail, 10 * 60 * 1000); // every 10 minutes

  // Voice agent calls whose bridge was lost (a restart mid-call) keep running,
  // and billing, inside xAI until hung up. This finds them past the per-call
  // cap, hangs them up, and closes the row (security audit 2026-10-04).
  const runStaleVoiceSweep = () => {
    import("../services/voiceGuards")
      .then((m) => m.sweepStaleVoiceCalls())
      .catch((e) => console.error("[VoiceGuards] stale-call sweep failed:", e));
  };
  setTimeout(runStaleVoiceSweep, 2 * 60 * 1000); // first run 2 minutes after boot
  setInterval(runStaleVoiceSweep, 5 * 60 * 1000); // every 5 minutes

  // A finished call whose summary was cut off by a restart, or failed once
  // (owner ask 2026-12-29): read it again, at most three times in all.
  const runCallInsights = () => {
    import("../services/callInsights")
      .then((m) => m.sweepCallInsights())
      .catch((e) => console.error("[CallInsights] sweep failed:", e));
  };
  setTimeout(runCallInsights, 4 * 60 * 1000); // first run 4 minutes after boot
  setInterval(runCallInsights, 5 * 60 * 1000); // every 5 minutes

  // AI call dialer (owner ask 2026-10-04): places APPROVED calls only, in
  // each person's calling hours, never while outbound is paused.
  const runAiCalls = () => {
    import("../services/aiCallDialer")
      .then((m) => m.runAiCallDialer())
      .catch((e) => console.error("[AiCallDialer] run failed:", e));
  };
  setTimeout(runAiCalls, 90 * 1000); // first run 90 seconds after boot
  setInterval(runAiCalls, 60 * 1000); // every minute

  // Conversation Autopilot: classify inbound replies (email_replies) with the
  // 8-class taxonomy; in 'auto' mode also apply the per-class action (a positive
  // reply spawns a meeting proposal). Every 5 min so hot replies are handled fast.
  const runConversationAutopilot = () => {
    runConversationAutopilotAllWorkspaces().catch((e) =>
      console.error("[ConversationAutopilot] cron run failed:", e)
    );
  };
  setTimeout(runConversationAutopilot, 5 * 60 * 1000); // first run 5 minutes after boot
  setInterval(runConversationAutopilot, 5 * 60 * 1000); // every 5 minutes

  // Deal Autopilot: AI-analyze open opportunities (next step + win prob) and, in
  // 'auto' mode, create follow-up tasks so deals keep advancing. Every 60 min.
  const runDealAutopilot = () => {
    runDealAutopilotAllWorkspaces().catch((e) =>
      console.error("[DealAutopilot] cron run failed:", e)
    );
  };
  setTimeout(runDealAutopilot, 6 * 60 * 1000); // first run 6 minutes after boot
  setInterval(runDealAutopilot, 60 * 60 * 1000); // every 60 minutes

  // Follow-up Autopilot (MissionForge review E3): a draft after a meeting, a
  // proposal left unanswered, or a deal going quiet, each written once.
  // Approval leaves every draft for review; Auto sends it from the owner's
  // own mailbox through deliverEmailDraft's checks. Every 60 min.
  const runFollowUpAutopilot = () => {
    runFollowUpAutopilotAllWorkspaces((p) =>
      deliverEmailDraft({ ...p, claimFrom: ["pending_review"], ownMailboxOnly: true }),
    ).catch((e) => console.error("[FollowUpAutopilot] cron run failed:", e));
  };
  setTimeout(runFollowUpAutopilot, 7 * 60 * 1000); // first run 7 minutes after boot
  setInterval(runFollowUpAutopilot, 60 * 60 * 1000); // every 60 minutes

  // Agreement reminders (MissionForge review section 4): to the owner, in
  // Velocity only, 10 days after one was sent and not signed and 30 days
  // before a signed one ends; past its end date it is marked expired.
  const runAgreementReminders = () => {
    runAgreementRemindersAllWorkspaces().catch((e) => console.error("[AgreementReminders] cron run failed:", e));
  };
  setTimeout(runAgreementReminders, 11 * 60 * 1000); // first run 11 minutes after boot
  setInterval(runAgreementReminders, 6 * 60 * 60 * 1000); // every 6 hours

  // The Monday brief (MissionForge review, step 6): workspaces with it on
  // Draft get it in the email drafts on Monday morning, their own time; it
  // is never sent by itself. Hourly, claimed once a week per workspace.
  const runMondayBriefs = () => {
    runMondayBriefsAllWorkspaces().catch((e) => console.error("[MondayBrief] cron run failed:", e));
  };
  setTimeout(runMondayBriefs, 13 * 60 * 1000); // first run 13 minutes after boot
  setInterval(runMondayBriefs, 60 * 60 * 1000); // hourly

  // Social Autopilot (outbound): for every workspace with socialAutopilotMode
  // != 'off', auto-send connection invitations to un-invited LinkedIn leads
  // (or draft tasks in 'approval'). Hard-capped per workspace/day. Each accept
  // then fires the opener → meeting loop. Every 10 min: each LinkedIn account
  // sends at most one per run (the gap its limits ask for), so the limits set
  // the pace rather than the clock.
  const runSocialAutopilot = guardOverlap("SocialAutopilot", runSocialAutopilotAllWorkspaces);
  setTimeout(runSocialAutopilot, 7 * 60 * 1000); // first run 7 minutes after boot
  setInterval(runSocialAutopilot, 10 * 60 * 1000); // every 10 minutes

  // Optimisation analyzers: derive "here's a tweak worth making" proposals from
  // measured outcomes and queue them for review. GENERATE ONLY — nothing here
  // applies a change (Phase 3 adds the gated apply path). Deterministic and
  // LLM-free, so an idle workspace costs a few aggregate queries and no spend;
  // that matters because background LLM cost on paused campaigns has bitten
  // this codebase before. Daily is plenty — these are strategy-level nudges,
  // and re-proposing hourly would just train the user to ignore them.
  const runOptimization = () => {
    import("../services/optimization/runner")
      .then((m) => m.runOptimizationForAllWorkspaces())
      .catch((e) => console.error("[Optimization] cron run failed:", e));
  };
  setTimeout(runOptimization, 8 * 60 * 1000); // stagger: 8 minutes after boot
  setInterval(runOptimization, 24 * 60 * 60 * 1000); // daily

  // Attribution pass: judge each APPLIED optimisation against what happened
  // since, and auto-revert anything that made outbound measurably worse. This
  // is what makes Auto mode defensible — a bad call undoes itself. Runs twice
  // daily; the pass itself refuses to judge before a 3-day grace period and 30
  // post-change sends, so a tighter cadence buys nothing.
  const runAttribution = () => {
    import("../services/optimization/attribution")
      .then((m) => m.runAttributionPass())
      .then((r) => {
        if (r.evaluated > 0 || r.reverted > 0) {
          console.log(`[Attribution] evaluated=${r.evaluated} reverted=${r.reverted}`);
        }
      })
      .catch((e) => console.error("[Attribution] cron run failed:", e));
  };
  setTimeout(runAttribution, 10 * 60 * 1000); // stagger: 10 minutes after boot
  setInterval(runAttribution, 12 * 60 * 60 * 1000); // twice daily

  // ICP inference. runIcpInference was previously reachable ONLY from a manual
  // "Regenerate" button and POST /api/scheduled/icp-regen, which its own comment
  // says was called by the retired Manus scheduler — so the "living" ICP only
  // ever changed when a human clicked. This is that missing loop. The worker
  // skips workspaces with no evidence and profiles younger than the age floor
  // their ICP Re-inference Schedule sets (Manual Only skips them outright), so
  // idle workspaces cost no LLM spend. The tick stays daily because that is the
  // FLOOR resolution — a weekly workspace is held back by profile age, not by a
  // slower tick.
  const runIcpCron = () => {
    import("../routers/are/icp")
      .then((m) => m.runIcpInferenceAllWorkspaces())
      .then((r) => {
        if (r.regenerated > 0 || r.failed > 0) console.log(`[IcpCron] regenerated=${r.regenerated} skipped=${r.skipped} failed=${r.failed}`);
      })
      .catch((e) => console.error("[IcpCron] run failed:", e));
  };
  setTimeout(runIcpCron, 12 * 60 * 1000); // stagger: 12 minutes after boot
  setInterval(runIcpCron, 24 * 60 * 60 * 1000); // daily

  // Backlog enrichment sweep. The email finder only ever ran at sourcing time
  // or one prospect at a time from the UI, so prospects that predate that path
  // keep a real name, a real company domain, and no address. Only workspaces in
  // 'auto' are swept ('approval' runs from the button); the service enforces
  // the per-workspace daily cap and a >20h gap, so a redeploy cannot turn the
  // daily cap into a per-boot cap.
  const runEnrichmentSweep = () => {
    import("../services/enrichmentSweeper")
      .then((m) => m.runEnrichmentSweepAllWorkspaces())
      .then((r) => {
        if (r.swept > 0) console.log(`[EnrichmentSweep] workspaces=${r.swept} emailsFound=${r.emailsFound}`);
      })
      .catch((e) => console.error("[EnrichmentSweep] run failed:", e));
  };
  setTimeout(runEnrichmentSweep, 15 * 60 * 1000); // stagger: 15 minutes after boot
  setInterval(runEnrichmentSweep, 6 * 60 * 60 * 1000); // every 6h; the 20h gap gates the real cadence

  // LinkedIn company backfill. Separate cron from the sweep because it spends a
  // different budget: ~100 LinkedIn lookups/day on the connected account rather
  // than Reoon credits. Measured yield is ~30% (only some headlines name an
  // employer), so a few hundred rows is several days of allowance — a cadence,
  // not a task. `auto` workspaces only; the service enforces the daily cap and
  // a >20h gap so a redeploy cannot re-spend the day's allowance.
  const runCompanyBackfill = () => {
    import("../services/enrichmentSweeper")
      .then((m) => m.runCompanyBackfillAllWorkspaces())
      .then((r) => {
        if (r.workspaces > 0) console.log(`[CompanyBackfill] workspaces=${r.workspaces} filled=${r.filled}`);
      })
      .catch((e) => console.error("[CompanyBackfill] run failed:", e));
  };
  setTimeout(runCompanyBackfill, 18 * 60 * 1000); // stagger: 18 minutes after boot
  setInterval(runCompanyBackfill, 6 * 60 * 60 * 1000); // every 6h; the 20h gap sets the real cadence

  // Prospect-source registry maintenance (migration 0179): re-validate every
  // vendor credential, refresh the budget ledger's limits from what the vendor
  // reports, release unit holds leaked by crashed runs, and mark search runs
  // that were in flight when the process died as interrupted (a deploy kills
  // fire-and-forget work — nothing will ever finish them). Archived
  // workspaces are frozen: archivedWs.has() gates every credential.
  const runProspectSourceMaintenance = () => {
    Promise.all([
      import("../services/prospectSources/searchRuns"),
      import("./workspaceArchive").then((m) => m.archivedWorkspaceIds()),
    ])
      .then(([m, archivedWs]) => m.runSourceMaintenance({ skipWorkspace: (ws) => archivedWs.has(ws) }))
      .then((r) => console.log(`[ProspectSources] maintenance validated=${r.validated} invalid=${r.invalid} releasedHolds=${r.released}`))
      .catch((e) => console.error("[ProspectSources] maintenance failed:", e));
  };
  setTimeout(() => {
    import("../services/prospectSources/searchRuns")
      .then((m) => m.markInterruptedRuns())
      .then((n) => { if (n > 0) console.log(`[ProspectSources] marked ${n} in-flight search run(s) interrupted by restart`); })
      .catch((e) => console.error("[ProspectSources] boot sweep failed:", e));
  }, 45_000);
  setTimeout(runProspectSourceMaintenance, 22 * 60 * 1000); // stagger: 22 minutes after boot
  setInterval(runProspectSourceMaintenance, 6 * 60 * 60 * 1000); // every 6h

  // Profile-photo mirroring. Stored enrichment photos are SIGNED licdn URLs
  // that lapse ~2 weeks after retrieval; this inlines them as data URIs while
  // they still resolve, and marks already-expired ones failed_to_load. Free
  // (no vendor credits, no LinkedIn lookups) — just image GETs.
  const runImageMirror = () => {
    import("../services/enrichment/profileImageBackfill")
      .then((m) => m.mirrorStoredProfileImages())
      .then((r) => {
        if (r.scanned > 0) console.log(`[PhotoMirror] scanned=${r.scanned} mirrored=${r.mirrored} expired=${r.expiredMarked} retry=${r.keptForRetry}`);
      })
      .catch((e) => console.error("[PhotoMirror] run failed:", e));
  };
  setTimeout(runImageMirror, 6 * 60 * 1000); // stagger: 6 minutes after boot
  setInterval(runImageMirror, 6 * 60 * 60 * 1000); // every 6h; idempotent (mirrored rows leave the predicate)

  // Company logo backfill. Fetches official assets from each account's OWN
  // domain (manifest icons / apple-touch-icons), processes them to clean
  // transparent squares, and stores them inline. Free; terminal states stop
  // re-fetching dead domains.
  const runLogoBackfill = () => {
    import("../services/company/logoBackfill")
      .then((m) => m.backfillCompanyLogos())
      .then((r) => {
        if (r.scanned > 0) console.log(`[LogoBackfill] scanned=${r.scanned} set=${r.set} unavailable=${r.unavailable} skipped=${r.skipped}`);
      })
      .catch((e) => console.error("[LogoBackfill] run failed:", e));
  };
  setTimeout(runLogoBackfill, 9 * 60 * 1000); // stagger: 9 minutes after boot
  setInterval(runLogoBackfill, 6 * 60 * 60 * 1000); // every 6h; bounded per run

  // Company-name verification: prospects imported/scraped/enriched with a
  // company string that is just a slug of their domain ("Mncsf" @ mncsf.org)
  // get the domain's OFFICIAL name read off the org's own website (cached
  // per domain, LLM-extracted, acronyms expanded). Finds work by updatedAt
  // look-back, so every ingest seam is covered without per-seam wiring.
  // Only slug strings are ever rewritten — identity cannot change.
  const runNameVerification = guardOverlap("NameVerification", () =>
    import("../services/company/nameVerification")
      .then((m) => m.runNameVerificationSweep())
      .then((r) => {
        if (r.slugCandidates > 0) console.log(`[NameVerify] scanned=${r.scanned} slugs=${r.slugCandidates} lookups=${r.domainsLookedUp} fixed=${r.fixed} kept=${r.kept} unusable=${r.unusableDomains}`);
      }),
  );
  setTimeout(runNameVerification, 21 * 60 * 1000); // stagger: 21 minutes after boot
  setInterval(runNameVerification, 30 * 60 * 1000); // every 30 minutes; look-back 24h absorbs downtime

  // Brand identity reconciliation: bounded Brand Search sweep over accounts
  // never verified / gone stale / renamed. Dormant without
  // BRANDFETCH_SEARCH_CLIENT_ID; throttled far under their 200 req/5min.
  const runBrandReconcile = () => {
    import("../services/company/brandReconciler")
      .then((m) => m.runBrandReconciliation())
      .then((r) => {
        if (r.searched > 0) console.log(`[BrandReconciler] searched=${r.searched} applied=${r.applied} corroborated=${r.corroborated} candidates=${r.candidates} noMatch=${r.noMatch}`);
      })
      .catch((e) => console.error("[BrandReconciler] run failed:", e));
  };
  setTimeout(runBrandReconcile, 12 * 60 * 1000); // stagger: 12 minutes after boot
  setInterval(runBrandReconcile, 6 * 60 * 60 * 1000); // every 6h; bounded per run

  // People-as-master backfill: link historic prospect_queue rows to canonical
  // People records (never mutates queue person columns — display/link only).
  // The ingest seam links new rows; this heals anything it missed.
  const runPersonLinkBackfill = () => {
    import("../services/personLink")
      .then(async (m) => {
        const r = await m.linkUnlinkedQueueRows({ limit: 500 });
        if (r.scanned > 0) console.log(`[personLink] backfill: scanned=${r.scanned} linked=${r.linked} created=${r.created} skipped=${r.skippedNoIdentity} failed=${r.failed}`);
        // 0160: CRM contacts fold into People the same way (serial, after
        // the queue pass — both write prospects, keep them off each other).
        const c = await m.linkUnlinkedContacts({ limit: 500 });
        if (c.scanned > 0) console.log(`[personLink] contact backfill: scanned=${c.scanned} linked=${c.linked} created=${c.created} skipped=${c.skippedNoIdentity} failed=${c.failed}`);
      })
      .catch((e) => console.error("[personLink] backfill failed:", e));
  };
  setTimeout(runPersonLinkBackfill, 21 * 60 * 1000); // stagger: 21 minutes after boot
  setInterval(runPersonLinkBackfill, 24 * 60 * 60 * 1000); // daily heal; bounded per run

  // Identity-index backfill (roadmap P1.5): accounts created by the old raw
  // paths get their normalized_name/normalized_domain computed so the
  // matcher and duplicate report can finally see them.
  const runNormalizedBackfill = () => {
    import("../services/company/normalizedBackfill")
      .then((m) => m.backfillNormalizedAccountFields())
      .then((r) => {
        if (r.updated > 0) console.log(`[NormalizedBackfill] scanned=${r.scanned} updated=${r.updated}`);
      })
      .catch((e) => console.error("[NormalizedBackfill] run failed:", e));
  };
  setTimeout(runNormalizedBackfill, 24 * 60 * 1000); // stagger: 24 minutes after boot
  setInterval(runNormalizedBackfill, 24 * 60 * 60 * 1000); // daily; bounded per run

  // Nightly AI pipeline batch: midnight cron for leads above score threshold
  const scheduleNightlyBatch = () => {
    const now = new Date();
    const nextMidnight = new Date(now);
    nextMidnight.setHours(24, 0, 0, 0); // next midnight
    const msUntilMidnight = nextMidnight.getTime() - now.getTime();
    setTimeout(() => {
      const runBatch = () => {
        runNightlyBatch().catch((e) =>
          console.error("[NightlyBatch] nightly run failed:", e)
        );
        expireInvitations().catch((e) =>
          console.error("[InviteExpiry] nightly run failed:", e)
        );
        sendExpiryWarningEmails().catch((e) =>
          console.error("[InviteExpiry] warning email job failed:", e)
        );
      };
      runBatch();
      setInterval(runBatch, 24 * 60 * 60 * 1000); // every 24h after first run
    }, msUntilMidnight);
    console.log(`[NightlyBatch] Scheduled for midnight (~${Math.round(msUntilMidnight / 60000)} min away)`);
  };
  scheduleNightlyBatch();

  // One LinkedIn lookup queue (audit 2026-10-20, Phase 3: P6/P7). It resumes
  // bulk Enrich jobs, batch imports and the daily change check, at the pace
  // the account limits allow. The change check used to run at 01:00, outside
  // every account's working hours, so each lookup was refused and recorded as
  // "profile unavailable". Each pass gets 9 of its 10 minutes; a pass still
  // going when the next is due is skipped by the queue's own guard.
  const runLinkedInQueue = () => {
    import("../services/linkedinEnrichment/lookupQueue")
      .then((m) => m.drainLinkedInLookups())
      .then((r) => {
        if (r.looked > 0 || Object.keys(r.held).length > 0) {
          console.log(`[LinkedInQueue] looked=${r.looked} workspaces=${r.workspaces} held=${JSON.stringify(r.held)}`);
        }
      })
      .catch((e) => console.error("[LinkedInQueue] pass failed:", e));
  };
  setTimeout(runLinkedInQueue, 7 * 60 * 1000);
  setInterval(runLinkedInQueue, 10 * 60 * 1000);

  // Persisted bulk jobs (audit 2026-10-20, Phase 3: A37/P11): bulk AI actions
  // and "Recompute all" lead scores, worked in slices that survive a restart.
  // A job enqueued from a request starts at once; this tick resumes the rest
  // and picks up any whose worker died.
  const runBulkJobs = () => {
    import("../services/jobs/runner")
      .then((m) => m.tickJobs())
      .catch((e) => console.error("[jobs] tick failed:", e));
  };
  setTimeout(runBulkJobs, 40_000);
  setInterval(runBulkJobs, 15_000);

  // Engine and discovery logs older than 30 days (audit A24: they were kept
  // forever, thousands of rows per campaign per day), and website visits older
  // than 180 days (audit P87: kept forever too).
  const runLogRetention = () => {
    // Lead score history older than 90 days, keeping each lead's latest
    // (audit 2026-10-20, F43: it was only ever inserted).
    import("../services/scoreHistoryRetention")
      .then((m) => m.pruneScoreHistory())
      .catch((e) => console.error("[ScoreHistory] retention failed:", e));
    import("../websiteTracking")
      .then((m) => m.purgeOldWebsiteVisits())
      .catch((e) => console.error("[WebsiteTracking] visit retention failed:", e));
    import("../areEngine")
      .then((m) => m.purgeOldEngineLogs())
      .catch((e) => console.error("[AreEngine] log retention failed:", e));
  };
  setTimeout(runLogRetention, 26 * 60 * 1000);
  setInterval(runLogRetention, 24 * 60 * 60 * 1000);

  // Renewal stages: the stored customers.renewalStage never moved — a contract
  // ending in nine days stayed in the column wonToCustomer stamped on the day
  // the deal was won. Every READER now derives the stage from contractEnd, so
  // this sweep only makes the persisted column agree with what the UI already
  // shows (exports, direct queries, future reports). Outcomes a human recorded
  // — renewed, churned — are never touched.
  const runRenewalStages = guardOverlap("RenewalStages", () =>
    import("../services/renewalStageEngine")
      .then((m) => m.runRenewalStageSweepAllWorkspaces())
      .then((r) => {
        if (r.moved > 0) console.log(`[RenewalStages] scanned=${r.scanned} moved=${r.moved}`);
      }),
  );
  setTimeout(runRenewalStages, 27 * 60 * 1000); // stagger: 27 minutes after boot
  setInterval(runRenewalStages, 6 * 60 * 60 * 1000); // every 6h; bounded per run

  // Lead scores keep themselves current (audit 2026-10-20, P12): they only
  // changed when a rep pressed Recompute, so decay, Sales-Ready alerts and
  // score-triggered sequences never happened on their own. Each tick re-scores
  // leads that engaged since the last one, then leads not scored for a day,
  // capped per workspace, with no model calls.
  const runLeadRescore = guardOverlap("LeadRescore", () =>
    import("../routers/leadScoring")
      .then((m) => m.runLeadRescoreTick())
      .then((r) => {
        if (r.engaged || r.swept || r.failed) console.log(`[LeadRescore] engaged=${r.engaged} swept=${r.swept} failed=${r.failed} pausedSkips=${r.pausedSkips}`);
      }),
  );
  setTimeout(runLeadRescore, 29 * 60 * 1000); // stagger: 29 minutes after boot
  setInterval(runLeadRescore, 60 * 60 * 1000); // hourly; bounded per run

  // Fit scores keep themselves current: a new person is scored within ten
  // minutes, and again when they or the rules change (scoring/keepScores.ts).
  const runFitScores = guardOverlap("FitScores", () =>
    import("../services/scoring/keepScores")
      .then((m) => m.runFitScoresAllWorkspaces())
      .then((r) => {
        if (r.scored || r.failed) console.log(`[FitScores] scored=${r.scored} failed=${r.failed}`);
      }),
  );
  setTimeout(runFitScores, 6 * 60 * 1000); // stagger: 6 minutes after boot
  setInterval(runFitScores, 10 * 60 * 1000); // every 10 minutes; bounded per run

  // Emails about an ended membership (Terms, section 17): read-only until
  // which day, and a warning seven days before deletion. Each claimed first,
  // so each person is told each thing once.
  const runMembershipNotices = guardOverlap("MembershipNotices", () =>
    import("../services/membershipNotices")
      .then((m) => m.sweepMembershipNotices())
      .then((r) => {
        if (r.sent || r.failed) console.log(`[MembershipNotices] sent=${r.sent} failed=${r.failed}`);
      })
      // "It has been deleted", for a deletion somebody ran whose email did not go out then.
      .then(() => import("../services/workspaceDeletion"))
      .then((m) => m.sendDeletionEmails()),
  );
  setTimeout(runMembershipNotices, 13 * 60 * 1000); // stagger: 13 minutes after boot
  setInterval(runMembershipNotices, 60 * 60 * 1000); // hourly

  // Inbound reply poller: check IMAP/Gmail inboxes every 60s for new replies
  startInboundReplyPoller();
}

startServer().catch(console.error);
