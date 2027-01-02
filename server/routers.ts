import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { publicUser } from "./_core/safeProjections";
import { endCurrentSession } from "./_core/sessionRevocation";
import { systemRouter } from "./_core/systemRouter";
import { assertSessionChecked, publicProcedure, router } from "./_core/trpc";
import { workspaceRouter } from "./routers/workspace";
import { accountVerificationRouter } from "./routers/accountVerification";
import { accountsRouter, contactsRouter, crmNotesRouter, crmPipelinesRouter, crmTerritoryRulesRouter, leadsRouter, opportunitiesRouter, productsRouter, territoriesRouter } from "./routers/crm";
import { activitiesRouter, attachmentsRouter, tasksRouter } from "./routers/activities";
import { emailDraftsRouter, sequencesRouter, sequenceAbRouter } from "./routers/sequences";
import { csRouter } from "./routers/cs";
import { auditRouter, campaignsRouter, dashboardsRouter, notificationsRouter, quotesRouter, scimRouter, workflowsRouter } from "./routers/operations";
import { leadRoutingRouter, leadScoringRouter } from "./routers/leadScoring";
import { settingsRouter, teamRouter, usageRouter, dangerZoneRouter } from "./routers/admin";
import { integrationsRouter } from "./routers/integrations";
import { quotaRouter } from "./routers/quota";
import { subjectABRouter } from "./routers/subjectAB";
import { customFieldsRouter } from "./routers/customFields";
import { researchPipelineRouter } from "./routers/researchPipeline";
import { opportunityIntelligenceRouter } from "./routers/opportunityIntelligence";
import { optimizationRouter } from "./routers/optimization";
import { emailTemplatesRouter, snippetsRouter, brandVoiceRouter } from "./routers/emailBuilder";
import { emailAssistRouter } from "./routers/emailAssist";
import { attentionRouter } from "./routers/attention";
import { elsieAssistRouter } from "./routers/elsieAssist";
import { graphRouter } from "./routers/graph";
import { savedSectionsRouter } from "./routers/savedSections";
import { importsRouter } from "./routers/imports";
import { emailVerificationRouter } from "./routers/emailVerification";
import { dataHealthRouter } from "./routers/dataHealth";
import { segmentsRouter } from "./routers/segments";
import { recordListsRouter } from "./routers/recordLists";
import { savedSearchesRouter } from "./routers/savedSearches";
import { aiPipelineRouter } from "./routers/aiPipeline";
import { pipelineAlertsRouter } from "./routers/pipelineAlerts";
import { accountBriefsRouter } from "./routers/accountBriefs";
import { smtpConfigRouter } from "./routers/smtpConfig";
import { segmentRulesRouter } from "./routers/segmentRules";
import { emailSuppressionsRouter } from "./routers/emailSuppressions";
import { emailActivityRouter } from "./routers/emailActivity";
import { sequenceTimelineRouter } from "./routers/sequenceTimeline";
import { sendingStatusRouter } from "./routers/sendingStatus";
import { communicationsRouter } from "./routers/communications";
import { outsideHoursRouter } from "./routers/outsideHours";
import { searchRouter } from "./routers/search";
import { linkedinLimitsRouter } from "./routers/linkedinLimits";
import { sendingAccountsRouter, senderPoolsRouter } from "./routers/sendingAccounts";
import { mailboxRouter } from "./routers/mailbox";
import { calendarRouter } from "./routers/calendar";
import { meetingsRouter } from "./routers/meetings";
import { conversationsRouter } from "./routers/conversations";
import { dealsRouter } from "./routers/deals";
import { formsRouter } from "./routers/forms";
import { bookingLinksRouter } from "./routers/bookingLinks";
import { meetingPicksRouter } from "./routers/meetingPicks";
import { landingPagesRouter } from "./routers/landingPages";
import { chatAgentsRouter } from "./routers/chatAgents";
import { websiteVisitorsRouter } from "./routers/websiteVisitors";
import { proposalsRouter } from "./routers/proposals";
import { proposalLibraryRouter } from "./routers/proposalLibrary";
import { introductionsRouter } from "./routers/introductions";
import { playbooksRouter } from "./routers/playbooks";
import { relationshipHealthRouter } from "./routers/relationshipHealth";
import { debriefRouter } from "./routers/debrief";
import { proposalReviewRouter } from "./routers/proposalReview";
import { agreementSignRouter, agreementsRouter } from "./routers/agreements";
import { accountPlansRouter } from "./routers/accountPlans";
import { qualificationRouter } from "./routers/qualification";
import { mondayBriefRouter } from "./routers/mondayBrief";
import { weekRouter } from "./routers/week";
import { mcpTokensRouter } from "./routers/mcpTokens";
import { whatsNewRouter } from "./routers/whatsNew";
import { unipileRouter } from "./routers/unipile";
import { areRouter } from "./routers/are";
import { pageDescriptionsRouter } from "./routers/pageDescriptions";
import { csAiRouter, leadsAiRouter, contactsAiRouter, quotesAiRouter, workflowsAiRouter, forecastAiRouter, mailboxAiRouter, emailAutoSendRouter } from "./routers/aiFeatures";
import { helpCenterRouter } from "./routers/helpCenter";
import { toursRouter } from "./routers/tours";
import { mindmapsRouter } from "./routers/mindmaps";
import { aiCredentialsRouter } from "./routers/aiCredentials";
import { keySharesRouter } from "./routers/keyShares";
import { workspaceSharingRouter } from "./routers/workspaceSharing";
import { apolloRouter } from "./routers/apollo";
import { reoonRouter } from "./routers/reoon";
import { quickenrichRouter } from "./routers/quickenrich";
import { spendRouter } from "./routers/spend";
import { prospectSourcesRouter } from "./routers/prospectSources";
import { voiceAgentsRouter } from "./routers/voiceAgents";
import { aiCallsRouter } from "./routers/aiCalls";
import { knowledgeBaseRouter } from "./routers/knowledgeBase";
import { reportsRouter } from "./routers/reports";
import { profileRouter } from "./routers/profile";
import { prospectsRouter } from "./routers/prospects";
import { placesSearchRouter } from "./routers/placesSearch";
import { linkedinFinderRouter } from "./routers/linkedinFinder";
import { linkedinEnrichmentRouter } from "./routers/linkedinEnrichment";
import { personasRouter } from "./routers/personas";
import { researchRouter } from "./routers/research";
import { discoveryRouter } from "./routers/discovery";
import { scoringRouter } from "./routers/scoring";
import { companiesRouter } from "./routers/companies";
import { assistantRouter } from "./routers/assistant";
import { setupRouter } from "./routers/setup";

export const appRouter = router({
  system: systemRouter,
  auth: router({
    // The safe fields only (audit 2026-10-20): ctx.user is the whole row,
    // passwordHash and mfaTotpSecret included. _core/safeProjections.ts.
    // Null means signed out, and the page shows the sign-in form for it, so
    // "could not check" must be an error instead (2026-12-27).
    me: publicProcedure.query((opts) => {
      assertSessionChecked(opts.ctx);
      return publicUser(opts.ctx.user);
    }),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      // End the token itself, not just the browser's copy of it (audit
      // 2026-10-20): clearing the cookie alone left a copied token valid for
      // up to a year. Best-effort — signing out must always clear the cookie.
      await endCurrentSession(ctx.req).catch((e) => console.warn("[auth.logout] revoke failed:", (e as Error).message));
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),

  workspace: workspaceRouter,
  // The sign-up email check (audit 2026-10-20, F1); not the People verifier, emailVerification.
  accountVerification: accountVerificationRouter,
  assistant: assistantRouter,
  scoring: scoringRouter,
  companies: companiesRouter,
  accounts: accountsRouter,
  contacts: contactsRouter,
  leads: leadsRouter,
  opportunities: opportunitiesRouter,
  territories: territoriesRouter,
  products: productsRouter,
  tasks: tasksRouter,
  meetings: meetingsRouter,
  conversations: conversationsRouter,
  deals: dealsRouter,
  forms: formsRouter,
  bookingLinks: bookingLinksRouter,
  // The public page a proposal email's time links open (2026-10-06).
  meetingPicks: meetingPicksRouter,
  landingPages: landingPagesRouter,
  chatAgents: chatAgentsRouter,
  websiteVisitors: websiteVisitorsRouter,
  activities: activitiesRouter,
  attachments: attachmentsRouter,
  crmNotes: crmNotesRouter,
  crmPipelines: crmPipelinesRouter,
  crmTerritoryRules: crmTerritoryRulesRouter,
  sequences: sequencesRouter,
  // A sequence's real send dates, projected with the engine's rules (audit 2026-10-20, U4).
  sequenceTimeline: sequenceTimelineRouter,
  // What is stopping sends right now, for the status bar (audit 2026-10-20, U1).
  sendingStatus: sendingStatusRouter,
  // One switch for email, LinkedIn and AI calls (shared/communications.ts).
  communications: communicationsRouter,
  outsideHours: outsideHoursRouter,
  // The header's search box: people, companies and leads in one read (shared/recordSearch.ts).
  search: searchRouter,
  emailDrafts: emailDraftsRouter,
  emailActivity: emailActivityRouter,
  linkedinLimits: linkedinLimitsRouter,
  emailAssist: emailAssistRouter,
  attention: attentionRouter,
  // The Assist pane: what Elsie suggests on the page the user is on (shared/elsieAssist.ts).
  elsieAssist: elsieAssistRouter,
  graph: graphRouter,
  sequenceAb: sequenceAbRouter,
  cs: csRouter,
  workflows: workflowsRouter,
  campaigns: campaignsRouter,
  dashboards: dashboardsRouter,
  quotes: quotesRouter,
  audit: auditRouter,
  notifications: notificationsRouter,
  scim: scimRouter,
  leadScoring: leadScoringRouter,
  leadRouting: leadRoutingRouter,
  settings: settingsRouter,
  team: teamRouter,
  usage: usageRouter,
  dangerZone: dangerZoneRouter,
  integrations: integrationsRouter,
  quota: quotaRouter,
  subjectAB: subjectABRouter,
  customFields: customFieldsRouter,
  researchPipeline: researchPipelineRouter,
  oppIntelligence: opportunityIntelligenceRouter,
  optimization: optimizationRouter,
  emailTemplates: emailTemplatesRouter,
  snippets: snippetsRouter,
  brandVoice: brandVoiceRouter,
  savedSections: savedSectionsRouter,
  imports: importsRouter,
  emailVerification: emailVerificationRouter,
  dataHealth: dataHealthRouter,
  segments: segmentsRouter,
  recordLists: recordListsRouter,
  savedSearches: savedSearchesRouter,
  aiPipeline: aiPipelineRouter,
  pipelineAlerts: pipelineAlertsRouter,
  accountBriefs: accountBriefsRouter,
  smtpConfig: smtpConfigRouter,
  segmentRules: segmentRulesRouter,
  emailSuppressions: emailSuppressionsRouter,
  sendingAccounts: sendingAccountsRouter,
  senderPools: senderPoolsRouter,
  mailbox: mailboxRouter,
  calendar: calendarRouter,
  unipile: unipileRouter,
  proposals: proposalsRouter,
  proposalLibrary: proposalLibraryRouter,
  introductions: introductionsRouter,
  relationshipHealth: relationshipHealthRouter,
  playbooks: playbooksRouter,
  debrief: debriefRouter,
  proposalReview: proposalReviewRouter,
  agreements: agreementsRouter,
  agreementSign: agreementSignRouter,
  accountPlans: accountPlansRouter,
  qualification: qualificationRouter,
  mondayBrief: mondayBriefRouter,
  week: weekRouter,
  mcpTokens: mcpTokensRouter,
  whatsNew: whatsNewRouter,
  are: areRouter,
  pageDescriptions: pageDescriptionsRouter,
  csAi: csAiRouter,
  leadsAi: leadsAiRouter,
  contactsAi: contactsAiRouter,
  quotesAi: quotesAiRouter,
  workflowsAi: workflowsAiRouter,
  forecastAi: forecastAiRouter,
  mailboxAi: mailboxAiRouter,
  emailAutoSend: emailAutoSendRouter,
  helpCenter: helpCenterRouter,
  tours: toursRouter,
  mindmaps: mindmapsRouter,
  aiCredentials: aiCredentialsRouter,
  keyShares: keySharesRouter,
  workspaceSharing: workspaceSharingRouter,
  apollo: apolloRouter,
  reoon: reoonRouter,
  quickenrich: quickenrichRouter,
  spend: spendRouter,
  prospectSources: prospectSourcesRouter,
  setup: setupRouter,
  voiceAgents: voiceAgentsRouter,
  aiCalls: aiCallsRouter,
  knowledgeBase: knowledgeBaseRouter,
  reports: reportsRouter,
  profile: profileRouter,
  prospects: prospectsRouter,
  // prospectImports (the separate LeadRocks importer) is retired: a LeadRocks
  // file is a preset of imports.* now (audit 2026-10-20, F32).
  placesSearch: placesSearchRouter,
  linkedinFinder: linkedinFinderRouter,
  linkedinEnrichment: linkedinEnrichmentRouter,
  personas: personasRouter,
  research: researchRouter,
  discovery: discoveryRouter,
});

export type AppRouter = typeof appRouter;
