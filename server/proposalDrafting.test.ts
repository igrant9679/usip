/**
 * Proposals step 1 (owner, 2026-12-08: "use/model the Proposal generation
 * capabilities found in the MissionForge app"): the library, the brief, the
 * layered drafter with its [CONFIRM: ...] rule, and the preview in the
 * editor.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, wsId: 2, calls: [] as any[] }));

vi.mock("./db", async (importActual) => ({
  ...(await importActual<typeof import("./db")>()),
  getDb: async () => h.db,
}));
vi.mock("./_core/env", async (importActual) => {
  const actual = await importActual<typeof import("./_core/env")>();
  return { ...actual, ENV: { ...actual.ENV, anthropicApiKey: "test-key", aiDefaultProvider: "anthropic" } };
});
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      create: async (params: any) => {
        h.calls.push(JSON.parse(JSON.stringify(params)));
        return { id: "m", model: "m", content: [{ type: "text", text: "```html\n<p>Draft [CONFIRM: start date]</p>\n```" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
      },
    };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { buildSectionDraft, plainText, rankLibrary, topicWords, DRAFT_SYSTEM_RULES } from "./services/proposalDraft";
import { cleanDraftHtml, confirmPlaceholders, DEFAULT_PROPOSAL_SECTIONS, proposalSectionLabel } from "@shared/proposalSections";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
/** The text from `start` up to the first `end` after it; fails loudly when either is missing. */
function block(src: string, start: string, end: string) {
  const i = src.indexOf(start);
  if (i < 0) throw new Error(`anchor not found: ${start}`);
  const j = src.indexOf(end, i + start.length);
  if (j < 0) throw new Error(`end not found after: ${start}`);
  return src.slice(i, j);
}

function caller(ws: number) {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}

const lib = (id: number, workspaceId: number, kind: string, title: string, extra: Record<string, unknown> = {}) =>
  ({ id, workspaceId, kind, title, subtitle: null, body: null, outcome: null, tags: null, sortOrder: 0, createdBy: 1, ...extra });

function seed() {
  const db = h.db;
  db.rowsOf("workspaces").push({ id: 2, name: "LSI Media" }, { id: 4, name: "CommunityForce" });
  db.rowsOf("proposals").push(
    {
      id: 80, workspaceId: 2, createdBy: 1, title: "Website accessibility for Pike County", clientName: "Pike County", orgAbbr: "PC",
      clientWebsite: null, projectType: "Accessibility remediation", budget: "48000.00", description: "The county must meet the Title II web accessibility rule.",
      requirements: ["Remediate 400 county web pages", "Train the communications staff"], winThemes: "Done for three counties\nLive in 60 days",
      aiInstructions: "Keep it non-technical; the board reads it.", rfpDeadline: null, completionDate: null, contactId: null, accountId: null, clientEmail: null,
    },
    { id: 81, workspaceId: 2, createdBy: 1, title: "Bare", clientName: "Nobody", requirements: [], winThemes: null, aiInstructions: null, contactId: null, accountId: null, clientEmail: null },
    { id: 90, workspaceId: 4, createdBy: 1, title: "Theirs", clientName: "Theirs", requirements: [], contactId: null, accountId: null, clientEmail: null },
  );
  db.rowsOf("proposal_sections").push(
    { id: 1, proposalId: 80, sectionKey: "executive_summary", content: "<p>We will make <strong>every page</strong> accessible.</p>" },
    { id: 2, proposalId: 80, sectionKey: "pricing", content: "" },
  );
  db.rowsOf("proposal_milestones").push({ id: 1, proposalId: 80, name: "Audit complete", milestoneDate: new Date("2027-02-01T00:00:00Z"), description: null, sortOrder: 0 });
  db.rowsOf("proposal_library").push(
    lib(1, 2, "case_study", "Hospital billing portal", { subtitle: "St. Mary's", tags: "healthcare billing", outcome: "Billing calls down 30%" }),
    lib(2, 2, "case_study", "Accessibility for Adams County", { subtitle: "Adams County", tags: "county accessibility title ii", body: "Remediated 600 county web pages.", outcome: "Passed the state audit" }),
    lib(3, 2, "service", "Accessibility remediation", { body: "Fix pages to WCAG 2.1 AA." }),
    lib(4, 2, "team", "Dana Reyes", { subtitle: "Accessibility lead", body: "Twelve years of public-sector work." }),
    lib(5, 2, "instructions", "Standing instructions", { body: "Write in plain English." }),
    // CommunityForce's entries are never LSI Media's to draft from.
    lib(6, 4, "case_study", "Their secret county win", { tags: "county accessibility title ii", outcome: "Their result" }),
    lib(7, 4, "instructions", "Standing instructions", { body: "THEIR INSTRUCTIONS" }),
  );
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin", 4: "rep" }, wsId: () => h.wsId });
  h.calls = [];
  seed();
});

describe("the sections and their briefs", () => {
  it("keeps the eight stored keys, each with an instruction and a length", () => {
    expect(DEFAULT_PROPOSAL_SECTIONS.map((s) => s.key)).toEqual([
      "executive_summary", "firm_overview", "our_approach", "timeline_narrative", "pricing", "case_studies", "references", "terms",
    ]);
    for (const s of DEFAULT_PROPOSAL_SECTIONS) {
      expect(s.instruction.length).toBeGreaterThan(60);
      expect(s.targetWords).toBeGreaterThan(50);
    }
    expect(proposalSectionLabel("terms")).toBe("Terms & Conditions");
    expect(proposalSectionLabel("custom_key")).toBe("custom_key");
  });

  it("finds each [CONFIRM: ...] once, in order", () => {
    expect(confirmPlaceholders("<p>Starts [CONFIRM: start date]; price [confirm: price] and [CONFIRM: start date].</p>")).toEqual(["start date", "price"]);
    expect(confirmPlaceholders("")).toEqual([]);
    expect(confirmPlaceholders(null)).toEqual([]);
  });

  it("strips code fences and a wrapping document from a draft", () => {
    expect(cleanDraftHtml("```html\n<html><body><p>Hi</p></body></html>\n```")).toBe("<p>Hi</p>");
    expect(cleanDraftHtml("<p>Plain</p>")).toBe("<p>Plain</p>");
  });
});

describe("choosing library entries", () => {
  it("ranks by shared words, tags counting double, and keeps the rest after", () => {
    const entries = [lib(1, 2, "case_study", "Hospital billing"), lib(2, 2, "case_study", "Something", { tags: "county accessibility" }), lib(3, 2, "case_study", "County roads")];
    expect(rankLibrary(entries, "Accessibility for a county").map((e) => e.id)).toEqual([2, 3, 1]);
    expect(rankLibrary(entries, "nothing shared").map((e) => e.id)).toEqual([1, 2, 3]);
  });

  it("ignores filler words", () => {
    expect([...topicWords("The project for our clients and the county")]).toEqual(["county"]);
  });

  it("reads section HTML as text", () => {
    expect(plainText("<h3>Title</h3><p>A &amp; B</p><ul><li>One</li></ul>")).toBe("Title\nA & B\nOne");
  });
});

describe("the drafter's brief", () => {
  it("tells the model to use only what it is given and mark the gaps, never to invent", async () => {
    const b = await buildSectionDraft(h.db, { workspaceId: 2, proposalId: 80, sectionKey: "executive_summary" });
    expect(b.system).toContain("- Use only the facts given in this request: the brief, the library, our company facts and the sections already written.");
    expect(b.system).toContain("[CONFIRM: what is needed]");
    expect(b.system).toContain("Never invent clients, results, figures, dates, names, certifications or quotes.");
    expect(b.system).toContain("Output clean HTML only");
    expect(b.system).toContain("for LSI Media");
    expect(b.system).not.toContain("Do not include placeholder text");
    for (const r of DRAFT_SYSTEM_RULES) expect(b.system).toContain(r);
  });

  it("puts the owner's instructions first, then the section, the proposal and the win themes", async () => {
    const { user } = await buildSectionDraft(h.db, { workspaceId: 2, proposalId: 80, sectionKey: "executive_summary" });
    expect(user.startsWith('<owner_instructions priority="highest">\nFor every proposal: Write in plain English.\nFor this proposal: Keep it non-technical; the board reads it.\n</owner_instructions>')).toBe(true);
    const section = block(user, '<section target_words="250">', "</section>");
    expect(section).toContain("Executive Summary");
    expect(section).toContain("Write it for a busy decision-maker");
    const facts = block(user, "<proposal>", "</proposal>");
    expect(facts).toContain("Client: Pike County (PC)");
    expect(facts).toContain("Budget: 48,000");
    expect(facts).toContain("1. Remediate 400 county web pages\n2. Train the communications staff");
    expect(block(user, "<win_themes>", "</win_themes>")).toContain("- Done for three counties\n- Live in 60 days");
    expect(block(user, "<milestones>", "</milestones>")).toContain("- 2027-02-01: Audit complete");
  });

  it("brings the best-matching case study, and never another workspace's library", async () => {
    const b = await buildSectionDraft(h.db, { workspaceId: 2, proposalId: 80, sectionKey: "case_studies" });
    const cs = block(b.user, "<case_studies>", "</case_studies>");
    expect(cs.indexOf("Accessibility for Adams County")).toBeGreaterThan(-1);
    expect(cs.indexOf("Hospital billing portal")).toBeGreaterThan(cs.indexOf("Accessibility for Adams County"));
    expect(cs).toContain("Result: Passed the state audit");
    expect(b.used.caseStudies).toEqual(["Accessibility for Adams County", "Hospital billing portal"]);
    expect(b.user).not.toContain("Their secret county win");
    expect(b.user).not.toContain("THEIR INSTRUCTIONS");
  });

  it("names the team only where the section uses it", async () => {
    const firm = await buildSectionDraft(h.db, { workspaceId: 2, proposalId: 80, sectionKey: "firm_overview" });
    expect(block(firm.user, "<team>", "</team>")).toContain("- Dana Reyes, Accessibility lead: Twelve years of public-sector work.");
    const pricing = await buildSectionDraft(h.db, { workspaceId: 2, proposalId: 80, sectionKey: "pricing" });
    expect(pricing.user).not.toContain("<team>");
    expect(pricing.user).not.toContain("<milestones>");
  });

  it("shows what is already written, as text, without the section being drafted", async () => {
    const other = await buildSectionDraft(h.db, { workspaceId: 2, proposalId: 80, sectionKey: "our_approach" });
    expect(block(other.user, "<already_written>", "</already_written>")).toContain("## Executive Summary\nWe will make every page accessible.");
    expect(other.used.otherSections).toBe(1);
    const own = await buildSectionDraft(h.db, { workspaceId: 2, proposalId: 80, sectionKey: "executive_summary" });
    expect(own.user).not.toContain("<already_written>");
    expect(block(own.user, "<current_draft>", "</current_draft>")).toContain("We will make every page accessible.");
    expect(own.user.endsWith("It already has text (in <current_draft>): write a better version that keeps its facts.")).toBe(true);
  });

  it("a refine revises the editor's text by the instruction", async () => {
    const b = await buildSectionDraft(h.db, {
      workspaceId: 2, proposalId: 80, sectionKey: "our_approach", mode: "refine", instruction: "Make it shorter", currentDraft: "<p>Unsaved approach text</p>",
    });
    expect(block(b.user, "<current_draft>", "</current_draft>")).toContain("Unsaved approach text");
    expect(b.user.endsWith("following this instruction: Make it shorter. Keep every fact the instruction does not change, and return the whole revised section.")).toBe(true);
  });

  it("a bare proposal still drafts, with nothing invented to fill the blocks", async () => {
    const b = await buildSectionDraft(h.db, { workspaceId: 2, proposalId: 81, sectionKey: "pricing" });
    expect(b.user).not.toContain("<win_themes>");
    expect(b.user).not.toContain("<pricing>");
    expect(b.user).toContain("Leave a [CONFIRM: price] placeholder".replace("Leave", "leave"));
  });

  it("refuses another workspace's proposal", async () => {
    await expect(buildSectionDraft(h.db, { workspaceId: 2, proposalId: 90, sectionKey: "pricing" })).rejects.toThrow("Proposal not found");
  });
});

describe("the tRPC drafter", () => {
  it("sends the same brief and returns clean HTML with what it used", async () => {
    const r = await caller(2).proposals.generateSectionContent({ proposalId: 80, sectionKey: "executive_summary" });
    expect(r.content).toBe("<p>Draft [CONFIRM: start date]</p>");
    expect(r.used.instructions).toBe(true);
    const sent = JSON.stringify(h.calls);
    expect(sent).toContain("[CONFIRM: what is needed]");
    expect(sent).toContain("Remediate 400 county web pages");
    expect(sent).not.toContain("Do not include placeholder text");
  });

  it("refuses an unknown section and another workspace's proposal", async () => {
    await expect(caller(2).proposals.generateSectionContent({ proposalId: 80, sectionKey: "nonsense" })).rejects.toThrow("Unknown section");
    await expect(caller(2).proposals.generateSectionContent({ proposalId: 90, sectionKey: "pricing" })).rejects.toThrow();
    expect(h.calls).toHaveLength(0);
  });

  it("the brief fields save through update", async () => {
    await caller(2).proposals.update({ id: 81, winThemes: "Fast", aiInstructions: "Short", requirements: ["One"] });
    const row = h.db.rowsOf("proposals").find((p: any) => p.id === 81);
    expect([row.winThemes, row.aiInstructions, row.requirements]).toEqual(["Fast", "Short", ["One"]]);
  });
});

describe("the library", () => {
  it("lists only this workspace's entries, with the instructions apart", async () => {
    const r = await caller(2).proposalLibrary.list();
    expect(r.entries.map((e) => e.id)).toEqual([1, 2, 3, 4]);
    expect(r.instructions).toBe("Write in plain English.");
  });

  it("adds, edits and removes entries in this workspace only", async () => {
    await caller(2).proposalLibrary.create({ kind: "service", title: "Training", body: "Staff sessions" });
    expect(h.db.rowsOf("proposal_library").find((e: any) => e.title === "Training")).toMatchObject({ workspaceId: 2, kind: "service", createdBy: 1 });
    await caller(2).proposalLibrary.update({ id: 3, kind: "service", title: "Remediation" });
    expect(h.db.rowsOf("proposal_library").find((e: any) => e.id === 3).title).toBe("Remediation");
    await expect(caller(2).proposalLibrary.update({ id: 6, kind: "case_study", title: "Mine now" })).rejects.toThrow("not in this workspace");
    await caller(2).proposalLibrary.remove({ id: 6 });
    expect(h.db.rowsOf("proposal_library").some((e: any) => e.id === 6)).toBe(true);
    await caller(2).proposalLibrary.remove({ id: 1 });
    expect(h.db.rowsOf("proposal_library").some((e: any) => e.id === 1)).toBe(false);
  });

  it("the instructions row is not an entry: remove and update leave it alone", async () => {
    await caller(2).proposalLibrary.remove({ id: 5 });
    await expect(caller(2).proposalLibrary.update({ id: 5, kind: "service", title: "x" })).rejects.toThrow();
    expect(h.db.rowsOf("proposal_library").find((e: any) => e.id === 5).body).toBe("Write in plain English.");
  });

  it("standing instructions are a manager's to set, and one row per workspace", async () => {
    await caller(2).proposalLibrary.setInstructions({ text: "  Use British English.  " });
    const rows = h.db.rowsOf("proposal_library").filter((e: any) => e.workspaceId === 2 && e.kind === "instructions");
    expect(rows.map((e: any) => e.body)).toEqual(["Use British English."]);
    await expect(caller(4).proposalLibrary.setInstructions({ text: "rep tries" })).rejects.toThrow();
    expect(h.db.rowsOf("proposal_library").find((e: any) => e.id === 7).body).toBe("THEIR INSTRUCTIONS");
  });
});

describe("wiring", () => {
  it("the streaming route builds the brief on the server and reports what it used", () => {
    const route = read("server/proposalsStreamRoute.ts");
    expect(route).toContain("brief = await buildSectionDraft(db, {");
    expect(route).toContain('send({ type: "done", used: brief.used });');
    expect(route).toContain("!proposalSectionDef(sectionKey)");
    expect(route).not.toContain("Do not include placeholder text");
    expect(route).not.toContain("clientName");
  });

  it("the migration creates the library and the two brief columns, and nothing else", () => {
    const m = read("server/_core/rawMigrations.ts");
    const entry = block(m, 'name: "0449_proposal_library.sql",', "\n  },\n");
    expect(entry.match(/"(ALTER|CREATE|UPDATE|DROP|INSERT)[^"]*"/g)).toEqual([
      '"CREATE TABLE IF NOT EXISTS `proposal_library` ("',
      '"CREATE INDEX `ix_plib_ws_kind` ON `proposal_library` (`workspaceId`, `kind`)"',
      '"ALTER TABLE `proposals` ADD COLUMN `winThemes` text NULL"',
      '"ALTER TABLE `proposals` ADD COLUMN `aiInstructions` text NULL"',
    ]);
    const schema = read("drizzle/schema.ts");
    expect(schema).toContain('export const proposalLibrary = mysqlTable(\n  "proposal_library",');
    expect(schema).toContain('    winThemes: text("winThemes"),\n    aiInstructions: text("aiInstructions"),');
  });

  it("the library page is routed ahead of /proposals/:id and linked from the Proposals strip", () => {
    const app = read("client/src/App.tsx");
    const lib = app.indexOf('<Route path="/proposals/library">');
    const detail = app.indexOf('<Route path="/proposals/:id">');
    expect(lib).toBeGreaterThan(-1);
    expect(detail).toBeGreaterThan(lib);
    expect(read("client/src/lib/pageStrips.ts")).toContain('  { href: "/proposals/library", label: "Proposal library",');
    expect(read("client/src/pages/usip/ProposalLibrary.tsx")).toContain("<SubNav items={PROPOSALS_STRIP} />");
  });

  it("the editor shows the draft as a preview with Replace, Append, Discard and Refine, and lists what to confirm", () => {
    const src = read("client/src/pages/usip/ProposalDetail.tsx");
    const use = block(src, 'function usePreview(how: "replace" | "append") {', "\n  }\n");
    expect(use).toContain('setEditContent(how === "append" && currentContent.trim() ? `${currentContent}\\n${draft}` : draft);');
    expect(use).not.toContain("mutate(");
    const panel = block(src, '<div className="rounded-lg border border-purple-500/30 bg-purple-500/5 p-3 space-y-2" data-draft-preview="">', "\n        )}\n");
    expect(panel).toContain('onClick={() => usePreview("replace")}');
    expect(panel).toContain('onClick={() => usePreview("append")}');
    expect(panel).toContain("onClick={() => { setPreview(null); setUsed(null); }}>Discard");
    expect(panel).toContain("dangerouslySetInnerHTML={{ __html: sanitizeEmailHtml(cleanDraftHtml(preview)) }}");
    expect(src).toContain('onClick={() => handleGenerate("refine")} disabled={generating || !refineText.trim()}');
    expect(src).toContain("const openConfirms = useMemo(() => confirmPlaceholders(currentContent), [currentContent]);");
    expect(src).toContain("<ProposalBrief proposal={proposal} locked={locked} onRefetch={onRefetch} />");
    expect(src).toContain("const SECTION_KEYS = DEFAULT_PROPOSAL_SECTIONS.map((s) => ({ key: s.key, label: s.label }));");
  });

  it("the brief card saves the requirements, win themes and instructions", () => {
    const card = block(read("client/src/pages/usip/ProposalDetail.tsx"), "function ProposalBrief(", "\n}\n");
    expect(card).toContain("requirements: form.requirements.split(");
    expect(card).toContain("winThemes: form.winThemes.trim() || null,");
    expect(card).toContain("aiInstructions: form.aiInstructions.trim() || null,");
  });
});
