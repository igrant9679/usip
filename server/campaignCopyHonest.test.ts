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
import { createHash } from "node:crypto";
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
    plan: null as null | string,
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
    if (name === "campaign_template") return reply({ steps: [0, 1].map((i) => ({ stepIndex: i, day: i * 7, channel: "email", archetype: "value", skeleton: h.plan ?? `Plan ${i}`, ctaPattern: "Ask" })) });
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
import { claimHoldReason, findClaims, fixUnbackedClaims, isBacked, planText } from "./services/are/claimCheck";
import { HUMAN_COPY_RULES, humanizeAiCopy, NO_MADE_UP_CLAIMS, readableEmail } from "./services/humanCopy";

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
  h.plan = null;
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
    expect(c.user).toMatch(/## Our own notes \(unchecked\)\nThese are guesses[\s\S]*## Primary hook\nLikely runs an ageing core system/);
    expect(c.user.match(/## Primary hook/g)).toHaveLength(1);
    // And the score is given against it.
    expect(called("sequence_quality")[0].user).toContain("Purpose: Accessibility audits");
  });
  it("only the final email says it is the last", () => {
    const at = (bodies: string[]) => findClaims(bodies.map((body) => ({ body, channel: "email" }))).map((c) => [c.step, c.kind]);
    for (const s of ["This may be my last outreach on this.", "Final check: is now a better time?", "One last offer to talk.", "This may be the last time I reach out."]) {
      expect(at([s, "Is now a better time?"])).toEqual([[0, "history"]]);
      expect(at(["Is now a better time?", s])).toEqual([]);
    }
    // A LinkedIn message after the last email does not make it any less the last email.
    expect(findClaims([{ body: "This is my last note.", channel: "email" }, { body: "Hello.", channel: "linkedin" }])).toEqual([]);
  });
  it("what the sender finds is a claim under its own name too", () => {
    const kinds = (body: string) => findClaims([{ body }], "- Company: Marlow Studio").map((c) => c.kind);
    expect(kinds("Here's a barrier Marlow Studio often finds in lending portals.")).toEqual(["track_record"]);
    expect(kinds("One of the most common barriers Marlow Studio finds in financial services is a missing label.")).toEqual(["track_record"]);
    expect(kinds("Marlow Studio finds the barriers and ranks them.")).toEqual([]);
  });
  it("a job title in our notes is not a name of theirs", () => {
    const kinds = (body: string) => findClaims([{ body }], "", "- Title: IT Director\n- Company: Pinebrook Bank", "As IT Director at Pinebrook Bank, one of many IT Directors. Owns Tern Lake.").map((c) => c.kind);
    expect(kinds("As IT Director, you're managing complex systems already.")).toEqual([]);
    expect(kinds("I know IT Directors juggle a lot.")).toEqual([]);
    expect(kinds("Does Tern Lake use the same portal?")).toEqual(["reader"]);
  });
  it("the writer never signs off for the sender, with a signature set or not", async () => {
    campaign(); person();
    await runSequenceAgent(1, WS, 7);
    Object.assign(camp(), { promptSignature: "Pat Marlow" });
    await runSequenceAgent(1, WS, 7, { force: true });
    const prompts = called("personalized_sequence").map((c) => c.system);
    expect(prompts).toHaveLength(2);
    for (const s of prompts) expect(s).toMatch(/## Sign-off\nDo NOT write any closing, sign-off, or signature \(no "Best,", no name, address, email address or website\)/);
    expect(prompts[1]).toContain("a fixed signature is appended automatically");
    expect(prompts[0]).not.toContain("a fixed signature is appended automatically");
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
  it("one written under the plan's earlier instructions is written again", async () => {
    const v1 = createHash("sha256").update(JSON.stringify([1, "Bank accessibility", campaignPurpose({ name: "", description: PURPOSE })])).digest("hex").slice(0, 16);
    campaign({ generatedTemplate: { planKey: v1, steps: [{ stepIndex: 0, day: 0, channel: "email", archetype: "value", skeleton: "What audit clients ask", ctaPattern: "Ask" }] } });
    expect((await generateCampaignTemplate(camp(), false)).steps[0].skeleton).toBe("Plan 0");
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
    ["promise", "The quick wins usually cut support tickets by 20-30 percent."],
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
    ["law", "It is a risk under fair lending rules."],
    // Read in the first rewrite of a real campaign, 2026-12-29.
    ["clients", "The question audit clients ask most"],
    ["clients", "What clients always ask us about is scope."],
    ["track_record", "After an audit, most IT directors ask the same thing: how much work is it?"],
    ["track_record", "I can show you how other credit unions use the findings."],
    ["track_record", "I can walk you through what we typically find."],
    ["track_record", "Most lending companies skip audits until they have to."],
    ["track_record", "You get the same rigor your enterprise clients demand."],
    ["track_record", "Marlow Studio holds the certification and has spent years working with banks."],
    ["track_record", "One concern we hear: will this force a rebuild?"],
    ["track_record", "Here's what worries most IT directors about audits."],
    ["track_record", "Most IT leaders find this clears things up."],
    ["track_record", "We specialize in modernization for financial services."],
    ["track_record", "It comes from a team that has helped organizations move from non-compliant to accessible."],
    ["track_record", "Talk with someone who's done this work across multiple organizations."],
    ["track_record", "We bring deep experience auditing financial services organizations."],
    ["track_record", "DHS Trusted Tester and 25 years in government digital services"],
    ["track_record", "Most fintech teams don't discover these until users report them."],
    ["looked", "It signals to borrowers that you don't care about inclusion."],
    ["terms", "Write to hello@marlow-studio.example any time."],
    ["terms", "Call me on (555) 010-4477."],
    ["promise", "It prevents expensive retrofits later."],
    ["promise", "Catching barriers early costs far less."],
    ["promise", "Doing this now prevents costlier fixes later."],
    ["promise", "Fixing barriers early is a fraction of the cost of a rebuild."],
    ["promise", "The fix is cheaper now than later."],
    ["track_record", "Fintech companies operating at scale rarely discover barriers until somebody complains."],
    ["track_record", "We'll walk through what a typical mortgage lender finds."],
    ["track_record", "Gaps go undetected on most financial services sites."],
    ["track_record", "These are barriers we find with lenders."],
    ["track_record", "Here's a barrier we find all the time: images without alt text."],
    ["track_record", "Most lenders don't realize their forms have barriers."],
    ["track_record", "Many organizations wonder whether a full audit is worth it."],
    ["track_record", "Other common barriers we encounter: fields without labels."],
    ["track_record", "We're based in Marlow and work regularly with banking organizations."],
    ["track_record", "Most regional banks haven't assessed their digital channels."],
    ["track_record", "Most IT teams don't have visibility there, so you're not alone."],
    ["track_record", "Here's what an audit surfaces for most financial services firms."],
    ["track_record", "Most audits find at least one barrier."],
    ["history", "One thing came to mind after we last connected."],
    ["figure", "Trading systems that scale across 50+ exchanges are complex."],
    ["law", "Federal accessibility standards apply to anything you publish or host."],
    ["history", "Dana, I appreciate you taking these messages seriously."],
    ["history", "Following up on the accessibility audit we discussed."],
    ["history", "Back to our earlier conversation about your forms."],
    ["history", "Checking in on the audit conversation from last week."],
    ["history", "We've talked about what gaps look like."],
    ["history", "Dana, thanks for the time and openness."],
    ["promise", "That prioritization cuts implementation costs and risk significantly."],
    ["promise", "This clarity often prevents costly compliance friction later."],
    ["promise", "It often surfaces unexpected savings."],
    ["promise", "Users stay longer, compliance risk drops, reputation strengthens."],
    ["promise", "Members stay longer when the site works."],
    ["promise", "Trust strengthens when everyone can use it."],
    ["promise", "You get a report that holds up under scrutiny."],
    ["promise", "It improves every page, which means fewer support tickets."],
    ["promise", "Getting ahead now costs less than fixing it later."],
    ["promise", "This clarity cuts decision time in half."],
    ["promise", "That cuts weeks off scoping the work."],
    ["promise", "It shrinks your legal and reputational risk."],
    ["terms", "No surprises, no hidden costs."],
    ["terms", "It is a fixed-scope audit."],
    ["terms", "We'll start with a free assessment."],
    ["figure", "For a platform serving hundreds of dealers, that adds up."],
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
    "In my last note I asked about your forms.",
    "Do your clients ask about accessibility?",
    "Is cutting support tickets a goal this year?",
    "Would fewer complaints and lower costs help your case?",
    "You decide what to fix first, and what can wait.",
    "Thanks for reading this far.",
    "Can we set up a call to go over it?",
    "The report ranks each barrier by how many people it stops.",
    "Is this something you don't prioritize yet?",
    "We document what we find with severity levels, so you know what to fix first.",
    "You get every gap we find with a note on how to fix it.",
    "The report names each barrier we find in the audit.",
    "Do these standards apply to your portal?",
    "Do most teams at your bank test with a screen reader?",
    "Start with the pages most people use.",
    "It checks the barriers that matter most on trading platforms.",
    "My last note covered what an audit checks.",
    "It covers keyboard access and dozens of other WCAG checkpoints.",
    "Is there someone who looks after your forms?",
    "One thing I'd like to know: who looks after your forms?",
    "You decide what to fix and what it is worth.",
  ])("leaves alone: %s", (body) => { expect(kinds(body)).toEqual([]); });
  it("a number or a law the writer was given is not made up; one from the prospect's notes is, for a law", () => {
    expect(findClaims([{ body: "About 26% of adults have a disability." }], "26% of adults have a disability")).toEqual([]);
    expect(findClaims([{ body: "The ADA covers this." }], "The ADA covers county sites")).toEqual([]);
    expect(findClaims([{ body: "You grew 14% last year." }], "", "Grew 14% in 2026")).toEqual([]);
    expect(findClaims([{ body: "HIPAA matters here." }], "", "HIPAA pressure").map((c) => c.kind)).toEqual(["law"]);
  });
  it("reads the sender's own name as \"we\", from the facts it is given", () => {
    const facts = "## About the sender\n- Company: Marlow Studio\n- What we do: audits";
    const kindsWith = (f: string) => findClaims([{ body: "Marlow Studio has helped lenders fix this. Marlow Studio's audit lists every barrier." }], f).map((c) => c.kind);
    expect(kindsWith(facts)).toEqual(["track_record"]);
    expect(kindsWith("- What we do: audits")).toEqual([]);
  });
  it("a name that is only in our guesses is a guess; the reader's own company is not", () => {
    const guesses = "Reference Pinebrook Bank's brands (Harrow Mutual, Tern Lake Life) and the Tern Lake deal.";
    const read = (body: string) => findClaims([{ body }], FACTS, "- Company: Pinebrook Bank\n- Title: IT Director", guesses).map((c) => c.kind);
    expect(read("Running IT across Harrow Mutual must keep you busy.")).toEqual(["reader"]);
    expect(read("The Tern Lake deal adds portals.")).toEqual(["reader"]);
    expect(findClaims([{ body: "With DeFi protocols to connect, access slips." }], "", "- Company: Pinebrook", "Works with DeFi protocols").map((c) => c.kind)).toEqual(["reader"]);
    expect(read("An audit of Pinebrook Bank's portal starts with the forms.")).toEqual([]);
    // Once a sourced story says it, it is known.
    expect(findClaims([{ body: "The Tern Lake deal adds portals." }], FACTS, "Pinebrook Bank bought Tern Lake Life", guesses)).toEqual([]);
  });
  it("a price or guarantee the sender's own text gives is the sender's to give", () => {
    expect(findClaims([{ body: "It is a fixed-scope audit with no hidden fees." }], "Fixed scope work, no hidden fees.")).toEqual([]);
    expect(findClaims([{ body: "It is a fixed-scope audit." }], "", "They like fixed scope").map((c) => c.kind)).toEqual(["terms"]);
  });
  it("a crowd the writer was told about is not made up", () => {
    expect(findClaims([{ body: "You serve hundreds of dealers." }], "", "Serves hundreds of dealers")).toEqual([]);
  });
  it("reads the subject line, and one sentence at a time", () => {
    const c = findClaims([{ subject: "Three banks we worked with", body: "See marlow.example.com. We've helped lenders. Is 2.1 AA new to you?" }]);
    expect(c.map((x) => [x.field, x.text])).toEqual([["subject", "Three banks we worked with"], ["body", "We've helped lenders."]]);
  });
});

describe("what backs one up", () => {
  const facts = "Marlow Studio offers accessibility audits, helping organizations find barriers. In 2024 we audited 12 city websites, with 25 years of combined experience.";
  const claim = { text: "We audited 12 city websites in 2024.", kind: "track_record" as const };
  it("words that are in the facts and say it happened", () => {
    expect(isBacked(claim, "In 2024 we audited 12 city websites", facts)).toBe(true);
  });
  it.each([
    ["words that are not there", claim, "we audited 12 bank websites"],
    ["what is on offer", { ...claim, text: "We've helped organizations find barriers." }, "offers accessibility audits, helping organizations find barriers"],
    ["a different number", { ...claim, text: "We audited 40 city websites." }, "we audited 12 city websites"],
    ["nothing", claim, ""],
    ["work for one sector, for a claim about another", { ...claim, text: "We've audited websites for banks." }, "In 2024 we audited 12 city websites"],
    ["anything, for \"organizations like yours\"", { ...claim, text: "We've audited websites for teams like yours." }, "In 2024 we audited 12 city websites"],
    ["years of something else", { ...claim, text: "We've moved many portals to full access." }, "with 25 years of combined experience"],
    ["a client, for a document", { text: "I'm attaching our checklist.", kind: "material" as const }, "In 2024 we audited 12 city websites"],
    ["something about the sender, for a guess about the reader", { text: "Harrow Mutual audited 12 city websites in 2024.", kind: "reader" as const }, "In 2024 we audited 12 city websites"],
    ["past work, for a price nobody gave it", { text: "A free audit, like the 12 city websites we audited in 2024.", kind: "terms" as const }, "In 2024 we audited 12 city websites"],
    ["past work, for a promised result", { text: "Your risk drops.", kind: "promise" as const }, "In 2024 we audited 12 city websites"],
    ["past work, for a conversation", { text: "The audit we discussed.", kind: "history" as const }, "In 2024 we audited 12 city websites"],
    ["anything, for a law nobody gave it", { text: "The FTC is watching.", kind: "law" as const }, "In 2024 we audited 12 city websites"],
  ])("not %s", (_n, c, support) => { expect(isBacked(c, support, facts)).toBe(false); });
});

describe("the plan every email is written from", () => {
  const plan = "Shift to the next step. Name the value: users stay longer, compliance risk drops. Ask one question.";
  it("loses its promises and the conversations nobody had, and nothing else", () => {
    expect(planText(plan, "- What we do: audits")).toBe("Shift to the next step. Ask one question.");
    expect(planText("Thank {firstName} for the time and openness. Leave the door open.", "")).toBe("Leave the door open.");
    expect(planText("Say what is checked, by a team that has helped organizations get there. Ask one question.", "- What we do: audits")).toBe("Ask one question.");
    expect(planText("Send the accessibility checklist. Write to pat@marlow.example.", "- Downloads: accessibility checklist")).toBe("Send the accessibility checklist.");
    // Only the phrase goes, not what stands beside it.
    expect(planText("Walk through one barrier Marlow Studio typically finds, such as missing alt text.", "- Company: Marlow Studio")).toBe("Walk through one barrier, such as missing alt text.");
    expect(planText("Thank them for their consideration, acknowledge that the timing may not be right, and leave the door open.", "")).toBe("Acknowledge that the timing may not be right, and leave the door open.");
    expect(planText("Close with a 15-minute call offer and note this may be the last outreach.", "", false)).toBe("Close with a 15-minute call offer.");
    expect(planText("Close with a 15-minute call offer and note this may be the last outreach.", "", true)).toBe("Close with a 15-minute call offer and note this may be the last outreach.");
    const fine = "Name the Fairwater work, where we audited 12 city websites. Say what the reader is handed.";
    expect(planText(fine, "In 2024 we audited 12 city websites")).toBe(fine);
  });
  it("keeps a promise when the sender's own profile makes one", () => {
    expect(planText(plan, "- Value proposition: Our audits cut support tickets.")).toBe(plan);
  });
  it("is cleaned before it is saved", async () => {
    campaign();
    h.plan = "Say what is checked. Users stay longer and compliance risk drops.";
    expect((await generateCampaignTemplate(camp(), false)).steps[0].skeleton).toBe("Say what is checked.");
    expect(camp().generatedTemplate.steps[1].skeleton).toBe("Say what is checked.");
  });
  it("a step that was nothing but a promise still says what to write", async () => {
    campaign();
    h.plan = "Compliance risk drops.";
    expect((await generateCampaignTemplate(camp(), false)).steps[0].skeleton).toMatch(/^Say in plain words what the sender checks/);
  });
});

describe("how an email is laid out", () => {
  const long = "Hi Dana, an accessibility audit checks whether everyone can use your forms, your documents and your portal. It covers structure, contrast, labels and keyboard access. You get a ranked list of what to fix, and why each one matters. Your team can work through it in any order that suits. Curious whether that fits this quarter? [Grab 15 minutes]({{bookingLink}}).";
  it("one long block becomes paragraphs, with the ask last and no word changed", () => {
    const out = readableEmail(long);
    const parts = out.split("\n\n");
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[parts.length - 1]).toBe("Curious whether that fits this quarter? [Grab 15 minutes]({{bookingLink}}).");
    expect(parts.join(" ")).toBe(long);
    for (const p of parts) expect(p.split(" ").length).toBeLessThanOrEqual(45);
  });
  it("leaves a short note, an email with its own paragraphs, and HTML as they are", () => {
    for (const b of ["Hi Dana, is this on your list?", `${long}\n\nPat`, `<p>${long}</p>`]) expect(readableEmail(b)).toBe(b);
  });
  it.each([
    ["Have issues come up, or is this something you haven't had time to assess yet.", "Have issues come up, or is this something you haven't had time to assess yet?"],
    ["Or is this something you haven't looked at yet.", "Or is this something you haven't looked at yet?"],
    ["Is now the right time.", "Is now the right time?"],
    ["Ready to see how it works. [Grab 15 minutes]({{bookingLink}}).", "Ready to see how it works? [Grab 15 minutes]({{bookingLink}})."],
  ])("a question ends like one: %s", (from, to) => { expect(readableEmail(from)).toBe(to); });
  it.each(["Have a look at the list.", "Ready when you are.", "Do reply if it helps.", "V.I.P. Lending is on version 2.1 of the site."])("not a question: %s", (b) => { expect(readableEmail(b)).toBe(b); });
  it("a stray brace on a merge tag is taken off, or the booking link goes nowhere", () => {
    expect(humanizeAiCopy("[Grab 15 minutes]({{bookingLink}}}) with {{{ firstName }}")).toBe("[Grab 15 minutes]({{bookingLink}}) with {{firstName}}");
    expect(humanizeAiCopy("Hi {{firstName}}, at {{company}}")).toBe("Hi {{firstName}}, at {{company}}");
  });
  it("a doubled word and an escaped full stop are tidied; words people do double are not", () => {
    expect(humanizeAiCopy("Is it a vendor vendor job? [Grab 15 minutes]({{bookingLink}})\\.")).toBe("Is it a vendor job? [Grab 15 minutes]({{bookingLink}}).");
    expect(humanizeAiCopy("I know that that is very very late.")).toBe("I know that that is very very late.");
  });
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
  it("is asked about again when the new email still claims something, then left for a person", async () => {
    h.claims = () => ({ support: [], emails: [{ ...good, body: good.body.replace("Want", "Our clients like it. Want") }] });
    const r = await run();
    expect(called("claim_check")).toHaveLength(3);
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
  it("a guess about the reader's company is taken out, and a sourced story about it stays", async () => {
    const said = "Harrow Mutual joining you adds two portals to check.";
    const hook = "Pinebrook Bank bought Harrow Mutual";
    h.copy = (i) => (i ? CLEAN(1) : { ...CLEAN(0), body: `${said} ${CLEAN(0).body}` });
    h.claims = () => ({ support: [], emails: [{ email: 1, ...CLEAN(0) }] });
    campaign(); person({}, { personalisationHooks: [{ hook, hookType: "Company News" }], companyOneLiner: "Pinebrook Bank is a cryptocurrency exchange." });
    await runSequenceAgent(1, WS, 7);
    expect(intel().generatedSequence[0].body).not.toContain("Harrow");
    const [c] = called("personalized_sequence");
    expect(c.user.indexOf("cryptocurrency exchange")).toBeGreaterThan(c.user.indexOf("## Our own notes (unchecked)"));
    expect(c.user).not.toContain("This happened, and has a source.");

    h.calls = []; h.claims = null;
    Object.assign(intel(), { personalisationHooks: [{ hook, hookType: "news", source: "https://news.example.com/1", verifiedAt: "2026-12-01T00:00:00.000Z" }] });
    await runSequenceAgent(1, WS, 7, { force: true });
    expect(intel().generatedSequence[0].body).toContain("Harrow Mutual");
    expect(called("personalized_sequence")[0].user).toContain(`This happened, and has a source.\n${hook}`);
  });
  it("the model calling its own hook news does not make it a story", async () => {
    campaign(); person({}, { personalisationHooks: [{ hook: "Pinebrook Bank bought Harrow Mutual", hookType: "news", source: "general knowledge" }] });
    await runSequenceAgent(1, WS, 7);
    expect(called("personalized_sequence")[0].user).not.toContain("This happened, and has a source.");
  });
  it("one long block is saved as paragraphs", async () => {
    campaign(); person();
    h.copy = (i) => ({ ...CLEAN(i), body: `${CLEAN(i).body} ${CLEAN(i).body.replace(/ \[grab.*/, "")}` });
    await runSequenceAgent(1, WS, 7);
    expect(intel().generatedSequence[0].body).toContain("\n\n");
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
