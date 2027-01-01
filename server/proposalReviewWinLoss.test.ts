/**
 * MissionForge review step 6, P5 and P6: the proposal reviewer (economic
 * buyer, technical evaluator, procurement), the readiness check that stops a
 * [CONFIRM] reaching the client, and win/loss (reasons, winning examples the
 * drafter reads, a case study drafted from a win).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, wsId: 2, calls: [] as any[], reply: "{}" }));

vi.mock("./db", async (importActual) => ({
  ...(await importActual<typeof import("./db")>()),
  getDb: async () => h.db,
}));
vi.mock("./audit", () => ({ recordAudit: async () => undefined }));
vi.mock("./_core/env", async (importActual) => {
  const actual = await importActual<typeof import("./_core/env")>();
  return { ...actual, ENV: { ...actual.ENV, anthropicApiKey: "test-key", aiDefaultProvider: "anthropic" } };
});
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      create: async (params: any) => {
        h.calls.push(JSON.parse(JSON.stringify(params)));
        return { id: "m", model: "m", content: [{ type: "text", text: h.reply }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
      },
    };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { buildSectionDraft } from "./services/proposalDraft";
import { LOSS_REASONS, outcomeReasonsFor, WIN_REASONS } from "@shared/proposalOutcome";
import { PROPOSAL_LIBRARY_KINDS } from "@shared/proposalSections";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];

function caller(ws: number) {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}
const publicCaller = () => appRouter.createCaller({ user: null, req: { protocol: "https", headers: {} }, res: { clearCookie: () => {} } } as unknown as TrpcContext);

const PLAN = [
  { key: "executive_summary", label: "Executive Summary", instruction: "Summarise.", targetWords: 200 },
  { key: "pricing", label: "Pricing", instruction: "Price it.", targetWords: 150 },
  { key: "terms", label: "Terms", instruction: "Terms.", targetWords: 150 },
];

function seed() {
  rows("workspaces").push({ id: 2, name: "LSI Media" }, { id: 4, name: "CommunityForce" });
  const base = { createdBy: 1, sectionPlan: PLAN, winThemes: null, aiInstructions: null, contactId: null, accountId: null, projectType: "Website", description: null, budget: null, updatedAt: new Date() };
  rows("proposals").push(
    { ...base, id: 80, workspaceId: 2, title: "Pike County site", clientName: "Pike County", clientEmail: "clerk@pike.example", status: "draft", requirements: ["Remediate 400 pages", "Train staff"], requirementCheck: null },
    { ...base, id: 81, workspaceId: 2, title: "Won one", clientName: "Adams County", clientEmail: "a@adams.example", status: "accepted", requirements: [], budget: "20000.00" },
    { ...base, id: 82, workspaceId: 2, title: "Lost one", clientName: "Lake County", clientEmail: "l@lake.example", status: "sent", shareToken: "tok-82", requirements: [] },
    { ...base, id: 83, workspaceId: 2, title: "Empty", clientName: "Nobody", clientEmail: null, status: "draft", requirements: [] },
    { ...base, id: 90, workspaceId: 4, title: "Theirs", clientName: "Theirs", clientEmail: "t@t.example", status: "accepted", requirements: [] },
  );
  rows("proposal_sections").push(
    { id: 1, proposalId: 80, sectionKey: "executive_summary", content: "<p>We fix every page by [CONFIRM: start date].</p>" },
    { id: 2, proposalId: 80, sectionKey: "pricing", content: "<p>Fixed fee of [confirm: price].</p>" },
    { id: 3, proposalId: 81, sectionKey: "executive_summary", content: "<p>Adams County gets an accessible site in 60 days.</p>" },
    { id: 4, proposalId: 81, sectionKey: "pricing", content: "<p>A fixed fee of $20,000, half on signing.</p>" },
    { id: 5, proposalId: 81, sectionKey: "terms", content: "" },
    { id: 6, proposalId: 90, sectionKey: "executive_summary", content: "<p>THEIR WINNING TEXT</p>" },
  );
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin", 4: "rep" }, wsId: () => h.wsId });
  h.calls = [];
  h.reply = "{}";
  seed();
});

describe("readiness", () => {
  it("lists what is missing, and only an unanswered [CONFIRM] blocks", async () => {
    const r = await caller(2).proposalReview.readiness({ proposalId: 80 });
    const by = Object.fromEntries(r.checks.map((c) => [c.key, c]));
    expect(by.confirms).toMatchObject({ ok: false, blocks: true });
    expect(by.confirms.detail).toContain("Executive Summary: start date");
    expect(by.confirms.detail).toContain("Pricing: price");
    expect(by.drafted).toMatchObject({ ok: false, blocks: false });
    expect(by.drafted.detail).toBe("Empty: Terms");
    expect(by.requirements).toMatchObject({ ok: false, detail: "Not checked yet: run Check the draft" });
    expect(by.pricing).toMatchObject({ ok: false });
    expect(by.recipient).toMatchObject({ ok: true });
    expect(r).toMatchObject({ ready: false, blocked: true });
    expect(h.calls).toHaveLength(0);
  });

  it("is ready when everything is written, answered, met and priced", async () => {
    rows("proposal_sections").find((s) => s.id === 5).content = "<p>Valid 30 days.</p>";
    const r = await caller(2).proposalReview.readiness({ proposalId: 81 });
    expect(r).toMatchObject({ ready: true, blocked: false });
    expect(r.checks.find((c) => c.key === "requirements")!.detail).toBe("No requirements recorded");
  });

  it("counts requirements the last check found missing", async () => {
    rows("proposals").find((p) => p.id === 80).requirementCheck = { items: [{ status: "addressed" }, { status: "missing" }] };
    const r = await caller(2).proposalReview.readiness({ proposalId: 80 });
    expect(r.checks.find((c) => c.key === "requirements")).toMatchObject({ ok: false, detail: "1 missing" });
    rows("proposals").find((p) => p.id === 80).requirementCheck = { items: [{ status: "addressed" }, { status: "partial" }] };
    expect((await caller(2).proposalReview.readiness({ proposalId: 80 })).checks.find((c) => c.key === "requirements")!.ok).toBe(true);
  });

  it("flags a proposal with no client email, and another workspace's is not found", async () => {
    const r = await caller(2).proposalReview.readiness({ proposalId: 83 });
    expect(r.checks.find((c) => c.key === "recipient")).toMatchObject({ ok: false, detail: "Missing: add it on the Overview tab" });
    await expect(caller(2).proposalReview.readiness({ proposalId: 90 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("Send refuses while a [CONFIRM] is left, before choosing a mailbox", async () => {
    await expect(caller(2).proposals.sendToClient({ id: 80 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("2 [CONFIRM] placeholders are still in the proposal") });
    expect(rows("proposals").find((p) => p.id === 80).status).toBe("draft");
    const send = read("server/routers/proposals.ts");
    const start = send.indexOf("  sendToClient: repProcedure");
    const body = send.slice(start, send.indexOf("const senders = await proposalSenders", start));
    expect(body).toContain("const confirms = await unansweredConfirms(db, proposal);");
    // With none left it gets past the check (whatever the mailbox step then says).
    rows("proposal_sections").find((s) => s.id === 1).content = "<p>Starts 1 March.</p>";
    rows("proposal_sections").find((s) => s.id === 2).content = "<p>$9,000.</p>";
    const err = await caller(2).proposals.sendToClient({ id: 80 }).then(() => null, (e: Error) => e);
    expect(String(err?.message ?? "")).not.toContain("[CONFIRM]");
  });

  it("the Send dialog shows what isn't ready", () => {
    const src = read("client/src/pages/usip/ProposalDetail.tsx");
    expect(src).toContain("{sendDialogOpen && <ReadinessList proposalId={proposal.id} compact />}");
    expect(src).toContain('{ value: "review", label: "Review" }');
  });
});

describe("the reviewer", () => {
  const REVIEW = JSON.stringify({
    verdict: "Clear value, but the price needs a breakdown.",
    findings: [
      { section: "pricing", kind: "fix", text: "Break the fee into phases." },
      { section: "executive_summary", kind: "strength", text: "Leads with the deadline." },
      { section: "made_up", kind: "weakness", text: "Unknown section goes to the whole proposal." },
      { section: null, kind: "odd", text: "An unknown kind is a fix." },
      { section: "pricing", kind: "fix", text: "   " },
    ],
  });

  it("reads as the chosen buyer, ties findings to real sections, and stores it per lens", async () => {
    h.reply = REVIEW;
    const r = await caller(2).proposalReview.review({ proposalId: 81, lens: "procurement" });
    expect(r.verdict).toBe("Clear value, but the price needs a breakdown.");
    expect(r.findings).toEqual([
      { sectionKey: "pricing", kind: "fix", text: "Break the fee into phases." },
      { sectionKey: "executive_summary", kind: "strength", text: "Leads with the deadline." },
      { sectionKey: null, kind: "weakness", text: "Unknown section goes to the whole proposal." },
      { sectionKey: null, kind: "fix", text: "An unknown kind is a fix." },
    ]);
    const sys = h.calls[0].system?.[0]?.text ?? h.calls[0].system;
    expect(String(sys)).toContain("the buyer who checks terms");
    const user = JSON.stringify(h.calls[0].messages);
    expect(user).toContain("A fixed fee of $20,000");
    expect(user).not.toContain("THEIR WINNING TEXT");
    h.reply = JSON.stringify({ verdict: "Sound approach.", findings: [] });
    await caller(2).proposalReview.review({ proposalId: 81, lens: "technical" });
    const stored = rows("proposals").find((p) => p.id === 81).reviews;
    expect(Object.keys(stored).sort()).toEqual(["procurement", "technical"]);
    expect(stored.procurement.findings).toHaveLength(4);
    // No section was changed.
    expect(rows("proposal_sections").find((s) => s.id === 4).content).toBe("<p>A fixed fee of $20,000, half on signing.</p>");
  });

  it("each lens reads as its own buyer", async () => {
    h.reply = JSON.stringify({ verdict: "v", findings: [] });
    await caller(2).proposalReview.review({ proposalId: 81, lens: "economic" });
    await caller(2).proposalReview.review({ proposalId: 81, lens: "technical" });
    const sys = h.calls.map((c) => String(c.system?.[0]?.text ?? c.system));
    expect(sys[0]).toContain("the executive who signs");
    expect(sys[0]).not.toContain("checks terms");
    expect(sys[1]).toContain("the specialist who checks the approach");
  });

  it("refuses an empty proposal or another workspace's without spending AI", async () => {
    await expect(caller(2).proposalReview.review({ proposalId: 83, lens: "economic" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller(2).proposalReview.review({ proposalId: 90, lens: "economic" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.calls).toHaveLength(0);
  });

  it("an unreadable answer stores nothing", async () => {
    h.reply = "not json";
    await expect(caller(2).proposalReview.review({ proposalId: 81, lens: "economic" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows("proposals").find((p) => p.id === 81).reviews ?? null).toBeNull();
  });
});

describe("win and loss", () => {
  it("records a reason that fits the outcome, scoped to the workspace", async () => {
    expect(outcomeReasonsFor("accepted")).toBe(WIN_REASONS);
    expect(outcomeReasonsFor("not_accepted")).toBe(LOSS_REASONS);
    expect(outcomeReasonsFor("sent")).toEqual([]);
    await caller(2).proposalReview.recordOutcome({ proposalId: 81, reason: "track_record", note: "  They called our references.  " });
    expect(rows("proposals").find((p) => p.id === 81)).toMatchObject({ outcomeReason: "track_record", outcomeNote: "They called our references." });
    await expect(caller(2).proposalReview.recordOutcome({ proposalId: 81, reason: "no_decision" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller(2).proposalReview.recordOutcome({ proposalId: 80, reason: "price" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "A reason can be recorded once the proposal is accepted or not accepted." });
    await expect(caller(2).proposalReview.recordOutcome({ proposalId: 90, reason: "value" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(rows("proposals").find((p) => p.id === 90).outcomeReason ?? null).toBeNull();
  });

  it("a portal decline keeps the client's words as the note", async () => {
    await publicCaller().proposals.declineByToken({ token: "tok-82", signerName: "Pat Lee", reason: "Over our budget this year." });
    const p = rows("proposals").find((x) => x.id === 82);
    expect(p).toMatchObject({ status: "not_accepted", outcomeNote: "Pat Lee: Over our budget this year." });
    await caller(2).proposalReview.recordOutcome({ proposalId: 82, reason: "price", note: p.outcomeNote });
    expect(p.outcomeReason).toBe("price");
  });

  it("adds up won and lost over the year, with reasons, for this workspace only", async () => {
    Object.assign(rows("proposals").find((p) => p.id === 81), { outcomeReason: "value" });
    Object.assign(rows("proposals").find((p) => p.id === 82), { status: "not_accepted", outcomeReason: "price" });
    rows("proposals").push(
      { id: 84, workspaceId: 2, title: "Old loss", status: "not_accepted", outcomeReason: "price", updatedAt: new Date(Date.now() - 400 * 86_400_000) },
      { id: 85, workspaceId: 2, title: "Unexplained loss", status: "not_accepted", outcomeReason: null, updatedAt: new Date() },
      { id: 86, workspaceId: 2, title: "Wrong-side reason", status: "accepted", outcomeReason: "competitor", updatedAt: new Date() },
    );
    const w = await caller(2).proposalReview.winLoss();
    // A win carrying a loss-only reason counts as unexplained, and in no tally.
    expect(w).toMatchObject({ won: 2, lost: 2, winRate: 50, unexplained: 2 });
    expect(w.winReasons).toEqual([{ reason: "value", count: 1 }]);
    expect(w.lossReasons).toEqual([{ reason: "price", count: 1 }]);
    expect((await caller(4).proposalReview.winLoss())).toMatchObject({ won: 1, lost: 0 });
  });

  it("keeps a won proposal's sections as winning examples, once each", async () => {
    expect(PROPOSAL_LIBRARY_KINDS).toContain("winning_example");
    expect((await caller(2).proposalReview.saveWinningExamples({ proposalId: 81, sectionKeys: ["pricing", "terms", "executive_summary"] })).saved).toBe(2);
    const kept = rows("proposal_library").filter((r) => r.kind === "winning_example");
    expect(kept.map((r) => [r.workspaceId, r.title, r.subtitle, r.tags])).toEqual([
      [2, "Won one: Executive Summary", "Adams County", "executive_summary"],
      [2, "Won one: Pricing", "Adams County", "pricing"],
    ]);
    expect(kept[1].body).toBe("A fixed fee of $20,000, half on signing.");
    expect((await caller(2).proposalReview.saveWinningExamples({ proposalId: 81, sectionKeys: ["pricing"] })).saved).toBe(0);
    await expect(caller(2).proposalReview.saveWinningExamples({ proposalId: 80, sectionKeys: ["pricing"] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller(2).proposalReview.saveWinningExamples({ proposalId: 90, sectionKeys: ["executive_summary"] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("the drafter reads winning examples for the same section only, as structure not facts", async () => {
    rows("proposal_library").push(
      { id: 50, workspaceId: 2, kind: "winning_example", title: "Won one: Pricing", subtitle: "Adams County", body: "PRICING THAT WON", tags: "pricing", sortOrder: 0 },
      { id: 51, workspaceId: 2, kind: "winning_example", title: "Won one: Terms", subtitle: "Adams County", body: "TERMS THAT WON", tags: "terms", sortOrder: 0 },
      { id: 52, workspaceId: 4, kind: "winning_example", title: "Theirs", subtitle: "X", body: "THEIR PRICING", tags: "pricing", sortOrder: 0 },
    );
    const d = await buildSectionDraft(h.db, { workspaceId: 2, proposalId: 80, sectionKey: "pricing", mode: "draft" } as never);
    expect(d.user).toContain("<winning_examples>");
    expect(d.user).toContain("PRICING THAT WON");
    expect(d.user).toContain("never their facts, names or figures");
    expect(d.user).not.toContain("TERMS THAT WON");
    expect(d.user).not.toContain("THEIR PRICING");
    expect(d.used.winningExamples).toBe(1);
    const other = await buildSectionDraft(h.db, { workspaceId: 2, proposalId: 80, sectionKey: "executive_summary", mode: "draft" } as never);
    expect(other.user).not.toContain("<winning_examples>");
  });

  it("drafts a case study from a win without saving it, and never from a draft", async () => {
    h.reply = JSON.stringify({ title: "Adams County goes accessible", body: "The county needed...", outcome: "[CONFIRM: the result]", tags: "county, accessibility" });
    const cs = await caller(2).proposalReview.draftCaseStudy({ proposalId: 81 });
    expect(cs).toEqual({ title: "Adams County goes accessible", subtitle: "Adams County", body: "The county needed...", outcome: "[CONFIRM: the result]", tags: "county, accessibility" });
    expect(String(h.calls[0].system?.[0]?.text ?? h.calls[0].system)).toContain("never invent a figure or a result");
    expect(rows("proposal_library").filter((r) => r.kind === "case_study")).toHaveLength(0);
    await expect(caller(2).proposalReview.draftCaseStudy({ proposalId: 80 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.calls).toHaveLength(1);
  });

  it("the Proposals page shows the year's win/loss line", () => {
    const src = read("client/src/pages/usip/Proposals.tsx");
    expect(src).toContain("<WinLossStrip />");
    expect(src).toContain("trpc.proposalReview.winLoss.useQuery()");
  });
});
