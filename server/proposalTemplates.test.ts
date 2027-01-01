/**
 * Proposals step 1, PR B: templates, a proposal's own sections, exports that
 * follow them, and "our_team" in place of one tenant's name.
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
        return { id: "m", model: "m", content: [{ type: "text", text: "<p>ok</p>" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
      },
    };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { buildSectionDraft } from "./services/proposalDraft";
import { portalView } from "./services/proposalPortal";
import {
  DEFAULT_PROPOSAL_SECTIONS, htmlToExportText, normalizeSectionPlan, sectionKeyFor, sectionPlanOf,
} from "@shared/proposalSections";
import { exportOutline } from "../client/src/pages/usip/proposalExports/buildPrintHTML";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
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

const WEB_PLAN = [
  { key: "goals", label: "Your goals", instruction: "Restate the client's goals.", targetWords: 150 },
  { key: "plan_of_work", label: "Plan of work", instruction: "Phases and deliverables.", targetWords: 400, uses: ["milestones", "services"] },
];

function seed() {
  const db = h.db;
  db.rowsOf("workspaces").push({ id: 2, name: "LSI Media" }, { id: 4, name: "CommunityForce" });
  db.rowsOf("proposal_templates").push(
    { id: 1, workspaceId: 2, name: "Website", description: null, sections: WEB_PLAN, createdBy: 1 },
    { id: 2, workspaceId: 4, name: "Theirs", description: null, sections: WEB_PLAN, createdBy: 1 },
  );
  db.rowsOf("proposals").push(
    { id: 80, workspaceId: 2, createdBy: 1, title: "Site", clientName: "Pike", requirements: [], status: "draft", sectionPlan: WEB_PLAN, templateId: 1, contactId: null, accountId: null, clientEmail: null },
    { id: 81, workspaceId: 2, createdBy: 1, title: "Old", clientName: "Pike", requirements: [], status: "draft", sectionPlan: null, contactId: null, accountId: null, clientEmail: null },
    { id: 82, workspaceId: 2, createdBy: 1, title: "Done", clientName: "Pike", requirements: [], status: "accepted", sectionPlan: null, contactId: null, accountId: null, clientEmail: null },
  );
  db.rowsOf("proposal_sections").push({ id: 1, proposalId: 80, sectionKey: "goals", content: "<p>Faster site</p>" });
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin", 4: "rep" }, wsId: () => h.wsId });
  h.calls = [];
  seed();
});

describe("section plans", () => {
  it("keeps known fields, makes keys from labels, and caps lengths", () => {
    const plan = normalizeSectionPlan([
      { label: "  Why us  ", instruction: "x", targetWords: 10, uses: ["team", "bogus"], extra: "dropped" },
      { key: "BAD KEY", label: "Why us", targetWords: 99999 },
      { key: "keep_me", label: "Kept" },
      { label: "" },
      "nonsense",
    ]);
    expect(plan).toEqual([
      { key: "why_us", label: "Why us", instruction: "x", targetWords: 50, uses: ["team"] },
      { key: "why_us_2", label: "Why us", instruction: "", targetWords: 3000 },
      { key: "keep_me", label: "Kept", instruction: "", targetWords: 250 },
    ]);
    // A key given twice would put two sections' text in one: the second gets its own.
    expect(normalizeSectionPlan([{ key: "dup", label: "First" }, { key: "dup", label: "Second" }])?.map((s) => s.key)).toEqual(["dup", "second"]);
    expect(normalizeSectionPlan([])).toBeNull();
    expect(normalizeSectionPlan("x")).toBeNull();
    expect(normalizeSectionPlan(Array.from({ length: 50 }, (_, i) => ({ label: `S${i}` })))).toHaveLength(40);
  });

  it("a proposal without a plan has the default eight", () => {
    expect(sectionPlanOf(null).map((s) => s.key)).toEqual(DEFAULT_PROPOSAL_SECTIONS.map((s) => s.key));
    expect(sectionPlanOf(WEB_PLAN).map((s) => s.key)).toEqual(["goals", "plan_of_work"]);
    expect(sectionKeyFor("Plan of work", ["plan_of_work"])).toBe("plan_of_work_2");
  });

  it("exports read section HTML as bullets and paragraphs", () => {
    expect(htmlToExportText("<h3>Phase 1</h3><p>Audit &amp; plan</p><ul><li>One</li><li>Two</li></ul>")).toBe("Phase 1\n\nAudit & plan\n\n• One\n• Two");
    expect(htmlToExportText("Plain\n• kept")).toBe("Plain\n• kept");
  });

  it("exports follow the plan, then any section with text it leaves out", () => {
    expect(exportOutline([{ key: "goals", label: "Your goals" }], { goals: "a", stray: "b" })).toEqual([
      { key: "goals", label: "Your goals" }, { key: "stray", label: "stray" },
    ]);
    expect(exportOutline(undefined, {}).map((s) => s.key)).toEqual(DEFAULT_PROPOSAL_SECTIONS.map((s) => s.key));
  });
});

describe("templates", () => {
  it("lists only this workspace's, and a manager saves and removes them", async () => {
    expect((await caller(2).proposalLibrary.templates()).map((t) => t.name)).toEqual(["Website"]);
    const { id } = await caller(2).proposalLibrary.saveTemplate({ name: "Audit", sections: [{ label: "Findings", targetWords: 300 }] });
    const row = h.db.rowsOf("proposal_templates").find((t: any) => t.id === id);
    expect(row).toMatchObject({ workspaceId: 2, name: "Audit", sections: [{ key: "findings", label: "Findings", instruction: "", targetWords: 300 }] });
    await expect(caller(2).proposalLibrary.saveTemplate({ id: 2, name: "Mine", sections: WEB_PLAN })).rejects.toThrow("not in this workspace");
    await caller(2).proposalLibrary.removeTemplate({ id: 2 });
    expect(h.db.rowsOf("proposal_templates").some((t: any) => t.id === 2)).toBe(true);
    await caller(2).proposalLibrary.removeTemplate({ id: 1 });
    expect(h.db.rowsOf("proposal_templates").some((t: any) => t.id === 1)).toBe(false);
  });

  it("a rep cannot change templates", async () => {
    await expect(caller(4).proposalLibrary.saveTemplate({ name: "x", sections: WEB_PLAN })).rejects.toThrow();
    await expect(caller(4).proposalLibrary.removeTemplate({ id: 2 })).rejects.toThrow();
    expect(h.db.rowsOf("proposal_templates").some((t: any) => t.id === 2)).toBe(true);
  });

  it("a new proposal copies its template's sections; another workspace's template is refused", async () => {
    const { id } = await caller(2).proposals.create({ title: "New", clientName: "Pike", templateId: 1 });
    const p = h.db.rowsOf("proposals").find((r: any) => r.id === id);
    expect(p.templateId).toBe(1);
    expect(p.sectionPlan.map((s: any) => s.key)).toEqual(["goals", "plan_of_work"]);
    await expect(caller(2).proposals.create({ title: "New", clientName: "Pike", templateId: 2 })).rejects.toThrow("not in this workspace");
    const { id: plain } = await caller(2).proposals.create({ title: "Plain", clientName: "Pike" });
    expect(h.db.rowsOf("proposals").find((r: any) => r.id === plain).sectionPlan).toBeNull();
  });

  it("a proposal's sections save as a template", async () => {
    const { id } = await caller(2).proposalLibrary.templateFromProposal({ proposalId: 80, name: "From Pike" });
    expect(h.db.rowsOf("proposal_templates").find((t: any) => t.id === id).sections.map((s: any) => s.key)).toEqual(["goals", "plan_of_work"]);
  });
});

describe("a proposal's own sections", () => {
  it("saves a new list, keeping keys", async () => {
    await caller(2).proposals.setSectionPlan({ proposalId: 81, sections: [{ key: "executive_summary", label: "Summary" }, { label: "Risks", targetWords: 200 }] });
    const p = h.db.rowsOf("proposals").find((r: any) => r.id === 81);
    expect(p.sectionPlan.map((s: any) => [s.key, s.label])).toEqual([["executive_summary", "Summary"], ["risks", "Risks"]]);
  });

  it("refuses to drop a section that has text, and an accepted proposal", async () => {
    await expect(caller(2).proposals.setSectionPlan({ proposalId: 80, sections: [WEB_PLAN[1]] })).rejects.toThrow("Your goals has text");
    await expect(caller(2).proposals.setSectionPlan({ proposalId: 82, sections: WEB_PLAN })).rejects.toThrow();
  });

  it("a section outside the plan cannot be written to or drafted", async () => {
    await expect(caller(2).proposals.updateSection({ proposalId: 80, sectionKey: "terms", content: "x" })).rejects.toThrow("not part of this proposal");
    await caller(2).proposals.updateSection({ proposalId: 80, sectionKey: "plan_of_work", content: "<p>Phases</p>" });
    await caller(2).proposals.updateSection({ proposalId: 81, sectionKey: "terms", content: "<p>Net 30</p>" });
    await expect(caller(2).proposals.generateSectionContent({ proposalId: 80, sectionKey: "terms" })).rejects.toThrow("Unknown section");
    expect(h.calls).toHaveLength(0);
  });

  it("the drafter follows the plan's instruction, length and reads", async () => {
    const b = await buildSectionDraft(h.db, { workspaceId: 2, proposalId: 80, sectionKey: "plan_of_work" });
    expect(b.user).toContain('<section target_words="400">\nPlan of work\nPhases and deliverables.\n</section>');
    expect(b.user).toContain("## Your goals\nFaster site");
    await expect(buildSectionDraft(h.db, { workspaceId: 2, proposalId: 80, sectionKey: "terms" })).rejects.toThrow("Unknown section");
  });

  it("the portal gets the section names in order, never the instructions", () => {
    const v = portalView(h.db.rowsOf("proposals").find((r: any) => r.id === 80));
    expect(v.outline).toEqual([{ key: "goals", label: "Your goals" }, { key: "plan_of_work", label: "Plan of work" }]);
    expect(JSON.stringify(v)).not.toContain("Phases and deliverables");
  });

  it("a duplicate keeps the sections and the brief", () => {
    const dup = block(read("server/routers/proposals.ts"), "  duplicate: repProcedure", "// Copy sections");
    for (const f of ["winThemes: src.winThemes,", "aiInstructions: src.aiInstructions,", "templateId: src.templateId,", "sectionPlan: src.sectionPlan,"]) expect(dup).toContain(f);
  });
});

describe("wiring", () => {
  it("migration 0450 adds templates and the plan, and renames lsi_media in three steps", () => {
    const entry = block(read("server/_core/rawMigrations.ts"), 'name: "0450_proposal_templates.sql",', "\n  },\n");
    expect(entry.match(/"(ALTER|CREATE|UPDATE|DROP|INSERT)[^"]*"/g)).toEqual([
      '"CREATE TABLE IF NOT EXISTS `proposal_templates` ("',
      '"CREATE INDEX `ix_ptpl_ws` ON `proposal_templates` (`workspaceId`)"',
      '"ALTER TABLE `proposals` ADD COLUMN `templateId` int NULL"',
      '"ALTER TABLE `proposals` ADD COLUMN `sectionPlan` json NULL"',
      "\"ALTER TABLE `proposal_milestones` MODIFY COLUMN `owner` enum('lsi_media','our_team','client','both') NOT NULL DEFAULT 'our_team'\"",
      "\"UPDATE `proposal_milestones` SET `owner` = 'our_team' WHERE `owner` = 'lsi_media'\"",
      "\"ALTER TABLE `proposal_milestones` MODIFY COLUMN `owner` enum('our_team','client','both') NOT NULL DEFAULT 'our_team'\"",
    ]);
    expect(read("drizzle/schema.ts")).toContain('owner: mysqlEnum("owner", ["our_team", "client", "both"]).default("our_team").notNull(),');
  });

  it("no code names one tenant: no lsi_media, no agency tagline, no agency project types", () => {
    for (const f of [
      "client/src/pages/usip/ProposalDetail.tsx", "client/src/pages/usip/proposalExports/buildDocx.ts",
      "client/src/pages/usip/proposalExports/buildPrintHTML.ts", "client/src/pages/usip/proposalExports/ProposalTimeline.tsx",
      "server/demoSeedExtras.ts",
    ]) expect(read(f).replace(/\/\/.*$/gm, "")).not.toContain("lsi_media");
    expect(read("client/src/pages/usip/proposalExports/buildPrintHTML.ts")).not.toContain("Leesburg");
    expect(read("client/src/components/usip/NewProposalDialog.tsx")).not.toContain('"Media Buying"');
    expect(read("client/src/components/usip/NewProposalDialog.tsx")).toContain('<datalist id="proposal-project-types">');
  });

  it("an old tab's lsi_media still saves, as our_team", () => {
    expect(read("server/routers/proposals.ts")).toContain('owner: z.preprocess((v) => (v === "lsi_media" ? "our_team" : v), z.enum(["our_team", "client", "both"])).default("our_team"),');
  });

  it("both exports walk the proposal's outline and convert its HTML", () => {
    for (const f of ["buildPrintHTML.ts", "buildDocx.ts"]) {
      const src = read(`client/src/pages/usip/proposalExports/${f}`);
      expect(src).toContain("for (const s of exportOutline(opts.outline, sections)) {");
      expect(src).toContain("const body = htmlToExportText(sections?.[s.key]);");
      expect(src).not.toContain("sections?.approach");
    }
    const detail = read("client/src/pages/usip/ProposalDetail.tsx");
    expect(detail.split("outline: exportPlan,").length - 1).toBe(2);
  });

  it("the portal orders sections by the outline", () => {
    const portal = read("client/src/pages/ProposalPortal.tsx");
    expect(portal).toContain("const ordered = [...outline.map((s) => s.key), ...Object.keys(sectionMap).filter((k) => !outline.some((s) => s.key === k))];");
    expect(portal).not.toContain("const SECTION_LABELS");
  });

  it("the wizard offers templates, and the proposal page edits its sections", () => {
    expect(read("client/src/components/usip/NewProposalDialog.tsx")).toContain("templateId: templateId ? Number(templateId) : undefined,");
    const detail = read("client/src/pages/usip/ProposalDetail.tsx");
    expect(detail).toContain("save.mutate({ proposalId, sections: draft })");
    expect(detail).toContain("<HistoryTab proposalId={proposal.id} plan={sectionPlanOf(proposal.sectionPlan)} />");
    expect(read("client/src/pages/usip/ProposalLibrary.tsx")).toContain("<TemplatesSection />");
  });
});
