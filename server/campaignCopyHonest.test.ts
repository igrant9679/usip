/**
 * Campaign emails are about what the campaign offers, and claim nothing made up
 * (owner, 2026-12-29).
 *
 * A campaign described as accessibility audits had 41 people enrolled. None of
 * its emails mentioned accessibility, and 38 claimed clients or results that
 * did not exist. Neither AI step was given the description; the saved plan
 * asked for "a success story from {recentClient}"; nothing read the result.
 *
 * Every name here is made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return {
    db: null as any,
    calls: [] as { name: string; system: string; user: string }[],
    copy: null as null | ((i: number) => { subject: string; body: string }),
    claims: null as null | ((user: string) => unknown),
  };
});

vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (p: any) => {
    const name = p?.response_format?.json_schema?.name ?? p?.outputSchema?.name ?? "?";
    const part = (r: string) => (p?.messages ?? []).filter((m: any) => m.role === r).map((m: any) => m.content).join("\n");
    h.calls.push({ name, system: part("system"), user: part("user") });
    const reply = (o: unknown) => ({ choices: [{ message: { content: JSON.stringify(o) } }] });
    if (name === "campaign_template") return reply({ steps: [0, 1].map((i) => ({ stepIndex: i, day: i * 7, channel: "email", archetype: "value", skeleton: `Plan ${i}`, ctaPattern: "Ask" })) });
    if (name === "personalized_sequence") return reply({ steps: [0, 1].map((i) => ({ stepIndex: i, day: i * 7, channel: "email", ...h.copy!(i) })) });
    if (name === "sequence_quality") return reply({ specificity: 8, clarity: 8, brevity: 8, cta: 8, totalScore: 32, feedback: "ok" });
    if (name === "claim_check") {
      if (!h.claims) throw new Error("no claim check was expected");
      return reply(h.claims(part("user")));
    }
    return reply({});
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { generateCampaignTemplate, runSequenceAgent } from "./routers/are/prospects";
import { campaignBriefBlock, campaignPlanKey, campaignPurpose, PLAN_HONESTY_RULES } from "./services/are/campaignBrief";
import { claimHoldReason, findClaims, fixUnbackedClaims, isBacked } from "./services/are/claimCheck";
import { HUMAN_COPY_RULES, NO_MADE_UP_CLAIMS } from "./services/humanCopy";

const WS = 2;
const ADMIN = 20;
const PURPOSE = "Accessibility audits of bank websites &amp; portals, with a ranked list of fixes.";
const CLEAN = (i: number) => ({
  subject: `Accessibility at Pinebrook ${i}`,
  body: "Hi {{firstName}}, an accessibility audit checks whether everyone can use your forms and hands you a ranked list of fixes. Is that something your team already does? [grab 15 minutes]({{bookingLink}})",
});
const LIE = "We've helped 40 banks cut complaints by 60%.";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const called = (n: string) => h.calls.filter((c) => c.name === n);
const intel = () => rows("prospect_intelligence")[0];
const camp = () => rows("are_campaigns")[0];

function campaign(over: Record<string, unknown> = {}) {
  rows("are_campaigns").push({
    id: 7, workspaceId: WS, name: "9/16/26 - Bank accessibility", description: `<p>${PURPOSE}</p>`, status: "paused", ownerUserId: ADMIN,
    autonomyMode: "batch_approval", channelsEnabled: { email: true, linkedin: false }, sequenceTemplate: "standard_7step", generatedTemplate: null,
    goalType: "meeting_booked", copyMode: "per_person", icpOverrides: {}, sequencePrompt: null, promptSubject: null, promptBody: null, promptSignature: null, ...over,
  });
}
function person(over: Record<string, unknown> = {}, notes: Record<string, unknown> = {}) {
  rows("prospect_queue").push({ id: 1, workspaceId: WS, campaignId: 7, firstName: "Dana", lastName: "Okafor", email: "dana@example.com", title: "IT Director", companyName: "Pinebrook Bank", industry: null, sequenceStatus: "pending", enrichmentStatus: "complete", ...over });
  rows("prospect_intelligence").push({ id: 101, prospectQueueId: 1, workspaceId: WS, generatedSequence: null, copyHoldReason: null, painSignals: [], personalisationHooks: [{ hook: "Likely runs an ageing core system" }], triggerEvents: [], ...notes });
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.calls = [];
  h.copy = CLEAN;
  h.claims = null;
  rows("workspaces").push({ id: WS, name: "Marlow Studio", slug: "marlow", ownerUserId: ADMIN, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "UTC", companyDescription: "Marlow Studio audits websites for accessibility. In 2024 we audited 12 city websites for the Fairwater region." });
});

describe("what the campaign is about", () => {
  it("is the description as words, without the date in front of the name", () => {
    expect(campaignPurpose({ description: `<p>${PURPOSE}</p>` })).toBe("Accessibility audits of bank websites & portals, with a ranked list of fixes.");
    const b = campaignBriefBlock({ name: "9/16/26 - Bank accessibility", description: `<p>${PURPOSE}</p>` });
    expect(b).toContain("Campaign: Bank accessibility\n");
    expect(b).toContain("Purpose: Accessibility audits of bank websites & portals");
    expect(b).not.toMatch(/<p>|&amp;|9\/16/);
  });
  it.each([
    ["nothing", null], ["an empty editor", "<p></p>"],
    ["a playbook's own label", "Made by the In the news playbook for Pine counties."],
    ["a proposal's own label", "14 people in the CRM share this profile and no active campaign targets them."],
    ["a converted sequence's label", 'Converted from the sequence "Spring" (phase 6)'],
  ])("%s is not an offer", (_n, description) => {
    expect(campaignBriefBlock({ name: "Nonprofit leaders", description })).toBe("");
  });
  it("a person's own words are kept even when they mention a playbook", () => {
    expect(campaignPurpose({ description: "Our playbook workshops for schools" })).toBe("Our playbook workshops for schools");
  });
});

describe("both writing steps are told", () => {
  it("the plan gets the purpose and the rule against proof nobody has", async () => {
    campaign();
    await generateCampaignTemplate(camp(), false);
    const [c] = called("campaign_template");
    expect(c.user).toContain("Purpose: Accessibility audits of bank websites & portals");
    expect(c.system).toContain(PLAN_HONESTY_RULES);
    expect(c.user).toContain("the only placeholders are {hook}, {pain}, {company} and {firstName}");
  });
  it("the writer gets the purpose and the honesty rules, and the notes are called guesses", async () => {
    campaign(); person();
    await runSequenceAgent(1, WS, 7);
    const [c] = called("personalized_sequence");
    expect(c.system).toContain("Purpose: Accessibility audits of bank websites & portals");
    expect(c.system).toContain(NO_MADE_UP_CLAIMS);
    expect(c.user).toMatch(/Some are guesses[\s\S]*## Primary hook\nLikely runs an ageing core system/);
    expect(c.user.match(/## Primary hook/g)).toHaveLength(1);
    // And the score is given against it.
    expect(called("sequence_quality")[0].user).toContain("Purpose: Accessibility audits");
  });
  it("a campaign with no description still writes, from its instructions", async () => {
    campaign({ description: null, sequencePrompt: "Offer website audits." }); person();
    expect((await runSequenceAgent(1, WS, 7)).ok).toBe(true);
    expect(called("personalized_sequence")[0].system).not.toContain("What this campaign is about");
    expect(called("personalized_sequence")[0].system).toContain("Offer website audits.");
  });
  it("every writer that uses the style rules gets the honesty rules with them", () => {
    expect(HUMAN_COPY_RULES).toContain(NO_MADE_UP_CLAIMS);
  });
});

describe("a saved plan is only reused for the purpose it was written for", () => {
  const plan = (planKey?: string) => ({ steps: [{ stepIndex: 0, day: 0, channel: "email", archetype: "social_proof", skeleton: "Cite {recentClient}", ctaPattern: "Ask" }], ...(planKey ? { planKey } : {}) });
  it("one from before plans had a purpose is written again, and the new one is stamped", async () => {
    campaign({ generatedTemplate: plan() });
    const t = await generateCampaignTemplate(camp(), false);
    expect(t.steps.map((s) => s.skeleton)).toEqual(["Plan 0", "Plan 1"]);
    expect(camp().generatedTemplate.planKey).toBe(campaignPlanKey(camp()));
    // The next person reuses it.
    await generateCampaignTemplate(camp(), false);
    expect(called("campaign_template")).toHaveLength(1);
  });
  it("one for another description is written again", async () => {
    campaign();
    camp().generatedTemplate = plan(campaignPlanKey(camp()));
    await generateCampaignTemplate(camp(), false);
    expect(called("campaign_template")).toHaveLength(0);
    camp().description = "Document clean-up for law firms";
    await generateCampaignTemplate(camp(), false);
    expect(called("campaign_template")).toHaveLength(1);
  });
});

describe("the claims it finds", () => {
  const FACTS = "Marlow Studio tests against Section 508 and WCAG 2.1 AA.";
  const kinds = (body: string) => findClaims([{ body }], FACTS).map((c) => c.kind);
  it.each([
    ["track_record", "We've helped banks like yours fix this."],
    ["track_record", "Our team recently audited a lender's portal."],
    ["track_record", "We work with credit unions across the state."],
    ["track_record", "Most lenders we talk to have never checked."],
    ["track_record", "Most platforms we audit have the same gaps."],
    ["track_record", "Here are the barriers we find at servicers like Pinebrook."],
    ["track_record", "Most IT directors tell us audits get shelved."],
    ["track_record", "We see it often."],
    ["track_record", "We've worked in regulated environments long enough to know."],
    ["track_record", "We've run dozens of audits."],
    ["material", "We put together a quick resource for lenders."],
    ["track_record", "That's the kind of impact we're seeing across the sector."],
    ["track_record", "Happy to share our track record."],
    ["clients", "Our clients usually start with the forms."],
    ["others_results", "Three software companies tackled this and cut their time to market."],
    ["others_results", "A similar bank reduced complaints within a month."],
    ["figure", "The quick wins usually cut support tickets by 20-30 percent."],
    ["figure", "It pays back 3x in the first year."],
    ["figure", "One engineer freed up two weeks."],
    ["looked", "I looked at your website this morning."],
    ["looked", "I noticed a few errors on your homepage."],
    ["track_record", "We ran a scan of your homepage."],
    ["looked", "Your loan portal has contrast failures."],
    ["material", "I put together a short checklist for your team."],
    ["material", "Sending over our modernization playbook."],
    ["material", "Want to walk through a sample audit report?"],
    ["law", "CFPB scrutiny of digital access is rising."],
  ])("%s: %s", (kind, body) => { expect(kinds(body)).toContain(kind); });
  it.each([
    "We help banks find what stops people using their forms.",
    "We test against WCAG 2.1 AA and Section 508.",
    "We run focused audits and scans of your forms.",
    "An audit tells you whether you have a problem, without extra resources.",
    "You'd get a report that lists each barrier and what to fix first.",
    "Can we talk to whoever runs your website?",
    "We work with your team on the fixes, or hand them over.",
    "Would you like to [grab 15 minutes]({{bookingLink}})?",
    "I've got two slots open on Thursday.",
    "If your portal has barriers, customers find them first.",
    "Your forms may have gaps nobody has reported.",
    "Has your website been tested with a screen reader?",
    "Reply and tell us which page worries you.",
    "Tell me if the timing is wrong.",
  ])("leaves alone: %s", (body) => { expect(kinds(body)).toEqual([]); });
  it("a number or a law the writer was given is not made up; one from the prospect's notes is, for a law", () => {
    expect(findClaims([{ body: "About 26% of adults have a disability." }], "26% of adults have a disability")).toEqual([]);
    expect(findClaims([{ body: "The ADA covers this." }], "The ADA covers county sites")).toEqual([]);
    expect(findClaims([{ body: "You grew 14% last year." }], "", "Grew 14% in 2026")).toEqual([]);
    expect(findClaims([{ body: "HIPAA matters here." }], "", "HIPAA pressure").map((c) => c.kind)).toEqual(["law"]);
  });
  it("reads the subject line, and one sentence at a time", () => {
    const c = findClaims([{ subject: "Three banks we worked with", body: "See marlow.example.com. We've helped lenders. Is 2.1 AA new to you?" }]);
    expect(c.map((x) => [x.field, x.text])).toEqual([["subject", "Three banks we worked with"], ["body", "We've helped lenders."]]);
  });
});

describe("what backs one up", () => {
  const facts = "Marlow Studio offers accessibility audits, helping organizations find barriers. In 2024 we audited 12 city websites.";
  const claim = { text: "We audited 12 city websites in 2024.", kind: "track_record" as const };
  it("words that are in the facts and say it happened", () => {
    expect(isBacked(claim, "In 2024 we audited 12 city websites", facts)).toBe(true);
  });
  it.each([
    ["words that are not there", claim, "we audited 12 bank websites"],
    ["what is on offer", { ...claim, text: "We've helped organizations find barriers." }, "offers accessibility audits, helping organizations find barriers"],
    ["a different number", { ...claim, text: "We audited 40 city websites." }, "we audited 12 city websites"],
    ["nothing", claim, ""],
    ["a client, for a document", { text: "I'm attaching our checklist.", kind: "material" as const }, "In 2024 we audited 12 city websites"],
    ["anything, for a law nobody gave it", { text: "The FTC is watching.", kind: "law" as const }, "In 2024 we audited 12 city websites"],
  ])("not %s", (_n, c, support) => { expect(isBacked(c, support, facts)).toBe(false); });
});

describe("a claim nothing backs up", () => {
  const steps = () => [CLEAN(0), { subject: "Accessibility for lenders", body: `Hi {{firstName}}, ${LIE} They did it without new software. Want to [grab 15 minutes]({{bookingLink}})?` }];
  const run = (over: Record<string, unknown> = {}) => fixUnbackedClaims({ workspaceId: WS, steps: steps(), senderFacts: "Marlow Studio audits websites.", ...over });
  const good = { email: 2, subject: "Accessibility for lenders", body: "Hi {{firstName}}, an accessibility audit shows which of your forms people cannot finish, and what to fix first. Want to [grab 15 minutes]({{bookingLink}})?" };

  it("clean copy costs no AI call", async () => {
    const r = await fixUnbackedClaims({ workspaceId: WS, steps: [CLEAN(0)], senderFacts: "" });
    expect(r).toMatchObject({ found: 0, fixed: [], left: [] });
    expect(h.calls).toEqual([]);
  });
  it("has its whole email written again, and the others are untouched", async () => {
    h.claims = () => ({ support: [{ n: 1, words: "" }], emails: [good] });
    const r = await run();
    expect(r.steps).toEqual([CLEAN(0), { subject: good.subject, body: good.body }]);
    expect(r).toMatchObject({ found: 1, backed: 0, left: [], fixed: [{ step: 1, claims: [`Hi {{firstName}}, ${LIE}`] }] });
    // Only the email that needs it is sent.
    expect(called("claim_check")[0].user).not.toContain("### Email 1");
    expect(called("claim_check")).toHaveLength(1);
  });
  it("is asked about once more when the new email still claims something, then left for a person", async () => {
    h.claims = () => ({ support: [], emails: [{ ...good, body: good.body.replace("Want", "Our clients like it. Want") }] });
    const r = await run();
    expect(called("claim_check")).toHaveLength(2);
    expect(r.left.map((c) => c.text)).toEqual(["Our clients like it."]);
    expect(claimHoldReason(r.left)).toContain('backs up "Our clients like it."');
  });
  it("when the AI calls it backed up and the facts do not say so, the second try is told, and writes it again", async () => {
    h.claims = (user) => (user.includes("already checked, the facts do not say it") ? { support: [], emails: [good] } : { support: [{ n: 1, words: "Marlow Studio audits websites" }], emails: [] });
    const r = await run();
    expect(called("claim_check").map((c) => c.user.includes("already checked"))).toEqual([false, true]);
    expect(r.steps[1].body).toBe(good.body);
    expect(r).toMatchObject({ backed: 0, left: [] });
  });
  it.each([
    ["loses the booking link", { ...good, body: "Hi {{firstName}}, an accessibility audit shows which of your forms people cannot finish, and what your team should fix first." }],
    ["is nearly empty", { ...good, body: "Hi. [grab 15 minutes]({{bookingLink}})" }],
    ["has no subject", { ...good, subject: "" }],
    ["brings in a tag of its own", { ...good, body: `${good.body} {{caseStudy}}` }],
  ])("a new email that %s is not used", async (_n, bad) => {
    h.claims = () => ({ support: [], emails: [bad] });
    const r = await run();
    expect(r.steps[1]).toEqual(steps()[1]);
    expect(r.left).toHaveLength(1);
  });
  it("stays when the facts say so, word for word", async () => {
    const facts = "We've helped 40 banks cut complaints by 60% since 2020.";
    h.claims = () => ({ support: [{ n: 1, words: "helped 40 banks cut complaints by 60%" }], emails: [] });
    const r = await run({ senderFacts: facts });
    expect(r.steps).toEqual(steps());
    expect(r).toMatchObject({ backed: 1, left: [], fixed: [] });
  });
  it("is left for a person when the check cannot run", async () => {
    const r = await run();
    expect(r.left).toHaveLength(1);
    expect(r.error).toBe("no claim check was expected");
  });
});

describe("through the real writer", () => {
  const lying = (i: number) => (i === 1 ? { ...CLEAN(1), body: `Hi {{firstName}}, ${LIE} Want to [grab 15 minutes]({{bookingLink}}) and see what an audit covers for you?` } : CLEAN(0));
  it("saves the honest email, then the signature exactly as typed", async () => {
    const signature = "Pat Marlow\nWe've helped 9 cities";
    campaign({ promptSignature: signature }); person();
    h.copy = lying;
    h.claims = () => ({ support: [], emails: [{ email: 2, ...CLEAN(1) }] });
    expect((await runSequenceAgent(1, WS, 7)).ok).toBe(true);
    expect(intel().generatedSequence.map((s: any) => s.body)).toEqual([0, 1].map((i) => `${CLEAN(i).body}\n\n${signature}`));
    expect(intel().copyHoldReason).toBeNull();
    const log = rows("are_engine_logs").find((l) => l.phase === "sequence.claims");
    expect(log.details).toMatchObject({ emails: [{ email: 2, claims: [`Hi {{firstName}}, ${LIE}`] }] });
  });
  it("holds the sequence when the claim will not go, and says which one", async () => {
    campaign(); person();
    h.copy = lying;
    h.claims = () => ({ support: [], emails: [] });
    await runSequenceAgent(1, WS, 7);
    expect(intel().copyHoldReason).toContain(LIE);
  });
  it("what the sender really did, in the company profile, is allowed", async () => {
    campaign(); person();
    const real = "In 2024 we audited 12 city websites.";
    h.copy = (i) => ({ ...CLEAN(i), body: `${CLEAN(i).body} ${i ? real : ""}`.trim() });
    h.claims = () => ({ support: [{ n: 1, words: "In 2024 we audited 12 city websites" }], emails: [] });
    await runSequenceAgent(1, WS, 7);
    expect(intel().generatedSequence[1].body).toContain(real);
    expect(intel().copyHoldReason).toBeNull();
  });
});

describe("rewriting the emails still waiting", () => {
  const caller = () => appRouter.createCaller({
    user: { id: ADMIN, openId: "u", email: "a@example.com", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(WS) } }, res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
  it("a claim that cannot be taken out leaves the scheduled emails and the saved sequence as they were", async () => {
    const { rewriteOneNotStarted } = await import("./services/are/rewriteNotStarted");
    const old = [0, 1].map((i) => ({ stepIndex: i, day: i * 7, channel: "email", subject: `Old ${i}`, body: `Old ${i}` }));
    campaign(); person({ sequenceStatus: "enrolled" }, { generatedSequence: old });
    for (const i of [0, 1]) rows("are_execution_queue").push({ id: 50 + i, workspaceId: WS, campaignId: 7, prospectQueueId: 1, stepIndex: i, channel: "email", status: "scheduled", scheduledAt: new Date(), messageContent: old[i] });
    h.copy = () => ({ subject: "Our clients", body: LIE });
    h.claims = () => ({ support: [], emails: [] });
    expect(await rewriteOneNotStarted(WS, { prospectQueueId: 1, campaignId: 7 })).toBe("held");
    expect(rows("are_execution_queue").map((r) => r.messageContent.subject)).toEqual(["Old 0", "Old 1"]);
    expect(intel().generatedSequence).toEqual(old);
    expect(intel().copyHoldReason).toBeNull();
  });
  it("can be kept to one campaign", () => {
    const job = readFileSync(join(__dirname, "services", "are", "rewriteNotStarted.ts"), "utf8");
    const find = job.slice(job.indexOf("export async function findNotStartedEnrolled("), job.indexOf("export async function rewriteOneNotStarted("));
    expect(find).toContain("...(campaignId === undefined ? [] : [eq(prospectQueue.campaignId, campaignId)]),");
    const router = readFileSync(join(__dirname, "routers", "are", "campaigns.ts"), "utf8");
    const ep = router.slice(router.indexOf("rewriteNotStartedSequences: adminWsProcedure"), router.indexOf("rewriteNotStartedStatus:"));
    expect(ep).toContain("findNotStartedEnrolled(ctx.workspace.id, input?.campaignId)");
    expect(ep).toContain("dryRun: z.boolean().default(true)");
    expect(typeof caller().are.campaigns.rewriteNotStartedSequences).toBe("function");
  });
});

describe("the campaign page", () => {
  const page = readFileSync(join(__dirname, "..", "client", "src", "pages", "usip", "ARECampaignDetail.tsx"), "utf8");
  it("lets the offer be edited after the campaign is made, as words", () => {
    const fields = page.slice(page.indexOf("const PROMPT_FIELDS = ["), page.indexOf("function SequencePromptCard("));
    expect(fields).toContain('key: "description" as const');
    expect(page).toContain('key === "description" ? plainText(campaign?.description)');
  });
});
