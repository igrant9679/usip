/**
 * Research reaches every AI writer (Research module, phase 3; owner,
 * 2026-10-14). Done when every writer is wired or excluded with a reason, and
 * workspaces without research behave exactly as today.
 *
 * Every invokeLLM / streamLLM call in the server either passes `research`
 * (the composer in services/research/context picks the sector and persona)
 * or is listed below with the reason it does not. A new AI call fails this
 * test until someone decides which it is. The list is checked both ways: an
 * entry whose call has gone, or that is now wired, fails too, so it cannot rot.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findLlmCallSites } from "./__fakes__/llmCallSites";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const passesResearch = (args: string) => /\bresearch\b\s*[:,}]/.test(args);

const INTERNAL = "Internal: classifies, scores, extracts or summarises for the rep; it does not write for or about a prospect's market.";
// 2026-11-14: a visitor who has proven their email is no longer anonymous.
// routers/chatAgents renders their market's block and hands it to the turn
// (researchBlock), so the call still passes no `research` option: the option
// cannot tell a proven address from a typed one, and the router can.
const ANON = "Website visitors are anonymous until they prove their email; for a proven one the router places the block in the prompt (researchBlock), not this option.";

const EXCLUDED: Record<string, string> = {
  "server/services/callInsights.ts::readCall": "summarises a call that already happened, from its transcript, for the team; research would put words in the caller's mouth",
  // Proposals step 2 (2026-12-09): reading the client's own brief and checking a draft against it. The drafter they feed passes research.
  "server/services/proposalBrief.ts::readBrief": "Reads the client's brief for its facts and outline: the brief is the source, not research on a market.",
  "server/services/proposalBrief.ts::readBrief#2": "Copies the brief's requirements word for word; research would only add noise.",
  "server/services/proposalBrief.ts::checkRequirements": "Rates the written draft against the brief's requirements; it writes nothing for the client.",
  // Inbox step 3 (2026-12-09).
  // Step 5 (2026-12-09): reading what happened, not writing to anyone. The follow-up draft passes research.
  "server/services/stageSuggestions.ts::readStageMove": "Decides whether a client's email or call notes move the deal on; it writes nothing to anyone.",
  // MissionForge review P5/P6 (step 6): reading our own draft as the client's buyer, and a case study from a won proposal.
  "server/services/proposalReview.ts::reviewProposal": "Critiques the written draft as one buyer; it changes nothing and writes nothing for the client.",
  "server/services/qualification.ts::suggestQualification": "Scores a deal from its own records only, quoting the evidence; outside research is not evidence about this buyer's budget, authority or timing.",
  "server/services/proposalReview.ts::draftCaseStudy": "Summarises a proposal the client accepted, from its own text only; research would add facts the case study must not claim.",
  "server/services/meetingMinutes.ts::extractMinutes": "Turns a transcript or notes into minutes the member ticks; only what was said, nothing written to the client.",
  "server/services/introductions.ts::readPastedIntroduction": "Reads who introduced whom out of an email the member pasted; it writes nothing to anyone.",
  "server/llmStreamRoute.ts::/api/llm/stream": "Generic passthrough with no client callers; a caller can pass research in its own body.",
  "server/services/chatAgent.ts::runChatTurn": ANON,
  "server/routers/cs.ts::generateQbrPrep": "QBR prep for existing customers, not research on a prospect's market.",
  "server/routers/are/signalEnhancement.ts::runSignalEnhancement": "Its output (prospect_intelligence.enhancedHook) is not read anywhere.",
  "server/services/replyClassifier.ts::classifyAndHandleSocialMessage": "Its suggested reply is generated but never saved or shown; the classification is internal.",
  "server/routers/are/prospects.ts::evaluateSequenceQuality": "Quality score. The research's avoid rules are checked separately, by the brief check in services/research/avoidCheck.",
  "server/services/are/claimCheck.ts::askOnce": "Takes unbacked claims out of what the wired campaign writer wrote; the research block the writer had is already among the facts it is given (personalizeForProspect passes market.block).",
  "server/services/research/avoidCheck.ts::checkBrief": "The brief check: it is given the avoid rules, pains and lead-with points themselves, not the selling block.",
  // True since 2026-11-14: the research router is in the assistant's catalog (researchReach.test.ts pins it).
  "server/routers/assistant.ts::chat": "The assistant answers the rep through its tools; research reaches it through them (research.* in its catalog), not a prompt block.",
  "server/routers/assistant.ts::chat#2": "The assistant answers the rep through its tools; research reaches it through them (research.* in its catalog), not a prompt block.",
  "server/routers/are/icp.ts::inferIcp": "Takes ALL the workspace's researched sectors as prior knowledge through its own prompt section (phase 4), not the per-prospect block.",
  "server/routers/are/campaigns.ts::generateTargeting": "Turns a typed description into targeting before any campaign or prospect exists; a sector's targeting is used directly by Create campaign from sector instead.",
  "server/services/campaignProposals.ts::proposeForCluster": "Proposes campaigns from clusters of existing people; follow-up: suggest the matching research sector.",
  "server/services/campaignRouter.ts::routeProspects": INTERNAL + " (Picks which campaign a person belongs in.)",
  "server/routers/aiCredentials.ts::test": "A key test that asks the model for 'pong'.",
  "server/routers/aiCredentials.ts::testTier": "A model-tier test that asks the model for 'pong'.",
  "server/services/elsieAssist.ts::suggestionsFor": "Orders and rewords the Assist pane's suggestions from their own facts; it is told to add nothing, and a line with a number the facts lack is discarded.",
  "server/routers/helpCenter.ts::askAI": "Answers questions about Velocity itself.",
  "server/routers/helpCenter.ts::generateArticleDraft": "Writes help articles about Velocity itself.",
  "server/services/knowledgeBase.ts::generateKnowledgeSummary": "Summarises the workspace's own documents.",
  "server/services/knowledgeDraft.ts::draftFacts": "Writes down what the workspace's own documents say, for a person to check; research would add what they don't say.",
  "server/routers/aiFeatures.ts::scoreChurnRisk": INTERNAL,
  "server/routers/aiFeatures.ts::bulkScoreChurnRisk": INTERNAL,
  "server/routers/aiFeatures.ts::suggestNextAction": INTERNAL,
  "server/routers/aiFeatures.ts::scoreRelStrength": INTERNAL,
  "server/routers/aiFeatures.ts::suggestPricing": INTERNAL,
  "server/routers/aiFeatures.ts::generateSuggestions": INTERNAL,
  "server/routers/aiFeatures.ts::generateCommentary": INTERNAL,
  "server/routers/aiFeatures.ts::triageThread": INTERNAL,
  "server/routers/aiFeatures.ts::bulkTriage": INTERNAL,
  "server/routers/aiPipeline.ts::scoreDraft": INTERNAL,
  "server/routers/are/execution.ts::processSignal": INTERNAL,
  "server/routers/are/scraper.ts::scrapeGoogleBusiness": INTERNAL,
  "server/routers/are/scraper.ts::scrapeWeb": INTERNAL,
  "server/routers/are/scraper.ts::scrapeNews": INTERNAL,
  "server/services/companyNews.ts::companiesIn": "picks company names out of numbered headlines for the In the news playbook; the audience's own targeting is in the prompt, and it writes nothing",
  "server/routers/calendar.ts::summarizeMeeting": INTERNAL,
  "server/routers/crm.ts::enrich": INTERNAL,
  // crm.ts::rescore left 2026-11-06 with the procedure (audit P39, R84).
  "server/services/company/nameVerification.ts::extractOfficialName": INTERNAL,
  "server/services/firmographicInference.ts::inferOne": INTERNAL,
  "server/services/dealAutopilot.ts::runDealAutopilotForWorkspace": INTERNAL,
  "server/services/taskAutopilot.ts::generateTasksForWorkspace": INTERNAL,
  "server/services/referralHandler.ts::handleReferralReply": INTERNAL + " (Extracts the referred person; the intro email after it is wired.)",
};

/** The writers this phase wired, so losing one is a failure, not a quiet exclusion. */
const WIRED = [
  "server/routers/are/prospects.ts::runEnrichAgent",
  "server/routers/are/prospects.ts::generateCampaignTemplate",
  "server/routers/are/prospects.ts::personalizeForProspect",
  "server/routers/aiPipeline.ts::runPipelineForContact",
  "server/routers/aiPipeline.ts::runPipelineForContact#2",
  "server/routers/aiPipeline.ts::runPipelineForContact#3",
  "server/routers/aiPipeline.ts::runPipelineForContact#4",
  "server/routers/aiPipeline.ts::regenerateDraft",
  "server/routers/researchPipeline.ts::llmJson",
  "server/routers/accountBriefs.ts::generate",
  "server/accountBriefsStreamRoute.ts::/api/accounts/:id/brief/stream",
  "server/routers/opportunityIntelligence.ts::generateIntelligence",
  "server/routers/sequences.ts::compose",
  "server/routers/subjectAB.ts::generate",
  "server/sequenceEngine.ts::generateDynamicEmail",
  "server/services/meetingScheduler.ts::draftProposalText",
  "server/services/referralHandler.ts::handleReferralReply#2",
  "server/services/replyClassifier.ts::classifyReply",
  "server/services/socialAutopilot.ts::generateOpener",
  "server/services/socialAutopilot.ts::generateInviteNote",
  "server/services/workflowEngine.ts::send_email_draft",
  "server/routers/are/prospects.ts::scoreIcpMatch",
  "server/routers/leadScoring.ts::fetchAiFit",
  // The four writers left after phase 3 (owner, 2026-10-15: "wire research into the remaining four writers").
  // Mailbox: the other party by email address (researchUseForRecipient + threadCounterparty).
  "server/_core/streamHelpers.ts::runSSEStream",
  "server/routers/mailbox.ts::aiDraftReply",
  "server/routers/mailbox.ts::aiDraftForward",
  // Email Builder and snippets: the sector the writer picks ("Write for").
  "server/emailBuilderStreamRoute.ts::/api/email-builder/rewrite/stream",
  "server/routers/emailBuilder.ts::generate",
  "server/routers/emailBuilder.ts::generateTemplate",
  "server/routers/emailBuilder.ts::rewriteBlock",
  "server/routers/emailBuilder.ts::suggestSubjects",
  // The editor assistant: the recipient the editor knows (record, draft or To address).
  "server/routers/emailAssist.ts::assist",
  // Proposals: the client through the proposal's contact, account or client email.
  "server/proposalsStreamRoute.ts::/api/proposals/:id/section/:key/stream",
  "server/routers/proposals.ts::generateSectionContent",
  // The chat follow-up email (2026-11-14): the address the visitor left, when it belongs to a record.
  "server/services/chatFollowUp.ts::draftFollowUp",
];

describe("every AI writer is wired to research, or excluded with a reason", () => {
  const sites = findLlmCallSites();

  it("the scan finds the calls (a scanner that finds nothing would pass everything)", () => {
    expect(sites.length).toBeGreaterThanOrEqual(70);
    expect(sites.filter((s) => passesResearch(s.args)).length).toBeGreaterThanOrEqual(WIRED.length);
  });

  it("no call is left undecided", () => {
    const undecided = sites.filter((s) => !passesResearch(s.args) && !(s.key in EXCLUDED)).map((s) => `${s.key} (line ${s.line})`);
    expect(
      undecided,
      "\n\nAn AI call that neither passes `research` nor is listed in EXCLUDED with a reason.\n" +
        "If it writes for or about a prospect, pass research: { surface, campaignId?, prospectTitle?, industry? }\n" +
        "(services/research/recipient.researchUseFor turns a contact/lead/prospect id into one).\n" +
        "Otherwise add it to EXCLUDED and say why.\n",
    ).toEqual([]);
  });

  it("every exclusion still names a real call that is still not wired", () => {
    const keys = new Map(sites.map((s) => [s.key, s]));
    const stale = Object.keys(EXCLUDED).filter((k) => !keys.has(k) || passesResearch(keys.get(k)!.args));
    expect(stale).toEqual([]);
  });

  it("the wired writers stay wired", () => {
    const keys = new Map(sites.map((s) => [s.key, s]));
    expect(WIRED.filter((k) => !keys.get(k) || !passesResearch(keys.get(k)!.args))).toEqual([]);
  });

  it("every exclusion has a reason", () => {
    for (const [k, why] of Object.entries(EXCLUDED)) expect(why.length, k).toBeGreaterThan(20);
  });
});

describe("the research option itself", () => {
  it("invokeLLM and streamLLM add the block for the resolved workspace, beside the brand", () => {
    const llm = read("server/_core/llm.ts");
    const fn = llm.slice(llm.indexOf("export async function invokeLLM("));
    expect(fn).toContain("if (params.research && workspaceId) {");
    expect(fn).toContain("messages: await withResearch(workspaceId, params.research, params.messages)");
    // 2026-10-27 (audit Phase 3): streamLLM resolves the workspace like
    // invokeLLM (params, else the request), for the meter and the budget too.
    const stream = read("server/_core/llmStream.ts");
    expect(stream).toContain("const workspaceId = params.workspaceId ?? getRequestWorkspaceId();");
    expect(stream).toContain("if (params.research && workspaceId) {");
    expect(stream).toContain("messages: await withResearch(workspaceId, params.research, params.messages)");
  });

  it("the phone agent gets the short spoken brief", () => {
    const relay = read("server/services/voiceRelay.ts");
    expect(relay).toContain('await researchUseFor(wsId, "voice", refFromRelated(row.relatedType, row.relatedId))');
    expect(relay).toMatch(/brand,\n\s+research,\n/);
    expect(read("server/services/voiceCallScript.ts")).toContain("if (s.research?.trim()) parts.push(s.research.trim());");
  });

  // The scan above reads invokeLLM and streamLLM only. These two talk to a
  // realtime voice socket and a chat prompt instead, so each is pinned here or
  // losing its research would go unnoticed (the inbound agent had none until
  // 2026-11-14 for exactly that reason).
  it("the writers the scan cannot see are wired too", () => {
    expect(read("server/services/voiceBridge.ts")).toContain("brand, research].filter(Boolean)");
    expect(read("server/services/chatAgent.ts")).toContain("${input.researchBlock?.trim() ?");
  });

  it("background writers name their workspace, or the option would do nothing there", () => {
    const pipe = read("server/routers/aiPipeline.ts");
    for (const stage of ["const orgResearchRes = await invokeLLM({", "const contactResearchRes = await invokeLLM({", "const fitAnalysisRes = await invokeLLM({"]) {
      const at = pipe.indexOf(stage);
      expect(pipe.slice(at, at + 160), stage).toContain("workspaceId,");
    }
  });
});
